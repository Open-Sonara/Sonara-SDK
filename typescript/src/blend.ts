/**
 * Sonara Blend (Sonara Phase 42): what a module adds to Blends, shared playlists made from several people's taste (the
 * manifest's `blend_extensions`, permission `blend:extend`).
 *
 * ```ts
 * import { Module } from "sonara-sdk/module";
 *
 * const module = new Module("community.example.calm");
 * module.blendExtension("calm_evening", {
 *   kind: "strategy", label: "Calm evening",
 *   fields: { most: { type: "number", title: "Highest energy", default: 0.5, minimum: 0, maximum: 1 } },
 * }, (request) => {
 *   const most = Number(request.config["most"]);
 *   const scores: Record<string, number> = {};
 *   for (const recording of request.recordings) {
 *     const weights = Object.values(recording.weights);
 *     const liked = weights.reduce((a, b) => a + b, 0) / Math.max(1, weights.length);
 *     scores[recording.ref] = Math.round(liked * ((recording.sound.energy ?? 0.5) <= most ? 1 : 0.3) * 1000) / 1000;
 *   }
 *   return { scores };
 * });
 * const manifest = { ..., minimum_sonara_version: "1.14.0", permissions: ["blend:extend"], blend_extensions: module.blendManifest() };
 * ```
 *
 * - **Kinds** (`BLEND_KINDS`, each with its operation): `compatibility` (`score`), `strategy` (`rank`), `rule`
 *   (`filter`), `voting` (`decide`), `statistics` (`cards`), `challenge` (`questions`) and `artwork` (`draw`) are chosen
 *   per Blend by whoever may change its rules, with the values of `fields` (`request.config`); a Blend uses at most one
 *   of each kind in `BLEND_ONE_PER_BLEND`. A `taste_profile` (`profile`) is different: each person turns it on for
 *   themselves, its request has only `version` and `kind`, and the person's id comes in the `X-Sonara-User` header
 *   (`context.userId`). Its settings belong in the module's own settings panel.
 * - **Calls.** `POST /sonara/v1/blend/<key>/<operation>`, signed like every request, from Sonara's background jobs only.
 *   Sonara waits `timeout_ms` (500-10,000, 5,000 by default) and reads at most 300 KB of JSON (1 MB for a cover).
 * - **What is sent** (privacy). Only participants who turned on "Modules" in their Blend choices (off by default) and,
 *   for some kinds, more (`BLEND_SWITCHES`): compatibility needs "Compatibility" too, statistics "Statistics",
 *   challenges "Statistics" and "Attribution", and anonymous participants are never in a challenge. Guests can't turn
 *   "Modules" on, so they are never sent. Nobody's name, account or role, no titles, no numbers of plays, and not which
 *   Blend it is, its name or how many people are in it. Tastes are proportions (0 to 1); people, recordings, artists and
 *   albums are references (`m1`, `r1`, `a1`, `b1`) that mean something in one request only: never store them. Genres
 *   are names, decades `"1990"`, languages codes, moods and version types slugs, keys Camelot codes; measured sound is
 *   rounded (tempo to 5 BPM, loudness to 2 dB, the rest to a tenth) and confidence to a tenth.
 * - **Answers.** `blendAnswerProblems()` checks one the way Sonara does. Answers are read strictly (a number in quotes
 *   isn't a number; fields Sonara doesn't know are ignored), and when anything in one doesn't fit, or the module doesn't
 *   answer in time or answers with an error, Sonara uses none of it: it does what it does without the extension, and
 *   the Blend shows that the extension didn't answer. Names of people and titles of recordings an answer points at
 *   (`member`, `recording`) are put in by Sonara when somebody looks, as that person may see them.
 * - **Testing.** `sampleBlendRequest()` builds a request of each kind with made-up references, and `harness.blend()`
 *   (`sonara-sdk/testing`) calls an extension as Sonara does and checks its answer.
 */

import {
  BLEND_EXTENSION_KEY, BLEND_KINDS, BLEND_LIMITS, BLEND_PERSONAL_KIND, CONFIG_KEY, type BlendExtension, type BlendKind,
  type ConfigField,
} from "./manifest.js";

/** `version` in every request; goes up when a call changes in a way modules must know. */
export const BLEND_VERSION = 1;
export const BLEND_ONE_PER_BLEND = ["compatibility", "strategy", "voting", "artwork"] as const;
/** Every kind but `taste_profile` has these, then its own (`BLEND_KIND_REQUEST_FIELDS`). */
export const BLEND_REQUEST_FIELDS = ["version", "kind", "blend", "config"] as const;
export const BLEND_BLEND_FIELDS = ["type", "mode"] as const;
export const BLEND_KIND_REQUEST_FIELDS = {
  compatibility: ["participants"], taste_profile: [], strategy: ["participants", "recordings", "length"],
  rule: ["recordings", "length"], voting: ["recordings", "voters"], statistics: ["participants"],
  challenge: ["participants", "recordings", "count"], artwork: ["participants", "size", "colors"],
} as const;
export const BLEND_TASTE_PROFILE_REQUEST_FIELDS = ["version", "kind"] as const;
export const BLEND_RESPONSE_FIELDS = {
  compatibility: ["overall", "categories", "pairs"], taste_profile: ["artists", "genres", "decades", "languages", "moods"],
  strategy: ["scores"], rule: ["exclude"], voting: ["keep"], statistics: ["cards"], challenge: ["questions"], artwork: ["png"],
} as const;
export const BLEND_PARTICIPANT_FIELDS = [
  "ref", "confidence", "artists", "albums", "genres", "subgenres", "decades", "languages", "moods", "keys", "version_types",
  "recordings", "sound", "habits",
] as const;
const ALL = ["artists", "albums", "genres", "subgenres", "decades", "languages", "moods", "keys", "version_types"] as const;
/** The parts of each participant's taste a kind is sent (besides `ref` and `confidence`). */
export const BLEND_PARTS = {
  compatibility: [...ALL, "recordings", "sound", "habits"], strategy: [...ALL, "sound", "habits"], rule: [], voting: [],
  statistics: [...ALL, "sound", "habits"], challenge: [...ALL, "recordings", "sound"],
  artwork: ["genres", "subgenres", "decades", "languages", "moods", "sound"],
} as const;
/** How many of each part a participant is sent at most, the strongest first. */
export const BLEND_TOP = {
  artists: 100, albums: 50, genres: 30, subgenres: 50, decades: 15, languages: 15, moods: 30, keys: 24, version_types: 20,
  recordings: 200,
} as const;
/** The switches a participant needs on for each kind (participants who don't allow it aren't sent at all). */
export const BLEND_SWITCHES = {
  compatibility: ["modules", "compatibility"], strategy: ["modules"], rule: ["modules"], voting: ["modules"],
  statistics: ["modules", "statistics"], challenge: ["modules", "attribution", "statistics"], artwork: ["modules"],
} as const;
export const BLEND_RECORDING_FIELDS = ["ref", "artist", "genres", "decade", "language", "version_type", "in_library", "sound", "weights"] as const;
export const BLEND_VOTED_RECORDING_FIELDS = ["ref", "counts"] as const;
export const BLEND_VOTES = ["like", "love", "dislike", "skip", "more", "less", "veto", "approve", "reject"] as const;
export const BLEND_COMPATIBILITY_CATEGORIES = [
  "artists", "tracks", "genres", "subgenres", "eras", "sound", "languages", "habits", "recordings", "discovery",
] as const;
export const BLEND_PAIR_FIELDS = ["members", "overall", "categories"] as const;
export const BLEND_CARD_FIELDS = ["label", "value", "detail", "member"] as const;
export const BLEND_QUESTION_FIELDS = ["prompt", "options", "correct", "explanation"] as const;
/** Exactly one of them. */
export const BLEND_OPTION_FIELDS = ["text", "member", "recording"] as const;
/** A taste_profile's artists and genres. */
export const BLEND_KNOWN_FIELDS = ["id", "musicbrainz_id", "name", "weight"] as const;
export const BLEND_ANSWER_LIMITS = {
  recordings: 500, cards: 12, questions: 20, options: 6, pairs: 5000, categories: 50, ref: 16, label: 200, detail: 1000,
  prompt: 500, option: 200, explanation: 1000, id: 64, name: 500, weight: 1_000_000,
  profile: { artists: 500, genres: 100, decades: 30, languages: 60, moods: 100 },
  maxJsonResponse: 300_000, maxArtworkResponse: 1_000_000,
} as const;
/** A cover is a square PNG of this many pixels; Sonara asks for 1000. */
export const BLEND_IMAGE_SIZES = { minimum: 256, maximum: 2048 } as const;
/** The types and modes Blends have in Sonara 1.14.0 (`request.blend`); answer for others too, as more may come. */
export const BLEND_TYPES = ["duo", "group", "family", "party", "discovery", "throwback", "genre", "temporary", "custom"] as const;
export const BLEND_MODES = [
  "maximum_compatibility", "balanced", "discovery", "comfort", "equal_representation", "experimental", "nostalgia", "custom",
] as const;

// --- what is sent ------------------------------------------------------------------------------------------------

export interface BlendSound {
  /** To 5 BPM. */
  bpm?: number;
  /** 0 to 1, to a tenth. */
  energy?: number;
  danceability?: number;
  /** dB, to 2. */
  loudness?: number;
}

export interface BlendHabits {
  completion?: number;
  skips?: number;
  repeats?: number;
  discovery?: number;
  diversity?: number;
}

/** One participant's taste: shares from 0 to 1 by reference, name or code, the strongest first (`BLEND_TOP`). */
export interface BlendParticipant {
  /** `m1`, `m2`… */
  ref: string;
  /** 0 to 1, to a tenth: how much Sonara knows about their taste. */
  confidence: number;
  /** `a1`… */
  artists?: Record<string, number>;
  /** `b1`… */
  albums?: Record<string, number>;
  /** Names. */
  genres?: Record<string, number>;
  subgenres?: Record<string, number>;
  /** `"1990"`. */
  decades?: Record<string, number>;
  /** Codes. */
  languages?: Record<string, number>;
  /** Slugs. */
  moods?: Record<string, number>;
  /** Camelot codes (`8A`). */
  keys?: Record<string, number>;
  /** Slugs (original, remix, live…). */
  version_types?: Record<string, number>;
  /** `r1`…: how much they like each, 0 to 1 (compatibility and challenge). */
  recordings?: Record<string, number>;
  sound?: BlendSound;
  habits?: BlendHabits;
}

/** A recording a playlist may be chosen from (strategy, rule) or a question may be about (challenge). */
export interface BlendRecording {
  /** `r1`… */
  ref: string;
  /** `a1`… */
  artist: string | null;
  /** Names. */
  genres: string[];
  /** 1990. */
  decade: number | null;
  language: string | null;
  version_type: string | null;
  in_library: boolean;
  sound: BlendSound;
  /** `m1`…: how much each participant is expected to like it, 0 to 1. */
  weights: Record<string, number>;
}

export interface BlendVotedRecording {
  ref: string;
  /** `BLEND_VOTES`: how many participants who allow extensions said so (only those above 0). */
  counts: Partial<Record<(typeof BLEND_VOTES)[number], number>>;
}

interface RequestBase<K extends BlendKind> {
  version: number;
  kind: K;
  blend: { type: string; mode: string };
  /** The extension's fields as the Blend's owner set them, defaults included. */
  config: Record<string, unknown>;
}

export interface BlendRequests {
  compatibility: RequestBase<"compatibility"> & { participants: BlendParticipant[] };
  /** Only these two: the person's id is `context.userId` (`X-Sonara-User`). */
  taste_profile: { version: number; kind: "taste_profile" };
  strategy: RequestBase<"strategy"> & { participants: BlendParticipant[]; recordings: BlendRecording[]; length: number };
  rule: RequestBase<"rule"> & { recordings: BlendRecording[]; length: number };
  /** `voters`: how many participants who allow extensions may vote. */
  voting: RequestBase<"voting"> & { recordings: BlendVotedRecording[]; voters: number };
  statistics: RequestBase<"statistics"> & { participants: BlendParticipant[] };
  /** `count`: questions wanted, 1 to 20. */
  challenge: RequestBase<"challenge"> & { participants: BlendParticipant[]; recordings: BlendRecording[]; count: number };
  /** `size`: pixels, 256 to 2048; `colors`: up to 12 `#rrggbb` Sonara would use (may be empty). */
  artwork: RequestBase<"artwork"> & { participants: BlendParticipant[]; size: number; colors: string[] };
}
export type BlendRequest = BlendRequests[BlendKind];

// --- what may come back -----------------------------------------------------------------------------------------

/** 0 to 100; null: not enough to say. */
export type BlendScore = number | null;
export type BlendCategories = Partial<Record<(typeof BLEND_COMPATIBILITY_CATEGORIES)[number], BlendScore>>;

export interface BlendCard {
  /** Plain text, shown up to 60 characters. */
  label: string;
  /** Shown up to 80 characters. */
  value: string | number;
  /** Shown up to 200 characters. */
  detail?: string | null;
  /** A card about one participant (`m1`). */
  member?: string | null;
}

/** Exactly one of `text`, `member` and `recording`. */
export type BlendOption = { text: string } | { member: string } | { recording: string };

export interface BlendQuestion {
  prompt: string;
  /** 2 to 6, all different. */
  options: BlendOption[];
  /** The right option's index. */
  correct: number;
  explanation?: string | null;
}

/** An artist or genre a taste_profile names: by its id in Sonara, its MusicBrainz id or its name (what this server
 * doesn't have is left out; a name several artists have stands for none of them). */
export interface BlendKnownItem {
  id?: string | null;
  musicbrainz_id?: string | null;
  name?: string | null;
  /** 0 to 1,000,000; Sonara turns weights into shares. */
  weight: number;
}

export interface BlendAnswers {
  compatibility: { overall: BlendScore; categories?: BlendCategories; pairs?: { members: [string, string]; overall?: BlendScore; categories?: BlendCategories }[] };
  taste_profile: { artists?: BlendKnownItem[]; genres?: BlendKnownItem[]; decades?: Record<string, number>; languages?: Record<string, number>; moods?: Record<string, number> };
  /** Recording ref: 0 to 1; one left out counts as 0. */
  strategy: { scores: Record<string, number> };
  /** Recording refs that may not be in the playlist. */
  rule: { exclude: string[] };
  /** Recording ref: stays or goes; one left out follows the Blend's own rule. */
  voting: { keep: Record<string, boolean> };
  statistics: { cards: BlendCard[] };
  challenge: { questions: BlendQuestion[] };
  /** Base64 of a square PNG of 256 to 2048 pixels; Sonara draws it again and keeps the pixels only. */
  artwork: { png: string };
}

/** Who and what a call is for: the extension, and the person a `taste_profile` is asked about (`X-Sonara-User`). */
export interface BlendContext {
  key: string;
  kind: BlendKind;
  userId: string | null;
  headers: Record<string, string>;
}

type Awaitable<T> = T | Promise<T>;
/** Answers one call: the kind's answer (an `artwork` handler may return the PNG's bytes). */
export type BlendHandler<K extends BlendKind = BlendKind> = (request: BlendRequests[K], context: BlendContext) =>
  Awaitable<BlendAnswers[K] | (K extends "artwork" ? Uint8Array : never)>;

/** The manifest entry of one extension. Throws for a key, kind or fields Sonara would never take; `checkManifest()`
 * checks the rest. */
export function blendExtensionSpec(key: string, spec: Omit<BlendExtension, "key">): BlendExtension {
  if (!BLEND_EXTENSION_KEY.test(key)) throw new Error(`Blend extension key '${key}': 2-32 lower case letters, digits and _, starting with a letter`);
  if (!Object.hasOwn(BLEND_KINDS, spec.kind)) throw new Error(`Blend extension '${key}': kind is one of ${Object.keys(BLEND_KINDS).join(", ")}`);
  const fields: Record<string, ConfigField> = { ...(spec.fields ?? {}) };
  const names = Object.keys(fields);
  if (spec.kind === BLEND_PERSONAL_KIND && names.length) throw new Error(`Blend extension '${key}': a taste_profile has no fields (use a settings panel)`);
  if (names.length > BLEND_LIMITS.fields || !names.every((n) => CONFIG_KEY.test(n)))
    throw new Error(`Blend extension '${key}': at most ${BLEND_LIMITS.fields} fields named in lower case`);
  const out: BlendExtension = { key, kind: spec.kind, label: spec.label };
  if (spec.description !== undefined) out.description = spec.description;
  if (names.length) out.fields = fields;
  if (spec.timeout_ms !== undefined) out.timeout_ms = spec.timeout_ms;
  return out;
}

const base64Alphabet = /^[A-Za-z0-9+/]*={0,2}$/;

/** An `artwork` answer from a PNG's bytes (a handler may also return the bytes themselves). */
export function pngAnswer(png: Uint8Array): BlendAnswers["artwork"] {
  let binary = "";
  for (let i = 0; i < png.length; i += 0x8000) binary += String.fromCharCode(...png.subarray(i, i + 0x8000));
  return { png: btoa(binary) };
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

/** A PNG's width and height from its header, or undefined when it isn't a PNG. Sonara also decodes the whole picture. */
export function pngSize(data: Uint8Array): { width: number; height: number } | undefined {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  if (data.length < 33 || head.some((byte, i) => data[i] !== byte)) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (crc32(data.subarray(12, 29)) !== view.getUint32(29)) return undefined;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

// --- made-up requests for tests -----------------------------------------------------------------------------------

const GENRES = ["Rock", "Pop", "Electronic", "Jazz", "Hip hop", "Folk", "Soul", "Classical"];
const SUBGENRES = ["Indie rock", "Synth-pop", "House", "Bebop", "Trap", "Chamber folk", "Neo soul", "Baroque"];
const LANGUAGES = ["en", "es", "fr", "ja", "de"];
const MOODS = ["calm", "energetic", "happy", "melancholic", "romantic"];
const KEYS = ["8A", "8B", "5A", "11B", "2A", "9B"];
const VERSION_TYPES = ["original", "remix", "live", "acoustic"];
const DECADES = ["1970", "1980", "1990", "2000", "2010", "2020"];
const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Made-up shares that add up to about 1, different for each person. */
function shares(names: readonly string[], person: number, top: number): Record<string, number> {
  const picked = Array.from({ length: Math.min(names.length, top, 4) }, (_, i) => names[(person + i) % names.length] as string);
  const total = (picked.length * (picked.length + 1)) / 2;
  return Object.fromEntries(picked.map((name, i) => [name, round((picked.length - i) / total)]));
}

function participant(kind: Exclude<BlendKind, "taste_profile">, person: number, recordings: number): BlendParticipant {
  const out: Record<string, unknown> = { ref: `m${person}`, confidence: round(Math.min(1, 0.4 + 0.2 * person), 1) };
  const madeUp: Record<string, readonly string[]> = {
    artists: Array.from({ length: 6 }, (_, i) => `a${i + 1}`), albums: Array.from({ length: 4 }, (_, i) => `b${i + 1}`),
    genres: GENRES, subgenres: SUBGENRES, decades: DECADES, languages: LANGUAGES, moods: MOODS, keys: KEYS, version_types: VERSION_TYPES,
  };
  for (const part of BLEND_PARTS[kind] as readonly string[]) {
    const names = madeUp[part];
    if (names) out[part] = shares(names, person, BLEND_TOP[part as keyof typeof BLEND_TOP]);
    else if (part === "recordings") {
      // some of the request's recordings, and two that are only liked
      const liked: Record<string, number> = {};
      for (let i = 1; i < recordings + 3; i++) if ((i + person) % 5 !== 0) liked[`r${i}`] = round(1 - ((i + person) % 5) / 5);
      out[part] = liked;
    } else if (part === "sound") out[part] = { bpm: 100 + 5 * person, energy: round(0.3 + 0.1 * person, 1), danceability: 0.6, loudness: -8 };
    else if (part === "habits") out[part] = { completion: 0.8, skips: 0.2, repeats: 0.3, discovery: round(0.1 * person, 1), diversity: 0.6 };
  }
  return out as unknown as BlendParticipant;
}

function recording(n: number, people: number): BlendRecording {
  const weights: Record<string, number> = {};
  for (let p = 1; p <= people; p++) weights[`m${p}`] = round(((n + p) % 7) / 7);
  return {
    ref: `r${n}`, artist: `a${((n - 1) % 4) + 1}`, genres: [GENRES[n % GENRES.length] as string],
    decade: Number(DECADES[n % DECADES.length]), language: LANGUAGES[n % LANGUAGES.length] as string,
    version_type: VERSION_TYPES[n % VERSION_TYPES.length] as string, in_library: n % 3 !== 0,
    sound: { bpm: 90 + 5 * (n % 8), energy: round((n % 10) / 10, 1), danceability: 0.5, loudness: -10 }, weights,
  };
}

export interface SampleOptions {
  /** The extension's settings as the Blend's owner chose them (`harness.blend()` fills in the fields' defaults). */
  config?: Record<string, unknown>;
  participants?: number;
  recordings?: number;
  blendType?: string;
  mode?: string;
  length?: number;
  count?: number;
  size?: number;
  colors?: string[];
}

/** A request of `kind` as Sonara sends it, with made-up references (`m1`…, `r1`…, `a1`…, `b1`…), for tests. */
export function sampleBlendRequest<K extends BlendKind>(kind: K, options: SampleOptions = {}): BlendRequests[K] {
  if (!Object.hasOwn(BLEND_KINDS, kind)) throw new Error(`unknown kind of Blend extension '${kind}' (one of ${Object.keys(BLEND_KINDS).join(", ")})`);
  if (kind === BLEND_PERSONAL_KIND) return { version: BLEND_VERSION, kind } as BlendRequests[K];
  const people = options.participants ?? 3;
  const recordings = options.recordings ?? 8;
  if (people < (kind === "compatibility" ? 2 : 1)) throw new Error("Sonara asks about one participant at least (compatibility: two)");
  if (recordings < 1 || recordings > BLEND_ANSWER_LIMITS.recordings) throw new Error(`1 to ${BLEND_ANSWER_LIMITS.recordings} recordings`);
  const k = kind as Exclude<BlendKind, "taste_profile">;
  const request: Record<string, unknown> = {
    version: BLEND_VERSION, kind, blend: { type: options.blendType ?? "group", mode: options.mode ?? "balanced" }, config: { ...(options.config ?? {}) },
  };
  if (BLEND_PARTS[k].length) request["participants"] = Array.from({ length: people }, (_, p) => participant(k, p + 1, recordings));
  if (k === "strategy" || k === "rule" || k === "challenge") request["recordings"] = Array.from({ length: recordings }, (_, n) => recording(n + 1, people));
  if (k === "strategy" || k === "rule") request["length"] = options.length ?? 50;
  else if (k === "challenge") request["count"] = Math.min(BLEND_ANSWER_LIMITS.questions, Math.max(1, options.count ?? 5));
  else if (k === "voting") {
    request["recordings"] = Array.from({ length: recordings }, (_, i) => {
      const n = i + 1;
      const counts: Record<string, number> = {};
      for (let j = 0; j < 2; j++) counts[BLEND_VOTES[(n + j) % 4] as string] = ((n + j) % people) + 1;
      return { ref: `r${n}`, counts };
    });
    request["voters"] = people;
  } else if (k === "artwork") {
    request["size"] = Math.min(BLEND_IMAGE_SIZES.maximum, Math.max(BLEND_IMAGE_SIZES.minimum, options.size ?? 1000));
    request["colors"] = (options.colors ?? ["#1d4ed8", "#f59e0b", "#10b981"]).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c)).slice(0, 12);
  }
  return request as unknown as BlendRequests[K];
}

// --- checking an answer the way Sonara does -----------------------------------------------------------------------

const HIDDEN = "script|style|template|noscript|iframe|object|embed|svg|math|head|title|textarea|select";
const BLOCKS = "br|p|div|li|ul|ol|tr|td|th|table|h[1-6]|blockquote|pre|section|article|header|footer|hr|dd|dt";
const ENTITIES: Record<string, string> = {
  amp: "&", AMP: "&", lt: "<", LT: "<", gt: ">", GT: ">", quot: '"', QUOT: '"', apos: "'", nbsp: "\u00a0",
};
/** What HTML makes of `&#128;` to `&#159;` (Windows-1252), as Sonara's parser does. */
const WINDOWS_1252 = "\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178";

/** A numeric character reference the way HTML (and Sonara's parser) reads it. */
function numericReference(code: number): string {
  if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff || Number.isNaN(code)) return "\ufffd";
  if (code === 0x0d) return "\r";
  if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252[code - 0x80] as string;
  const invisible = (code >= 0x01 && code <= 0x08) || code === 0x0b || (code >= 0x0e && code <= 0x1f) || code === 0x7f ||
    (code >= 0xfdd0 && code <= 0xfdef) || (code & 0xfffe) === 0xfffe;
  return invisible ? "" : String.fromCodePoint(code);
}

/** About what Sonara shows of a module's text: markup dropped (with what scripts and styles hold), numeric and the
 * common named character references decoded, invisible and control characters gone, on one line, cut at `limit`
 * characters. (Sonara parses the HTML and knows every named reference; this is close enough to tell empty text and
 * repeated options apart.) */
export function plainText(value: string, limit: number): string {
  let text = value
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(new RegExp(`<(${HIDDEN})\\b[^>]*>[\\s\\S]*?</\\1\\s*>`, "gi"), "")
    .replace(new RegExp(`</?(?:${BLOCKS})\\b[^>]*>`, "gi"), " ")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([A-Za-z]+);)/g, (whole, hex?: string, decimal?: string, name?: string) =>
      name !== undefined ? (ENTITIES[name] ?? whole) : numericReference(hex !== undefined ? parseInt(hex, 16) : parseInt(decimal as string, 10)))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, (c) => ("\t\n\r".includes(c) ? c : " "))
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > limit) text = `${text.slice(0, limit - 1).trimEnd()}\u2026`;
  return text;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
type Loose = Record<string, unknown>;

class Checker {
  readonly problems: string[] = [];
  readonly people = new Set<string>();
  readonly recordings = new Set<string>();

  constructor(request: Loose) {
    const participants = Array.isArray(request["participants"]) ? request["participants"] : [];
    for (const person of participants) {
      if (!isObject(person)) continue;
      if (typeof person["ref"] === "string") this.people.add(person["ref"]);
      if (isObject(person["recordings"])) for (const ref of Object.keys(person["recordings"])) this.recordings.add(ref);
    }
    for (const item of Array.isArray(request["recordings"]) ? request["recordings"] : [])
      if (isObject(item) && typeof item["ref"] === "string") this.recordings.add(item["ref"]);
  }

  add(where: string, problem: string): void {
    this.problems.push(`${where}: ${problem}`);
  }

  ref(value: unknown, where: string): value is string {
    if (typeof value === "string" && value.length <= BLEND_ANSWER_LIMITS.ref) return true;
    this.add(where, `a reference of at most ${BLEND_ANSWER_LIMITS.ref} characters`);
    return false;
  }

  person(value: unknown, where: string): void {
    if (this.ref(value, where) && !this.people.has(value)) this.add(where, "not a participant of this request");
  }

  recording(value: unknown, where: string): void {
    if (this.ref(value, where) && !this.recordings.has(value)) this.add(where, "not a recording of this request");
  }

  text(value: unknown, where: string, limit: number, shown: number, optional = false): void {
    if ((value === null || value === undefined) && optional) return;
    if (typeof value !== "string" || value.length < (optional ? 0 : 1) || value.length > limit)
      this.add(where, `text of ${optional ? "at most" : "1 to"} ${limit} characters`);
    else if (!optional && !plainText(value, shown)) this.add(where, "needs text");
  }

  score(value: unknown, where: string, highest: number): void {
    if (value !== null && value !== undefined && !(isNumber(value) && value >= 0 && value <= highest))
      this.add(where, `a number from 0 to ${highest}, or null`);
  }

  /** `answer[name]` when it is a list or an object of `least` to `most` entries, else undefined. Missing and not
   * `required`: empty (an explicit null isn't). */
  items(answer: Loose, name: string, list: boolean, most: number, required = true, least = 0): unknown[] | Loose | undefined {
    if (!(name in answer) && !required) return list ? [] : {};
    const value = answer[name];
    const noun = list ? "a list" : "an object";
    if (list ? !Array.isArray(value) : !isObject(value)) {
      this.add(name, name in answer ? `must be ${noun}` : `required: ${noun}`);
      return undefined;
    }
    const size = list ? (value as unknown[]).length : Object.keys(value as Loose).length;
    if (size < least || size > most) {
      this.add(name, `${noun} of ${least} to ${most} entries`);
      return undefined;
    }
    return value as unknown[] | Loose;
  }

  categories(value: unknown, where: string): void {
    if (!isObject(value) || Object.keys(value).length > BLEND_ANSWER_LIMITS.categories) {
      this.add(where, `an object of at most ${BLEND_ANSWER_LIMITS.categories} categories`);
      return;
    }
    for (const [code, score] of Object.entries(value)) {
      if (!(BLEND_COMPATIBILITY_CATEGORIES as readonly string[]).includes(code)) this.add(where, `unknown category '${code}'`);
      this.score(score, `${where}.${code}`, 100);
    }
  }
}

const CHECKS: Record<BlendKind, (check: Checker, answer: Loose) => void> = {
  compatibility(check, answer) {
    if (!("overall" in answer)) check.add("overall", "required (a number from 0 to 100, or null)");
    check.score(answer["overall"], "overall", 100);
    if ("categories" in answer) check.categories(answer["categories"], "categories");
    const seen: string[] = [];
    ((check.items(answer, "pairs", true, BLEND_ANSWER_LIMITS.pairs, false) ?? []) as unknown[]).forEach((pair, n) => {
      const where = `pairs.${n}`;
      if (!isObject(pair)) return check.add(where, "an object with members");
      const members = pair["members"];
      if (!Array.isArray(members) || members.length !== 2) check.add(`${where}.members`, "a list of two participants");
      else {
        members.forEach((member, i) => check.person(member, `${where}.members.${i}`));
        if (members.every((m) => typeof m === "string")) {
          const both = [...new Set(members as string[])].sort().join("\u0000");
          if (new Set(members).size !== 2 || seen.includes(both)) check.add(where, "the same people twice");
          seen.push(both);
        }
      }
      check.score(pair["overall"], `${where}.overall`, 100);
      if ("categories" in pair) check.categories(pair["categories"], `${where}.categories`);
    });
  },
  strategy(check, answer) {
    for (const [ref, score] of Object.entries((check.items(answer, "scores", false, BLEND_ANSWER_LIMITS.recordings, true, 1) ?? {}) as Loose)) {
      check.recording(ref, "scores");
      if (!(isNumber(score) && score >= 0 && score <= 1)) check.add(`scores.${ref}`, "a number from 0 to 1");
    }
  },
  rule(check, answer) {
    ((check.items(answer, "exclude", true, BLEND_ANSWER_LIMITS.recordings) ?? []) as unknown[]).forEach((ref, n) => check.recording(ref, `exclude.${n}`));
  },
  voting(check, answer) {
    for (const [ref, keep] of Object.entries((check.items(answer, "keep", false, BLEND_ANSWER_LIMITS.recordings) ?? {}) as Loose)) {
      check.recording(ref, "keep");
      if (typeof keep !== "boolean") check.add(`keep.${ref}`, "true or false");
    }
  },
  statistics(check, answer) {
    ((check.items(answer, "cards", true, BLEND_ANSWER_LIMITS.cards) ?? []) as unknown[]).forEach((card, n) => {
      const where = `cards.${n}`;
      if (!isObject(card)) return check.add(where, "an object with label and value");
      check.text(card["label"], `${where}.label`, BLEND_ANSWER_LIMITS.label, 60);
      const value = card["value"];
      if (typeof value === "string") {
        if (!plainText(value, 80)) check.add(`${where}.value`, "needs text");
      } else if (!isNumber(value)) check.add(`${where}.value`, "text or a number");
      check.text(card["detail"], `${where}.detail`, BLEND_ANSWER_LIMITS.detail, 200, true);
      const member = card["member"];
      // "" is about nobody, like null
      if (member !== null && member !== undefined && check.ref(member, `${where}.member`) && member && !check.people.has(member))
        check.add(`${where}.member`, "not a participant of this request");
    });
  },
  challenge(check, answer) {
    ((check.items(answer, "questions", true, BLEND_ANSWER_LIMITS.questions) ?? []) as unknown[]).forEach((question, n) => {
      const where = `questions.${n}`;
      if (!isObject(question)) return check.add(where, "an object with prompt, options and correct");
      check.text(question["prompt"], `${where}.prompt`, BLEND_ANSWER_LIMITS.prompt, 200);
      let options = question["options"];
      if (!Array.isArray(options) || options.length < 2 || options.length > BLEND_ANSWER_LIMITS.options) {
        check.add(`${where}.options`, `a list of 2 to ${BLEND_ANSWER_LIMITS.options} options`);
        options = [];
      }
      const given: string[] = [];
      (options as unknown[]).forEach((option, i) => {
        const at = `${where}.options.${i}`;
        if (!isObject(option)) return check.add(at, "an object with text, member or recording");
        const set = BLEND_OPTION_FIELDS.filter((name) => option[name] !== null && option[name] !== undefined);
        if (set.length !== 1) return check.add(at, "one of text, member and recording");
        const name = set[0] as (typeof BLEND_OPTION_FIELDS)[number];
        let value = option[name];
        if (name === "member") check.person(value, at);
        else if (name === "recording") check.recording(value, at);
        else {
          check.text(value, at, BLEND_ANSWER_LIMITS.option, 120);
          if (typeof value === "string") value = plainText(value, 120);
        }
        given.push(`${name}\u0000${JSON.stringify(value)}`);
      });
      if (new Set(given).size !== given.length) check.add(where, "an option is there twice");
      const correct = question["correct"];
      if (!isNumber(correct) || !Number.isInteger(correct) || correct < 0 || correct >= BLEND_ANSWER_LIMITS.options)
        check.add(`${where}.correct`, `the index of the right option (a whole number from 0 to ${BLEND_ANSWER_LIMITS.options - 1})`);
      else if ((options as unknown[]).length && correct >= (options as unknown[]).length) check.add(`${where}.correct`, "no such option");
      check.text(question["explanation"], `${where}.explanation`, BLEND_ANSWER_LIMITS.explanation, 300, true);
    });
  },
  artwork(check, answer) {
    const png = answer["png"];
    if (typeof png !== "string" || !png) return check.add("png", "base64 of a PNG is required");
    if (png.length % 4 !== 0 || !base64Alphabet.test(png)) return check.add("png", "not a picture Sonara can read");
    const size = pngSize(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)));
    if (!size) return check.add("png", "not a PNG");
    const { minimum, maximum } = BLEND_IMAGE_SIZES;
    if (size.width !== size.height || size.width < minimum || size.width > maximum) check.add("png", `a square of ${minimum} to ${maximum} pixels`);
  },
  taste_profile(check, answer) {
    for (const name of ["artists", "genres"] as const) {
      ((check.items(answer, name, true, BLEND_ANSWER_LIMITS.profile[name], false) ?? []) as unknown[]).forEach((item, n) => {
        const where = `${name}.${n}`;
        if (!isObject(item)) return check.add(where, "an object with weight and id, musicbrainz_id or name");
        for (const [field, limit] of [["id", 64], ["musicbrainz_id", 64], ["name", 500]] as const) check.text(item[field], `${where}.${field}`, limit, limit, true);
        const weight = item["weight"];
        if (!(isNumber(weight) && weight >= 0 && weight <= BLEND_ANSWER_LIMITS.weight))
          check.add(`${where}.weight`, `required: a number from 0 to ${BLEND_ANSWER_LIMITS.weight.toLocaleString("en-US")}`);
      });
    }
    for (const name of ["decades", "languages", "moods"] as const) {
      for (const [value, weight] of Object.entries((check.items(answer, name, false, BLEND_ANSWER_LIMITS.profile[name], false) ?? {}) as Loose)) {
        if (name === "decades" && !/^(1[89]|20)\d0$/.test(value)) check.add("decades", "years like 1990");
        if (!(isNumber(weight) && weight >= 0 && weight <= BLEND_ANSWER_LIMITS.weight))
          check.add(`${name}.${value}`, `a number from 0 to ${BLEND_ANSWER_LIMITS.weight.toLocaleString("en-US")}`);
      }
    }
  },
};

/** What Sonara would refuse in `answer` to `request` (empty: it would use it): its shape, sizes and ranges, and that
 * every reference is one of the request's. One problem is enough for Sonara to drop the whole answer. */
export function blendAnswerProblems(request: BlendRequest | Loose, answer: unknown): string[] {
  const kind = (request as Loose)["kind"];
  if (typeof kind !== "string" || !Object.hasOwn(CHECKS, kind)) return [`kind: unknown kind of Blend extension '${String(kind)}'`];
  if (!isObject(answer)) return ["the answer is not a JSON object"];
  let json: string;
  try {
    json = JSON.stringify(answer);
  } catch {
    return ["the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"];
  }
  const sent = JSON.parse(json) as Loose; // checked as Sonara gets it: NaN is null, undefined fields are gone
  const check = new Checker(request as Loose);
  const most = kind === "artwork" ? BLEND_ANSWER_LIMITS.maxArtworkResponse : BLEND_ANSWER_LIMITS.maxJsonResponse;
  if (new TextEncoder().encode(json).length > most) check.problems.push(`the answer is larger than ${most.toLocaleString("en-US")} bytes`);
  CHECKS[kind as BlendKind](check, sent);
  return check.problems;
}
