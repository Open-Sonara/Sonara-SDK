/**
 * Serving storage adapter calls (Node): signatures, ranged reads, verified uploads and errors. `Module` uses it for
 * `storageProvider()`; see `storage.ts` for the protocol.
 */

import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once as eventOnce } from "node:events";
import { Readable } from "node:stream";

import {
  InvalidRequest, NotSupported, STORAGE_ERRORS, STORAGE_LIMITS, STORAGE_OPERATIONS, STORAGE_REQUEST_HEADER, SizeMismatch,
  ChecksumMismatch, StorageError, TooLarge, decodeStorageRequest, objectJson, parseSha256, validateKey,
  type ListPage, type StorageErrorCode, type StorageObject, type StorageProvider, type StorageProviderSpec,
  type StorageTestResult,
} from "./storage.js";

export const STORAGE_CHUNK = 1024 * 1024;
export const SPOOL_MEMORY = 8 * 1024 * 1024;
const MAX_JSON_REQUEST = 2_000_000;
const STORAGE_PREFIX = "/sonara/v1/storage/";

type Config = Record<string, unknown>;
export type RequestBody = Uint8Array | string | Iterable<Uint8Array> | AsyncIterable<Uint8Array> | null | undefined;

/** A storage answer: the body is streamed; call `close()` when done with it. */
export interface StorageResponse {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  close?: () => Promise<void> | void;
}

/** The provider failed after the answer started; close the connection (the client sees it short). */
export class StreamFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamFailed";
  }
}

export interface RegisteredProvider {
  spec: StorageProviderSpec;
  provider: StorageProvider;
}

export const isStoragePath = (path: string): boolean => path.split("?", 1)[0]!.startsWith(STORAGE_PREFIX);

async function* once(data: Uint8Array): AsyncGenerator<Uint8Array> {
  if (data.length) yield data;
}

function jsonResponse(status: number, data: unknown): StorageResponse {
  const raw = new TextEncoder().encode(JSON.stringify(data));
  return { status, headers: { "Content-Type": "application/json", "Content-Length": String(raw.length) }, body: once(raw) };
}

export function storageError(code: StorageErrorCode, message: string): StorageResponse {
  return jsonResponse(STORAGE_ERRORS[code] ?? 500, { error: code, message });
}

/** Collect a streamed answer (for `handle()` and `handleRaw()`). */
export async function collect(response: StorageResponse): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  try {
    for await (const chunk of response.body) parts.push(chunk);
  } finally {
    await response.close?.();
  }
  return Buffer.concat(parts);
}

async function* chunksOf(body: RequestBody): AsyncGenerator<Uint8Array> {
  if (body === null || body === undefined) return;
  if (typeof body === "string") {
    if (body) yield Buffer.from(body);
    return;
  }
  if (body instanceof Uint8Array) {
    if (body.length) yield body;
    return;
  }
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    if (bytes.length) yield bytes;
  }
}

async function readAll(body: RequestBody): Promise<Uint8Array> {
  if (body instanceof Uint8Array) {
    if (body.length > MAX_JSON_REQUEST) throw new TooLarge("The request is too large.");
    return body;
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunksOf(body)) {
    size += chunk.length;
    if (size > MAX_JSON_REQUEST) throw new TooLarge("The request is too large.");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

function parseJson(raw: Uint8Array): Record<string, unknown> {
  if (!raw.length) return {};
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    throw new InvalidRequest("The request isn't JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new InvalidRequest("The request isn't a JSON object.");
  return data as Record<string, unknown>;
}

// --- errors and secrets ----------------------------------------------------------------------------------------
const NETWORK_CODES = new Set(["ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "EPIPE"]);

function mapped(error: unknown): StorageError | null {
  if (error instanceof StorageError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOENT") return new StorageError("not_found", "The object doesn't exist.");
  if (code === "EACCES" || code === "EPERM") return new StorageError("access_denied", "The storage service refused access. Check the credentials and permissions.");
  if (typeof code === "string" && NETWORK_CODES.has(code)) return new StorageError("unavailable", "The storage service can't be reached right now.");
  return null;
}

const HINTS = ["password", "secret", "token", "key", "passphrase", "credential", "sas"];

/** Secret values of the configuration: fields marked secret, and fields whose names say they are. */
export function secretValues(spec: StorageProviderSpec, config: Config): string[] {
  const schema = (spec.config_schema ?? {}) as Record<string, { secret?: boolean } | undefined>;
  return Object.entries(config)
    .filter(([name, value]) => typeof value === "string" && value.length >= 4 && (schema[name]?.secret === true || HINTS.some((h) => name.toLowerCase().includes(h))))
    .map(([, value]) => value as string);
}

/** `text` with every secret (and its URL-encoded form) replaced by `***`. */
export function redact(text: string, secrets: readonly string[]): string {
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) {
    for (const form of new Set([secret, encodeURIComponent(secret), encodeURI(secret)])) if (form) text = text.split(form).join("***");
  }
  return text;
}

function failure(registered: RegisteredProvider, operation: string, config: Config, error: unknown): StorageResponse {
  const secrets = secretValues(registered.spec, config);
  const known = mapped(error);
  if (known) {
    const message = redact(known.message, secrets).slice(0, 500);
    return operation === "test" ? jsonResponse(200, { ok: false, detail: message, capabilities: {} }) : storageError(known.code, message);
  }
  // an unexpected failure: log and answer without a stack trace (stack traces can hold secrets)
  const name = error instanceof Error ? error.name : "Error";
  const detail = redact(`${name}: ${error instanceof Error ? error.message : String(error)}`, secrets).slice(0, 300);
  console.error(JSON.stringify({ level: "warning", message: "storage call failed", operation, error: detail }));
  return operation === "test" ? jsonResponse(200, { ok: false, detail, capabilities: {} }) : storageError("error", detail);
}

// --- the calls -------------------------------------------------------------------------------------------------
/**
 * Serve one storage call. `verify(method, path, signed)` checks the signature over `signed` (the body, or the
 * `X-Sonara-Storage-Request` value of an upload).
 */
export async function handleStorage(
  registry: Map<string, RegisteredProvider>,
  verify: (method: string, path: string, signed: Uint8Array) => boolean,
  method: string,
  path: string,
  headers: Record<string, string | string[] | undefined>,
  body: RequestBody,
): Promise<StorageResponse> {
  method = method.toUpperCase();
  const parts = path.split("?", 1)[0]!.slice("/sonara/v1".length).split("/");
  if (parts.length !== 4 || parts[1] !== "storage") return storageError("not_supported", "Unknown storage call.");
  const providerKey = parts[2]!;
  const operation = parts[3]!;
  if (!(STORAGE_OPERATIONS as readonly string[]).includes(operation)) return storageError("not_supported", `Unknown storage operation '${operation}'.`);
  const expected = operation === "objects" ? "PUT" : "POST";
  if (method !== expected) return storageError("method_not_allowed", `${operation} takes ${expected}.`);
  const lower: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined) lower[name.toLowerCase()] = Array.isArray(value) ? value.join(",") : value;
  let signed: Uint8Array;
  if (operation === "objects") signed = Buffer.from(lower[STORAGE_REQUEST_HEADER.toLowerCase()] ?? "");
  else {
    try {
      signed = await readAll(body);
    } catch (error) {
      const known = mapped(error) ?? new StorageError("invalid_request", "The request couldn't be read.");
      return storageError(known.code, known.message);
    }
  }
  if (!verify(method, path, signed)) return storageError("bad_signature", "The request isn't signed by Sonara (or it's older than five minutes).");
  const registered = registry.get(providerKey);
  // never 404: Sonara must not take a missing provider for a missing object
  if (!registered) return storageError("unavailable", `This module has no storage provider '${providerKey}'.`);
  let config: Config = {};
  try {
    const data = operation === "objects" ? decodeStorageRequest(Buffer.from(signed).toString("utf8")) : parseJson(signed);
    const raw = data["config"];
    config = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Config) : {};
    return await dispatch(registered, operation, data, config, lower, body);
  } catch (error) {
    return failure(registered, operation, config, error);
  }
}

function count(value: unknown, name: string, fallback: number | null): number | null {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new InvalidRequest(`${name} is a whole number of bytes, 0 or more.`);
  return value;
}

async function dispatch(registered: RegisteredProvider, operation: string, data: Record<string, unknown>, config: Config,
  headers: Record<string, string>, body: RequestBody): Promise<StorageResponse> {
  const { provider, spec } = registered;
  switch (operation) {
    case "test":
      return jsonResponse(200, await testAnswer(provider, config, validateKey(data["prefix"] ?? "", { prefix: true })));
    case "list": {
      const prefix = validateKey(data["prefix"] ?? "", { prefix: true });
      const cursor = data["cursor"];
      if (cursor !== undefined && cursor !== null && typeof cursor !== "string") throw new InvalidRequest("cursor is a string or null.");
      const limit = count(data["limit"], "limit", STORAGE_LIMITS.list) || STORAGE_LIMITS.list;
      const page: ListPage = await provider.list(config, prefix, (cursor as string | null | undefined) || null, Math.max(1, Math.min(limit, STORAGE_LIMITS.list)));
      return jsonResponse(200, { objects: (page.objects ?? []).map(objectJson), cursor: page.cursor || null });
    }
    case "head":
      return jsonResponse(200, objectJson(await provider.head(config, validateKey(data["key"]))));
    case "read":
      return read(provider, config, data);
    case "objects":
      return write(provider, spec, config, data, headers, body);
    case "copy": {
      const source = validateKey(data["source_key"]);
      const dest = validateKey(data["dest_key"]);
      if (!provider.copy) throw new NotSupported("This adapter can't copy objects.");
      const result = await provider.copy(config, source, dest);
      return jsonResponse(200, objectJson(result ?? (await provider.head(config, dest))));
    }
    case "delete": {
      const key = validateKey(data["key"]);
      if (!provider.delete) throw new NotSupported("This adapter can't delete objects.");
      await provider.delete(config, key);
      return jsonResponse(200, {});
    }
    default: {
      const usage = provider.usage ? await provider.usage(config) : null;
      if (!usage) throw new NotSupported("This adapter can't report its usage.");
      return jsonResponse(200, { used_bytes: Number(usage.used_bytes), object_count: usage.object_count ?? null });
    }
  }
}

async function testAnswer(provider: StorageProvider, config: Config, prefix: string): Promise<Record<string, unknown>> {
  if (!provider.test) {
    await provider.list(config, prefix, null, 1); // the default test: list one object
    return { ok: true, detail: "Listing works.", capabilities: { list: true } };
  }
  const result: StorageTestResult | boolean | void = await provider.test(config, prefix);
  if (result === undefined || result === true) return { ok: true, detail: "", capabilities: {} };
  if (result === false) return { ok: false, detail: "The test failed.", capabilities: {} };
  const found = result.capabilities ?? {};
  const capabilities = Array.isArray(found) ? Object.fromEntries(found.map((c) => [c, true])) : Object.fromEntries(Object.entries(found).map(([k, v]) => [k, Boolean(v)]));
  return { ok: Boolean(result.ok), detail: String(result.detail ?? ""), capabilities };
}

function etagHeader(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`;
}

async function* asAsync(value: unknown): AsyncGenerator<Uint8Array> {
  if (value instanceof Uint8Array) {
    yield value;
    return;
  }
  if (value && typeof value === "object" && Symbol.asyncIterator in value) {
    for await (const chunk of value as AsyncIterable<Uint8Array | string>) yield typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    return;
  }
  for (const chunk of value as Iterable<Uint8Array>) yield chunk;
}

function release(source: unknown): void {
  const destroy = (source as { destroy?: () => void } | null)?.destroy;
  if (typeof destroy === "function") {
    try {
      destroy.call(source);
    } catch {
      // already closed
    }
  }
}

async function read(provider: StorageProvider, config: Config, data: Record<string, unknown>): Promise<StorageResponse> {
  const key = validateKey(data["key"]);
  const start = count(data["start"], "start", 0) ?? 0;
  const end = count(data["end"], "end", null);
  const ranged = start > 0 || end !== null;
  const info = objectJson(await provider.head(config, key));
  const size = Number(info["size"] ?? 0);
  if (size === 0 && !ranged) return { status: 200, headers: { "Content-Type": "application/octet-stream", "Content-Length": "0", "Accept-Ranges": "bytes" }, body: once(new Uint8Array()) };
  if (start >= size || (end !== null && end < start)) {
    const answer = storageError("invalid_range", `The range starts past the end of the object (${size} bytes).`);
    answer.headers["Content-Range"] = `bytes */${size}`;
    return answer;
  }
  const last = end === null ? size - 1 : Math.min(end, size - 1);
  const length = last - start + 1;
  const source = await provider.read(config, key, start, last);
  const iterator = asAsync(source)[Symbol.asyncIterator]();
  let first: IteratorResult<Uint8Array>;
  try {
    first = await iterator.next(); // errors before the first byte still get their own status
  } catch (error) {
    release(source);
    throw error;
  }
  const headers: Record<string, string> = { "Content-Type": "application/octet-stream", "Content-Length": String(length), "Accept-Ranges": "bytes" };
  if (ranged) headers["Content-Range"] = `bytes ${start}-${last}/${size}`;
  if (info["etag"]) headers["ETag"] = etagHeader(String(info["etag"]));
  async function* stream(): AsyncGenerator<Uint8Array> {
    let sent = 0;
    try {
      let next = first;
      while (!next.done) {
        let chunk = next.value;
        if (sent + chunk.length > length) chunk = chunk.subarray(0, length - sent);
        if (chunk.length) {
          sent += chunk.length;
          yield chunk;
        }
        if (sent >= length) return;
        next = await iterator.next();
      }
    } catch (error) {
      throw new StreamFailed(`the read stopped after ${sent} of ${length} bytes: ${error instanceof Error ? error.name : "Error"}`);
    }
    if (sent < length) throw new StreamFailed(`the provider sent ${sent} of ${length} bytes`);
  }
  return {
    status: ranged ? 206 : 200,
    headers,
    body: stream(),
    close: async () => {
      try {
        await iterator.return?.(undefined);
      } catch {
        // ignore
      }
      release(source);
    },
  };
}

/** The upload, kept in memory up to 8 MiB and in a temporary file (mode 0600) beyond. */
class Spool {
  private parts: Uint8Array[] = [];
  private held = 0;
  private file: FileHandle | null = null;
  private path: string | null = null;
  private readonly streams: Readable[] = [];

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.path && this.held + chunk.length <= SPOOL_MEMORY) {
      this.parts.push(chunk);
      this.held += chunk.length;
      return;
    }
    if (!this.path) {
      this.path = join(tmpdir(), `sonara-upload-${randomBytes(12).toString("hex")}`);
      this.file = await open(this.path, "wx", 0o600);
      for (const part of this.parts) await this.file.write(part);
      this.parts = [];
    }
    await this.file!.write(chunk);
  }

  async finish(): Promise<void> {
    await this.file?.close();
    this.file = null;
  }

  stream(): Readable {
    const stream = this.path ? createReadStream(this.path, { highWaterMark: STORAGE_CHUNK }) : Readable.from(this.parts);
    this.streams.push(stream);
    return stream;
  }

  async dispose(): Promise<void> {
    await this.finish().catch(() => undefined);
    for (const stream of this.streams) {
      if (stream.closed) continue;
      const closed = eventOnce(stream, "close").catch(() => undefined);
      stream.destroy();
      await closed; // a file still open can't be removed on Windows
    }
    if (this.path) await rm(this.path, { force: true });
    this.parts = [];
  }
}

async function write(provider: StorageProvider, spec: StorageProviderSpec, config: Config, data: Record<string, unknown>,
  headers: Record<string, string>, body: RequestBody): Promise<StorageResponse> {
  const key = validateKey(data["key"]);
  const size = count(data["size"], "size", null);
  if (size === null) throw new InvalidRequest("size is required.");
  const expected = parseSha256(data["sha256"]);
  const limit = Number(spec.max_object_mb ?? 0);
  if (limit && size > limit * 1024 * 1024) throw new TooLarge(`The object is larger than ${limit} MB, the most this adapter accepts.`);
  const declared = headers["content-length"];
  if (declared !== undefined && declared.trim() !== String(size)) throw new SizeMismatch(`Content-Length isn't the declared size (${size} bytes); nothing was kept.`);
  if (!provider.write) throw new NotSupported("This adapter can't write objects.");
  const spool = new Spool();
  try {
    const digest = createHash("sha256");
    let received = 0;
    for await (const chunk of chunksOf(body)) {
      received += chunk.length;
      if (received > size) throw new SizeMismatch(`The upload is larger than the declared ${size} bytes; nothing was kept.`);
      digest.update(chunk);
      await spool.write(chunk);
    }
    await spool.finish();
    if (received !== size) throw new SizeMismatch(`Received ${received} of ${size} bytes; nothing was kept.`);
    if (digest.digest("hex") !== expected) throw new ChecksumMismatch();
    const result = await provider.write(config, key, spool.stream(), size, expected);
    return jsonResponse(200, objectJson((result as StorageObject | undefined) ?? (await provider.head(config, key))));
  } finally {
    await spool.dispose();
  }
}
