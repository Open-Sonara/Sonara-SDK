/**
 * A small, typed client for the Sonara REST API (`/api/v1`). Works in Node 20+ and browsers (global `fetch`).
 *
 * ```ts
 * const sonara = new SonaraClient("https://music.example.org", { apiKey: "snr_…" });
 * for await (const track of sonara.paginate("tracks")) console.log(track.title);
 * ```
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Params = Record<string, string | number | boolean | string[] | null | undefined>;

/** An error answer: `status`, `code` (e.g. `validation_error`), `message` and `details`. */
export class SonaraAPIError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown> | null) {
    super(`${status} ${code}: ${message}`);
    this.name = "SonaraAPIError";
    this.status = status;
    this.code = code;
    this.details = details ?? {};
  }

  /** Field errors of a `validation_error` (`{ name: ["required"] }`). */
  get fields(): Record<string, string[]> {
    const fields = this.details["fields"];
    return fields && typeof fields === "object" ? (fields as Record<string, string[]>) : {};
  }
}

export interface ClientOptions {
  apiKey: string;
  /** A custom fetch (tests, proxies). Defaults to the global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Retries for 429 and 503 answers (honoring `Retry-After`). */
  retries?: number;
  userAgent?: string;
}

export interface Page<T> {
  items: T[];
  next_cursor?: string | null;
}

export interface Track {
  id: string;
  title: string;
  artists: { id?: string; name: string }[];
  album?: { id: string; name: string } | null;
  duration_ms?: number | null;
  [key: string]: unknown;
}

/** A library scan (`POST /library/scan`, `GET /library/scans`). */
export interface Scan {
  id: string;
  kind: "incremental" | "full";
  state: "queued" | "running" | "completed" | "failed" | "cancelled";
  [key: string]: unknown;
}

/** Where an Inbox upload went (`POST /inbox/uploads`). */
export interface InboxUpload {
  path: string;
  batch: string;
  size_bytes: number;
  sha256: string;
  readiness: "stable" | "marker";
  complete: boolean;
}

/** What a module may store as its analysis result for a track (`analysis:write`). */
export interface AnalysisValues {
  bpm?: number;
  key?: string;
  mode?: "major" | "minor";
  energy?: number;
  danceability?: number;
  valence?: number;
  acousticness?: number;
  instrumentalness?: number;
  speechiness?: number;
  loudness_lufs?: number;
  confidence?: number;
  labels?: string[];
  extra?: Record<string, string | number | boolean>;
}

/** A module's word on one of a track's version types (`versions:write`): an active type's slug, 0–1. */
export interface VersionTypeSuggestion {
  slug: string;
  confidence: number;
  /** Up to 300 characters; Sonara says "Suggested by <module>" without it. */
  evidence?: string | null;
}

/** One of a track's version types, with every source that agreed (best first). */
export interface VersionTypeAssignment {
  slug: string;
  status: "confirmed" | "suggested" | "rejected";
  origin: string;
  confidence: number;
  evidence: string | null;
  sources: { origin: string; confidence: number; evidence?: string | null; module_id?: string | null }[];
  module_id: string | null;
}

export function apiRoot(baseUrl: string): string {
  const root = baseUrl.replace(/\/+$/, "");
  return root.endsWith("/api/v1") ? root : `${root}/api/v1`;
}

export function query(params?: Params): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach((item) => search.append(key, item));
    else search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class SonaraClient {
  readonly api: string;
  private readonly options: Required<Omit<ClientOptions, "userAgent">> & { userAgent?: string };

  constructor(baseUrl: string, options: ClientOptions) {
    this.api = apiRoot(baseUrl);
    this.options = {
      fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
      timeoutMs: options.timeoutMs ?? 15_000,
      retries: options.retries ?? 2,
      apiKey: options.apiKey,
      userAgent: options.userAgent,
    };
  }

  /** Send a request; paths are relative to `/api/v1`. Returns the decoded JSON (or `null` for 204). */
  async request<T = unknown>(method: string, path: string, init: { params?: Params; body?: unknown; form?: FormData } = {}): Promise<T> {
    const url = `${this.api}/${path.replace(/^\/+/, "")}${query(init.params)}`;
    const headers: Record<string, string> = { Authorization: `Bearer ${this.options.apiKey}`, Accept: "application/json" };
    if (init.body !== undefined && !init.form) headers["Content-Type"] = "application/json";
    if (typeof window === "undefined") headers["User-Agent"] = this.options.userAgent ?? "sonara-sdk-js/1.0";
    let response: Response | undefined;
    for (let attempt = 0; attempt <= this.options.retries; attempt++) {
      response = await this.options.fetch(url, {
        method,
        headers,
        body: init.form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      if ((response.status === 429 || response.status === 503) && attempt < this.options.retries) {
        const wait = Number(response.headers.get("Retry-After") ?? "1");
        await sleep(Math.min(Number.isFinite(wait) ? wait : 1, 30) * 1000);
        continue;
      }
      break;
    }
    if (!response) throw new SonaraAPIError(0, "no_response", "no response");
    const text = await response.text();
    if (response.status >= 400) {
      let error: { code?: string; message?: string; details?: Record<string, unknown> } = {};
      try {
        error = (JSON.parse(text) as { error?: typeof error }).error ?? {};
      } catch {
        // not JSON
      }
      throw new SonaraAPIError(response.status, error.code ?? "http_error", error.message ?? text.slice(0, 200), error.details);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  get<T = unknown>(path: string, params?: Params): Promise<T> {
    return this.request<T>("GET", path, { params });
  }

  post<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", path, { body: body ?? {} });
  }

  put<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("PUT", path, { body: body ?? {} });
  }

  patch<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("PATCH", path, { body: body ?? {} });
  }

  delete<T = unknown>(path: string): Promise<T> {
    return this.request<T>("DELETE", path);
  }

  /** Every item of a cursor-paginated list (`{ items, next_cursor }`). */
  async *paginate<T = Record<string, unknown>>(path: string, params: Params = {}): AsyncGenerator<T> {
    let cursor: string | null | undefined;
    do {
      const page = await this.get<Page<T>>(path, { ...params, cursor });
      for (const item of page.items ?? []) yield item;
      cursor = page.next_cursor;
    } while (cursor);
  }

  // --- helpers for common endpoints ------------------------------------------------------------------------
  async tracks(ids?: string[], limit = 50): Promise<Track[]> {
    const page = await this.get<Page<Track>>("tracks", ids?.length ? { ids: ids.slice(0, 200) } : { limit });
    return page.items;
  }

  track(trackId: string): Promise<Track> {
    return this.get<Track>(`tracks/${encodeURIComponent(trackId)}`);
  }

  search(q: string, limit = 10): Promise<{ query: string; tracks: Track[]; albums: unknown[]; artists: unknown[] }> {
    return this.get("search", { q, limit });
  }

  nowPlaying(): Promise<Record<string, unknown>> {
    return this.get("me/now-playing");
  }

  recentlyPlayed(limit = 20): Promise<{ items: { played_at: string; track: Track }[] }> {
    return this.get("me/recently-played", { limit });
  }

  createPlaylist(name: string, trackIds: string[] = [], description = ""): Promise<Record<string, unknown> & { id: string }> {
    return this.post("playlists", { name, description, track_ids: trackIds });
  }

  addToPlaylist(playlistId: string, trackIds: string[]): Promise<Record<string, unknown>> {
    return this.post(`playlists/${encodeURIComponent(playlistId)}/tracks`, { track_ids: trackIds });
  }

  /** Start an import from a music link (needs the `imports:write` scope). */
  importLink(url: string, name?: string): Promise<Record<string, unknown>> {
    return this.post("integrations/import", { url, name: name ?? null });
  }

  // --- for modules: scans, files for the Inbox, analysis results, version types ------------------------------
  /** Start a library scan (`library:scan` scope; modules: the `library:scan` permission). */
  startScan(options: { rootId?: string | null; kind?: "incremental" | "full" } = {}): Promise<Scan> {
    return this.post("library/scan", { root_id: options.rootId ?? null, kind: options.kind ?? "incremental" });
  }

  /** Recent library scans, newest first (`library:scan`). */
  async scans(limit = 20): Promise<Scan[]> {
    return (await this.get<{ items: Scan[] }>("library/scans", { limit })).items;
  }

  /**
   * Hand an audio file to the Inbox, which sorts it into the library like any file put in the inbox folder
   * (`inbox:write` scope; modules: the `inbox:upload` permission). Files of one album share a `batch`;
   * `complete: false` until its last file when the Inbox waits for a marker.
   */
  uploadToInbox(file: Blob | Uint8Array, filename: string, options: { batch?: string; complete?: boolean } = {}): Promise<InboxUpload> {
    const form = new FormData();
    form.append("file", file instanceof Blob ? file : new Blob([new Uint8Array(file)]), filename);
    if (options.batch) form.append("batch", options.batch);
    form.append("complete", options.complete === false ? "false" : "true");
    return this.request("POST", "inbox/uploads", { form });
  }

  /**
   * Store this module's analysis result for a track (`analysis:write`, modules only). It replaces the module's
   * previous result and never changes Sonara's own analysis; the answer lists where they differ (`conflicts`).
   */
  storeAnalysis(trackId: string, values: AnalysisValues): Promise<Record<string, unknown> & { values: AnalysisValues }> {
    return this.put(`tracks/${encodeURIComponent(trackId)}/analysis/module`, values);
  }

  /**
   * Fire one of the calling module's workflow triggers (Sonara Flow; modules granted `automation:triggers`):
   * `{ accepted, event_id, listening, trigger }`. `userId` makes it an event about that person (only their workflows
   * receive it, and only when they share their activity with modules); `executionId` names the run whose action call
   * caused it (loop protection). At most 120 a minute per module.
   */
  fireTrigger(trigger: string, payload: Record<string, unknown> = {}, options: { userId?: string; executionId?: string | null } = {}): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = { trigger, payload };
    if (options.userId) body["user_id"] = options.userId;
    if (options.executionId) body["execution_id"] = options.executionId;
    return this.post("modules/self/automation/events", body);
  }

  async removeAnalysis(trackId: string): Promise<void> {
    await this.delete(`tracks/${encodeURIComponent(trackId)}/analysis/module`);
  }

  /** Every module's analysis result for a track (`library:read`). */
  async analysisResults(trackId: string): Promise<(Record<string, unknown> & { module_id: string; values: AnalysisValues })[]> {
    return (await this.get<{ items: (Record<string, unknown> & { module_id: string; values: AnalysisValues })[] }>(`tracks/${encodeURIComponent(trackId)}/analysis/modules`)).items;
  }

  /**
   * Suggest version types for a track (`versions:write`, modules only): up to 10, each an active type (the module's
   * own or Sonara's). It replaces what this module said about the track before; each is kept as the module's source
   * on the assignment, confirmed from Sonara's `type_auto_confirm` setting (0.8 by default) and a suggestion below it.
   * A person's decision is never changed. Answers the track's assignments.
   */
  setVersionTypes(trackId: string, types: VersionTypeSuggestion[]): Promise<VersionTypeAssignment[]> {
    return this.put(`tracks/${encodeURIComponent(trackId)}/version-types/module`, { types });
  }

  /** Withdraw everything this module said about a track's version types (`versions:write`). */
  async clearVersionTypes(trackId: string): Promise<void> {
    await this.delete(`tracks/${encodeURIComponent(trackId)}/version-types/module`);
  }
}
