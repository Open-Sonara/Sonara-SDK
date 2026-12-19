/**
 * The module side of the Sonara module protocol (version 1) for Node 20+, with no web framework required.
 *
 * ```ts
 * import { Module } from "sonara-sdk/module";
 * import * as ui from "sonara-sdk";
 *
 * const module = new Module("community.example.hello");
 * module.on("track.discovered", (event) => console.log("new track", event.payload.track_id));
 * module.ui("/cards/status", () => ui.page("Hello", [ui.text("Running")]));
 * module.serve(8080); // or call module.handle() (JSON) or module.handleRaw() from any HTTP framework
 * ```
 *
 * Every request from Sonara is signed: `X-Sonara-Signature: sha256=HMAC(secret, "<ts>.<METHOD>.<path>.<body>")`,
 * where `<path>` includes the query string (slot and marker requests carry `?album_id=…`, `?track_id=…`).
 * `handle()` refuses unsigned, stale (older than five minutes) or tampered requests with 401. The API key arrives with
 * `POST /sonara/v1/activate` (or comes from SONARA_API_KEY and SONARA_API_URL).
 *
 * **Activation needs a shared secret.** `activate` is signed like every request, so the module must know the secret
 * first — otherwise anyone who reached it before Sonara could take it over. Start the module with
 * `SONARA_MODULE_SECRET` set to the secret in Sonara's connection details (the module's page), or start it with a
 * secret of your own (`openssl rand -base64 32`) and give Sonara the same value: the "Module secret" field when
 * registering, or `PUT /api/v1/modules/{id}/secret`. Without a secret, activation is refused (401). For local
 * development only, `{ insecureActivation: true }` (or `SONARA_INSECURE_ACTIVATION=1`) accepts the first activation
 * unsigned, as SDK 1.0 did.
 * With `assetsDir` set, `handleRaw()` and `serve()` answer `GET /sonara/v1/assets/<path>` with the custom
 * components' files (for manifests without `assets.base_url`).
 *
 * Sonara Flow (workflows): `automationAction()` handles the actions workflows call (signed, like every request),
 * `automationTrigger()` declares triggers and `fire()` fires them; see `automation.ts`.
 *
 * Storage adapters: `storageProvider()` registers an object store Sonara can keep media in (list, head, ranged
 * reads, verified uploads, copy, delete, usage); see `storage.ts`. Its calls stream, so plug `handleStorage()` into
 * other frameworks (`handleRaw()` works too, with whole bodies in memory).
 *
 * Sonara Blend: `blendExtension()` declares what the module adds to Blends (compatibility scores, playlist strategies
 * and rules, voting, statistics cards, challenge questions, covers, a person's taste profile) and answers Sonara's
 * calls to it; `blendManifest()` lists the declarations. See `blend.ts`.
 *
 * Sonara Insights: `insightsExtension()` declares what the module adds to Insights (numbers per day, labels for recordings,
 * widgets, reports, what a storage provider charged, file formats) and answers Sonara's calls to it; `insightsManifest()`
 * lists the declarations. See `insights.ts`.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { readAsset } from "./assets.js";
import {
  blendAnswerProblems, blendExtensionSpec, pngAnswer, type BlendContext, type BlendHandler, type BlendRequest,
} from "./blend.js";
import { fileAnswer, insightsAnswerProblems, insightsExtensionSpec, type InsightsContext, type InsightsHandler, type InsightsRequest } from "./insights.js";
import { BLEND_KINDS, INSIGHTS_KINDS, type BlendExtension, type BlendKind, type InsightsExtension, type InsightsKind } from "./manifest.js";
import {
  ActionError, actionAnswer, automationContext, type ActionRequest, type Automation, type AutomationAction,
  type AutomationTrigger,
} from "./automation.js";
import { SonaraClient } from "./client.js";
import { STORAGE_KEY, type Storage, type StorageCapability, type StorageProvider, type StorageProviderSpec } from "./storage.js";
import {
  StreamFailed, collect, handleStorage, isStoragePath, type RegisteredProvider, type RequestBody, type StorageResponse,
} from "./storage-server.js";

export { assetsFromFolder, readAsset } from "./assets.js";
export {
  AccessDenied, ChecksumMismatch, InvalidKey, InvalidRequest, NotSupported, ObjectArchived, ObjectNotFound, PreconditionFailed,
  ProviderUnavailable, QuotaExceeded, SizeMismatch, StorageError, TooLarge, storageRequestHeader, validateKey,
} from "./storage.js";
export type { ListPage, StorageObject, StorageProvider, StorageProviderSpec, StorageTestResult, StorageUsage } from "./storage.js";
export { StreamFailed, type RequestBody, type StorageResponse } from "./storage-server.js";

export const PREFIX = "/sonara/v1";
/** The largest request body read, in bytes. A table to write as a file (an Insights export, up to 5,000 rows) is larger. */
const MAX_BODY = 2_000_000;
const MAX_INSIGHTS_BODY = 20_000_000;
export const MAX_SKEW_S = 300;
export const ACTIVATION_HELP =
  "No module secret, so Sonara's activation is refused. Start the module with SONARA_MODULE_SECRET set to the secret in " +
  "the module's connection details in Sonara, or give Sonara this module's own secret (the Module secret field when " +
  "registering, or PUT /api/v1/modules/{id}/secret). For local development only, SONARA_INSECURE_ACTIVATION=1 accepts " +
  "the first activation unsigned.";

const flag = (value: string | undefined): boolean => ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());

export function sign(secret: string, timestamp: string, method: string, path: string, body: Uint8Array | string): string {
  const mac = createHmac("sha256", secret);
  mac.update(`${timestamp}.${method.toUpperCase()}.${path}.`);
  mac.update(typeof body === "string" ? Buffer.from(body) : body);
  return `sha256=${mac.digest("hex")}`;
}

/**
 * True when the request carries a valid, recent Sonara signature. `path` is the request path as received, query
 * string included (`/sonara/v1/ui/slots/facts?album_id=…`).
 */
export function verify(
  secret: string,
  headers: Record<string, string | string[] | undefined>,
  method: string,
  path: string,
  body: Uint8Array | string,
  now: number = Date.now() / 1000,
): boolean {
  const lower = lowerHeaders(headers);
  const timestamp = lower["x-sonara-timestamp"] ?? "";
  const signature = lower["x-sonara-signature"] ?? "";
  if (!/^\d+$/.test(timestamp) || !signature) return false;
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_S) return false;
  const expected = Buffer.from(sign(secret, timestamp, method, path, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The path and the query string (without its `?`). */
function splitPath(path: string): [string, string] {
  const at = path.indexOf("?");
  return at < 0 ? [path, ""] : [path.slice(0, at), path.slice(at + 1)];
}

function lowerHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) if (value !== undefined) out[key.toLowerCase()] = Array.isArray(value) ? value.join(",") : value;
  return out;
}

/** Throw from a handler to answer 404 (for provider lookups: "not found", not "unavailable"). */
export class NotFound extends Error {
  constructor(message = "not found") {
    super(message);
    this.name = "NotFound";
  }
}

export interface HookEvent {
  id: string;
  type: string;
  version: number;
  ts: string;
  user_id: string | null;
  payload: Record<string, unknown>;
}

export interface ModuleRequest {
  method: string;
  /** The route after `/sonara/v1`, without the query string (`/ui/slots/facts`). */
  path: string;
  /** The query string's parameters: a slot's context (`album_id`, `track_id`…), a marker request's `track_id`. */
  query: Record<string, string>;
  body: Record<string, unknown>;
  userId: string | null;
  headers: Record<string, string>;
}

/**
 * The MP3 clip of a recognition request, or undefined. Sonara sends `audio: { format: "mp3", data, duration_s }`
 * only to modules granted `recognition:audio`: about 15 seconds of a library track (`source: "library"`) or a
 * microphone recording (`source: "microphone"`).
 */
export function audioClip(request: Pick<ModuleRequest, "body">, maxBytes = 4_000_000): Uint8Array | undefined {
  const clip = request.body.audio as { format?: unknown; data?: unknown } | undefined;
  if (!clip || typeof clip !== "object" || clip.format !== "mp3" || typeof clip.data !== "string") return undefined;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clip.data)) return undefined;
  const bytes = new Uint8Array(Buffer.from(clip.data, "base64"));
  return bytes.length > 0 && bytes.length <= maxBytes ? bytes : undefined;
}

export interface ModuleResponse {
  status: number;
  body: unknown;
}

/** What `handleRaw()` answers: any body, with its headers (`Content-Type`). */
export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

const json = (status: number, body: unknown): RawResponse => ({
  status,
  headers: { "Content-Type": "application/json" },
  body: new TextEncoder().encode(JSON.stringify(body)),
});

type Awaitable<T> = T | Promise<T>;
export type Handler = (request: ModuleRequest) => Awaitable<unknown>;
/** Handles one workflow action call: returns its outputs (or `{ outputs, would }`), or throws `ActionError`. */
export type ActionHandler = (request: ActionRequest) => Awaitable<unknown>;

export interface ModuleOptions {
  secret?: string | null;
  apiKey?: string | null;
  apiUrl?: string | null;
  version?: string;
  /** Served at `GET /manifest.json` (unsigned), so administrators can register the module by its address. */
  manifest?: Record<string, unknown> | object;
  /** A folder of custom component files, served at `GET /sonara/v1/assets/<path>` by `handleRaw()` and `serve()`. */
  assetsDir?: string | null;
  /** Development only: accept the first activation unsigned when there is no secret (default: SONARA_INSECURE_ACTIVATION). */
  insecureActivation?: boolean;
}

export class Module {
  readonly id: string;
  secret: string | null;
  apiKey: string | null;
  apiUrl: string | null;
  version: string;
  manifest: object | undefined;
  assetsDir: string | null;
  insecureActivation: boolean;
  config: Record<string, unknown> = {};
  private explained = false;
  readonly state: Record<string, unknown> = {};
  private readonly hooks = new Map<string, ((event: HookEvent) => Awaitable<unknown>)[]>();
  private readonly pages = new Map<string, Handler>();
  private readonly actions = new Map<string, Handler>();
  private readonly operations = new Map<string, Handler>();
  private readonly automationActions = new Map<string, { spec: AutomationAction; handler: ActionHandler }>();
  private readonly automationTriggers = new Map<string, AutomationTrigger>();
  private readonly storage = new Map<string, RegisteredProvider>();
  private readonly blend = new Map<string, { spec: BlendExtension; handler: BlendHandler }>();
  private readonly insights = new Map<string, { spec: InsightsExtension; handler: InsightsHandler }>();
  private identify: Handler | null = null;
  private healthCheck: (() => Awaitable<Record<string, unknown>>) | null = null;
  private readonly activated: ((body: Record<string, unknown>) => Awaitable<unknown>)[] = [];
  private readonly configured: ((config: Record<string, unknown>) => Awaitable<unknown>)[] = [];

  constructor(id: string, options: ModuleOptions = {}) {
    const env = typeof process !== "undefined" ? process.env : {};
    this.id = id;
    this.secret = options.secret === undefined ? (env["SONARA_MODULE_SECRET"] ?? null) : options.secret;
    this.apiKey = options.apiKey === undefined ? (env["SONARA_API_KEY"] ?? null) : options.apiKey;
    this.apiUrl = options.apiUrl === undefined ? (env["SONARA_API_URL"] ?? null) : options.apiUrl;
    this.version = options.version ?? "1.0.0";
    this.manifest = options.manifest;
    this.assetsDir = options.assetsDir ?? null;
    this.insecureActivation = options.insecureActivation ?? flag(env["SONARA_INSECURE_ACTIVATION"]);
  }

  /** Say once, in the log, why activation is refused and how to fix it. */
  private explain(): void {
    if (this.explained) return;
    this.explained = true;
    console.warn(JSON.stringify({ level: "warning", message: ACTIVATION_HELP }));
  }

  // --- registration ----------------------------------------------------------------------------------------
  on(eventType: string, fn: (event: HookEvent) => Awaitable<unknown>): this {
    this.hooks.set(eventType, [...(this.hooks.get(eventType) ?? []), fn]);
    return this;
  }

  ui(source: string, fn: Handler): this {
    this.pages.set(source, fn);
    return this;
  }

  action(name: string, fn: Handler): this {
    this.actions.set(name, fn);
    return this;
  }

  /**
   * `search_tracks`, `get_track`, `get_playlist`, `get_recommendations`, `get_music_videos`… (see MODULES.md).
   * `get_music_videos` (provider capability `music_videos`) gets `{ track: { title, artists, album, duration_ms, isrc,
   * musicbrainz_recording_id }, limit }` and answers `{ videos: [{ url, title, channel?, duration_ms?, official?, kind?,
   * confidence? }] }`: YouTube, Vimeo or Dailymotion addresses only. Sonara scores them like its own matches (never
   * above `confidence`) and suggests them for review.
   */
  provider(operation: string, fn: Handler): this {
    this.operations.set(operation, fn);
    return this;
  }

  /**
   * Declare a workflow action (`module.<module id>.<id>` in Sonara Flow) and handle its calls. `dry_run: true`
   * promises the handler changes nothing when `request.dryRun` is set (test runs); without it Sonara skips the action
   * in test runs. `automationManifest()` lists the declarations.
   */
  automationAction(id: string, spec: Omit<AutomationAction, "id">, handler: ActionHandler): this {
    this.automationActions.set(id, { spec: { id, description: "", fields: [], produces: [], destructive: false, idempotent: false, dry_run: false, ...spec }, handler });
    return this;
  }

  /** Declare a workflow trigger (`trigger.module.<module id>.<id>`); `fire()` fires it. */
  automationTrigger(id: string, spec: Omit<AutomationTrigger, "id">): this {
    this.automationTriggers.set(id, { id, description: "", produces: [], ...spec });
    return this;
  }

  /** The manifest's `automation` section (needs the permissions `automation:triggers` and `automation:actions`). */
  automationManifest(): Required<Automation> {
    return { triggers: [...this.automationTriggers.values()], actions: [...this.automationActions.values()].map((a) => a.spec) };
  }

  /** Fire one of this module's workflow triggers (after activation). Pass `executionId` when an action call caused it. */
  fire(trigger: string, payload: Record<string, unknown> = {}, options: { userId?: string; executionId?: string | null } = {}): Promise<Record<string, unknown>> {
    return this.client().fireTrigger(trigger, payload, options);
  }

  /**
   * Register a storage adapter (`storage.providers` in the manifest; flavor `<module id>:<key>` in Sonara). The
   * provider implements `list`, `head` and `read`, and optionally `test`, `write`, `copy`, `delete` and `usage`
   * (see `storage.ts`). `config_schema` is the location's settings form (`secret: true` marks credentials); Sonara
   * sends the values with every call. `capabilities` default to what the provider implements, but never
   * `server_side_copy`: declare it only when `copy` runs inside the storage service. `max_object_mb` refuses larger
   * uploads (0: no limit).
   */
  storageProvider(key: string, spec: Omit<StorageProviderSpec, "key" | "capabilities"> & { capabilities?: StorageCapability[] }, provider: StorageProvider): this {
    if (!STORAGE_KEY.test(key)) throw new Error(`storage provider key '${key}': 2-32 lower-case letters, digits and _`);
    const missing = (["list", "head", "read"] as const).filter((m) => typeof provider[m] !== "function");
    if (missing.length) throw new TypeError(`storage provider '${key}' needs ${missing.join(", ")}`);
    const implemented: StorageCapability[] = ["list", "head", "read", "range_read"];
    for (const name of ["write", "delete", "usage"] as const) if (typeof provider[name] === "function") implemented.push(name);
    const full: StorageProviderSpec = {
      key, name: spec.name, description: spec.description ?? "", config_schema: { ...(spec.config_schema ?? {}) },
      capabilities: [...(spec.capabilities ?? implemented)], max_object_mb: spec.max_object_mb ?? 0,
    };
    this.storage.set(key, { spec: full, provider });
    return this;
  }

  /** The manifest's `storage` section (needs the `storage:adapter` permission and the `storage_integration` capability). */
  storageManifest(): Storage {
    return { providers: [...this.storage.values()].map((r) => ({ ...r.spec })) };
  }

  /**
   * Serve a storage call with streamed bodies: `body` is bytes, a string, or an (async) iterable of chunks such as
   * Node's `IncomingMessage`; the answer's `body` is an async iterable (call `close()` when done). If iterating it
   * throws `StreamFailed`, close the connection: the client sees a short answer.
   */
  handleStorage(method: string, path: string, headers: Record<string, string | string[] | undefined>, body: RequestBody): Promise<StorageResponse> {
    const verifier = (m: string, p: string, signed: Uint8Array) => this.secret !== null && verify(this.secret, headers, m, p, signed);
    return handleStorage(this.storage, verifier, method, path, headers, body);
  }

  /**
   * Declare a Blend extension (the manifest's `blend_extensions`, permission `blend:extend`) and answer Sonara's calls
   * to it: `POST /sonara/v1/blend/<key>/<operation>`, the operation following from `kind` (`BLEND_KINDS`). `fields` is
   * the form a Blend's owner fills in (like `config_schema`, never secret; a `taste_profile` has none), and Sonara
   * waits `timeout_ms` (500-10,000, 5,000 by default). The handler gets the request as Sonara sent it and a context
   * with `userId` (the person a `taste_profile` is about); an `artwork` handler may return the PNG's bytes. An answer
   * Sonara would refuse is logged here with the reasons (`blendAnswerProblems()`) and sent anyway: Sonara drops it and
   * does without the extension.
   */
  blendExtension<K extends BlendKind>(key: string, spec: Omit<BlendExtension, "key" | "kind"> & { kind: K }, handler: BlendHandler<K>): this {
    this.blend.set(key, { spec: blendExtensionSpec(key, spec), handler: handler as unknown as BlendHandler });
    return this;
  }

  /** The manifest's `blend_extensions` section (needs the `blend:extend` permission and Sonara 1.14.0 or later). */
  blendManifest(): BlendExtension[] {
    return [...this.blend.values()].map(({ spec }) => ({ ...spec, ...(spec.fields ? { fields: { ...spec.fields } } : {}) }));
  }

  /**
   * Declare an Insights extension (the manifest's `insights_extensions`, permission `insights:extend`) and answer Sonara's
   * calls to it: `POST /sonara/v1/insights/<key>/<operation>`, the operation following from `kind` (`INSIGHTS_KINDS`). The
   * spec is the manifest's entry (`InsightsExtension`); one Sonara would refuse throws. The handler gets the request as
   * Sonara sent it and a context with `userId` (the person a personal extension or a file is for); an `export` handler may
   * return the file's text or bytes. An answer Sonara would refuse is logged here with the reasons
   * (`insightsAnswerProblems()`) and sent anyway: Sonara drops it and keeps what it knew.
   */
  insightsExtension<K extends InsightsKind>(key: string, spec: Omit<InsightsExtension, "key" | "kind"> & { kind: K }, handler: InsightsHandler<K>): this {
    this.insights.set(key, { spec: insightsExtensionSpec(key, spec), handler: handler as unknown as InsightsHandler });
    return this;
  }

  /** The manifest's `insights_extensions` section (needs the `insights:extend` permission, `statistics:read` or `library:read`
   * for what the extensions are sent, and Sonara 1.15.0 or later). */
  insightsManifest(): InsightsExtension[] {
    return [...this.insights.values()].map(({ spec }) => ({
      ...spec, ...(spec.inputs ? { inputs: [...spec.inputs] } : {}), ...(spec.fields ? { fields: { ...spec.fields } } : {}),
    }));
  }

  recognize(fn: Handler): this {
    this.identify = fn;
    return this;
  }

  health(fn: () => Awaitable<Record<string, unknown>>): this {
    this.healthCheck = fn;
    return this;
  }

  /** Called with the activation body (`secret`, `api_key`, `config`, `granted`…). */
  onActivate(fn: (body: Record<string, unknown>) => Awaitable<unknown>): this {
    this.activated.push(fn);
    return this;
  }

  /** Called with the new configuration after an administrator saves the module's settings. */
  onConfigure(fn: (config: Record<string, unknown>) => Awaitable<unknown>): this {
    this.configured.push(fn);
    return this;
  }

  /** A client with this module's service key (after activation). */
  client(): SonaraClient {
    if (!this.apiKey || !this.apiUrl) throw new Error("not activated yet: no API key or API URL");
    return new SonaraClient(this.apiUrl, { apiKey: this.apiKey });
  }

  // --- the protocol ----------------------------------------------------------------------------------------
  /** Process one HTTP request from Sonara. `path` is the request path as received, with its query string: the signature covers it. */
  async handle(method: string, path: string, headers: Record<string, string | string[] | undefined>, body: Uint8Array | string): Promise<ModuleResponse> {
    method = method.toUpperCase();
    const [target, search] = splitPath(path);
    if (target === "/manifest.json" && method === "GET" && this.manifest) return { status: 200, body: this.manifest };
    if (!target.startsWith(PREFIX)) return { status: 404, body: { error: "not found" } };
    if (isStoragePath(target)) {
      const answer = await this.handleStorage(method, path, headers, body);
      if (answer.headers["Content-Type"] !== "application/json") {
        await answer.close?.();
        return { status: 400, body: { error: "a binary answer: use handleRaw() or handleStorage()" } };
      }
      return { status: answer.status, body: JSON.parse(Buffer.from(await collect(answer)).toString("utf8")) };
    }
    const route = target.slice(PREFIX.length);
    const firstActivation = route === "/activate" && this.secret === null;
    if (firstActivation && !this.insecureActivation) {
      this.explain();
      return { status: 401, body: { error: "no module secret: set SONARA_MODULE_SECRET (see the module's connection details)" } };
    }
    if (firstActivation) {
      console.warn(JSON.stringify({ level: "warning", message: "accepting an unsigned activation (insecureActivation is on: for development only)" }));
    } else if (this.secret === null || !verify(this.secret, headers, method, path, body)) {
      return { status: 401, body: { error: "bad signature" } };
    }
    let data: unknown = {};
    const raw = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        return { status: 400, body: { error: "not JSON" } };
      }
    }
    const lower = lowerHeaders(headers);
    const request: ModuleRequest = {
      method,
      path: route,
      query: Object.fromEntries(new URLSearchParams(search)),
      body: data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {},
      userId: lower["x-sonara-user"] ?? null,
      headers: lower,
    };
    try {
      return await this.route(request);
    } catch (error) {
      if (error instanceof NotFound) return { status: 404, body: { error: error.message } };
      // A handler failed: Sonara records it (and retries hooks).
      console.error(JSON.stringify({ level: "error", message: "module handler failed", path: route, error: String(error) }));
      return { status: 500, body: { error: String(error instanceof Error ? error.message : error).slice(0, 300) } };
    }
  }

  /**
   * Like `handle()`, for any HTTP server: the status, headers and body bytes. It also answers
   * `GET /sonara/v1/assets/<path>` (signed) with the bytes of that file in `assetsDir`: Sonara downloads custom
   * component files this way when the manifest's `assets` has no `base_url`.
   */
  async handleRaw(method: string, path: string, headers: Record<string, string | string[] | undefined>, body: Uint8Array | string): Promise<RawResponse> {
    const [target] = splitPath(path);
    const prefix = `${PREFIX}/assets/`;
    if (isStoragePath(target)) {
      const answer = await this.handleStorage(method, path, headers, body);
      try {
        return { status: answer.status, headers: answer.headers, body: await collect(answer) };
      } catch (error) {
        if (error instanceof StreamFailed) return json(503, { error: "unavailable", message: "The storage service stopped answering." });
        throw error;
      }
    }
    if (this.assetsDir !== null && method.toUpperCase() === "GET" && target.startsWith(prefix)) {
      if (this.secret === null || !verify(this.secret, headers, method, path, body)) return json(401, { error: "bad signature" });
      const file = await readAsset(this.assetsDir, target.slice(prefix.length));
      return file ? { status: 200, headers: { "Content-Type": file.contentType }, body: file.body } : json(404, { error: "no such file" });
    }
    const { status, body: data } = await this.handle(method, path, headers, body);
    return json(status, data);
  }

  private async route(request: ModuleRequest): Promise<ModuleResponse> {
    const { path: route, body, method } = request;
    if (route === "/activate" && method === "POST") {
      this.secret = (body["secret"] as string | undefined) ?? this.secret;
      this.apiKey = (body["api_key"] as string | undefined) ?? this.apiKey;
      this.apiUrl = (body["api_url"] as string | undefined) ?? this.apiUrl;
      this.config = { ...((body["config"] as Record<string, unknown> | undefined) ?? {}) };
      for (const fn of this.activated) await fn(body);
      return { status: 200, body: {} };
    }
    if (route === "/configure" && method === "POST") {
      this.config = { ...((body["config"] as Record<string, unknown> | undefined) ?? {}) };
      for (const fn of this.configured) await fn(this.config);
      return { status: 200, body: {} };
    }
    if (route === "/deactivate" || route === "/uninstall") return { status: 200, body: {} };
    if (route === "/health") {
      const report = this.healthCheck ? await this.healthCheck() : { status: "ok" };
      return { status: 200, body: { version: this.version, ...report } };
    }
    if (route === "/hooks" && method === "POST") {
      const event: HookEvent = {
        id: String(body["id"]),
        type: String(body["type"]),
        version: Number(body["version"] ?? 1),
        ts: String(body["ts"]),
        user_id: (body["user_id"] as string | null | undefined) ?? null,
        payload: (body["payload"] as Record<string, unknown> | undefined) ?? {},
      };
      for (const fn of [...(this.hooks.get(event.type) ?? []), ...(this.hooks.get("*") ?? [])]) await fn(event);
      return { status: 200, body: { ok: true } };
    }
    if (route.startsWith("/ui/") && method === "GET") {
      const handler = this.pages.get(route.slice(3));
      return handler ? { status: 200, body: await handler(request) } : { status: 404, body: { error: "no such page" } };
    }
    if (route.startsWith("/actions/") && method === "POST") {
      const handler = this.actions.get(route.slice("/actions/".length));
      if (!handler) return { status: 404, body: { error: "no such action" } };
      const result = await handler(request);
      return { status: 200, body: result && typeof result === "object" ? result : { message: String(result ?? "Done.") } };
    }
    if (route.startsWith("/provider/") && method === "POST") {
      const handler = this.operations.get(route.slice("/provider/".length));
      return handler ? { status: 200, body: await handler(request) } : { status: 404, body: { error: "not supported" } };
    }
    if (route.startsWith("/automation/actions/") && method === "POST") return this.automation(request, route.slice("/automation/actions/".length));
    if (route.startsWith("/blend/") && method === "POST") return this.blendCall(request, route.slice("/blend/".length));
    if (route.startsWith("/insights/") && method === "POST") return this.insightsCall(request, route.slice("/insights/".length));
    if (route === "/recognition/identify" && method === "POST") {
      return this.identify ? { status: 200, body: await this.identify(request) } : { status: 404, body: { error: "not supported" } };
    }
    return { status: 404, body: { error: "not found" } };
  }

  private async automation(request: ModuleRequest, id: string): Promise<ModuleResponse> {
    const found = this.automationActions.get(id);
    if (!found) return { status: 404, body: { error: { code: "unknown_action", message: `No action '${id}'.`, retry: false } } };
    const context = automationContext(request.body["context"]);
    const config = request.body["config"];
    const call: ActionRequest = {
      action: id, config: config && typeof config === "object" && !Array.isArray(config) ? { ...(config as Record<string, unknown>) } : {},
      context, dryRun: context.dry_run, test: context.test, executionId: context.execution_id, userId: context.user_id,
      headers: request.headers,
    };
    // Sonara skips actions without dry-run support in test runs; never run them in one.
    if (call.dryRun && !found.spec.dry_run) return { status: 200, body: { outputs: {}, would: `Run ${found.spec.label} (it doesn't support test runs)` } };
    try {
      return { status: 200, body: actionAnswer(await found.handler(call)) };
    } catch (error) {
      if (error instanceof ActionError) return { status: 200, body: error.toJSON() };
      throw error;
    }
  }

  private async blendCall(request: ModuleRequest, rest: string): Promise<ModuleResponse> {
    const at = rest.indexOf("/");
    const [key, operation] = at < 0 ? [rest, ""] : [rest.slice(0, at), rest.slice(at + 1)];
    const found = this.blend.get(key);
    if (!found) return { status: 404, body: { error: "no such Blend extension" } };
    const kind = found.spec.kind;
    if (operation !== BLEND_KINDS[kind]) return { status: 404, body: { error: "not supported" } };
    const context: BlendContext = { key, kind, userId: request.userId, headers: request.headers };
    const result = await found.handler(request.body as unknown as BlendRequest, context);
    const answer = result instanceof Uint8Array && kind === "artwork" ? pngAnswer(result) : (result ?? {});
    const problems = blendAnswerProblems({ ...request.body, kind }, answer);
    if (problems.length)
      console.warn(JSON.stringify({ level: "warning", message: `Sonara will drop this answer of Blend extension ${key}`, problems: problems.slice(0, 5) }));
    return { status: 200, body: answer };
  }

  private async insightsCall(request: ModuleRequest, rest: string): Promise<ModuleResponse> {
    const at = rest.indexOf("/");
    const [key, operation] = at < 0 ? [rest, ""] : [rest.slice(0, at), rest.slice(at + 1)];
    const found = this.insights.get(key);
    if (!found) return { status: 404, body: { error: "no such Insights extension" } };
    const kind = found.spec.kind;
    if (operation !== INSIGHTS_KINDS[kind]) return { status: 404, body: { error: "not supported" } };
    const context: InsightsContext = { key, kind, userId: request.userId, headers: request.headers };
    const result = await found.handler(request.body as unknown as InsightsRequest, context);
    const file = typeof result === "string" || result instanceof Uint8Array;
    const answer = file && kind === "export" ? fileAnswer(result) : (result ?? {});
    // null: the names of labels may have been sent with an earlier call
    const problems = insightsAnswerProblems({ ...request.body, kind }, answer, found.spec, null);
    if (problems.length)
      console.warn(JSON.stringify({ level: "warning", message: `Sonara will drop this answer of Insights extension ${key}`, problems: problems.slice(0, 5) }));
    return { status: 200, body: answer };
  }

  /** Run a small HTTP server (Node's `http` module). */
  serve(port = 8080, host = "0.0.0.0"): Server {
    if (this.secret === null && !this.insecureActivation) this.explain();
    // a large header limit: an upload's X-Sonara-Storage-Request carries the location's settings
    const server = createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
      if (isStoragePath(req.url ?? "/")) {
        void this.streamStorage(req, res);
        return;
      }
      const chunks: Buffer[] = [];
      const limit = (req.url ?? "/").startsWith(`${PREFIX}/insights/`) ? MAX_INSIGHTS_BODY : MAX_BODY;
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
      });
      req.on("end", () => {
        this.handleRaw(req.method ?? "GET", req.url ?? "/", req.headers, Buffer.concat(chunks)).then(({ status, headers, body }) => {
          res.writeHead(status, { ...headers, "Content-Length": body.byteLength });
          res.end(body);
        });
      });
    });
    server.listen(port, host);
    return server;
  }

  /** Storage calls: the body is read as the provider consumes it, the answer sent as it's read. */
  private async streamStorage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let answer: StorageResponse | undefined;
    try {
      answer = await this.handleStorage(req.method ?? "POST", req.url ?? "/", req.headers, req);
      res.writeHead(answer.status, answer.headers);
      for await (const chunk of answer.body) if (!res.write(chunk)) await once(res, "drain");
      res.end();
    } catch (error) {
      console.error(JSON.stringify({ level: "warning", message: "storage answer cut short", path: (req.url ?? "").split("?", 1)[0], reason: String(error instanceof Error ? error.message : error).slice(0, 200) }));
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json", Connection: "close" });
        res.end(JSON.stringify({ error: "error", message: "The storage call failed." }));
      } else res.destroy();
    } finally {
      await answer?.close?.();
    }
  }
}
