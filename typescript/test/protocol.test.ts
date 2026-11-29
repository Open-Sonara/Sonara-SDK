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
