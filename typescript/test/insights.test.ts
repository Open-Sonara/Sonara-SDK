// Sonara Insights extensions: declared and answered like Sonara calls them, made-up requests, and answers checked the way
// Sonara checks them.
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  INSIGHTS_ANSWER_LIMITS, INSIGHTS_BLOCKS, INSIGHTS_COLUMN_FIELDS, INSIGHTS_INPUTS, INSIGHTS_INPUT_FIELDS, INSIGHTS_KINDS,
  INSIGHTS_KIND_REQUEST_FIELDS, INSIGHTS_PROVIDER_FIELDS, INSIGHTS_RECORDING_FIELDS, INSIGHTS_REQUEST_FIELDS, INSIGHTS_SCOPED,
  INSIGHTS_SCOPES, INSIGHTS_UNITS, INSIGHTS_VERSION, checkManifest, fileAnswer, insightsAnswerProblems, insightsChart,
  sampleInsightsRequest, ui, type ConfigField, type InsightsChart, type InsightsContext, type InsightsExtension, type InsightsInput,
  type InsightsKind, type InsightsRequest, type InsightsSampleOptions, type Manifest,
} from "../src/index.js";
import { Module, sign } from "../src/module.js";
import { SonaraHarness } from "../src/testing.js";

const USUAL: ConfigField = { type: "integer", title: "Minutes on a usual day", default: 60, minimum: 1 };

/** One extension of every kind (and one about the server), each answering something Sonara would use. */
function answers(module: Module): Module {
  module.insightsExtension("mood", {
    kind: "metric", scope: "personal", label: "Mood", unit: "score", combine: "average", inputs: ["listening_days"], fields: { usual: USUAL },
  }, (request) => {
    const usual = Number(request.config["usual"]);
    const days = request.inputs.listening_days ?? [];
    return { values: days.map((d) => ({ day: d.day, value: Math.round(Math.min(100, d.listened_ms / 600 / usual)) })) };
  });
  module.insightsExtension("bill", {
    kind: "metric", scope: "server", label: "Power", unit: "money", permission: "storage.manage", inputs: ["library_totals"], first_days: 90,
  }, (request) => ({
    values: [{ day: request.to, value: Math.round((request.inputs.library_totals?.tracks ?? 0) / 10) / 100 }, { day: request.from, value: null }],
    currency: "EUR",
  }));
  module.insightsExtension("tempo", { kind: "dimension", label: "Tempo class", refresh_hours: 720 }, (request) => {
    const long = request.recordings.filter((r) => (r.duration_ms ?? 0) > 200_000);
    return { values: [{ id: "long", label: "Long" }], labels: Object.fromEntries(long.map((r) => [r.ref, ["long"]])) };
  });
  module.insightsExtension("sleep", { kind: "widget", scope: "personal", label: "Sleep and music", inputs: ["listening_days", "top_genres"] }, (request) => {
    if (request.withheld.includes("listening_days")) return { blocks: [ui.text("Allow \u201cDays\u201d to compare them with your sleep.")] };
    const days = (request.inputs.listening_days ?? []).slice(0, 7);
    return { title: "Last week", blocks: [
      ui.stats(["Days", String(days.length)]),
      insightsChart("line", days.map((d) => d.day), { Listening: days.map((d) => Math.round(d.listened_ms / 60_000)), Sleep: days.map(() => null) },
        { along: "day", title: "Minutes" }),
    ] };
  });
  module.insightsExtension("year", { kind: "report", scope: "server", permission: "library.manage", label: "The year" }, () => ({
    blocks: [ui.heading("The year"), ui.table(["Month", "Added"], [["October", "12"]]), ui.divider(),
      insightsChart("donut", ["FLAC", "MP3"], { Share: [80, 20] }, { unit: "percent" })],
  }));
  module.insightsExtension("bills", { kind: "billing", label: "My provider's bill", timeout_ms: 10_000 }, (request) => ({
    charges: request.providers.map((p) => ({ provider: p.ref, from: "2026-11-01", to: "2026-11-30", amount: 4.2, currency: "EUR", final: true })),
  }));
  module.insightsExtension("tsv", {
    kind: "export", label: "Tab-separated", file: "tsv", fields: { head: { type: "boolean", title: "Names of columns", default: true } },
  }, (request) => [...(request.config["head"] ? [request.columns.map((c) => c.label)] : []), ...request.rows]
    .map((row) => row.map((cell) => cell ?? "").join("\t")).join("\n"));
  return module;
}

const empty = (name: string): Module => new Module(`community.example.${name}`, { secret: "s3cret", apiKey: null, apiUrl: null });
const make = (): Promise<SonaraHarness> => SonaraHarness.create(answers(empty("insight")));

test("the manifest's insights_extensions are built from the extensions", () => {
  const module = answers(empty("insight"));
  const section = module.insightsManifest();
  assert.deepEqual(section.map((e) => [e.key, e.kind]), [
    ["mood", "metric"], ["bill", "metric"], ["tempo", "dimension"], ["sleep", "widget"], ["year", "report"], ["bills", "billing"], ["tsv", "export"],
  ]);
  assert.deepEqual(section[0], {
    key: "mood", kind: "metric", label: "Mood", scope: "personal", inputs: ["listening_days"], fields: { usual: USUAL }, unit: "score",
    combine: "average",
  });
  assert.deepEqual(section[2], { key: "tempo", kind: "dimension", label: "Tempo class", refresh_hours: 720 });
  const manifest: Manifest = {
    id: module.id, name: "Insight", version: "1.0.0", sonara_api_version: "1", runtime: "container", entrypoint: "http://insight:8080",
    minimum_sonara_version: "1.15.0", permissions: ["insights:extend", "statistics:read", "library:read"], insights_extensions: section,
  };
  assert.deepEqual(checkManifest(manifest), []);
  const wrong: [RegExp, Record<string, unknown>][] = [
    [/kind: one of/, { kind: "number" }],
    [/names its scope/, { kind: "metric", unit: "count" }],
    [/unit: one of/, { kind: "metric", scope: "server" }],
    [/unknown library_totals/, { kind: "widget", scope: "personal", inputs: ["library_totals"] }],
    [/unit: means nothing for widget/, { kind: "widget", scope: "personal", unit: "count" }],
    [/fields: means nothing for server report/, { kind: "report", scope: "server", fields: { usual: USUAL } }],
    [/file: one of/, { kind: "export", file: "exe" }],
    [/timeout_ms: 500-10000/, { kind: "billing", timeout_ms: 20_000 }],
  ];
  for (const [message, spec] of wrong)
    assert.throws(() => module.insightsExtension("odd", { label: "Odd", ...spec } as unknown as InsightsExtension, () => ({ charges: [] })), message);
  assert.throws(() => module.insightsExtension("Odd", { kind: "billing", label: "Odd" }, () => ({ charges: [] })), /2-32/);
});

for (const key of ["mood", "bill", "tempo", "sleep", "year", "bills", "tsv"]) {
  test(`an extension answers what Sonara takes: ${key}`, async () => {
    const harness = await make();
    const result = await harness.insights(key);
    assert.equal(result.status, 200);
    assert.deepEqual(result.problems, []);
    if (key === "mood") {
      assert.deepEqual(result.request.config, { usual: 60 }); // the fields' defaults
      assert.equal(result.body.values.length, 26); // of 30 days
    }
    if (key === "tsv") {
      assert.equal(result.body.text.split("\n")[0], "Artist\tPlays\tListening time\tCompletion");
      assert.match((await harness.insights(key, undefined, { config: { head: false } })).body.text, /^The Paper Lanterns\t60/);
    }
  });
}

test("a person may keep an input", async () => {
  const harness = await make();
  const kept = await harness.insights("sleep", undefined, { withheld: ["listening_days"] });
  const request = kept.request as { withheld: string[]; inputs: object };
  assert.deepEqual([request.withheld, Object.keys(request.inputs)], [["listening_days"], ["top_genres"]]);
  assert.deepEqual(kept.problems, []);
  assert.match(kept.body.blocks[0].text, /^Allow/);
  assert.deepEqual((await harness.insights("mood", undefined, { withheld: ["listening_days"] })).body, { values: [] });
});

test("made-up Insights requests follow the protocol", () => {
  for (const kind of Object.keys(INSIGHTS_KINDS) as InsightsKind[]) {
    for (const scope of (INSIGHTS_SCOPED as readonly string[]).includes(kind) ? INSIGHTS_SCOPES : [undefined]) {
      const names = (scope ? Object.keys(INSIGHTS_INPUTS[scope]) : []) as InsightsInput[];
      const request = sampleInsightsRequest(kind, { scope, inputs: names }) as unknown as Record<string, any>;
      assert.deepEqual(Object.keys(request), [...INSIGHTS_REQUEST_FIELDS, ...INSIGHTS_KIND_REQUEST_FIELDS[kind]]);
      assert.deepEqual([request["scope"], request["version"]], [scope ?? null, INSIGHTS_VERSION]);
      for (const name of names) {
        for (const row of [request["inputs"][name]].flat())
          assert.ok(row.title === "Somewhere Else" || Object.keys(row).join() === INSIGHTS_INPUT_FIELDS[name].join(), name);
      }
    }
  }
  const { recordings } = sampleInsightsRequest("dimension", { recordings: 200 });
  assert.ok(recordings.every((r) => Object.keys(r).join() === INSIGHTS_RECORDING_FIELDS.join()) && new Set(recordings.map((r) => r.ref)).size === 200);
  const billing = sampleInsightsRequest("billing", { providers: 3 });
  assert.deepEqual(billing.providers.map((p) => Object.keys(p).join()), Array(3).fill(INSIGHTS_PROVIDER_FIELDS.join()));
  assert.deepEqual([billing.from, billing.to], ["2025-11-14", "2026-12-18"]); // 400 days
  const table = sampleInsightsRequest("export", { rows: 3 });
  assert.ok(table.columns.every((c) => Object.keys(c).join() === INSIGHTS_COLUMN_FIELDS.join()) && table.rows.length === 3);
  const week = sampleInsightsRequest("metric", { days: 7, last: "2026-01-04" });
  assert.deepEqual([week.from, week.to, week.scope], ["2025-12-29", "2026-01-04", "personal"]);
  const wrong: InsightsSampleOptions[] = [
    { inputs: ["library_totals"] }, { withheld: ["top_genres"] }, { scope: "server", inputs: ["library_totals"], withheld: ["library_totals"] },
  ];
  for (const options of wrong) assert.throws(() => sampleInsightsRequest("metric", options), /input/);
  assert.throws(() => sampleInsightsRequest("number" as InsightsKind), /unknown kind/);
});

test("calls are signed and routed by operation", async () => {
  const module = answers(empty("insight"));
  const harness = await SonaraHarness.create(module);
  const request = sampleInsightsRequest("billing");
  assert.equal((await harness.call("POST", "/insights/bills/charges", request)).status, 200);
  assert.equal((await harness.call("POST", "/insights/bills/charges", request, { signed: false })).status, 401);
  const [path, raw, ts] = ["/sonara/v1/insights/bills/charges", JSON.stringify(request), String(Math.floor(Date.now() / 1000))];
  const headers = { "x-sonara-timestamp": ts, "x-sonara-signature": sign("s3cret", ts, "POST", path, raw) };
  assert.equal((await module.handle("POST", path, headers, raw.replace("wasabi", "generic"))).status, 401); // changed after signing
  assert.deepEqual(await harness.call("POST", "/insights/bills/values", request), { status: 404, body: { error: "not supported" } });
  assert.deepEqual(await harness.call("POST", "/insights/no/charges", request), { status: 404, body: { error: "no such Insights extension" } });
  assert.equal((await harness.call("GET", "/insights/bills/charges")).status, 404);
});

test("the person's id comes only with what is about them", async () => {
  const module = empty("mine");
  const seen: [InsightsRequest, InsightsContext][] = [];
  const keep = (request: InsightsRequest, context: InsightsContext) => void seen.push([request, context]);
  module.insightsExtension("mine", { kind: "metric", scope: "personal", label: "Mine", unit: "count" }, (r, c) => { keep(r, c); return { values: [] }; });
  module.insightsExtension("ours", { kind: "metric", scope: "server", label: "Ours", unit: "count" }, (r, c) => { keep(r, c); return { values: [] }; });
  module.insightsExtension("file", { kind: "export", label: "File", file: "txt" }, (r, c) => { keep(r, c); return new Uint8Array([97]); });
  const harness = await SonaraHarness.create(module);
  for (const key of ["mine", "ours", "file"]) assert.deepEqual((await harness.insights(key)).problems, []);
  assert.deepEqual(seen.map(([r, c]) => [c.key, c.userId, r.scope]), [["mine", "u1", "personal"], ["ours", null, "server"], ["file", "u1", null]]);
  await harness.insights("mine", undefined, { userId: "7b0c6a1e-0000-4000-8000-000000000001" });
  assert.equal(seen.at(-1)?.[1].userId, "7b0c6a1e-0000-4000-8000-000000000001");
  const first = seen[0]?.[0] as { from: string; to: string; inputs: object };
  assert.deepEqual([first.from, first.to, first.inputs], ["2026-11-19", "2026-12-18", {}]);
  await assert.rejects(harness.insights("nobody"), /no Insights extension 'nobody'/);
});

test("an answer Sonara would drop is logged, and a failing handler answers an error", async () => {
  const module = empty("wrong");
  module.insightsExtension("wrong", { kind: "metric", scope: "server", label: "Wrong", unit: "money" }, () => ({ values: [{ day: "2020-01-01", value: 2 }] }));
  module.insightsExtension("names", { kind: "dimension", label: "Names" }, () => ({ labels: { r1: ["calm"] } })); // the name went with an earlier call
  module.insightsExtension("broken", { kind: "billing", label: "Broken" }, () => { throw new Error("the provider is away"); });
  const harness = await SonaraHarness.create(module);
  const logged: string[] = [];
  const { warn, error } = console;
  console.warn = console.error = (line: unknown) => void logged.push(String(line));
  try {
    const result = await harness.insights("wrong");
    assert.equal(result.status, 200); // sent anyway: Sonara decides
    assert.equal(result.body.values.length, 1);
    assert.deepEqual(result.problems, ["values.0.day: a day that wasn't asked for", "currency: needed for amounts of money (ISO 4217, like EUR)"]);
    assert.equal(logged.length, 1);
    assert.match(logged[0] ?? "", /Sonara will drop this answer of Insights extension wrong/);
    assert.deepEqual((await harness.insights("names")).problems, ["labels.r1: 'calm' isn't in values"]);
    assert.equal(logged.length, 1); // the module can't tell, so it says nothing
    const broken = await harness.insights("broken");
    assert.equal(broken.status, 500);
    assert.match(broken.problems[0] ?? "", /^HTTP 500: .*the provider is away/);
  } finally {
    Object.assign(console, { warn, error });
  }
});

test("a table of 5,000 rows reaches the module", async () => {
  const module = answers(empty("insight"));
  const request = sampleInsightsRequest("export", { rows: 5000, config: { head: true } });
  request.rows = request.rows.map(([name, ...rest]) => [`${name} ${"x".repeat(600)}`, ...rest]);
  const [path, raw, ts] = ["/sonara/v1/insights/tsv/file", JSON.stringify(request), String(Math.floor(Date.now() / 1000))];
  assert.ok(raw.length > 2_000_000);
  const server = module.serve(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const headers = { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw) };
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers, body: raw });
    assert.equal(((await answer.json()) as { text: string }).text.split("\n").length, 5001);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

interface Asked extends InsightsSampleOptions {
  spec?: Partial<InsightsExtension>;
  known?: string[] | null;
}
const problems = (kind: InsightsKind, answer: unknown, { spec, known, ...sample }: Asked = {}) =>
  insightsAnswerProblems(sampleInsightsRequest(kind, sample), answer, spec, known);

test("numbers per day are checked", () => {
  const day = { day: "2026-12-18", value: 1 };
  assert.deepEqual(problems("metric", []), ["the answer is not a JSON object"]);
  assert.deepEqual(problems("metric", {}), ["values: a list of at most 4000 entries"]);
  assert.deepEqual(problems("metric", { values: [], more: "fields are ignored" }), []);
  assert.deepEqual(problems("metric", { values: [day, { day: "2026-12-17", value: null }], currency: "EUR" }), []);
  assert.deepEqual(problems("metric", { values: [day] }, { spec: { unit: "money" } }), ["currency: needed for amounts of money (ISO 4217, like EUR)"]);
  assert.deepEqual(problems("metric", { values: [day], currency: "euro" }), ["currency: three capital letters like EUR"]);
  assert.deepEqual(problems("metric", { values: [
    day, day, { day: "2026-11-18", value: 1 }, { day: "2026-W51-5", value: 1 }, { day: "2026-12-32", value: 1 }, { day: "2026-12-01" },
    { day: "2026-12-02", value: "3" }, { day: "2026-12-03", value: true }, { day: "2026-12-04", value: 1e16 }, 5,
  ] }), [
    "values.1.day: a day is there twice", "values.2.day: a day that wasn't asked for", "values.3.day: a day like 2026-12-18",
    "values.4.day: a day like 2026-12-18",
    ...[5, 6, 7, 8].map((n) => `values.${n}.value: required: a number, or null for a day that isn't known`),
    "values.9: an object with day and value",
  ]);
  assert.deepEqual(problems("metric", { values: [{ day: "2026-12-18", value: NaN }] }), []); // JSON has null for it: not known
  assert.deepEqual(problems("metric", { values: 1n }), ["the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"]);
  assert.deepEqual(problems("metric", { values: [], padding: "x".repeat(INSIGHTS_ANSWER_LIMITS.maxJsonResponse) }), ["the answer is larger than 300,000 bytes"]);
});

test("labels are checked", () => {
  const names = [{ id: "fast", label: "Fast" }, { id: "slow", label: "Slow" }];
  assert.deepEqual(problems("dimension", {}), []); // nothing about any of them
  assert.deepEqual(problems("dimension", { values: names, labels: { r1: ["fast"], r2: [] } }), []);
  const both = { values: names, labels: { r1: ["fast", "slow"] } };
  assert.deepEqual(problems("dimension", both), ["labels.r1: at most 1 different label for a recording"]);
  assert.deepEqual(problems("dimension", both, { spec: { multiple: true } }), []);
  assert.deepEqual(problems("dimension", { labels: { r1: ["fast"] } }), ["labels.r1: 'fast' isn't in values"]);
  for (const known of [["fast"], null]) assert.deepEqual(problems("dimension", { labels: { r1: ["fast"] } }, { known }), []);
  assert.deepEqual(problems("dimension", { values: names }, { known: Array.from({ length: 49 }, (_, n) => `l${n}`) }), [
    "values: at most 50 labels for the whole library",
  ]);
  assert.deepEqual(problems("dimension", { values: [{ id: "Fast", label: "<b></b>" }, "slow"], labels: { r9: [], r1: "fast" } }), [
    "values.0.id: 1-64 lower case letters, digits, _ . and -, starting with a letter or digit", "values.0.label: text of 1 to 200 characters",
    "values.1: an object with id and label", "labels.r9: not a recording of this request", "labels.r1: a list of label ids",
  ]);
  assert.deepEqual(problems("dimension", { values: null, labels: [] }), [
    "values: a list of at most 50 entries", "labels: an object: recording ref, then a list of label ids",
  ]);
});

test("blocks are checked", () => {
  const blocks = (kind: "widget" | "report", ...given: unknown[]) => problems(kind, { blocks: given });
  const every = [
    ui.heading("A"), ui.text("B"), ui.stats(["C", "1", "hint"]), ui.list(ui.item("D", "d", { badge: "new" })), ui.table(["E"], [["1"]]),
    ui.badge("F", "good"), ui.divider(), ui.chips("G"), ui.properties(["H", "1"]), ui.progress("I", 1, 2, "half"), ui.callout("J", "bad", "j"),
  ];
  assert.deepEqual(blocks("report", ...every), []);
  assert.deepEqual([blocks("widget", ...every), blocks("widget")], [["blocks: a list of 1 to 6 entries"], ["blocks: a list of 1 to 6 entries"]]);
  assert.deepEqual(problems("widget", { title: "x".repeat(101), blocks: [ui.divider()] }), ["title: text of at most 100 characters"]);
  assert.deepEqual(problems("widget", { title: "\u{1F3B5}".repeat(100), blocks: [ui.divider()] }), []); // an emoji is one character
  assert.deepEqual(blocks("widget", ui.link("Home", "/"), ui.button("Go", "go"), "text"),
    [0, 1, 2].map((n) => `blocks.${n}.type: one of ${INSIGHTS_BLOCKS.join(", ")}`));
  assert.deepEqual(blocks("widget", ui.list(ui.item("A", undefined, { href: "/albums" })), ui.chips(["Jazz", "/genres/jazz"]),
    ui.properties(["Label", "Columbia", "https://example.org"]), { type: "list", items: [{ title: "A", href: null, track_id: null }] }),
  [0, 1, 2].map((n) => `blocks.${n}.items.0.href: no links and no track ids in Insights`));
  assert.deepEqual(blocks("widget", { type: "text" }, { type: "stats", items: [{ label: "A", value: 3, color: "red" }] },
    { type: "badge", text: "x".repeat(31), tone: "red" }, { type: "progress", label: "A", value: -1, max: 0 },
    { type: "table", columns: [1], rows: [["a", 1], Array(9).fill("x")] }, { type: "divider", text: "" }), [
    "blocks.0.text: text of at most 2000 characters", "blocks.1.items.0: unknown field color", "blocks.1.items.0.value: text of at most 40 characters",
    "blocks.2.text: text of at most 30 characters", "blocks.2.tone: one of neutral, good, warning, bad", "blocks.3.value: a number of at least 0",
    "blocks.3.max: a number above 0", "blocks.4.columns: texts", "blocks.4.rows.0: at most 8 texts of at most 200 characters",
    "blocks.4.rows.1: at most 8 texts of at most 200 characters", "blocks.5: unknown field text",
  ]);
});

test("charts are checked", () => {
  const chart = (kind: string, points: string[], series: Record<string, unknown[]>, options: Record<string, unknown> = {}) => problems("widget", {
    blocks: [insightsChart(kind as InsightsChart["chart"], points, series as Record<string, number[]>, options as Partial<InsightsChart>)],
  });
  assert.deepEqual(chart("bar", ["2026-Q3", "2026-Q4"], { A: [1, null] }, { along: "quarter", title: "T", estimated: true }), []);
  assert.deepEqual(chart("table", ["A", "B"], { Price: [1, 2.5] }, { unit: "money", currency: "EUR" }), []);
  assert.deepEqual(chart("line", ["A"], { A: [1] }), ["blocks.0: a line chart runs along time (along: day, week, month, quarter, year)"]);
  assert.deepEqual(chart("pie", ["A"], { A: [1] }), ["blocks.0.chart: one of line, area, bar, donut, radar, table"]);
  assert.deepEqual(chart("bar", ["A"], { A: [1] }, { along: "hour" }), ["blocks.0.along: one of name, day, week, month, quarter, year"]);
  assert.deepEqual(chart("bar", ["A", "A"], { A: [1, 2] }, { unit: "money" }), [
    "blocks.0.currency: needed for amounts of money (ISO 4217, like EUR)", "blocks.0.points: a point is there twice",
  ]);
  assert.deepEqual(chart("bar", ["2026-02", "2026-01"], { A: [1, 2] }, { along: "month", unit: "date" }), [
    `blocks.0.unit: one of ${INSIGHTS_UNITS.join(", ")}`, "blocks.0.points: points along time are in their order",
  ]);
  for (const [along, wrong] of Object.entries({ day: "2026-13-01", week: "2026-W01", month: "2026-1", quarter: "2026-Q5", year: "26" }))
    assert.deepEqual(chart("area", [wrong], { A: [1] }, { along }), ["blocks.0.points: points along time look like 2026-12-18, 2026-12, 2026-Q4 or 2026"]);
  assert.deepEqual(chart("donut", ["A", "B"], { A: [1, -2] }), ["blocks.0.series.0.values: parts of a whole can't be negative"]);
  assert.deepEqual(chart("donut", ["A"], { A: [1], B: [2] }), ["blocks.0.series: a list of one entry"]);
  assert.deepEqual(chart("radar", ["A", "B"], { "": [1, 2], B: [1], C: [1, "2"] }), [
    "blocks.0.series.0.label: needs text", "blocks.0.series.1.values: one value per point",
    "blocks.0.series.2.values: numbers, or null for what isn't known",
  ]);
  assert.deepEqual(chart("bar", Array.from({ length: 51 }, (_, n) => String(n)), { A: Array(51).fill(1) }), ["blocks.0.points: a list of 1 to 50 entries"]);
  const many = Array(3).fill(insightsChart("bar", ["A"], { A: [1] }));
  assert.deepEqual(problems("widget", { blocks: many }), ["blocks: at most 2 charts in a widget"]);
  assert.deepEqual(problems("report", { blocks: many }), []);
});

test("charges are checked", () => {
  const request = sampleInsightsRequest("billing");
  const bill = { provider: request.providers[0]?.ref, from: "2026-11-01", to: "2026-11-30", amount: 4.2, currency: "EUR" };
  assert.deepEqual(insightsAnswerProblems(request, { charges: [bill, { ...bill, to: "2026-12-01", final: false }] }), []);
  assert.deepEqual(insightsAnswerProblems(request, { charges: [
    bill, bill, { ...bill, provider: "elsewhere" }, { ...bill, from: "2026-12-01" }, { ...bill, from: "2025-11-01" }, { ...bill, from: "November" },
    { ...bill, from: "2026-11-02", amount: -1, currency: null, final: 1 }, null,
  ] }), [
    "charges.1: the same days are there twice", "charges.2.provider: not a provider of this request", "charges.3: a charge is for 1 to 366 days",
    "charges.4: a charge is for 1 to 366 days", "charges.5: from and to: days like 2026-12-18", "charges.6.amount: a number from 0 to 1,000,000,000",
    "charges.6.currency: needed for amounts of money (ISO 4217, like EUR)", "charges.6.final: true or false",
    "charges.7: an object with provider, from, to, amount, currency, final",
  ]);
});

test("files are checked", () => {
  const { maxFileBytes } = INSIGHTS_ANSWER_LIMITS;
  assert.deepEqual(problems("export", fileAnswer("a,b\n")), []);
  assert.deepEqual(fileAnswer(new Uint8Array([80, 75, 3, 4])), { base64: "UEsDBA==" });
  assert.deepEqual(problems("export", fileAnswer(new Uint8Array(maxFileBytes))), []);
  assert.deepEqual(problems("export", fileAnswer(new Uint8Array(maxFileBytes + 1))), ["file: at most 700,000 bytes"]);
  assert.deepEqual(problems("export", {}), ["file: exactly one of text and base64"]);
  assert.deepEqual(problems("export", { text: "a", base64: "YQ==" }), ["file: exactly one of text and base64"]);
  assert.deepEqual(problems("export", { text: "" }), ["file: empty"]);
  assert.deepEqual(problems("export", { base64: "not base64!" }), ["base64: can't be read"]);
  assert.deepEqual(problems("export", { text: 3 }), ["text: must be text"]);
  assert.ok(problems("export", { text: "x".repeat(1_000_000) }).includes("the answer is larger than 1,000,000 bytes"));
});
