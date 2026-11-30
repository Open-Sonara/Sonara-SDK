/**
 * Storage adapters: Sonara stores, reads and streams media through a module (the manifest's `storage` section).
 * This file holds what works anywhere (constants, types, errors, the manifest check and the upload header); the
 * Node side that serves the calls is `module.storageProvider()` in `sonara-sdk/module`.
 *
 * ```ts
 * import { Module } from "sonara-sdk/module";
 * import { ObjectNotFound } from "sonara-sdk";
 *
 * const module = new Module("community.example.disk");
 * module.storageProvider("disk", { name: "Disk", config_schema: { root: { type: "string", title: "Folder" } },
 *   capabilities: ["list", "head", "read", "range_read", "write", "delete"] }, {
 *   list: async (config, prefix, cursor, limit) => ({ objects: [...], cursor: null }),
 *   head: async (config, key) => ({ key, size, last_modified, etag }), // or throw new ObjectNotFound()
 *   read: (config, key, start, end) => stream,                          // bytes start..end (end inclusive)
 *   write: async (config, key, stream, size, sha256) => object,         // stream: the verified upload
 *   delete: async (config, key) => {},
 * });
 * const manifest = { ...rest, capabilities: ["storage_integration"], permissions: ["storage:adapter"],
 *   storage: module.storageManifest() };
 * ```
 *
 * - **Calls.** Sonara signs every call like any other request and sends the location's settings with each one
 *   (`config`: the provider's `config_schema` fields, secrets included). Keys are full object keys under the
 *   adapter's root: the location's prefix is already part of them. JSON calls are `POST /sonara/v1/storage/<key>/<op>`
 *   for `test`, `list`, `head`, `copy`, `delete` and `usage`.
 * - **Reads.** `POST …/read` with `{ config, key, start, end }` (`end` inclusive, or null for the rest) answers the
 *   bytes: 200 for the whole object, 206 with `Content-Range` for a range, 416 past the end. The SDK asks the provider's
 *   `head` for the size first, so `read` always gets a concrete `end`.
 * - **Uploads.** `PUT …/objects`: the body is the object. `X-Sonara-Storage-Request` is
 *   `base64url(JSON { config, key, size, sha256 })`, and the signature covers `"<ts>.PUT.<path>.<that header value>"`
 *   instead of the body. The SDK keeps the upload in a temporary file (memory below 8 MiB) while hashing it, and calls
 *   `write` only when its size and SHA-256 match; otherwise it answers 400 and keeps nothing.
 * - **Errors.** Throw `ObjectNotFound` (404 `not_found`), `AccessDenied` (403 `access_denied`), `ProviderUnavailable`
 *   (503 `unavailable`) or the others below. Messages reach Sonara with every secret value of the configuration
 *   replaced by `***`; write them for administrators, without credentials.
 */

import { CONFIG_FIELDS, CONFIG_FIELD_TYPES, CONFIG_KEY, CONFIG_LIMITS, MAX_CONFIG_FIELDS, type ConfigField } from "./manifest.js";

export const STORAGE_PERMISSION = "storage:adapter";
export const STORAGE_CAPABILITY = "storage_integration";
/** Under `/sonara/v1`, called by Sonara. */
export const STORAGE_PATH = "/storage/{key}/{operation}";
export const STORAGE_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const STORAGE_PROVIDER_KEYS = ["key", "name", "description", "config_schema", "capabilities", "max_object_mb"] as const;
export const STORAGE_CAPABILITIES = ["list", "head", "read", "range_read", "write", "delete", "server_side_copy", "usage"] as const;
export const STORAGE_REQUIRED_CAPABILITIES = ["list", "head", "read"] as const;
export const STORAGE_LIMITS = { providers: 10, name: 80, description: 300, maxObjectMb: 10_000_000, list: 1000, keyBytes: 1024 } as const;
export const STORAGE_JSON_OPERATIONS = ["test", "list", "head", "copy", "delete", "usage"] as const;
export const STORAGE_OPERATIONS = [...STORAGE_JSON_OPERATIONS, "read", "objects"] as const;
export const STORAGE_REQUEST_HEADER = "X-Sonara-Storage-Request";
export const STORAGE_REQUEST_FIELDS = ["config", "key", "size", "sha256"] as const;
export const STORAGE_OBJECT_FIELDS = ["key", "size", "etag", "last_modified", "version"] as const;
/** Sonara refuses larger JSON answers. */
export const STORAGE_MAX_JSON_RESPONSE = 1_000_000;
/** Error code → HTTP status. Every error answer is `{ error: code, message }`. */
export const STORAGE_ERRORS = {
  invalid_request: 400, invalid_key: 400, checksum_mismatch: 400, size_mismatch: 400, bad_signature: 401,
  access_denied: 403, not_found: 404, method_not_allowed: 405, archived: 409, precondition_failed: 412, too_large: 413,
  invalid_range: 416, error: 500, not_supported: 501, unavailable: 503, quota_exceeded: 507,
} as const;

export type StorageCapability = (typeof STORAGE_CAPABILITIES)[number];
export type StorageErrorCode = keyof typeof STORAGE_ERRORS;
type Awaitable<T> = T | Promise<T>;
type Config = Record<string, unknown>;

// --- errors ----------------------------------------------------------------------------------------------------
/** A storage failure with a protocol error code. The message reaches Sonara (secrets redacted). */
export class StorageError extends Error {
  readonly code: StorageErrorCode;
  constructor(code: StorageErrorCode = "error", message = "The storage adapter failed.") {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }

  get status(): number {
    return STORAGE_ERRORS[this.code] ?? 500;
  }
}

const errorClass = (code: StorageErrorCode, name: string, fallback: string) =>
  class extends StorageError {
    constructor(message = fallback) {
      super(code, message);
      this.name = name;
    }
  };

export const InvalidRequest = errorClass("invalid_request", "InvalidRequest", "The request is invalid.");
export const InvalidKey = errorClass("invalid_key", "InvalidKey", "The object key isn't allowed.");
export const AccessDenied = errorClass("access_denied", "AccessDenied", "The storage service refused access. Check the credentials and permissions.");
export const ObjectNotFound = errorClass("not_found", "ObjectNotFound", "The object doesn't exist.");
export const ObjectArchived = errorClass("archived", "ObjectArchived", "The object is archived and must be restored before it can be read.");
export const PreconditionFailed = errorClass("precondition_failed", "PreconditionFailed", "The storage service refused the change.");
export const SizeMismatch = errorClass("size_mismatch", "SizeMismatch", "The upload's size doesn't match; nothing was kept.");
export const ChecksumMismatch = errorClass("checksum_mismatch", "ChecksumMismatch", "The upload's SHA-256 doesn't match; nothing was kept.");
export const TooLarge = errorClass("too_large", "TooLarge", "The object is larger than this adapter accepts.");
export const NotSupported = errorClass("not_supported", "NotSupported", "This adapter doesn't support that operation.");
export const ProviderUnavailable = errorClass("unavailable", "ProviderUnavailable", "The storage service can't be reached right now.");
export const QuotaExceeded = errorClass("quota_exceeded", "QuotaExceeded", "The storage service has no space left for this object.");

// --- values ----------------------------------------------------------------------------------------------------
/** One object. `etag` is opaque (Sonara never treats it as a checksum); `last_modified` is UTC. */
export interface StorageObject {
  key: string;
  size: number;
  last_modified?: Date | string | null;
  etag?: string | null;
  version?: string | null;
  storage_class?: string | null;
  archived?: boolean;
  content_type?: string | null;
}

/** A page of `list`: up to `limit` objects and the cursor for the next page (null at the end). */
export interface ListPage {
  objects: StorageObject[];
  cursor?: string | null;
}

export interface StorageUsage {
  used_bytes: number;
  object_count?: number | null;
}

/** What `test` found: `capabilities` are the ones it checked (`{ write: true, usage: false }`, or a list of them). */
export interface StorageTestResult {
  ok: boolean;
  detail?: string;
  capabilities?: Record<string, boolean> | string[];
}

/** Bytes as a provider's `read` may answer them. Node `Readable` streams are async iterables. */
export type StorageBytes = Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/**
 * What `module.storageProvider()` needs: `list`, `head` and `read`. `test`, `write`, `copy`, `delete` and `usage`
 * are optional (missing ones answer `not_supported`; `test` defaults to a list). `write` gets the verified upload as
 * an async iterable of chunks (a Node `Readable`) and its SHA-256 in lower-case hex.
 */
export interface StorageProvider {
  test?(config: Config, prefix: string): Awaitable<StorageTestResult | boolean | void>;
  list(config: Config, prefix: string, cursor: string | null, limit: number): Awaitable<ListPage>;
  head(config: Config, key: string): Awaitable<StorageObject>;
  read(config: Config, key: string, start: number, end: number): Awaitable<StorageBytes>;
  write?(config: Config, key: string, stream: AsyncIterable<Uint8Array>, size: number, sha256: string): Awaitable<StorageObject | void>;
  copy?(config: Config, sourceKey: string, destKey: string): Awaitable<StorageObject | void>;
  delete?(config: Config, key: string): Awaitable<void>;
  usage?(config: Config): Awaitable<StorageUsage | null>;
}

/** One entry of the manifest's `storage.providers`. */
export interface StorageProviderSpec {
  key: string;
  name: string;
  description?: string;
  /** The location's settings form; `secret: true` marks credentials. Sonara sends the values with every call. */
  config_schema?: Record<string, ConfigField>;
  capabilities: StorageCapability[];
  /** Larger uploads are refused (0: no limit). */
  max_object_mb?: number;
}

export interface Storage {
  providers: StorageProviderSpec[];
}

/** A timestamp as Sonara reads it: ISO 8601 in UTC (`2026-11-30T01:02:03Z`). */
export function isoTime(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  return value.toISOString().replace(/\.000Z$/, "Z");
}

/** The JSON Sonara receives for an object. */
export function objectJson(object: StorageObject): Record<string, unknown> {
  if (!object || typeof object !== "object" || typeof object.key !== "string") throw new TypeError("a storage provider must return an object with key and size");
  const out: Record<string, unknown> = {
    key: object.key, size: Number(object.size), etag: object.etag ?? null, last_modified: isoTime(object.last_modified), version: object.version ?? null,
  };
  if (object.storage_class) out["storage_class"] = object.storage_class;
  if (object.archived) out["archived"] = true;
  if (object.content_type) out["content_type"] = object.content_type;
  return out;
}

// --- keys ------------------------------------------------------------------------------------------------------
/**
 * A safe object key (or list prefix with `prefix: true`): relative POSIX, no `.` or `..` segments, no empty segments,
 * no leading `/`, no control characters, at most 1024 bytes. Throws `InvalidKey`.
 */
export function validateKey(key: unknown, options: { prefix?: boolean } = {}): string {
  if (typeof key !== "string" || (!key && !options.prefix)) throw new InvalidKey("The object key is missing.");
  if (new TextEncoder().encode(key).length > STORAGE_LIMITS.keyBytes) throw new InvalidKey("The object key is longer than 1024 bytes.");
  if (key.startsWith("/") || /[\u0000-\u001f\u007f]/.test(key)) throw new InvalidKey("The object key must be a relative path without control characters.");
  if (!key) return key;
  const segments = key.split("/");
  if (options.prefix && segments[segments.length - 1] === "") segments.pop();
  if (segments.some((s) => s === "" || s === "." || s === "..")) throw new InvalidKey("The object key can't have empty, . or .. segments.");
  return key;
}

// --- the upload header -----------------------------------------------------------------------------------------
function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(text: string): Uint8Array {
  const normal = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normal + "=".repeat((4 - (normal.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** The `X-Sonara-Storage-Request` value of an upload (`sha256` in lower-case hex). */
export function storageRequestHeader(config: Config, key: string, size: number, sha256: string): string {
  return base64url(new TextEncoder().encode(JSON.stringify({ config, key, size, sha256 })));
}

/** The JSON of an `X-Sonara-Storage-Request` value (base64url, padding optional). Throws `InvalidRequest`. */
export function decodeStorageRequest(value: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64(value.trim())));
  } catch {
    throw new InvalidRequest(`${STORAGE_REQUEST_HEADER} isn't base64url-encoded JSON.`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new InvalidRequest(`${STORAGE_REQUEST_HEADER} isn't a JSON object.`);
  return data as Record<string, unknown>;
}

/** A SHA-256 as lower-case hex, from hex (canonical) or base64. Throws `InvalidRequest`. */
export function parseSha256(value: unknown): string {
  if (typeof value === "string" && /^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  if (typeof value === "string" && (value.length === 43 || value.length === 44) && /^[A-Za-z0-9+/_-]+=?$/.test(value)) {
    try {
      const raw = fromBase64(value);
      if (raw.length === 32) return Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      // not base64 either
    }
  }
  throw new InvalidRequest("sha256 is the object's SHA-256 in lower-case hex.");
}

// --- the manifest ----------------------------------------------------------------------------------------------
const has = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function fieldProblems(where: string, field: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(field)) if (!has(CONFIG_FIELDS, name)) problems.push(`${where}: unknown field ${name}`);
  if (!has(CONFIG_FIELD_TYPES, field["type"])) problems.push(`${where}.type: one of ${CONFIG_FIELD_TYPES.join(", ")}`);
  const title = field["title"];
  if (typeof title !== "string" || title.trim().length < 1 || title.trim().length > CONFIG_LIMITS.title) problems.push(`${where}.title: 1-${CONFIG_LIMITS.title} characters`);
  const description = field["description"];
  if (description !== undefined && description !== null && (typeof description !== "string" || description.trim().length > CONFIG_LIMITS.description))
    problems.push(`${where}.description: at most ${CONFIG_LIMITS.description} characters`);
  const choices = field["enum"];
  if (choices !== undefined && choices !== null && (!Array.isArray(choices) || choices.length > CONFIG_LIMITS.enum || !choices.every((c) => typeof c === "string" || isNumber(c))))
    problems.push(`${where}.enum: a list of at most ${CONFIG_LIMITS.enum} texts or numbers`);
  for (const bound of ["minimum", "maximum"] as const)
    if (field[bound] !== undefined && field[bound] !== null && !isNumber(field[bound])) problems.push(`${where}.${bound}: a number`);
  const maxLength = field["max_length"];
  if (maxLength !== undefined && maxLength !== null && (!isNumber(maxLength) || !Number.isInteger(maxLength) || maxLength < CONFIG_LIMITS.maxLength.minimum || maxLength > CONFIG_LIMITS.maxLength.maximum))
    problems.push(`${where}.max_length: ${CONFIG_LIMITS.maxLength.minimum}-${CONFIG_LIMITS.maxLength.maximum}`);
  const pattern = field["pattern"];
  if (pattern !== undefined && pattern !== null && (typeof pattern !== "string" || pattern.trim().length > CONFIG_LIMITS.pattern))
    problems.push(`${where}.pattern: at most ${CONFIG_LIMITS.pattern} characters`);
  for (const flag of ["secret", "required"] as const) if (flag in field && typeof field[flag] !== "boolean") problems.push(`${where}.${flag}: true or false`);
  return problems;
}

function providerProblems(where: string, provider: Record<string, unknown>): string[] {
  const problems = Object.keys(provider).filter((k) => !has(STORAGE_PROVIDER_KEYS, k)).map((k) => `${where}: unknown key ${k}`);
  if (!STORAGE_KEY.test(String(provider["key"] ?? ""))) problems.push(`${where}.key: 2-32 lower-case letters, digits and _, starting with a letter`);
  const name = provider["name"];
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > STORAGE_LIMITS.name) problems.push(`${where}.name: 1-${STORAGE_LIMITS.name} characters`);
  const description = provider["description"];
  if (description !== undefined && description !== null && (typeof description !== "string" || description.length > STORAGE_LIMITS.description))
    problems.push(`${where}.description: at most ${STORAGE_LIMITS.description} characters`);
  const schema = provider["config_schema"] ?? {};
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) problems.push(`${where}.config_schema: an object of settings`);
  else {
    const entries = Object.entries(schema as Record<string, unknown>);
    if (entries.length > MAX_CONFIG_FIELDS) problems.push(`${where}.config_schema: at most ${MAX_CONFIG_FIELDS} settings`);
    for (const [key, spec] of entries) {
      const here = `${where}.config_schema.${key}`;
      if (!CONFIG_KEY.test(key)) problems.push(`${here}: lower case letters, digits and _`);
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) problems.push(`${here}: an object with type and title`);
      else problems.push(...fieldProblems(here, spec as Record<string, unknown>));
    }
  }
  const capabilities = provider["capabilities"];
  if (!Array.isArray(capabilities) || !capabilities.every((c) => typeof c === "string")) problems.push(`${where}.capabilities: a list of ${STORAGE_CAPABILITIES.join(", ")}`);
  else {
    for (const capability of capabilities) if (!has(STORAGE_CAPABILITIES, capability)) problems.push(`${where}.capabilities: unknown ${capability}`);
    if (new Set(capabilities).size !== capabilities.length) problems.push(`${where}.capabilities: a capability is listed twice`);
    const missing = STORAGE_REQUIRED_CAPABILITIES.filter((c) => !capabilities.includes(c));
    if (missing.length) problems.push(`${where}.capabilities: every adapter needs ${missing.join(", ")}`);
  }
  const limit = provider["max_object_mb"] ?? 0;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > STORAGE_LIMITS.maxObjectMb)
    problems.push(`${where}.max_object_mb: a whole number of megabytes, 0 for no limit`);
  return problems;
}

/** Problems Sonara would refuse in a manifest's `storage` section (empty when it looks fine). */
export function checkStorage(storage: unknown, permissions: readonly string[], capabilities: readonly string[], runtime = "container"): string[] {
  const problems: string[] = [];
  if (storage === undefined || storage === null) {
    if (capabilities.includes(STORAGE_CAPABILITY)) problems.push(`capabilities: ${STORAGE_CAPABILITY} needs the storage section (storage.providers)`);
    if (permissions.includes(STORAGE_PERMISSION)) problems.push(`permissions: ${STORAGE_PERMISSION} needs the storage section (storage.providers)`);
    return problems;
  }
  if (typeof storage !== "object" || Array.isArray(storage)) return ["storage: an object with providers"];
  for (const key of Object.keys(storage)) if (key !== "providers") problems.push(`storage: unknown key ${key}`);
  if (runtime === "static") problems.push("storage: a static module has no service, so it can't provide storage");
  if (!permissions.includes(STORAGE_PERMISSION)) problems.push(`storage providers need the ${STORAGE_PERMISSION} permission`);
  if (!capabilities.includes(STORAGE_CAPABILITY)) problems.push(`storage providers need the ${STORAGE_CAPABILITY} capability`);
  const providers = (storage as Record<string, unknown>)["providers"];
  if (!Array.isArray(providers) || !providers.length) return [...problems, "storage.providers: list at least one provider"];
  if (providers.length > STORAGE_LIMITS.providers) problems.push(`storage.providers: at most ${STORAGE_LIMITS.providers}`);
  const keys = providers.filter((p) => p && typeof p === "object").map((p) => (p as Record<string, unknown>)["key"]);
  if (new Set(keys).size !== keys.length) problems.push("storage.providers: a key is used twice");
  providers.forEach((provider, index) => {
    const where = `storage.providers.${index}`;
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) problems.push(`${where}: an object`);
    else problems.push(...providerProblems(where, provider as Record<string, unknown>));
  });
  return problems;
}
