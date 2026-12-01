"""Recording versions (Sonara Phase 33): the manifest's version_types, and suggesting version types for tracks."""

from __future__ import annotations

from typing import Any

import pytest

from sonara_sdk import Manifest, SonaraAPIError, SonaraClient
from sonara_sdk.testing import MockSonara
from sonara_sdk.versions import clean_keywords

MUSIC_BOX = {"slug": "music_box_cover", "name": "Music box cover", "description": "A melody played on a music box",
             "category": "arrangement", "same_performance": False, "keywords": ["music box", "musicbox", "オルゴール"]}  # fmt: skip
KEYWORD_RULE = "use letters, numbers, spaces and ' & + . - (up to 60 characters)"


def _manifest(version_types: Any, permissions: list[str] | None = None, **extra: Any) -> Manifest:
    return Manifest(id="community.example.versions", name="Versions", version="1.0.0", entrypoint="http://versions:8080",
                    permissions=["versions:write"] if permissions is None else permissions, version_types=version_types,
                    **extra)  # fmt: skip


def test_version_types_are_checked_like_the_server() -> None:
    assert _manifest([MUSIC_BOX]).check() == []
    assert _manifest([{"slug": "hyperpop", "name": "Hyperpop edit"}]).check() == []  # category defaults to other
    assert _manifest([], permissions=[]).check() == []
    # versions:write alone suggests Sonara's own types: it needs no version_types
    assert _manifest([], permissions=["versions:write"]).check() == []
    assert _manifest([MUSIC_BOX], permissions=[]).check() == ["version_types need the versions:write permission"]
    assert _manifest([MUSIC_BOX, dict(MUSIC_BOX)]).check() == ["version_types: a slug is used twice"]
    assert _manifest([{**MUSIC_BOX, "slug": f"type_{n}"} for n in range(21)]).check() == ["version_types: at most 20"]
    assert _manifest({"slug": "x"}).check() == ["version_types: a list of version types"]
    assert _manifest(["cover"]).check() == ["version_types.0: an object with slug and name"]
    bad = {"slug": "8bit", "name": " ", "description": "x" * 301, "category": "genre", "same_performance": "yes",
           "pattern": ".*"}  # fmt: skip
    assert _manifest([bad]).check() == [
        "version_types.0: unknown key pattern",
        "version_types.0.slug: 2-32 lower-case letters, digits and _, starting with a letter",
        "version_types.0.name: 1-60 characters",
        "version_types.0.description: at most 300 characters",
        "version_types.0.category: one of edit, performance, arrangement, derivative, release, other",
        "version_types.0.same_performance: true or false",
    ]
    for slug in ("a", "Cover", "x" * 33, "music-box", "_cover", None):
        assert _manifest([{"slug": slug, "name": "X"}]).check()[0].startswith("version_types.0.slug:"), slug
    assert _manifest([{"slug": "x" * 32, "name": "x" * 60, "description": None}]).check() == []


def test_keywords_are_plain_words() -> None:
    assert clean_keywords(["  music   box ", "Music Box", "", "R&B", "lo-fi", "Mr. Brightside", "d'n'b"]) == (
        ["music box", "R&B", "lo-fi", "Mr. Brightside", "d'n'b"], [])  # fmt: skip
    problems = _manifest([{"slug": "regex", "name": "Regex", "keywords": [".*", "(live)", "x" * 61, 7]}]).check()
    assert problems == [
        f"version_types.0.keywords: “.*”: {KEYWORD_RULE}",
        f"version_types.0.keywords: “(live)”: {KEYWORD_RULE}",
        f"version_types.0.keywords: “{'x' * 60}”: {KEYWORD_RULE}",
        "version_types.0.keywords: 7: a word or phrase (text)",
    ]
    many = [f"word{n}" for n in range(21)]
    assert _manifest([{"slug": "many", "name": "Many", "keywords": many}]).check() == [
        "version_types.0.keywords: at most 20 keywords"]  # fmt: skip
    assert _manifest([{"slug": "one", "name": "One", "keywords": "music box"}]).check() == [
        "version_types.0.keywords: a list of at most 20 words or phrases"]  # fmt: skip


def test_static_modules_cant_add_version_types() -> None:
    static = Manifest(id="community.example.versions", name="Versions", version="1.0.0", runtime="static",
                      version_types=[MUSIC_BOX])  # fmt: skip
    assert static.check() == [
        "version_types: a static module can't add version types (it can't ask for versions:write)"]  # fmt: skip
    static.permissions = ["versions:write"]
    assert "a static module can only ask for ui:custom_code" in static.check()


def test_manifest_round_trip_and_events() -> None:
    manifest = _manifest([MUSIC_BOX], permissions=["versions:write", "events:subscribe"],
                         events=["track.alternative_imported", "track.relationship_review_requested"])  # fmt: skip
    assert manifest.check() == []
    data = manifest.to_dict()
    assert data["version_types"] == [MUSIC_BOX]
    assert Manifest.from_dict(data).version_types == [MUSIC_BOX]
    assert "version_types" not in _manifest([], permissions=[]).to_dict()


def test_client_suggests_and_withdraws_version_types() -> None:
    with MockSonara() as sonara, SonaraClient(sonara.url, sonara.api_key) as client:
        sonara.tracks.append({"id": "t1", "title": "Open Road (Music Box)", "artists": []})
        rows = client.set_version_types("t1", [{"slug": "music_box_cover", "confidence": 0.92, "evidence": "Timbre"},
                                               {"slug": "instrumental", "confidence": 0.5}])  # fmt: skip
        assert [(r["slug"], r["status"], r["origin"], r["module_id"]) for r in rows] == [
            ("music_box_cover", "confirmed", "module", "mock"), ("instrumental", "suggested", "module", "mock")]  # fmt: skip
        assert rows[1]["evidence"] == "Suggested by Mock module"
        assert rows[0]["sources"] == [
            {"origin": "module", "confidence": 0.92, "evidence": "Timbre", "module_id": "mock"}
        ]
        assert sonara.requests[-1] == ("PUT", "/api/v1/tracks/t1/version-types/module")
        # a new call replaces what the module said before
        client.set_version_types("t1", [{"slug": "instrumental", "confidence": 0.85}])
        assert [s["slug"] for s in sonara.version_types["t1"]] == ["instrumental"]
        client.clear_version_types("t1")
        assert sonara.version_types == {}
        assert sonara.requests[-1] == ("DELETE", "/api/v1/tracks/t1/version-types/module")

        with pytest.raises(SonaraAPIError) as missing:
            client.set_version_types("nope", [{"slug": "cover", "confidence": 0.9}])
        assert missing.value.status == 404
        with pytest.raises(SonaraAPIError) as too_many:
            client.set_version_types("t1", [{"slug": f"type_{n}", "confidence": 0.5} for n in range(11)])
        assert too_many.value.fields == {"types": ["at most 10"]}
        with pytest.raises(SonaraAPIError) as invalid:
            client.set_version_types("t1", [{"slug": "cover", "confidence": 1.5, "evidence": "x" * 301, "why": "?"}])
        assert set(invalid.value.fields) == {"types.0.confidence", "types.0.evidence", "types.0.why"}
        sonara.active_version_types = {"cover", "music_box_cover"}
        with pytest.raises(SonaraAPIError) as inactive:
            client.set_version_types(
                "t1", [{"slug": "cover", "confidence": 0.9}, {"slug": "retired", "confidence": 0.9}]
            )
        assert inactive.value.fields == {"types.1.slug": ["not an active version type"]}
        assert client.set_version_types("t1", []) == []
