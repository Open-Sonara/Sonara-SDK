import assert from "node:assert/strict";
import { test } from "node:test";

import { SonaraAPIError, SonaraClient, checkManifest, checkVersionTypes, cleanKeywords, type Manifest, type VersionType } from "../src/index.js";
import { MockSonara } from "../src/testing.js";

// Recording versions (Sonara Phase 33): the manifest's version_types, and suggesting version types for tracks.

const MUSIC_BOX: VersionType = {
  slug: "music_box_cover", name: "Music box cover", description: "A melody played on a music box", category: "arrangement",
  same_performance: false, keywords: ["music box", "musicbox", "オルゴール"],
};
const KEYWORD_RULE = "use letters, numbers, spaces and ' & + . - (up to 60 characters)";

const manifest = (versionTypes: unknown, permissions: Manifest["permissions"] = ["versions:write"], extra: Partial<Manifest> = {}): Manifest => ({
  id: "community.example.versions", name: "Versions", version: "1.0.0", sonara_api_version: "1", runtime: "container",
  entrypoint: "http://versions:8080", permissions, version_types: versionTypes as VersionType[], ...extra,
});

test("version_types are checked like the server", () => {
  assert.deepEqual(checkManifest(manifest([MUSIC_BOX])), []);
  assert.deepEqual(checkManifest(manifest([{ slug: "hyperpop", name: "Hyperpop edit" }])), []); // category defaults to other
  assert.deepEqual(checkManifest(manifest(undefined, [])), []);
  // versions:write alone suggests Sonara's own types: it needs no version_types
  assert.deepEqual(checkManifest(manifest([], ["versions:write"])), []);
  assert.deepEqual(checkManifest(manifest([MUSIC_BOX], [])), ["version_types need the versions:write permission"]);
  assert.deepEqual(checkManifest(manifest([MUSIC_BOX, { ...MUSIC_BOX }])), ["version_types: a slug is used twice"]);
  assert.deepEqual(checkManifest(manifest(Array.from({ length: 21 }, (_, n) => ({ ...MUSIC_BOX, slug: `type_${n}` })))), ["version_types: at most 20"]);
  assert.deepEqual(checkManifest(manifest({ slug: "x" })), ["version_types: a list of version types"]);
  assert.deepEqual(checkManifest(manifest(null)), ["version_types: a list of version types"]); // JSON null is refused
  assert.deepEqual(checkManifest(manifest(["cover"])), ["version_types.0: an object with slug and name"]);
  const bad = { slug: "8bit", name: " ", description: "x".repeat(301), category: "genre", same_performance: "yes", pattern: ".*" };
  assert.deepEqual(checkManifest(manifest([bad])), [
    "version_types.0: unknown key pattern",
    "version_types.0.slug: 2-32 lower-case letters, digits and _, starting with a letter",
    "version_types.0.name: 1-60 characters",
    "version_types.0.description: at most 300 characters",
    "version_types.0.category: one of edit, performance, arrangement, derivative, release, other",
    "version_types.0.same_performance: true or false",
  ]);
  assert.deepEqual(checkVersionTypes([{ slug: "cover_x", name: "X", category: null, keywords: null }], ["versions:write"]), [
    "version_types.0.category: one of edit, performance, arrangement, derivative, release, other",
    "version_types.0.keywords: a list of at most 20 words or phrases",
  ]);
  for (const slug of ["a", "Cover", "x".repeat(33), "music-box", "_cover", null])
    assert.match(checkManifest(manifest([{ slug, name: "X" }]))[0] ?? "", /^version_types\.0\.slug:/, String(slug));
  assert.deepEqual(checkManifest(manifest([{ slug: "x".repeat(32), name: "x".repeat(60), description: null }])), []);
});

test("keywords are plain words", () => {
  assert.deepEqual(cleanKeywords(["  music   box ", "Music Box", "", "R&B", "lo-fi", "Mr. Brightside", "d'n'b"]),
    { keywords: ["music box", "R&B", "lo-fi", "Mr. Brightside", "d'n'b"], problems: [] });
  assert.deepEqual(checkManifest(manifest([{ slug: "regex", name: "Regex", keywords: [".*", "(live)", "x".repeat(61), 7] }])), [
    `version_types.0.keywords: “.*”: ${KEYWORD_RULE}`,
    `version_types.0.keywords: “(live)”: ${KEYWORD_RULE}`,
    `version_types.0.keywords: “${"x".repeat(60)}”: ${KEYWORD_RULE}`,
    "version_types.0.keywords: 7: a word or phrase (text)",
  ]);
  const many = Array.from({ length: 21 }, (_, n) => `word${n}`);
  assert.deepEqual(checkManifest(manifest([{ slug: "many", name: "Many", keywords: many }])), ["version_types.0.keywords: at most 20 keywords"]);
  assert.deepEqual(checkManifest(manifest([{ slug: "one", name: "One", keywords: "music box" }])), ["version_types.0.keywords: a list of at most 20 words or phrases"]);
});

test("static modules can't add version types", () => {
  const base: Manifest = { id: "community.example.versions", name: "Versions", version: "1.0.0", sonara_api_version: "1", runtime: "static", version_types: [MUSIC_BOX] };
  assert.deepEqual(checkManifest(base), ["version_types: a static module can't add version types (it can't ask for versions:write)"]);
  assert.ok(checkManifest({ ...base, permissions: ["versions:write"] }).includes("a static module can only ask for ui:custom_code"));
});

test("the new events are known", () => {
  const events: Manifest["events"] = ["track.alternative_imported", "track.original_discovered", "track.alternative_version_discovered",
    "track.relationship_established", "track.relationship_review_requested"];
  assert.deepEqual(checkManifest(manifest([], ["events:subscribe"], { events })), []);
});

test("the client suggests and withdraws version types", async () => {
  const sonara = await MockSonara.start();
  try {
    sonara.tracks.push({ id: "t1", title: "Open Road (Music Box)", artists: [] });
    const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
    const rows = await client.setVersionTypes("t1", [{ slug: "music_box_cover", confidence: 0.92, evidence: "Timbre" }, { slug: "instrumental", confidence: 0.5 }]);
    assert.deepEqual(rows.map((r) => [r.slug, r.status, r.origin, r.module_id]), [["music_box_cover", "confirmed", "module", "mock"], ["instrumental", "suggested", "module", "mock"]]);
    assert.equal(rows[1]?.evidence, "Suggested by Mock module");
    assert.deepEqual(rows[0]?.sources, [{ origin: "module", confidence: 0.92, evidence: "Timbre", module_id: "mock" }]);
    assert.deepEqual(sonara.requests.at(-1), ["PUT", "/api/v1/tracks/t1/version-types/module"]);
    // a new call replaces what the module said before
    await client.setVersionTypes("t1", [{ slug: "instrumental", confidence: 0.85 }]);
    assert.deepEqual(sonara.versionTypes.get("t1")?.map((s) => s.slug), ["instrumental"]);
    await client.clearVersionTypes("t1");
    assert.equal(sonara.versionTypes.size, 0);
    assert.deepEqual(sonara.requests.at(-1), ["DELETE", "/api/v1/tracks/t1/version-types/module"]);

    const fields = (expected: Record<string, string[]> | string[]) => (error: unknown) => {
      if (!(error instanceof SonaraAPIError) || error.status !== 422) return false;
      if (Array.isArray(expected)) assert.deepEqual(Object.keys(error.fields).sort(), [...expected].sort());
      else assert.deepEqual(error.fields, expected);
      return true;
    };
    await assert.rejects(client.setVersionTypes("nope", [{ slug: "cover", confidence: 0.9 }]), (error: unknown) => error instanceof SonaraAPIError && error.status === 404);
    await assert.rejects(client.setVersionTypes("t1", Array.from({ length: 11 }, (_, n) => ({ slug: `type_${n}`, confidence: 0.5 }))), fields({ types: ["at most 10"] }));
    await assert.rejects(client.setVersionTypes("t1", [{ slug: "cover", confidence: 1.5, evidence: "x".repeat(301), why: "?" } as never]),
      fields(["types.0.confidence", "types.0.evidence", "types.0.why"]));
    sonara.activeVersionTypes = new Set(["cover", "music_box_cover"]);
    await assert.rejects(client.setVersionTypes("t1", [{ slug: "cover", confidence: 0.9 }, { slug: "retired", confidence: 0.9 }]),
      fields({ "types.1.slug": ["not an active version type"] }));
    assert.deepEqual(await client.setVersionTypes("t1", []), []);
  } finally {
    await sonara.stop();
  }
});
