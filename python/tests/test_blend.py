"""Sonara Blend extensions: declared and answered like Sonara calls them, made-up requests, and answers checked the way
Sonara checks them."""

from __future__ import annotations

import base64
import json
import logging
import time
from typing import Any

import pytest

from sonara_sdk import BlendRequest, Manifest, Module, blend, sign
from sonara_sdk.testing import SonaraHarness, solid_png

MOST = {"type": "number", "title": "Highest energy", "default": 0.5, "minimum": 0, "maximum": 1}


def answers(module: Module) -> None:
    """One extension of every kind, each answering something Sonara would use."""

    @module.blend_extension("calm_evening", kind="strategy", label="Calm evening", fields={"most": MOST})
    def calm_evening(request: BlendRequest) -> dict[str, Any]:
        most = request.config["most"]
        scores = {}
        for recording in request.recordings:
            liked = sum(recording["weights"].values()) / max(1, len(recording["weights"]))
            energy = recording["sound"].get("energy", 0.5)
            scores[recording["ref"]] = round(liked * (1.0 if energy <= most else 0.3), 3)
        return {"scores": scores}

    @module.blend_extension("overlap", kind="compatibility", label="Overlap")
    def overlap(request: BlendRequest) -> dict[str, Any]:
        people = request.participants
        pairs = []
        for i, a in enumerate(people):
            for b in people[i + 1 :]:
                shared = set(a["genres"]) & set(b["genres"])
                pairs.append({"members": [a["ref"], b["ref"]], "overall": 100 * len(shared) / 4,
                              "categories": {"genres": 25 * len(shared)}})  # fmt: skip
        return {
            "overall": sum(p["overall"] for p in pairs) / len(pairs),
            "categories": {"habits": None},
            "pairs": pairs,
        }

    @module.blend_extension("no_live", kind="rule", label="No live recordings")
    def no_live(request: BlendRequest) -> dict[str, Any]:
        return {"exclude": [r["ref"] for r in request.recordings if r["version_type"] == "live"]}

    @module.blend_extension("majority", kind="voting", label="Majority")
    def majority(request: BlendRequest) -> dict[str, Any]:
        keep = {}
        for recording in request.recordings:
            counts = recording["counts"]
            keep[recording["ref"]] = counts.get("like", 0) + counts.get("love", 0) >= counts.get("dislike", 0)
        return {"keep": keep}

    @module.blend_extension("facts", kind="statistics", label="Facts")
    def facts(request: BlendRequest) -> dict[str, Any]:
        first = request.participants[0]
        return {"cards": [{"label": "Favorite decade", "value": max(first["decades"], key=first["decades"].get),
                           "member": first["ref"]},
                          {"label": "People", "value": len(request.participants), "detail": "who allow extensions"}]}  # fmt: skip

    @module.blend_extension("quiz", kind="challenge", label="Quiz")
    def quiz(request: BlendRequest) -> dict[str, Any]:
        people, recordings = request.participants, request.recordings
        return {"questions": [
            {"prompt": "Who likes this one most?", "options": [{"member": p["ref"]} for p in people], "correct": 0},
            {"prompt": "Which is from the 1990s?", "options": [{"recording": r["ref"]} for r in recordings[:3]],
             "correct": 1, "explanation": None},
            {"prompt": "Guess the genre", "options": [{"text": "Rock"}, {"text": "Jazz"}], "correct": 1},
        ][: request["count"]]}  # fmt: skip

    @module.blend_extension("poster", kind="artwork", label="Poster", timeout_ms=8000)
    def poster(request: BlendRequest) -> bytes:
        return solid_png(256, (request["colors"] or ["#000000"])[0])

    @module.blend_extension("elsewhere", kind="taste_profile", label="Listening elsewhere")
    def elsewhere(request: BlendRequest) -> dict[str, Any]:
        assert request.user_id is not None
        return {"artists": [{"name": "Nina Simone", "weight": 12}, {"musicbrainz_id": None, "id": None, "weight": 3}],
                "decades": {"1960": 5}, "languages": {"en": 1}, "moods": {"Calm": 2}}  # fmt: skip


def make() -> tuple[Module, SonaraHarness]:
    module = Module("community.example.blend", secret="s3cret")
    answers(module)
    return module, SonaraHarness(module)


def test_the_manifest_section_is_built_from_the_extensions() -> None:
    module, _ = make()
    section = module.blend_manifest()
    assert [(e["key"], e["kind"]) for e in section] == [
        ("calm_evening", "strategy"), ("overlap", "compatibility"), ("no_live", "rule"), ("majority", "voting"),
        ("facts", "statistics"), ("quiz", "challenge"), ("poster", "artwork"), ("elsewhere", "taste_profile"),
    ]  # fmt: skip
    assert section[0] == {"key": "calm_evening", "kind": "strategy", "label": "Calm evening", "fields": {"most": MOST}}
    assert section[6]["timeout_ms"] == 8000 and "fields" not in section[7]
    manifest = Manifest(id=module.id, name="Blend", version="1.0.0", entrypoint="http://blend:8080",
                        minimum_sonara_version="1.14.0", permissions=["blend:extend"], blend_extensions=section)  # fmt: skip
    assert manifest.check() == []
    with pytest.raises(ValueError, match="kind"):
        module.blend_extension("odd", kind="cards", label="Odd")
    with pytest.raises(ValueError, match="2-32"):
        module.blend_extension("Odd", kind="rule", label="Odd")
    with pytest.raises(ValueError, match="no fields"):
        module.blend_extension("mine", kind="taste_profile", label="Mine", fields={"most": MOST})


@pytest.mark.parametrize("kind", list(blend.KINDS))
def test_every_kind_answers_what_sonara_takes(kind: str) -> None:
    module, harness = make()
    key = next(e["key"] for e in module.blend_manifest() if e["kind"] == kind)
    result = harness.blend(key)
    assert result.status == 200 and result.problems == [], result.problems
    assert result.request["kind"] == kind
    if kind == "strategy":
        assert result.request["config"] == {"most": 0.5}  # the fields' defaults
        assert set(result.body["scores"]) == {r["ref"] for r in result.request["recordings"]}
    if kind == "artwork":
        assert blend.png_size(base64.b64decode(result.body["png"])) == (256, 256)


def test_requests_follow_the_protocol() -> None:
    for kind in blend.KINDS:
        request = blend.sample_request(kind, participants=2)
        if kind == blend.PERSONAL:
            assert list(request) == list(blend.TASTE_PROFILE_REQUEST_FIELDS)
            continue
        assert list(request) == [*blend.REQUEST_FIELDS, *blend.KIND_REQUEST_FIELDS[kind]]
        assert list(request["blend"]) == list(blend.BLEND_FIELDS)
        for person in request.get("participants", []):
            assert set(person) == {"ref", "confidence", *blend.PARTS[kind]}
            for part in blend.PARTS[kind]:
                if part not in ("sound", "habits"):
                    assert len(person[part]) <= blend.TOP[part]
                    assert all(0 < share <= 1 for share in person[part].values())
        if kind in ("strategy", "rule", "challenge"):
            assert all(list(r) == list(blend.RECORDING_FIELDS) for r in request["recordings"])
        if kind == "voting":
            assert request["voters"] == 2
            assert all(set(r["counts"]) <= set(blend.VOTES) for r in request["recordings"])
    assert blend.sample_request("artwork", size=5000, colors=["#123456", "red"])["size"] == 2048
    assert blend.sample_request("artwork", colors=["#123456", "red"])["colors"] == ["#123456"]
    with pytest.raises(ValueError, match="two"):
        blend.sample_request("compatibility", participants=1)
    with pytest.raises(ValueError, match="unknown kind"):
        blend.sample_request("cards")


def test_calls_are_signed_and_routed_by_operation() -> None:
    module, harness = make()
    request = blend.sample_request("rule")
    assert harness.call("POST", "/blend/no_live/filter", request)[0] == 200
    assert harness.call("POST", "/blend/no_live/filter", request, signed=False)[0] == 401
    path, raw = "/sonara/v1/blend/no_live/filter", json.dumps(request).encode()
    ts = str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    assert module.handle("POST", path, headers, raw.replace(b'"live"', b'"remix"'))[0] == 401  # changed after signing
    assert harness.call("POST", "/blend/no_live/rank", request) == (404, {"error": "not supported"})
    assert harness.call("POST", "/blend/nothing/filter", request) == (404, {"error": "no such Blend extension"})
    assert harness.call("GET", "/blend/no_live/filter")[0] == 404


def test_a_taste_profile_is_asked_about_one_person() -> None:
    module = Module("community.example.mine", secret="s3cret")
    seen: list[BlendRequest] = []

    @module.blend_extension("elsewhere", kind="taste_profile", label="Listening elsewhere")
    def elsewhere(request: BlendRequest) -> dict[str, Any]:
        seen.append(request)
        return {"genres": [{"name": "Jazz", "weight": 1}]}

    result = SonaraHarness(module).blend("elsewhere", user_id="7b0c6a1e-0000-4000-8000-000000000001")
    assert result.status == 200 and result.problems == []
    assert seen[0].user_id == "7b0c6a1e-0000-4000-8000-000000000001"
    assert dict(seen[0]) == {"version": 1, "kind": "taste_profile"} and seen[0].config == {}
    assert seen[0].key == "elsewhere" and seen[0].kind == "taste_profile"


def test_an_answer_sonara_would_drop_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    module = Module("community.example.wrong", secret="s3cret")

    @module.blend_extension("wrong", kind="strategy", label="Wrong")
    def wrong(request: BlendRequest) -> dict[str, Any]:
        return {"scores": {"r999": 2}}

    with caplog.at_level(logging.WARNING, logger="sonara_sdk.module"):
        result = SonaraHarness(module).blend("wrong")
    assert result.status == 200 and result.body == {"scores": {"r999": 2}}  # sent anyway: Sonara decides
    assert result.problems == ["scores: not a recording of this request", "scores.r999: a number from 0 to 1"]
    assert "Sonara will drop this answer of Blend extension wrong" in caplog.text


def test_a_failing_handler_answers_an_error() -> None:
    module = Module("community.example.broken", secret="s3cret")

    @module.blend_extension("broken", kind="statistics", label="Broken")
    def broken(request: BlendRequest) -> dict[str, Any]:
        raise RuntimeError("the database is gone")

    result = SonaraHarness(module).blend("broken")
    assert result.status == 500 and result.problems == ["HTTP 500: {'error': 'the database is gone'}"]


def problems(kind: str, answer: Any, **sample: Any) -> list[str]:
    return blend.answer_problems(blend.sample_request(kind, **sample), answer)


def test_answers_are_checked_like_sonara_checks_them() -> None:
    assert problems("rule", []) == ["the answer is not a JSON object"]
    assert problems("rule", {}) == ["exclude: required: a list"]
    assert problems("rule", {"exclude": None}) == ["exclude: must be a list"]
    assert problems("rule", {"exclude": ["r1", "r" * 17, 3]}) == [
        "exclude.1: a reference of at most 16 characters", "exclude.2: a reference of at most 16 characters"]  # fmt: skip
    assert problems("rule", {"exclude": [], "anything": "else"}) == []  # fields Sonara doesn't know are ignored
    assert problems("strategy", {"scores": {}}) == ["scores: an object of 1 to 500 entries"]
    assert problems("strategy", {"scores": {"r1": True, "r2": "0.5", "r3": 1, "r4": float("nan")}}) == [
        "the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"]  # fmt: skip
    assert problems("strategy", {"scores": {"r1": True, "r2": "0.5", "r3": 1}}) == [
        "scores.r1: a number from 0 to 1", "scores.r2: a number from 0 to 1"]  # fmt: skip
    assert problems("voting", {"keep": {"r1": 1, "r2": False}}) == ["keep.r1: true or false"]
    # people only where participants were sent
    assert problems("compatibility", {"overall": None}) == []
    assert problems("compatibility", {}) == ["overall: required (a number from 0 to 100, or null)"]
    assert problems("compatibility", {"overall": 101, "categories": {"vibes": 1, "eras": None}, "pairs": [
        {"members": ["m1", "m1"]}, {"members": ["m1", "m2"], "overall": -1}, {"members": ["m2", "m1"]},
        {"members": ["m1", "m9"]}, {"members": ["m1"]}]}) == [
        "overall: a number from 0 to 100, or null", "categories: unknown category 'vibes'",
        "pairs.0: the same people twice", "pairs.1.overall: a number from 0 to 100, or null",
        "pairs.2: the same people twice", "pairs.3.members.1: not a participant of this request",
        "pairs.4.members: a list of two participants"]  # fmt: skip
    card = {"label": "Most played", "value": 3}
    assert problems("statistics", {"cards": [card] * 13}) == ["cards: a list of 0 to 12 entries"]
    assert problems("statistics", {"cards": [
        {**card, "label": "<b></b>"}, {**card, "value": True}, {**card, "value": " "}, {**card, "member": "m4"},
        {**card, "detail": "x" * 1001}, {"value": 1}]}) == [
        "cards.0.label: needs text", "cards.1.value: text or a number", "cards.2.value: needs text",
        "cards.3.member: not a participant of this request", "cards.4.detail: text of at most 1000 characters",
        "cards.5.label: text of 1 to 200 characters"]  # fmt: skip
    question = {"prompt": "Who?", "options": [{"member": "m1"}, {"member": "m2"}], "correct": 1}
    assert problems("challenge", {"questions": [question]}) == []
    assert problems("challenge", {"questions": [
        {**question, "correct": 2}, {**question, "correct": True}, {**question, "correct": 1.0},
        {**question, "options": [{"member": "m1"}]}, {**question, "options": [{"text": "a", "member": "m1"}, {}]},
        {**question, "options": [{"text": "Rock"}, {"text": " Rock"}]},
        {**question, "options": [{"recording": "r1"}, {"recording": "r99"}, {"member": "m9"}]}]}) == [
        "questions.0.correct: no such option",
        "questions.1.correct: the index of the right option (a whole number from 0 to 5)",
        "questions.2.correct: the index of the right option (a whole number from 0 to 5)",
        "questions.3.options: a list of 2 to 6 options",
        "questions.4.options.0: one of text, member and recording",
        "questions.4.options.1: one of text, member and recording", "questions.5: an option is there twice",
        "questions.6.options.1: not a recording of this request",
        "questions.6.options.2: not a participant of this request"]  # fmt: skip
    # a challenge's recordings are the request's and those in participants' tastes
    request = blend.sample_request("challenge", recordings=3)
    sent = {r["ref"] for r in request["recordings"]}
    liked = next(r for r in request["participants"][0]["recordings"] if r not in sent)
    answer = {"questions": [{**question, "options": [{"recording": liked}, {"recording": "r1"}]}]}
    assert blend.answer_problems(request, answer) == []


def test_covers_are_square_pngs() -> None:
    def cover(data: bytes) -> list[str]:
        return problems("artwork", {"png": base64.b64encode(data).decode()})

    assert cover(solid_png(256)) == [] and cover(solid_png(2048)) == []
    assert cover(solid_png(255)) == ["png: a square of 256 to 2048 pixels"]
    assert cover(b"\xff\xd8\xff\xe0 a JPEG") == ["png: not a PNG"]
    broken = bytearray(solid_png(256))
    broken[20] ^= 1  # the header no longer matches its checksum
    assert cover(bytes(broken)) == ["png: not a PNG"]
    assert problems("artwork", {"png": "not base64!"}) == ["png: not a picture Sonara can read"]
    assert problems("artwork", {"png": ""}) == ["png: base64 of a PNG is required"]
    assert problems("artwork", blend.png_answer(solid_png(1024))) == []
    big = {"png": "A" * blend.MAX_ARTWORK_RESPONSE}
    assert "the answer is larger than 1,000,000 bytes" in problems("artwork", big)
    assert problems("statistics", {"cards": [], "padding": "x" * blend.MAX_JSON_RESPONSE}) == [
        "the answer is larger than 300,000 bytes"]  # fmt: skip


def test_taste_profiles_are_checked_like_sonara_checks_them() -> None:
    request = blend.sample_request("taste_profile")
    assert blend.answer_problems(request, {}) == []
    assert blend.answer_problems(request, {
        "artists": [{"name": "A"}, {"id": "x" * 65, "weight": -1}, "B"], "genres": None,
        "decades": {"1990": 1, "199": 1, "1990s": 2}, "languages": {"en": "a lot"}, "moods": {"calm": 2_000_000},
    }) == [
        "artists.0.weight: required: a number from 0 to 1,000,000", "artists.1.id: text of at most 64 characters",
        "artists.1.weight: required: a number from 0 to 1,000,000",
        "artists.2: an object with weight and id, musicbrainz_id or name", "genres: must be a list",
        "decades: years like 1990", "decades: years like 1990", "languages.en: a number from 0 to 1,000,000",
        "moods.calm: a number from 0 to 1,000,000",
    ]  # fmt: skip
