"""Sonara Insights extensions: declared and answered like Sonara calls them, made-up requests, and answers checked the way
Sonara checks them."""

from __future__ import annotations

import base64
import json
import logging
import threading
import time
import urllib.request
from typing import Any

import pytest

from sonara_sdk import InsightsRequest, Manifest, Module, insights, sign, ui
from sonara_sdk.testing import SonaraHarness

USUAL = {"type": "integer", "title": "Minutes on a usual day", "default": 60, "minimum": 1}


def answers(module: Module) -> None:
    """One extension of every kind (and one about the server), each answering something Sonara would use."""

    @module.insights_extension("mood", kind="metric", scope="personal", label="Mood", unit="score", combine="average",
                               inputs=["listening_days"], fields={"usual": USUAL})  # fmt: skip
    def mood(request: InsightsRequest) -> dict[str, Any]:
        days = request.inputs.get("listening_days", [])
        usual = request.config["usual"]
        return {"values": [{"day": d["day"], "value": round(min(100, d["listened_ms"] / 600 / usual))} for d in days]}

    @module.insights_extension("bill", kind="metric", scope="server", label="Power", unit="money",
                               permission="storage.manage", inputs=["library_totals"], first_days=90)  # fmt: skip
    def bill(request: InsightsRequest) -> dict[str, Any]:
        assert request.first is not None and request.last is not None
        tracks = request.inputs["library_totals"]["tracks"]
        return {"values": [{"day": request["to"], "value": round(tracks / 1000, 2)},
                           {"day": request["from"], "value": None}], "currency": "EUR"}  # fmt: skip

    @module.insights_extension("tempo", kind="dimension", label="Tempo class", refresh_hours=720)
    def tempo(request: InsightsRequest) -> dict[str, Any]:
        long = [r["ref"] for r in request.recordings if (r["duration_ms"] or 0) > 200_000]
        return {"values": [{"id": "long", "label": "Long"}], "labels": {ref: ["long"] for ref in long}}

    @module.insights_extension("sleep", kind="widget", scope="personal", label="Sleep and music",
                               inputs=["listening_days", "top_genres"])  # fmt: skip
    def sleep(request: InsightsRequest) -> dict[str, Any]:
        if "listening_days" in request.withheld:
            return {"blocks": [ui.text("Allow “Days” to compare them with your sleep.")]}
        days = request.inputs["listening_days"][:7]
        minutes = [round(d["listened_ms"] / 60_000) for d in days]
        return {"title": "Last week", "blocks": [
            ui.stats(("Days", str(len(days)))),
            insights.chart("line", [d["day"] for d in days], {"Listening": minutes, "Sleep": [None] * len(days)},
                           along="day", title="Minutes"),
        ]}  # fmt: skip

    @module.insights_extension("year", kind="report", scope="server", permission="library.manage", label="The year")
    def year(request: InsightsRequest) -> dict[str, Any]:
        return {"blocks": [ui.heading("The year"), ui.table(["Month", "Added"], [["October", "12"]]), ui.divider(),
                           insights.chart("donut", ["FLAC", "MP3"], {"Share": [80, 20]}, unit="percent")]}  # fmt: skip

    @module.insights_extension("bills", kind="billing", label="My provider's bill", timeout_ms=10_000)
    def bills(request: InsightsRequest) -> dict[str, Any]:
        return {"charges": [{"provider": p["ref"], "from": "2026-11-01", "to": "2026-11-30", "amount": 4.2,
                             "currency": "EUR", "final": True} for p in request.providers]}  # fmt: skip

    @module.insights_extension("tsv", kind="export", label="Tab-separated", file="tsv",
                               fields={"head": {"type": "boolean", "title": "Names of columns", "default": True}})  # fmt: skip
    def tsv(request: InsightsRequest) -> str:
        rows = [[c["label"] for c in request["columns"]]] if request.config["head"] else []
        rows += [["" if cell is None else str(cell) for cell in row] for row in request["rows"]]
        return "\n".join("\t".join(row) for row in rows)


def make() -> tuple[Module, SonaraHarness]:
    module = Module("community.example.insight", secret="s3cret")
    answers(module)
    return module, SonaraHarness(module)


def test_the_manifest_section_is_built_from_the_extensions() -> None:
    module, _ = make()
    section = module.insights_manifest()
    assert [(e["key"], e["kind"]) for e in section] == [
        ("mood", "metric"), ("bill", "metric"), ("tempo", "dimension"), ("sleep", "widget"), ("year", "report"),
        ("bills", "billing"), ("tsv", "export"),
    ]  # fmt: skip
    assert section[0] == {"key": "mood", "kind": "metric", "label": "Mood", "scope": "personal",
                          "inputs": ["listening_days"], "fields": {"usual": USUAL}, "unit": "score",
                          "combine": "average"}  # fmt: skip
    assert section[2] == {"key": "tempo", "kind": "dimension", "label": "Tempo class", "refresh_hours": 720}
    manifest = Manifest(id=module.id, name="Insight", version="1.0.0", entrypoint="http://insight:8080",
                        minimum_sonara_version="1.15.0",
                        permissions=["insights:extend", "statistics:read", "library:read"],
                        insights_extensions=section)  # fmt: skip
    assert manifest.check() == []
    for wrong, spec in {
        "kind: one of": {"kind": "number"},
        "names its scope": {"kind": "metric", "unit": "count"},
        "unit: one of": {"kind": "metric", "scope": "server"},
        "unknown library_totals": {"kind": "widget", "scope": "personal", "inputs": ["library_totals"]},
        "unit: means nothing for widget": {"kind": "widget", "scope": "personal", "unit": "count"},
        "fields: means nothing for server report": {"kind": "report", "scope": "server", "fields": {"usual": USUAL}},
        "file: one of": {"kind": "export", "file": "exe"},
        "timeout_ms: 500-10000": {"kind": "billing", "timeout_ms": 20_000},
    }.items():
        with pytest.raises(ValueError, match=wrong):
            module.insights_extension("odd", label="Odd", **spec)
    with pytest.raises(ValueError, match="2-32"):
        module.insights_extension("Odd", kind="billing", label="Odd")


@pytest.mark.parametrize("key", ["mood", "bill", "tempo", "sleep", "year", "bills", "tsv"])
def test_every_kind_answers_what_sonara_takes(key: str) -> None:
    _, harness = make()
    result = harness.insights(key)
    assert result.status == 200 and result.problems == [], result.problems
    if key == "mood":
        assert result.request["config"] == {"usual": 60}  # the fields' defaults
        assert len(result.body["values"]) == len(result.request["inputs"]["listening_days"]) == 26  # of 30 days
    if key == "tsv":
        assert result.body["text"].splitlines()[0] == "Artist\tPlays\tListening time\tCompletion"
        assert harness.insights(key, config={"head": False}).body["text"].startswith("The Paper Lanterns\t60")


def test_a_person_may_keep_an_input() -> None:
    _, harness = make()
    kept = harness.insights("sleep", withheld=["listening_days"])
    assert kept.request["withheld"] == ["listening_days"] and list(kept.request["inputs"]) == ["top_genres"]
    assert kept.problems == [] and kept.body["blocks"][0]["text"].startswith("Allow")
    assert harness.insights("mood", withheld=["listening_days"]).body == {"values": []}


def test_requests_follow_the_protocol() -> None:
    for kind in insights.KINDS:
        for scope in insights.SCOPES if kind in insights.SCOPED else (None,):
            names = tuple(insights.INPUTS[scope]) if scope else ()
            request = insights.sample_request(kind, scope=scope, inputs=names)
            assert list(request) == [*insights.REQUEST_FIELDS, *insights.KIND_REQUEST_FIELDS[kind]]
            assert request["scope"] == scope and request["version"] == insights.VERSION
            for name in names:
                rows = request["inputs"][name]
                for row in rows if isinstance(rows, list) else [rows]:
                    assert tuple(row) == insights.INPUT_FIELDS[name] or row["title"] == "Somewhere Else"
    recordings = insights.sample_request("dimension", recordings=200)["recordings"]
    assert all(tuple(r) == insights.RECORDING_FIELDS for r in recordings) and len({r["ref"] for r in recordings}) == 200
    billing = insights.sample_request("billing", providers=3)
    assert [tuple(p) for p in billing["providers"]] == [insights.PROVIDER_FIELDS] * 3
    assert (billing["from"], billing["to"]) == ("2025-11-14", "2026-12-18")  # 400 days
    export = insights.sample_request("export", rows=3)
    assert all(tuple(c) == insights.COLUMN_FIELDS for c in export["columns"]) and len(export["rows"]) == 3
    week = insights.sample_request("metric", days=7, last="2026-01-04")
    assert (week["from"], week["to"], week["scope"]) == ("2025-12-29", "2026-01-04", "personal")
    for wrong in ({"inputs": ["library_totals"]}, {"withheld": ["top_genres"]},
                  {"scope": "server", "inputs": ["library_totals"], "withheld": ["library_totals"]}):  # fmt: skip
        with pytest.raises(ValueError, match="input"):
            insights.sample_request("metric", **wrong)
    with pytest.raises(ValueError, match="unknown kind"):
        insights.sample_request("number")


def test_calls_are_signed_and_routed_by_operation() -> None:
    module, harness = make()
    request = insights.sample_request("billing")
    assert harness.call("POST", "/insights/bills/charges", request)[0] == 200
    assert harness.call("POST", "/insights/bills/charges", request, signed=False)[0] == 401
    path, raw = "/sonara/v1/insights/bills/charges", json.dumps(request).encode()
    ts = str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    assert module.handle("POST", path, headers, raw.replace(b"wasabi", b"generic"))[0] == 401  # changed after signing
    assert harness.call("POST", "/insights/bills/values", request) == (404, {"error": "not supported"})
    assert harness.call("POST", "/insights/no/charges", request) == (404, {"error": "no such Insights extension"})
    assert harness.call("GET", "/insights/bills/charges")[0] == 404


def test_the_persons_id_comes_only_with_what_is_about_them() -> None:
    module = Module("community.example.mine", secret="s3cret")
    seen: list[InsightsRequest] = []

    def keep(request: InsightsRequest) -> dict[str, Any]:
        seen.append(request)
        return {"values": []} if request.kind == "metric" else {"text": "a"}

    module.insights_extension("mine", kind="metric", scope="personal", label="Mine", unit="count")(keep)
    module.insights_extension("ours", kind="metric", scope="server", label="Ours", unit="count")(keep)
    module.insights_extension("file", kind="export", label="File", file="txt")(keep)
    harness = SonaraHarness(module)
    for key in ("mine", "ours", "file"):
        assert harness.insights(key).problems == []
    assert [(r.key, r.user_id, r["scope"]) for r in seen] == [("mine", "u1", "personal"), ("ours", None, "server"),
                                                              ("file", "u1", None)]  # fmt: skip
    harness.insights("mine", user_id="7b0c6a1e-0000-4000-8000-000000000001")
    assert seen[-1].user_id == "7b0c6a1e-0000-4000-8000-000000000001"
    assert str(seen[0].first) == "2026-11-19" and str(seen[0].last) == "2026-12-18" and seen[0].inputs == {}


def test_an_answer_sonara_would_drop_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    module = Module("community.example.wrong", secret="s3cret")

    @module.insights_extension("wrong", kind="metric", scope="server", label="Wrong", unit="money")
    def wrong(request: InsightsRequest) -> dict[str, Any]:
        return {"values": [{"day": "2020-01-01", "value": 2}]}

    @module.insights_extension("names", kind="dimension", label="Names")
    def names(request: InsightsRequest) -> dict[str, Any]:
        return {"labels": {"r1": ["calm"]}}  # the name went with an earlier call of the round

    with caplog.at_level(logging.WARNING, logger="sonara_sdk.module"):
        result = SonaraHarness(module).insights("wrong")
    assert result.status == 200 and result.body["values"]  # sent anyway: Sonara decides
    assert result.problems == ["values.0.day: a day that wasn't asked for",
                               "currency: needed for amounts of money (ISO 4217, like EUR)"]  # fmt: skip
    assert "Sonara will drop this answer of Insights extension wrong" in caplog.text
    caplog.clear()
    assert SonaraHarness(module).insights("names").problems == ["labels.r1: 'calm' isn't in values"]
    assert caplog.text == ""  # the module can't tell, so it says nothing


def test_a_failing_handler_answers_an_error() -> None:
    module = Module("community.example.broken", secret="s3cret")

    @module.insights_extension("broken", kind="billing", label="Broken")
    def broken(request: InsightsRequest) -> dict[str, Any]:
        raise RuntimeError("the provider is away")

    result = SonaraHarness(module).insights("broken")
    assert result.status == 500 and result.problems == ["HTTP 500: {'error': 'the provider is away'}"]


def test_a_large_table_reaches_the_module() -> None:
    """A file of 5,000 rows is a larger request than any other."""
    module, _ = make()
    request = insights.sample_request("export", rows=5000, config={"head": True})
    request["rows"] = [[f"{row[0]} {'x' * 600}", *row[1:]] for row in request["rows"]]
    raw, path = json.dumps(request).encode(), "/sonara/v1/insights/tsv/file"
    assert len(raw) > 2_000_000
    ts = str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    server = module.server("127.0.0.1", 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}{path}"
        with urllib.request.urlopen(urllib.request.Request(url, data=raw, headers=headers), timeout=30) as answer:
            assert len(json.loads(answer.read())["text"].splitlines()) == 5001
    finally:
        server.shutdown()
        server.server_close()


def problems(
    kind: str, answer: Any, spec: dict[str, Any] | None = None, *, known: Any = (), **sample: Any
) -> list[str]:
    return insights.answer_problems(insights.sample_request(kind, **sample), answer, spec, known=known)


def test_numbers_per_day_are_checked() -> None:
    day = {"day": "2026-12-18", "value": 1}
    assert problems("metric", []) == ["the answer is not a JSON object"]
    assert problems("metric", {}) == ["values: a list of at most 4000 entries"]
    assert problems("metric", {"values": [], "more": "fields are ignored"}) == []
    assert problems("metric", {"values": [day, {"day": "2026-12-17", "value": None}], "currency": "EUR"}) == []
    assert problems("metric", {"values": [day]}, {"unit": "money"}) == [
        "currency: needed for amounts of money (ISO 4217, like EUR)"]  # fmt: skip
    assert problems("metric", {"values": [day], "currency": "euro"}) == ["currency: three capital letters like EUR"]
    assert problems("metric", {"values": [
        day, day, {"day": "2026-11-18", "value": 1}, {"day": "2026-W51-5", "value": 1}, {"day": "2026-12-32", "value": 1},
        {"day": "2026-12-01"}, {"day": "2026-12-02", "value": "3"}, {"day": "2026-12-03", "value": True},
        {"day": "2026-12-04", "value": 1e16}, 5]}) == [
        "values.1.day: a day is there twice", "values.2.day: a day that wasn't asked for",
        "values.3.day: a day like 2026-12-18", "values.4.day: a day like 2026-12-18",
        *(f"values.{n}.value: required: a number, or null for a day that isn't known" for n in (5, 6, 7, 8)),
        "values.9: an object with day and value"]  # fmt: skip
    assert problems("metric", {"values": [{"day": "2026-12-18", "value": float("nan")}]}) == [
        "the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"]  # fmt: skip
    assert problems("metric", {"values": [], "padding": "x" * insights.MAX_JSON_RESPONSE}) == [
        "the answer is larger than 300,000 bytes"]  # fmt: skip


def test_labels_are_checked() -> None:
    names = [{"id": "fast", "label": "Fast"}, {"id": "slow", "label": "Slow"}]
    assert problems("dimension", {}) == []  # nothing about any of them
    assert problems("dimension", {"values": names, "labels": {"r1": ["fast"], "r2": []}}) == []
    both = {"values": names, "labels": {"r1": ["fast", "slow"]}}
    assert problems("dimension", both) == ["labels.r1: at most 1 different label for a recording"]
    assert problems("dimension", both, {"multiple": True}) == []
    assert problems("dimension", {"labels": {"r1": ["fast"]}}) == ["labels.r1: 'fast' isn't in values"]
    assert problems("dimension", {"labels": {"r1": ["fast"]}}, known=["fast"]) == []
    assert problems("dimension", {"labels": {"r1": ["fast"]}}, known=None) == []
    assert problems("dimension", {"values": names}, known=[f"l{n}" for n in range(49)]) == [
        "values: at most 50 labels for the whole library"]  # fmt: skip
    assert problems("dimension", {"values": [{"id": "Fast", "label": "<b></b>"}, "slow"],
                                  "labels": {"r9": [], "r1": "fast"}}) == [
        "values.0.id: 1-64 lower case letters, digits, _ . and -, starting with a letter or digit",
        "values.0.label: text of 1 to 200 characters", "values.1: an object with id and label",
        "labels.r9: not a recording of this request", "labels.r1: a list of label ids"]  # fmt: skip
    assert problems("dimension", {"values": None, "labels": []}) == [
        "values: a list of at most 50 entries", "labels: an object: recording ref, then a list of label ids"]  # fmt: skip


def test_blocks_are_checked() -> None:
    def blocks(*given: Any, kind: str = "widget") -> list[str]:
        return problems(kind, {"blocks": list(given)})

    every = [ui.heading("A"), ui.text("B"), ui.stats(("C", "1", "hint")), ui.list_(ui.item("D", "d", badge="new")),
             ui.table(["E"], [["1"]]), ui.badge("F", "good"), ui.divider(), ui.chips("G"), ui.properties(("H", "1")),
             ui.progress("I", 1, 2, hint="half"), ui.callout("J", "bad", title="j")]  # fmt: skip
    assert blocks(*every, kind="report") == []
    assert blocks(*every) == ["blocks: a list of 1 to 6 entries"] and blocks() == ["blocks: a list of 1 to 6 entries"]
    assert problems("widget", {"title": "x" * 101, "blocks": [ui.divider()]}) == [
        "title: text of at most 100 characters"
    ]
    assert blocks(ui.link("Home", "/"), ui.tracks(), ui.button("Go", "go"), "text") == [
        f"blocks.{n}.type: one of {', '.join(insights.BLOCKS)}" for n in range(4)]  # fmt: skip
    assert blocks(ui.list_(ui.item("A", href="/albums")), ui.chips(("Jazz", "/genres/jazz")),
                  ui.properties(("Label", "Columbia", "https://example.org")),
                  {"type": "list", "items": [{"title": "A", "href": None, "track_id": None}]}) == [
        "blocks.0.items.0.href: no links and no track ids in Insights",
        "blocks.1.items.0.href: no links and no track ids in Insights",
        "blocks.2.items.0.href: no links and no track ids in Insights"]  # fmt: skip
    assert blocks({"type": "text"}, {"type": "stats", "items": [{"label": "A", "value": 3, "color": "red"}]},
                  {"type": "badge", "text": "x" * 31, "tone": "red"}, {"type": "progress", "label": "A", "value": -1, "max": 0},
                  {"type": "table", "columns": [1], "rows": [["a", 1], ["x"] * 9]}, {"type": "divider", "text": ""}) == [
        "blocks.0.text: text of at most 2000 characters", "blocks.1.items.0: unknown field color",
        "blocks.1.items.0.value: text of at most 40 characters", "blocks.2.text: text of at most 30 characters",
        "blocks.2.tone: one of neutral, good, warning, bad", "blocks.3.value: a number of at least 0",
        "blocks.3.max: a number above 0", "blocks.4.columns: texts",
        "blocks.4.rows.0: at most 8 texts of at most 200 characters",
        "blocks.4.rows.1: at most 8 texts of at most 200 characters", "blocks.5: unknown field text"]  # fmt: skip


def test_charts_are_checked() -> None:
    def chart(kind: str, points: list[Any], series: dict[str, list[Any]], **more: Any) -> list[str]:
        return problems("widget", {"blocks": [insights.chart(kind, points, series, **more)]})

    assert chart("bar", ["2026-Q3", "2026-Q4"], {"A": [1, None]}, along="quarter", title="T", estimated=True) == []
    assert chart("table", ["A", "B"], {"Price": [1, 2.5]}, unit="money", currency="EUR") == []
    assert chart("line", ["A"], {"A": [1]}) == [
        "blocks.0: a line chart runs along time (along: day, week, month, quarter, year)"]  # fmt: skip
    assert chart("pie", ["A"], {"A": [1]}) == ["blocks.0.chart: one of line, area, bar, donut, radar, table"]
    assert chart("bar", ["A"], {"A": [1]}, along="hour") == [
        "blocks.0.along: one of name, day, week, month, quarter, year"]  # fmt: skip
    assert chart("bar", ["A", "A"], {"A": [1, 2]}, unit="money") == [
        "blocks.0.currency: needed for amounts of money (ISO 4217, like EUR)", "blocks.0.points: a point is there twice"]  # fmt: skip
    assert chart("bar", ["2026-02", "2026-01"], {"A": [1, 2]}, along="month", unit="date") == [
        f"blocks.0.unit: one of {', '.join(insights.UNITS)}", "blocks.0.points: points along time are in their order"]  # fmt: skip
    for along, wrong in {
        "day": "2026-13-01",
        "week": "2026-W01",
        "month": "2026-1",
        "quarter": "2026-Q5",
        "year": "26",
    }.items():
        assert chart("area", [wrong], {"A": [1]}, along=along) == [
            "blocks.0.points: points along time look like 2026-12-18, 2026-12, 2026-Q4 or 2026"]  # fmt: skip
    assert chart("donut", ["A", "B"], {"A": [1, -2]}) == [
        "blocks.0.series.0.values: parts of a whole can't be negative"
    ]
    assert chart("donut", ["A"], {"A": [1], "B": [2]}) == ["blocks.0.series: a list of one entry"]
    assert chart("radar", ["A", "B"], {"": [1, 2], "B": [1], "C": [1, "2"]}) == [
        "blocks.0.series.0.label: needs text", "blocks.0.series.1.values: one value per point",
        "blocks.0.series.2.values: numbers, or null for what isn't known"]  # fmt: skip
    assert chart("bar", [str(n) for n in range(51)], {"A": [1] * 51}) == [
        "blocks.0.points: a list of 1 to 50 entries"]  # fmt: skip
    many = [insights.chart("bar", ["A"], {"A": [1]})] * 3
    assert problems("widget", {"blocks": many}) == ["blocks: at most 2 charts in a widget"]
    assert problems("report", {"blocks": many}) == []


def test_charges_are_checked() -> None:
    request = insights.sample_request("billing")
    bill = {"provider": request["providers"][0]["ref"], "from": "2026-11-01", "to": "2026-11-30", "amount": 4.2,
            "currency": "EUR"}  # fmt: skip
    assert insights.answer_problems(request, {"charges": [bill, {**bill, "to": "2026-12-01", "final": False}]}) == []
    assert insights.answer_problems(request, {"charges": [
        bill, bill, {**bill, "provider": "elsewhere"}, {**bill, "from": "2026-12-01"}, {**bill, "from": "2025-11-01"},
        {**bill, "from": "November"}, {**bill, "from": "2026-11-02", "amount": -1, "currency": None, "final": 1}, None]}) == [
        "charges.1: the same days are there twice", "charges.2.provider: not a provider of this request",
        "charges.3: a charge is for 1 to 366 days", "charges.4: a charge is for 1 to 366 days",
        "charges.5: from and to: days like 2026-12-18", "charges.6.amount: a number from 0 to 1,000,000,000",
        "charges.6.currency: needed for amounts of money (ISO 4217, like EUR)", "charges.6.final: true or false",
        "charges.7: an object with provider, from, to, amount, currency, final"]  # fmt: skip


def test_files_are_checked() -> None:
    assert problems("export", insights.file_answer("a,b\n")) == []
    assert insights.file_answer(b"PK\x03\x04") == {"base64": base64.b64encode(b"PK\x03\x04").decode()}
    assert problems("export", insights.file_answer(b"x" * insights.MAX_FILE_BYTES)) == []
    assert problems("export", insights.file_answer(b"x" * (insights.MAX_FILE_BYTES + 1))) == [
        "file: at most 700,000 bytes"
    ]
    assert problems("export", {}) == ["file: exactly one of text and base64"]
    assert problems("export", {"text": "a", "base64": "YQ=="}) == ["file: exactly one of text and base64"]
    assert problems("export", {"text": ""}) == ["file: empty"]
    assert problems("export", {"base64": "not base64!"}) == ["base64: can't be read"]
    assert problems("export", {"text": 3}) == ["text: must be text"]
    assert "the answer is larger than 1,000,000 bytes" in problems("export", {"text": "x" * 1_000_000})
