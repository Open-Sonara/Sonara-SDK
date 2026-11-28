"""The SDK's vocabularies and signature match Sonara's module protocol description (protocol/)."""

from __future__ import annotations

import json
from pathlib import Path

from sonara_sdk import sign, ui
from sonara_sdk.manifest import CAPABILITIES, EVENTS, FRONTEND_KEYS, PERMISSIONS, UNSUPPORTED_CAPABILITIES

PROTOCOL = json.loads((Path(__file__).resolve().parents[2] / "protocol" / "module-protocol-v1.json").read_text("utf-8"))


def test_vocabularies() -> None:
    assert PROTOCOL["protocol_version"] == "1"
    assert set(PROTOCOL["permissions"]) == PERMISSIONS
    assert set(PROTOCOL["events"]) == EVENTS
    assert set(PROTOCOL["capabilities"]) == CAPABILITIES
    assert {c for c, v in PROTOCOL["capabilities"].items() if not v["supported"]} == UNSUPPORTED_CAPABILITIES
    assert list(PROTOCOL["frontend_keys"]) == list(FRONTEND_KEYS)


def test_block_helpers_cover_every_block_type() -> None:
    made = [ui.heading("h"), ui.text("t"), ui.stats(("a", "1")), ui.list_(ui.item("x")), ui.table(["a"], [["1"]]),
            ui.tracks("t1"), ui.badge("b"), ui.link("l", "/x"), ui.button("b", "go"), ui.divider()]  # fmt: skip
    assert [b["type"] for b in made] == PROTOCOL["block_types"]
    assert set(PROTOCOL["badge_tones"]) == {"neutral", "good", "warning", "bad"}


def test_signature_vector() -> None:
    v = PROTOCOL["signature"]["vector"]
    assert sign(v["secret"], v["timestamp"], v["method"], v["path"], v["body"].encode()) == v["signature"]
