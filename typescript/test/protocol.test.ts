import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CAPABILITIES, EVENTS, FRONTEND_KEYS, PERMISSIONS, UNSUPPORTED_CAPABILITIES, ui } from "../src/index.js";
import { sign } from "../src/module.js";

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
});

test("block helpers cover every block type and tone", () => {
  const made = [ui.heading("h"), ui.text("t"), ui.stats(["a", "1"]), ui.list(ui.item("x")), ui.table(["a"], [["1"]]),
    ui.tracks("t1"), ui.badge("b"), ui.link("l", "/x"), ui.button("b", "go"), ui.divider()];
  assert.deepEqual(made.map((b) => b.type), protocol.block_types);
  const tones: ui.Tone[] = ["neutral", "good", "warning", "bad"];
  assert.deepEqual([...tones].sort(), [...protocol.badge_tones].sort());
});

test("signature vector", () => {
  const v = protocol.signature.vector;
  assert.equal(sign(v.secret, v.timestamp, v.method, v.path, v.body), v.signature);
});
