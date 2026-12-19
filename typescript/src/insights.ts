/**
 * Sonara Insights (Sonara Phase 43): what a module adds to Insights, Sonara's statistics, dashboards, reports and files
 * (the manifest's `insights_extensions`, permission `insights:extend`).
 *
 * ```ts
 * import { Module } from "sonara-sdk/module";
 *
 * const module = new Module("community.example.mood");
 * module.insightsExtension("mood", {
 *   kind: "metric", scope: "personal", label: "Mood", unit: "score", combine: "average", inputs: ["listening_days"],
 *   fields: { usual: { type: "integer", title: "Minutes on a usual day", default: 60, minimum: 1 } },
 * }, (request) => {
 *   const usual = Number(request.config["usual"]);
 *   const days = request.inputs.listening_days ?? []; // not there when the person keeps it to themselves
 *   return { values: days.map((d) => ({ day: d.day, value: Math.round(Math.min(100, d.listened_ms / 600 / usual)) })) };
 * });
 * const manifest = { ..., minimum_sonara_version: "1.15.0", permissions: ["insights:extend", "statistics:read"], insights_extensions: module.insightsManifest() };
 * ```
 *
 * - **Kinds** (`INSIGHTS_KINDS`, each with its operation): a `metric` (`values`) is a number per day, shown like Sonara's
 *   own; a `dimension` (`labels`) sorts the library's recordings into up to 50 groups; a `widget` (`content`) is a part of
 *   a dashboard or report and a `report` (`document`) a longer part of a report, both made of blocks and charts
 *   (`insightsChart()`); `billing` (`charges`) is what storage providers charged, shown beside Sonara's own estimates and
 *   never added to them; an `export` (`file`) is a format for the files people make.
 * - **Scope.** A metric, widget or report is `personal` (about one person: asked for each person who turned it on, whose
 *   id comes in the `X-Sonara-User` header, `context.userId`) or about the `server` (for holders of `permission`,
 *   `system.manage` by default). An `export` is made for one person too. `fields` is the form each person fills in
 *   (`request.config`), so only personal extensions and file formats have one; settings of the whole server belong in
 *   `config_schema`.
 * - **Calls.** `POST /sonara/v1/insights/<key>/<operation>`, signed like every request, from Sonara's background jobs only,
 *   never while someone waits. Sonara waits `timeout_ms` (500-10,000, 5,000 by default), reads at most 300 KB of JSON (1 MB
 *   for a file) and keeps the answer. It asks for a metric and for charges again every `refresh_hours` (1-720, 24 by
 *   default): a metric for `first_days` the first time and for the last 35 days afterwards. It asks for a widget or a
 *   report when somebody opens one whose answer is older than that, and for labels of new recordings within an hour, at
 *   most 200 in a call, and of all of them again every `refresh_hours`.
 * - **What is sent** (privacy). Something about a person only after they turned this one extension on for themselves, and
 *   then only those of its `inputs` (`INSIGHTS_INPUTS`) they ticked: plays and listening time per day, their 100 most
 *   played artists, 200 tracks and 50 genres, without what their library restrictions hide. The others are in `withheld`,
 *   so an extension has to do without them. A file format gets the table a person exports, as they see it, names of music
 *   included; a table that names other people is never sent. Labels are asked with titles and artists of the library's
 *   recordings, not with who played them. Never single plays or the times of plays, and nobody's name or account. When
 *   somebody turns an extension off, Sonara deletes what the module said about them and doesn't tell the module: don't
 *   keep what you were sent.
 * - **Answers.** `insightsAnswerProblems()` checks one the way Sonara does. When anything in one doesn't fit, or the module
 *   doesn't answer in time or answers with an error, Sonara uses none of it: what it knew before stays with a note, and it
 *   waits longer before each new try. A day that is left out, or whose value is null, isn't known, and never shown as 0.
 *   Texts become plain text, and blocks can't have links, buttons or tracks.
 * - **Testing.** `sampleInsightsRequest()` builds a made-up request of each kind, and `harness.insights()`
 *   (`sonara-sdk/testing`) calls an extension as Sonara does and checks its answer.
 */

import { plainText } from "./blend.js";
import {
  INSIGHTS_INPUTS, INSIGHTS_KINDS, INSIGHTS_SCOPED, INSIGHTS_SCOPES, INSIGHTS_UNITS, insightsExtensionProblems, type InsightsExtension,
  type InsightsInput, type InsightsKind, type InsightsScope, type InsightsUnit,
} from "./manifest.js";
import type { InnerBlock } from "./ui.js";

/** `version` in every request; goes up when a call changes in a way modules must know. */
export const INSIGHTS_VERSION = 1;
/** Every kind has these, then its own (`INSIGHTS_KIND_REQUEST_FIELDS`). */
export const INSIGHTS_REQUEST_FIELDS = ["version", "kind", "scope", "config"] as const;
export const INSIGHTS_KIND_REQUEST_FIELDS = {
  metric: ["from", "to", "inputs", "withheld"], dimension: ["recordings"], report: ["from", "to", "inputs", "withheld"],
  widget: ["from", "to", "inputs", "withheld"], billing: ["from", "to", "providers"],
  export: ["title", "period", "columns", "rows", "totals", "currency"],
} as const;
export const INSIGHTS_RESPONSE_FIELDS = {
  metric: ["values", "currency"], dimension: ["values", "labels"], report: ["title", "blocks"], widget: ["title", "blocks"],
  billing: ["charges"], export: ["text", "base64"],
} as const;
export const INSIGHTS_INPUT_FIELDS = {
  listening_days: ["day", "plays", "listened_ms"], top_artists: ["name", "musicbrainz_id", "plays", "listened_ms"],
  top_tracks: ["title", "artists", "album", "year", "duration_ms", "isrc", "musicbrainz_recording_id", "plays", "listened_ms"],
  top_genres: ["name", "plays", "listened_ms"], library_totals: ["tracks", "albums", "artists", "duration_ms"],
} as const;
/** How many of each are sent at most, the most played first. */
export const INSIGHTS_TOP = { top_artists: 100, top_tracks: 200, top_genres: 50 } as const;
export const INSIGHTS_RECORDING_FIELDS = ["ref", "title", "artists", "album", "year", "duration_ms", "isrc", "musicbrainz_recording_id"] as const;
export const INSIGHTS_PROVIDER_FIELDS = ["ref", "kind", "flavor"] as const;
export const INSIGHTS_COLUMN_FIELDS = ["key", "label", "kind", "unit", "basis"] as const;
export const INSIGHTS_VALUE_FIELDS = ["day", "value"] as const;
export const INSIGHTS_LABEL_FIELDS = ["id", "label"] as const;
export const INSIGHTS_CHARGE_FIELDS = ["provider", "from", "to", "amount", "currency", "final"] as const;
export const INSIGHTS_LABEL_ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** The blocks a widget or report may have: those of `ui` that show something without leading elsewhere, and charts. */
export const INSIGHTS_BLOCKS = [
  "heading", "text", "stats", "list", "table", "badge", "divider", "chips", "properties", "progress", "callout", "chart",
] as const;
export const INSIGHTS_CHART_FIELDS = ["type", "chart", "title", "unit", "currency", "estimated", "along", "points", "series"] as const;
/** How many series each chart has at most, and whether it runs along time only. */
export const INSIGHTS_CHARTS = {
  line: { series: 6, timeOnly: true }, area: { series: 6, timeOnly: true }, bar: { series: 6, timeOnly: false },
  donut: { series: 1, timeOnly: false }, radar: { series: 6, timeOnly: false }, table: { series: 6, timeOnly: false },
} as const;
export const INSIGHTS_ALONG = ["name", "day", "week", "month", "quarter", "year"] as const;
export const INSIGHTS_ANSWER_LIMITS = {
  /** The days a metric is asked for again, and the days of charges Sonara asks for. */
  againDays: 35, billingDays: 400,
  /** In a dimension's request, and in an export's. */
  recordings: 200, rows: 5000,
  values: 4000, charges: 200, chargeDays: 366, labels: 50, labelsPerRecording: { usual: 1, multiple: 5 },
  blocks: { widget: 6, report: 40 }, charts: { widget: 2, report: 12 }, points: { name: 50, time: 1000 },
  maxFileBytes: 700_000, maxJsonResponse: 300_000, maxExportResponse: 1_000_000,
} as const;

// --- what is sent ------------------------------------------------------------------------------------------------

interface Counted {
  plays: number;
  listened_ms: number;
}

/** `2026-12-18`, in the person's time zone. A day without listening is left out. */
export interface InsightsListeningDay extends Counted {
  day: string;
}

export interface InsightsTopArtist extends Counted {
  name: string;
  musicbrainz_id: string | null;
}

export interface InsightsTopTrack extends Counted {
  title: string;
  artists: string[];
  album: string | null;
  /** This and the next three only for tracks that are in the library. */
  year?: number | null;
  duration_ms?: number | null;
  isrc?: string | null;
  musicbrainz_recording_id?: string | null;
}

export interface InsightsTopGenre extends Counted {
  name: string;
}

/** Only what the extension asks for and, about a person, what they allow (`INSIGHTS_TOP`: the most played first). */
export interface InsightsInputs {
  listening_days?: InsightsListeningDay[];
  top_artists?: InsightsTopArtist[];
  top_tracks?: InsightsTopTrack[];
  top_genres?: InsightsTopGenre[];
  /** Scope `server`. */
  library_totals?: { tracks: number; albums: number; artists: number; duration_ms: number };
}

export interface InsightsRecording {
  /** `r1`…: means something in one request only. */
  ref: string;
  title: string;
  artists: string[];
  album: string | null;
  year: number | null;
  duration_ms: number | null;
  isrc: string | null;
  musicbrainz_recording_id: string | null;
}

export interface InsightsProvider {
  /** The provider's id, as Storage shows it: several accounts are told apart by the module's own settings. */
  ref: string;
  /** `s3`, or `module` (a module's storage adapter); folders and network shares are never sent. */
  kind: string;
  /** `aws`, `b2`, `wasabi`…; of a module's adapter, `<module id>:<key>`. */
  flavor: string;
}

export interface InsightsColumn {
  key: string;
  label: string;
  /** `dimension`: names, days…; `metric`: numbers. */
  kind: "dimension" | "metric";
  unit: string | null;
  /** `incomplete`: counted, but a part wasn't recorded. */
  basis: "measured" | "estimated" | "incomplete";
}

interface RequestBase<K extends InsightsKind, S> {
  version: number;
  kind: K;
  scope: S;
  /** The extension's `fields` as the person set them, defaults included; empty for what is about the server. */
  config: Record<string, unknown>;
}

/** What a metric, widget or report is asked for: the days `from` to `to`, both included. */
interface AboutDays {
  from: string;
  to: string;
  inputs: InsightsInputs;
  /** The inputs the extension asks for and the person keeps to themselves. */
  withheld: InsightsInput[];
}

export interface InsightsRequests {
  metric: RequestBase<"metric", InsightsScope> & AboutDays;
  /** At most 200 recordings. */
  dimension: RequestBase<"dimension", null> & { recordings: InsightsRecording[] };
  report: RequestBase<"report", InsightsScope> & AboutDays;
  widget: RequestBase<"widget", InsightsScope> & AboutDays;
  billing: RequestBase<"billing", null> & { from: string; to: string; providers: InsightsProvider[] };
  /** What somebody exports, as they see it, without ids: a row has a value for each column (a name or a label for a
   * `dimension`, a number for a `metric`, null: not known), at most 5,000 rows. `totals` are by column key, null when
   * there is none. */
  export: RequestBase<"export", null> & {
    title: string;
    period: { from: string | null; to: string | null; label: string | null };
    columns: InsightsColumn[];
    rows: (string | number | null)[][];
    totals: Record<string, number | null>;
    currency: string | null;
  };
}
export type InsightsRequest = InsightsRequests[InsightsKind];

// --- what may come back -----------------------------------------------------------------------------------------

/** Numbers that Sonara draws like its own (`insightsChart()` makes one). */
export interface InsightsChart {
  type: "chart";
  chart: keyof typeof INSIGHTS_CHARTS;
  title?: string | null;
  /** `count` by default. */
  unit?: InsightsUnit;
  /** ISO 4217, needed for the unit `money`. */
  currency?: string | null;
  estimated?: boolean;
  /** What the points are: `name` by default. */
  along?: (typeof INSIGHTS_ALONG)[number];
  /** Names, or days, weeks (their first day), months (`2026-12`), quarters (`2026-Q4`) or years in their order. */
  points: string[];
  /** One value per point; null: not known. */
  series: { label: string; values: (number | null)[] }[];
}

/** Of a widget or report: at most 6 or 40 blocks, 2 or 12 of them charts. Blocks outside `INSIGHTS_BLOCKS`, links and track
 * ids make Sonara drop the answer. */
export interface InsightsContent {
  title?: string | null;
  blocks: (InnerBlock | InsightsChart)[];
}

/** What a provider (its `ref`) charged for some days, both included, at most 366. `final`: the bill is closed. */
export interface InsightsCharge {
  provider: string;
  from: string;
  to: string;
  amount: number;
  currency: string;
  final?: boolean;
}

export interface InsightsAnswers {
  /** Days that were asked for, each at most once; null: not known. `currency` (ISO 4217) is needed for the unit `money`. */
  metric: { values: { day: string; value: number | null }[]; currency?: string | null };
  /** `values`: the labels' ids (`INSIGHTS_LABEL_ID`) and names, each sent at least once a round; `labels`: recording ref and
   * its labels' ids (one left out has none). */
  dimension: { values?: { id: string; label: string }[]; labels?: Record<string, string[]> };
  report: InsightsContent;
  widget: InsightsContent;
  /** At most 200. */
  billing: { charges: InsightsCharge[] };
  /** Exactly one of the two (`fileAnswer()`; a handler may also return the string or the bytes). */
  export: { text: string } | { base64: string };
}

/** Who and what a call is for: the extension, and the person a personal extension or a file is for (`X-Sonara-User`). */
export interface InsightsContext {
  key: string;
  kind: InsightsKind;
  userId: string | null;
  headers: Record<string, string>;
}

type Awaitable<T> = T | Promise<T>;
/** Answers one call: the kind's answer (an `export` handler may return the file's text or bytes). */
export type InsightsHandler<K extends InsightsKind = InsightsKind> = (request: InsightsRequests[K], context: InsightsContext) =>
  Awaitable<InsightsAnswers[K] | (K extends "export" ? string | Uint8Array : never)>;

/** The manifest entry of one extension. Throws for one Sonara would refuse; `checkManifest()` checks what it needs of the
 * rest of the manifest. */
export function insightsExtensionSpec(key: string, spec: Omit<InsightsExtension, "key">): InsightsExtension {
  const out: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(spec)) {
    const empty = (name === "inputs" || name === "fields") && value && typeof value === "object" && !Object.keys(value).length;
    if (value !== undefined && value !== null && !empty) out[name] = value;
  }
  const problems = insightsExtensionProblems(`Insights extension '${key}'`, out);
  if (problems.length) throw new Error(problems.join("; "));
  return out as unknown as InsightsExtension;
}

/** A chart for a widget or report: `insightsChart("bar", ["2026-10", "2026-11"], { "Hours slept": [212, null] }, { along: "month" })`.
 * Each series (by its name) has one value per point, null for what isn't known. */
export function insightsChart(chart: InsightsChart["chart"], points: string[], series: Record<string, (number | null)[]>,
  options: Pick<InsightsChart, "title" | "unit" | "currency" | "along" | "estimated"> = {}): InsightsChart {
  const out: InsightsChart = {
    type: "chart", chart, unit: options.unit ?? "count", along: options.along ?? "name", points,
    series: Object.entries(series).map(([label, values]) => ({ label, values })),
  };
  if (options.title !== undefined) out.title = options.title;
  if (options.currency !== undefined) out.currency = options.currency;
  if (options.estimated) out.estimated = true;
  return out;
}

/** An `export` answer from a file's text or bytes (a handler may also return them themselves). */
export function fileAnswer(content: string | Uint8Array): InsightsAnswers["export"] {
  if (typeof content === "string") return { text: content };
  let binary = "";
  for (let i = 0; i < content.length; i += 0x8000) binary += String.fromCharCode(...content.subarray(i, i + 0x8000));
  return { base64: btoa(binary) };
}

// --- made-up requests for tests -----------------------------------------------------------------------------------

const LAST = "2026-12-18";
const DAY_MS = 86_400_000;
const ARTISTS = ["The Paper Lanterns", "Ada Quiet", "K\u014den", "North of Harbour", "Los Vecinos", "Marrow & Pine"];
const TITLES = ["Low Tide", "Second Window", "Kites", "A Longer Night", "Cinnamon", "The Last Tram", "Undertow", "Halves"];
const GENRES = ["Rock", "Pop", "Electronic", "Jazz", "Hip hop", "Folk"];
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const uuid = (group: string, n: number) => `00000000-0000-4000-${group}-${String(n).padStart(12, "0")}`;

/** A made-up recording of the library (`n` from 1). Every fifth has no year, ISRC or MusicBrainz id. */
function recordingFacts(n: number): Omit<InsightsRecording, "ref"> {
  const known = n % 5 !== 0;
  const artists = [ARTISTS[(n - 1) % ARTISTS.length] as string];
  if (n % 4 === 0) artists.push(ARTISTS[n % ARTISTS.length] as string);
  return {
    title: `${TITLES[(n - 1) % TITLES.length]}${n > TITLES.length ? ` ${n}` : ""}`, artists,
    album: n % 6 ? `Album ${Math.floor((n - 1) / 4) + 1}` : null, year: known ? 1970 + ((7 * n) % 55) : null,
    duration_ms: 150_000 + 11_000 * (n % 13), isrc: known ? `QZES5${20 + (n % 6)}${String(n).padStart(5, "0")}` : null,
    musicbrainz_recording_id: known ? uuid("8000", n) : null,
  };
}

function sampleInput(name: InsightsInput, first: number, last: number): unknown {
  if (name === "listening_days") {
    const days: InsightsListeningDay[] = [];
    for (let i = 0; first + i * DAY_MS <= last; i++) {
      if (i % 7 === 5) continue; // every seventh day has no listening, so it isn't there
      const plays = 3 + ((5 * i) % 17);
      days.push({ day: iso(first + i * DAY_MS), plays, listened_ms: 195_000 * plays });
    }
    return days;
  }
  if (name === "library_totals") return { tracks: 8214, albums: 702, artists: 411, duration_ms: 1_971_360_000 };
  const counts = [1, 2, 3, 4, 5, 6].map((n) => ({ plays: Math.floor(60 / n), listened_ms: 195_000 * Math.floor(60 / n) }));
  if (name === "top_artists") return counts.map((c, i) => ({ name: ARTISTS[i], musicbrainz_id: (i + 1) % 3 ? uuid("9000", i + 1) : null, ...c }));
  if (name === "top_genres") return counts.map((c, i) => ({ name: GENRES[i], ...c }));
  // the last one isn't in the library, so less is known about it
  const elsewhere = { title: "Somewhere Else", artists: ["Ada Quiet"], album: null, plays: 2, listened_ms: 390_000 };
  return [...counts.map((c, i) => ({ ...recordingFacts(i + 1), ...c })), elsewhere];
}

export interface InsightsSampleOptions {
  /** `personal` by default. */
  scope?: InsightsScope;
  /** The inputs the extension asks for. */
  inputs?: readonly InsightsInput[];
  /** Those of them the person keeps to themselves. */
  withheld?: readonly InsightsInput[];
  /** What the person chose (`harness.insights()` fills in the fields' defaults). */
  config?: Record<string, unknown>;
  /** A metric, widget or report is about this many days (30 by default) up to `last` (2026-12-18 by default). */
  days?: number;
  last?: string;
  recordings?: number;
  providers?: number;
  rows?: number;
}

/** A request of `kind` as Sonara sends it, with made-up data, for tests. */
export function sampleInsightsRequest<K extends InsightsKind>(kind: K, options: InsightsSampleOptions = {}): InsightsRequests[K] {
  if (!Object.hasOwn(INSIGHTS_KINDS, kind)) throw new Error(`unknown kind of Insights extension '${kind}' (one of ${Object.keys(INSIGHTS_KINDS).join(", ")})`);
  const scoped = (INSIGHTS_SCOPED as readonly string[]).includes(kind);
  const scope = options.scope ?? "personal";
  const inputs = options.inputs ?? [];
  const withheld = options.withheld ?? [];
  const count = Math.max(1, options.days ?? 30);
  if (scoped) {
    if (!(INSIGHTS_SCOPES as readonly string[]).includes(scope)) throw new Error("scope: personal or server");
    const known = Object.keys(INSIGHTS_INPUTS[scope]);
    if (inputs.some((i) => !known.includes(i)) || withheld.some((i) => !inputs.includes(i)))
      throw new Error(`inputs are among ${known.join(", ")}, and withheld among the inputs`);
    if (withheld.length && scope === "server") throw new Error("only a person withholds an input");
  }
  const request: Loose = { version: INSIGHTS_VERSION, kind, scope: scoped ? scope : null, config: { ...(options.config ?? {}) } };
  const last = Date.parse(`${options.last ?? LAST}T00:00:00Z`);
  const first = last - ((kind === "billing" ? INSIGHTS_ANSWER_LIMITS.billingDays : count) - 1) * DAY_MS;
  const period = { from: iso(first), to: iso(last) };
  if (kind === "dimension") {
    const recordings = options.recordings ?? 8;
    if (recordings < 1 || recordings > INSIGHTS_ANSWER_LIMITS.recordings) throw new Error(`1 to ${INSIGHTS_ANSWER_LIMITS.recordings} recordings`);
    request["recordings"] = Array.from({ length: recordings }, (_, i) => ({ ref: `r${i + 1}`, ...recordingFacts(i + 1) }));
  } else if (kind === "billing") {
    const kinds = [["s3", "wasabi"], ["s3", "b2"], ["module", "community.example.disk:disk"]] as const;
    const providers = Array.from({ length: Math.max(1, options.providers ?? 2) }, (_, i) => {
      const [providerKind, flavor] = kinds[i % 3] as (typeof kinds)[number];
      return { ref: uuid("a000", i + 1), kind: providerKind, flavor };
    });
    Object.assign(request, period, { providers });
  } else if (kind === "export") Object.assign(request, sampleTable(options.rows ?? 6, { ...period, label: `Last ${count} days` }));
  else {
    const sent = inputs.filter((i) => !withheld.includes(i));
    Object.assign(request, period, {
      inputs: Object.fromEntries(sent.map((i) => [i, sampleInput(i, first, last)])), withheld: inputs.filter((i) => withheld.includes(i)),
    });
  }
  return request as unknown as InsightsRequests[K];
}

type Table = Omit<InsightsRequests["export"], "version" | "kind" | "scope" | "config">;

/** Artists with plays and listening time. The average has no total, and the last row's isn't known. */
function sampleTable(rows: number, period: Table["period"]): Table {
  if (rows < 0 || rows > INSIGHTS_ANSWER_LIMITS.rows) throw new Error(`0 to ${INSIGHTS_ANSWER_LIMITS.rows} rows`);
  const plays = Array.from({ length: rows }, (_, i) => Math.max(1, 60 - 7 * i));
  const total = plays.reduce((a, b) => a + b, 0);
  return {
    title: "Top artists", period,
    columns: [
      { key: "artist", label: "Artist", kind: "dimension", unit: null, basis: "measured" },
      { key: "plays", label: "Plays", kind: "metric", unit: "count", basis: "measured" },
      { key: "time", label: "Listening time", kind: "metric", unit: "ms", basis: "measured" },
      { key: "completion", label: "Completion", kind: "metric", unit: "percent", basis: "incomplete" },
    ],
    rows: plays.map((n, i) => [
      `${ARTISTS[i % ARTISTS.length]}${i >= ARTISTS.length ? ` ${i + 1}` : ""}`, n, 195_000 * n, i < rows - 1 ? 80.5 : null,
    ]),
    totals: { plays: total, time: 195_000 * total, completion: null }, currency: null,
  };
}

// --- checking an answer the way Sonara does -----------------------------------------------------------------------

type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose => !!value && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const oneOf = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const nothing = (value: unknown): value is null | undefined => value === null || value === undefined;
/** Characters as Sonara counts them (an emoji is one). */
const longer = (value: string, limit: number) => value.length > limit && [...value].length > limit;
const MAX_AMOUNT = 1e15;
const TONES = ["neutral", "good", "warning", "bad"];

/** A day like 2026-12-18 as days since 1970, or undefined. */
function dayNumber(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith("0000")) return undefined;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) || iso(time) !== value ? undefined : time / DAY_MS;
}

/** Whether a chart's point is a day, a week's first day, a month, a quarter or a year. */
function isPoint(along: string, value: string): boolean {
  if (along === "day" || along === "week") return dayNumber(value) !== undefined;
  const pattern = along === "month" ? /^\d{4}-(0[1-9]|1[0-2])$/ : along === "quarter" ? /^\d{4}-Q[1-4]$/ : /^\d{4}$/;
  return pattern.test(value) && !value.startsWith("0000");
}

interface Asked {
  unit?: unknown;
  multiple?: unknown;
}

class Checker {
  readonly problems: string[] = [];

  constructor(readonly request: Loose, readonly kind: InsightsKind, readonly spec: Asked, readonly known: readonly string[] | null) {}

  add(where: string, problem: string): void {
    this.problems.push(`${where}: ${problem}`);
  }

  refs(name: string): Set<unknown> {
    const list = this.request[name];
    return new Set((Array.isArray(list) ? list : []).filter(isObject).map((item) => item["ref"]));
  }

  items(value: unknown, where: string, most: number, least = 0): unknown[] {
    if (Array.isArray(value) && value.length >= least && value.length <= most) return value as unknown[];
    this.add(where, `a list of ${least === most ? "one entry" : least ? `${least} to ${most} entries` : `at most ${most} entries`}`);
    return [];
  }

  text(value: unknown, where: string, limit: number, optional = false): void {
    if (nothing(value) ? !optional : typeof value !== "string" || longer(value, limit)) this.add(where, `text of at most ${limit} characters`);
  }

  /** Optional, but needed for amounts of money. */
  currency(value: unknown, where: string, unit: unknown): void {
    if (nothing(value)) {
      if (unit === "money") this.add(where, "needed for amounts of money (ISO 4217, like EUR)");
    } else if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) this.add(where, "three capital letters like EUR");
  }

  /** An object's texts (name: most characters), those that may be missing, and the names of everything else it may have. */
  texts(item: Loose, where: string, needed: Record<string, number>, optional: Record<string, number>, others: readonly string[] = []): void {
    for (const name of Object.keys(item))
      if (!Object.hasOwn(needed, name) && !Object.hasOwn(optional, name) && !others.includes(name)) this.add(where, `unknown field ${name}`);
    for (const [name, limit] of Object.entries(needed)) this.text(item[name], `${where}.${name}`, limit);
    for (const [name, limit] of Object.entries(optional)) this.text(item[name], `${where}.${name}`, limit, true);
  }
}

// A block's texts (name: most characters), then those that may be missing, then its other fields.
const BLOCK_TEXTS: Record<string, [Record<string, number>, Record<string, number>, string[]]> = {
  heading: [{ text: 120 }, {}, ["type"]], text: [{ text: 2000 }, {}, ["type"]], badge: [{ text: 30 }, {}, ["type", "tone"]],
  divider: [{}, {}, ["type"]], progress: [{ label: 80 }, { hint: 120 }, ["type", "value", "max"]],
  callout: [{ text: 1000 }, { title: 100 }, ["type", "tone"]],
};
// The blocks that are lists of items: how many, then an item's texts as above and where one could lead elsewhere.
const BLOCK_LISTS: Record<string, [number, Record<string, number>, Record<string, number>, string[]]> = {
  stats: [8, { label: 60, value: 40 }, { hint: 120 }, []], list: [50, { title: 120 }, { subtitle: 200, badge: 20 }, ["href", "track_id"]],
  chips: [20, { text: 40 }, {}, ["href"]], properties: [30, { label: 60, value: 300 }, {}, ["href"]],
};

function checkBlock(check: Checker, where: string, block: Loose): void {
  const kind = block["type"] as string;
  const list = BLOCK_LISTS[kind];
  if (kind === "chart") checkChart(check, where, block);
  else if (list) {
    const [most, needed, optional, links] = list;
    check.texts(block, where, {}, {}, ["type", "items"]);
    check.items(block["items"], `${where}.items`, most).forEach((item, n) => {
      const at = `${where}.items.${n}`;
      if (!isObject(item)) return check.add(at, `an object with ${Object.keys(needed).join(" and ")}`);
      check.texts(item, at, needed, optional, kind === "stats" ? ["type"] : links);
      if (kind === "stats" && item["type"] !== undefined && item["type"] !== "stat") check.add(`${at}.type`, "stat");
      for (const name of links) if (!nothing(item[name])) check.add(`${at}.${name}`, "no links and no track ids in Insights");
    });
  } else if (kind === "table") {
    check.texts(block, where, {}, {}, ["type", "columns", "rows"]);
    if (!check.items(block["columns"], `${where}.columns`, 8).every((c) => typeof c === "string")) check.add(`${where}.columns`, "texts");
    check.items(block["rows"], `${where}.rows`, 100).forEach((row, n) => {
      if (!Array.isArray(row) || row.length > 8 || !row.every((c) => typeof c === "string" && !longer(c, 200)))
        check.add(`${where}.rows.${n}`, "at most 8 texts of at most 200 characters");
    });
  } else {
    const [needed, optional, others] = BLOCK_TEXTS[kind] as (typeof BLOCK_TEXTS)[string];
    check.texts(block, where, needed, optional, others);
    if (others.includes("tone") && block["tone"] !== undefined && !oneOf(TONES, block["tone"])) check.add(`${where}.tone`, `one of ${TONES.join(", ")}`);
    if (kind === "progress") {
      const { value, max } = block;
      if (!isNumber(value) || value < 0) check.add(`${where}.value`, "a number of at least 0");
      if (!isNumber(max) || max <= 0) check.add(`${where}.max`, "a number above 0");
    }
  }
}

function checkChart(check: Checker, where: string, block: Loose): void {
  check.texts(block, where, {}, { title: 100 }, INSIGHTS_CHART_FIELDS);
  const { chart, along = "name", unit = "count", estimated = false } = block;
  if (!oneOf(Object.keys(INSIGHTS_CHARTS), chart)) return check.add(`${where}.chart`, `one of ${Object.keys(INSIGHTS_CHARTS).join(", ")}`);
  if (!oneOf(INSIGHTS_ALONG, along)) return check.add(`${where}.along`, `one of ${INSIGHTS_ALONG.join(", ")}`);
  const { series: most, timeOnly } = INSIGHTS_CHARTS[chart as InsightsChart["chart"]];
  if (timeOnly && along === "name") check.add(where, `a ${chart} chart runs along time (along: ${INSIGHTS_ALONG.slice(1).join(", ")})`);
  if (!oneOf(INSIGHTS_UNITS, unit)) check.add(`${where}.unit`, `one of ${INSIGHTS_UNITS.join(", ")}`);
  check.currency(block["currency"], `${where}.currency`, unit);
  if (typeof estimated !== "boolean") check.add(`${where}.estimated`, "true or false");
  const points = check.items(block["points"], `${where}.points`, INSIGHTS_ANSWER_LIMITS.points[along === "name" ? "name" : "time"], 1);
  const names = points.filter((p): p is string => typeof p === "string");
  if (names.length !== points.length) check.add(`${where}.points`, "texts");
  else if (along === "name" && names.some((p) => !p || longer(p, 100))) check.add(`${where}.points`, "names of 1 to 100 characters");
  else if (along !== "name" && !names.every((p) => isPoint(along as string, p)))
    check.add(`${where}.points`, "points along time look like 2026-12-18, 2026-12, 2026-Q4 or 2026");
  else if (new Set(names).size !== names.length) check.add(`${where}.points`, "a point is there twice");
  else if (along !== "name" && names.some((p, i) => i > 0 && p < (names[i - 1] as string)))
    check.add(`${where}.points`, "points along time are in their order");
  check.items(block["series"], `${where}.series`, most, 1).forEach((series, n) => {
    const at = `${where}.series.${n}`;
    if (!isObject(series)) return check.add(at, "an object with label and values");
    check.texts(series, at, { label: 60 }, {}, ["values"]);
    if (series["label"] === "") check.add(`${at}.label`, "needs text");
    const values = series["values"];
    if (!Array.isArray(values) || (points.length && values.length !== points.length)) check.add(`${at}.values`, "one value per point");
    else if (!values.every((v) => v === null || (isNumber(v) && Math.abs(v) <= MAX_AMOUNT)))
      check.add(`${at}.values`, "numbers, or null for what isn't known");
    else if (chart === "donut" && values.some((v) => v !== null && v < 0)) check.add(`${at}.values`, "parts of a whole can't be negative");
  });
}

function checkContent(check: Checker, answer: Loose): void {
  const kind = check.kind as "widget" | "report";
  check.text(answer["title"], "title", 100, true);
  const blocks = check.items(answer["blocks"], "blocks", INSIGHTS_ANSWER_LIMITS.blocks[kind], 1);
  blocks.forEach((block, n) => {
    if (!isObject(block) || !oneOf(INSIGHTS_BLOCKS, block["type"])) check.add(`blocks.${n}.type`, `one of ${INSIGHTS_BLOCKS.join(", ")}`);
    else checkBlock(check, `blocks.${n}`, block);
  });
  const most = INSIGHTS_ANSWER_LIMITS.charts[kind];
  if (blocks.filter((b) => isObject(b) && b["type"] === "chart").length > most) check.add("blocks", `at most ${most} charts in a ${kind}`);
}

const CHECKS: Record<InsightsKind, (check: Checker, answer: Loose) => void> = {
  metric(check, answer) {
    const [first, last] = [dayNumber(check.request["from"]), dayNumber(check.request["to"])];
    const seen = new Set<string>();
    check.items(answer["values"], "values", INSIGHTS_ANSWER_LIMITS.values).forEach((item, n) => {
      const where = `values.${n}`;
      if (!isObject(item)) return check.add(where, "an object with day and value");
      const day = dayNumber(item["day"]);
      if (day === undefined) check.add(`${where}.day`, "a day like 2026-12-18");
      else if (first !== undefined && last !== undefined && (day < first || day > last)) check.add(`${where}.day`, "a day that wasn't asked for");
      else if (seen.has(item["day"] as string)) check.add(`${where}.day`, "a day is there twice");
      else seen.add(item["day"] as string);
      const value = item["value"];
      if (value !== null && !(isNumber(value) && Math.abs(value) <= MAX_AMOUNT))
        check.add(`${where}.value`, "required: a number, or null for a day that isn't known");
    });
    check.currency(answer["currency"], "currency", check.spec.unit);
  },
  dimension(check, answer) {
    const names = new Set(check.known ?? []);
    const { labels: limit, labelsPerRecording } = INSIGHTS_ANSWER_LIMITS;
    check.items(answer["values"] === undefined ? [] : answer["values"], "values", limit).forEach((item, n) => {
      const where = `values.${n}`;
      if (!isObject(item)) return check.add(where, "an object with id and label");
      const { id, label } = item;
      if (typeof id !== "string" || !INSIGHTS_LABEL_ID.test(id))
        check.add(`${where}.id`, "1-64 lower case letters, digits, _ . and -, starting with a letter or digit");
      else names.add(id);
      if (typeof label !== "string" || !label || longer(label, 200) || !plainText(label, 60)) check.add(`${where}.label`, "text of 1 to 200 characters");
    });
    if (names.size > limit) check.add("values", `at most ${limit} labels for the whole library`);
    const labels = answer["labels"] === undefined ? {} : answer["labels"];
    if (!isObject(labels)) return check.add("labels", "an object: recording ref, then a list of label ids");
    const most = check.spec.multiple ? labelsPerRecording.multiple : labelsPerRecording.usual;
    const sent = check.refs("recordings");
    for (const [ref, ids] of Object.entries(labels)) {
      const where = `labels.${ref}`;
      if (!sent.has(ref)) check.add(where, "not a recording of this request");
      if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string")) check.add(where, "a list of label ids");
      else if (ids.length > most || new Set(ids).size !== ids.length) check.add(where, `at most ${most} different label${most > 1 ? "s" : ""} for a recording`);
      else if (check.known !== null) {
        const missing = (ids as string[]).find((i) => !names.has(i));
        if (missing !== undefined) check.add(where, `'${missing}' isn't in values`);
      }
    }
  },
  report: checkContent,
  widget: checkContent,
  billing(check, answer) {
    const { charges: most, chargeDays } = INSIGHTS_ANSWER_LIMITS;
    const providers = check.refs("providers");
    const seen = new Set<string>();
    check.items(answer["charges"], "charges", most).forEach((charge, n) => {
      const where = `charges.${n}`;
      if (!isObject(charge)) return check.add(where, `an object with ${INSIGHTS_CHARGE_FIELDS.join(", ")}`);
      const { provider, amount, final = false } = charge;
      if (typeof provider !== "string" || !providers.has(provider)) check.add(`${where}.provider`, "not a provider of this request");
      const [first, last] = [dayNumber(charge["from"]), dayNumber(charge["to"])];
      const same = `${String(provider)} ${String(first)} ${String(last)}`;
      if (first === undefined || last === undefined) check.add(where, "from and to: days like 2026-12-18");
      else if (last < first || last - first > chargeDays) check.add(where, `a charge is for 1 to ${chargeDays} days`);
      else if (seen.has(same)) check.add(where, "the same days are there twice");
      else seen.add(same);
      if (!isNumber(amount) || amount < 0 || amount > 1e9) check.add(`${where}.amount`, "a number from 0 to 1,000,000,000");
      check.currency(charge["currency"], `${where}.currency`, "money");
      if (typeof final !== "boolean") check.add(`${where}.final`, "true or false");
    });
  },
  export(check, answer) {
    const { text, base64 } = answer;
    for (const [name, value] of [["text", text], ["base64", base64]] as const)
      if (!nothing(value) && typeof value !== "string") return check.add(name, "must be text");
    if (nothing(text) === nothing(base64)) return check.add("file", "exactly one of text and base64");
    let size: number;
    if (typeof text === "string") size = new TextEncoder().encode(text).length;
    else {
      const packed = (base64 as string).replace(/\s+/g, "");
      if (packed.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(packed)) return check.add("base64", "can't be read");
      size = (packed.length / 4) * 3 - (packed.endsWith("==") ? 2 : packed.endsWith("=") ? 1 : 0);
    }
    if (!size) check.add("file", "empty");
    else if (size > INSIGHTS_ANSWER_LIMITS.maxFileBytes) check.add("file", `at most ${INSIGHTS_ANSWER_LIMITS.maxFileBytes.toLocaleString("en-US")} bytes`);
  },
};

/**
 * What Sonara would refuse in `answer` to `request` (empty: it would use it): its shape, sizes and ranges, and that its
 * days, recordings and providers are the request's. One problem is enough for Sonara to drop the whole answer.
 *
 * `spec` is the extension's entry in the manifest: its `unit` says whether a metric needs a `currency`, and `multiple` how
 * many labels a recording may have. `known` are the ids of labels sent earlier in the same round of a dimension (names need
 * only be sent once a round); null: they can't be told, so a label without a name is no problem. A number in quotes isn't
 * a number here; in a chart or a progress block Sonara would read one.
 */
export function insightsAnswerProblems(request: InsightsRequest | Loose, answer: unknown,
  spec: Partial<Pick<InsightsExtension, "unit" | "multiple">> = {}, known: readonly string[] | null = []): string[] {
  const kind = (request as Loose)["kind"];
  if (typeof kind !== "string" || !Object.hasOwn(CHECKS, kind)) return [`kind: unknown kind of Insights extension '${String(kind)}'`];
  if (!isObject(answer)) return ["the answer is not a JSON object"];
  let json: string;
  try {
    json = JSON.stringify(answer);
  } catch {
    return ["the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"];
  }
  const sent = JSON.parse(json) as Loose; // checked as Sonara gets it: NaN is null, undefined fields are gone
  const check = new Checker(request as Loose, kind as InsightsKind, spec, known);
  const most = kind === "export" ? INSIGHTS_ANSWER_LIMITS.maxExportResponse : INSIGHTS_ANSWER_LIMITS.maxJsonResponse;
  if (new TextEncoder().encode(json).length > most) check.problems.push(`the answer is larger than ${most.toLocaleString("en-US")} bytes`);
  CHECKS[kind as InsightsKind](check, sent);
  return check.problems;
}
