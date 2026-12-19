import { checkAutomation, type Automation } from "./automation.js";
import { checkStorage, type Storage } from "./storage.js";
import { checkVersionTypes, type VersionType } from "./versions.js";

/**
 * Module manifest types and an offline check (the `automation`, `storage`, `version_types`, `watch_targets`,
 * `migration_adapters`, `blend_extensions` and `insights_extensions` sections included). The server validates strictly;
 * `POST /api/v1/modules/validate` gives the full report. `assetsFromFolder` (in `sonara-sdk/module`, Node) builds the `assets` section.
 */

export const PERMISSIONS = [
  "library:read", "library:write", "playback:read", "playback:write", "playlists:read", "playlists:write",
  "statistics:read", "imports:create", "downloads:read", "downloads:request", "events:subscribe",
  "recognition:audio", "users:read", "ui:custom_code", "library:scan", "inbox:upload", "analysis:write",
  "notifications:read", "automation:triggers", "automation:actions", "storage:adapter", "versions:write",
  "watch:targets", "migration:adapter", "blend:extend", "insights:extend",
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
  // Sonara Migration (Phase 38): about the person who owns the migration
  "migration.created", "migration.preview_completed", "migration.approved", "migration.started",
  "migration.stage_completed", "migration.records_imported", "migration.match_required", "migration.paused",
  "migration.resumed", "migration.quota_reached", "migration.completed", "migration.partially_completed",
  "migration.failed", "migration.rollback_started", "migration.rollback_completed", "migration.sync_completed",
  // Sonara Vault (Phase 40): backups, verification, restores and protection (system events)
  "vault.backup_started", "vault.backup_completed", "vault.backup_failed", "vault.backup_overdue",
  "vault.verification_completed", "vault.verification_failed", "vault.restore_test_completed",
  "vault.restore_test_failed", "vault.recovery_point_created", "vault.recovery_point_expiring",
  "vault.retention_threshold_reached", "vault.backup_quota_reached", "vault.recovery_objective_violated",
  "vault.restore_completed", "vault.restore_failed", "vault.protection_blocked",
  // Sonara Time Machine (Phase 41): memories, eras, chapters, milestones and soundtracks (the person's events)
  "timemachine.memory_available", "timemachine.anniversary_reached", "timemachine.forgotten_favorite_discovered",
  "timemachine.era_detected", "timemachine.chapter_created", "timemachine.milestone_discovered",
  "timemachine.historical_mix_generated", "timemachine.historical_recording_missing",
  "timemachine.history_import_completed", "timemachine.memory_rediscovered",
  // Sonara Blend (Phase 42): one copy for each person in the Blend, ids, codes, days and counts only
  "blend.created", "blend.member_joined", "blend.member_left", "blend.refreshed", "blend.generation_failed",
  "blend.track_suggested", "blend.track_approved", "blend.shared_favorite", "blend.compatibility_reached",
  "blend.discovery_liked", "blend.track_unavailable", "blend.track_available", "blend.milestone_reached",
  "blend.recap_ready",
  // Sonara Insights (Phase 43): the person's own listening and reports, and one about the library (the last, a system
  // event); ids, counts, codes and days only
  "insights.milestone_reached", "insights.streak_reached", "insights.favorite_artist_changed", "insights.genre_discovered",
  "insights.report_ready", "insights.report_failed", "insights.export_ready", "insights.completeness_dropped",
] as const;

export const CAPABILITIES = [
  "discovery_provider", "metadata_provider", "external_service", "music_video_provider", "recognition_provider",
  "acquisition_provider", "library_scanner", "filesystem_integration", "storage_integration",
  "notification_integration", "automation_integration", "ui_extension", "audio_analysis", "recommendation_engine",
  "export_provider", "theme", "migration_integration", "authentication_integration",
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
  /** Sonara Migration: sources the module reads for Sonara Migration (up to 10; needs `migration:adapter` and the
   * `migration_integration` capability). */
  migration_adapters?: MigrationAdapter[];
  /** Sonara Blend: what the module adds to Blends (up to 16; needs `blend:extend` and `minimum_sonara_version` 1.14.0;
   * `module.blendManifest()`). */
  blend_extensions?: BlendExtension[];
  /** Sonara Insights: what the module adds to Insights (up to 16; needs `insights:extend`, the permissions its inputs need
   * and `minimum_sonara_version` 1.15.0; `module.insightsManifest()`). */
  insights_extensions?: InsightsExtension[];
}

/** Something a module adds to Sonara Blend (the manifest's `blend_extensions`): its kind, the form a Blend's owner fills
 * in, and how long Sonara waits for an answer. */
export interface BlendExtension {
  /** 2-32 lower case letters, digits and _, starting with a letter. Sonara calls `POST /sonara/v1/blend/<key>/<operation>`. */
  key: string;
  /** Which part of a Blend it does; each kind has one operation (`BLEND_KINDS`). */
  kind: BlendKind;
  /** 1-60 characters. */
  label: string;
  /** At most 300 characters. */
  description?: string;
  /** The form a Blend's owner fills in (up to 10 settings), like `config_schema` but never secret: the values are kept
   * with the Blend's settings and sent as `config`. A `taste_profile` has none (each person turns it on for themselves;
   * their settings belong in the module's own settings panel). */
  fields?: Record<string, ConfigField>;
  /** How long Sonara waits for an answer (500-10000 ms; 5000 by default). */
  timeout_ms?: number;
}

export type BlendKind = keyof typeof BLEND_KINDS;

/** Something a module adds to Sonara Insights (the manifest's `insights_extensions`): its kind, whom it is about, what it
 * would like to be sent, and how often and how long Sonara asks. Settings that mean nothing for the kind are refused. */
export interface InsightsExtension {
  /** 2-32 lower case letters, digits and _, starting with a letter. Sonara calls `POST /sonara/v1/insights/<key>/<operation>`;
   * queries, dashboards and reports name it `module:<module id>:<key>`. */
  key: string;
  /** What it adds; each kind has one operation (`INSIGHTS_KINDS`). */
  kind: InsightsKind;
  /** 1-60 characters. */
  label: string;
  /** At most 300 characters. */
  description?: string;
  /** Metric, widget and report (and needed there): `personal`, for each person who turned it on, or `server`. */
  scope?: InsightsScope;
  /** Scope `server` only: the Sonara permission people need to see it (`system.manage` by default). */
  permission?: InsightsReader;
  /** Metric, widget and report: the totals it would like with each call (`INSIGHTS_INPUTS`: those of its scope, and the
   * module permission each needs). A person may withhold any of them. */
  inputs?: InsightsInput[];
  /** Scope `personal` and file formats only: the form each person fills in (up to 10 settings), like `config_schema` but
   * never secret; the values are sent as `config`. */
  fields?: Record<string, ConfigField>;
  /** How long an answer counts as new (1-720 hours; 24 by default). */
  refresh_hours?: number;
  /** How long Sonara waits for an answer (500-10000 ms; 5000 by default). */
  timeout_ms?: number;
  /** Metric (and needed there): what the numbers are. */
  unit?: InsightsUnit;
  /** Metric: how its days become weeks, months and a total (`sum` by default). */
  combine?: (typeof INSIGHTS_COMBINE)[number];
  /** Metric: how many days back it is asked the first time (1-3650; 365 by default). */
  first_days?: number;
  /** Dimension: a recording may have up to 5 of the labels, not just one. */
  multiple?: boolean;
  /** File format (and needed there): the file it writes. */
  file?: InsightsFile;
}

export type InsightsKind = keyof typeof INSIGHTS_KINDS;
export type InsightsScope = (typeof INSIGHTS_SCOPES)[number];
export type InsightsInput = { [S in InsightsScope]: keyof (typeof INSIGHTS_INPUTS)[S] }[InsightsScope];
export type InsightsReader = (typeof INSIGHTS_READERS)[number];
export type InsightsUnit = (typeof INSIGHTS_UNITS)[number];
export type InsightsFile = keyof typeof INSIGHTS_FILES;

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

/** A source a module reads for Sonara Migration (the manifest's `migration_adapters`). */
export interface MigrationAdapter {
  /** 2-32 lower case letters, digits and _, starting with a letter. The adapter is `module:<module id>:<key>` (at most
   * 160 characters) and Sonara calls `POST /sonara/v1/migration/<key>/<operation>`. */
  key: string;
  name: string;
  description?: string;
  /** `personal`: people connect it (migration.use); `server` (the default): administrators do (migration.manage). */
  scope?: (typeof MIGRATION_SCOPES)[number];
  /** The source's connection form; `secret: true` fields are kept encrypted with the source's credential and sent only
   * in migration calls. */
  config_schema?: Record<string, ConfigField>;
  /** What the adapter supports per migration category (at least one). */
  categories: Partial<Record<(typeof MIGRATION_CATEGORIES)[number], MigrationCategory>>;
  /** The source versions it reads, for people (at most 200 characters). */
  supported_versions?: string;
  /** Up to 20 sentences people read before they migrate. */
  limitations?: string[];
}

/** What a migration adapter declares for one category. The capabilities call can't report it any higher. */
export interface MigrationCategory {
  support: (typeof MIGRATION_SUPPORT_LEVELS)[number];
  /** Needed for `partial` and `unsupported`: a reason people can read. */
  reason?: string;
  /** It can fetch only what changed since the last run. */
  incremental?: boolean;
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
 * Sonara Migration (Phase 38): the manifest's `migration_adapters`, sources the module reads for Sonara Migration, one
 * way into Sonara. Needs the `migration:adapter` permission and the `migration_integration` capability; never on
 * static modules. An adapter is `module:<module id>:<key>` (at most 160 characters). Sonara calls
 * `POST /sonara/v1/migration/<key>/<operation>` (`MIGRATION_OPERATIONS`), signed, with the source's settings in
 * `config` (secret fields included, kept encrypted with the source's credential and never logged, returned or
 * exported), and reads JSON answers of at most 1 MB within 30 seconds. `records` pages through a category (`{ config,
 * category, cursor, source_user_id, limit }`: at most 500 records a page; a null cursor ends the category); Sonara turns
 * records into its normalized records (the protocol's `record_types`) and never writes anything back to the source.
 * Each category an adapter declares is full, partial or unsupported (the last two with a reason people can read), and
 * the capabilities call can't report a category above what the manifest declares.
 */
export const MIGRATION_PERMISSION = "migration:adapter";
export const MIGRATION_CAPABILITY = "migration_integration";
export const MIGRATION_ADAPTER_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const MIGRATION_ADAPTER_KEYS = ["key", "name", "description", "scope", "config_schema", "categories", "supported_versions", "limitations"] as const;
/** `server` by default. */
export const MIGRATION_SCOPES = ["personal", "server"] as const;
export const MIGRATION_CATEGORIES = [
  "users", "media", "storage", "library", "metadata", "artwork", "tags", "playlists", "smart_playlists", "favorites",
  "ratings", "follows", "play_counts", "history", "wishlist", "collections", "monitoring", "quality_profiles",
  "automation", "lyrics", "music_videos", "preferences", "settings",
] as const;
/** Only Sonara bundles carry these: a module adapter declares them unsupported (they have no module records). */
export const MIGRATION_BUNDLE_ONLY = ["automation", "lyrics", "preferences", "settings"] as const;
export const MIGRATION_CATEGORY_KEYS = ["support", "reason", "incremental"] as const;
/** What the manifest declares per category. */
export const MIGRATION_SUPPORT_LEVELS = ["full", "partial", "unsupported"] as const;
/** Under `/sonara/v1`, called by Sonara. */
export const MIGRATION_PATH = "/migration/{key}/{operation}";
export const MIGRATION_OPERATIONS = ["test", "capabilities", "users", "records"] as const;
export const MIGRATION_REQUEST_FIELDS = {
  test: ["config"], capabilities: ["config"], users: ["config"], records: ["config", "category", "cursor", "source_user_id", "limit"],
} as const;
export const MIGRATION_RESPONSE_FIELDS = {
  test: ["ok", "detail", "version", "installation_id", "account_ref"], capabilities: ["version", "categories", "areas", "notes"],
  users: ["users"], records: ["records", "cursor", "total"],
} as const;
export const MIGRATION_LIMITS = {
  adapters: 10, limitations: 20, records: 500, name: 80, description: 300, reason: 300, supportedVersions: 200, limitation: 300,
  adapterId: 160, timeoutS: 30, maxJsonResponse: 1_000_000,
} as const;
/**
 * Sonara Blend (Phase 42): the manifest's `blend_extensions`, what the module adds to Blends (shared playlists made from
 * several people's taste). Needs the `blend:extend` permission (and the other way round); never on static modules. Each
 * extension has one kind, and each kind one operation (`BLEND_KINDS`): Sonara calls
 * `POST /sonara/v1/blend/<key>/<operation>`, signed, from background jobs only, and waits `timeout_ms`. What is sent
 * and what may come back: `blend.ts`.
 */
export const BLEND_PERMISSION = "blend:extend";
export const BLEND_EXTENSION_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const BLEND_EXTENSION_KEYS = ["key", "kind", "label", "description", "fields", "timeout_ms"] as const;
export const BLEND_KINDS = {
  compatibility: "score", taste_profile: "profile", strategy: "rank", rule: "filter", voting: "decide", statistics: "cards",
  challenge: "questions", artwork: "draw",
} as const;
/** No fields: each person turns it on for themselves. */
export const BLEND_PERSONAL_KIND = "taste_profile";
export const BLEND_LIMITS = { extensions: 16, fields: 10, label: 60, description: 300 } as const;
/** Minimum, maximum and default of an extension's `timeout_ms`. */
export const BLEND_TIMEOUT_MS = { minimum: 500, maximum: 10_000, default: 5000 } as const;
/** Under `/sonara/v1`, called by Sonara. */
export const BLEND_PATH = "/blend/{key}/{operation}";
/**
 * Sonara Insights (Phase 43): the manifest's `insights_extensions`, what the module adds to Insights (statistics, dashboards,
 * reports and files). Needs the `insights:extend` permission (and the other way round), the permissions its inputs need,
 * and `minimum_sonara_version` 1.15.0; never on static modules. Each extension has one kind, and each kind one operation
 * (`INSIGHTS_KINDS`): Sonara calls `POST /sonara/v1/insights/<key>/<operation>`, signed, from background jobs only, and
 * keeps the answer. What is sent and what may come back: `insights.ts`.
 */
export const INSIGHTS_PERMISSION = "insights:extend";
/** The lowest `minimum_sonara_version`. */
export const INSIGHTS_SINCE = "1.15.0";
export const INSIGHTS_EXTENSION_KEY = /^[a-z][a-z0-9_]{1,31}$/;
export const INSIGHTS_EXTENSION_KEYS = [
  "key", "kind", "label", "description", "scope", "permission", "inputs", "fields", "refresh_hours", "timeout_ms", "unit", "combine",
  "first_days", "multiple", "file",
] as const;
export const INSIGHTS_KINDS = {
  metric: "values", dimension: "labels", report: "document", widget: "content", billing: "charges", export: "file",
} as const;
/** The kinds that name their scope. */
export const INSIGHTS_SCOPED = ["metric", "report", "widget"] as const;
export const INSIGHTS_SCOPES = ["personal", "server"] as const;
/** What an extension of each scope may ask for, and the module permission it needs besides `insights:extend`. */
export const INSIGHTS_INPUTS = {
  personal: { listening_days: "statistics:read", top_artists: "statistics:read", top_tracks: "statistics:read", top_genres: "statistics:read" },
  server: { library_totals: "library:read" },
} as const;
/** A dimension is sent titles and artists of the library's recordings. */
export const INSIGHTS_LABELS_NEED = "library:read";
/** The Sonara permissions an extension about the server may name (who sees it; the first by default). */
export const INSIGHTS_READERS = [
  "system.manage", "storage.manage", "library.manage", "quality.manage", "acquisition.manage", "flow.manage",
] as const;
export const INSIGHTS_UNITS = [
  "count", "ms", "percent", "ratio", "score", "days", "bytes", "bytes_per_second", "money", "bpm", "lufs", "hz", "kbps", "rating",
] as const;
export const INSIGHTS_COMBINE = ["sum", "average", "last"] as const;
/** The files an export format may write, and what Sonara serves them as. */
export const INSIGHTS_FILES = {
  csv: "text/csv", tsv: "text/tab-separated-values", txt: "text/plain", md: "text/markdown", json: "application/json",
  jsonl: "application/x-ndjson", xml: "application/xml", yaml: "application/yaml", ics: "text/calendar", pdf: "application/pdf",
  parquet: "application/vnd.apache.parquet", sqlite: "application/vnd.sqlite3", zip: "application/zip",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ods: "application/vnd.oasis.opendocument.spreadsheet",
} as const;
export const INSIGHTS_LIMITS = { extensions: 16, fields: 10, label: 60, description: 300 } as const;
/** Minimum, maximum and default of `refresh_hours`, `first_days` and `timeout_ms`. */
export const INSIGHTS_REFRESH_HOURS = { minimum: 1, maximum: 720, default: 24 } as const;
export const INSIGHTS_FIRST_DAYS = { minimum: 1, maximum: 3650, default: 365 } as const;
export const INSIGHTS_TIMEOUT_MS = { minimum: 500, maximum: 10_000, default: 5000 } as const;
/** Under `/sonara/v1`, called by Sonara. */
export const INSIGHTS_PATH = "/insights/{key}/{operation}";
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
    ...checkVersionTypes(manifest.version_types, permissions, manifest.runtime), ...watchTargetProblems(manifest, permissions),
    ...migrationAdapterProblems(manifest, permissions), ...blendExtensionProblems(manifest, permissions),
    ...insightsExtensionsProblems(manifest, permissions)];
}

/** `insights_extensions` checked like the server checks it: each extension (`insightsExtensionProblems`), unique keys, at
 * most 16, the `insights:extend` permission going together with the section, the permissions the extensions' inputs need,
 * Sonara 1.15.0 or later, and never on static modules. */
function insightsExtensionsProblems(manifest: Manifest, permissions: readonly string[]): string[] {
  const extensions: unknown = manifest.insights_extensions;
  if (extensions === undefined || extensions === null || (Array.isArray(extensions) && extensions.length === 0))
    return permissions.includes(INSIGHTS_PERMISSION) ? [`permissions: ${INSIGHTS_PERMISSION} needs insights_extensions`] : [];
  if (!Array.isArray(extensions)) return ["insights_extensions: a list of extensions"];
  const problems: string[] = [];
  if (manifest.runtime === "static") problems.push("insights_extensions: a static module has no service to ask");
  if (!permissions.includes(INSIGHTS_PERMISSION)) problems.push(`insights_extensions need the ${INSIGHTS_PERMISSION} permission`);
  // left out, Sonara takes it for 0.1.0
  if (olderThan(manifest.minimum_sonara_version ?? "0.1.0", INSIGHTS_SINCE))
    problems.push(`insights_extensions need minimum_sonara_version ${INSIGHTS_SINCE} or later`);
  if (extensions.length > INSIGHTS_LIMITS.extensions) problems.push(`insights_extensions: at most ${INSIGHTS_LIMITS.extensions}`);
  const seen = new Set<string>();
  extensions.forEach((spec: unknown, i) => {
    const where = `insights_extensions[${i}]`;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      problems.push(`${where}: an object with key, kind and label`);
      return;
    }
    problems.push(...insightsExtensionProblems(where, spec as Loose));
    for (const needed of insightsExtensionNeeds(spec as Loose)) if (!permissions.includes(needed)) problems.push(`${where}: needs the ${needed} permission`);
    const raw = (spec as Loose)["key"];
    if (typeof raw !== "string" || !INSIGHTS_EXTENSION_KEY.test(raw.trim())) return;
    if (seen.has(raw.trim())) problems.push("insights_extensions: a key is used twice");
    seen.add(raw.trim());
  });
  return problems;
}

/** Whether a version is before `since` (what comes after the third number doesn't count; false for what isn't a version). */
function olderThan(version: string, since: string): boolean {
  const numbers = (value: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(value)?.slice(1).map(Number);
  const [a, b] = [numbers(version), numbers(since)];
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && (a[at] as number) < (b[at] as number);
}

/** The module permissions an entry of `insights_extensions` needs besides `insights:extend`. */
export function insightsExtensionNeeds(extension: Loose): string[] {
  const needed = new Set<string>();
  const { kind, scope, inputs } = extension;
  if (has(INSIGHTS_SCOPED, kind) && has(INSIGHTS_SCOPES, scope) && Array.isArray(inputs)) {
    const known: Record<string, string> = INSIGHTS_INPUTS[scope as InsightsScope];
    for (const input of inputs) if (typeof input === "string" && Object.hasOwn(known, input.trim())) needed.add(known[input.trim()] as string);
  }
  if (kind === "dimension") needed.add(INSIGHTS_LABELS_NEED);
  return [...needed].sort();
}

/** One entry of `insights_extensions`: what the server's InsightsExtensionSpec refuses (texts and field names are trimmed
 * first, as the server trims them; a missing key takes the default). */
export function insightsExtensionProblems(where: string, extension: Loose): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(extension)) if (!has(INSIGHTS_EXTENSION_KEYS, name)) problems.push(`${where}: unknown field ${name}`);
  const { key, label, description, permission, unit, file, combine, multiple } = extension;
  const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : value);
  if (typeof key !== "string" || !INSIGHTS_EXTENSION_KEY.test(key.trim())) problems.push(`${where}.key: 2-32 lower case letters, digits and _, starting with a letter`);
  const kinds = Object.keys(INSIGHTS_KINDS);
  const kind = has(kinds, extension["kind"]) ? (extension["kind"] as InsightsKind) : undefined;
  if (!kind) problems.push(`${where}.kind: one of ${kinds.join(", ")}`);
  if (typeof label !== "string" || label.trim().length < 1 || label.trim().length > INSIGHTS_LIMITS.label) problems.push(`${where}.label: 1-${INSIGHTS_LIMITS.label} characters`);
  if (description !== undefined && description !== null && (typeof description !== "string" || description.trim().length > INSIGHTS_LIMITS.description))
    problems.push(`${where}.description: at most ${INSIGHTS_LIMITS.description} characters`);
  const scoped = has(INSIGHTS_SCOPED, kind);
  const given = extension["scope"] ?? undefined;
  const scope = has(INSIGHTS_SCOPES, given) ? (given as InsightsScope) : undefined;
  if (given !== undefined && !scope) problems.push(`${where}.scope: personal (asked for each person who turned it on) or server`);
  else if (scoped && !scope) problems.push(`${where}.scope: a ${kind} names its scope: personal or server`);
  if (kind) problems.push(...insightsMisplaced(where, extension, kind, scope));
  if (permission !== undefined && permission !== null && !has(INSIGHTS_READERS, trimmed(permission))) problems.push(`${where}.permission: one of ${INSIGHTS_READERS.join(", ")}`);
  const inputs: unknown = extension["inputs"] === undefined ? [] : extension["inputs"];
  if (!Array.isArray(inputs) || !inputs.every((i) => typeof i === "string")) problems.push(`${where}.inputs: a list of names`);
  else if (scoped && scope) {
    const names = inputs.map((i: string) => i.trim());
    const known = Object.keys(INSIGHTS_INPUTS[scope]);
    for (const name of names) if (!known.includes(name)) problems.push(`${where}.inputs: unknown ${name} (there are ${known.join(", ")})`);
    if (new Set(names).size !== names.length) problems.push(`${where}.inputs: something is there twice`);
  }
  problems.push(...insightsFieldProblems(where, extension["fields"] === undefined ? {} : extension["fields"]));
  if (kind === "metric" && !has(INSIGHTS_UNITS, trimmed(unit))) problems.push(`${where}.unit: one of ${INSIGHTS_UNITS.join(", ")}`);
  if (combine !== undefined && combine !== null && !has(INSIGHTS_COMBINE, combine)) problems.push(`${where}.combine: one of ${INSIGHTS_COMBINE.join(", ")}`);
  if (multiple !== undefined && multiple !== null && typeof multiple !== "boolean") problems.push(`${where}.multiple: true or false`);
  if (kind === "export" && !has(Object.keys(INSIGHTS_FILES), trimmed(file))) problems.push(`${where}.file: one of ${Object.keys(INSIGHTS_FILES).join(", ")}`);
  for (const [name, range, noun] of [["refresh_hours", INSIGHTS_REFRESH_HOURS, "hours"], ["timeout_ms", INSIGHTS_TIMEOUT_MS, "milliseconds"],
    ["first_days", INSIGHTS_FIRST_DAYS, "days"]] as const) {
    const value = extension[name] === undefined ? range.default : extension[name];
    if (name === "first_days" && value === null) continue; // like leaving it out; null isn't for the others
    if (!isNumber(value) || !Number.isInteger(value) || value < range.minimum || value > range.maximum) problems.push(`${where}.${name}: ${range.minimum}-${range.maximum} ${noun}`);
  }
  return problems;
}

/** Settings of an extension that mean nothing for its kind and scope, which the server refuses. */
function insightsMisplaced(where: string, extension: Loose, kind: InsightsKind, scope: InsightsScope | undefined): string[] {
  const scoped = has(INSIGHTS_SCOPED, kind);
  const metric = kind === "metric";
  const fits: Record<string, boolean> = {
    scope: scoped, inputs: scoped, unit: metric, combine: metric, first_days: metric, multiple: kind === "dimension", file: kind === "export",
  };
  if (!scoped || scope) {
    // without its scope, what depends on it can't be told
    fits["permission"] = scoped && scope === "server";
    fits["fields"] = scope === "personal" || kind === "export";
  }
  const problems: string[] = [];
  for (const [name, fitting] of Object.entries(fits)) {
    const value = extension[name];
    const nothing = value === undefined || value === null || (name === "inputs" && Array.isArray(value) && !value.length) ||
      (name === "fields" && typeof value === "object" && !Array.isArray(value) && !Object.keys(value as Loose).length);
    if (!fitting && !nothing) {
      const what = scoped && (name === "permission" || name === "fields") ? `${scope} ${kind}` : kind;
      problems.push(`${where}.${name}: means nothing for ${what} extensions`);
    }
  }
  return problems;
}

function insightsFieldProblems(where: string, fields: unknown): string[] {
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length > INSIGHTS_LIMITS.fields)
    return [`${where}.fields: an object of at most ${INSIGHTS_LIMITS.fields} settings`];
  const problems: string[] = [];
  for (const [name, field] of Object.entries(fields as Loose)) {
    const at = `${where}.fields.${name}`;
    if (!CONFIG_KEY.test(name.trim())) problems.push(`${at}: lower case letters, digits and _`);
    if (!field || typeof field !== "object" || Array.isArray(field)) {
      problems.push(`${at}: an object with type and title`);
      continue;
    }
    problems.push(...configFieldProblems(at, field as Loose));
    if ((field as Loose)["secret"] === true) problems.push(`${at}: a person's Insights settings are never secret (use a settings panel)`);
  }
  return problems;
}

/** `blend_extensions` checked like the server checks it: each extension (`blendExtensionFieldProblems`), unique keys,
 * at most 16, the `blend:extend` permission going together with the section, and never on static modules. */
function blendExtensionProblems(manifest: Manifest, permissions: readonly string[]): string[] {
  const extensions: unknown = manifest.blend_extensions;
  if (extensions === undefined || extensions === null || (Array.isArray(extensions) && extensions.length === 0))
    return permissions.includes(BLEND_PERMISSION) ? [`permissions: ${BLEND_PERMISSION} needs blend_extensions`] : [];
  if (!Array.isArray(extensions)) return ["blend_extensions: a list of extensions"];
  const problems: string[] = [];
  if (manifest.runtime === "static") problems.push("blend_extensions: a static module has no service to ask");
  if (!permissions.includes(BLEND_PERMISSION)) problems.push(`blend_extensions need the ${BLEND_PERMISSION} permission`);
  if (extensions.length > BLEND_LIMITS.extensions) problems.push(`blend_extensions: at most ${BLEND_LIMITS.extensions}`);
  const seen = new Set<string>();
  extensions.forEach((spec: unknown, i) => {
    const where = `blend_extensions[${i}]`;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      problems.push(`${where}: an object with key, kind and label`);
      return;
    }
    problems.push(...blendExtensionFieldProblems(where, spec as Loose));
    const raw = (spec as Loose)["key"];
    if (typeof raw !== "string" || !BLEND_EXTENSION_KEY.test(raw.trim())) return;
    if (seen.has(raw.trim())) problems.push("blend_extensions: a key is used twice");
    seen.add(raw.trim());
  });
  return problems;
}

/** One entry of `blend_extensions`: what the server's BlendExtensionSpec refuses (texts and field names are trimmed
 * first, as the server trims them; a missing key takes the default, an explicit null doesn't). */
function blendExtensionFieldProblems(where: string, extension: Loose): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(extension)) if (!has(BLEND_EXTENSION_KEYS, name)) problems.push(`${where}: unknown field ${name}`);
  const key = extension["key"];
  if (typeof key !== "string" || !BLEND_EXTENSION_KEY.test(key.trim())) problems.push(`${where}.key: 2-32 lower case letters, digits and _, starting with a letter`);
  const kind = extension["kind"];
  if (!has(Object.keys(BLEND_KINDS), kind)) problems.push(`${where}.kind: one of ${Object.keys(BLEND_KINDS).join(", ")}`);
  const label = extension["label"];
  if (typeof label !== "string" || label.trim().length < 1 || label.trim().length > BLEND_LIMITS.label) problems.push(`${where}.label: 1-${BLEND_LIMITS.label} characters`);
  const description = extension["description"];
  if (description !== undefined && description !== null && (typeof description !== "string" || description.trim().length > BLEND_LIMITS.description))
    problems.push(`${where}.description: at most ${BLEND_LIMITS.description} characters`);
  let fields: unknown = extension["fields"] === undefined ? {} : extension["fields"];
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length > BLEND_LIMITS.fields) {
    problems.push(`${where}.fields: an object of at most ${BLEND_LIMITS.fields} settings`);
    fields = {};
  }
  for (const [name, field] of Object.entries(fields as Loose)) {
    const at = `${where}.fields.${name}`;
    if (!CONFIG_KEY.test(name.trim())) problems.push(`${at}: lower case letters, digits and _`);
    if (!field || typeof field !== "object" || Array.isArray(field)) {
      problems.push(`${at}: an object with type and title`);
      continue;
    }
    problems.push(...configFieldProblems(at, field as Loose));
    if ((field as Loose)["secret"] === true) problems.push(`${at}: a Blend's settings are never secret (use config_schema)`);
  }
  if (kind === BLEND_PERSONAL_KIND && Object.keys(fields as Loose).length > 0)
    problems.push(`${where}: a taste_profile has no fields (people's settings belong in a settings panel)`);
  const timeout = extension["timeout_ms"] === undefined ? BLEND_TIMEOUT_MS.default : extension["timeout_ms"];
  if (!isNumber(timeout) || !Number.isInteger(timeout) || timeout < BLEND_TIMEOUT_MS.minimum || timeout > BLEND_TIMEOUT_MS.maximum)
    problems.push(`${where}.timeout_ms: ${BLEND_TIMEOUT_MS.minimum}-${BLEND_TIMEOUT_MS.maximum} milliseconds`);
  return problems;
}

/** `migration_adapters` checked like the server checks it: each adapter (`migrationAdapterFieldProblems`), unique keys,
 * the length of `module:<module id>:<key>`, and the `migration:adapter` permission and the `migration_integration`
 * capability going together with the section. */
function migrationAdapterProblems(manifest: Manifest, permissions: readonly string[]): string[] {
  const adapters: unknown = manifest.migration_adapters;
  const capabilities: readonly string[] = manifest.capabilities ?? [];
  const problems: string[] = [];
  if (adapters === undefined || adapters === null || (Array.isArray(adapters) && adapters.length === 0)) {
    if (permissions.includes(MIGRATION_PERMISSION)) problems.push(`permissions: ${MIGRATION_PERMISSION} needs migration_adapters`);
    if (capabilities.includes(MIGRATION_CAPABILITY)) problems.push(`capabilities: ${MIGRATION_CAPABILITY} needs migration_adapters`);
    return problems;
  }
  if (!Array.isArray(adapters)) return ["migration_adapters: a list of migration adapters"];
  if (manifest.runtime === "static") problems.push("migration_adapters: a static module has no service to read sources through");
  if (!permissions.includes(MIGRATION_PERMISSION)) problems.push(`migration_adapters need the ${MIGRATION_PERMISSION} permission`);
  if (!capabilities.includes(MIGRATION_CAPABILITY)) problems.push(`migration_adapters need the ${MIGRATION_CAPABILITY} capability`);
  if (adapters.length > MIGRATION_LIMITS.adapters) problems.push(`migration_adapters: at most ${MIGRATION_LIMITS.adapters}`);
  const seen = new Set<string>();
  adapters.forEach((spec: unknown, i) => {
    const where = `migration_adapters[${i}]`;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
      problems.push(`${where}: an object with key, name and categories`);
      return;
    }
    problems.push(...migrationAdapterFieldProblems(where, spec as Loose));
    const raw = (spec as Loose)["key"];
    if (typeof raw !== "string" || !MIGRATION_ADAPTER_KEY.test(raw.trim())) return;
    const key = raw.trim();
    if (seen.has(key)) problems.push("migration_adapters: a key is used twice");
    seen.add(key);
    if (`module:${manifest.id}:${key}`.length > MIGRATION_LIMITS.adapterId)
      problems.push(`${where}.key: 'module:', the module id, ':' and the key together are at most ${MIGRATION_LIMITS.adapterId} characters`);
  });
  return problems;
}

/** One entry of `migration_adapters`: what the server's MigrationAdapterSpec refuses (texts are trimmed first, as the
 * server trims them). */
function migrationAdapterFieldProblems(where: string, adapter: Loose): string[] {
  const problems: string[] = [];
  const isObject = (value: unknown): value is Loose => !!value && typeof value === "object" && !Array.isArray(value);
  // a missing key takes the server's default; an explicit null doesn't (the server refuses it)
  const given = (value: unknown, fallback: unknown): unknown => (value === undefined ? fallback : value);
  for (const name of Object.keys(adapter)) if (!has(MIGRATION_ADAPTER_KEYS, name)) problems.push(`${where}: unknown field ${name}`);
  const key = adapter["key"];
  if (typeof key !== "string" || !MIGRATION_ADAPTER_KEY.test(key.trim())) problems.push(`${where}.key: 2-32 lower case letters, digits and _, starting with a letter`);
  const name = adapter["name"];
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > MIGRATION_LIMITS.name) problems.push(`${where}.name: 1-${MIGRATION_LIMITS.name} characters`);
  const description = adapter["description"];
  if (description !== undefined && description !== null && (typeof description !== "string" || description.trim().length > MIGRATION_LIMITS.description))
    problems.push(`${where}.description: at most ${MIGRATION_LIMITS.description} characters`);
  if (!has(MIGRATION_SCOPES, given(adapter["scope"], "server"))) problems.push(`${where}.scope: personal (people connect it) or server (administrators connect it)`);
  let schema: unknown = given(adapter["config_schema"], {});
  if (!isObject(schema) || Object.keys(schema).length > MAX_CONFIG_FIELDS) {
    problems.push(`${where}.config_schema: an object of at most ${MAX_CONFIG_FIELDS} settings`);
    schema = {};
  }
  for (const [setting, field] of Object.entries(schema as Loose)) {
    const at = `${where}.config_schema.${setting}`;
    if (!CONFIG_KEY.test(setting.trim())) problems.push(`${at}: lower case letters, digits and _`);
    if (!isObject(field)) {
      problems.push(`${at}: an object with type and title`);
      continue;
    }
    problems.push(...configFieldProblems(at, field));
  }
  let categories: unknown = adapter["categories"];
  if (!isObject(categories) || Object.keys(categories).length === 0) {
    problems.push(`${where}.categories: an object with at least one migration category`);
    categories = {};
  }
  for (const [category, declared] of Object.entries(categories as Loose)) {
    const at = `${where}.categories.${category}`;
    if (!has(MIGRATION_CATEGORIES, category.trim())) problems.push(`${at}: unknown migration category`);
    if (!isObject(declared)) {
      problems.push(`${at}: an object with support`);
      continue;
    }
    for (const name of Object.keys(declared)) if (!has(MIGRATION_CATEGORY_KEYS, name)) problems.push(`${at}: unknown field ${name}`);
    const support = declared["support"];
    const reason = declared["reason"];
    if (!has(MIGRATION_SUPPORT_LEVELS, support)) problems.push(`${at}.support: full, partial or unsupported`);
    else if (has(MIGRATION_BUNDLE_ONLY, category.trim()) && support !== "unsupported")
      problems.push(`${at}: only Sonara bundles carry this category, declare it unsupported`);
    if (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.trim().length > MIGRATION_LIMITS.reason))
      problems.push(`${at}.reason: at most ${MIGRATION_LIMITS.reason} characters`);
    else if ((support === "partial" || support === "unsupported") && !(typeof reason === "string" && reason.trim()))
      problems.push(`${at}: a partial or unsupported category needs a reason people can read`);
    if (typeof given(declared["incremental"], false) !== "boolean") problems.push(`${at}.incremental: true or false`);
  }
  const versions = adapter["supported_versions"];
  if (versions !== undefined && versions !== null && (typeof versions !== "string" || versions.trim().length > MIGRATION_LIMITS.supportedVersions))
    problems.push(`${where}.supported_versions: at most ${MIGRATION_LIMITS.supportedVersions} characters`);
  let limitations: unknown = given(adapter["limitations"], []);
  if (!Array.isArray(limitations) || limitations.length > MIGRATION_LIMITS.limitations) {
    problems.push(`${where}.limitations: a list of at most ${MIGRATION_LIMITS.limitations} sentences`);
    limitations = [];
  }
  (limitations as unknown[]).forEach((item, n) => {
    if (typeof item !== "string" || item.trim().length < 1 || item.trim().length > MIGRATION_LIMITS.limitation)
      problems.push(`${where}.limitations[${n}]: a sentence of at most ${MIGRATION_LIMITS.limitation} characters`);
  });
  return problems;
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

/** One setting of `config_schema` (or of a Watch target type's `fields`, or of a migration adapter's
 * `config_schema`): what the server's ConfigField refuses. */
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
