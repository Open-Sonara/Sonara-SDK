"""Sonara Flow automation: workflow triggers a module fires and actions workflows call (the manifest's ``automation``).

    from sonara_sdk import Module
    from sonara_sdk.automation import ActionError, ActionResult, field, produced

    module = Module("community.example.podcasts")

    module.automation_trigger("new_episode", label="New episode", produces=[produced("title", "text", "Title")])

    @module.automation_action("tag", label="Tag the episode", fields=[field("tag", "Tag", required=True)],
                              produces=[produced("tagged", "boolean", "Tagged")], dry_run=True, idempotent=True)
    def tag(request):
        if request.dry_run:                       # a test run: change nothing, say what you'd do
            return ActionResult({"tagged": False}, would=f"Tag as {request.config['tag']}")
        if not quota_left():
            raise ActionError("quota", "Out of quota for today.", retry=False)
        ...
        return {"tagged": True}                   # the step's output: nodes.<id>.tagged

    manifest = {..., "permissions": ["automation:triggers", "automation:actions"],
                "automation": module.automation_manifest()}

    module.fire("new_episode", {"title": "Episode 12"})        # after activation (the module's service key)

* **Actions.** Sonara calls ``POST /sonara/v1/automation/actions/<id>``, signed like every request, with
  ``{action, config, context}``; ``context`` is :class:`AutomationContext`. Return a dict (the outputs), an
  :class:`ActionResult` (outputs and, for dry runs, ``would``), or raise :class:`ActionError` (``retry=True`` lets
  the node's retry policy try again). Answers must stay under 256 KB and arrive within the action's ``timeout_ms``.
* **Dry runs.** Declare ``dry_run=True`` only when the handler checks ``request.dry_run`` and changes nothing then;
  Sonara skips actions that don't declare it in test runs (and the SDK never calls their handler with a dry run).
* **Conditions** are actions whose output holds a boolean (``{"matched": True}``), followed by an If node.
* **Triggers.** :meth:`Module.fire` (or :meth:`SonaraClient.fire_trigger`) posts
  ``{trigger, payload, user_id?, execution_id?}`` to ``/api/v1/modules/self/automation/events`` (needs
  ``automation:triggers``). An event about a person (``user_id``) only reaches their workflows, and only when they
  share their activity with modules. When an event results from an action call, pass ``request.execution_id`` so
  Sonara's loop protection knows which run caused it.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from dataclasses import field as dc_field
from typing import Any

ACTION_PATH = "/automation/actions/{action_id}"  # under /sonara/v1, called by Sonara
EVENTS_PATH = "/api/v1/modules/self/automation/events"  # called by the module
PERMISSIONS = ("automation:triggers", "automation:actions")
ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")  # no dots: node types are module.<module id>.<action id>
FIELD_KEY = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
FIELD_TYPES = ("text", "textarea", "number", "boolean", "select", "multiselect", "duration", "datetime", "template",
               "track", "album", "artist", "playlist", "genre", "mood", "key_value", "list")  # fmt: skip
FIELD_KEYS = ("key", "label", "type", "required", "expressions", "help", "default", "options", "min", "max",
              "placeholder", "secret", "show_if")  # fmt: skip
VALUE_TYPES = ("text", "number", "boolean", "date", "duration", "bytes", "list", "object")
PRODUCED_PATH = re.compile(r"^[a-z_][a-z0-9_]{0,39}(\.[a-z_][a-z0-9_]{0,39}){0,3}$")
RESERVED_FIELD_KEYS = ("retry",)
TRIGGER_KEYS = ("id", "label", "description", "produces")
ACTION_KEYS = ("id", "label", "description", "fields", "produces", "destructive", "idempotent", "permission", "scopes",
               "dry_run", "timeout_ms")  # fmt: skip
SCOPES = ("personal", "shared", "system")
CONTEXT_FIELDS = ("execution_id", "workflow_id", "node_id", "step_id", "attempt", "test", "dry_run", "scope", "user_id")
TIMEOUT_MS = (1000, 60_000, 10_000)  # minimum, maximum, default
MAX_TRIGGERS, MAX_ACTIONS, MAX_FIELDS = 20, 30, 30
MAX_RESPONSE_BYTES = 256 * 1024
MAX_PAYLOAD_BYTES = 64 * 1024
RESERVED_PAYLOAD_KEYS = ("user_id", "event")
# The Sonara permissions an action may require of the workflow's owner (as for interface items).
SONARA_PERMISSIONS = ("library.view", "library.stream", "library.manage", "library.scan", "metadata.edit",
                      "playlists.create", "imports.create", "acquisition.request", "acquisition.approve",
                      "system.view", "system.manage")  # fmt: skip


@dataclass(slots=True)
class AutomationContext:
    """Which run calls the action. ``user_id`` is the workflow's owner (``None`` for system workflows)."""

    execution_id: str | None = None
    workflow_id: str | None = None
    node_id: str | None = None
    step_id: str | None = None
    attempt: int = 1
    test: bool = False
    dry_run: bool = False
    scope: str = "personal"
    user_id: str | None = None

    @classmethod
    def from_dict(cls, data: Any) -> AutomationContext:
        data = data if isinstance(data, dict) else {}
        attempt = data.get("attempt")
        return cls(execution_id=_text(data.get("execution_id")), workflow_id=_text(data.get("workflow_id")),
                   node_id=_text(data.get("node_id")), step_id=_text(data.get("step_id")),
                   attempt=attempt if isinstance(attempt, int) and not isinstance(attempt, bool) else 1,
                   test=data.get("test") is True, dry_run=data.get("dry_run") is True,
                   scope=str(data.get("scope") or "personal"), user_id=_text(data.get("user_id")))  # fmt: skip


def _text(value: Any) -> str | None:
    return None if value is None else str(value)


@dataclass(slots=True)
class ActionRequest:
    """One call of an automation action: its settings (``config``, expressions already rendered by Sonara, secrets
    decrypted) and :class:`AutomationContext`."""

    action: str
    config: dict[str, Any]
    context: AutomationContext
    headers: dict[str, str] = dc_field(default_factory=dict)

    @property
    def dry_run(self) -> bool:
        return self.context.dry_run

    @property
    def test(self) -> bool:
        return self.context.test

    @property
    def execution_id(self) -> str | None:
        return self.context.execution_id

    @property
    def user_id(self) -> str | None:
        return self.context.user_id


@dataclass(slots=True)
class ActionResult:
    """What an action answers: its outputs (``nodes.<id>.*`` in the workflow) and, for dry runs, ``would``."""

    outputs: dict[str, Any] = dc_field(default_factory=dict)
    would: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"outputs": dict(self.outputs)} | ({"would": self.would} if self.would else {})


class ActionError(Exception):
    """Fail the workflow step with a stable ``code``; ``retry=True`` lets the node's retry policy try again."""

    def __init__(self, code: str, message: str, *, retry: bool = False) -> None:
        super().__init__(message)
        self.code, self.message, self.retry = code, message, retry

    def to_dict(self) -> dict[str, Any]:
        return {"error": {"code": self.code, "message": self.message, "retry": self.retry}}


ActionHandler = Callable[[ActionRequest], Any]


def option(value: str, label: str) -> dict[str, str]:
    return {"value": value, "label": label}


def field(key: str, label: str, type: str = "text", **extra: Any) -> dict[str, Any]:
    """A setting of an action, as the workflow editor shows it: ``required``, ``help``, ``default``, ``options``
    (``[option(...)]`` for select and multiselect), ``min``, ``max``, ``placeholder``, ``secret`` (text only),
    ``expressions`` (default true) and ``show_if`` (``{"field": "mode", "equals": "x"}``)."""
    return {"key": key, "label": label, "type": type, **extra}


def produced(path: str, type: str, label: str) -> dict[str, str]:
    """An output (actions) or payload value (triggers), offered for autocomplete."""
    return {"path": path, "type": type, "label": label}


def answer(result: Any) -> dict[str, Any]:
    """The JSON answer for a handler's return value."""
    if isinstance(result, ActionResult):
        return result.to_dict()
    if result is None:
        return {"outputs": {}}
    if isinstance(result, dict):
        return {"outputs": dict(result)}
    return {"outputs": {"result": result}}


def check(automation: Any, permissions: list[str]) -> list[str]:
    """Problems Sonara would refuse in a manifest's ``automation`` section (empty when it looks fine)."""
    if automation is None:
        return []
    if not isinstance(automation, dict):
        return ["automation: an object with triggers and actions"]
    problems = [f"automation: unknown key {k}" for k in automation if k not in ("triggers", "actions")]
    triggers, actions = automation.get("triggers") or [], automation.get("actions") or []
    if not isinstance(triggers, list) or not isinstance(actions, list):
        return [*problems, "automation: triggers and actions are lists"]
    if triggers and "automation:triggers" not in permissions:
        problems.append("automation.triggers need the automation:triggers permission")
    if actions and "automation:actions" not in permissions:
        problems.append("automation.actions need the automation:actions permission")
    if len(triggers) > MAX_TRIGGERS or len(actions) > MAX_ACTIONS:
        problems.append(f"automation: at most {MAX_TRIGGERS} triggers and {MAX_ACTIONS} actions")
    for kind, items, keys in (("triggers", triggers, TRIGGER_KEYS), ("actions", actions, ACTION_KEYS)):
        ids = [i.get("id") for i in items if isinstance(i, dict)]
        if len(set(ids)) != len(ids):
            problems.append(f"automation.{kind}: an id is used twice")
        for n, item in enumerate(items):
            where = f"automation.{kind}.{n}"
            if not isinstance(item, dict):
                problems.append(f"{where}: an object")
                continue
            problems += [f"{where}: unknown key {k}" for k in item if k not in keys]
            if not ID.fullmatch(str(item.get("id", ""))):
                problems.append(f"{where}.id: 1-40 lower-case letters, digits, _ or - (no dots)")
            label = item.get("label")
            if not isinstance(label, str) or not 1 <= len(label.strip()) <= 80:
                problems.append(f"{where}.label: 1-80 characters")
            if len(str(item.get("description") or "")) > 500:
                problems.append(f"{where}.description: at most 500 characters")
            problems += _produced_problems(where, item.get("produces") or [])
            if kind == "actions":
                problems += _action_problems(where, item)
    return problems


def _produced_problems(where: str, items: Any) -> list[str]:
    if not isinstance(items, list) or len(items) > MAX_FIELDS:
        return [f"{where}.produces: a list of at most {MAX_FIELDS}"]
    problems = []
    for n, item in enumerate(items):
        if not isinstance(item, dict) or not PRODUCED_PATH.fullmatch(str(item.get("path", ""))):
            problems.append(f"{where}.produces.{n}.path: a path like tagged or episode.title")
        elif item.get("type", "text") not in VALUE_TYPES:
            problems.append(f"{where}.produces.{n}.type: one of {', '.join(VALUE_TYPES)}")
    return problems


def _action_problems(where: str, action: dict[str, Any]) -> list[str]:
    problems = []
    fields = action.get("fields") or []
    if not isinstance(fields, list) or len(fields) > MAX_FIELDS:
        return [f"{where}.fields: a list of at most {MAX_FIELDS}"]
    keys = [f.get("key") for f in fields if isinstance(f, dict)]
    if len(set(keys)) != len(keys):
        problems.append(f"{where}: a field key is used twice")
    for n, spec in enumerate(fields):
        here = f"{where}.fields.{n}"
        if not isinstance(spec, dict):
            problems.append(f"{here}: an object")
            continue
        problems += [f"{here}: unknown key {k}" for k in spec if k not in FIELD_KEYS]
        key = str(spec.get("key", ""))
        if not FIELD_KEY.fullmatch(key) or key in RESERVED_FIELD_KEYS:
            problems.append(f"{here}.key: lower-case letters, digits and _ (not {', '.join(RESERVED_FIELD_KEYS)})")
        if spec.get("type", "text") not in FIELD_TYPES:
            problems.append(f"{here}.type: one of {', '.join(FIELD_TYPES)}")
        if spec.get("type") in ("select", "multiselect") and not spec.get("options"):
            problems.append(f"{here}: {spec.get('type')} fields need options")
        if spec.get("secret") and spec.get("type", "text") != "text":
            problems.append(f"{here}: only text fields can be secret")
        show_if = spec.get("show_if")
        if show_if is not None and (not isinstance(show_if, dict) or show_if.get("field") not in keys):
            problems.append(f"{here}.show_if: refers to another field of this action")
    permission = action.get("permission")
    if permission is not None and permission not in SONARA_PERMISSIONS:
        problems.append(f"{where}.permission: unknown Sonara permission {permission!r}")
    scopes = action.get("scopes")
    if scopes is not None and (not isinstance(scopes, list) or not scopes or any(s not in SCOPES for s in scopes)):
        problems.append(f"{where}.scopes: some of {', '.join(SCOPES)}")
    timeout = action.get("timeout_ms", TIMEOUT_MS[2])
    if not isinstance(timeout, int) or isinstance(timeout, bool) or not TIMEOUT_MS[0] <= timeout <= TIMEOUT_MS[1]:
        problems.append(f"{where}.timeout_ms: {TIMEOUT_MS[0]}-{TIMEOUT_MS[1]} milliseconds")
    for flag in ("destructive", "idempotent", "dry_run"):
        if flag in action and not isinstance(action[flag], bool):
            problems.append(f"{where}.{flag}: true or false")
    return problems
