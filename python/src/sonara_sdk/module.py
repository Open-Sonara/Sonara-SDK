"""The module side of the Sonara module protocol (version 1), with no web framework required.

    from sonara_sdk import Module, ui

    module = Module("community.example.hello")

    @module.on("track.discovered")
    def discovered(event):
        print("new track", event.payload["track_id"])

    @module.ui("/cards/status")
    def status(request):
        return ui.page("Hello", ui.stats(("Events", str(len(module.state["events"])))))

    module.serve(port=8080)   # or plug module.handle() (JSON) or module.handle_raw() into any HTTP framework

Sonara Flow (workflows): :meth:`Module.automation_action` handles the actions workflows call (signed, like every
request), :meth:`Module.automation_trigger` declares triggers and :meth:`Module.fire` fires them; see
:mod:`sonara_sdk.automation`.

Storage adapters: :meth:`Module.storage_provider` registers an object store Sonara can keep media in (list, head,
ranged reads, verified uploads, copy, delete, usage); see :mod:`sonara_sdk.storage`. Its calls stream, so plug
:meth:`Module.handle_stream` into other frameworks (``handle_raw`` works too, with whole bodies in memory).

Sonara Blend: :meth:`Module.blend_extension` declares what the module adds to Blends (compatibility scores,
recommendation strategies, playlist rules, voting, statistics cards, challenge questions, covers, or a person's taste
profile) and answers Sonara's calls to it; see :mod:`sonara_sdk.blend`.

Sonara Insights: :meth:`Module.insights_extension` declares what the module adds to Insights (numbers per day, labels for
recordings, widgets, reports, what a storage provider charged, file formats) and answers Sonara's calls to it; see
:mod:`sonara_sdk.insights`.

With ``manifest=`` set, ``GET /manifest.json`` serves it (unsigned, like any public document), so administrators
can register the module by its address: ``http://hello:8080/manifest.json``. With ``assets_dir=`` set, the module
serves its custom components' files at ``GET /sonara/v1/assets/<path>`` (for manifests without ``assets.base_url``).

Every request from Sonara is signed: ``X-Sonara-Signature: sha256=HMAC(secret, "<ts>.<METHOD>.<path>.<body>")``,
where ``<path>`` includes the query string (slot and marker requests carry ``?album_id=…``, ``?track_id=…``).
:meth:`Module.handle` refuses unsigned, stale (older than five minutes) or tampered requests with 401.

**Activation needs a shared secret.** ``POST /sonara/v1/activate`` brings the API key and configuration, and it is
signed like every request, so the module must know the secret first — otherwise anyone who reached it before Sonara
could take it over. Either start the module with ``SONARA_MODULE_SECRET`` set to the secret shown in Sonara's
connection details (the module's page), or start it with a secret of your own (``openssl rand -base64 32``) and give
Sonara the same value: the "Module secret" field when registering, or ``PUT /api/v1/modules/{id}/secret``. A module
without a secret refuses activation (401). For local development only, ``insecure_activation=True`` (or
``SONARA_INSECURE_ACTIVATION=1``) accepts the first activation unsigned, as SDK 1.0 did.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import threading
import time
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl

from sonara_sdk import automation as flow
from sonara_sdk import blend, insights
from sonara_sdk import storage as store
from sonara_sdk.manifest import ASSET_PATH, asset_type

logger = logging.getLogger("sonara_sdk.module")
PREFIX = "/sonara/v1"
MAX_SKEW_S = 300
# The largest request body read, in bytes. A table to write as a file (an Insights export, up to 5,000 rows) is larger.
MAX_BODY, MAX_INSIGHTS_BODY = 2_000_000, 20_000_000
ACTIVATION_HELP = (
    "No module secret, so Sonara's activation is refused. Start the module with SONARA_MODULE_SECRET set to "
    "the secret in the module's connection details in Sonara, or give Sonara this module's own secret (the "
    "Module secret field when registering, or PUT /api/v1/modules/{id}/secret). For local development only, "
    "SONARA_INSECURE_ACTIVATION=1 accepts the first activation unsigned."
)


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def sign(secret: str, timestamp: str, method: str, path: str, body: bytes) -> str:
    message = f"{timestamp}.{method.upper()}.{path}.".encode() + body
    return "sha256=" + hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def verify(
    secret: str, headers: dict[str, str], method: str, path: str, body: bytes, *, now: float | None = None
) -> bool:
    """True when the request carries a valid, recent Sonara signature. ``path`` is the request path as received,
    query string included (``/sonara/v1/ui/slots/facts?album_id=…``)."""
    lower = {k.lower(): v for k, v in headers.items()}
    timestamp, signature = lower.get("x-sonara-timestamp", ""), lower.get("x-sonara-signature", "")
    if not timestamp.isdigit() or not signature:
        return False
    if abs((now if now is not None else time.time()) - int(timestamp)) > MAX_SKEW_S:
        return False
    return hmac.compare_digest(sign(secret, timestamp, method, path, body), signature)


class NotFound(Exception):
    """Raise from a handler to answer 404 (for provider lookups: "not found", not "unavailable")."""


@dataclass(slots=True)
class HookEvent:
    id: str
    type: str
    version: int
    ts: str
    user_id: str | None
    payload: dict[str, Any]


@dataclass(slots=True)
class Request:
    method: str
    path: str
    body: dict[str, Any]
    user_id: str | None
    headers: dict[str, str]
    query: dict[str, str] = field(default_factory=dict)  # slot context (album_id, track_id…), markers' track_id

    def audio(self, *, max_bytes: int = 4_000_000) -> bytes | None:
        """The MP3 clip of a recognition request, or None.

        Sonara sends ``audio: {format: "mp3", data: <base64>, duration_s}`` only to modules granted
        ``recognition:audio``: about 15 seconds of a library track (``source: "library"``, with the fingerprint)
        or a microphone recording (``source: "microphone"``, audio only).
        """
        clip = self.body.get("audio")
        if not isinstance(clip, dict) or clip.get("format") != "mp3" or not isinstance(clip.get("data"), str):
            return None
        try:
            data = base64.b64decode(clip["data"], validate=True)
        except ValueError:
            return None
        return data if 0 < len(data) <= max_bytes else None


Handler = Callable[[Request], Any]


@dataclass
class Module:
    """A module service: register handlers with the decorators, then :meth:`serve` or :meth:`handle`."""

    id: str
    secret: str | None = field(default_factory=lambda: os.environ.get("SONARA_MODULE_SECRET"))
    api_key: str | None = field(default_factory=lambda: os.environ.get("SONARA_API_KEY"))
    api_url: str | None = field(default_factory=lambda: os.environ.get("SONARA_API_URL"))
    version: str = "1.0.0"
    config: dict[str, Any] = field(default_factory=dict)
    state: dict[str, Any] = field(default_factory=lambda: {"events": []})
    manifest: dict[str, Any] | None = None
    assets_dir: str | Path | None = None  # serves GET /sonara/v1/assets/<path> (see handle_raw)
    # Development only: accept the first activation unsigned when there is no secret (see the module docstring).
    insecure_activation: bool = field(default_factory=lambda: _flag("SONARA_INSECURE_ACTIVATION"))
    _hooks: dict[str, list[Callable[[HookEvent], Any]]] = field(default_factory=dict)
    _ui: dict[str, Handler] = field(default_factory=dict)
    _actions: dict[str, Handler] = field(default_factory=dict)
    _provider: dict[str, Handler] = field(default_factory=dict)
    _automation_actions: dict[str, tuple[dict[str, Any], flow.ActionHandler]] = field(default_factory=dict)
    _automation_triggers: dict[str, dict[str, Any]] = field(default_factory=dict)
    _storage: dict[str, store.Registered] = field(default_factory=dict)
    _blend: dict[str, tuple[dict[str, Any], blend.Handler]] = field(default_factory=dict)
    _insights: dict[str, tuple[dict[str, Any], insights.Handler]] = field(default_factory=dict)
    _identify: Handler | None = None
    _health: Callable[[], dict[str, Any]] | None = None
    _on_activate: list[Callable[[dict[str, Any]], Any]] = field(default_factory=list)
    _on_configure: list[Callable[[dict[str, Any]], Any]] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _explained: bool = False

    # --- decorators ------------------------------------------------------------------------------------------
    def on(self, event_type: str) -> Callable[[Callable[[HookEvent], Any]], Callable[[HookEvent], Any]]:
        def register(fn: Callable[[HookEvent], Any]) -> Callable[[HookEvent], Any]:
            self._hooks.setdefault(event_type, []).append(fn)
            return fn

        return register

    def ui(self, source: str) -> Callable[[Handler], Handler]:
        def register(fn: Handler) -> Handler:
            self._ui[source] = fn
            return fn

        return register

    def action(self, name: str) -> Callable[[Handler], Handler]:
        def register(fn: Handler) -> Handler:
            self._actions[name] = fn
            return fn

        return register

    def provider(self, operation: str) -> Callable[[Handler], Handler]:
        """``search_tracks``, ``get_track``, ``get_playlist``, ``get_recommendations``, ``get_music_videos``… (see
        MODULES.md). ``get_music_videos`` (provider capability ``music_videos``) gets ``{track: {title, artists, album,
        duration_ms, isrc, musicbrainz_recording_id}, limit}`` and answers ``{videos: [{url, title, channel?,
        duration_ms?, official?, kind?, confidence?}]}``: YouTube, Vimeo or Dailymotion addresses only. Sonara scores
        them like its own matches (never above ``confidence``) and suggests them for review."""

        def register(fn: Handler) -> Handler:
            self._provider[operation] = fn
            return fn

        return register

    def automation_action(self, action_id: str, *, label: str, description: str = "",
                          fields: list[dict[str, Any]] | tuple[dict[str, Any], ...] = (),
                          produces: list[dict[str, Any]] | tuple[dict[str, Any], ...] = (), destructive: bool = False,
                          idempotent: bool = False, permission: str | None = None, scopes: list[str] | None = None,
                          dry_run: bool = False, timeout_ms: int | None = None,
                          ) -> Callable[[flow.ActionHandler], flow.ActionHandler]:  # fmt: skip
        """Declare a workflow action (``module.<module id>.<action_id>`` in Sonara Flow) and handle its calls.

        The handler gets an :class:`~sonara_sdk.automation.ActionRequest` and returns its outputs (a dict or an
        :class:`~sonara_sdk.automation.ActionResult`), or raises :class:`~sonara_sdk.automation.ActionError`.
        ``dry_run=True`` promises the handler changes nothing when ``request.dry_run`` is set (test runs); without
        it Sonara skips the action in test runs. :meth:`automation_manifest` lists the declarations."""
        spec: dict[str, Any] = {"id": action_id, "label": label, "description": description,
                                "fields": [dict(f) for f in fields], "produces": [dict(p) for p in produces],
                                "destructive": destructive, "idempotent": idempotent, "dry_run": dry_run}  # fmt: skip
        if permission is not None:
            spec["permission"] = permission
        if scopes is not None:
            spec["scopes"] = list(scopes)
        if timeout_ms is not None:
            spec["timeout_ms"] = timeout_ms

        def register(fn: flow.ActionHandler) -> flow.ActionHandler:
            self._automation_actions[action_id] = (spec, fn)
            return fn

        return register

    def automation_trigger(self, trigger_id: str, *, label: str, description: str = "",
                           produces: list[dict[str, Any]] | tuple[dict[str, Any], ...] = ()) -> dict[str, Any]:  # fmt: skip
        """Declare a workflow trigger (``trigger.module.<module id>.<trigger_id>``); :meth:`fire` fires it."""
        spec = {"id": trigger_id, "label": label, "description": description, "produces": [dict(p) for p in produces]}
        self._automation_triggers[trigger_id] = spec
        return spec

    def automation_manifest(self) -> dict[str, Any]:
        """The manifest's ``automation`` section for the declared triggers and actions (needs the permissions
        ``automation:triggers`` and ``automation:actions``)."""
        return {"triggers": [dict(t) for t in self._automation_triggers.values()],
                "actions": [dict(spec) for spec, _ in self._automation_actions.values()]}  # fmt: skip

    def fire(self, trigger: str, payload: dict[str, Any] | None = None, *, user_id: str | None = None,
             execution_id: str | None = None) -> dict[str, Any]:  # fmt: skip
        """Fire one of this module's workflow triggers (after activation; needs ``automation:triggers``). Pass
        ``execution_id`` (``request.execution_id``) when an action call caused the event."""
        return dict(self.client().fire_trigger(trigger, payload, user_id=user_id, execution_id=execution_id))

    def storage_provider(self, key: str, provider: Any = None, *, name: str, description: str = "",
                         config_schema: dict[str, Any] | None = None, capabilities: Iterable[str] | None = None,
                         max_object_mb: int = 0) -> Any:  # fmt: skip
        """Register a storage adapter (``storage.providers`` in the manifest; flavor ``<module id>:<key>`` in
        Sonara). ``provider`` implements ``list``, ``head`` and ``read``, and optionally ``test``, ``write``, ``copy``,
        ``delete`` and ``usage`` (see :mod:`sonara_sdk.storage`). Without ``provider`` this returns a decorator for
        an object or a class (instantiated without arguments).

        ``config_schema`` is the location's settings form (``"secret": True`` marks credentials); Sonara sends the
        values with every call. ``capabilities`` default to what the object implements, but never
        ``server_side_copy``: declare it only when ``copy`` runs inside the storage service. ``max_object_mb``
        refuses larger uploads (0: no limit)."""

        def register(target: Any) -> Any:
            instance = target() if isinstance(target, type) else target
            if not store.KEY.fullmatch(key):
                raise ValueError(f"storage provider key {key!r}: 2-32 lower-case letters, digits and _")
            missing = [m for m in ("list", "head", "read") if not callable(getattr(instance, m, None))]
            if missing:
                raise TypeError(f"storage provider {key!r} needs {', '.join(missing)}")
            declared = list(capabilities) if capabilities is not None else _capabilities(instance)
            spec = store.provider_spec(key, name=name, description=description, config_schema=config_schema,
                                       capabilities=declared, max_object_mb=max_object_mb)  # fmt: skip
            self._storage[key] = store.Registered(spec, instance)
            return target

        return register if provider is None else register(provider)

    def storage_manifest(self) -> dict[str, Any]:
        """The manifest's ``storage`` section for the registered adapters (needs the ``storage:adapter`` permission
        and the ``storage_integration`` capability)."""
        return {"providers": [dict(r.spec) for r in self._storage.values()]}

    def blend_extension(self, key: str, *, kind: str, label: str, description: str | None = None,
                        fields: dict[str, dict[str, Any]] | None = None,
                        timeout_ms: int | None = None) -> Callable[[blend.Handler], blend.Handler]:  # fmt: skip
        """Declare a Blend extension (the manifest's ``blend_extensions``, permission ``blend:extend``) and answer
        Sonara's calls to it: ``POST /sonara/v1/blend/<key>/<operation>``, the operation following from ``kind``
        (:data:`sonara_sdk.blend.KINDS`). ``fields`` is the form a Blend's owner fills in (like ``config_schema``, never
        secret; a ``taste_profile`` has none) and ``timeout_ms`` how long Sonara waits (500-10,000, 5,000 by default).

        The handler gets a :class:`~sonara_sdk.blend.BlendRequest` (the request body as a dict, with ``user_id`` for
        a ``taste_profile``) and returns the kind's answer; an ``artwork`` handler may return the PNG's bytes. An
        answer Sonara would refuse is logged here with the reasons (:func:`~sonara_sdk.blend.answer_problems`) and
        sent anyway: Sonara drops it and does without the extension. :meth:`blend_manifest` lists the declarations."""
        spec = blend.extension_spec(key, kind=kind, label=label, description=description, fields=fields,
                                    timeout_ms=timeout_ms)  # fmt: skip

        def register(fn: blend.Handler) -> blend.Handler:
            self._blend[key] = (spec, fn)
            return fn

        return register

    def blend_manifest(self) -> list[dict[str, Any]]:
        """The manifest's ``blend_extensions`` section for the declared extensions (needs the ``blend:extend``
        permission; modules with it need ``minimum_sonara_version`` 1.14.0, as older servers refuse the section)."""
        return [dict(spec) for spec, _ in self._blend.values()]

    def insights_extension(self, key: str, *, kind: str, label: str, description: str | None = None,
                           scope: str | None = None, permission: str | None = None, inputs: Sequence[str] = (),
                           fields: dict[str, dict[str, Any]] | None = None, refresh_hours: int | None = None,
                           timeout_ms: int | None = None, unit: str | None = None, combine: str | None = None,
                           first_days: int | None = None, multiple: bool | None = None,
                           file: str | None = None) -> Callable[[insights.Handler], insights.Handler]:  # fmt: skip
        """Declare an Insights extension (the manifest's ``insights_extensions``, permission ``insights:extend``) and
        answer Sonara's calls to it: ``POST /sonara/v1/insights/<key>/<operation>``, the operation following from ``kind``
        (:data:`sonara_sdk.insights.KINDS`).

        ``scope`` (a ``metric``, ``widget`` or ``report`` names one) is ``personal`` or ``server``; ``permission`` is the
        Sonara permission people need to see one about the server (``system.manage`` by default). ``inputs`` are the totals
        it would like with each call (:data:`~sonara_sdk.insights.INPUTS`), which a person may withhold. ``fields`` is the
        form each person fills in (like ``config_schema``, never secret; personal extensions and an ``export`` only).
        ``refresh_hours`` (1-720, 24 by default) is how long an answer counts as new, and ``timeout_ms`` how long Sonara
        waits (500-10,000, 5,000 by default). A ``metric`` has a ``unit``, how its days become weeks, months and a total
        (``combine``: ``sum`` by default, ``average`` or ``last``) and ``first_days``, how far back it is asked the first
        time (365); a ``dimension`` may say ``multiple`` (up to 5 labels for a recording); an ``export`` names its
        ``file``. Raises ValueError for what Sonara would refuse.

        The handler gets an :class:`~sonara_sdk.insights.InsightsRequest` (the request body as a dict, with ``user_id``
        for what is about a person) and returns the kind's answer; an ``export`` handler may return the file's ``str``
        or ``bytes``. An answer Sonara would refuse is logged here with the reasons
        (:func:`~sonara_sdk.insights.answer_problems`) and sent anyway: Sonara drops it and keeps what it knew.
        :meth:`insights_manifest` lists the declarations."""
        spec = insights.extension_spec(
            key, kind=kind, label=label, description=description, scope=scope, permission=permission, inputs=inputs,
            fields=fields, refresh_hours=refresh_hours, timeout_ms=timeout_ms, unit=unit, combine=combine,
            first_days=first_days, multiple=multiple, file=file)  # fmt: skip

        def register(fn: insights.Handler) -> insights.Handler:
            self._insights[key] = (spec, fn)
            return fn

        return register

    def insights_manifest(self) -> list[dict[str, Any]]:
        """The manifest's ``insights_extensions`` section for the declared extensions (needs the ``insights:extend``
        permission, ``statistics:read`` or ``library:read`` for what they are sent, and ``minimum_sonara_version``
        1.15.0, as older servers refuse the section)."""
        return [dict(spec) for spec, _ in self._insights.values()]

    def recognize(self, fn: Handler) -> Handler:
        self._identify = fn
        return fn

    def health(self, fn: Callable[[], dict[str, Any]]) -> Callable[[], dict[str, Any]]:
        self._health = fn
        return fn

    def on_activate(self, fn: Callable[[dict[str, Any]], Any]) -> Callable[[dict[str, Any]], Any]:
        """Called with the activation body (``secret``, ``api_key``, ``config``, ``granted``…)."""
        self._on_activate.append(fn)
        return fn

    def on_configure(self, fn: Callable[[dict[str, Any]], Any]) -> Callable[[dict[str, Any]], Any]:
        """Called with the new configuration after an administrator saves the module's settings."""
        self._on_configure.append(fn)
        return fn

    # --- the protocol ----------------------------------------------------------------------------------------
    def client(self) -> Any:
        """A :class:`~sonara_sdk.SonaraClient` with this module's service key (after activation)."""
        from sonara_sdk.client import SonaraClient

        if not self.api_key or not self.api_url:
            raise RuntimeError("not activated yet: no API key or API URL")
        return SonaraClient(self.api_url, self.api_key)

    def handle(self, method: str, path: str, headers: dict[str, str], body: bytes) -> tuple[int, dict[str, Any]]:
        """Process one HTTP request from Sonara and return ``(status, json)``.

        ``path`` is the request path as received, with its query string: the signature covers it.
        """
        target, _, query = path.partition("?")
        if target == "/manifest.json" and method.upper() == "GET" and self.manifest is not None:
            return 200, self.manifest
        if not target.startswith(PREFIX):
            return 404, {"error": "not found"}
        if target.startswith(STORAGE_PREFIX):
            answer = store.handle(self, method, path, headers, body)
            if answer.headers.get("Content-Type") != "application/json":
                if answer.close is not None:
                    answer.close()
                return 400, {"error": "a binary answer: use handle_raw() or handle_stream()"}
            return answer.status, json.loads(answer.read())
        route = target[len(PREFIX) :]
        first_activation = route == "/activate" and self.secret is None
        if first_activation and not self.insecure_activation:
            self._explain()
            return 401, {"error": "no module secret: set SONARA_MODULE_SECRET (see the module's connection details)"}
        if first_activation:
            logger.warning("accepting an unsigned activation (insecure_activation is on: for development only)")
        elif self.secret is None or not verify(self.secret, headers, method, path, body):
            return 401, {"error": "bad signature"}
        try:
            data = json.loads(body) if body else {}
        except ValueError:
            return 400, {"error": "not JSON"}
        lower = {k.lower(): v for k, v in headers.items()}
        request = Request(method=method.upper(), path=route, body=data if isinstance(data, dict) else {},
                          user_id=lower.get("x-sonara-user"), headers=lower,
                          query=dict(parse_qsl(query, keep_blank_values=True)))  # fmt: skip
        try:
            return self._route(request)
        except NotFound as exc:
            return 404, {"error": str(exc) or "not found"}
        except Exception as exc:  # a handler failed: Sonara records it and retries hooks
            logger.exception("module handler failed", extra={"path": route})
            return 500, {"error": str(exc)[:300]}

    def _explain(self) -> None:
        """Say once, in the log, why activation is refused and how to fix it."""
        if not self._explained:
            self._explained = True
            logger.warning(ACTIVATION_HELP)

    def handle_raw(
        self, method: str, path: str, headers: dict[str, str], body: bytes
    ) -> tuple[int, dict[str, str], bytes]:
        """Like :meth:`handle`, for any HTTP server: ``(status, headers, body bytes)``.

        It also answers ``GET /sonara/v1/assets/<path>`` (signed) with the bytes of that file in ``assets_dir``.
        Sonara downloads custom component files this way when the manifest's ``assets`` has no ``base_url``.
        """
        target = path.partition("?")[0]
        prefix = PREFIX + "/assets/"
        if target.startswith(STORAGE_PREFIX):
            answer = store.handle(self, method, path, headers, body)
            try:
                return answer.status, answer.headers, answer.read()
            except store.StreamFailed:
                return _json(503, {"error": "unavailable", "message": "The storage service stopped answering."})
        if self.assets_dir is not None and method.upper() == "GET" and target.startswith(prefix):
            if self.secret is None or not verify(self.secret, headers, method, path, body):
                return _json(401, {"error": "bad signature"})
            found = self._asset(target[len(prefix) :])
            return (200, {"Content-Type": found[1]}, found[0]) if found else _json(404, {"error": "no such file"})
        return _json(*self.handle(method, path, headers, body))

    def handle_stream(self, method: str, path: str, headers: dict[str, str], body: Any) -> store.Response:
        """Like :meth:`handle_raw`, with streamed bodies: ``body`` is bytes, a file object or an iterable of chunks,
        and the answer's ``body`` is an iterable of chunks (call ``close()`` when done). Storage calls need it for
        large uploads and reads; everything else is answered as by :meth:`handle_raw`. If iterating the answer
        raises :class:`~sonara_sdk.storage.StreamFailed`, close the connection (the client sees a short answer)."""
        if path.partition("?")[0].startswith(STORAGE_PREFIX):
            return store.handle(self, method, path, headers, body)
        raw = body if isinstance(body, bytes) else b"".join(store._body_chunks(body))
        status, answer_headers, data = self.handle_raw(method, path, headers, raw[: _body_limit(path)])
        return store.Response(status, answer_headers, [data])

    def _asset(self, path: str) -> tuple[bytes, str] | None:
        """A file of ``assets_dir`` and its content type; None for names Sonara never asks for, or files outside."""
        content_type = asset_type(path)
        if self.assets_dir is None or content_type is None or not ASSET_PATH.fullmatch(path):
            return None
        root = Path(self.assets_dir).resolve()
        file = (root / path).resolve()  # follows links: a link out of the folder ends up outside root
        if not file.is_relative_to(root) or not file.is_file():
            return None
        return file.read_bytes(), content_type

    def _route(self, request: Request) -> tuple[int, dict[str, Any]]:
        route, body = request.path, request.body
        if route == "/activate" and request.method == "POST":
            with self._lock:
                self.secret = body.get("secret") or self.secret
                self.api_key = body.get("api_key") or self.api_key
                self.api_url = body.get("api_url") or self.api_url
                self.config = dict(body.get("config") or {})
            for activated in self._on_activate:
                activated(body)
            return 200, {}
        if route == "/configure" and request.method == "POST":
            self.config = dict(body.get("config") or {})
            for configured in self._on_configure:
                configured(self.config)
            return 200, {}
        if route in ("/deactivate", "/uninstall"):
            return 200, {}
        if route == "/health":
            report = self._health() if self._health else {"status": "ok"}
            return 200, {"version": self.version, **report}
        if route == "/hooks" and request.method == "POST":
            event = HookEvent(id=str(body.get("id")), type=str(body.get("type")), version=int(body.get("version") or 1),
                              ts=str(body.get("ts")), user_id=body.get("user_id"), payload=dict(body.get("payload") or {}))  # fmt: skip
            self.state["events"].append(event.type)
            for fn in self._hooks.get(event.type, []) + self._hooks.get("*", []):
                fn(event)
            return 200, {"ok": True}
        if route.startswith("/ui/") and request.method == "GET":
            handler = self._ui.get(route[3:])
            return (200, _plain(handler(request))) if handler else (404, {"error": "no such page"})
        if route.startswith("/actions/") and request.method == "POST":
            handler = self._actions.get(route[len("/actions/") :])
            if handler is None:
                return 404, {"error": "no such action"}
            result = handler(request)
            return 200, _plain(result) if isinstance(result, dict) else {"message": str(result or "Done.")}
        if route.startswith("/provider/") and request.method == "POST":
            handler = self._provider.get(route[len("/provider/") :])
            return (200, _plain(handler(request))) if handler else (404, {"error": "not supported"})
        if route.startswith("/automation/actions/") and request.method == "POST":
            return self._automation(request, route[len("/automation/actions/") :])
        if route.startswith("/blend/") and request.method == "POST":
            return self._blend_call(request, route[len("/blend/") :])
        if route.startswith("/insights/") and request.method == "POST":
            return self._insights_call(request, route[len("/insights/") :])
        if route == "/recognition/identify" and request.method == "POST":
            return (200, _plain(self._identify(request))) if self._identify else (404, {"error": "not supported"})
        return 404, {"error": "not found"}

    def _automation(self, request: Request, action_id: str) -> tuple[int, dict[str, Any]]:
        found = self._automation_actions.get(action_id)
        if found is None:
            return 404, {"error": {"code": "unknown_action", "message": f"No action {action_id!r}.", "retry": False}}
        spec, handler = found
        call = flow.ActionRequest(action=action_id, config=dict(request.body.get("config") or {}),
                                  context=flow.AutomationContext.from_dict(request.body.get("context")),
                                  headers=request.headers)  # fmt: skip
        if call.dry_run and not spec.get("dry_run"):  # Sonara skips these in test runs; never run them in one
            return 200, {"outputs": {}, "would": f"Run {spec['label']} (it doesn't support test runs)"}
        try:
            return 200, flow.answer(handler(call))
        except flow.ActionError as exc:
            return 200, exc.to_dict()

    def _blend_call(self, request: Request, rest: str) -> tuple[int, dict[str, Any]]:
        key, _, operation = rest.partition("/")
        found = self._blend.get(key)
        if found is None:
            return 404, {"error": "no such Blend extension"}
        spec, handler = found
        if operation != blend.KINDS[spec["kind"]]:
            return 404, {"error": "not supported"}
        call = blend.BlendRequest(request.body, key=key, kind=spec["kind"], user_id=request.user_id,
                                  headers=request.headers)  # fmt: skip
        result = handler(call)
        if isinstance(result, bytes | bytearray) and spec["kind"] == "artwork":
            answer: dict[str, Any] = dict(blend.png_answer(bytes(result)))
        else:
            answer = _plain(result) if result is not None else {}
        problems = blend.answer_problems({**request.body, "kind": spec["kind"]}, answer)
        if problems:
            logger.warning("Sonara will drop this answer of Blend extension %s: %s", key, "; ".join(problems[:5]))
        return 200, answer

    def _insights_call(self, request: Request, rest: str) -> tuple[int, dict[str, Any]]:
        key, _, operation = rest.partition("/")
        found = self._insights.get(key)
        if found is None:
            return 404, {"error": "no such Insights extension"}
        spec, handler = found
        if operation != insights.KINDS[spec["kind"]]:
            return 404, {"error": "not supported"}
        call = insights.InsightsRequest(request.body, key=key, kind=spec["kind"], user_id=request.user_id,
                                        headers=request.headers)  # fmt: skip
        result = handler(call)
        if isinstance(result, str | bytes | bytearray) and spec["kind"] == "export":
            answer = insights.file_answer(result)
        else:
            answer = _plain(result) if result is not None else {}
        # known=None: the names of labels may have been sent with an earlier call
        problems = insights.answer_problems({**request.body, "kind": spec["kind"]}, answer, spec, known=None)
        if problems:
            logger.warning("Sonara will drop this answer of Insights extension %s: %s", key, "; ".join(problems[:5]))
        return 200, answer

    def serve(self, host: str = "0.0.0.0", port: int = 8080) -> None:
        """Run a small threaded HTTP server (standard library only)."""
        self.server(host, port).serve_forever()

    def server(self, host: str = "0.0.0.0", port: int = 8080) -> ThreadingHTTPServer:
        """The HTTP server :meth:`serve` runs, bound but not started (``serve_forever()`` starts it)."""
        module = self
        if self.secret is None and not self.insecure_activation:
            self._explain()

        class _Handler(BaseHTTPRequestHandler):
            def _do(self) -> None:
                if self.path.partition("?")[0].startswith(STORAGE_PREFIX):
                    self._stream()
                    return
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(min(length, _body_limit(self.path))) if length else b""
                status, headers, raw = module.handle_raw(self.command, self.path, dict(self.headers), body)
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _stream(self) -> None:
                """Storage calls: the body is read as the provider consumes it, the answer sent as it's read."""
                answer = module.handle_stream(self.command, self.path, dict(self.headers), _request_body(self))
                try:
                    self.send_response(answer.status)
                    for name, value in answer.headers.items():
                        self.send_header(name, value)
                    self.end_headers()
                    for chunk in answer.body:
                        self.wfile.write(chunk)
                except (store.StreamFailed, OSError) as exc:
                    logger.warning("storage answer cut short", extra={"path": self.path.partition("?")[0],
                                                                       "reason": str(exc)[:200]})  # fmt: skip
                finally:
                    self.close_connection = True
                    if answer.close is not None:
                        answer.close()

            do_GET = do_POST = do_PUT = _do

            def log_message(self, format: str, *args: Any) -> None:
                logger.info("%s %s", self.command, self.path)

        return ThreadingHTTPServer((host, port), _Handler)


STORAGE_PREFIX = PREFIX + "/storage/"


def _body_limit(path: str) -> int:
    return MAX_INSIGHTS_BODY if path.startswith(PREFIX + "/insights/") else MAX_BODY


def _capabilities(provider: Any) -> list[str]:
    """What a storage provider object implements (never server_side_copy, which must be declared)."""
    names = ["list", "head", "read", "range_read"]
    names += [m for m in ("write", "delete", "usage") if callable(getattr(provider, m, None))]
    return names


def _request_body(handler: BaseHTTPRequestHandler) -> Iterator[bytes]:
    """The request body as chunks: Content-Length or chunked transfer encoding."""
    if "chunked" in (handler.headers.get("Transfer-Encoding") or "").lower():
        yield from _dechunk(handler.rfile)
        return
    remaining = int(handler.headers.get("Content-Length") or 0)
    while remaining > 0:
        chunk = handler.rfile.read(min(remaining, store.CHUNK))
        if not chunk:
            raise ConnectionError("the request body ended early")
        remaining -= len(chunk)
        yield chunk


def _dechunk(rfile: Any) -> Iterator[bytes]:
    while True:
        line = rfile.readline(1024)
        if not line:
            raise ConnectionError("the request body ended early")
        try:
            size = int(line.split(b";", 1)[0].strip(), 16)
        except ValueError:
            raise store.InvalidRequest("The request body's chunked encoding is broken.") from None
        if size == 0:
            while rfile.readline(1024) not in (b"\r\n", b"\n", b""):
                pass
            return
        while size > 0:
            chunk = rfile.read(min(size, store.CHUNK))
            if not chunk:
                raise ConnectionError("the request body ended early")
            size -= len(chunk)
            yield chunk
        rfile.readline(1024)  # the CRLF after each chunk


def _json(status: int, data: dict[str, Any]) -> tuple[int, dict[str, str], bytes]:
    return status, {"Content-Type": "application/json"}, json.dumps(data).encode()


def _plain(value: Any) -> dict[str, Any]:
    if hasattr(value, "to_dict"):
        return dict(value.to_dict())
    return dict(value) if isinstance(value, dict) else {"result": value}
