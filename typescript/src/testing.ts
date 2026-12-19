/**
 * Testing utilities: call a module as Sonara would, and a mock Sonara server for module code that uses the API.
 *
 * ```ts
 * const harness = await SonaraHarness.create(module);     // shares a secret with the module and activates it (signed)
 * await harness.hook("track.discovered", { track_id: "t1" });
 * await harness.ui("/slots/facts", undefined, { album_id: "a1" }); // slot and marker requests carry their context
 * const file = await harness.asset("index.html");          // a file of new Module(id, { assetsDir })
 * const answer = await harness.automation("tag", { tag: "news" }, { dryRun: true }); // a workflow action
 * const disk = harness.storage("disk");                    // a storage adapter, as Sonara calls it
 * const { status, body } = await disk.list({ root: "/music" }, "Albums/");
 * const range = await disk.read({ root: "/music" }, "Albums/a.flac", 0, 1023); // { status, headers, data }
 * await disk.write({ root: "/music" }, "Albums/b.flac", bytes); // a signed PUT with size and SHA-256
 * module.storageProvider("memory", { name: "Memory" }, new MemoryStorage()); // an in-memory adapter for tests
 * const blend = await harness.blend("calm_evening");      // a Blend extension, with a made-up request of its kind
 * assert.deepEqual(blend.problems, []);                    // what Sonara would refuse in the answer
 * const mood = await harness.insights("mood", undefined, { withheld: ["listening_days"] }); // an Insights extension, when a person keeps an input
 *
 * const sonara = await MockSonara.start();                 // a real HTTP server on localhost
 * sonara.tracks.push({ id: "t1", title: "Song", artists: [{ name: "A" }] });
 * const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
 * sonara.emit("library.track_added", { track_id: "t1" }); // to /api/v1/events (SSE) and /api/v1/ws listeners
 * sonara.triggers = new Set(["new_episode"]);             // workflow triggers the module may fire
 * await module.fire("new_episode", { title: "Ep. 1" });    // recorded in sonara.fired
 * await sonara.stop();
 * ```
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { deflateSync } from "node:zlib";

import { AUTOMATION_MAX_PAYLOAD_BYTES, AUTOMATION_RESERVED_PAYLOAD_KEYS } from "./automation.js";
import { blendAnswerProblems, sampleBlendRequest, type BlendRequest, type SampleOptions } from "./blend.js";
import type { Track, VersionTypeAssignment } from "./client.js";
import { insightsAnswerProblems, sampleInsightsRequest, type InsightsRequest, type InsightsSampleOptions } from "./insights.js";
import { BLEND_KINDS, BLEND_PERSONAL_KIND, INSIGHTS_KINDS } from "./manifest.js";
import { PREFIX, sign, type Module, type RawResponse } from "./module.js";
import { ObjectNotFound, STORAGE_PATH, STORAGE_REQUEST_HEADER, storageRequestHeader, type ListPage, type StorageObject, type StorageProvider, type StorageTestResult, type StorageUsage } from "./storage.js";
import { collect } from "./storage-server.js";
import { FrameReader, MessageAssembler, OPCODES, acceptKey, encodeFrame } from "./socket.js";
import { VERSION_TYPES_FIELDS, VERSION_TYPE_AUTO_CONFIRM, VERSION_TYPE_FIELDS, VERSION_TYPE_LIMITS } from "./versions.js";

/** The event channels Sonara has (the part of an event type before the first dot). */
export const CHANNELS = [
  "playback", "library", "playlist", "download", "workspace", "collection", "quality", "watch", "migration", "vault", "timemachine", "blend",
  "insights",
] as const;
/** Channels only a signed-in session reads: like Sonara, an API key never reaches them (Sonara Migration's, Vault's,
 * Time Machine's, Blend's and Insights' events). */
export const SESSION_CHANNELS = ["migration", "vault", "timemachine", "blend", "insights"] as const;
/** Like Sonara: the last 200 events can be replayed. */
export const REPLAY = 200;

interface CallOptions {
  signed?: boolean;
  userId?: string | undefined;
  /** Query parameters, signed with the path as Sonara does (`{ album_id: "…" }`). */
  query?: Record<string, string> | undefined;
}

/**
 * Signs requests and sends them straight to `module.handle()` (no network). Like an administrator, it shares a
 * secret with the module before activating it: the module's own (`SONARA_MODULE_SECRET`) when it has one, else a
 * random one it gives the module. The activation is signed.
 */
export class SonaraHarness {
  readonly secret: string;
  readonly apiKey = `snr_test_${randomBytes(16).toString("base64url")}`;

  private constructor(readonly module: Module) {
    module.secret ??= randomBytes(24).toString("base64url"); // pre-shared, as an administrator would
    this.secret = module.secret;
  }

  static async create(module: Module, config: Record<string, unknown> = {}): Promise<SonaraHarness> {
    const harness = new SonaraHarness(module);
    const { status } = await harness.call("POST", "/activate", {
      module_id: module.id, secret: harness.secret, api_key: harness.apiKey, api_url: "http://sonara.test/api/v1",
      config, granted: [], scopes: [],
    });
    if (status !== 200) throw new Error("activation failed");
    return harness;
  }

  async call(method: string, route: string, body?: unknown, options: CallOptions = {}): Promise<{ status: number; body: any }> {
    const { path, headers, raw } = this.signed(method, route, body, options);
    return this.module.handle(method, path, headers, raw);
  }

  /** The path (query string included), headers and body of a request as Sonara sends it. */
  private signed(method: string, route: string, body: unknown, options: CallOptions) {
    const search = options.query ? new URLSearchParams(options.query).toString() : "";
    const path = PREFIX + route + (search ? `?${search}` : "");
    const raw = body === undefined ? "" : JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = { "X-Sonara-Module": this.module.id, "X-Sonara-Timestamp": timestamp };
    if (options.signed ?? true) headers["X-Sonara-Signature"] = sign(this.secret, timestamp, method, path, raw);
    if (options.userId) headers["X-Sonara-User"] = options.userId;
    return { path, headers, raw };
  }

  hook(type: string, payload: Record<string, unknown>, userId: string | null = null) {
    return this.call("POST", "/hooks", { id: randomUUID(), type, version: 1, ts: new Date().toISOString(), user_id: userId, payload });
  }

  /** A page, card, slot (`query: { album_id }`) or markers answer (`query: { track_id }`). */
  async ui(source: string, userId?: string, query?: Record<string, string>): Promise<any> {
    const { status, body } = await this.call("GET", `/ui${source}`, undefined, { userId, query });
    if (status !== 200) throw new Error(`ui ${source}: ${status} ${JSON.stringify(body)}`);
    return body;
  }

  async action(name: string, targetType: string | null = null, targetIds: string[] = [], value: string | null = null): Promise<any> {
    const { status, body } = await this.call("POST", `/actions/${name}`, {
      action: name, kind: "context_action", user_id: "u1", target_type: targetType, target_ids: targetIds, value,
    });
    if (status !== 200) throw new Error(`action ${name}: ${status} ${JSON.stringify(body)}`);
    return body;
  }

  /** `GET /sonara/v1/assets/<path>` as Sonara downloads component files. */
  asset(path: string): Promise<RawResponse> {
    const { path: full, headers, raw } = this.signed("GET", `/assets/${path}`, undefined, {});
    return this.module.handleRaw("GET", full, headers, raw);
  }

  async health(): Promise<any> {
    return (await this.call("GET", "/health")).body;
  }

  /** Call the storage adapter registered as `key` the way Sonara does (signed, through `module.handleStorage()`). */
  storage(key: string): StorageHarness {
    return new StorageHarness(this, key);
  }

  /**
   * Call a workflow action as Sonara Flow does (`POST /sonara/v1/automation/actions/<action>`): the answer,
   * `{ outputs, would? }` or `{ error: { code, message, retry } }`. A dry run is a test run.
   */
  async automation(action: string, config: Record<string, unknown> = {}, options: { dryRun?: boolean; test?: boolean; userId?: string | null;
    scope?: string; executionId?: string; attempt?: number } = {}): Promise<any> {
    const userId = options.userId === undefined ? "u1" : options.userId;
    const context = {
      execution_id: options.executionId ?? randomUUID(), workflow_id: "w1", node_id: "n1", step_id: randomUUID(), attempt: options.attempt ?? 1,
      test: options.test ?? options.dryRun ?? false, dry_run: options.dryRun ?? false, scope: options.scope ?? "personal", user_id: userId,
    };
    const { status, body } = await this.call("POST", `/automation/actions/${action}`, { action, config, context }, { userId: userId ?? undefined });
    if (status !== 200 && status !== 404) throw new Error(`automation ${action}: ${status} ${JSON.stringify(body)}`);
    return body;
  }

  /**
   * Call the Blend extension `key` as Sonara does (`POST /sonara/v1/blend/<key>/<operation>`, signed) with `request`,
   * or a made-up request of its kind (`sampleBlendRequest()`: `options` choose its size; `config` is the fields'
   * defaults with `options.config` over them). A `taste_profile` is asked about `options.userId` (`u1` by default).
   * `problems` is what Sonara would refuse in the answer (`blendAnswerProblems()`), or the error when the status isn't
   * 200: empty when Sonara would use it.
   */
  async blend(key: string, request?: BlendRequest | Record<string, unknown>, options: SampleOptions & { userId?: string | null } = {}): Promise<BlendResult> {
    const spec = this.module.blendManifest().find((s) => s.key === key);
    if (!spec) throw new Error(`no Blend extension '${key}': register it with module.blendExtension()`);
    if (request === undefined) {
      const defaults = Object.fromEntries(Object.entries(spec.fields ?? {}).filter(([, f]) => f.default !== undefined).map(([name, f]) => [name, f.default]));
      request = sampleBlendRequest(spec.kind, { ...options, config: { ...defaults, ...(options.config ?? {}) } });
    }
    const userId = options.userId === undefined ? (spec.kind === BLEND_PERSONAL_KIND ? "u1" : null) : options.userId;
    const { status, body } = await this.call("POST", `/blend/${key}/${BLEND_KINDS[spec.kind]}`, request, { userId: userId ?? undefined });
    const problems = status === 200 ? blendAnswerProblems({ ...request, kind: spec.kind }, body) : [`HTTP ${status}: ${JSON.stringify(body)}`];
    return { status, body, request: request as BlendRequest, problems };
  }

  /**
   * Call the Insights extension `key` as Sonara does (`POST /sonara/v1/insights/<key>/<operation>`, signed) with `request`, or
   * a made-up request of its kind with the inputs it asks for (`sampleInsightsRequest()`: `options` choose its days and
   * sizes; `withheld` are inputs the person keeps, so try that too; `config` is the fields' defaults with `options.config`
   * over them). A personal extension and an `export` are asked for `options.userId` (`u1` by default). `problems` is what
   * Sonara would refuse in the answer (`insightsAnswerProblems()`), or the error when the status isn't 200: empty when
   * Sonara would use it.
   */
  async insights(key: string, request?: InsightsRequest | Record<string, unknown>,
    options: Omit<InsightsSampleOptions, "scope" | "inputs"> & { userId?: string | null } = {}): Promise<InsightsResult> {
    const spec = this.module.insightsManifest().find((s) => s.key === key);
    if (!spec) throw new Error(`no Insights extension '${key}': register it with module.insightsExtension()`);
    if (request === undefined) {
      const defaults = Object.fromEntries(Object.entries(spec.fields ?? {}).filter(([, f]) => f.default !== undefined).map(([name, f]) => [name, f.default]));
      request = sampleInsightsRequest(spec.kind, { ...options, scope: spec.scope, inputs: spec.inputs, config: { ...defaults, ...(options.config ?? {}) } });
    }
    const about = spec.scope === "personal" || spec.kind === "export";
    const userId = options.userId === undefined ? (about ? "u1" : null) : options.userId;
    const { status, body } = await this.call("POST", `/insights/${key}/${INSIGHTS_KINDS[spec.kind]}`, request, { userId: userId ?? undefined });
    const problems = status === 200 ? insightsAnswerProblems({ ...request, kind: spec.kind }, body, spec) : [`HTTP ${status}: ${JSON.stringify(body)}`];
    return { status, body, request: request as InsightsRequest, problems };
  }
}

/** What `harness.insights()` gives: the answer, the request it answered and what Sonara would refuse in the answer. */
export interface InsightsResult {
  status: number;
  body: any;
  request: InsightsRequest;
  problems: string[];
}

/** What `harness.blend()` gives: the answer, the request it answered and what Sonara would refuse in the answer. */
export interface BlendResult {
  status: number;
  body: any;
  request: BlendRequest;
  problems: string[];
}

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A square PNG of one color (`#rrggbb`), for a cover extension's tests. */
export function solidPng(size = 256, color = "#1d4ed8"): Uint8Array {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("a color like #1d4ed8");
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set(rgb, 1 + 3 * x);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk("IEND", Buffer.alloc(0)),
  ]);
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}

/** Overrides of a storage call's signature, to test refusals. */
export interface SignatureOptions {
  timestamp?: string;
  secret?: string;
}

/**
 * Signed storage calls to one adapter: the JSON calls answer `{ status, body }`, `read` `{ status, headers, data }`.
 */
export class StorageHarness {
  constructor(readonly harness: SonaraHarness, readonly key: string) {}

  path(operation: string): string {
    return PREFIX + STORAGE_PATH.replace("{key}", this.key).replace("{operation}", operation);
  }

  private headers(method: string, path: string, signed: string, options: SignatureOptions): Record<string, string> {
    const ts = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    return { "X-Sonara-Module": this.harness.module.id, "X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign(options.secret ?? this.harness.secret, ts, method, path, signed) };
  }

  /** A JSON call (`test`, `list`, `head`, `copy`, `delete`, `usage` or `read`), answered as a stream. */
  call(operation: string, body: Record<string, unknown>, options: SignatureOptions = {}) {
    const path = this.path(operation);
    const raw = JSON.stringify(body);
    return this.harness.module.handleStorage("POST", path, this.headers("POST", path, raw, options), raw);
  }

  private async json(operation: string, body: Record<string, unknown>, options: SignatureOptions = {}): Promise<{ status: number; body: any }> {
    const answer = await this.call(operation, body, options);
    const raw = Buffer.from(await collect(answer)).toString("utf8");
    return { status: answer.status, body: raw ? JSON.parse(raw) : {} };
  }

  test(config: Record<string, unknown>, prefix = "", options: SignatureOptions = {}) {
    return this.json("test", { config, prefix }, options);
  }

  list(config: Record<string, unknown>, prefix = "", cursor: string | null = null, limit = 1000, options: SignatureOptions = {}) {
    return this.json("list", { config, prefix, cursor, limit }, options);
  }

  /** Every object under `prefix`, page by page (throws when a page doesn't answer 200). */
  async listAll(config: Record<string, unknown>, prefix = "", limit = 1000): Promise<any[]> {
    const objects: any[] = [];
    let cursor: string | null = null;
    do {
      const { status, body }: { status: number; body: any } = await this.list(config, prefix, cursor, limit);
      if (status !== 200) throw new Error(`list: ${status} ${JSON.stringify(body)}`);
      objects.push(...body.objects);
      cursor = body.cursor;
    } while (cursor);
    return objects;
  }

  head(config: Record<string, unknown>, key: string, options: SignatureOptions = {}) {
    return this.json("head", { config, key }, options);
  }

  async read(config: Record<string, unknown>, key: string, start = 0, end: number | null = null, options: SignatureOptions = {}) {
    const answer = await this.call("read", { config, key, start, end }, options);
    return { status: answer.status, headers: answer.headers, data: Buffer.from(await collect(answer)) };
  }

  /** `PUT …/objects` with `data` (bytes or chunks); `sha256` and `size` default to the data's own. */
  async write(config: Record<string, unknown>, key: string, data: Uint8Array | Uint8Array[], options: SignatureOptions & { sha256?: string; size?: number; headers?: Record<string, string> } = {}) {
    const chunks = data instanceof Uint8Array ? [data] : data;
    const whole = Buffer.concat(chunks);
    const value = storageRequestHeader(config, key, options.size ?? whole.length, options.sha256 ?? createHash("sha256").update(whole).digest("hex"));
    const path = this.path("objects");
    const headers = { ...this.headers("PUT", path, value, options), [STORAGE_REQUEST_HEADER]: value, ...(options.headers ?? {}) };
    const answer = await this.harness.module.handleStorage("PUT", path, headers, chunks);
    const raw = Buffer.from(await collect(answer)).toString("utf8");
    return { status: answer.status, body: raw ? JSON.parse(raw) : {} };
  }

  copy(config: Record<string, unknown>, sourceKey: string, destKey: string, options: SignatureOptions = {}) {
    return this.json("copy", { config, source_key: sourceKey, dest_key: destKey }, options);
  }

  delete(config: Record<string, unknown>, key: string, options: SignatureOptions = {}) {
    return this.json("delete", { config, key }, options);
  }

  usage(config: Record<string, unknown>, options: SignatureOptions = {}) {
    return this.json("usage", { config }, options);
  }
}

/**
 * An in-memory storage adapter, for tests and as a reference: sorted listing with the last key as the cursor, ranged
 * reads in 64 KiB chunks, copies and deletes. `fail` is thrown by every call while set; `calls` records
 * `[operation, key]`.
 */
export class MemoryStorage implements StorageProvider {
  readonly objects = new Map<string, { data: Buffer; modified: Date }>();
  readonly calls: [string, string][] = [];
  fail: unknown = null;

  constructor(objects: Record<string, Uint8Array> = {}) {
    for (const [key, data] of Object.entries(objects)) this.objects.set(key, { data: Buffer.from(data), modified: new Date() });
  }

  private record(operation: string, key = ""): void {
    this.calls.push([operation, key]);
    if (this.fail) throw this.fail;
  }

  private info(key: string): StorageObject {
    const found = this.objects.get(key);
    if (!found) throw new ObjectNotFound(`${key} doesn't exist.`);
    return { key, size: found.data.length, last_modified: found.modified, etag: createHash("md5").update(found.data).digest("hex") };
  }

  test(_config: Record<string, unknown>, prefix: string): StorageTestResult {
    this.record("test", prefix);
    return { ok: true, detail: "In memory.", capabilities: { write: true, usage: true } };
  }

  list(_config: Record<string, unknown>, prefix: string, cursor: string | null, limit: number): ListPage {
    this.record("list", prefix);
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix) && (cursor === null || k > cursor)).sort();
    const page = keys.slice(0, limit);
    return { objects: page.map((k) => this.info(k)), cursor: keys.length > limit ? (page[page.length - 1] ?? null) : null };
  }

  head(_config: Record<string, unknown>, key: string): StorageObject {
    this.record("head", key);
    return this.info(key);
  }

  async *read(_config: Record<string, unknown>, key: string, start: number, end: number): AsyncGenerator<Uint8Array> {
    this.record("read", key);
    const found = this.objects.get(key);
    if (!found) throw new ObjectNotFound(`${key} doesn't exist.`);
    for (let offset = start; offset <= end; offset += 65536) yield found.data.subarray(offset, Math.min(offset + 65536, end + 1));
  }

  async write(_config: Record<string, unknown>, key: string, stream: AsyncIterable<Uint8Array>): Promise<StorageObject> {
    this.record("write", key);
    const parts: Uint8Array[] = [];
    for await (const chunk of stream) parts.push(chunk);
    this.objects.set(key, { data: Buffer.concat(parts), modified: new Date() });
    return this.info(key);
  }

  copy(_config: Record<string, unknown>, sourceKey: string, destKey: string): StorageObject {
    this.record("copy", sourceKey);
    const found = this.objects.get(sourceKey);
    if (!found) throw new ObjectNotFound(`${sourceKey} doesn't exist.`);
    this.objects.set(destKey, { data: Buffer.from(found.data), modified: new Date() });
    return this.info(destKey);
  }

  delete(_config: Record<string, unknown>, key: string): void {
    this.record("delete", key);
    this.objects.delete(key);
  }

  usage(): StorageUsage {
    this.record("usage");
    let used = 0;
    for (const { data } of this.objects.values()) used += data.length;
    return { used_bytes: used, object_count: this.objects.size };
  }
}

interface Playlist {
  id: string;
  name: string;
  track_ids: string[];
}

/** An event as Sonara sends it. */
export interface MockEvent {
  id: string;
  type: string;
  version: 1;
  ts: string;
  seq: number;
  session_id: null;
  payload: Record<string, unknown>;
}

export interface MockOptions {
  apiKey?: string;
  /** Seconds between heartbeats on event streams and WebSockets (Sonara: 25). */
  heartbeatS?: number;
  /** The reconnect delay the WebSocket's hello suggests, in milliseconds (Sonara: 1000). */
  reconnectMs?: number;
}

interface Listener {
  channels: Set<string>;
  send(event: MockEvent): void;
  drop(): void;
}

const channelOf = (type: string) => type.split(".", 1)[0] ?? "";
const errorBody = (code: string, message: string) => ({ error: { code, message } });

/**
 * A small in-memory Sonara API on localhost: tracks, search, playlists, now playing, library scans, Inbox uploads,
 * module analysis results and version type suggestions, workflow triggers, and real-time events. `emit()` records an
 * event and sends it to every listener of its channel: `GET /api/v1/events` (server-sent events, with `since` /
 * `Last-Event-ID` replay) and the WebSocket `/api/v1/ws` (hello, snapshot, subscribe with `since`, ping, events), both
 * as Sonara speaks them. `channels` are the channels the key may read: every channel but `SESSION_CHANNELS`, which API
 * keys never reach (add `migration` to act as a signed-in session); `dropConnections()` cuts every live connection
 * (to test reconnecting). `activeVersionTypes` limits the slugs a module may suggest (null: any); `versionTypes` keeps
 * what it suggested per track.
 */
export class MockSonara {
  tracks: Track[] = [];
  playlists = new Map<string, Playlist>();
  nowPlaying: Record<string, unknown> = { playing: false, status: "stopped", track: null, playback: null, device: null };
  requests: [string, string][] = [];
  /** Every event emitted (replay uses the last 200). */
  events: MockEvent[] = [];
  channels = new Set<string>(CHANNELS.filter((c) => !(SESSION_CHANNELS as readonly string[]).includes(c)));
  scans: Record<string, unknown>[] = [];
  uploads: { filename: string; batch: string; complete: boolean; data: Buffer }[] = [];
  analysis = new Map<string, Record<string, unknown>>();
  /** Recording versions: the active version types the module may suggest (null: any) and what it suggested, per track. */
  activeVersionTypes: Set<string> | null = null;
  versionTypes = new Map<string, { slug: string; confidence: number; evidence: string }[]>();
  /** Sonara Flow: the triggers the module may fire (null: any) and the events it fired, as received. */
  triggers: Set<string> | null = null;
  fired: { event_id: string; trigger: string; payload: Record<string, unknown>; user_id: string | null; execution_id: string | null }[] = [];
  /** WebSocket subscribe messages, as received. */
  subscriptions: Record<string, unknown>[] = [];
  readonly heartbeatS: number;
  readonly reconnectMs: number;
  private seq = 0;
  private readonly listeners = new Set<Listener>();

  private constructor(private readonly server: Server, readonly apiKey: string, options: MockOptions) {
    this.heartbeatS = options.heartbeatS ?? 25;
    this.reconnectMs = options.reconnectMs ?? 1000;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  static async start(apiKeyOrOptions: string | MockOptions = "snr_mock_key"): Promise<MockSonara> {
    const options: MockOptions = typeof apiKeyOrOptions === "string" ? { apiKey: apiKeyOrOptions } : apiKeyOrOptions;
    let mock: MockSonara | undefined;
    const server = createServer((req, res) => mock!.onRequest(req, res));
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => mock!.onUpgrade(req, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    mock = new MockSonara(server, options.apiKey ?? "snr_mock_key", options);
    return mock;
  }

  stop(): Promise<void> {
    for (const listener of [...this.listeners]) listener.drop();
    this.server.closeAllConnections();
    return new Promise((resolve, reject) => this.server.close((error) => (error ? reject(error) : resolve())));
  }

  /** Record an event and send it to the listeners of its channel. With `userId` it is a copy of someone's event as a
   * module receives it (`payload.user_id`). */
  emit(type: string, payload: Record<string, unknown> = {}, userId?: string): MockEvent {
    const event: MockEvent = {
      id: randomUUID().replaceAll("-", ""), type, version: 1, ts: new Date().toISOString(), seq: ++this.seq, session_id: null,
      payload: userId === undefined ? { ...payload } : { ...payload, user_id: userId },
    };
    this.events.push(event);
    for (const listener of this.listeners) if (listener.channels.has(channelOf(type))) listener.send(event);
    return event;
  }

  /** Cut every open event stream and WebSocket, as a restart or a network failure would. */
  dropConnections(): void {
    for (const listener of [...this.listeners]) listener.drop();
  }

  /** (events after `since` in these channels, complete?) — incomplete when older ones were dropped. */
  private since(since: number, channels: Set<string>): [MockEvent[], boolean] {
    const kept = this.events.slice(-REPLAY);
    const complete = !kept.length || kept[0]!.seq <= since + 1 || since >= this.seq;
    return [kept.filter((e) => e.seq > since && channels.has(channelOf(e.type))), complete];
  }

  private allowed(wanted: Iterable<string>): Set<string> {
    return new Set([...wanted].filter((c) => this.channels.has(c)));
  }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const [path = "/", search = ""] = (req.url ?? "/").split("?");
      this.requests.push([req.method ?? "GET", path]);
      const reply = (status: number, data: unknown) => {
        if (status === 204) {
          res.writeHead(204);
          res.end();
          return;
        }
        const body = JSON.stringify(data);
        res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
        res.end(body);
      };
      if (req.headers.authorization !== `Bearer ${this.apiKey}`) {
        reply(401, errorBody("unauthenticated", "Not signed in."));
        return;
      }
      const route = path.replace(/^\/api\/v1/, "");
      if (req.method === "GET" && route === "/events") {
        this.eventStream(req, res, new URLSearchParams(search));
        return;
      }
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] ?? "";
      const body = type.startsWith("multipart/form-data") ? parseForm(type, raw) : raw.length ? JSON.parse(raw.toString("utf8")) : {};
      reply(...this.route(req.method ?? "GET", route, new URLSearchParams(search), body));
    });
  }

  /** `GET /api/v1/events`: server-sent events, as Sonara sends them. */
  private eventStream(req: IncomingMessage, res: ServerResponse, params: URLSearchParams): void {
    const wanted = (params.get("channels") ?? "playback").split(",").map((c) => c.trim()).filter(Boolean);
    const granted = this.allowed(wanted);
    if (!granted.size) {
      const body = JSON.stringify(errorBody("forbidden", "None of these channels are available to you."));
      res.writeHead(403, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const raw = params.get("since") ?? (req.headers["last-event-id"] as string | undefined);
    const since = raw && /^\d+$/.test(raw) ? Number(raw) : null;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    const frame = (event: MockEvent) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    res.write("retry: 5000\n\n");
    if (since !== null) {
      const [missed, complete] = this.since(since, granted);
      if (!complete) res.write(`event: resync\ndata: ${JSON.stringify({ seq: this.seq })}\n\n`);
      for (const event of missed) res.write(frame(event));
    }
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), this.heartbeatS * 1000);
    const listener: Listener = {
      channels: granted,
      send: (event) => res.write(frame(event)),
      drop: () => {
        clearInterval(heartbeat);
        this.listeners.delete(listener);
        res.end();
        res.socket?.destroy();
      },
    };
    this.listeners.add(listener);
    res.on("close", () => {
      clearInterval(heartbeat);
      this.listeners.delete(listener);
    });
  }

  /** `/api/v1/ws`: the WebSocket protocol of Sonara's api/events_api.py. */
  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    };
    const path = (req.url ?? "/").split("?")[0];
    const key = req.headers["sec-websocket-key"];
    if (path !== "/api/v1/ws" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") return refuse(400, "Bad Request");
    if (req.headers.authorization !== `Bearer ${this.apiKey}`) return refuse(401, "Unauthorized");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
    const send = (message: unknown) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeFrame(OPCODES.text, Buffer.from(JSON.stringify(message)), false));
    };
    const reader = new FrameReader();
    const messages = new MessageAssembler();
    const heartbeat = setInterval(() => send({ type: "ping" }), this.heartbeatS * 1000);
    const listener: Listener = {
      channels: new Set(),
      send,
      drop: () => {
        clearInterval(heartbeat);
        this.listeners.delete(listener);
        const code = Buffer.alloc(2);
        code.writeUInt16BE(1012, 0);
        if (!socket.destroyed && socket.writable) socket.end(encodeFrame(OPCODES.close, code, false));
        setTimeout(() => socket.destroy(), 200).unref();
      },
    };
    this.listeners.add(listener);
    const done = () => {
      clearInterval(heartbeat);
      this.listeners.delete(listener);
    };
    socket.on("close", done);
    socket.on("error", done);
    const onData = (data: Buffer) => {
      let frames;
      try {
        frames = reader.feed(data);
      } catch {
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        const message = messages.add(frame);
        if (!message) continue;
        const [opcode, payload] = message;
        if (opcode === OPCODES.close) {
          done();
          if (!socket.destroyed && socket.writable) socket.end(encodeFrame(OPCODES.close, payload.subarray(0, 2), false));
          return;
        }
        if (opcode === OPCODES.ping) socket.write(encodeFrame(OPCODES.pong, payload, false));
        else if (opcode === OPCODES.text) this.onSocketMessage(payload, listener, send);
      }
    };
    socket.on("data", onData);
    send({ type: "hello", version: 1, seq: this.seq, heartbeat_s: this.heartbeatS,
      reconnect: { min_ms: this.reconnectMs, max_ms: Math.max(this.reconnectMs, 30_000) }, channels: [...this.channels].sort() });
    send({ type: "snapshot", now_playing: this.channels.has("playback") ? this.nowPlaying : null });
    if (head.length) onData(head);
  }

  private onSocketMessage(payload: Buffer, listener: Listener, send: (message: unknown) => void): void {
    let message: unknown;
    try {
      message = payload.length <= 4096 ? JSON.parse(payload.toString("utf8")) : null;
    } catch {
      message = null;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      send({ type: "error", code: "bad_message", message: "Messages are JSON objects." });
      return;
    }
    const data = message as Record<string, unknown>;
    if (data["type"] === "ping") send({ type: "pong" });
    else if (data["type"] === "subscribe") {
      this.subscriptions.push(data);
      const wanted = new Set(((data["channels"] as unknown[] | undefined) ?? []).filter((c): c is string => typeof c === "string"));
      const granted = this.allowed(wanted);
      listener.channels = granted;
      send({ type: "subscribed", channels: [...granted].sort(), denied: [...wanted].filter((c) => !granted.has(c)).sort() });
      const since = data["since"];
      if (typeof since === "number" && Number.isInteger(since) && since >= 0) {
        const [missed, complete] = this.since(since, granted);
        if (!complete) send({ type: "resync", seq: this.seq });
        for (const event of missed) send(event);
      }
    } else send({ type: "error", code: "unknown_type", message: "Unknown message type." });
  }

  route(method: string, path: string, params: URLSearchParams, body: Record<string, unknown>): [number, unknown] {
    const notFound = (message: string): [number, unknown] => [404, errorBody("not_found", message)];
    const invalid = (field: string, problem: string): [number, unknown] =>
      [422, { error: { code: "validation_error", message: "Invalid input.", details: { fields: { [field]: [problem] } } } }];
    if (method === "GET" && path === "/tracks") {
      const ids = params.getAll("ids");
      return [200, { items: this.tracks.filter((t) => !ids.length || ids.includes(t.id)), next_cursor: null }];
    }
    const analysis = /^\/tracks\/([^/]+)\/analysis\/(module|modules)$/.exec(path);
    if (analysis) {
      const trackId = analysis[1] ?? "";
      if (method === "GET" && analysis[2] === "modules") {
        const stored = this.analysis.get(trackId);
        return [200, { items: stored ? [{ module_id: "mock", module: "Mock module", values: stored, conflicts: [] }] : [] }];
      }
      if (analysis[2] === "module" && (method === "PUT" || method === "DELETE")) {
        if (!this.tracks.some((t) => t.id === trackId)) return notFound("Track not found.");
        if (method === "DELETE") {
          this.analysis.delete(trackId);
          return [204, null];
        }
        this.analysis.set(trackId, { ...body });
        return [200, { module_id: "mock", module: "Mock module", values: { ...body }, conflicts: [] }];
      }
    }
    const versionTypes = /^\/tracks\/([^/]+)\/version-types\/module$/.exec(path);
    if (versionTypes && (method === "PUT" || method === "DELETE")) return this.suggestVersionTypes(method, versionTypes[1] ?? "", body);
    if (method === "GET" && path.startsWith("/tracks/")) {
      const found = this.tracks.find((t) => t.id === path.split("/")[2]);
      return found ? [200, found] : notFound("Track not found.");
    }
    if (method === "GET" && path === "/search") {
      const q = (params.get("q") ?? "").toLowerCase();
      return [200, { query: q, tracks: this.tracks.filter((t) => t.title.toLowerCase().includes(q)), albums: [], artists: [] }];
    }
    if (method === "GET" && path === "/me/now-playing") return [200, this.nowPlaying];
    if (method === "POST" && path === "/playlists") {
      const playlist: Playlist = { id: randomUUID(), name: String(body["name"] ?? ""), track_ids: [...((body["track_ids"] as string[]) ?? [])] };
      this.playlists.set(playlist.id, playlist);
      return [201, playlist];
    }
    const match = /^\/playlists\/([^/]+)\/tracks$/.exec(path);
    if (method === "POST" && match) {
      const playlist = this.playlists.get(match[1] ?? "");
      if (!playlist) return notFound("Playlist not found.");
      const ids = (body["track_ids"] as string[]) ?? [];
      playlist.track_ids.push(...ids);
      return [200, { added: ids.length }];
    }
    if (method === "POST" && path === "/library/scan") {
      const kind = body["kind"] ?? "incremental";
      if (kind !== "incremental" && kind !== "full") return invalid("kind", "incremental or full");
      const scan = { id: randomUUID(), root: body["root_id"] ? { id: body["root_id"] } : null, kind, state: "queued", trigger: "manual" };
      this.scans.unshift(scan);
      return [202, scan];
    }
    if (method === "GET" && path === "/library/scans") return [200, { items: this.scans.slice(0, Number(params.get("limit") ?? 20)) }];
    if (method === "POST" && path === "/inbox/uploads") {
      const file = body["file"] as { filename: string; data: Buffer } | undefined;
      if (!file || typeof file !== "object" || !file.data?.length) return invalid("file", "required");
      const batch = typeof body["batch"] === "string" && body["batch"] ? body["batch"] : "upload-mock";
      const complete = String(body["complete"] ?? "true").toLowerCase() !== "false";
      this.uploads.push({ filename: file.filename, batch, complete, data: file.data });
      return [201, { path: `${batch}/${file.filename}`, batch, size_bytes: file.data.length, sha256: createHash("sha256").update(file.data).digest("hex"),
        readiness: "stable", complete }];
    }
    if (method === "POST" && path === "/modules/self/automation/events") return this.fire(body);
    return notFound(`${method} ${path} is not mocked`);
  }

  /** `PUT`/`DELETE /api/v1/tracks/{id}/version-types/module`, checked like Sonara checks them. */
  private suggestVersionTypes(method: string, trackId: string, body: Record<string, unknown>): [number, unknown] {
    const invalid = (fields: Record<string, string[]>): [number, unknown] =>
      [422, { error: { code: "validation_error", message: "Invalid input.", details: { fields } } }];
    const fields: Record<string, string[]> = {};
    const types = method === "PUT" && Array.isArray(body["types"]) ? (body["types"] as unknown[]) : [];
    if (method === "PUT") {
      for (const key of Object.keys(body)) if (!(VERSION_TYPES_FIELDS as readonly string[]).includes(key)) fields[key] = ["unknown field"];
      if (!Array.isArray(body["types"])) fields["types"] = ["a list of {slug, confidence, evidence?}"];
      else if (types.length > VERSION_TYPE_LIMITS.assign) fields["types"] = [`at most ${VERSION_TYPE_LIMITS.assign}`];
      types.forEach((item, index) => Object.assign(fields, suggestionProblems(`types.${index}`, item)));
    }
    if (Object.keys(fields).length) return invalid(fields);
    if (!this.tracks.some((t) => t.id === trackId)) return [404, errorBody("not_found", "Track not found.")];
    if (method === "DELETE") {
      this.versionTypes.delete(trackId);
      return [204, null];
    }
    const items = types as { slug: string; confidence: number; evidence?: string | null }[];
    const inactive = Object.fromEntries(items.flatMap((item, index) =>
      this.activeVersionTypes && !this.activeVersionTypes.has(item.slug) ? [[`types.${index}.slug`, ["not an active version type"]]] : []));
    if (Object.keys(inactive).length) return invalid(inactive);
    const mine = new Map(items.map((item) => [item.slug, { slug: item.slug, confidence: item.confidence, evidence: item.evidence || "Suggested by Mock module" }]));
    if (mine.size) this.versionTypes.set(trackId, [...mine.values()]);
    else this.versionTypes.delete(trackId);
    const rows: VersionTypeAssignment[] = [...mine.values()].map((s) => ({
      slug: s.slug, status: s.confidence >= VERSION_TYPE_AUTO_CONFIRM ? "confirmed" : "suggested", origin: "module", confidence: s.confidence,
      evidence: s.evidence, sources: [{ origin: "module", confidence: s.confidence, evidence: s.evidence, module_id: "mock" }], module_id: "mock",
    }));
    return [200, rows.sort((a, b) => a.status.localeCompare(b.status) || a.slug.localeCompare(b.slug))];
  }

  /** `POST /api/v1/modules/self/automation/events`, checked like Sonara checks it. */
  private fire(body: Record<string, unknown>): [number, unknown] {
    const trigger = body["trigger"];
    const payload = body["payload"] ?? {};
    const fields: Record<string, string[]> = {};
    if (typeof trigger !== "string" || (this.triggers !== null && !this.triggers.has(trigger)))
      fields["trigger"] = [`'${String(trigger)}' isn't one of the triggers in the module's manifest`];
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) fields["payload"] = ["a JSON object"];
    else {
      const reserved = AUTOMATION_RESERVED_PAYLOAD_KEYS.filter((k) => k in (payload as Record<string, unknown>));
      if (reserved.length) fields["payload"] = [`${reserved.join(", ")}: set by Sonara, not by the module`];
    }
    if (Object.keys(fields).length) return [422, { error: { code: "validation_error", message: "Invalid input.", details: { fields } } }];
    if (Buffer.byteLength(JSON.stringify(payload)) > AUTOMATION_MAX_PAYLOAD_BYTES) return [413, errorBody("payload_too_large", "A trigger's payload can be at most 64 KB.")];
    const event = { event_id: randomUUID(), trigger: String(trigger), payload: payload as Record<string, unknown>,
      user_id: (body["user_id"] as string | undefined) ?? null, execution_id: (body["execution_id"] as string | undefined) ?? null };
    this.fired.push(event);
    return [202, { accepted: true, event_id: event.event_id, listening: true, trigger: `trigger.module.mock.${event.trigger}` }];
  }
}

/** One of a module's version type suggestions: `{ slug, confidence (0–1), evidence? }`. */
function suggestionProblems(where: string, item: unknown): Record<string, string[]> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return { [where]: ["an object with slug and confidence"] };
  const fields: Record<string, string[]> = {};
  for (const key of Object.keys(item)) if (!(VERSION_TYPE_FIELDS as readonly string[]).includes(key)) fields[`${where}.${key}`] = ["unknown field"];
  const { slug, confidence, evidence } = item as Record<string, unknown>;
  if (typeof slug !== "string" || slug.length < 1 || slug.length > VERSION_TYPE_LIMITS.assignSlug)
    fields[`${where}.slug`] = [`a version type's slug (at most ${VERSION_TYPE_LIMITS.assignSlug} characters)`];
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) fields[`${where}.confidence`] = ["a number from 0 to 1"];
  if (evidence !== undefined && evidence !== null && (typeof evidence !== "string" || evidence.length > VERSION_TYPE_LIMITS.evidence))
    fields[`${where}.evidence`] = [`at most ${VERSION_TYPE_LIMITS.evidence} characters`];
  return fields;
}

/** A multipart form: text fields as strings, files as `{ filename, data }`. */
function parseForm(contentType: string, raw: Buffer): Record<string, unknown> {
  const boundary = /boundary="?([^";]+)"?/.exec(contentType)?.[1];
  const out: Record<string, unknown> = {};
  if (!boundary) return out;
  const marker = Buffer.from(`--${boundary}`);
  let start = raw.indexOf(marker);
  while (start >= 0) {
    const next = raw.indexOf(marker, start + marker.length);
    if (next < 0) break;
    const part = raw.subarray(start + marker.length + 2, next - 2); // after "\r\n", before "\r\n"
    const split = part.indexOf("\r\n\r\n");
    if (split >= 0) {
      const headers = part.subarray(0, split).toString("utf8");
      const data = Buffer.from(part.subarray(split + 4));
      const name = /[;\s]name="([^"]*)"/.exec(headers)?.[1];
      const filename = /filename="([^"]*)"/.exec(headers)?.[1];
      if (name !== undefined) out[name] = filename !== undefined ? { filename, data } : data.toString("utf8");
    }
    start = next;
  }
  return out;
}
