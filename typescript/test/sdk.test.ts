import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { EventParser, SonaraAPIError, SonaraClient, checkManifest, events, ui, type Component, type Manifest } from "../src/index.js";
import { createLogger } from "../src/log.js";
import { Module, assetsFromFolder, audioClip, sign, verify } from "../src/module.js";
import { MockSonara, SonaraHarness } from "../src/testing.js";

function tempFolder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sonara-sdk-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function makeModule(): Module {
  const module = new Module("community.example.hello", { secret: null, apiKey: null, apiUrl: null, manifest: { id: "community.example.hello" } });
  const seen: string[] = [];
  module.on("track.discovered", (event) => {
    seen.push(String(event.payload["track_id"]));
  });
  module.ui("/cards/status", () => ui.page("Hello", [ui.stats(["Tracks seen", String(seen.length)])]));
  module.action("count", (request) => ui.result(`${(request.body["target_ids"] as string[]).length} selected`));
  module.provider("search_tracks", async (request) => ({
    tracks: [{ id: "1", title: String(request.body["query"]).toUpperCase(), artists: ["Someone"] }],
  }));
  return module;
}

test("signatures", () => {
  const now = Date.now() / 1000;
  const ts = String(Math.floor(now));
  const signature = sign("s3cret", ts, "POST", "/sonara/v1/hooks", "{}");
  const headers = { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": signature };
  assert.ok(verify("s3cret", headers, "POST", "/sonara/v1/hooks", "{}", now));
  assert.ok(!verify("other", headers, "POST", "/sonara/v1/hooks", "{}", now));
  assert.ok(!verify("s3cret", headers, "POST", "/sonara/v1/hooks", '{"x":1}', now));
  assert.ok(!verify("s3cret", headers, "POST", "/sonara/v1/hooks", "{}", now + 3600));
  // The same signature as the Python SDK and the server: sha256=HMAC(secret, "<ts>.<METHOD>.<path>.<body>").
  assert.equal(sign("k", "1", "post", "/p", "b"), "sha256=c72820576ec1464f7e3adfe2de0f8e1ad5111ce5f0ab80e2f0f75e9066604844");
});

test("module protocol through the harness", async () => {
  const module = makeModule();
  const harness = await SonaraHarness.create(module, { folder: "/nas" });
  assert.equal(module.secret, harness.secret);
  assert.deepEqual(module.config, { folder: "/nas" });
  assert.deepEqual(await harness.health(), { version: "1.0.0", status: "ok" });
  assert.deepEqual(await harness.hook("track.discovered", { track_id: "t1" }), { status: 200, body: { ok: true } });
  assert.equal((await harness.ui("/cards/status")).blocks[0].items[0].value, "1");
  assert.deepEqual(await harness.action("count", "track", ["a", "b"]), { message: "2 selected", blocks: [] });
  const search = await harness.call("POST", "/provider/search_tracks", { query: "road", limit: 5 });
  assert.equal(search.status, 200);
  assert.equal(search.body.tracks[0].title, "ROAD");
  assert.equal((await harness.call("POST", "/provider/get_album", { id: "x" })).status, 404);
  assert.equal((await harness.call("POST", "/hooks", { type: "x" }, { signed: false })).status, 401);
  assert.deepEqual(await module.handle("GET", "/manifest.json", {}, ""), { status: 200, body: { id: "community.example.hello" } });
});

test("a failing handler answers 500 instead of crashing", async () => {
  const module = new Module("community.example.broken", { secret: null, apiKey: null, apiUrl: null });
  module.on("track.discovered", () => {
    throw new Error("boom");
  });
  const harness = await SonaraHarness.create(module);
  const original = console.error;
  console.error = () => {};
  try {
    const answer = await harness.hook("track.discovered", { track_id: "t1" });
    assert.equal(answer.status, 500);
    assert.equal(answer.body.error, "boom");
  } finally {
    console.error = original;
  }
});

test("ui blocks and manifests", () => {
  assert.throws(() => ui.link("Docs", "javascript:alert(1)"));
  const block = ui.list(ui.item("Song", "Artist", { track_id: "t1", badge: "new" }));
  assert.deepEqual(block, { type: "list", items: [{ title: "Song", subtitle: "Artist", track_id: "t1", badge: "new" }] });
  const manifest: Manifest = {
    id: "community.example.hello", name: "Hello", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://hello:8080", permissions: ["library:read"], events: ["track.discovered"],
  };
  assert.deepEqual(checkManifest(manifest), ["events need the events:subscribe permission"]);
  manifest.permissions!.push("events:subscribe");
  assert.deepEqual(checkManifest(manifest), []);
});

test("client against the mock server", async () => {
  const sonara = await MockSonara.start();
  try {
    sonara.tracks.push({ id: "t1", title: "Open Road", artists: [{ name: "Highway Band" }] });
    const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
    assert.equal((await client.tracks())[0]?.title, "Open Road");
    assert.equal((await client.search("road")).tracks[0]?.id, "t1");
    const playlist = await client.createPlaylist("Mix", ["t1"]);
    assert.deepEqual(sonara.playlists.get(playlist.id)?.track_ids, ["t1"]);
    const items = [];
    for await (const track of client.paginate("tracks")) items.push(track);
    assert.equal(items.length, 1);
    await assert.rejects(client.track("nope"), (error: unknown) => error instanceof SonaraAPIError && error.status === 404 && error.code === "not_found");
    const denied = new SonaraClient(sonara.url, { apiKey: "wrong" });
    await assert.rejects(denied.tracks(), (error: unknown) => error instanceof SonaraAPIError && error.status === 401);
  } finally {
    await sonara.stop();
  }
});

test("client retries and field errors", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    calls.push(new URL(String(input)).pathname);
    if (calls.length === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
    return new Response(JSON.stringify({ error: { code: "validation_error", message: "bad", details: { fields: { name: ["required"] } } } }), { status: 422 });
  }) as typeof fetch;
  const client = new SonaraClient("https://music.example.org", { apiKey: "snr_x", fetch: fakeFetch });
  await assert.rejects(client.post("playlists", {}), (error: unknown) => error instanceof SonaraAPIError && error.fields["name"]?.[0] === "required");
  assert.deepEqual(calls, ["/api/v1/playlists", "/api/v1/playlists"]);
});

test("server-sent events", async () => {
  const parser = new EventParser();
  assert.deepEqual(parser.push("data: {\"a\":"), []);
  assert.deepEqual(parser.push("1}\n\n: comment\ndata: 2\r\n\r\n"), ['{"a":1}', "2"]);
  const stream = [
    'data: {"type":"hello"}\n\n',
    'data: {"id":"e1","type":"playback.started","version":1,"ts":"2026-01-01T00:00:00Z","seq":7,"session_id":null,"payload":{"track_id":"t1"}}\n\n',
  ];
  let url = "";
  const fakeFetch = (async (input: string | URL | Request) => {
    url = String(input);
    const body = new ReadableStream({
      start(controller) {
        for (const chunk of stream) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const received = [];
  for await (const event of events("https://music.example.org", "snr_x", { channels: ["playback"], reconnect: false, fetch: fakeFetch })) received.push(event);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.payload["track_id"], "t1");
  assert.ok(url.endsWith("/api/v1/events?channels=playback"));
});

test("json logging", () => {
  const lines: string[] = [];
  const log = createLogger("hello", "info", (line) => lines.push(line));
  log.debug("hidden");
  log.info("synced", { files: 12 });
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]!);
  assert.equal(entry.level, "info");
  assert.equal(entry.files, 12);
  assert.equal(entry.logger, "hello");
});

test("recognition requests carry audio for granted modules", () => {
  const request = (body: Record<string, unknown>) => ({ method: "POST", path: "/recognition/identify", body, userId: null, headers: {} });
  const data = Buffer.from("ID3-clip").toString("base64");
  assert.deepEqual(audioClip(request({ source: "microphone", audio: { format: "mp3", data, duration_s: 15 } })), new Uint8Array(Buffer.from("ID3-clip")));
  assert.equal(audioClip(request({ source: "library", fingerprint: "AAAA" })), undefined);
  assert.equal(audioClip(request({ audio: { format: "wav", data } })), undefined);
  assert.equal(audioClip(request({ audio: { format: "mp3", data: "!!" } })), undefined);
});

test("slot and marker requests carry a signed query", async () => {
  const module = new Module("community.example.facts", { secret: null, apiKey: null, apiUrl: null });
  const seen: Record<string, string>[] = [];
  module.ui("/slots/facts", (request) => {
    seen.push(request.query);
    return ui.page(null, [ui.properties(["Album", String(request.query["album_id"])])]);
  });
  module.ui("/markers/chapters", () => ui.markers([ui.marker(61000, "Verse 2")], [ui.range(0, 4200, "Silence", "warning")]));
  const harness = await SonaraHarness.create(module);
  assert.equal((await harness.ui("/slots/facts", undefined, { album_id: "a1" })).blocks[0].items[0].value, "a1");
  assert.deepEqual(seen, [{ album_id: "a1" }]);
  assert.deepEqual(await harness.ui("/markers/chapters", undefined, { track_id: "t1" }), {
    markers: [{ position_ms: 61000, label: "Verse 2", kind: "chapter" }],
    ranges: [{ start_ms: 0, end_ms: 4200, label: "Silence", tone: "warning" }],
  });
  // Sonara signs the path with its query string: a query changed (or dropped) in transit is refused.
  const ts = String(Math.floor(Date.now() / 1000));
  const path = "/sonara/v1/ui/slots/facts?album_id=a1";
  const headers = { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign(harness.secret, ts, "GET", path, "") };
  assert.equal((await module.handle("GET", path, headers, "")).status, 200);
  assert.deepEqual(await module.handle("GET", path.replace("a1", "a2"), headers, ""), { status: 401, body: { error: "bad signature" } });
  assert.equal((await module.handle("GET", "/sonara/v1/ui/slots/facts", headers, "")).status, 401);
  assert.deepEqual(seen, [{ album_id: "a1" }, { album_id: "a1" }]);
});

test("component files are served from assetsDir", async () => {
  const root = tempFolder({ "assets/index.html": "<!doctype html>", "assets/js/bars.js": "draw()", "assets/notes.md": "x", "secret.txt": "private" });
  try {
    const module = new Module("community.example.bars", { secret: null, apiKey: null, apiUrl: null, assetsDir: join(root, "assets") });
    const harness = await SonaraHarness.create(module);
    const text = (body: Uint8Array) => Buffer.from(body).toString("utf8");
    const page = await harness.asset("index.html");
    assert.deepEqual([page.status, page.headers, text(page.body)], [200, { "Content-Type": "text/html; charset=utf-8" }, "<!doctype html>"]);
    const script = await harness.asset("js/bars.js");
    assert.deepEqual([script.status, script.headers["Content-Type"], text(script.body)], [200, "text/javascript; charset=utf-8", "draw()"]);
    assert.equal((await harness.asset("missing.js")).status, 404);
    assert.equal((await harness.asset("notes.md")).status, 404); // not a type Sonara asks for
    for (const escape of ["../secret.txt", "js/../../secret.txt", "%2e%2e/secret.txt", "/secret.txt", "js\\..\\..\\secret.txt"])
      assert.equal((await harness.asset(escape)).status, 404, escape);
    // Links that lead out of the folder: to a folder (a junction on Windows works without privileges), to a file.
    symlinkSync(root, join(root, "assets", "outside"), "junction");
    assert.equal((await harness.asset("outside/secret.txt")).status, 404);
    try {
      symlinkSync(join(root, "secret.txt"), join(root, "assets", "out.txt"));
      assert.equal((await harness.asset("out.txt")).status, 404);
    } catch (error) {
      if ((error as { code?: string }).code !== "EPERM") throw error; // Windows without the privilege to create links
    }
    assert.equal((await module.handleRaw("GET", "/sonara/v1/assets/index.html", {}, "")).status, 401); // signed like every request
    const health = await module.handleRaw("GET", "/sonara/v1/health", {}, "");
    assert.deepEqual([health.status, health.headers, JSON.parse(text(health.body))], [401, { "Content-Type": "application/json" }, { error: "bad signature" }]);
    const plain = await SonaraHarness.create(new Module("community.example.plain", { secret: null, apiKey: null, apiUrl: null }));
    assert.equal((await plain.asset("index.html")).status, 404); // no assetsDir
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the HTTP server checks queries and sends files", async () => {
  const root = tempFolder({ "index.html": "<p>hi</p>" });
  const module = new Module("community.example.facts", { secret: "s3cret", assetsDir: root });
  module.ui("/slots/facts", (request) => ui.page(null, [ui.text(request.query["album_id"] ?? "none")]));
  const server = module.serve(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => (server.listening ? resolve() : server.once("listening", () => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = (path: string, signed = path) => {
      const ts = String(Math.floor(Date.now() / 1000));
      return fetch(base + path, { headers: { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "GET", signed, "") } });
    };
    const answer = await get("/sonara/v1/ui/slots/facts?album_id=a1");
    assert.equal(answer.status, 200);
    assert.equal(((await answer.json()) as { blocks: { text: string }[] }).blocks[0]?.text, "a1");
    assert.equal((await get("/sonara/v1/ui/slots/facts?album_id=a2", "/sonara/v1/ui/slots/facts?album_id=a1")).status, 401);
    const file = await get("/sonara/v1/assets/index.html");
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await file.text(), "<p>hi</p>");
    assert.equal((await get("/sonara/v1/assets/other.html")).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test("static modules, components and assets", () => {
  const root = tempFolder({ "index.html": "<!doctype html>", "js/bars.js": "draw()" });
  try {
    const assets = assetsFromFolder(root, { baseUrl: "https://example.org/bars/v1" });
    assert.deepEqual(assets, { base_url: "https://example.org/bars/v1/", files: [
      { path: "index.html", sha256: sha256("<!doctype html>") }, { path: "js/bars.js", sha256: sha256("draw()") }] });
    const bars: Component = { id: "bars", title: "Bars", target: "seek_bar", entry: "index.html", capabilities: ["playback.state"] };
    const base = { id: "community.example.bars", name: "Bars", version: "1.0.0", sonara_api_version: "1" } as const;
    const staticModule: Manifest = { ...base, runtime: "static", capabilities: ["ui_extension"], permissions: ["ui:custom_code"], assets, frontend: { components: [bars] } };
    assert.deepEqual(checkManifest(staticModule), []);
    assert.deepEqual(checkManifest({
      ...staticModule, events: ["system.started"], permissions: ["ui:custom_code", "events:subscribe"], assets: { files: assets.files },
      frontend: { components: [bars], dashboard_cards: [{ id: "status", title: "Status", source: "/cards/status" }] },
    }), [
      "a static module has no service, so it can't have: events, status (source)",
      "a static module can only ask for ui:custom_code",
      "assets.base_url: a static module's files are downloaded from an https address",
    ]);

    const service: Manifest = { ...base, runtime: "container", entrypoint: "http://bars:8080", frontend: {
      components: [{ ...bars, entry: "other.html" }], slots: [{ id: "board", title: "Board", slot: "home.top", component: "bars" }] } };
    assert.deepEqual(checkManifest(service), [
      "custom components need the ui:custom_code permission",
      "custom components need assets (the files to serve)",
      "frontend.slots.board: component 'bars' isn't an embed component of this module",
    ]);
    service.permissions = ["ui:custom_code"];
    service.assets = { files: assets.files };
    service.frontend!.slots = [{ id: "facts", title: "Facts", slot: "album.header", source: "/slots/facts" }];
    service.frontend!.seek_bar_markers = [{ id: "chapters", title: "Chapters", source: "/markers/chapters" }];
    assert.deepEqual(checkManifest(service), [
      "frontend.components.bars: entry other.html isn't in assets.files",
      "frontend.slots.facts: the album.header slot needs the library:read permission",
      "frontend.seek_bar_markers needs the playback:read permission",
    ]);
    service.permissions.push("library:read", "playback:read");
    service.frontend!.components = [bars];
    assert.deepEqual(checkManifest(service), []);
    assert.deepEqual(checkManifest({ ...base, runtime: "container" }), ["entrypoint: an http(s) address (only static modules have none)"]);

    writeFileSync(join(root, "notes.md"), "x");
    assert.throws(() => assetsFromFolder(root), /notes\.md: file type not allowed/);
    assert.throws(() => assetsFromFolder(join(root, "js"), { baseUrl: "http://example.org/" }), /base_url/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new blocks", () => {
  assert.deepEqual(ui.chips("FLAC", ["Jazz", "/genres/jazz"]), { type: "chips", items: [{ text: "FLAC" }, { text: "Jazz", href: "/genres/jazz" }] });
  assert.equal((ui.progress("Scanned", 42, undefined, "42 of 100") as { max: number }).max, 100);
  assert.deepEqual(ui.input("note", "Save", { placeholder: "Add a note" }), { type: "input", action: "note", placeholder: "Add a note", button: "Save" });
  assert.throws(() => ui.chips(["x", "javascript:alert(1)"]));
  assert.throws(() => ui.progress("x", 1, 0));
  assert.throws(() => ui.columns([ui.text("only one")]));
  assert.throws(() => ui.range(10, 5, "backwards"));
  assert.throws(() => ui.columns([ui.columns([], []) as ui.InnerBlock], []));
});
