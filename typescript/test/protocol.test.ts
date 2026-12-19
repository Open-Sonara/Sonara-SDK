import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  ASSET_TYPES, CAPABILITIES, COMPONENT_CAPABILITIES, COMPONENT_TARGETS, EVENTS, FRONTEND_KEYS, LISTENING_CAPABILITIES,
  MARKER_KINDS, MAX_ASSETS_TOTAL, MAX_ASSET_BYTES, MAX_ASSET_FILES, MAX_MARKERS, MAX_RANGES, PERMISSIONS, RUNTIMES, SLOTS,
  UNSUPPORTED_CAPABILITIES, ui,
} from "../src/index.js";
import { sign } from "../src/module.js";
import { ASSET_PATH, COMPONENT_HEIGHT, CONTENT_GROUPS, REFRESH_S, SOURCE_ONLY_GROUPS, STATIC_FORBIDDEN, STATIC_PERMISSIONS } from "../src/manifest.js";

// dist/test/protocol.test.js -> the repository's protocol/ folder
const protocol = JSON.parse(readFileSync(new URL("../../../protocol/module-protocol-v1.json", import.meta.url), "utf8"));

test("vocabularies match the protocol description", () => {
  assert.equal(protocol.protocol_version, "1");
  assert.deepEqual([...PERMISSIONS].sort(), Object.keys(protocol.permissions).sort());
  assert.deepEqual([...EVENTS].sort(), Object.keys(protocol.events).sort());
  assert.deepEqual([...CAPABILITIES].sort(), Object.keys(protocol.capabilities).sort());
  const unsupported = Object.entries(protocol.capabilities as Record<string, { supported: boolean }>).filter(([, v]) => !v.supported).map(([k]) => k);
  assert.deepEqual([...UNSUPPORTED_CAPABILITIES], unsupported);
  assert.deepEqual([...FRONTEND_KEYS], protocol.frontend_keys);
  assert.deepEqual([...RUNTIMES], protocol.runtimes);
});

test("slots, markers and components match the protocol description", () => {
  assert.deepEqual(SLOTS, protocol.slots);
  assert.deepEqual([...MARKER_KINDS], protocol.markers.kinds);
  assert.deepEqual([MAX_MARKERS, MAX_RANGES], [protocol.markers.max_markers, protocol.markers.max_ranges]);
  const components = protocol.components;
  assert.equal(components.needs, "ui:custom_code");
  assert.deepEqual([...COMPONENT_TARGETS], components.targets);
  assert.deepEqual([...COMPONENT_CAPABILITIES], components.capabilities);
  assert.deepEqual([...LISTENING_CAPABILITIES].sort(), [...components.listening_capabilities].sort());
  assert.deepEqual(Object.keys(ASSET_TYPES).sort(), [...components.asset_types].sort());
  assert.deepEqual([MAX_ASSET_FILES, MAX_ASSET_BYTES, MAX_ASSETS_TOTAL], [components.max_files, components.max_file_bytes, components.max_total_bytes]);
});

test("block helpers cover every block type and tone", () => {
  const made = [ui.heading("h"), ui.text("t"), ui.stats(["a", "1"]), ui.list(ui.item("x")), ui.table(["a"], [["1"]]),
    ui.tracks("t1"), ui.badge("b"), ui.link("l", "/x"), ui.button("b", "go"), ui.divider(), ui.chips("FLAC"),
    ui.properties(["Label", "Columbia"]), ui.progress("Scanned", 42), ui.callout("Heads up"), ui.albums("a1"),
    ui.artists("r1"), ui.input("note", "Save"), ui.columns([ui.heading("Left")], [ui.text("Right")])];
  assert.deepEqual(made.map((b) => b.type), protocol.block_types);
  const answer = ui.markers((protocol.markers.kinds as ui.MarkerKind[]).map((kind) => ui.marker(1, "m", kind)), [ui.range(0, 1, "r")]);
  assert.deepEqual(answer.markers.map((m) => m.kind), protocol.markers.kinds);
  const tones: ui.Tone[] = ["neutral", "good", "warning", "bad"];
  assert.deepEqual([...tones].sort(), [...protocol.badge_tones].sort());
});

test("signature vector", () => {
  assert.match(protocol.signature.path, /query string/);
  const v = protocol.signature.vector;
  assert.equal(sign(v.secret, v.timestamp, v.method, v.path, v.body), v.signature);
});

test("manifest rules match the protocol description", () => {
  const components = protocol.components;
  assert.deepEqual(ASSET_TYPES, components.asset_content_types);
  assert.equal(ASSET_PATH.source, new RegExp(components.asset_path_pattern).source);
  assert.deepEqual({ ...COMPONENT_HEIGHT }, components.height);
  assert.deepEqual({ ...REFRESH_S }, protocol.refresh_s);
  assert.deepEqual([...CONTENT_GROUPS], protocol.content_groups);
  assert.deepEqual([...SOURCE_ONLY_GROUPS], protocol.source_only_groups);
  assert.deepEqual([...STATIC_FORBIDDEN], protocol.static.forbidden);
  assert.deepEqual([...STATIC_PERMISSIONS], protocol.static.permissions);
});

test("module data, settings panels and real-time sections match the protocol description", async () => {
  const m = await import("../src/manifest.js");
  const { CHANNELS } = await import("../src/testing.js");
  assert.deepEqual([...m.PROVIDER_OPERATIONS], protocol.provider_operations);
  const videos = protocol.music_videos;
  assert.ok((m.PROVIDER_OPERATIONS as readonly string[]).includes(videos.operation));
  assert.equal(videos.capability, "music_videos");
  assert.deepEqual([[...m.MUSIC_VIDEO_HOSTS], [...m.VIDEO_KINDS], m.MAX_VIDEOS], [videos.hosts, videos.kinds, videos.max_videos]);
  assert.deepEqual([...m.MODULE_ONLY_SCOPES], protocol.module_only_scopes);
  const config = protocol.config_schema;
  assert.equal(m.CONFIG_KEY.source, new RegExp(config.key_pattern).source);
  assert.equal(m.MAX_CONFIG_FIELDS, config.max_fields);
  assert.deepEqual([...m.CONFIG_FIELDS], config.fields);
  assert.deepEqual([...m.CONFIG_FIELD_TYPES], protocol.config_field_types);
  assert.deepEqual([m.CONFIG_LIMITS.title, m.CONFIG_LIMITS.description, m.CONFIG_LIMITS.enum, m.CONFIG_LIMITS.pattern],
    [config.title_max, config.description_max, config.enum_max, config.pattern_max]);
  assert.deepEqual({ ...m.CONFIG_LIMITS.maxLength }, config.max_length);
  assert.deepEqual(protocol.settings_panels, { source: "optional", component: false, without_source: "config_schema" });
  assert.deepEqual([...m.OPTIONAL_SOURCE_GROUPS], ["settings_panels"]);
  assert.equal(protocol.activation.signed, true);
  assert.equal(protocol.activation.pre_shared_secret, "SONARA_MODULE_SECRET");
  assert.equal(protocol.activation.insecure_flag, "SONARA_INSECURE_ACTIVATION");
  assert.equal(protocol.inbox_upload.path, "/api/v1/inbox/uploads");
  assert.equal(protocol.analysis.path, "/api/v1/tracks/{track_id}/analysis/module");
  assert.ok((m.PERMISSIONS as readonly string[]).includes(protocol.inbox_upload.needs));
  assert.ok((m.PERMISSIONS as readonly string[]).includes(protocol.analysis.needs));
  assert.deepEqual([protocol.realtime.websocket, protocol.realtime.sse], ["/api/v1/ws", "/api/v1/events"]);
  assert.deepEqual([...CHANNELS], Object.keys(protocol.realtime.channels));
});

test("the storage section matches the protocol description", async () => {
  const storage = await import("../src/storage.js");
  const section = protocol.storage;
  assert.deepEqual([section.needs, section.capability], [storage.STORAGE_PERMISSION, storage.STORAGE_CAPABILITY]);
  assert.ok(protocol.permissions[storage.STORAGE_PERMISSION] && protocol.capabilities[storage.STORAGE_CAPABILITY].supported);
  assert.equal(storage.STORAGE_KEY.source, section.key_pattern);
  assert.deepEqual([...storage.STORAGE_PROVIDER_KEYS], section.provider_keys);
  assert.deepEqual([...storage.STORAGE_CAPABILITIES], section.capabilities);
  assert.deepEqual([...storage.STORAGE_REQUIRED_CAPABILITIES], section.required_capabilities);
  const limits = storage.STORAGE_LIMITS;
  assert.deepEqual([limits.providers, limits.name, limits.description, limits.maxObjectMb, limits.keyBytes, limits.list],
    [section.max_providers, section.name_max, section.description_max, section.max_object_mb.maximum, section.max_key_bytes, section.calls.list.max_limit]);
  const paths = Object.fromEntries(Object.entries(section.calls as Record<string, { path: string }>).map(([name, call]) => [name, call.path]));
  const path = (operation: string) => storage.STORAGE_PATH.replace("{operation}", operation);
  assert.deepEqual(paths, { ...Object.fromEntries(storage.STORAGE_JSON_OPERATIONS.map((op) => [op, path(op)])), read: path("read"), write: path("objects") });
  assert.deepEqual([section.calls.write.method, section.calls.write.header], ["PUT", storage.STORAGE_REQUEST_HEADER]);
  assert.deepEqual([...storage.STORAGE_REQUEST_FIELDS], section.calls.write.header_fields);
  assert.deepEqual([...storage.STORAGE_OBJECT_FIELDS], section.object_fields);
  assert.deepEqual(storage.STORAGE_ERRORS, section.errors);
  assert.equal(storage.STORAGE_MAX_JSON_RESPONSE, section.max_json_response_bytes);
});

test("the version_types section matches the protocol description", async () => {
  const versions = await import("../src/versions.js");
  const { MODULE_ONLY_SCOPES } = await import("../src/manifest.js");
  const section = protocol.version_types;
  assert.equal(section.needs, versions.VERSIONS_PERMISSION);
  assert.deepEqual(protocol.permissions[versions.VERSIONS_PERMISSION].scopes, [versions.VERSIONS_PERMISSION]);
  assert.ok((MODULE_ONLY_SCOPES as readonly string[]).includes(versions.VERSIONS_PERMISSION));
  assert.deepEqual([...versions.VERSION_TYPE_KEYS], section.keys);
  assert.equal(versions.VERSION_TYPE_SLUG.source, section.slug_pattern);
  assert.deepEqual([...versions.VERSION_TYPE_CATEGORIES], section.categories);
  const limits = versions.VERSION_TYPE_LIMITS;
  assert.deepEqual([limits.types, limits.keywords, limits.assign], [section.max_types, section.max_keywords, section.assign.max_types]);
  assert.match(section.keywords, /never patterns/);
  assert.ok(section.keywords.includes(`up to ${limits.keyword} characters`));
  assert.deepEqual([...versions.VERSION_TYPE_INACTIVE_WHEN], section.inactive_when);
  const assign = section.assign;
  assert.deepEqual([assign.path, assign.methods, assign.scope, assign.origin],
    [versions.VERSION_TYPES_PATH, [...versions.VERSION_TYPES_METHODS], versions.VERSIONS_PERMISSION, "module"]);
  assert.deepEqual([[...versions.VERSION_TYPES_FIELDS], [...versions.VERSION_TYPE_FIELDS]], [assign.fields, assign.type_fields]);
  assert.ok(assign.confirmed_from.includes(String(versions.VERSION_TYPE_AUTO_CONFIRM)));
  const added = ["track.alternative_imported", "track.original_discovered", "track.alternative_version_discovered",
    "track.relationship_established", "track.relationship_review_requested"];
  assert.deepEqual(added.map((e) => protocol.events[e].needs), added.map(() => "library:read"));
  assert.equal(protocol.events["track.alternative_version_discovered"].scope, "user");
});

test("watch_targets section matches the protocol description", async () => {
  const m = await import("../src/manifest.js");
  const section = protocol.watch_targets;
  assert.deepEqual([section.needs, section.capability], [m.WATCH_TARGETS_PERMISSION, m.WATCH_TARGETS_CAPABILITY]);
  assert.deepEqual(protocol.permissions[m.WATCH_TARGETS_PERMISSION].scopes, []);
  assert.deepEqual([...m.PROVIDER_CAPABILITIES], protocol.provider_capabilities);
  assert.ok((m.PROVIDER_OPERATIONS as readonly string[]).includes(section.operation));
  assert.deepEqual([...m.PROVIDER_OPERATIONS], protocol.provider_operations);
  assert.deepEqual([...m.WATCH_TARGET_KEYS], section.keys);
  assert.equal(m.WATCH_TARGET_KEY.source, section.key_pattern);
  assert.deepEqual([...m.CONFIG_FIELD_TYPES], section.field_types);
  assert.deepEqual([m.WATCH_LIMITS.types, m.WATCH_LIMITS.fields, m.WATCH_LIMITS.items], [section.max_types, section.max_fields, section.max_items]);
  assert.deepEqual(m.WATCH_INTERVAL_MINUTES, section.interval_minutes);
  assert.deepEqual([...m.WATCH_REQUEST_FIELDS], section.request_fields);
  assert.deepEqual([...m.WATCH_RESPONSE_FIELDS], section.response_fields);
  assert.deepEqual([...m.WATCH_ITEM_FIELDS], section.item_fields);
  assert.deepEqual([...m.WATCH_ITEM_KINDS], section.item_kinds);
  const watch = Object.entries(protocol.events as Record<string, { scope: string; needs: string }>).filter(([e]) => e.startsWith("watch."));
  assert.equal(watch.length, 15);
  for (const [, info] of watch) assert.equal(info.needs, "library:read");
  assert.equal(protocol.realtime.channels.watch, "library:read");
});

test("watch_targets are checked offline like the server checks them", async () => {
  const { checkManifest } = await import("../src/manifest.js");
  type M = Parameters<typeof checkManifest>[0];
  const base = { id: "community.example.labels", name: "Labels", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://labels:8080", permissions: ["watch:targets"], provider: { name: "Labels", capabilities: ["watch_targets"] } } as M;
  const good = { key: "label_feed", label: "Label newsletter", fields: { label: { type: "string", title: "Label", required: true } }, min_interval_minutes: 720 } as const;
  assert.deepEqual(checkManifest({ ...base, watch_targets: [good] }), []);
  assert.deepEqual(checkManifest(base), ["permissions: watch:targets needs watch_targets", "provider.capabilities: watch_targets needs watch_targets"]);
  const problems = checkManifest({ ...base, permissions: [], provider: { capabilities: [] },
    watch_targets: [good, { ...good, fields: { token: { type: "string", title: "Token", secret: true } }, min_interval_minutes: 5 }] });
  assert.ok(problems.includes("watch_targets need the watch:targets permission"));
  assert.ok(problems.includes("watch_targets need a provider with the watch_targets capability"));
  assert.ok(problems.includes("watch_targets: a key is used twice"));
  assert.ok(problems.some((p) => p.includes("never secret")));
  assert.ok(problems.includes("watch_targets[1].min_interval_minutes: 60-10080"));
});

test("migration_adapters section matches the protocol description", async () => {
  const m = await import("../src/manifest.js");
  const { MockSonara, SESSION_CHANNELS } = await import("../src/testing.js");
  const section = protocol.migration_adapters;
  assert.deepEqual([section.needs, section.capability], [m.MIGRATION_PERMISSION, m.MIGRATION_CAPABILITY]);
  assert.deepEqual(protocol.permissions[m.MIGRATION_PERMISSION].scopes, []);
  assert.equal(protocol.capabilities[m.MIGRATION_CAPABILITY].supported, true);
  assert.deepEqual([...m.MIGRATION_ADAPTER_KEYS], section.keys);
  assert.equal(m.MIGRATION_ADAPTER_KEY.source, section.key_pattern);
  assert.deepEqual([section.adapter_id, section.adapter_id_max], ["module:<module id>:<key>", m.MIGRATION_LIMITS.adapterId]);
  assert.deepEqual([...m.MIGRATION_SCOPES], section.scopes);
  assert.deepEqual([...m.CONFIG_FIELD_TYPES], section.field_types);
  assert.deepEqual([m.MIGRATION_LIMITS.adapters, m.MIGRATION_LIMITS.limitations], [section.max_adapters, section.max_limitations]);
  assert.deepEqual([...m.MIGRATION_CATEGORIES], section.categories);
  assert.deepEqual([...m.MIGRATION_CATEGORY_KEYS], section.category_keys);
  assert.deepEqual([...m.MIGRATION_SUPPORT_LEVELS], section.declared_levels);
  assert.equal(protocol.request_prefix + m.MIGRATION_PATH, section.path);
  assert.deepEqual([...m.MIGRATION_OPERATIONS], section.operation_names);
  assert.deepEqual([...m.MIGRATION_OPERATIONS], Object.keys(section.operations));
  const operations = section.operations as Record<string, { request: string[]; response: string[] }>;
  assert.deepEqual(m.MIGRATION_REQUEST_FIELDS, Object.fromEntries(Object.entries(operations).map(([op, spec]) => [op, spec.request])));
  assert.deepEqual(m.MIGRATION_RESPONSE_FIELDS, Object.fromEntries(Object.entries(operations).map(([op, spec]) => [op, spec.response])));
  assert.equal(section.operations.records.limit, m.MIGRATION_LIMITS.records);
  assert.deepEqual([section.timeout_s, section.max_json_response_bytes], [m.MIGRATION_LIMITS.timeoutS, m.MIGRATION_LIMITS.maxJsonResponse]);
  assert.deepEqual(Object.keys(section.category_records), m.MIGRATION_CATEGORIES.filter((c) => !(m.MIGRATION_BUNDLE_ONLY as readonly string[]).includes(c)));
  for (const record of Object.values(section.category_records as Record<string, string>)) assert.ok(record in section.record_types);
  assert.deepEqual([...m.MIGRATION_BUNDLE_ONLY], section.bundle_only_categories);
  const migration = Object.entries(protocol.events as Record<string, { scope: string; needs: string }>).filter(([e]) => e.startsWith("migration."));
  assert.equal(migration.length, 16);
  for (const [event, info] of migration) {
    assert.ok((m.EVENTS as readonly string[]).includes(event));
    assert.deepEqual([info.scope, info.needs], ["user", "library:read"]);
  }
  const channels = protocol.realtime.channels as Record<string, string>;
  assert.equal(channels["migration"], "session");
  assert.deepEqual([...SESSION_CHANNELS], Object.keys(channels).filter((c) => channels[c] === "session"));
  const sonara = await MockSonara.start();
  try {
    // the mock answers an API key, which never reaches session-only channels
    assert.deepEqual([...sonara.channels].sort(), Object.keys(channels).filter((c) => channels[c] !== "session").sort());
  } finally {
    await sonara.stop();
  }
});

test("Sonara Vault's events and session-only channel match the protocol", async () => {
  const m = await import("../src/manifest.js");
  const { SESSION_CHANNELS } = await import("../src/testing.js");
  const vault = Object.entries(protocol.events as Record<string, { scope: string; needs: string }>).filter(([e]) => e.startsWith("vault."));
  assert.equal(vault.length, 16);
  for (const [event, info] of vault) {
    assert.ok((m.EVENTS as readonly string[]).includes(event));
    assert.deepEqual([info.scope, info.needs], ["system", "events:subscribe"]);
  }
  const channels = protocol.realtime.channels as Record<string, string>;
  assert.equal(channels["vault"], "session");
  assert.ok((SESSION_CHANNELS as readonly string[]).includes("vault"));
});

test("Sonara Time Machine's events and session-only channel match the protocol", async () => {
  const m = await import("../src/manifest.js");
  const { MockSonara, SESSION_CHANNELS } = await import("../src/testing.js");
  const timemachine = Object.entries(protocol.events as Record<string, { scope: string; needs: string }>).filter(([e]) => e.startsWith("timemachine."));
  assert.equal(timemachine.length, 10);
  for (const [event, info] of timemachine) {
    assert.ok((m.EVENTS as readonly string[]).includes(event));
    assert.deepEqual([info.scope, info.needs], ["user", "statistics:read"]);
  }
  const channels = protocol.realtime.channels as Record<string, string>;
  assert.equal(channels["timemachine"], "session");
  assert.ok((SESSION_CHANNELS as readonly string[]).includes("timemachine"));
  const sonara = await MockSonara.start();
  try {
    assert.ok(!sonara.channels.has("timemachine")); // API keys never reach Time Machine's channel
  } finally {
    await sonara.stop();
  }
});

test("migration_adapters are checked offline like the server checks them", async () => {
  const { checkManifest } = await import("../src/manifest.js");
  type M = Parameters<typeof checkManifest>[0];
  const base = { id: "community.example.navidrome", name: "Navidrome migration", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://navidrome-migration:8080", permissions: ["migration:adapter"], capabilities: ["migration_integration"] } as M;
  const good: NonNullable<M["migration_adapters"]>[number] = {
    key: "navidrome", name: "Navidrome", description: "Playlists, favorites and play counts from a Navidrome server", scope: "personal",
    config_schema: { url: { type: "string", title: "Server address", required: true }, password: { type: "string", title: "Password", secret: true } },
    categories: {
      playlists: { support: "full", incremental: true },
      play_counts: { support: "partial", reason: "Navidrome keeps no skip counts" },
      history: { support: "unsupported", reason: "Navidrome keeps play counts, not individual plays" },
    },
    supported_versions: "0.50 and later", limitations: ["Smart playlists arrive as their current tracks"],
  };
  assert.deepEqual(checkManifest({ ...base, migration_adapters: [good] }), []);
  assert.deepEqual(checkManifest(base), ["permissions: migration:adapter needs migration_adapters", "capabilities: migration_integration needs migration_adapters"]);
  assert.deepEqual(checkManifest({ ...base, permissions: [], capabilities: [], migration_adapters: [good, { ...good, key: " navidrome " }] }), [
    "migration_adapters need the migration:adapter permission",
    "migration_adapters need the migration_integration capability",
    "migration_adapters: a key is used twice",
  ]);
  const bad = checkManifest({ ...base, migration_adapters: [{
    key: "Navidrome", name: " ", scope: "everyone", extra: 1, config_schema: { Server: { type: "url", title: "Server" } },
    categories: { playlists: { support: "partial" }, mixtapes: { support: "full", note: "x" }, history: { support: "maybe", incremental: "yes" }, settings: { support: "full" } },
    supported_versions: "x".repeat(201), limitations: ["", "x".repeat(301)],
  }] } as unknown as M);
  assert.deepEqual([...bad].sort(), [
    "migration_adapters[0]: unknown field extra",
    "migration_adapters[0].key: 2-32 lower case letters, digits and _, starting with a letter",
    "migration_adapters[0].name: 1-80 characters",
    "migration_adapters[0].scope: personal (people connect it) or server (administrators connect it)",
    "migration_adapters[0].config_schema.Server: lower case letters, digits and _",
    "migration_adapters[0].config_schema.Server.type: one of string, integer, number, boolean",
    "migration_adapters[0].categories.playlists: a partial or unsupported category needs a reason people can read",
    "migration_adapters[0].categories.mixtapes: unknown migration category",
    "migration_adapters[0].categories.mixtapes: unknown field note",
    "migration_adapters[0].categories.history.support: full, partial or unsupported",
    "migration_adapters[0].categories.history.incremental: true or false",
    "migration_adapters[0].categories.settings: only Sonara bundles carry this category, declare it unsupported",
    "migration_adapters[0].supported_versions: at most 200 characters",
    "migration_adapters[0].limitations[0]: a sentence of at most 300 characters",
    "migration_adapters[0].limitations[1]: a sentence of at most 300 characters",
  ].sort());
  assert.deepEqual(checkManifest({ ...base, migration_adapters: [{ ...good, categories: {} }] }), ["migration_adapters[0].categories: an object with at least one migration category"]);
  const many = checkManifest({ ...base, migration_adapters: Array.from({ length: 11 }, (_, i) => ({ ...good, key: `source_${i}`, limitations: Array(21).fill("x") })) });
  assert.ok(many.includes("migration_adapters: at most 10"));
  assert.ok(many.includes("migration_adapters[0].limitations: a list of at most 20 sentences"));
  assert.deepEqual(checkManifest({ ...base, id: `community.${"a".repeat(150)}`, migration_adapters: [good] }), [
    "migration_adapters[0].key: 'module:', the module id, ':' and the key together are at most 160 characters",
  ]);
  const asStatic = checkManifest({ ...base, runtime: "static", entrypoint: undefined, migration_adapters: [good] } as M);
  assert.ok(asStatic.includes("migration_adapters: a static module has no service to read sources through"));
});

test("Sonara Blend's events, session-only channel and blend_extensions section match the protocol", async () => {
  const m = await import("../src/manifest.js");
  const b = await import("../src/blend.js");
  const { MockSonara, SESSION_CHANNELS } = await import("../src/testing.js");
  const events = [
    "blend.created", "blend.member_joined", "blend.member_left", "blend.refreshed", "blend.generation_failed", "blend.track_suggested",
    "blend.track_approved", "blend.shared_favorite", "blend.compatibility_reached", "blend.discovery_liked", "blend.track_unavailable",
    "blend.track_available", "blend.milestone_reached", "blend.recap_ready",
  ];
  const all = protocol.events as Record<string, { scope: string; needs: string }>;
  assert.deepEqual(Object.keys(all).filter((e) => e.startsWith("blend.")), events);
  for (const event of events) {
    assert.ok((m.EVENTS as readonly string[]).includes(event));
    assert.deepEqual([all[event]?.scope, all[event]?.needs], ["user", "playlists:read"]);
  }
  assert.equal(protocol.realtime.channels["blend"], "session");
  assert.ok((SESSION_CHANNELS as readonly string[]).includes("blend"));
  const sonara = await MockSonara.start();
  try {
    assert.ok(!sonara.channels.has("blend")); // API keys never reach Blend's channel
  } finally {
    await sonara.stop();
  }
  const section = protocol.blend_extensions;
  assert.equal(section.needs, m.BLEND_PERMISSION);
  assert.ok((m.PERMISSIONS as readonly string[]).includes(m.BLEND_PERMISSION));
  assert.equal(section.version, b.BLEND_VERSION);
  assert.deepEqual([...m.BLEND_EXTENSION_KEYS], section.keys);
  assert.equal(m.BLEND_EXTENSION_KEY.source, section.key_pattern);
  assert.deepEqual([...m.CONFIG_FIELD_TYPES], section.field_types);
  assert.deepEqual([m.BLEND_LIMITS.extensions, m.BLEND_LIMITS.fields], [section.max_extensions, section.max_fields]);
  assert.deepEqual(m.BLEND_TIMEOUT_MS, section.timeout_ms);
  assert.equal(protocol.request_prefix + m.BLEND_PATH, section.path);
  assert.deepEqual([...b.BLEND_REQUEST_FIELDS], section.request_fields);
  assert.deepEqual([...b.BLEND_BLEND_FIELDS], section.blend_fields);
  assert.deepEqual([...b.BLEND_ONE_PER_BLEND], section.one_per_blend);
  const kinds = section.kinds as Record<string, Record<string, any>>;
  assert.deepEqual(m.BLEND_KINDS, Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v["operation"]])));
  assert.deepEqual(Object.keys(m.BLEND_KINDS), Object.keys(kinds));
  assert.deepEqual(b.BLEND_KIND_REQUEST_FIELDS, Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v["request"]])));
  assert.deepEqual(b.BLEND_RESPONSE_FIELDS, Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v["response"]])));
  const personal = kinds[m.BLEND_PERSONAL_KIND] as Record<string, any>;
  assert.equal(personal["personal"], true);
  assert.deepEqual([...b.BLEND_TASTE_PROFILE_REQUEST_FIELDS], personal["request_fields"]);
  assert.deepEqual([...b.BLEND_KNOWN_FIELDS], personal["item_fields"]);
  assert.ok(String(personal["header"]).startsWith("X-Sonara-User"));
  assert.deepEqual(Object.keys(kinds).filter((k) => kinds[k]?.["personal"]), [m.BLEND_PERSONAL_KIND]);
  assert.deepEqual([...b.BLEND_COMPATIBILITY_CATEGORIES], kinds["compatibility"]?.["categories"]);
  assert.deepEqual([...b.BLEND_PAIR_FIELDS], kinds["compatibility"]?.["pair_fields"]);
  assert.deepEqual([...b.BLEND_VOTES], kinds["voting"]?.["votes"]);
  assert.deepEqual([...b.BLEND_VOTED_RECORDING_FIELDS], kinds["voting"]?.["recording_fields"]);
  assert.deepEqual([[...b.BLEND_CARD_FIELDS], b.BLEND_ANSWER_LIMITS.cards], [kinds["statistics"]?.["card_fields"], kinds["statistics"]?.["max_cards"]]);
  const challenge = kinds["challenge"] as Record<string, any>;
  assert.deepEqual([[...b.BLEND_QUESTION_FIELDS], b.BLEND_ANSWER_LIMITS.options, b.BLEND_ANSWER_LIMITS.questions],
    [challenge["question_fields"], challenge["max_options"], challenge["max_questions"]]);
  const artwork = kinds["artwork"] as Record<string, any>;
  assert.deepEqual([b.BLEND_IMAGE_SIZES.minimum, b.BLEND_IMAGE_SIZES.maximum], [artwork["size"].minimum, artwork["size"].maximum]);
  assert.equal(artwork["max_json_response_bytes"], b.BLEND_ANSWER_LIMITS.maxArtworkResponse);
  assert.equal(section.max_json_response_bytes, b.BLEND_ANSWER_LIMITS.maxJsonResponse);
  assert.deepEqual([...b.BLEND_RECORDING_FIELDS], section.recordings.fields);
  assert.equal(section.recordings.max, b.BLEND_ANSWER_LIMITS.recordings);
  const people = section.participants;
  assert.deepEqual([...b.BLEND_PARTICIPANT_FIELDS], people.fields);
  assert.deepEqual(b.BLEND_PARTS, people.parts);
  assert.deepEqual(b.BLEND_TOP, people.top);
  assert.deepEqual(b.BLEND_SWITCHES, people.switches);
});

test("blend_extensions are checked offline like the server checks them", async () => {
  const { checkManifest } = await import("../src/manifest.js");
  type M = Parameters<typeof checkManifest>[0];
  const base = { id: "community.example.calm", name: "Calm", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://calm:8080", minimum_sonara_version: "1.14.0", permissions: ["blend:extend"] } as M;
  const good: NonNullable<M["blend_extensions"]>[number] = {
    key: "calm_evening", kind: "strategy", label: "Calm evening", description: "Rates quiet tracks higher in the evening",
    fields: { most: { type: "number", title: "Highest energy", default: 0.5, minimum: 0, maximum: 1 } }, timeout_ms: 3000,
  };
  const profile = { key: "listening_elsewhere", kind: "taste_profile", label: "Listening elsewhere" } as const;
  assert.deepEqual(checkManifest({ ...base, blend_extensions: [good, profile] }), []);
  assert.deepEqual(checkManifest(base), ["permissions: blend:extend needs blend_extensions"]);
  assert.deepEqual(checkManifest({ ...base, permissions: [], blend_extensions: [good, { ...good, key: " calm_evening " }] }), [
    "blend_extensions need the blend:extend permission", "blend_extensions: a key is used twice",
  ]);
  const bad = checkManifest({ ...base, blend_extensions: [
    { key: "Calm", kind: "cards", label: " ", description: "x".repeat(301), extra: 1,
      fields: { Most: { type: "float", title: "Most" }, token: { type: "string", title: "Token", secret: true } }, timeout_ms: 20_000 },
    { key: "mine", kind: "taste_profile", label: "Mine", fields: { x: { type: "string", title: "X" } } },
    { key: "slow", kind: "rule", label: "Slow", timeout_ms: null, fields: null },
    { key: "half", kind: "voting", label: "Half", timeout_ms: 499.5 },
  ] } as unknown as M);
  assert.deepEqual([...bad].sort(), [
    "blend_extensions[0]: unknown field extra",
    "blend_extensions[0].key: 2-32 lower case letters, digits and _, starting with a letter",
    "blend_extensions[0].kind: one of compatibility, taste_profile, strategy, rule, voting, statistics, challenge, artwork",
    "blend_extensions[0].label: 1-60 characters",
    "blend_extensions[0].description: at most 300 characters",
    "blend_extensions[0].fields.Most: lower case letters, digits and _",
    "blend_extensions[0].fields.Most.type: one of string, integer, number, boolean",
    "blend_extensions[0].fields.token: a Blend's settings are never secret (use config_schema)",
    "blend_extensions[0].timeout_ms: 500-10000 milliseconds",
    "blend_extensions[1]: a taste_profile has no fields (people's settings belong in a settings panel)",
    "blend_extensions[2].fields: an object of at most 10 settings",
    "blend_extensions[2].timeout_ms: 500-10000 milliseconds",
    "blend_extensions[3].timeout_ms: 500-10000 milliseconds",
  ].sort());
  const many = Array.from({ length: 17 }, (_, i) => ({
    ...good, key: `strategy_${i}`, fields: Object.fromEntries(Array.from({ length: 11 }, (_, n) => [`f${n}`, { type: "number" as const, title: "F" }])),
  }));
  const problems = checkManifest({ ...base, blend_extensions: many });
  assert.ok(problems.includes("blend_extensions: at most 16"));
  assert.ok(problems.includes("blend_extensions[0].fields: an object of at most 10 settings"));
  assert.deepEqual(checkManifest({ ...base, blend_extensions: { calm: good } } as unknown as M), ["blend_extensions: a list of extensions"]);
  const staticModule = { ...base, runtime: "static", entrypoint: null, permissions: ["ui:custom_code"], blend_extensions: [good] } as unknown as M;
  assert.ok(checkManifest(staticModule).includes("blend_extensions: a static module has no service to ask"));
});

test("Sonara Insights' events, session-only channel and insights_extensions section match the protocol", async () => {
  const m = await import("../src/manifest.js");
  const n = await import("../src/insights.js");
  const { MockSonara, SESSION_CHANNELS } = await import("../src/testing.js");
  const personal = [
    "insights.milestone_reached", "insights.streak_reached", "insights.favorite_artist_changed", "insights.genre_discovered",
    "insights.report_ready", "insights.report_failed", "insights.export_ready",
  ];
  const all = protocol.events as Record<string, { scope: string; needs: string }>;
  const events = Object.entries(all).filter(([e]) => e.startsWith("insights.")).map(([e, v]) => [e, v.scope, v.needs]);
  assert.deepEqual(events.sort(), [
    ...personal.map((e) => [e, "user", "statistics:read"]), ["insights.completeness_dropped", "system", "events:subscribe"],
  ].sort());
  assert.ok(events.every(([e]) => (EVENTS as readonly string[]).includes(e as string)));
  assert.equal(protocol.realtime.channels["insights"], "session");
  assert.ok((SESSION_CHANNELS as readonly string[]).includes("insights"));
  const sonara = await MockSonara.start();
  try {
    assert.ok(!sonara.channels.has("insights")); // API keys never reach Insights' channel
  } finally {
    await sonara.stop();
  }
  const section = protocol.insights_extensions;
  assert.equal(section.needs, m.INSIGHTS_PERMISSION);
  assert.ok((m.PERMISSIONS as readonly string[]).includes(m.INSIGHTS_PERMISSION));
  assert.deepEqual([section.minimum_sonara_version, section.version], [m.INSIGHTS_SINCE, n.INSIGHTS_VERSION]);
  assert.deepEqual([...m.INSIGHTS_EXTENSION_KEYS], section.keys);
  assert.equal(m.INSIGHTS_EXTENSION_KEY.source, section.key_pattern);
  assert.deepEqual([m.INSIGHTS_LIMITS.extensions, m.INSIGHTS_LIMITS.fields], [section.max_extensions, section.max_fields]);
  assert.deepEqual([m.INSIGHTS_REFRESH_HOURS, m.INSIGHTS_TIMEOUT_MS], [section.refresh_hours, section.timeout_ms]);
  assert.equal(protocol.request_prefix + m.INSIGHTS_PATH, section.path);
  assert.deepEqual([...n.INSIGHTS_REQUEST_FIELDS], section.request_fields);
  const { scopes } = section;
  assert.deepEqual([[...m.INSIGHTS_SCOPED], [...m.INSIGHTS_SCOPES], [...m.INSIGHTS_READERS]], [scopes.kinds, scopes.values, scopes.server_permissions]);
  assert.equal(m.INSIGHTS_READERS[0], scopes.server_default);
  const inputs = section.inputs as Record<string, Record<string, { needs: string; max: number | null }>>;
  const needs = Object.entries(inputs).map(([scope, names]) => [scope, Object.fromEntries(Object.entries(names).map(([i, v]) => [i, v.needs]))]);
  assert.deepEqual(m.INSIGHTS_INPUTS, Object.fromEntries(needs));
  const most = Object.values(inputs).flatMap((names) => Object.entries(names)).filter(([, v]) => v.max !== null).map(([i, v]) => [i, v.max]);
  assert.deepEqual(n.INSIGHTS_TOP, Object.fromEntries(most));
  assert.deepEqual(n.INSIGHTS_INPUT_FIELDS, section.input_fields);
  assert.equal(m.INSIGHTS_LABELS_NEED, section.dimension_needs);
  const kinds = section.kinds as Record<string, Record<string, any>>;
  const by = (name: string) => Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v[name]]));
  assert.deepEqual(m.INSIGHTS_KINDS, by("operation"));
  assert.deepEqual(Object.keys(m.INSIGHTS_KINDS), Object.keys(kinds));
  assert.deepEqual([n.INSIGHTS_KIND_REQUEST_FIELDS, n.INSIGHTS_RESPONSE_FIELDS], [by("request"), by("response")]);
  const limits = n.INSIGHTS_ANSWER_LIMITS;
  const { metric, dimension, billing, export: file } = kinds as Record<"metric" | "dimension" | "billing" | "export", Record<string, any>>;
  assert.deepEqual([[...m.INSIGHTS_UNITS], [...m.INSIGHTS_COMBINE]], [metric["units"], metric["combine"]]);
  assert.deepEqual([m.INSIGHTS_FIRST_DAYS, limits.againDays], [metric["first_days"], metric["again_days"]]);
  assert.deepEqual([...n.INSIGHTS_VALUE_FIELDS], metric["value_fields"]);
  assert.deepEqual([[...n.INSIGHTS_RECORDING_FIELDS], [...n.INSIGHTS_LABEL_FIELDS]], [dimension["recording_fields"], dimension["value_fields"]]);
  assert.equal(n.INSIGHTS_LABEL_ID.source, dimension["label_id_pattern"]);
  assert.deepEqual([limits.labels, limits.recordings, limits.labelsPerRecording],
    [dimension["max_labels"], dimension["max_recordings"], dimension["max_labels_per_recording"]]);
  for (const kind of ["widget", "report"] as const) {
    assert.deepEqual([...n.INSIGHTS_BLOCKS], kinds[kind]?.["blocks"]);
    assert.deepEqual([limits.blocks[kind], limits.charts[kind]], [kinds[kind]?.["max_blocks"], kinds[kind]?.["max_charts"]]);
  }
  assert.deepEqual([[...n.INSIGHTS_PROVIDER_FIELDS], [...n.INSIGHTS_CHARGE_FIELDS]], [billing["provider_fields"], billing["charge_fields"]]);
  assert.deepEqual([limits.charges, limits.billingDays], [billing["max_charges"], billing["days"]]);
  assert.deepEqual([[...n.INSIGHTS_COLUMN_FIELDS], m.INSIGHTS_FILES], [file["column_fields"], file["files"]]);
  assert.deepEqual([limits.maxFileBytes, limits.rows], [file["max_file_bytes"], file["max_rows"]]);
  const { chart } = section;
  assert.deepEqual([[...n.INSIGHTS_CHART_FIELDS], [...n.INSIGHTS_ALONG], [...m.INSIGHTS_UNITS]], [chart.fields, chart.along, chart.units]);
  assert.deepEqual(limits.points, chart.max_points);
  const charts = Object.entries(chart.charts as Record<string, { series: number[]; time_only: boolean }>);
  assert.deepEqual(n.INSIGHTS_CHARTS, Object.fromEntries(charts.map(([k, v]) => [k, { series: v.series[1], timeOnly: v.time_only }])));
  assert.deepEqual({ usual: limits.maxJsonResponse, export: limits.maxExportResponse }, section.max_json_response_bytes);
  assert.match(section.header, /^X-Sonara-User/);
});

test("insights_extensions are checked offline like the server checks them", async () => {
  const { checkManifest } = await import("../src/manifest.js");
  type M = import("../src/manifest.js").Manifest;
  const base = { id: "community.example.mood", name: "Mood", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://mood:8080", minimum_sonara_version: "1.15.0", permissions: ["insights:extend", "statistics:read", "library:read"] } as M;
  const good: NonNullable<M["insights_extensions"]>[number] = {
    key: "mood", kind: "metric", scope: "personal", label: "Mood", description: "From a diary", unit: "score", combine: "average",
    first_days: 90, inputs: ["listening_days", "top_genres"], fields: { city: { type: "string", title: "City", max_length: 60 } },
    refresh_hours: 12, timeout_ms: 3000,
  };
  const every: NonNullable<M["insights_extensions"]> = [
    good, { key: "tempo", kind: "dimension", label: "Tempo class", multiple: true },
    { key: "sleep", kind: "widget", scope: "personal", label: "Sleep" },
    { key: "year", kind: "report", scope: "server", permission: "library.manage", label: "The year", inputs: ["library_totals"] },
    { key: "bills", kind: "billing", label: "Bill" }, { key: "sheet", kind: "export", label: "Excel", file: "xlsx", fields: good.fields },
  ];
  assert.deepEqual(checkManifest({ ...base, insights_extensions: every }), []);
  assert.deepEqual(checkManifest(base), ["permissions: insights:extend needs insights_extensions"]);
  const missing = { ...base, permissions: [], minimum_sonara_version: "1.14.9", insights_extensions: [good, { ...good, key: " mood " }, every[1], every[3]] };
  assert.deepEqual(checkManifest(missing as M), [
    "insights_extensions need the insights:extend permission", "insights_extensions need minimum_sonara_version 1.15.0 or later",
    "insights_extensions[0]: needs the statistics:read permission", "insights_extensions[1]: needs the statistics:read permission",
    "insights_extensions: a key is used twice", "insights_extensions[2]: needs the library:read permission",
    "insights_extensions[3]: needs the library:read permission",
  ]);
  const where = "insights_extensions";
  const units = "count, ms, percent, ratio, score, days, bytes, bytes_per_second, money, bpm, lufs, hz, kbps, rating";
  assert.deepEqual(checkManifest({ ...base, insights_extensions: [
    { key: "Mood", kind: "number", label: " ", description: "x".repeat(301), extra: 1, scope: "mine",
      fields: { City: { type: "float", title: "City" }, token: { type: "string", title: "Token", secret: true } },
      refresh_hours: 0, timeout_ms: null, first_days: 3651 },
    { key: "bare", kind: "metric", label: "Bare", permission: "library.manage" },
    { key: "ours", kind: "metric", scope: "server", label: "Ours", unit: "date", combine: "max", permission: "library.stream",
      inputs: ["top_artists", "library_totals", "library_totals"], fields: { city: { type: "string", title: "City" } } },
    { key: "mine", kind: "widget", scope: "personal", label: "Mine", permission: "system.manage", unit: "count", first_days: 1,
      multiple: false, file: "csv", inputs: "top_artists" },
    { key: "labels", kind: "dimension", label: "Labels", scope: "server", combine: "sum", inputs: ["library_totals"],
      fields: { a: { type: "string", title: "A" } }, multiple: "yes" },
    { key: "sheet", kind: "export", label: "Sheet", file: "exe" },
    "bills",
  ] } as unknown as M), [
    `${where}[0]: unknown field extra`,
    `${where}[0].key: 2-32 lower case letters, digits and _, starting with a letter`,
    `${where}[0].kind: one of metric, dimension, report, widget, billing, export`,
    `${where}[0].label: 1-60 characters`,
    `${where}[0].description: at most 300 characters`,
    `${where}[0].scope: personal (asked for each person who turned it on) or server`,
    `${where}[0].fields.City: lower case letters, digits and _`,
    `${where}[0].fields.City.type: one of string, integer, number, boolean`,
    `${where}[0].fields.token: a person's Insights settings are never secret (use a settings panel)`,
    `${where}[0].refresh_hours: 1-720 hours`,
    `${where}[0].timeout_ms: 500-10000 milliseconds`,
    `${where}[0].first_days: 1-3650 days`,
    `${where}[1].scope: a metric names its scope: personal or server`,
    `${where}[1].unit: one of ${units}`,
    `${where}[2].fields: means nothing for server metric extensions`,
    `${where}[2].permission: one of system.manage, storage.manage, library.manage, quality.manage, acquisition.manage, flow.manage`,
    `${where}[2].inputs: unknown top_artists (there are library_totals)`,
    `${where}[2].inputs: something is there twice`,
    `${where}[2].unit: one of ${units}`,
    `${where}[2].combine: one of sum, average, last`,
    ...["unit", "first_days", "multiple", "file"].map((name) => `${where}[3].${name}: means nothing for widget extensions`),
    `${where}[3].permission: means nothing for personal widget extensions`,
    `${where}[3].inputs: a list of names`,
    ...["scope", "inputs", "combine", "fields"].map((name) => `${where}[4].${name}: means nothing for dimension extensions`),
    `${where}[4].multiple: true or false`,
    `${where}[5].file: one of csv, tsv, txt, md, json, jsonl, xml, yaml, ics, pdf, parquet, sqlite, zip, xlsx, ods`,
    `${where}[6]: an object with key, kind and label`,
  ]);
  const many = Array.from({ length: 17 }, (_, i) => ({
    ...good, key: `mood_${i}`, fields: Object.fromEntries(Array.from({ length: 11 }, (_, n) => [`f${n}`, { type: "number" as const, title: "F" }])),
  }));
  const problems = checkManifest({ ...base, insights_extensions: many });
  assert.ok(problems.includes("insights_extensions: at most 16"));
  assert.ok(problems.includes("insights_extensions[0].fields: an object of at most 10 settings"));
  assert.deepEqual(checkManifest({ ...base, insights_extensions: { mood: good } } as unknown as M), ["insights_extensions: a list of extensions"]);
  const staticModule = { ...base, runtime: "static", entrypoint: null, permissions: ["ui:custom_code"], insights_extensions: [good] } as unknown as M;
  assert.ok(checkManifest(staticModule).includes("insights_extensions: a static module has no service to ask"));
});
