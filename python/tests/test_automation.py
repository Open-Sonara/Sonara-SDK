"""Sonara Flow automation in the Python SDK: declaring and handling workflow actions, firing triggers, the manifest
checks and the mock server, tested against the protocol description."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sonara_sdk import ActionError, ActionResult, Manifest, Module, SonaraAPIError, SonaraClient, automation
from sonara_sdk.automation import field, option, produced
from sonara_sdk.testing import MockSonara, SonaraHarness

PROTOCOL = json.loads((Path(__file__).resolve().parents[2] / "protocol" / "module-protocol-v1.json").read_text("utf-8"))


def podcasts() -> Module:
    module = Module("community.example.podcasts", secret=None, api_key=None, api_url=None)
    module.automation_trigger("new_episode", label="New episode", produces=[produced("title", "text", "Title")])

    @module.automation_action("tag", label="Tag the episode", fields=[field("tag", "Tag", required=True),
                                                                      field("token", "Token", secret=True)],
                              produces=[produced("tagged", "boolean", "Tagged")], dry_run=True, idempotent=True,
                              timeout_ms=5000)  # fmt: skip
    def tag(request):  # type: ignore[no-untyped-def]
        if request.dry_run:
            return ActionResult({"tagged": False}, would=f"Tag as {request.config['tag']}")
        if request.config["tag"] == "full":
            raise ActionError("quota", "Out of quota.", retry=True)
        module.state.setdefault("tagged", []).append((request.config["tag"], request.execution_id, request.user_id))
        return {"tagged": True}

    @module.automation_action("purge", label="Purge downloads", destructive=True,
                              fields=[field("confirm_permanent", "Delete for good", "boolean")])  # fmt: skip
    def purge(request):  # type: ignore[no-untyped-def]
        module.state["purged"] = True
        return None

    @module.automation_action("is_long", label="Is it long?", fields=[field("minutes", "Minutes", "number")],
                              produces=[produced("matched", "boolean", "Matched")], dry_run=True)  # fmt: skip
    def is_long(request):  # type: ignore[no-untyped-def]
        return {"matched": float(request.config.get("minutes") or 0) > 60}

    return module


def test_the_protocol_section_matches() -> None:
    section = PROTOCOL["automation"]
    assert section["id_pattern"] == automation.ID.pattern
    assert section["field_key_pattern"] == automation.FIELD_KEY.pattern
    assert section["produced_path_pattern"] == automation.PRODUCED_PATH.pattern
    assert list(section["field_types"]) == list(automation.FIELD_TYPES)
    assert list(section["field_keys"]) == list(automation.FIELD_KEYS)
    assert list(section["value_types"]) == list(automation.VALUE_TYPES)
    assert list(section["trigger_keys"]) == list(automation.TRIGGER_KEYS)
    assert list(section["action_keys"]) == list(automation.ACTION_KEYS)
    assert list(section["reserved_field_keys"]) == list(automation.RESERVED_FIELD_KEYS)
    assert list(section["scopes"]) == list(automation.SCOPES)
    assert (section["max_triggers"], section["max_actions"], section["max_fields"]) == (
        automation.MAX_TRIGGERS, automation.MAX_ACTIONS, automation.MAX_FIELDS)  # fmt: skip
    timeout = section["timeout_ms"]
    assert (timeout["minimum"], timeout["maximum"], timeout["default"]) == automation.TIMEOUT_MS
    assert section["permissions"] == {"triggers": "automation:triggers", "actions": "automation:actions"}
    actions = section["actions"]
    assert actions["path"] == automation.ACTION_PATH and actions["signed"] is True
    assert list(actions["context_fields"]) == list(automation.CONTEXT_FIELDS)
    assert actions["response_fields"] == ["outputs", "would", "error"]
    assert actions["error_fields"] == ["code", "message", "retry"]
    assert actions["max_response_bytes"] == automation.MAX_RESPONSE_BYTES
    events = section["events"]
    assert events["path"] == automation.EVENTS_PATH and events["scope"] == "automation:events"
    assert events["fields"] == ["trigger", "payload", "user_id", "execution_id"]
    assert events["max_payload_bytes"] == automation.MAX_PAYLOAD_BYTES
    assert list(events["reserved_payload_keys"]) == list(automation.RESERVED_PAYLOAD_KEYS)
    assert list(PROTOCOL["sonara_permissions"]) == list(automation.SONARA_PERMISSIONS)
    assert PROTOCOL["permissions"]["automation:triggers"]["scopes"] == ["automation:events"]


def test_actions_are_declared_and_handled_like_sonara_calls_them() -> None:
    module = podcasts()
    section = module.automation_manifest()
    assert [t["id"] for t in section["triggers"]] == ["new_episode"]
    assert [(a["id"], a["dry_run"], a["destructive"]) for a in section["actions"]] == [
        ("tag", True, False), ("purge", False, True), ("is_long", True, False)]  # fmt: skip
    assert section["actions"][0]["timeout_ms"] == 5000 and section["actions"][0]["fields"][1]["secret"] is True
    harness = SonaraHarness(module)
    assert harness.automation("tag", {"tag": "news"}, execution_id="ex1") == {"outputs": {"tagged": True}}
    assert module.state["tagged"] == [("news", "ex1", "u1")]
    assert harness.automation("tag", {"tag": "news"}, dry_run=True) == {"outputs": {"tagged": False},
                                                                        "would": "Tag as news"}  # fmt: skip
    assert len(module.state["tagged"]) == 1  # a dry run changed nothing
    assert harness.automation("tag", {"tag": "full"}) == {"error": {"code": "quota", "message": "Out of quota.",
                                                                    "retry": True}}  # fmt: skip
    assert harness.automation("is_long", {"minutes": 75}) == {"outputs": {"matched": True}}  # a condition
    # An action without dry-run support is never run in a test run.
    answer = harness.automation("purge", {"confirm_permanent": True}, dry_run=True)
    assert answer["outputs"] == {} and "purged" not in module.state
    assert harness.automation("purge", {"confirm_permanent": True}) == {"outputs": {}}
    assert module.state["purged"] is True
    assert harness.automation("nope")["error"]["code"] == "unknown_action"
    # Unsigned calls are refused like any request.
    status, _ = harness.call("POST", "/automation/actions/tag", {"action": "tag", "config": {"tag": "x"}},
                             signed=False)  # fmt: skip
    assert status == 401


def test_the_manifest_checks_the_automation_section() -> None:
    module = podcasts()
    manifest = Manifest(id=module.id, name="Podcasts", version="1.0.0", entrypoint="http://podcasts:8080",
                        automation=module.automation_manifest())  # fmt: skip
    assert manifest.check() == ["automation.triggers need the automation:triggers permission",
                                "automation.actions need the automation:actions permission"]  # fmt: skip
    manifest.permissions = ["automation:triggers", "automation:actions"]
    assert manifest.check() == []
    assert manifest.to_dict()["automation"]["actions"][0]["id"] == "tag"
    broken = module.automation_manifest()
    broken["actions"][0]["id"] = "has.dot"
    broken["actions"][0]["fields"].append(field("retry", "Retry"))
    broken["actions"][0]["fields"].append(field("mode", "Mode", "select"))
    broken["actions"][0]["fields"].append(field("when", "When", "condition"))
    broken["actions"][1]["permission"] = "flow.nonsense"
    broken["actions"][1]["timeout_ms"] = 90_000
    broken["actions"][2]["fields"][0]["show_if"] = {"field": "ghost", "equals": 1}
    broken["triggers"].append(dict(broken["triggers"][0]))
    broken["triggers"][0]["produces"].append(produced("Bad Path", "text", "x"))
    manifest.automation = broken
    problems = manifest.check()
    for expected in ("automation.triggers: an id is used twice", "automation.actions.0.id",
                     "automation.actions.0.fields.2.key", "automation.actions.0.fields.3: select fields need options",
                     "automation.actions.0.fields.4.type", "automation.actions.1.permission",
                     "automation.actions.1.timeout_ms", "automation.actions.2.fields.0.show_if",
                     "automation.triggers.0.produces.1.path"):  # fmt: skip
        assert any(p.startswith(expected) for p in problems), expected
    assert field("mode", "Mode", "select", options=[option("a", "A")])["options"] == [{"value": "a", "label": "A"}]
    static = Manifest(id=module.id, name="Podcasts", version="1.0.0", runtime="static",
                      automation={"triggers": [], "actions": []}, permissions=[])  # fmt: skip
    assert static.check() == ["a static module has no service, so it can't have: automation"]  # like Sonara
    static.automation = None
    assert static.check() == []


def test_firing_triggers_through_the_mock_server() -> None:
    module = podcasts()
    with MockSonara() as sonara:
        sonara.triggers = {"new_episode"}
        module.api_key, module.api_url = sonara.api_key, sonara.url + "/api/v1"
        answer = module.fire("new_episode", {"title": "Ep. 1"}, execution_id="ex1")
        assert answer["accepted"] is True and answer["listening"] is True
        assert sonara.fired[0] | {"event_id": None} == {"event_id": None, "trigger": "new_episode",
                                                         "payload": {"title": "Ep. 1"}, "user_id": None,
                                                         "execution_id": "ex1"}  # fmt: skip
        client = SonaraClient(sonara.url + "/api/v1", sonara.api_key)
        with pytest.raises(SonaraAPIError) as unknown:
            client.fire_trigger("other")
        assert unknown.value.status == 422 and "trigger" in unknown.value.fields
        with pytest.raises(SonaraAPIError) as reserved:
            client.fire_trigger("new_episode", {"user_id": "x"})
        assert "payload" in reserved.value.fields
        with pytest.raises(SonaraAPIError) as large:
            client.fire_trigger("new_episode", {"blob": "x" * 70_000})
        assert large.value.status == 413
        assert client.fire_trigger("new_episode", user_id="u2")["accepted"] is True
        assert sonara.fired[-1]["user_id"] == "u2"
