import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { SonaraAPIError, SonaraClient, checkManifest, events, type Manifest } from "../src/index.js";
import { Module, sign } from "../src/module.js";
import { SonaraSocket, socketEvents, type SocketMessage } from "../src/socket.js";
import { MockSonara, SonaraHarness } from "../src/testing.js";

function activation(secret: string | null, body: Record<string, unknown>) {
  const path = "/sonara/v1/activate";
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { "X-Sonara-Timestamp": ts };
  if (secret !== null) headers["X-Sonara-Signature"] = sign(secret, ts, "POST", path, raw);
  return [path, headers, raw] as const;
}

const quietly = async <T>(fn: () => Promise<T>): Promise<[T, string[]]> => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => lines.push(String(line));
  try {
    return [await fn(), lines];
  } finally {
    console.warn = original;
  }
};

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Collect what an async iterator yields, in the background. */
function collect<T>(iterator: AsyncIterator<T>) {
  const items: T[] = [];
  let ended = false;
  let failure: unknown = null;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await iterator.next();
        if (done) break;
        items.push(value);
      }
    } catch (error) {
      failure = error;
    }
    ended = true;
  })();
  return { items, ended: () => ended, failure: () => failure };
}

test("activation needs a shared secret", async () => {
  delete process.env["SONARA_INSECURE_ACTIVATION"];
  const body = { module_id: "community.example.hello", secret: "from-sonara", api_key: "snr_x", config: { a: 1 } };
  const lonely = new Module("community.example.hello", { secret: null, apiKey: null, apiUrl: null });
  const [answers, lines] = await quietly(async () => [await lonely.handle("POST", ...activation(null, body)), await lonely.handle("POST", ...activation(null, body))]);
  assert.equal(answers[0]!.status, 401);
  assert.match(JSON.stringify(answers[0]!.body), /SONARA_MODULE_SECRET/);
  assert.equal(lines.filter((line) => line.includes("No module secret")).length, 1); // explained once
  assert.equal(lonely.apiKey, null);

  const shared = new Module("community.example.hello", { secret: "shared-secret", apiKey: null, apiUrl: null });
  assert.equal((await shared.handle("POST", ...activation(null, body))).status, 401);
  assert.equal((await shared.handle("POST", ...activation("guessed", body))).status, 401);
  assert.deepEqual(await shared.handle("POST", ...activation("shared-secret", body)), { status: 200, body: {} });
  assert.deepEqual([shared.secret, shared.apiKey, shared.config], ["from-sonara", "snr_x", { a: 1 }]); // rotated
  assert.equal((await shared.handle("POST", ...activation("shared-secret", body))).status, 401);
  assert.equal((await shared.handle("POST", ...activation("from-sonara", { ...body, secret: "next" }))).status, 200);
  assert.equal(shared.secret, "next");

  const [loose] = await quietly(async () => {
    const module = new Module("community.example.hello", { secret: null, apiKey: null, apiUrl: null, insecureActivation: true });
    return [await module.handle("POST", ...activation(null, body)), await module.handle("POST", ...activation(null, body)), module] as const;
  });
  assert.equal(loose[0].status, 200);
  assert.equal(loose[1].status, 401); // only the first one
  assert.equal(loose[2].secret, "from-sonara");
  process.env["SONARA_INSECURE_ACTIVATION"] = "1";
  try {
    const [answer] = await quietly(() => new Module("community.example.hello", { secret: null }).handle("POST", ...activation(null, body)));
    assert.equal(answer.status, 200);
  } finally {
    delete process.env["SONARA_INSECURE_ACTIVATION"];
  }
});

test("the harness shares a secret first", async () => {
  const module = new Module("community.example.hello", { secret: null, apiKey: null, apiUrl: null });
  const harness = await SonaraHarness.create(module, { x: 1 });
  assert.equal(module.secret, harness.secret);
  assert.deepEqual(module.config, { x: 1 });
  const own = await SonaraHarness.create(new Module("community.example.hello", { secret: "mine" }));
  assert.equal(own.secret, "mine");
});

test("config_schema and settings panels are checked like the server", () => {
  const base = { id: "community.example.hello", name: "Hello", version: "1.0.0", sonara_api_version: "1", runtime: "container", entrypoint: "http://hello:8080" } as const;
  const good: Manifest = { ...base, config_schema: {
    folder: { type: "string", title: "Folder", required: true, max_length: 200 },
    depth: { type: "integer", title: "Depth", minimum: 1, maximum: 5, default: 2 },
    mode: { type: "string", title: "Mode", enum: ["fast", "slow", 3] },
    token: { type: "string", title: "Token", secret: true, pattern: "^[a-z]+$" },
  }, frontend: { settings_panels: [{ id: "mine", title: "Your settings", source: "/settings/me" }, { id: "admin", title: "Module settings" }] } };
  assert.deepEqual(checkManifest(good), []);
  const bad = { ...base, config_schema: {
    Folder: { type: "text", title: " " },
    depth: { type: "integer", title: "Depth", minimum: "1", max_length: 0, secret: "yes", colour: "red" },
    mode: { type: "string", title: "x".repeat(81), description: "d".repeat(301), enum: [true], pattern: "p".repeat(201) },
    plain: "not an object",
  }, frontend: { settings_panels: [{ id: "x", title: "X", component: "bars" }, { id: "y", title: "Y", source: "javascript:alert(1)" }] } } as unknown as Manifest;
  assert.deepEqual(checkManifest(bad), [
    "config key 'Folder': lower case letters, digits and _",
    "config_schema.Folder.type: one of string, integer, number, boolean",
    "config_schema.Folder.title: 1-80 characters",
    "config_schema.depth: unknown field colour",
    "config_schema.depth.minimum: a number",
    "config_schema.depth.max_length: 1-10000",
    "config_schema.depth.secret: true or false",
    "config_schema.mode.title: 1-80 characters",
    "config_schema.mode.description: at most 300 characters",
    "config_schema.mode.enum: a list of at most 50 texts or numbers",
    "config_schema.mode.pattern: at most 200 characters",
    "config_schema.plain: an object with type and title",
    "frontend.settings_panels.x: settings panels take a source, not a component",
    "frontend.settings_panels.y: source is a path like /cards/status",
  ]);
  const many: Manifest = { ...base, config_schema: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, { type: "boolean", title: "K" }])) };
  assert.deepEqual(checkManifest(many), ["config_schema: at most 40 settings"]);
  for (const permission of ["library:scan", "inbox:upload", "analysis:write", "notifications:read"] as const)
    assert.deepEqual(checkManifest({ ...base, permissions: [permission] }), []);
  assert.deepEqual(checkManifest({ ...base, capabilities: ["authentication_integration"] }), ["capabilities: authentication_integration isn't available to modules"]);
  // storage adapters are supported since Sonara Storage (Phase 31), with a storage section
  assert.deepEqual(checkManifest({ ...base, capabilities: ["storage_integration"] }), ["capabilities: storage_integration needs the storage section (storage.providers)"]);
});

test("mock server-sent events", async () => {
  const sonara = await MockSonara.start({ heartbeatS: 0.2 });
  try {
    const first = sonara.emit("library.track_added", { track_id: "t1" });
    sonara.emit("playback.started", { track_id: "t1" });
    assert.deepEqual([first.seq, first.version, first.session_id], [1, 1, null]);
    const stream = collect(events(sonara.url, sonara.apiKey, { channels: ["library"], since: 0, reconnect: false })[Symbol.asyncIterator]());
    await waitFor(() => stream.items.length === 1);
    assert.deepEqual([stream.items[0]!.type, stream.items[0]!.seq, stream.items[0]!.payload], ["library.track_added", 1, { track_id: "t1" }]);
    await new Promise((resolve) => setTimeout(resolve, 300)); // a heartbeat goes by
    sonara.emit("playback.paused", {}); // another channel: not sent
    const live = sonara.emit("library.track_removed", { track_id: "t1" }, "u1");
    await waitFor(() => stream.items.length === 2);
    assert.equal(stream.items[1]!.seq, live.seq);
    assert.deepEqual(stream.items[1]!.payload, { track_id: "t1", user_id: "u1" });
    sonara.dropConnections();
    await waitFor(() => stream.ended()); // the stream ended (reconnect: false)
    sonara.channels = new Set(["playback"]);
    await assert.rejects(events(sonara.url, sonara.apiKey, { channels: ["library"], reconnect: false }).next(),
      (error: unknown) => error instanceof SonaraAPIError && error.status === 403);
  } finally {
    await sonara.stop();
  }
});

test("WebSocket protocol and client", async () => {
  const sonara = await MockSonara.start({ heartbeatS: 5 });
  try {
    sonara.channels = new Set(["library", "playback"]);
    sonara.emit("library.track_added", { track_id: "old" });
    const ws = new SonaraSocket(sonara.url, sonara.apiKey, { timeoutMs: 5000 });
    const hello = await ws.connect();
    assert.deepEqual([hello.type, hello["seq"], hello["channels"]], ["hello", 1, ["library", "playback"]]);
    assert.deepEqual(ws.snapshot, { now_playing: sonara.nowPlaying });
    ws.subscribe(["library", "download"], 0);
    assert.deepEqual(await ws.receive(5000), { type: "subscribed", channels: ["library"], denied: ["download"] });
    assert.deepEqual((await ws.receive(5000))?.["payload"], { track_id: "old" }); // replayed
    ws.ping();
    assert.deepEqual(await ws.receive(5000), { type: "pong" });
    ws.send({ type: "dance" });
    assert.equal((await ws.receive(5000))?.["code"], "unknown_type");
    sonara.emit("playback.started", {}); // not subscribed
    sonara.emit("library.track_added", { track_id: "new" });
    assert.deepEqual((await ws.receive(5000))?.["payload"], { track_id: "new" });
    assert.equal(await ws.receive(200), null);
    ws.close();
    assert.deepEqual(sonara.subscriptions, [{ type: "subscribe", channels: ["library", "download"], since: 0 }]);
    await assert.rejects(new SonaraSocket(sonara.url, "wrong", { timeoutMs: 5000 }).connect(),
      (error: unknown) => error instanceof SonaraAPIError && error.status === 401);
  } finally {
    await sonara.stop();
  }
});

test("socketEvents reconnects with since", async () => {
  const sonara = await MockSonara.start({ heartbeatS: 5, reconnectMs: 50 });
  const controller = new AbortController();
  try {
    const stream = collect<SocketMessage>(socketEvents(sonara.url, sonara.apiKey, { channels: ["library"], timeoutMs: 5000, signal: controller.signal }));
    await waitFor(() => sonara.subscriptions.length === 1);
    sonara.emit("library.track_added", { track_id: "a" });
    await waitFor(() => stream.items.length === 1);
    sonara.dropConnections();
    sonara.emit("library.track_added", { track_id: "b" }); // while it reconnects
    await waitFor(() => sonara.subscriptions.length === 2);
    assert.deepEqual(sonara.subscriptions[1], { type: "subscribe", channels: ["library"], since: 1 });
    await waitFor(() => stream.items.length === 2);
    assert.deepEqual(stream.items[1]?.["payload"], { track_id: "b" }); // replayed from seq 1
    sonara.emit("library.track_added", { track_id: "c" });
    await waitFor(() => stream.items.length === 3);
    assert.deepEqual(stream.items.map((e) => (e["payload"] as { track_id: string }).track_id), ["a", "b", "c"]);
    controller.abort();
    await waitFor(() => stream.ended());
    assert.equal(stream.failure(), null);
  } finally {
    controller.abort();
    await sonara.stop();
  }
});

test("client helpers for modules", async () => {
  const sonara = await MockSonara.start();
  try {
    sonara.tracks.push({ id: "t1", title: "Open Road", artists: [] });
    const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
    const scan = await client.startScan({ kind: "full" });
    assert.equal(scan.state, "queued");
    assert.equal((await client.scans())[0]?.id, scan.id);
    await assert.rejects(client.startScan({ kind: "sometimes" as "full" }), (error: unknown) => error instanceof SonaraAPIError && error.fields["kind"]?.[0] === "incremental or full");
    const stored = await client.uploadToInbox(new TextEncoder().encode("fLaC-data"), "01 Song.flac", { batch: "Album", complete: false });
    assert.deepEqual(stored, { path: "Album/01 Song.flac", batch: "Album", size_bytes: 9, sha256: createHash("sha256").update("fLaC-data").digest("hex"), readiness: "stable", complete: false });
    assert.equal((await client.uploadToInbox(new Blob(["ID3"]), "02 Song.mp3")).batch, "upload-mock");
    assert.deepEqual(sonara.uploads.map((u) => [u.filename, u.data.toString("utf8"), u.complete]), [["01 Song.flac", "fLaC-data", false], ["02 Song.mp3", "ID3", true]]);
    const result = await client.storeAnalysis("t1", { bpm: 120.5, key: "A", mode: "minor", labels: ["ambient"] });
    assert.equal(result.values.bpm, 120.5);
    assert.deepEqual((await client.analysisResults("t1"))[0]?.values.labels, ["ambient"]);
    await client.removeAnalysis("t1");
    assert.deepEqual(await client.analysisResults("t1"), []);
    await assert.rejects(client.storeAnalysis("nope", { bpm: 90 }), (error: unknown) => error instanceof SonaraAPIError && error.status === 404);
  } finally {
    await sonara.stop();
  }
});
