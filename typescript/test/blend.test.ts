// Sonara Blend extensions: declared and answered like Sonara calls them, made-up requests, and answers checked the way
// Sonara checks them.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BLEND_BLEND_FIELDS, BLEND_KINDS, BLEND_KIND_REQUEST_FIELDS, BLEND_PARTS, BLEND_PERSONAL_KIND, BLEND_RECORDING_FIELDS,
  BLEND_REQUEST_FIELDS, BLEND_TASTE_PROFILE_REQUEST_FIELDS, BLEND_TOP, BLEND_VOTES, blendAnswerProblems, checkManifest, pngAnswer,
  pngSize, sampleBlendRequest, type BlendContext, type BlendKind, type BlendRequests, type ConfigField, type Manifest,
} from "../src/index.js";
import { Module, sign } from "../src/module.js";
import { SonaraHarness, solidPng } from "../src/testing.js";

const MOST: ConfigField = { type: "number", title: "Highest energy", default: 0.5, minimum: 0, maximum: 1 };

/** One extension of every kind, each answering something Sonara would use. */
function answers(module: Module): Module {
  module.blendExtension("calm_evening", { kind: "strategy", label: "Calm evening", fields: { most: MOST } }, (request) => {
    const most = Number(request.config["most"]);
    const scores: Record<string, number> = {};
    for (const recording of request.recordings) {
      const weights = Object.values(recording.weights);
      const liked = weights.reduce((a, b) => a + b, 0) / Math.max(1, weights.length);
      scores[recording.ref] = Math.round(liked * ((recording.sound.energy ?? 0.5) <= most ? 1 : 0.3) * 1000) / 1000;
    }
    return { scores };
  });
  module.blendExtension("overlap", { kind: "compatibility", label: "Overlap" }, (request) => {
    const people = request.participants;
    const pairs = [];
    for (const [i, a] of people.entries()) {
      for (const b of people.slice(i + 1)) {
        const shared = Object.keys(a.genres ?? {}).filter((g) => g in (b.genres ?? {})).length;
        pairs.push({ members: [a.ref, b.ref] as [string, string], overall: (100 * shared) / 4, categories: { genres: 25 * shared } });
      }
    }
    return { overall: pairs.reduce((sum, p) => sum + p.overall, 0) / pairs.length, categories: { habits: null }, pairs };
  });
  module.blendExtension("no_live", { kind: "rule", label: "No live recordings" }, (request) => ({
    exclude: request.recordings.filter((r) => r.version_type === "live").map((r) => r.ref),
  }));
  module.blendExtension("majority", { kind: "voting", label: "Majority" }, (request) => {
    const keep: Record<string, boolean> = {};
    for (const { ref, counts } of request.recordings) keep[ref] = (counts.like ?? 0) + (counts.love ?? 0) >= (counts.dislike ?? 0);
    return { keep };
  });
  module.blendExtension("facts", { kind: "statistics", label: "Facts" }, (request) => {
    const first = request.participants[0];
    const decades = Object.entries(first?.decades ?? {}).sort((a, b) => b[1] - a[1]);
    return { cards: [
      { label: "Favorite decade", value: decades[0]?.[0] ?? "", member: first?.ref ?? null },
      { label: "People", value: request.participants.length, detail: "who allow extensions" },
    ] };
  });
  module.blendExtension("quiz", { kind: "challenge", label: "Quiz" }, (request) => ({
    questions: [
      { prompt: "Who likes this one most?", options: request.participants.map((p) => ({ member: p.ref })), correct: 0 },
      { prompt: "Which is from the 1990s?", options: request.recordings.slice(0, 3).map((r) => ({ recording: r.ref })), correct: 1, explanation: null },
      { prompt: "Guess the genre", options: [{ text: "Rock" }, { text: "Jazz" }], correct: 1 },
    ].slice(0, request.count),
  }));
  module.blendExtension("poster", { kind: "artwork", label: "Poster", timeout_ms: 8000 }, (request) => solidPng(256, request.colors[0] ?? "#000000"));
  module.blendExtension("elsewhere", { kind: "taste_profile", label: "Listening elsewhere" }, (_request, context) => {
    assert.ok(context.userId);
    return {
      artists: [{ name: "Nina Simone", weight: 12 }, { musicbrainz_id: null, id: null, weight: 3 }],
      decades: { "1960": 5 }, languages: { en: 1 }, moods: { Calm: 2 },
    };
  });
  return module;
}

async function make(): Promise<[Module, SonaraHarness]> {
  const module = answers(new Module("community.example.blend", { secret: "s3cret", apiKey: null, apiUrl: null }));
  return [module, await SonaraHarness.create(module)];
}

test("the manifest section is built from the extensions", async () => {
  const [module] = await make();
  const section = module.blendManifest();
  assert.deepEqual(section.map((e) => [e.key, e.kind]), [
    ["calm_evening", "strategy"], ["overlap", "compatibility"], ["no_live", "rule"], ["majority", "voting"],
    ["facts", "statistics"], ["quiz", "challenge"], ["poster", "artwork"], ["elsewhere", "taste_profile"],
  ]);
  assert.deepEqual(section[0], { key: "calm_evening", kind: "strategy", label: "Calm evening", fields: { most: MOST } });
  assert.equal(section[6]?.timeout_ms, 8000);
  assert.ok(!("fields" in (section[7] ?? {})));
  const manifest: Manifest = {
    id: module.id, name: "Blend", version: "1.0.0", sonara_api_version: "1", runtime: "container", entrypoint: "http://blend:8080",
    minimum_sonara_version: "1.14.0", permissions: ["blend:extend"], blend_extensions: section,
  };
  assert.deepEqual(checkManifest(manifest), []);
  const none = () => ({});
  assert.throws(() => module.blendExtension("odd", { kind: "cards" as BlendKind, label: "Odd" }, none as never), /kind/);
  assert.throws(() => module.blendExtension("Odd", { kind: "rule", label: "Odd" }, () => ({ exclude: [] })), /2-32/);
  assert.throws(() => module.blendExtension("mine", { kind: "taste_profile", label: "Mine", fields: { most: MOST } }, () => ({})), /no fields/);
});

for (const kind of Object.keys(BLEND_KINDS) as BlendKind[]) {
  test(`a ${kind} extension answers what Sonara takes`, async () => {
    const [module, harness] = await make();
    const key = module.blendManifest().find((e) => e.kind === kind)?.key as string;
    const result = await harness.blend(key);
    assert.equal(result.status, 200);
    assert.deepEqual(result.problems, []);
    assert.equal(result.request.kind, kind);
    if (kind === "strategy") {
      const request = result.request as BlendRequests["strategy"];
      assert.deepEqual(request.config, { most: 0.5 }); // the fields' defaults
      assert.deepEqual(Object.keys(result.body.scores), request.recordings.map((r) => r.ref));
    }
    if (kind === "artwork") {
      assert.deepEqual(pngSize(Uint8Array.from(atob(result.body.png), (c) => c.charCodeAt(0))), { width: 256, height: 256 });
    }
  });
}

test("requests follow the protocol", () => {
  for (const kind of Object.keys(BLEND_KINDS) as BlendKind[]) {
    const request = sampleBlendRequest(kind, { participants: 2 }) as unknown as Record<string, any>;
    if (kind === BLEND_PERSONAL_KIND) {
      assert.deepEqual(Object.keys(request), [...BLEND_TASTE_PROFILE_REQUEST_FIELDS]);
      continue;
    }
    assert.deepEqual(Object.keys(request), [...BLEND_REQUEST_FIELDS, ...BLEND_KIND_REQUEST_FIELDS[kind]]);
    assert.deepEqual(Object.keys(request["blend"]), [...BLEND_BLEND_FIELDS]);
    const parts = BLEND_PARTS[kind as Exclude<BlendKind, "taste_profile">] as readonly string[];
    for (const person of (request["participants"] ?? []) as Record<string, any>[]) {
      assert.deepEqual(Object.keys(person).sort(), ["ref", "confidence", ...parts].sort());
      for (const part of parts) {
        if (part === "sound" || part === "habits") continue;
        const shares = Object.values(person[part] as Record<string, number>);
        assert.ok(shares.length <= BLEND_TOP[part as keyof typeof BLEND_TOP]);
        assert.ok(shares.every((share) => share > 0 && share <= 1));
      }
    }
    if (kind === "strategy" || kind === "rule" || kind === "challenge") {
      for (const recording of request["recordings"]) assert.deepEqual(Object.keys(recording), [...BLEND_RECORDING_FIELDS]);
    }
    if (kind === "voting") {
      assert.equal(request["voters"], 2);
      for (const recording of request["recordings"]) assert.ok(Object.keys(recording.counts).every((v) => (BLEND_VOTES as readonly string[]).includes(v)));
    }
  }
  assert.equal(sampleBlendRequest("artwork", { size: 5000, colors: ["#123456", "red"] }).size, 2048);
  assert.deepEqual(sampleBlendRequest("artwork", { colors: ["#123456", "red"] }).colors, ["#123456"]);
  assert.throws(() => sampleBlendRequest("compatibility", { participants: 1 }), /two/);
  assert.throws(() => sampleBlendRequest("cards" as BlendKind), /unknown kind/);
});

test("calls are signed and routed by operation", async () => {
  const [module, harness] = await make();
  const request = sampleBlendRequest("rule");
  assert.equal((await harness.call("POST", "/blend/no_live/filter", request)).status, 200);
  assert.equal((await harness.call("POST", "/blend/no_live/filter", request, { signed: false })).status, 401);
  const path = "/sonara/v1/blend/no_live/filter";
  const raw = JSON.stringify(request);
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw) };
  assert.equal((await module.handle("POST", path, headers, raw.replaceAll('"live"', '"remix"'))).status, 401); // changed after signing
  assert.deepEqual(await harness.call("POST", "/blend/no_live/rank", request), { status: 404, body: { error: "not supported" } });
  assert.deepEqual(await harness.call("POST", "/blend/nothing/filter", request), { status: 404, body: { error: "no such Blend extension" } });
  assert.equal((await harness.call("GET", "/blend/no_live/filter")).status, 404);
});

test("a taste profile is asked about one person", async () => {
  const module = new Module("community.example.mine", { secret: "s3cret", apiKey: null, apiUrl: null });
  const seen: [unknown, BlendContext][] = [];
  module.blendExtension("elsewhere", { kind: "taste_profile", label: "Listening elsewhere" }, (request, context) => {
    seen.push([request, context]);
    return { genres: [{ name: "Jazz", weight: 1 }] };
  });
  const harness = await SonaraHarness.create(module);
  const result = await harness.blend("elsewhere", undefined, { userId: "7b0c6a1e-0000-4000-8000-000000000001" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.problems, []);
  const [request, context] = seen[0] as [unknown, BlendContext];
  assert.deepEqual(request, { version: 1, kind: "taste_profile" });
  assert.equal(context.userId, "7b0c6a1e-0000-4000-8000-000000000001");
  assert.deepEqual([context.key, context.kind], ["elsewhere", "taste_profile"]);
  await harness.blend("elsewhere");
  assert.equal(seen[1]?.[1].userId, "u1");
});

test("an answer Sonara would drop is logged and sent anyway", async (t) => {
  const module = new Module("community.example.wrong", { secret: "s3cret", apiKey: null, apiUrl: null });
  module.blendExtension("wrong", { kind: "strategy", label: "Wrong" }, () => ({ scores: { r999: 2 } }));
  const harness = await SonaraHarness.create(module);
  const warn = t.mock.method(console, "warn", () => undefined);
  const result = await harness.blend("wrong");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { scores: { r999: 2 } }); // sent anyway: Sonara decides
  assert.deepEqual(result.problems, ["scores: not a recording of this request", "scores.r999: a number from 0 to 1"]);
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).includes("Sonara will drop this answer of Blend extension wrong")));
});

test("a failing handler answers an error", async (t) => {
  const module = new Module("community.example.broken", { secret: "s3cret", apiKey: null, apiUrl: null });
  module.blendExtension("broken", { kind: "statistics", label: "Broken" }, () => {
    throw new Error("the database is gone");
  });
  const harness = await SonaraHarness.create(module);
  t.mock.method(console, "error", () => undefined);
  const result = await harness.blend("broken");
  assert.equal(result.status, 500);
  assert.deepEqual(result.problems, ['HTTP 500: {"error":"the database is gone"}']);
});

const problems = (kind: BlendKind, answer: unknown, options = {}) => blendAnswerProblems(sampleBlendRequest(kind, options), answer);

test("answers are checked like Sonara checks them", () => {
  assert.deepEqual(problems("rule", []), ["the answer is not a JSON object"]);
  assert.deepEqual(problems("rule", {}), ["exclude: required: a list"]);
  assert.deepEqual(problems("rule", { exclude: null }), ["exclude: must be a list"]);
  assert.deepEqual(problems("rule", { exclude: ["r1", "r".repeat(17), 3] }), [
    "exclude.1: a reference of at most 16 characters", "exclude.2: a reference of at most 16 characters",
  ]);
  assert.deepEqual(problems("rule", { exclude: [], anything: "else" }), []); // fields Sonara doesn't know are ignored
  assert.deepEqual(problems("strategy", { scores: {} }), ["scores: an object of 1 to 500 entries"]);
  // as Sonara gets it: JSON has no NaN (it is sent as null) and no undefined (left out)
  assert.deepEqual(problems("strategy", { scores: { r1: true, r2: "0.5", r3: 1, r4: Number.NaN, r5: undefined } }), [
    "scores.r1: a number from 0 to 1", "scores.r2: a number from 0 to 1", "scores.r4: a number from 0 to 1",
  ]);
  assert.deepEqual(problems("strategy", { scores: { r1: 10n } }), [
    "the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)",
  ]);
  assert.deepEqual(problems("voting", { keep: { r1: 1, r2: false } }), ["keep.r1: true or false"]);
  assert.deepEqual(problems("compatibility", { overall: null }), []);
  assert.deepEqual(problems("compatibility", {}), ["overall: required (a number from 0 to 100, or null)"]);
  assert.deepEqual(problems("compatibility", { overall: 101, categories: { vibes: 1, eras: null }, pairs: [
    { members: ["m1", "m1"] }, { members: ["m1", "m2"], overall: -1 }, { members: ["m2", "m1"] }, { members: ["m1", "m9"] }, { members: ["m1"] },
  ] }), [
    "overall: a number from 0 to 100, or null", "categories: unknown category 'vibes'", "pairs.0: the same people twice",
    "pairs.1.overall: a number from 0 to 100, or null", "pairs.2: the same people twice", "pairs.3.members.1: not a participant of this request",
    "pairs.4.members: a list of two participants",
  ]);
  const card = { label: "Most played", value: 3 };
  assert.deepEqual(problems("statistics", { cards: Array.from({ length: 13 }, () => card) }), ["cards: a list of 0 to 12 entries"]);
  assert.deepEqual(problems("statistics", { cards: [
    { ...card, label: "<b></b>" }, { ...card, value: true }, { ...card, value: " " }, { ...card, member: "m4" },
    { ...card, detail: "x".repeat(1001) }, { value: 1 }, { ...card, member: "" },
  ] }), [
    "cards.0.label: needs text", "cards.1.value: text or a number", "cards.2.value: needs text",
    "cards.3.member: not a participant of this request", "cards.4.detail: text of at most 1000 characters",
    "cards.5.label: text of 1 to 200 characters",
  ]);
  const question = { prompt: "Who?", options: [{ member: "m1" }, { member: "m2" }], correct: 1 };
  assert.deepEqual(problems("challenge", { questions: [question] }), []);
  assert.deepEqual(problems("challenge", { questions: [
    { ...question, correct: 2 }, { ...question, correct: true }, { ...question, correct: 1.5 },
    { ...question, options: [{ member: "m1" }] }, { ...question, options: [{ text: "a", member: "m1" }, {}] },
    { ...question, options: [{ text: "Rock" }, { text: " Rock" }] },
    { ...question, options: [{ recording: "r1" }, { recording: "r99" }, { member: "m9" }] },
  ] }), [
    "questions.0.correct: no such option",
    "questions.1.correct: the index of the right option (a whole number from 0 to 5)",
    "questions.2.correct: the index of the right option (a whole number from 0 to 5)",
    "questions.3.options: a list of 2 to 6 options",
    "questions.4.options.0: one of text, member and recording",
    "questions.4.options.1: one of text, member and recording", "questions.5: an option is there twice",
    "questions.6.options.1: not a recording of this request",
    "questions.6.options.2: not a participant of this request",
  ]);
  // a challenge's recordings are the request's and those in participants' tastes
  const request = sampleBlendRequest("challenge", { recordings: 3 });
  const sent = new Set(request.recordings.map((r) => r.ref));
  const liked = Object.keys(request.participants[0]?.recordings ?? {}).find((r) => !sent.has(r)) as string;
  assert.deepEqual(blendAnswerProblems(request, { questions: [{ ...question, options: [{ recording: liked }, { recording: "r1" }] }] }), []);
});

test("covers are square PNGs", () => {
  const cover = (data: Uint8Array) => problems("artwork", pngAnswer(data));
  assert.deepEqual(cover(solidPng(256)), []);
  assert.deepEqual(cover(solidPng(2048)), []);
  assert.deepEqual(cover(solidPng(255)), ["png: a square of 256 to 2048 pixels"]);
  assert.deepEqual(cover(new TextEncoder().encode("\xff\xd8\xff\xe0 a JPEG")), ["png: not a PNG"]);
  const broken = solidPng(256).slice();
  broken[20] = (broken[20] as number) ^ 1; // the header no longer matches its checksum
  assert.deepEqual(cover(broken), ["png: not a PNG"]);
  assert.deepEqual(problems("artwork", { png: "not base64!" }), ["png: not a picture Sonara can read"]);
  assert.deepEqual(problems("artwork", { png: "" }), ["png: base64 of a PNG is required"]);
  assert.deepEqual(pngSize(solidPng(300, "#ff0000")), { width: 300, height: 300 });
  assert.ok(problems("artwork", { png: "A".repeat(1_000_000) }).includes("the answer is larger than 1,000,000 bytes"));
  assert.deepEqual(problems("statistics", { cards: [], padding: "x".repeat(300_000) }), ["the answer is larger than 300,000 bytes"]);
});

test("taste profiles are checked like Sonara checks them", () => {
  const request = sampleBlendRequest("taste_profile");
  assert.deepEqual(blendAnswerProblems(request, {}), []);
  assert.deepEqual(blendAnswerProblems(request, {
    artists: [{ name: "A" }, { id: "x".repeat(65), weight: -1 }, "B"], genres: null,
    decades: { "1990": 1, "199": 1, "1990s": 2 }, languages: { en: "a lot" }, moods: { calm: 2_000_000 },
  }), [
    "artists.0.weight: required: a number from 0 to 1,000,000", "artists.1.id: text of at most 64 characters",
    "artists.1.weight: required: a number from 0 to 1,000,000",
    "artists.2: an object with weight and id, musicbrainz_id or name", "genres: must be a list",
    "decades: years like 1990", "decades: years like 1990", "languages.en: a number from 0 to 1,000,000",
    "moods.calm: a number from 0 to 1,000,000",
  ]);
});
