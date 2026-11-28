/**
 * Declarative interface blocks: the only content Sonara shows for modules (no HTML, no script). Also the answer
 * to seek bar marker requests (`markers`).
 */

/** Every block but `columns` (columns can't contain columns). */
export type InnerBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string }
  | { type: "stats"; items: { type: "stat"; label: string; value: string; hint?: string }[] }
  | { type: "list"; items: ListItem[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "tracks"; track_ids: string[] }
  | { type: "badge"; text: string; tone: Tone }
  | { type: "link"; text: string; href: string }
  | { type: "button"; text: string; action: string }
  | { type: "divider" }
  | { type: "chips"; items: Chip[] }
  | { type: "properties"; items: Property[] }
  | { type: "progress"; label: string; value: number; max: number; hint?: string }
  | { type: "callout"; tone: Tone; title?: string; text: string }
  | { type: "albums"; album_ids: string[] }
  | { type: "artists"; artist_ids: string[] }
  | { type: "input"; action: string; placeholder: string; button: string; value?: string };

export type Block = InnerBlock | { type: "columns"; columns: InnerBlock[][] };

export type Tone = "neutral" | "good" | "warning" | "bad";
export type MarkerKind = "chapter" | "cue" | "highlight";

export interface ListItem {
  title: string;
  subtitle?: string;
  href?: string;
  track_id?: string;
  badge?: string;
}

export interface Chip {
  text: string;
  href?: string;
}

export interface Property {
  label: string;
  value: string;
  href?: string;
}

export interface Page {
  title?: string;
  blocks: Block[];
  refresh_s?: number;
}

export interface ActionResult {
  message: string;
  blocks: Block[];
}

export interface Marker {
  position_ms: number;
  label: string;
  kind: MarkerKind;
}

export interface MarkerRange {
  start_ms: number;
  end_ms: number;
  label: string;
  tone: Tone;
}

/** The answer to `GET /sonara/v1/ui<source>?track_id=…` for a `seek_bar_markers` item. */
export interface MarkerSet {
  markers: Marker[];
  ranges: MarkerRange[];
}

function href(value: string): string {
  if (!(value.startsWith("https://") || value.startsWith("/"))) throw new Error("links must be https:// addresses or Sonara paths");
  return value;
}

export function page(title: string | null, blocks: Block[], refreshS?: number): Page {
  const out: Page = { blocks };
  if (title) out.title = title;
  if (refreshS) out.refresh_s = refreshS;
  return out;
}

export const heading = (text: string): InnerBlock => ({ type: "heading", text: text.slice(0, 120) });
export const text = (value: string): InnerBlock => ({ type: "text", text: value.slice(0, 2000) });

/** `stats(["Files", "42"], ["Errors", "0", "since noon"])` */
export function stats(...items: [string, string, string?][]): InnerBlock {
  return {
    type: "stats",
    items: items.slice(0, 8).map(([label, value, hint]) => ({
      type: "stat" as const,
      label: label.slice(0, 60),
      value: value.slice(0, 40),
      ...(hint ? { hint: hint.slice(0, 120) } : {}),
    })),
  };
}

export const list = (...items: ListItem[]): InnerBlock => ({ type: "list", items: items.slice(0, 50) });

export function item(title: string, subtitle?: string, extra: Omit<ListItem, "title" | "subtitle"> = {}): ListItem {
  const out: ListItem = { title: title.slice(0, 120) };
  if (subtitle !== undefined) out.subtitle = subtitle;
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) (out as unknown as Record<string, string>)[key] = value;
  return out;
}

export const table = (columns: string[], rows: string[][]): InnerBlock => ({
  type: "table",
  columns: columns.slice(0, 8),
  rows: rows.slice(0, 100).map((row) => row.slice(0, 8).map((cell) => String(cell).slice(0, 200))),
});

export const tracks = (...trackIds: string[]): InnerBlock => ({ type: "tracks", track_ids: trackIds.slice(0, 100) });
export const badge = (value: string, tone: Tone = "neutral"): InnerBlock => ({ type: "badge", text: value.slice(0, 30), tone });

export function link(value: string, url: string): InnerBlock {
  return { type: "link", text: value.slice(0, 120), href: href(url) };
}

export const button = (value: string, action: string): InnerBlock => ({ type: "button", text: value.slice(0, 60), action });
export const divider = (): InnerBlock => ({ type: "divider" });

/** `chips("FLAC", ["Jazz", "/genres/jazz"])`: short labels, each optionally a link. */
export function chips(...items: (string | [string, string])[]): InnerBlock {
  return {
    type: "chips",
    items: items.slice(0, 20).map((chip) => {
      const [label, url] = typeof chip === "string" ? [chip, undefined] : chip;
      return { text: label.slice(0, 40), ...(url ? { href: href(url) } : {}) };
    }),
  };
}

/** `properties(["Pressing", "1959, Columbia"], ["Label", "Columbia", "https://example.org"])`: labels and values, each value optionally a link. */
export function properties(...items: [string, string, string?][]): InnerBlock {
  return {
    type: "properties",
    items: items.slice(0, 30).map(([label, value, url]) => ({ label: label.slice(0, 60), value: value.slice(0, 300), ...(url ? { href: href(url) } : {}) })),
  };
}

/** `progress("Scanned", 42, 100, "42 of 100 folders")` */
export function progress(label: string, value: number, max = 100, hint?: string): InnerBlock {
  if (!(value >= 0) || !(max > 0)) throw new Error("progress needs a value of at least 0 and a maximum above 0");
  return { type: "progress", label: label.slice(0, 80), value, max, ...(hint ? { hint: hint.slice(0, 120) } : {}) };
}

export function callout(value: string, tone: Tone = "neutral", title?: string): InnerBlock {
  return { type: "callout", tone, ...(title ? { title: title.slice(0, 100) } : {}), text: value.slice(0, 1000) };
}

/** Sonara's own album cards. */
export const albums = (...albumIds: string[]): InnerBlock => ({ type: "albums", album_ids: albumIds.slice(0, 50) });
/** Sonara's own artist cards. */
export const artists = (...artistIds: string[]): InnerBlock => ({ type: "artists", artist_ids: artistIds.slice(0, 50) });

/** A text field and a button: runs the page action `action` with what was typed as `value`. */
export function input(action: string, buttonText: string, options: { placeholder?: string; value?: string } = {}): InnerBlock {
  return {
    type: "input",
    action,
    placeholder: (options.placeholder ?? "").slice(0, 80),
    button: buttonText.slice(0, 40),
    ...(options.value !== undefined ? { value: options.value.slice(0, 500) } : {}),
  };
}

/** `columns([heading("Left")], [text("Right")])`: two or three columns, stacked on narrow screens. */
export function columns(...cols: InnerBlock[][]): Block {
  if (cols.length < 2 || cols.length > 3) throw new Error("columns: two or three");
  if (cols.some((col) => col.some((block) => (block as Block).type === "columns"))) throw new Error("columns can't contain columns");
  if (cols.reduce((sum, col) => sum + col.length, 0) > 60) throw new Error("at most 60 blocks in columns");
  return { type: "columns", columns: cols.map((col) => [...col]) };
}

/** A mark on the seek bar (`chapter`, `cue` or `highlight`). */
export function marker(positionMs: number, label: string, kind: MarkerKind = "chapter"): Marker {
  if (!(positionMs >= 0)) throw new Error("position_ms: at least 0");
  return { position_ms: Math.round(positionMs), label: label.slice(0, 60), kind };
}

/** A highlighted stretch of the seek bar. */
export function range(startMs: number, endMs: number, label: string, tone: Tone = "neutral"): MarkerRange {
  if (!(startMs >= 0) || !(endMs >= startMs)) throw new Error("a range starts at 0 or later and doesn't end before it starts");
  return { start_ms: Math.round(startMs), end_ms: Math.round(endMs), label: label.slice(0, 60), tone };
}

/**
 * The answer to a seek bar marker request: up to 100 marks and 50 ranges.
 * `markers([marker(61000, "Verse 2")], [range(0, 4200, "Silence", "warning")])`
 */
export const markers = (marks: Marker[] = [], ranges: MarkerRange[] = []): MarkerSet => ({
  markers: marks.slice(0, 100),
  ranges: ranges.slice(0, 50),
});

/** An action's answer. */
export const result = (message: string, ...blocks: Block[]): ActionResult => ({ message: message.slice(0, 300), blocks });
