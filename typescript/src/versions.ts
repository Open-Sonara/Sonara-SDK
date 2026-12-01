/**
 * Recording versions (Sonara Phase 33): version types a module adds and suggests for tracks (`versions:write`).
 *
 * ```ts
 * const manifest = { ...rest, permissions: ["versions:write"],
 *   version_types: [{ slug: "music_box", name: "Music box", category: "arrangement", keywords: ["music box", "musicbox"] }] };
 *
 * await client.setVersionTypes(trackId, [{ slug: "music_box", confidence: 0.9, evidence: "Music box timbre" }]);
 * await client.clearVersionTypes(trackId); // withdraw everything the module said about the track
 * ```
 *
 * - **Types.** The manifest's `version_types` (up to 20) add types next to Sonara's own: `slug` (2–32 lower-case
 *   letters, digits and `_`, starting with a letter), `name`, `description`, `category`, `same_performance` and
 *   `keywords`. Keywords are plain words or phrases that detection finds as whole words in a title's decorations
 *   ("Song (Music Box)"); never patterns. A slug Sonara already has (built-in, an administrator's or another module's)
 *   isn't taken over: the module's type is skipped and the module log says so.
 * - **Lifecycle.** The types are active while the module is enabled, granted `versions:write` and declaring them.
 *   Switched off, the permission revoked, a type no longer declared or the module removed without its data: the type
 *   stays with its assignments but is inactive (not offered, browsed, detected or assignable).
 * - **Suggestions.** `PUT /api/v1/tracks/{track_id}/version-types/module` with `{ types: [{ slug, confidence,
 *   evidence? }] }` (up to 10, any active type, Sonara's own included) replaces what the module said about the track
 *   before; `DELETE` withdraws it. Each is kept as the module's source on the assignment: confirmed from the
 *   `type_auto_confirm` setting (0.8 by default), a suggestion below it. A person's decision always wins.
 */

export const VERSIONS_PERMISSION = "versions:write";
export const VERSION_TYPE_SLUG = /^[a-z][a-z0-9_]{1,31}$/;
export const VERSION_TYPE_CATEGORIES = ["edit", "performance", "arrangement", "derivative", "release", "other"] as const;
export const VERSION_TYPE_KEYS = ["slug", "name", "description", "category", "same_performance", "keywords"] as const;
/** A keyword: letters, digits, spaces and `' & + . -`, starting and ending with a letter or digit, 1–60 characters. */
export const VERSION_KEYWORD = /^[\p{L}\p{N}](?:[\p{L}\p{N}_ '&+.-]{0,58}[\p{L}\p{N}])?$/u;
export const VERSION_TYPE_LIMITS = { types: 20, keywords: 20, keyword: 60, name: 60, description: 300, assign: 10, evidence: 300, assignSlug: 32 } as const;
/** Why a module's type is inactive (kept with its assignments, but not offered, browsed, detected or assignable). */
export const VERSION_TYPE_INACTIVE_WHEN = ["disabled", "permission_revoked", "not_declared", "removed"] as const;
/** Suggesting version types for a track: `PUT` replaces the module's word, `DELETE` withdraws it. */
export const VERSION_TYPES_PATH = "/api/v1/tracks/{track_id}/version-types/module";
export const VERSION_TYPES_METHODS = ["PUT", "DELETE"] as const;
export const VERSION_TYPES_FIELDS = ["types"] as const;
export const VERSION_TYPE_FIELDS = ["slug", "confidence", "evidence"] as const;
/** The `type_auto_confirm` setting's default: from it a module's word confirms a type, below it it's a suggestion. */
export const VERSION_TYPE_AUTO_CONFIRM = 0.8;

export type VersionTypeCategory = (typeof VERSION_TYPE_CATEGORIES)[number];

/** A version type the module adds (the manifest's `version_types`; needs `versions:write`). */
export interface VersionType {
  /** 2–32 lower-case letters, digits and `_`, starting with a letter. */
  slug: string;
  /** 1–60 characters. */
  name: string;
  description?: string | null;
  /** Default `other`. */
  category?: VersionTypeCategory;
  /** The same performance as the original (an edit of it), not a new one. Default false. */
  same_performance?: boolean;
  /** Up to 20 plain words or phrases, found as whole words in a title's decorations. */
  keywords?: string[];
}

/** A type's keywords as Sonara keeps them (spaces collapsed, empty ones and case-insensitive duplicates dropped), and
 * the problems with them. */
export function cleanKeywords(values: unknown): { keywords: string[]; problems: string[] } {
  const { keywords: max, keyword: length } = VERSION_TYPE_LIMITS;
  if (!Array.isArray(values)) return { keywords: [], problems: [`a list of at most ${max} words or phrases`] };
  const problems = values.length > max ? [`at most ${max} keywords`] : [];
  const keywords: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") {
      problems.push(`${JSON.stringify(value)}: a word or phrase (text)`);
      continue;
    }
    const text = value.split(/\s+/).filter(Boolean).join(" ");
    if (!text) continue;
    if (!VERSION_KEYWORD.test(text)) problems.push(`“${[...text].slice(0, length).join("")}”: use letters, numbers, spaces and ' & + . - (up to ${length} characters)`);
    else if (!keywords.some((k) => k.toLowerCase() === text.toLowerCase())) keywords.push(text);
  }
  return { keywords, problems };
}

/** Problems Sonara would refuse in a manifest's `version_types` (empty when it looks fine). */
export function checkVersionTypes(versionTypes: unknown, permissions: readonly string[], runtime = "container"): string[] {
  if (versionTypes === undefined) return [];
  if (!Array.isArray(versionTypes)) return ["version_types: a list of version types"];
  if (!versionTypes.length) return [];
  const problems: string[] = [];
  if (runtime === "static") problems.push(`version_types: a static module can't add version types (it can't ask for ${VERSIONS_PERMISSION})`);
  else if (!permissions.includes(VERSIONS_PERMISSION)) problems.push(`version_types need the ${VERSIONS_PERMISSION} permission`);
  if (versionTypes.length > VERSION_TYPE_LIMITS.types) problems.push(`version_types: at most ${VERSION_TYPE_LIMITS.types}`);
  const slugs = versionTypes.filter(isObject).map((t) => t["slug"]).filter((s): s is string => typeof s === "string").map((s) => s.trim());
  if (new Set(slugs).size !== slugs.length) problems.push("version_types: a slug is used twice");
  versionTypes.forEach((spec, index) => {
    const where = `version_types.${index}`;
    if (!isObject(spec)) problems.push(`${where}: an object with slug and name`);
    else problems.push(...typeProblems(where, spec));
  });
  return problems;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function typeProblems(where: string, spec: Record<string, unknown>): string[] {
  const { name: nameMax, description: descriptionMax } = VERSION_TYPE_LIMITS;
  const problems = Object.keys(spec).filter((k) => !(VERSION_TYPE_KEYS as readonly string[]).includes(k)).map((k) => `${where}: unknown key ${k}`);
  const { slug, name, description } = spec;
  if (typeof slug !== "string" || !VERSION_TYPE_SLUG.test(slug.trim()))
    problems.push(`${where}.slug: 2-32 lower-case letters, digits and _, starting with a letter`);
  if (typeof name !== "string" || name.trim().length < 1 || [...name.trim()].length > nameMax) problems.push(`${where}.name: 1-${nameMax} characters`);
  if (description !== undefined && description !== null && (typeof description !== "string" || [...description.trim()].length > descriptionMax))
    problems.push(`${where}.description: at most ${descriptionMax} characters`);
  // left out (undefined) means the default; null is refused, as JSON sends it
  const { category = "other", same_performance: samePerformance = false, keywords = [] } = spec;
  if (!(VERSION_TYPE_CATEGORIES as readonly unknown[]).includes(category))
    problems.push(`${where}.category: one of ${VERSION_TYPE_CATEGORIES.join(", ")}`);
  if (typeof samePerformance !== "boolean") problems.push(`${where}.same_performance: true or false`);
  problems.push(...cleanKeywords(keywords).problems.map((p) => `${where}.keywords: ${p}`));
  return problems;
}
