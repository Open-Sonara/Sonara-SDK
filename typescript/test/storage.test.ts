import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  AccessDenied, ObjectArchived, ProviderUnavailable, QuotaExceeded, STORAGE_OBJECT_FIELDS, STORAGE_REQUEST_HEADER, checkManifest,
  checkStorage, storageRequestHeader, validateKey, type Manifest,
} from "../src/index.js";
import { Module, StreamFailed, sign } from "../src/module.js";
import { collect } from "../src/storage-server.js";
import { MemoryStorage, SonaraHarness, StorageHarness } from "../src/testing.js";

const CONFIG = { root: "/music", password: "hunter2+s/cret" };
const SCHEMA = { root: { type: "string" as const, title: "Folder", required: true }, password: { type: "string" as const, title: "Password", secret: true } };
const DATA = Buffer.alloc(102400, 0).map((_, i) => i % 256);
const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const now = () => String(Math.floor(Date.now() / 1000));

async function make(memory?: MemoryStorage, extra: { max_object_mb?: number; capabilities?: any[] } = {}) {
  const module = new Module("community.example.disk", { secret: "s3cret" });
  const backend = memory ?? new MemoryStorage({ "Albums/a.flac": DATA, "Albums/empty.flac": new Uint8Array() });
  module.storageProvider("memory", { name: "Memory", config_schema: SCHEMA, ...extra }, backend);
  const harness = await SonaraHarness.create(module);
  return { module, backend, disk: harness.storage("memory") };
}

test("signed JSON calls are checked", async () => {
  const { module, disk } = await make();
  assert.equal((await disk.head(CONFIG, "Albums/a.flac")).status, 200);
  const wrong = await disk.head(CONFIG, "Albums/a.flac", { secret: "wrong" });
  assert.deepEqual([wrong.status, wrong.body.error], [401, "bad_signature"]);
  assert.equal((await disk.head(CONFIG, "Albums/a.flac", { timestamp: String(Number(now()) - 600) })).status, 401);
  const path = disk.path("head");
  const raw = JSON.stringify({ config: CONFIG, key: "Albums/a.flac" });
  const ts = now();
  const headers = { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw) };
  assert.equal((await module.handleStorage("POST", path, headers, raw.replace("a.flac", "b.flac"))).status, 401);
});

test("uploads are signed over the request header", async () => {
  const { module, backend, disk } = await make();
  assert.equal((await disk.write(CONFIG, "Albums/new.flac", Buffer.from("abc"))).status, 200);
  assert.equal((await disk.write(CONFIG, "Albums/x.flac", Buffer.from("abc"), { secret: "wrong" })).status, 401);
  assert.equal((await disk.write(CONFIG, "Albums/x.flac", Buffer.from("abc"), { timestamp: String(Number(now()) - 600) })).status, 401);
  const path = disk.path("objects");
  const ts = now();
  const original = storageRequestHeader(CONFIG, "Albums/x.flac", 3, sha("abc"));
  const swapped = storageRequestHeader(CONFIG, "Albums/evil.flac", 3, sha("abc"));
  let answer = await module.handleStorage("PUT", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, original), [STORAGE_REQUEST_HEADER]: swapped }, Buffer.from("abc"));
  assert.equal(answer.status, 401);
  answer = await module.handleStorage("PUT", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, "abc"), [STORAGE_REQUEST_HEADER]: original }, Buffer.from("abc"));
  assert.equal(answer.status, 401);
  assert.ok(!backend.objects.has("Albums/x.flac") && !backend.objects.has("Albums/evil.flac"));
});

test("range reads", async () => {
  const { disk } = await make();
  let answer = await disk.read(CONFIG, "Albums/a.flac");
  assert.deepEqual([answer.status, answer.headers["Content-Length"], answer.headers["Content-Range"]], [200, String(DATA.length), undefined]);
  assert.ok(answer.data.equals(DATA) && answer.headers["ETag"]!.startsWith('"'));
  answer = await disk.read(CONFIG, "Albums/a.flac", 1000, 1999);
  assert.deepEqual([answer.status, answer.headers["Content-Range"], answer.headers["Content-Length"]], [206, `bytes 1000-1999/${DATA.length}`, "1000"]);
  assert.ok(answer.data.equals(DATA.subarray(1000, 2000)));
  answer = await disk.read(CONFIG, "Albums/a.flac", 100_000);
  assert.ok(answer.status === 206 && answer.data.equals(DATA.subarray(100_000)));
  answer = await disk.read(CONFIG, "Albums/a.flac", 102_300, 999_999);
  assert.deepEqual([answer.status, answer.headers["Content-Range"]], [206, `bytes 102300-102399/${DATA.length}`]);
  answer = await disk.read(CONFIG, "Albums/a.flac", DATA.length);
  assert.deepEqual([answer.status, JSON.parse(answer.data.toString()).error, answer.headers["Content-Range"]], [416, "invalid_range", `bytes */${DATA.length}`]);
  assert.equal((await disk.read(CONFIG, "Albums/a.flac", 10, 5)).status, 416);
  answer = await disk.read(CONFIG, "Albums/empty.flac");
  assert.deepEqual([answer.status, answer.data.length], [200, 0]);
  assert.equal((await disk.read(CONFIG, "Albums/missing.flac")).status, 404);
});

test("reads that stop early fail the stream", async () => {
  class Short extends MemoryStorage {
    override async *read(): AsyncGenerator<Uint8Array> {
      yield Buffer.alloc(10);
    }
  }
  const { disk } = await make(new Short({ a: DATA }));
  const answer = await disk.call("read", { config: CONFIG, key: "a", start: 0, end: 99 });
  assert.equal(answer.status, 206);
  await assert.rejects(collect(answer), StreamFailed);
});

test("upload mismatches keep nothing", async () => {
  const { backend, disk } = await make();
  let answer = await disk.write(CONFIG, "Albums/new.flac", [Buffer.from("hello "), Buffer.from("world")]);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.size, 11);
  assert.equal(backend.objects.get("Albums/new.flac")!.data.toString(), "hello world");
  answer = await disk.write(CONFIG, "Albums/bad.flac", Buffer.from("hello world"), { sha256: sha("other") });
  assert.deepEqual([answer.status, answer.body.error], [400, "checksum_mismatch"]);
  assert.equal((await disk.write(CONFIG, "Albums/bad.flac", Buffer.from("hello world"), { size: 20 })).body.error, "size_mismatch");
  assert.equal((await disk.write(CONFIG, "Albums/bad.flac", Buffer.from("hello world"), { size: 5 })).body.error, "size_mismatch");
  assert.equal((await disk.write(CONFIG, "Albums/bad.flac", Buffer.from("hello world"), { headers: { "Content-Length": "4" } })).body.error, "size_mismatch");
  assert.ok(!backend.objects.has("Albums/bad.flac"));
  assert.ok(!backend.calls.some(([op, key]) => op === "write" && key === "Albums/bad.flac"));
  const base64 = createHash("sha256").update("abc").digest("base64");
  assert.equal((await disk.write(CONFIG, "Albums/b64.flac", Buffer.from("abc"), { sha256: base64 })).status, 200);
  // large uploads go through a temporary file
  const big = Buffer.alloc(9 * 1024 * 1024, 7);
  assert.equal((await disk.write(CONFIG, "Albums/big.flac", [big.subarray(0, 5_000_000), big.subarray(5_000_000)])).status, 200);
  assert.ok(backend.objects.get("Albums/big.flac")!.data.equals(big));
});

test("upload limits and missing operations", async () => {
  const { disk } = await make(undefined, { max_object_mb: 1 });
  const answer = await disk.write(CONFIG, "big.flac", Buffer.alloc(10), { size: 2 * 1024 * 1024 });
  assert.deepEqual([answer.status, answer.body.error], [413, "too_large"]);
  const module = new Module("community.example.ro", { secret: "s3cret" });
  module.storageProvider("ro", { name: "Read only" }, {
    list: () => ({ objects: [], cursor: null }),
    head: () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); },
    read: () => new Uint8Array(),
  });
  assert.deepEqual(module.storageManifest().providers[0]!.capabilities, ["list", "head", "read", "range_read"]);
  const ro = (await SonaraHarness.create(module)).storage("ro");
  assert.equal((await ro.write({}, "a", Buffer.from("abc"))).body.error, "not_supported");
  assert.equal((await ro.copy({}, "a", "b")).status, 501);
  assert.equal((await ro.delete({}, "a")).status, 501);
  assert.equal((await ro.usage({})).status, 501);
  assert.equal((await ro.head({}, "a")).body.error, "not_found");
  assert.deepEqual(await ro.test({}), { status: 200, body: { ok: true, detail: "Listing works.", capabilities: { list: true } } });
});

test("list paging", async () => {
  const objects: Record<string, Uint8Array> = { "Other/z.flac": Buffer.from("z") };
  for (let n = 0; n < 25; n++) objects[`Albums/${String(n).padStart(2, "0")}.flac`] = Buffer.from([n]);
  const { disk } = await make(new MemoryStorage(objects));
  const first = (await disk.list(CONFIG, "Albums/", null, 10)).body;
  assert.equal(first.objects.length, 10);
  assert.equal(first.cursor, "Albums/09.flac");
  assert.deepEqual(Object.keys(first.objects[0]).slice(0, 5).sort(), [...STORAGE_OBJECT_FIELDS].sort());
  assert.ok(first.objects[0].last_modified.endsWith("Z"));
  const second = (await disk.list(CONFIG, "Albums/", first.cursor, 10)).body;
  const third = (await disk.list(CONFIG, "Albums/", second.cursor, 10)).body;
  assert.deepEqual([second.objects.length, third.objects.length, third.cursor], [10, 5, null]);
  const keys = (await disk.listAll(CONFIG, "Albums/", 7)).map((o) => o.key);
  assert.deepEqual(keys, Object.keys(objects).filter((k) => k.startsWith("Albums/")).sort());
  assert.equal((await disk.list(CONFIG, "", null, 50_000)).body.objects.length, 26);
});

test("copy, delete, usage and test", async () => {
  const { disk } = await make();
  const copied = await disk.copy(CONFIG, "Albums/a.flac", "Albums/copy.flac");
  assert.deepEqual([copied.status, copied.body.key, copied.body.size], [200, "Albums/copy.flac", DATA.length]);
  assert.deepEqual(await disk.delete(CONFIG, "Albums/copy.flac"), { status: 200, body: {} });
  assert.deepEqual(await disk.usage(CONFIG), { status: 200, body: { used_bytes: DATA.length, object_count: 2 } });
  assert.deepEqual((await disk.test(CONFIG, "Albums/")).body, { ok: true, detail: "In memory.", capabilities: { write: true, usage: true } });
});

test("errors map to the protocol and hide secrets", async () => {
  const { module, backend, disk } = await make();
  assert.equal((await disk.head(CONFIG, "nope")).body.error, "not_found");
  const cases: [unknown, number, string][] = [
    [new AccessDenied(), 403, "access_denied"], [Object.assign(new Error("x"), { code: "EACCES" }), 403, "access_denied"],
    [new ProviderUnavailable(), 503, "unavailable"], [Object.assign(new Error("x"), { code: "ETIMEDOUT" }), 503, "unavailable"],
    [new ObjectArchived(), 409, "archived"], [new QuotaExceeded(), 507, "quota_exceeded"],
  ];
  for (const [error, status, code] of cases) {
    backend.fail = error;
    const answer = await disk.head(CONFIG, "Albums/a.flac");
    assert.deepEqual([answer.status, answer.body.error], [status, code]);
  }
  backend.fail = new ProviderUnavailable("https://zoey:hunter2%2Bs%2Fcret@dav.example.org refused the connection");
  assert.equal((await disk.head(CONFIG, "Albums/a.flac")).body.message, "https://zoey:***@dav.example.org refused the connection");
  backend.fail = new Error("token hunter2+s/cret in a message");
  const failed = await disk.head(CONFIG, "Albums/a.flac");
  assert.deepEqual([failed.status, failed.body.error], [500, "error"]);
  assert.ok(!failed.body.message.includes("hunter2"));
  const tested = await disk.test(CONFIG);
  assert.ok(tested.status === 200 && tested.body.ok === false && !tested.body.detail.includes("hunter2"));
  backend.fail = null;
  assert.equal((await disk.head(CONFIG, "../etc/passwd")).body.error, "invalid_key");
  assert.equal((await disk.list(CONFIG, "a//b")).body.error, "invalid_key");
  const other = new StorageHarness(disk.harness, "elsewhere");
  assert.equal((await other.head(CONFIG, "Albums/a.flac")).body.error, "unavailable");
  assert.equal((await module.handleStorage("POST", disk.path("rename"), {}, "{}")).status, 501);
  assert.equal((await module.handleStorage("GET", disk.path("head"), {}, "")).status, 405);
});

test("validateKey", () => {
  assert.equal(validateKey("Albums/A b/01 – Song.flac"), "Albums/A b/01 – Song.flac");
  assert.equal(validateKey("Albums/", { prefix: true }), "Albums/");
  assert.equal(validateKey("", { prefix: true }), "");
  for (const bad of ["", "/a", "a/../b", "a/./b", "a//b", "a/", "a\u0000b", "a\nb", "x".repeat(1025)]) assert.throws(() => validateKey(bad));
});

test("the manifest's storage section", async () => {
  const { module } = await make(undefined, { capabilities: ["list", "head", "read", "range_read", "write", "delete", "server_side_copy"] });
  const manifest: Manifest = {
    id: "community.example.disk", name: "Disk", version: "1.0.0", sonara_api_version: "1", runtime: "container", entrypoint: "http://disk:8080",
    capabilities: ["storage_integration"], permissions: ["storage:adapter"], storage: module.storageManifest(),
  };
  assert.deepEqual(checkManifest(manifest), []);
  assert.deepEqual(checkManifest({ ...manifest, permissions: [], capabilities: [] }), [
    "storage providers need the storage:adapter permission", "storage providers need the storage_integration capability",
  ]);
  const bad = { providers: [{ key: "X", name: "", capabilities: ["list", "teleport"], max_object_mb: -1, config_schema: { Bad: { type: "string" } }, extra: 1 }], more: true };
  assert.deepEqual(checkStorage(bad, ["storage:adapter"], ["storage_integration"]), [
    "storage: unknown key more",
    "storage.providers.0: unknown key extra",
    "storage.providers.0.key: 2-32 lower-case letters, digits and _, starting with a letter",
    "storage.providers.0.name: 1-80 characters",
    "storage.providers.0.config_schema.Bad: lower case letters, digits and _",
    "storage.providers.0.config_schema.Bad.title: 1-80 characters",
    "storage.providers.0.capabilities: unknown teleport",
    "storage.providers.0.capabilities: every adapter needs head, read",
    "storage.providers.0.max_object_mb: a whole number of megabytes, 0 for no limit",
  ]);
  assert.deepEqual(checkStorage({ providers: [] }, ["storage:adapter"], ["storage_integration"]), ["storage.providers: list at least one provider"]);
  assert.deepEqual(checkStorage(module.storageManifest(), ["storage:adapter"], ["storage_integration"], "static"), ["storage: a static module has no service, so it can't provide storage"]);
  assert.throws(() => module.storageProvider("Bad Key", { name: "x" }, new MemoryStorage()), /storage provider key/);
  assert.throws(() => module.storageProvider("broken", { name: "x" }, {} as any), /needs list/);
});

test("handle() and handleRaw() serve storage calls", async () => {
  const { module, disk } = await make();
  const ts = now();
  let path = disk.path("head");
  let raw = JSON.stringify({ config: CONFIG, key: "Albums/a.flac" });
  const head = await module.handle("POST", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw) }, raw);
  assert.deepEqual([head.status, (head.body as any).size], [200, DATA.length]);
  path = disk.path("read");
  raw = JSON.stringify({ config: CONFIG, key: "Albums/a.flac", start: 0, end: 9 });
  const range = await module.handleRaw("POST", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw) }, raw);
  assert.deepEqual([range.status, range.headers["Content-Range"]], [206, `bytes 0-9/${DATA.length}`]);
  assert.ok(Buffer.from(range.body).equals(DATA.subarray(0, 10)));
});

function send(port: number, method: string, path: string, headers: Record<string, string>, chunks: Uint8Array[]): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer; complete: boolean }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts), complete: res.complete }));
      res.on("error", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts), complete: false }));
      res.on("aborted", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts), complete: false }));
    });
    req.on("error", (error) => (error.message === "socket hang up" ? resolve({ status: 0, headers: {}, body: Buffer.alloc(0), complete: false }) : reject(error)));
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test("the HTTP server streams uploads and reads", async () => {
  const { module, backend, disk } = await make();
  const server = module.serve(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const big = Buffer.alloc(5_000_000).map((_, i) => i % 251);
    const value = storageRequestHeader(CONFIG, "Albums/big.flac", big.length, sha(big));
    const path = disk.path("objects");
    const ts = now();
    // chunked transfer encoding (no Content-Length)
    const parts = [big.subarray(0, 1_000_000), big.subarray(1_000_000, 3_000_000), big.subarray(3_000_000)];
    let answer = await send(port, "PUT", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, value), [STORAGE_REQUEST_HEADER]: value }, parts);
    assert.equal(answer.status, 200, answer.body.toString());
    assert.ok(backend.objects.get("Albums/big.flac")!.data.equals(big));
    const bad = storageRequestHeader(CONFIG, "Albums/bad.flac", 3, sha("xyz"));
    answer = await send(port, "PUT", path, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, bad), [STORAGE_REQUEST_HEADER]: bad, "Content-Length": "3" }, [Buffer.from("abc")]);
    assert.deepEqual([answer.status, JSON.parse(answer.body.toString()).error], [400, "checksum_mismatch"]);
    const readPath = disk.path("read");
    let raw = JSON.stringify({ config: CONFIG, key: "Albums/big.flac", start: 4_000_000, end: null });
    answer = await send(port, "POST", readPath, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", readPath, raw) }, [Buffer.from(raw)]);
    assert.deepEqual([answer.status, answer.headers["content-range"]], [206, `bytes 4000000-${big.length - 1}/${big.length}`]);
    assert.ok(answer.body.equals(big.subarray(4_000_000)));
    // a provider that stops early: the connection is cut short
    backend.objects.set("short", { data: Buffer.alloc(100), modified: new Date() });
    const original = backend.read.bind(backend);
    backend.read = async function* () { yield Buffer.alloc(10); };
    raw = JSON.stringify({ config: CONFIG, key: "short" });
    answer = await send(port, "POST", readPath, { "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", readPath, raw) }, [Buffer.from(raw)]);
    assert.ok(!answer.complete || answer.body.length < 100);
    backend.read = original;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
