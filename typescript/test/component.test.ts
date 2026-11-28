import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { BridgeError, connect, type FrameWindow } from "../src/component.js";

type Listener = (event: { source: unknown; data: unknown }) => void;

/** A component's window inside Sonara: `parent` is Sonara's frame. */
function fakeFrame() {
  const sent: any[] = [];
  const listeners = new Set<Listener>();
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      assert.equal(targetOrigin, "*");
      sent.push(JSON.parse(JSON.stringify(message)));
    },
  };
  const window: FrameWindow = {
    parent,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  const deliver = (data: unknown, source: unknown = parent) => {
    for (const listener of [...listeners]) listener({ source, data });
  };
  const answer = (id: number, result: unknown) => deliver({ sonara: 1, type: "response", id, ok: true, result });
  const refuse = (id: number, code: string, message: string) => deliver({ sonara: 1, type: "response", id, ok: false, error: { code, message } });
  return { window, sent, listeners, deliver, answer, refuse };
}

const theme = { mode: "dark", tokens: { accent: "#a78bfa" }, radius: 10, font: "rounded", components: {} };

test("the bridge says ready and hands Sonara's messages to their handlers", () => {
  const frame = fakeFrame();
  const seen: [string, unknown][] = [];
  connect(
    {
      init: (m) => seen.push(["init", [m.component.target, m.capabilities, m.reduced_motion, m.locale]]),
      theme: (m) => seen.push(["theme", m.theme.tokens["accent"]]),
      context: (m) => seen.push(["context", m.context.album_id]),
      playback: (m) => seen.push(["playback", [m.track?.title ?? null, m.position_ms, m.playing]]),
      waveform: (m) => seen.push(["waveform", [m.track_id, m.bars]]),
      spectrum: (m) => seen.push(["spectrum", m.bins.length]),
      pointer: (m) => seen.push(["pointer", m.position_ms]),
    },
    { window: frame.window },
  );
  assert.deepEqual(frame.sent, [{ sonara: 1, type: "ready" }]);
  frame.deliver({ sonara: 1, type: "init", protocol: 1, component: { module: "community.example.bars", id: "bars", target: "seek_bar" },
    capabilities: ["playback.state"], context: {}, theme, reduced_motion: true, locale: "en" });
  frame.deliver({ sonara: 1, type: "theme", theme });
  frame.deliver({ sonara: 1, type: "context", context: { album_id: "a1" } });
  const track = { id: "t1", title: "Song", artists: ["Band"], album: "Album", duration_ms: 200000, artwork: null };
  frame.deliver({ sonara: 1, type: "playback", track, position_ms: 1200, playing: true });
  frame.deliver({ sonara: 1, type: "waveform", track_id: "t1", bars: null });
  frame.deliver({ sonara: 1, type: "spectrum", bins: new Array(64).fill(0) });
  frame.deliver({ sonara: 1, type: "pointer", position_ms: null });
  // Ignored: other frames, other protocols, unknown types and responses nobody waits for.
  frame.deliver({ sonara: 1, type: "pointer", position_ms: 1 }, { postMessage() {} });
  frame.deliver({ type: "pointer", position_ms: 2 });
  frame.deliver({ sonara: 2, type: "pointer", position_ms: 3 });
  frame.deliver("pointer");
  frame.deliver(null);
  frame.deliver({ sonara: 1, type: "unknown" });
  frame.answer(99, null);
  assert.deepEqual(seen, [
    ["init", ["seek_bar", ["playback.state"], true, "en"]],
    ["theme", "#a78bfa"],
    ["context", "a1"],
    ["playback", ["Song", 1200, true]],
    ["waveform", ["t1", null]],
    ["spectrum", 64],
    ["pointer", null],
  ]);
});

test("requests carry increasing ids and settle on Sonara's response", async () => {
  const frame = fakeFrame();
  const sonara = connect({}, { window: frame.window });
  const played = sonara.playback.play();
  const seek = sonara.playback.seek(30_000.4);
  const action = sonara.runAction("note", "Hello");
  const stored = sonara.storage.get<string>("color");
  sonara.resize(2000);
  assert.deepEqual(frame.sent.slice(1), [
    { sonara: 1, type: "request", id: 1, method: "playback.play", params: {} },
    { sonara: 1, type: "request", id: 2, method: "playback.seek", params: { position_ms: 30000 } },
    { sonara: 1, type: "request", id: 3, method: "action.run", params: { action: "note", value: "Hello" } },
    { sonara: 1, type: "request", id: 4, method: "storage.get", params: { key: "color" } },
    { sonara: 1, type: "resize", height: 1200 },
  ]);
  frame.answer(3, { message: "Saved.", blocks: [] });
  frame.answer(1, null);
  frame.answer(4, "violet");
  frame.refuse(2, "forbidden", "This component may not control playback.");
  assert.deepEqual(await action, { message: "Saved.", blocks: [] });
  assert.equal(await played, null);
  assert.equal(await stored, "violet");
  await assert.rejects(seek, (error: unknown) => error instanceof BridgeError && error.code === "forbidden" && /control playback/.test(error.message));

  const rest = [sonara.playback.pause(), sonara.playback.toggle(), sonara.playback.next(), sonara.playback.previous(),
    sonara.navigate("/albums/a1"), sonara.runAction("refresh"), sonara.storage.set("color", "teal"), sonara.storage.remove("color"),
    sonara.request("playback.seek", { position_ms: 5 })];
  assert.deepEqual(frame.sent.slice(6).map((m) => [m.id, m.method, m.params]), [
    [5, "playback.pause", {}], [6, "playback.toggle", {}], [7, "playback.next", {}], [8, "playback.previous", {}],
    [9, "navigate", { path: "/albums/a1" }], [10, "action.run", { action: "refresh" }], [11, "storage.set", { key: "color", value: "teal" }],
    [12, "storage.remove", { key: "color" }], [13, "playback.seek", { position_ms: 5 }],
  ]);
  for (let id = 5; id <= 13; id++) frame.answer(id, null);
  assert.deepEqual(await Promise.all(rest), new Array(9).fill(null));
  sonara.close();
});

test("a request without an answer times out, and close() ends the rest", async () => {
  const frame = fakeFrame();
  const sonara = connect({}, { window: frame.window, timeoutMs: 10 });
  await assert.rejects(sonara.request("playback.next"), (error: unknown) => error instanceof BridgeError && error.code === "timeout");
  frame.answer(1, null); // too late: ignored
  const waiting = sonara.playback.toggle();
  sonara.close();
  await assert.rejects(waiting, (error: unknown) => error instanceof BridgeError && error.code === "closed");
  assert.equal(frame.listeners.size, 0);
});

test("connect() needs a window", () => {
  assert.throws(() => connect(), /inside a component's frame/);
});

test("component.js, the classic-script build, works the same way", async () => {
  // dist/test/component.test.js -> typescript/component.js
  const code = readFileSync(new URL("../../component.js", import.meta.url), "utf8");
  assert.doesNotMatch(code, /^\s*(import|export)\s/m); // a classic script, not a module
  const frame = fakeFrame();
  const context: { window: any } = { window: frame.window };
  runInNewContext(code, { ...context, setTimeout, clearTimeout });
  const seen: unknown[] = [];
  const sonara = context.window.SonaraComponent.connect({ playback: (m: { position_ms: number }) => seen.push(m.position_ms) });
  assert.deepEqual(frame.sent, [{ sonara: 1, type: "ready" }]);
  frame.deliver({ sonara: 1, type: "playback", track: null, position_ms: 5, playing: true });
  frame.deliver({ sonara: 1, type: "playback", track: null, position_ms: 6, playing: true }, {});
  frame.deliver({ type: "playback", position_ms: 7 });
  assert.deepEqual(seen, [5]);
  const seek = sonara.playback.seek(1000.2);
  const navigate = sonara.navigate("/albums/a1");
  const stored = sonara.storage.set("k", 1);
  sonara.resize(10);
  assert.deepEqual(frame.sent.slice(1), [
    { sonara: 1, type: "request", id: 1, method: "playback.seek", params: { position_ms: 1000 } },
    { sonara: 1, type: "request", id: 2, method: "navigate", params: { path: "/albums/a1" } },
    { sonara: 1, type: "request", id: 3, method: "storage.set", params: { key: "k", value: 1 } },
    { sonara: 1, type: "resize", height: 40 },
  ]);
  frame.answer(1, null);
  frame.refuse(2, "forbidden", "No navigation");
  assert.equal(await seek, null);
  await assert.rejects(navigate, (error: { code?: string; message?: string }) => error.code === "forbidden" && error.message === "No navigation");
  sonara.close();
  await assert.rejects(stored, (error: { code?: string }) => error.code === "closed");
  assert.equal(frame.listeners.size, 0);
});
