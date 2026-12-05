import { checkAutomation, type Automation } from "./automation.js";
import { checkStorage, type Storage } from "./storage.js";
import { checkVersionTypes, type VersionType } from "./versions.js";

/**
 * Module manifest types and an offline check. The server validates strictly; `POST /api/v1/modules/validate`
 * gives the full report. `assetsFromFolder` (in `sonara-sdk/module`, Node) builds the `assets` section.
 */

export const PERMISSIONS = [
  "library:read", "library:write", "playback:read", "playback:write", "playlists:read", "playlists:write",
  "statistics:read", "imports:create", "downloads:read", "downloads:request", "events:subscribe",
  "recognition:audio", "users:read", "ui:custom_code", "library:scan", "inbox:upload", "analysis:write",
  "notifications:read", "automation:triggers", "automation:actions", "storage:adapter", "versions:write",
  "watch:targets",
] as const;

/** Scopes only a module's service key gets (personal API keys can't use the endpoints behind them). */
export const MODULE_ONLY_SCOPES = ["analysis:write", "automation:events", "versions:write"] as const;

export const EVENTS = [
  "track.discovered", "track.imported", "track.identification_requested", "track.metadata_updated",
  "track.analysis_completed", "track.duplicate_detected", "playlist.created", "playlist.updated",
  "playlist.sync_completed", "playback.started", "playback.completed", "discovery.requested",
  "library.scan_requested", "library.scan_completed", "download.requested", "download.completed",
  "rewind.generated", "user.created", "system.started", "notification.created",
  // Sonara Flow (Phase 29)
  "track.removed", "track.identified", "track.identification_failed", "track.genre_assigned", "track.file_missing",
  "track.original_missing", "track.alternative_discovered", "album.added", "artist.added", "download.started",
  "download.failed", "acquisition.approval_requested", "subscription.entry_added", "source.discovered",
  "playback.skipped", "playback.paused", "playback.queue_finished", "playback.device_changed", "listening.milestone",
  "track.liked", "track.disliked", "playlist.track_added", "artist.followed", "user.preference_changed",
  "maintenance.completed", "storage.threshold_reached", "backup.completed", "integration.unavailable",
  "module.installed", "module.updated", "job.failed",
  // Sonara Storage (Phase 31)
  "storage.quota_exceeded", "storage.provider_unavailable", "storage.provider_recovered", "storage.cache_threshold_reached",
  "storage.replication_completed", "storage.migration_completed", "storage.integrity_failed",
  // Recording versions (Phase 33)
  "track.alternative_imported", "track.original_discovered", "track.alternative_version_discovered",
  "track.relationship_established", "track.relationship_review_requested",
  // Bandwidth and cost protection (Phase 34)
  "storage.bandwidth_threshold_reached", "storage.request_threshold_reached", "storage.budget_threshold_reached",
  "storage.cache_hit_rate_low", "storage.billing_period_reset", "storage.abnormal_usage_detected",
  "storage.user_quota_exhausted", "storage.variant_generated",
  // Sonara Collections (Phase 35)
  "collection.created", "collection.updated", "collection.completed", "collection.incomplete", "collection.archived",
  "collection.threshold_reached", "collection.quota_reached", "collection.requirement_discovered",
  "collection.requirement_satisfied", "collection.requirement_unavailable", "collection.review_required",
  "artist.monitoring_enabled", "artist.monitoring_disabled", "artist.discography_updated", "release.discovered",
  "release.edition_discovered", "album.completed", "album.incomplete", "album.liked", "artist.liked",
  // Sonara Quality (Phase 36)
  "quality.analysis_completed", "quality.analysis_failed", "quality.integrity_failed", "quality.suspected_transcode",
  "quality.profile_violation", "quality.target_achieved", "quality.fallback_accepted", "quality.fallback_available",
  "quality.upgrade_available", "quality.approval_required", "quality.upgrade_started", "quality.upgrade_completed",
  "quality.upgrade_failed", "quality.preferred_changed", "quality.backup_created", "quality.backup_failed",
  "quality.backup_expiring", "quality.backup_expired", "quality.backup_quota_reached", "quality.rollback_completed",
  // Sonara Watch (Phase 37): the shared catalog (system) and one person's monitoring (user)
  "watch.release_date_changed", "watch.release_delayed", "watch.release_cancelled", "watch.release_available",
  "watch.catalog_changed", "watch.collaboration_discovered", "watch.music_video_discovered", "watch.monitoring_failed",
  "watch.quota_reached", "watch.monitoring_paused", "watch.monitoring_resumed", "watch.release_approaching",
  "watch.release_due", "watch.discovery_matched", "watch.playlist_changed",
] as const;

export const CAPABILITIES = [
  "discovery_provider", "metadata_provider", "external_service", "music_video_provider", "recognition_provider",
  "acquisition_provider", "library_scanner", "filesystem_integration", "storage_integration",
  "notification_integration", "automation_integration", "ui_extension", "audio_analysis", "recommendation_engine",
  "export_provider", "theme", "authentication_integration",
] as const;

export const UNSUPPORTED_CAPABILITIES = ["authentication_integration"] as const;

export const FRONTEND_KEYS = [
  "sidebar", "settings_panels", "dashboard_cards", "context_actions", "page_actions", "import_providers",
  "discovery_sections", "metadata_fields", "rewind_cards", "right_panels", "themes", "slots", "seek_bar_markers",
  "components",
] as const;

/** `static`: no service at all, only interface items, custom components and their files. */
export const RUNTIMES = ["container", "remote", "static"] as const;

/** The web app's places (`frontend.slots`): the context Sonara sends as a query parameter, and the permission it needs. */
export const SLOTS = {
  "home.top": { context: null, needs: null },
  "home.bottom": { context: null, needs: null },
  "library.top": { context: null, needs: null },
  "search.top": { context: null, needs: null },
  "stats.top": { context: null, needs: null },
  "stats.bottom": { context: null, needs: null },
  "queue.top": { context: null, needs: null },
  "album.header": { context: "album_id", needs: "library:read" },
  "album.footer": { context: "album_id", needs: "library:read" },
  "artist.header": { context: "artist_id", needs: "library:read" },
  "artist.footer": { context: "artist_id", needs: "library:read" },
  "playlist.header": { context: "playlist_id", needs: "playlists:read" },
  "playlist.footer": { context: "playlist_id", needs: "playlists:read" },
  "track.details": { context: "track_id", needs: "library:read" },
  "now_playing.top": { context: "track_id", needs: "playback:read" },
  "now_playing.bottom": { context: "track_id", needs: "playback:read" },
  "player.extra": { context: "track_id", needs: "playback:read" },
  "full_screen.bottom": { context: "track_id", needs: "playback:read" },
} as const satisfies Record<string, { context: string | null; needs: Permission | null }>;

export const MARKER_KINDS = ["chapter", "cue", "highlight"] as const;
export const MAX_MARKERS = 100;
export const MAX_RANGES = 50;

/** Custom components (`ui:custom_code`): where they appear and what they may ask the web app for. */
export const COMPONENT_TARGETS = ["embed", "seek_bar", "visualizer", "artwork", "background"] as const;
export const COMPONENT_CAPABILITIES = [
  "playback.state", "playback.control", "track.waveform", "audio.spectrum", "navigate", "module.actions", "storage",
] as const;
export const LISTENING_CAPABILITIES = ["audio.spectrum", "playback.state", "track.waveform"] as const;

/** Component files: the types Sonara accepts, with the content type it serves them with, and the limits. */
export const ASSET_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8", ".gif": "image/gif", ".html": "text/html; charset=utf-8", ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".mjs": "text/javascript; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm", ".webp": "image/webp", ".woff2": "font/woff2",
};
export const MAX_ASSET_FILES = 30;
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
export const MAX_ASSETS_TOTAL = 5 * 1024 * 1024;
export const ASSET_PATH = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}(\/[A-Za-z0-9][A-Za-z0-9_.-]{0,80}){0,3}$/;
export const ASSET_BASE_URL = /^https:\/\/[^\s?#]{4,400}\/$/;

/** The content type Sonara serves a component file with, or undefined for a type it refuses. */
export function assetType(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? ASSET_TYPES[name.slice(dot).toLowerCase()] : undefined;
}

export type Permission = (typeof PERMISSIONS)[number];
export type EventType = (typeof EVENTS)[number];
export type Capability = (typeof CAPABILITIES)[number];
export type Runtime = (typeof RUNTIMES)[number];
export type SlotName = keyof typeof SLOTS;
export type MarkerKind = (typeof MARKER_KINDS)[number];
export type ComponentTarget = (typeof COMPONENT_TARGETS)[number];
export type ComponentCapability = (typeof COMPONENT_CAPABILITIES)[number];

interface FrontendItem {
  id: string;
  title: string;
  description?: string;
  /** A Sonara permission the viewer needs (`library.view`, `system.manage`…). */
  permission?: string;
}

/** Content comes from the module (`source`, fetched as `GET /sonara/v1/ui<source>`) or an `embed` component. */
export type Content = { source: string; component?: undefined } | { component: string; source?: undefined };

export interface Slot extends FrontendItem {
  slot: SlotName;
  refresh_s?: number;
}

export interface Component {
  id: string;
  title: string;
  description?: string;
  target: ComponentTarget;
  /** An `.html` file listed in `assets.files`. */
  entry: string;
  capabilities?: ComponentCapability[];
  /** Embeds: the starting height in pixels (40–1200). */
  height?: number;
  permission?: string;
}

export interface Frontend {
  sidebar?: (FrontendItem & Content & { icon?: string })[];
  /** With a `source`: the module's blocks for each person (Settings → Module settings). Without: the module's own
   * settings form (`config_schema`), for administrators. Never a component. */
  settings_panels?: (FrontendItem & { source?: string })[];
  dashboard_cards?: (FrontendItem & Content & { refresh_s?: number })[];
  context_actions?: (FrontendItem & {
    targets: ("track" | "album" | "artist" | "playlist")[];
    action: string;
    confirm?: string;
    destructive?: boolean;
  })[];
  page_actions?: (FrontendItem & { action: string; confirm?: string; destructive?: boolean })[];
  import_providers?: (FrontendItem & { action: string; input?: "url" | "text" | "none" })[];
  discovery_sections?: (FrontendItem & Content & { refresh_s?: number })[];
  metadata_fields?: (FrontendItem & { entity: "track" | "album" | "artist"; type?: "text" | "number" | "url" | "date" })[];
  rewind_cards?: (FrontendItem & Content)[];
  right_panels?: (FrontendItem & Content)[];
  themes?: { id: string; name: string; mode?: "dark" | "light"; colors: Record<string, string> }[];
  slots?: (Slot & Content)[];
  seek_bar_markers?: (FrontendItem & { source: string })[];
  components?: Component[];
}

/** The files of the module's custom components: from `base_url`, or from the module (`GET /sonara/v1/assets/<path>`). */
export interface Assets {
  base_url?: string;
  files: { path: string; sha256: string }[];
}

export interface ConfigField {
  type: "string" | "integer" | "number" | "boolean";
  title: string;
  description?: string;
  default?: unknown;
  enum?: (string | number)[];
  minimum?: number;
  maximum?: number;
  max_length?: number;
  pattern?: string;
  secret?: boolean;
  required?: boolean;
}

export interface Manifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  repository?: string;
  documentation?: string;
  sonara_api_version: "1";
  minimum_sonara_version?: string;
  maximum_sonara_version?: string;
  runtime: Runtime;
  capabilities?: Capability[];
  permissions?: Permission[];
  events?: EventType[];
  network?: { required: boolean };
  /** Every runtime but `static`. */
  entrypoint?: string;
  hooks?: { timeout_ms?: number; retries?: number };
  config_schema?: Record<string, ConfigField>;
  provider?: {
    name?: string;
    capabilities: string[];
    url_patterns?: { kind: "track" | "album" | "artist" | "playlist"; pattern: string }[];
  };
  frontend?: Frontend;
  assets?: Assets;
  /** Sonara Flow: workflow triggers the module fires and actions workflows call (`module.automationManifest()`). */
  automation?: Automation;
  /** Storage adapters Sonara can keep media in (`module.storageManifest()`; needs `storage:adapter`). */
  storage?: Storage;
  /** Recording versions: version types the module adds (up to 20; needs `versions:write`). */
  version_types?: VersionType[];
  /** Sonara Watch: kinds of monitoring targets the module checks (up to 10; needs `watch:targets` and a provider with
   * the `watch_targets` capability). */
  watch_targets?: WatchTargetType[];
}

/** A kind of monitoring target a module adds to Sonara Watch (the manifest's `watch_targets`). */
export interface WatchTargetType {
  /** 2-32 lower case letters, digits and _, starting with a letter. Targets of it are monitoring targets of kind
   * `module` with `module_type` `<module id>:<key>`. */
  key: string;
  label: string;
  description?: string;
  /** The target's settings form, like `config_schema` but never secret (they belong to a person). */
  fields?: Record<string, ConfigField>;
  /** How often one target may be checked at most (60-10080 minutes; 360 by default). */
  min_interval_minutes?: number;
}

const ID = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
/** Items with content: a source (blocks) or an embed component; Rewind cards take a source only. And what a static
 * module can't have (Sonara would call it). All of these are in the protocol description (protocol/). */
export const CONTENT_GROUPS = ["sidebar", "dashboard_cards", "discovery_sections", "right_panels", "slots"] as const;
export const SOURCE_ONLY_GROUPS = ["rewind_cards"] as const;
export const SERVICE_GROUPS = ["context_actions", "page_actions", "import_providers", "seek_bar_markers", "settings_panels"] as const;
export const STATIC_FORBIDDEN = ["entrypoint", "events", "provider", "config_schema", ...SERVICE_GROUPS.map((g) => `frontend.${g}`), "automation"] as const;
export const STATIC_PERMISSIONS = ["ui:custom_code"] as const;
/** Minimum, maximum and default height of embed components, in pixels. */
export const COMPONENT_HEIGHT = { minimum: 40, maximum: 1200, default: 160 } as const;
/** Minimum, maximum and default refresh of content items, in seconds. */
export const REFRESH_S = { minimum: 30, maximum: 86400, default: 300 } as const;
/** Where Sonara fetches content from the module: `GET /sonara/v1/ui<source>`. */
export const SOURCE = /^\/[a-z0-9][a-z0-9/_.-]{0,100}$/;
/** Settings panels take an optional source and never a component. */
export const OPTIONAL_SOURCE_GROUPS = ["settings_panels"] as const;
/** `config_schema`: the settings an administrator fills in, checked like the server checks them. */
export const CONFIG_KEY = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_CONFIG_FIELDS = 40;
export const CONFIG_FIELD_TYPES = ["string", "integer", "number", "boolean"] as const;
export const CONFIG_FIELDS = ["type", "title", "description", "default", "enum", "minimum", "maximum", "max_length", "pattern", "secret", "required"] as const;
export const CONFIG_LIMITS = { title: 80, description: 300, enum: 50, pattern: 200, maxLength: { minimum: 1, maximum: 10_000 } } as const;
/** Provider operations (`POST /sonara/v1/provider/<operation>`). */
export const PROVIDER_OPERATIONS = [
  "search_tracks", "search_albums", "search_artists", "get_track", "get_album", "get_artist", "get_playlist",
  "get_recommendations", "get_preview", "get_tracklist", "get_music_videos",
  // Sonara Collections (Phase 35): catalog work
  "get_artist_discography", "get_release_group", "get_release", "get_upcoming_releases",
  // Sonara Watch (Phase 37): the module's own monitoring target types
  "watch_check",
] as const;
/** Provider capabilities (the manifest's `provider.capabilities`), Sonara Collections' and Sonara Watch's included. A
 * listing is never availability for download, and never permission to acquire. */
export const PROVIDER_CAPABILITIES = [
  "track_search", "album_search", "artist_search", "playlist_import", "catalog_metadata", "artwork", "music_videos",
  "audio_previews", "recommendations", "tracklists", "artist_discography", "release_groups", "release_tracklists",
  "upcoming_releases", "catalog_changes", "release_availability", "regional_availability", "event_notifications",
  "label_releases", "catalog_search", "watch_targets",
] as const;
/**
 * Sonara Watch (Phase 37): the manifest's `watch_targets`. Needs the `watch:targets` permission and a provider with
 * the `watch_targets` capability; never on static modules. Sonara calls `POST /sonara/v1/provider/watch_check` with
 * `{ type, filters, since, cursor }` for due targets, within Watch's request budget, and expects `{ items: [{ id, kind,
 * title, artist?, release_title?, release_date?, published_at?, musicbrainz_artist_id?, musicbrainz_release_group_id?,
 * isrc?, url?, confidence? }], cursor? }` (at most 25 items). Requests carry the target's settings only, never who
 * watches it; titles are kept as plain text and `url`, when given, must be https: Sonara neither keeps nor shows it
 * (never fetched or followed).
 */
export const WATCH_TARGETS_PERMISSION = "watch:targets";
export const WATCH_TARGETS_CAPABILITY = "watch_targets";
export const WATCH_TARGET_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const WATCH_TARGET_KEYS = ["key", "label", "description", "fields", "min_interval_minutes"] as const;
export const WATCH_ITEM_KINDS = ["release", "recording", "video", "announcement", "event"] as const;
export const WATCH_ITEM_FIELDS = [
  "id", "kind", "title", "artist", "release_title", "release_date", "published_at", "musicbrainz_artist_id",
  "musicbrainz_release_group_id", "isrc", "url", "confidence",
] as const;
export const WATCH_REQUEST_FIELDS = ["type", "filters", "since", "cursor"] as const;
export const WATCH_RESPONSE_FIELDS = ["items", "cursor"] as const;
export const WATCH_LIMITS = { types: 10, fields: 10, items: 25, label: 60, description: 300 } as const;
/** Minimum, maximum and default of a target type's `min_interval_minutes`. */
export const WATCH_INTERVAL_MINUTES = { minimum: 60, maximum: 10_080, default: 360 } as const;
/**
 * `get_music_videos` (provider capability `music_videos`): body `{ track: { title, artists, album, duration_ms, isrc,
 * musicbrainz_recording_id }, limit }`, answer `{ videos: [{ url, title, channel?, duration_ms?, official?, kind?,
 * confidence? }] }` — videos on these services, which Sonara plays in their own embedded players.
 */
export const MUSIC_VIDEO_HOSTS = ["youtube", "vimeo", "dailymotion"] as const;
export const VIDEO_KINDS = ["official", "lyric", "live", "acoustic", "visualizer", "user", "alternate"] as const;
export const MAX_VIDEOS = 10;

const has = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const filled = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value && typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value);

type Loose = Record<string, unknown>;
const items = (frontend: Frontend, group: keyof Frontend): Loose[] =>
  ((frontend[group] ?? []) as unknown[]).filter((item): item is Loose => !!item && typeof item === "object");

/** Problems Sonara would refuse (empty when it looks fine). */
export function checkManifest(manifest: Manifest): string[] {
  const problems: string[] = [];
  const permissions: readonly string[] = manifest.permissions ?? [];
  const frontend = manifest.frontend ?? {};
  if (!ID.test(manifest.id)) problems.push("id: use a reverse-DNS style id such as community.example.scanner");
  if (!SEMVER.test(manifest.version)) problems.push("version: use 1.2.3");
  if (manifest.sonara_api_version !== "1") problems.push("sonara_api_version: this SDK speaks version 1");
  if (!has(RUNTIMES, manifest.runtime)) problems.push("runtime: container, remote or static");
  if (manifest.runtime === "static") problems.push(...staticProblems(manifest));
  else if (!/^https?:\/\/\S+$/.test(manifest.entrypoint ?? "")) problems.push("entrypoint: an http(s) address (only static modules have none)");
  for (const permission of permissions)
    if (!has(PERMISSIONS, permission)) problems.push(`permissions: unknown ${permission}`);
  for (const event of manifest.events ?? [])
    if (!has(EVENTS, event)) problems.push(`events: unknown ${event}`);
  for (const capability of manifest.capabilities ?? []) {
    if (!has(CAPABILITIES, capability)) problems.push(`capabilities: unknown ${capability}`);
    else if (has(UNSUPPORTED_CAPABILITIES, capability)) problems.push(`capabilities: ${capability} isn't available to modules`);
  }
  for (const key of Object.keys(frontend))
    if (!has(FRONTEND_KEYS, key)) problems.push(`frontend: unknown ${key}`);
  if (manifest.events?.length && !permissions.includes("events:subscribe"))
    problems.push("events need the events:subscribe permission");
  return [...problems, ...configProblems(manifest.config_schema), ...uiProblems(manifest, frontend, permissions), ...assetsProblems(manifest.assets),
    ...checkAutomation(manifest.automation, permissions), ...checkStorage(manifest.storage, permissions, manifest.capabilities ?? [], manifest.runtime),
    ...checkVersionTypes(manifest.version_types, permissions, manifest.runtime), ...watchTargetProblems(manifest, permissions)];
}

/** `watch_targets` checked like the server checks it: keys, labels, non-secret fields, the interval, and the
 * `watch:targets` permission and the provider's `watch_targets` capability going together with the section. */
function watchTargetProblems(manifest: Manifest, permissions: readonly string[]): string[] {
  const targets: unknown = manifest.watch_targets;
  const capable = (manifest.provider?.capabilities ?? []).includes(WATCH_TARGETS_CAPABILITY);
  const problems: string[] = [];
  if (targets === undefined || targets === null || (Array.isArray(targets) && targets.length === 0)) {
    if (permissions.includes(WATCH_TARGETS_PERMISSION)) problems.push(`permissions: ${WATCH_TARGETS_PERMISSION} needs watch_targets`);
    if (capable) problems.push(`provider.capabilities: ${WATCH_TARGETS_CAPABILITY} needs watch_targets`);
    return problems;
  }
  if (!Array.isArray(targets)) return ["watch_targets: a list of target types"];
  if (manifest.runtime === "static") problems.push("watch_targets: a static module has no service to check targets");
  if (!permissions.includes(WATCH_TARGETS_PERMISSION)) problems.push(`watch_targets need the ${WATCH_TARGETS_PERMISSION} permission`);
  if (!capable) problems.push(`watch_targets need a provider with the ${WATCH_TARGETS_CAPABILITY} capability`);
  if (targets.length > WATCH_LIMITS.types) problems.push(`watch_targets: at most ${WATCH_LIMITS.types}`);
  const seen = new Set<string>();
  targets.forEach((spec: unknown, i) => {
    const where = `watch_targets[${i}]`;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      problems.push(`${where}: an object with key and label`);
      return;
    }
    const target = spec as Loose;
    for (const name of Object.keys(target)) if (!has(WATCH_TARGET_KEYS, name)) problems.push(`${where}: unknown field ${name}`);
    const key = target["key"];
    if (typeof key !== "string" || !WATCH_TARGET_KEY.test(key)) problems.push(`${where}.key: 2-32 lower case letters, digits and _, starting with a letter`);
    else if (seen.has(key)) problems.push("watch_targets: a key is used twice");
    else seen.add(key);
    const label = target["label"];
    if (typeof label !== "string" || label.length < 1 || label.length > WATCH_LIMITS.label) problems.push(`${where}.label: 1-${WATCH_LIMITS.label} characters`);
    const description = target["description"];
    if (description !== undefined && description !== null && (typeof description !== "string" || description.length > WATCH_LIMITS.description))
      problems.push(`${where}.description: at most ${WATCH_LIMITS.description} characters`);
    let fields: unknown = target["fields"] ?? {};
    if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length > WATCH_LIMITS.fields) {
      problems.push(`${where}.fields: an object of at most ${WATCH_LIMITS.fields} settings`);
      fields = {};
    }
    for (const [name, field] of Object.entries(fields as Loose)) {
      const at = `${where}.fields.${name}`;
      if (!CONFIG_KEY.test(name)) problems.push(`${at}: lower case letters, digits and _`);
      if (!field || typeof field !== "object" || Array.isArray(field)) {
        problems.push(`${at}: an object with type and title`);
        continue;
      }
      problems.push(...configFieldProblems(at, field as Loose));
      if ((field as Loose)["secret"] === true) problems.push(`${at}: target settings are never secret (they belong to a person)`);
    }
    const interval = target["min_interval_minutes"] ?? WATCH_INTERVAL_MINUTES.default;
    if (!isNumber(interval) || !Number.isInteger(interval) || interval < WATCH_INTERVAL_MINUTES.minimum || interval > WATCH_INTERVAL_MINUTES.maximum)
      problems.push(`${where}.min_interval_minutes: ${WATCH_INTERVAL_MINUTES.minimum}-${WATCH_INTERVAL_MINUTES.maximum}`);
  });
  return problems;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** `config_schema` checked like the server checks it (keys, field types, lengths, limits, unknown keys). */
function configProblems(schema: unknown): string[] {
  if (schema === undefined || schema === null) return [];
  if (typeof schema !== "object" || Array.isArray(schema)) return ["config_schema: an object of settings"];
  const entries = Object.entries(schema as Loose);
  const problems: string[] = [];
  if (entries.length > MAX_CONFIG_FIELDS) problems.push(`config_schema: at most ${MAX_CONFIG_FIELDS} settings`);
  for (const [key, spec] of entries) {
    const where = `config_schema.${key}`;
    if (!CONFIG_KEY.test(key)) problems.push(`config key '${key}': lower case letters, digits and _`);
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      problems.push(`${where}: an object with type and title`);
      continue;
    }
    problems.push(...configFieldProblems(where, spec as Loose));
  }
  return problems;
}

/** One setting of `config_schema` (or of a Watch target type's `fields`): what the server's ConfigField refuses. */
function configFieldProblems(where: string, field: Loose): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(field)) if (!has(CONFIG_FIELDS, name)) problems.push(`${where}: unknown field ${name}`);
  if (!has(CONFIG_FIELD_TYPES, field["type"])) problems.push(`${where}.type: one of ${CONFIG_FIELD_TYPES.join(", ")}`);
  const title = field["title"];
  if (typeof title !== "string" || title.trim().length < 1 || title.trim().length > CONFIG_LIMITS.title)
    problems.push(`${where}.title: 1-${CONFIG_LIMITS.title} characters`);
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
  for (const flag of ["secret", "required"] as const)
    if (flag in field && typeof field[flag] !== "boolean") problems.push(`${where}.${flag}: true or false`);
  return problems;
}

/** A static module has no service: nothing may need Sonara to call it. */
function staticProblems(manifest: Manifest): string[] {
  const problems: string[] = [];
  const frontend = manifest.frontend ?? {};
  const used = ([
    ["entrypoint", manifest.entrypoint], ["events", manifest.events], ["provider", manifest.provider],
    ["config_schema", manifest.config_schema], ...SERVICE_GROUPS.map((group) => [`frontend.${group}`, frontend[group]]),
    ["automation", manifest.automation],
  ] as [string, unknown][]).filter(([, value]) => filled(value)).map(([name]) => name);
  for (const group of [...CONTENT_GROUPS, ...SOURCE_ONLY_GROUPS])
    for (const item of items(frontend, group)) if (item["source"]) used.push(`${String(item["id"])} (source)`);
  if (used.length) problems.push(`a static module has no service, so it can't have: ${used.join(", ")}`);
  if ((manifest.permissions ?? []).some((p) => !(STATIC_PERMISSIONS as readonly string[]).includes(p)))
    problems.push(`a static module can only ask for ${STATIC_PERMISSIONS.join(", ")}`);
  if (manifest.assets && !manifest.assets.base_url)
    problems.push("assets.base_url: a static module's files are downloaded from an https address");
  return problems;
}

function uiProblems(manifest: Manifest, frontend: Frontend, permissions: readonly string[]): string[] {
  const problems: string[] = [];
  const components = items(frontend, "components");
  const ids = components.map((c) => c["id"]);
  if (new Set(ids).size !== ids.length) problems.push("frontend.components: an id is used twice");
  if (components.length && !permissions.includes("ui:custom_code")) problems.push("custom components need the ui:custom_code permission");
  if (components.length && !manifest.assets) problems.push("custom components need assets (the files to serve)");
  const files = new Set((manifest.assets?.files ?? []).map((f) => f?.path));
  for (const component of components) {
    const where = `frontend.components.${String(component["id"])}`;
    const entry = String(component["entry"] ?? "");
    if (!has(COMPONENT_TARGETS, component["target"])) problems.push(`${where}: target is one of ${COMPONENT_TARGETS.join(", ")}`);
    if (!entry.endsWith(".html")) problems.push(`${where}: entry is an .html file`);
    else if (manifest.assets && !files.has(entry)) problems.push(`${where}: entry ${entry} isn't in assets.files`);
    const capabilities = (component["capabilities"] ?? []) as unknown[];
    for (const capability of capabilities)
      if (!has(COMPONENT_CAPABILITIES, capability)) problems.push(`${where}: unknown capability ${String(capability)}`);
    if (capabilities.includes("module.actions") && !frontend.page_actions?.length)
      problems.push(`${where}: module.actions needs frontend.page_actions`);
    const height = component["height"] ?? COMPONENT_HEIGHT.default;
    if (typeof height !== "number" || !Number.isInteger(height) || height < COMPONENT_HEIGHT.minimum || height > COMPONENT_HEIGHT.maximum)
      problems.push(`${where}: height is ${COMPONENT_HEIGHT.minimum}-${COMPONENT_HEIGHT.maximum} pixels`);
  }
  const embeds = new Set(components.filter((c) => c["target"] === "embed").map((c) => c["id"]));
  for (const group of CONTENT_GROUPS) {
    for (const item of items(frontend, group)) {
      const where = `frontend.${group}.${String(item["id"])}`;
      const shown = item["component"];
      if (Boolean(item["source"]) === Boolean(shown)) problems.push(`${where}: give either source (declarative content) or component`);
      else if (shown && !embeds.has(shown)) problems.push(`${where}: component '${String(shown)}' isn't an embed component of this module`);
    }
  }
  for (const group of SOURCE_ONLY_GROUPS)
    for (const item of items(frontend, group))
      if (item["component"] || !item["source"]) problems.push(`frontend.${group}.${String(item["id"])}: these are declarative only (give a source)`);
  for (const group of [...CONTENT_GROUPS, ...SOURCE_ONLY_GROUPS]) {
    if (group === "sidebar") continue;
    for (const item of items(frontend, group)) {
      const refresh = item["refresh_s"] ?? REFRESH_S.default;
      if (typeof refresh !== "number" || !Number.isInteger(refresh) || refresh < REFRESH_S.minimum || refresh > REFRESH_S.maximum)
        problems.push(`frontend.${group}.${String(item["id"])}: refresh_s is ${REFRESH_S.minimum}-${REFRESH_S.maximum} seconds`);
    }
  }
  for (const slot of items(frontend, "slots")) {
    const name = slot["slot"];
    const where = `frontend.slots.${String(slot["id"])}`;
    if (typeof name !== "string" || !Object.hasOwn(SLOTS, name)) problems.push(`${where}: unknown slot '${String(name)}'`);
    else {
      const needs = SLOTS[name as SlotName].needs;
      if (needs && !permissions.includes(needs)) problems.push(`${where}: the ${name} slot needs the ${needs} permission`);
    }
  }
  const markers = items(frontend, "seek_bar_markers");
  if (markers.length && !permissions.includes("playback:read")) problems.push("frontend.seek_bar_markers needs the playback:read permission");
  for (const marker of markers) if (!marker["source"]) problems.push(`frontend.seek_bar_markers.${String(marker["id"])}: source is required`);
  for (const group of OPTIONAL_SOURCE_GROUPS)
    for (const item of items(frontend, group))
      if (item["component"]) problems.push(`frontend.${group}.${String(item["id"])}: settings panels take a source, not a component`);
  for (const group of [...CONTENT_GROUPS, ...SOURCE_ONLY_GROUPS, ...OPTIONAL_SOURCE_GROUPS, "seek_bar_markers"] as const)
    for (const item of items(frontend, group)) {
      const source = item["source"];
      if (source && (typeof source !== "string" || !SOURCE.test(source)))
        problems.push(`frontend.${group}.${String(item["id"])}: source is a path like /cards/status`);
    }
  return problems;
}

function assetsProblems(assets: Assets | undefined): string[] {
  if (!assets) return [];
  const problems: string[] = [];
  if (assets.base_url !== undefined && !ASSET_BASE_URL.test(String(assets.base_url))) problems.push("assets.base_url: an https:// address ending in /");
  if (!Array.isArray(assets.files) || !assets.files.length) return [...problems, "assets.files: list at least one file"];
  if (assets.files.length > MAX_ASSET_FILES) problems.push(`assets.files: at most ${MAX_ASSET_FILES} files`);
  const paths = assets.files.map((file) => String(file?.path ?? ""));
  assets.files.forEach((file, index) => {
    const path = paths[index] ?? "";
    if (!ASSET_PATH.test(path)) problems.push(`assets.files: '${path}': letters, digits, _ . - and up to four folders`);
    else if (!assetType(path)) problems.push(`assets.files: ${path}: file type not allowed`);
    if (!/^[0-9a-f]{64}$/.test(String(file?.sha256))) problems.push(`assets.files: ${path}: sha256 is the file's SHA-256 in lower-case hex`);
  });
  if (new Set(paths).size !== paths.length) problems.push("assets.files: a file is listed twice");
  return problems;
}
