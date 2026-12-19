"""Building and checking module manifests before registering them with Sonara.

The server validates manifests strictly (``POST /api/v1/modules/validate`` gives the full report); :meth:`check`
catches the common mistakes offline, the ``automation``, ``storage``, ``version_types``, ``watch_targets``,
``migration_adapters``, ``blend_extensions`` and ``insights_extensions`` sections included.
:func:`assets_from_folder` builds the ``assets`` section for custom components from a local folder.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

ID = re.compile(r"^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$")
SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
PERMISSIONS = {"library:read", "library:write", "playback:read", "playback:write", "playlists:read", "playlists:write",
               "statistics:read", "imports:create", "downloads:read", "downloads:request", "events:subscribe",
               "recognition:audio", "users:read", "ui:custom_code", "library:scan", "inbox:upload",
               "analysis:write", "notifications:read", "automation:triggers", "automation:actions",
               "storage:adapter", "versions:write", "watch:targets", "migration:adapter", "blend:extend",
               "insights:extend"}  # fmt: skip
# Scopes only a module's service key gets (personal API keys can't use the endpoints behind them).
MODULE_ONLY_SCOPES = ("analysis:write", "automation:events", "versions:write")
CAPABILITIES = {"discovery_provider", "metadata_provider", "external_service", "music_video_provider",
                "recognition_provider", "acquisition_provider", "library_scanner", "filesystem_integration",
                "storage_integration", "notification_integration", "automation_integration", "ui_extension",
                "audio_analysis", "recommendation_engine", "export_provider", "theme", "migration_integration",
                "authentication_integration"}  # fmt: skip
UNSUPPORTED_CAPABILITIES = {"authentication_integration"}
FRONTEND_KEYS = ("sidebar", "settings_panels", "dashboard_cards", "context_actions", "page_actions",
                 "import_providers", "discovery_sections", "metadata_fields", "rewind_cards", "right_panels",
                 "themes", "slots", "seek_bar_markers", "components")  # fmt: skip
EVENTS = {"track.discovered", "track.imported", "track.identification_requested", "track.metadata_updated",
          "track.analysis_completed", "track.duplicate_detected", "playlist.created", "playlist.updated",
          "playlist.sync_completed", "playback.started", "playback.completed", "discovery.requested",
          "library.scan_requested", "library.scan_completed", "download.requested", "download.completed",
          "rewind.generated", "user.created", "system.started", "notification.created",
          # Sonara Flow (Phase 29)
          "track.removed", "track.identified", "track.identification_failed", "track.genre_assigned",
          "track.file_missing", "track.original_missing", "track.alternative_discovered", "album.added",
          "artist.added", "download.started", "download.failed", "acquisition.approval_requested",
          "subscription.entry_added", "source.discovered", "playback.skipped", "playback.paused",
          "playback.queue_finished", "playback.device_changed", "listening.milestone", "track.liked",
          "track.disliked", "playlist.track_added", "artist.followed", "user.preference_changed",
          "maintenance.completed", "storage.threshold_reached", "backup.completed", "integration.unavailable",
          "module.installed", "module.updated", "job.failed",
          # Sonara Storage (Phase 31)
          "storage.quota_exceeded", "storage.provider_unavailable", "storage.provider_recovered",
          "storage.cache_threshold_reached", "storage.replication_completed", "storage.migration_completed",
          "storage.integrity_failed",
          # Recording versions (Phase 33)
          "track.alternative_imported", "track.original_discovered", "track.alternative_version_discovered",
          "track.relationship_established", "track.relationship_review_requested",
          # Bandwidth and cost protection (Phase 34)
          "storage.bandwidth_threshold_reached", "storage.request_threshold_reached",
          "storage.budget_threshold_reached", "storage.cache_hit_rate_low", "storage.billing_period_reset",
          "storage.abnormal_usage_detected", "storage.user_quota_exhausted", "storage.variant_generated",
          # Sonara Collections (Phase 35)
          "collection.created", "collection.updated", "collection.completed", "collection.incomplete",
          "collection.archived", "collection.threshold_reached", "collection.quota_reached",
          "collection.requirement_discovered", "collection.requirement_satisfied",
          "collection.requirement_unavailable", "collection.review_required", "artist.monitoring_enabled",
          "artist.monitoring_disabled", "artist.discography_updated", "release.discovered",
          "release.edition_discovered", "album.completed", "album.incomplete", "album.liked", "artist.liked",
          # Sonara Quality (Phase 36)
          "quality.analysis_completed", "quality.analysis_failed", "quality.integrity_failed",
          "quality.suspected_transcode", "quality.profile_violation", "quality.target_achieved",
          "quality.fallback_accepted", "quality.fallback_available", "quality.upgrade_available",
          "quality.approval_required", "quality.upgrade_started", "quality.upgrade_completed", "quality.upgrade_failed",
          "quality.preferred_changed", "quality.backup_created", "quality.backup_failed", "quality.backup_expiring",
          "quality.backup_expired", "quality.backup_quota_reached", "quality.rollback_completed",
          # Sonara Watch (Phase 37): the shared catalog (system) and one person's monitoring (user)
          "watch.release_date_changed", "watch.release_delayed", "watch.release_cancelled", "watch.release_available",
          "watch.catalog_changed", "watch.collaboration_discovered", "watch.music_video_discovered",
          "watch.monitoring_failed", "watch.quota_reached", "watch.monitoring_paused", "watch.monitoring_resumed",
          "watch.release_approaching", "watch.release_due", "watch.discovery_matched", "watch.playlist_changed",
          # Sonara Migration (Phase 38): about the person who owns the migration
          "migration.created", "migration.preview_completed", "migration.approved", "migration.started",
          "migration.stage_completed", "migration.records_imported", "migration.match_required", "migration.paused",
          "migration.resumed", "migration.quota_reached", "migration.completed", "migration.partially_completed",
          "migration.failed", "migration.rollback_started", "migration.rollback_completed",
          "migration.sync_completed",
          # Sonara Vault (Phase 40): backups, verification, restores and protection (system events)
          "vault.backup_started", "vault.backup_completed", "vault.backup_failed", "vault.backup_overdue",
          "vault.verification_completed", "vault.verification_failed", "vault.restore_test_completed",
          "vault.restore_test_failed", "vault.recovery_point_created", "vault.recovery_point_expiring",
          "vault.retention_threshold_reached", "vault.backup_quota_reached", "vault.recovery_objective_violated",
          "vault.restore_completed", "vault.restore_failed", "vault.protection_blocked",
          # Sonara Time Machine (Phase 41): memories, eras, chapters, milestones and soundtracks (the person's events)
          "timemachine.memory_available", "timemachine.anniversary_reached",
          "timemachine.forgotten_favorite_discovered", "timemachine.era_detected", "timemachine.chapter_created",
          "timemachine.milestone_discovered", "timemachine.historical_mix_generated",
          "timemachine.historical_recording_missing", "timemachine.history_import_completed",
          "timemachine.memory_rediscovered",
          # Sonara Blend (Phase 42): one copy for each person in the Blend, ids, codes, days and counts only
          "blend.created", "blend.member_joined", "blend.member_left", "blend.refreshed", "blend.generation_failed",
          "blend.track_suggested", "blend.track_approved", "blend.shared_favorite", "blend.compatibility_reached",
          "blend.discovery_liked", "blend.track_unavailable", "blend.track_available", "blend.milestone_reached",
          "blend.recap_ready",
          # Sonara Insights (Phase 43): the person's own listening and reports, and one about the library (the last, a
          # system event); ids, counts, codes and days only
          "insights.milestone_reached", "insights.streak_reached", "insights.favorite_artist_changed",
          "insights.genre_discovered", "insights.report_ready", "insights.report_failed", "insights.export_ready",
          "insights.completeness_dropped"}  # fmt: skip
# static: no service at all, only interface items, custom components and their files.
RUNTIMES = ("container", "remote", "static")
# The web app's places (frontend.slots): the context Sonara sends as a query parameter, and the permission it needs.
SLOTS: dict[str, tuple[str | None, str | None]] = {
    "home.top": (None, None), "home.bottom": (None, None), "library.top": (None, None), "search.top": (None, None),
    "stats.top": (None, None), "stats.bottom": (None, None), "queue.top": (None, None),
    "album.header": ("album_id", "library:read"), "album.footer": ("album_id", "library:read"),
    "artist.header": ("artist_id", "library:read"), "artist.footer": ("artist_id", "library:read"),
    "playlist.header": ("playlist_id", "playlists:read"), "playlist.footer": ("playlist_id", "playlists:read"),
    "track.details": ("track_id", "library:read"),
    "now_playing.top": ("track_id", "playback:read"), "now_playing.bottom": ("track_id", "playback:read"),
    "player.extra": ("track_id", "playback:read"), "full_screen.bottom": ("track_id", "playback:read"),
}  # fmt: skip
MARKER_KINDS = ("chapter", "cue", "highlight")
MAX_MARKERS, MAX_RANGES = 100, 50
# Custom components (ui:custom_code): where they appear and what they may ask the web app for.
COMPONENT_TARGETS = ("embed", "seek_bar", "visualizer", "artwork", "background")
COMPONENT_CAPABILITIES = ("playback.state", "playback.control", "track.waveform", "audio.spectrum", "navigate",
                          "module.actions", "storage")  # fmt: skip
LISTENING_CAPABILITIES = frozenset({"playback.state", "track.waveform", "audio.spectrum"})
# Component files: the types Sonara accepts (with the content type it serves them with) and the limits.
ASSET_TYPES = {".css": "text/css; charset=utf-8", ".gif": "image/gif", ".html": "text/html; charset=utf-8",
               ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".js": "text/javascript; charset=utf-8",
               ".json": "application/json", ".mjs": "text/javascript; charset=utf-8", ".png": "image/png",
               ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm",
               ".webp": "image/webp", ".woff2": "font/woff2"}  # fmt: skip
MAX_ASSET_FILES, MAX_ASSET_BYTES, MAX_ASSETS_TOTAL = 30, 2 * 1024 * 1024, 5 * 1024 * 1024
ASSET_PATH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}(/[A-Za-z0-9][A-Za-z0-9_.-]{0,80}){0,3}$")
ASSET_BASE_URL = re.compile(r"^https://[^\s?#]{4,400}/$")
# Items with content: a source (blocks) or an embed component; Rewind cards take a source only. And what a static
# module can't have (Sonara would call it). All of these are in the protocol description (protocol/).
CONTENT_GROUPS = ("sidebar", "dashboard_cards", "discovery_sections", "right_panels", "slots")
SOURCE_ONLY_GROUPS = ("rewind_cards",)
SERVICE_GROUPS = ("context_actions", "page_actions", "import_providers", "seek_bar_markers", "settings_panels")
STATIC_FORBIDDEN = ("entrypoint", "events", "provider", "config_schema", *(f"frontend.{g}" for g in SERVICE_GROUPS),
                    "automation")  # fmt: skip
STATIC_PERMISSIONS = ("ui:custom_code",)
COMPONENT_HEIGHT = (40, 1200, 160)  # minimum, maximum, default (embeds)
REFRESH_S = (30, 86400, 300)  # minimum, maximum, default
# Where Sonara fetches content from the module: GET /sonara/v1/ui<source>.
SOURCE = re.compile(r"^/[a-z0-9][a-z0-9/_.-]{0,100}$")
# Settings panels: blocks from the module for each person (source), or without one the module's settings form
# (config_schema) for administrators. Never a component.
OPTIONAL_SOURCE_GROUPS = ("settings_panels",)
# config_schema: the settings an administrator fills in (checked like the server checks them).
CONFIG_KEY = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
MAX_CONFIG_FIELDS = 40
CONFIG_FIELD_TYPES = ("string", "integer", "number", "boolean")
CONFIG_FIELDS = ("type", "title", "description", "default", "enum", "minimum", "maximum", "max_length", "pattern",
                 "secret", "required")  # fmt: skip
CONFIG_TITLE_MAX, CONFIG_DESCRIPTION_MAX, CONFIG_ENUM_MAX, CONFIG_PATTERN_MAX = 80, 300, 50, 200
CONFIG_MAX_LENGTH = (1, 10_000)
# Provider operations (POST /sonara/v1/provider/<operation>).
PROVIDER_OPERATIONS = ("search_tracks", "search_albums", "search_artists", "get_track", "get_album", "get_artist",
                       "get_playlist", "get_recommendations", "get_preview", "get_tracklist", "get_music_videos",
                       # Sonara Collections (Phase 35): catalog work
                       "get_artist_discography", "get_release_group", "get_release", "get_upcoming_releases",
                       # Sonara Watch (Phase 37): the module's own monitoring target types
                       "watch_check")  # fmt: skip
# Provider capabilities (the manifest's provider.capabilities), Sonara Collections' and Sonara Watch's included. A
# listing is never availability for download, and never permission to acquire.
PROVIDER_CAPABILITIES = ("track_search", "album_search", "artist_search", "playlist_import", "catalog_metadata",
                         "artwork", "music_videos", "audio_previews", "recommendations", "tracklists",
                         "artist_discography", "release_groups", "release_tracklists", "upcoming_releases",
                         "catalog_changes", "release_availability", "regional_availability", "event_notifications",
                         "label_releases", "catalog_search", "watch_targets")  # fmt: skip
# Sonara Watch (Phase 37): the manifest's "watch_targets", kinds of monitoring targets the module checks. Needs the
# watch:targets permission and a provider with the watch_targets capability; never on static modules. Sonara calls
# POST /sonara/v1/provider/watch_check with {type, filters, since, cursor} for due targets, within Watch's request
# budget, and expects {items: [{id, kind, title, artist?, release_title?, release_date?, published_at?,
# musicbrainz_artist_id?, musicbrainz_release_group_id?, isrc?, url?, confidence?}], cursor?} (at most 25 items).
# Requests carry the target's settings only, never who watches it; titles are kept as plain text and url, when given,
# must be https: Sonara neither keeps nor shows it (never fetched or followed). Targets are monitoring targets of kind "module" with
# module_type "<module id>:<key>".
WATCH_TARGETS_PERMISSION, WATCH_TARGETS_CAPABILITY = "watch:targets", "watch_targets"
WATCH_TARGET_KEY = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
WATCH_TARGET_KEYS = ("key", "label", "description", "fields", "min_interval_minutes")
WATCH_ITEM_KINDS = ("release", "recording", "video", "announcement", "event")
WATCH_ITEM_FIELDS = ("id", "kind", "title", "artist", "release_title", "release_date", "published_at",
                     "musicbrainz_artist_id", "musicbrainz_release_group_id", "isrc", "url", "confidence")  # fmt: skip
WATCH_REQUEST_FIELDS, WATCH_RESPONSE_FIELDS = ("type", "filters", "since", "cursor"), ("items", "cursor")
MAX_WATCH_TARGETS, MAX_WATCH_TARGET_FIELDS, MAX_WATCH_ITEMS = 10, 10, 25
WATCH_LABEL_MAX, WATCH_DESCRIPTION_MAX = 60, 300
WATCH_INTERVAL_MINUTES = (60, 10_080, 360)  # minimum, maximum, default
# Sonara Migration (Phase 38): the manifest's "migration_adapters", sources the module reads for Sonara Migration, one
# way into Sonara. Needs the migration:adapter permission and the migration_integration capability; never on static
# modules. An adapter is "module:<module id>:<key>" (at most 160 characters). Sonara calls
# POST /sonara/v1/migration/<key>/<operation> (MIGRATION_OPERATIONS), signed, with the source's settings in "config"
# (secret fields included, kept encrypted with the source's credential and never logged, returned or exported), and
# reads JSON answers of at most 1 MB within 30 seconds. records pages through a category ({config, category, cursor,
# source_user_id, limit}: at most 500 records a page; a null cursor ends the category); Sonara turns records into its
# normalized records (the protocol's record_types) and never writes anything back to the source. Each category an
# adapter declares is full, partial or unsupported (the last two with a reason people can read), and the capabilities
# call can't report a category above what the manifest declares. "personal" adapters are connected by people
# (migration.use), "server" ones (the default) by administrators (migration.manage).
MIGRATION_PERMISSION, MIGRATION_CAPABILITY = "migration:adapter", "migration_integration"
MIGRATION_ADAPTER_KEY = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
MIGRATION_ADAPTER_KEYS = ("key", "name", "description", "scope", "config_schema", "categories", "supported_versions",
                          "limitations")  # fmt: skip
MIGRATION_SCOPES = ("personal", "server")  # "server" by default
MIGRATION_CATEGORIES = ("users", "media", "storage", "library", "metadata", "artwork", "tags", "playlists",
                        "smart_playlists", "favorites", "ratings", "follows", "play_counts", "history", "wishlist",
                        "collections", "monitoring", "quality_profiles", "automation", "lyrics", "music_videos",
                        "preferences", "settings")  # fmt: skip
# only Sonara bundles carry these: a module adapter declares them unsupported (they have no module records)
MIGRATION_BUNDLE_ONLY = ("automation", "lyrics", "preferences", "settings")
MIGRATION_CATEGORY_KEYS = ("support", "reason", "incremental")
MIGRATION_SUPPORT_LEVELS = ("full", "partial", "unsupported")  # what the manifest declares per category
MIGRATION_PATH = "/migration/{key}/{operation}"  # under /sonara/v1, called by Sonara
MIGRATION_OPERATIONS = ("test", "capabilities", "users", "records")
MIGRATION_REQUEST_FIELDS: dict[str, tuple[str, ...]] = {
    "test": ("config",), "capabilities": ("config",), "users": ("config",),
    "records": ("config", "category", "cursor", "source_user_id", "limit"),
}  # fmt: skip
MIGRATION_RESPONSE_FIELDS: dict[str, tuple[str, ...]] = {
    "test": ("ok", "detail", "version", "installation_id", "account_ref"),
    "capabilities": ("version", "categories", "areas", "notes"), "users": ("users",),
    "records": ("records", "cursor", "total"),
}  # fmt: skip
MAX_MIGRATION_ADAPTERS, MAX_MIGRATION_LIMITATIONS, MIGRATION_RECORDS_LIMIT = 10, 20, 500
MIGRATION_NAME_MAX, MIGRATION_DESCRIPTION_MAX, MIGRATION_REASON_MAX = 80, 300, 300
MIGRATION_VERSIONS_MAX, MIGRATION_LIMITATION_MAX = 200, 300
MIGRATION_ADAPTER_MAX = 160  # "module:<module id>:<key>"
MIGRATION_TIMEOUT_S, MIGRATION_MAX_JSON_RESPONSE = 30, 1_000_000
# Sonara Blend (Phase 42): the manifest's "blend_extensions", what the module adds to Blends (shared playlists made from
# several people's taste). Needs the blend:extend permission (and the other way round); never on static modules. Each
# extension has one kind, and each kind one operation (BLEND_KINDS): Sonara calls POST /sonara/v1/blend/<key>/<operation>,
# signed, from background jobs only, and waits timeout_ms (500-10000, 5000 by default). "fields" is the form a Blend's
# owner fills in (like config_schema, never secret: the values are kept with the Blend's settings and sent as "config");
# a taste_profile has none, as each person turns it on for themselves. What is sent and what may come back:
# sonara_sdk.blend.
BLEND_PERMISSION = "blend:extend"
BLEND_EXTENSION_KEY = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
BLEND_EXTENSION_KEYS = ("key", "kind", "label", "description", "fields", "timeout_ms")
BLEND_KINDS: dict[str, str] = {
    "compatibility": "score", "taste_profile": "profile", "strategy": "rank", "rule": "filter", "voting": "decide",
    "statistics": "cards", "challenge": "questions", "artwork": "draw",
}  # fmt: skip
BLEND_PERSONAL_KIND = "taste_profile"  # no fields: each person turns it on for themselves
MAX_BLEND_EXTENSIONS, MAX_BLEND_EXTENSION_FIELDS = 16, 10
BLEND_LABEL_MAX, BLEND_DESCRIPTION_MAX = 60, 300
BLEND_TIMEOUT_MS = (500, 10_000, 5_000)  # minimum, maximum, default
BLEND_PATH = "/blend/{key}/{operation}"  # under /sonara/v1, called by Sonara
# Sonara Insights (Phase 43): the manifest's "insights_extensions", what the module adds to Insights (statistics,
# dashboards, reports and files). Needs the insights:extend permission (and the other way round), the permissions its
# inputs need, and minimum_sonara_version 1.15.0; never on static modules. Each extension has one kind, and each kind one
# operation (INSIGHTS_KINDS): Sonara calls POST /sonara/v1/insights/<key>/<operation>, signed, from background jobs only,
# waits timeout_ms (500-10000, 5000 by default) and keeps the answer for refresh_hours (1-720, 24 by default). A metric,
# report or widget is about one person ("personal") or about the server; "inputs" are the totals it would like with each
# call; "fields" is the form each person fills in (like config_schema, never secret; personal extensions and file formats
# only, sent as "config"). What is sent and what may come back: sonara_sdk.insights.
INSIGHTS_PERMISSION = "insights:extend"
INSIGHTS_SINCE = (1, 15, 0)  # the lowest minimum_sonara_version
INSIGHTS_EXTENSION_KEY = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
INSIGHTS_EXTENSION_KEYS = ("key", "kind", "label", "description", "scope", "permission", "inputs", "fields",
                           "refresh_hours", "timeout_ms", "unit", "combine", "first_days", "multiple", "file")  # fmt: skip
INSIGHTS_KINDS: dict[str, str] = {
    "metric": "values", "dimension": "labels", "report": "document", "widget": "content", "billing": "charges",
    "export": "file",
}  # fmt: skip
INSIGHTS_SCOPED = ("metric", "report", "widget")  # the kinds that name their scope
INSIGHTS_SCOPES = ("personal", "server")
# What an extension of each scope may ask for -> the module permission it needs besides insights:extend.
INSIGHTS_INPUTS: dict[str, dict[str, str]] = {
    "personal": {"listening_days": "statistics:read", "top_artists": "statistics:read",
                 "top_tracks": "statistics:read", "top_genres": "statistics:read"},
    "server": {"library_totals": "library:read"},
}  # fmt: skip
INSIGHTS_LABELS_NEED = "library:read"  # a dimension is sent titles and artists of the library's recordings
# The Sonara permissions an extension about the server may name ("permission": who sees it; the first by default).
INSIGHTS_READERS = ("system.manage", "storage.manage", "library.manage", "quality.manage", "acquisition.manage",
                    "flow.manage")  # fmt: skip
INSIGHTS_UNITS = ("count", "ms", "percent", "ratio", "score", "days", "bytes", "bytes_per_second", "money", "bpm",
                  "lufs", "hz", "kbps", "rating")  # fmt: skip
INSIGHTS_COMBINE = ("sum", "average", "last")  # how a metric's days become weeks, months and a total
INSIGHTS_FILES: dict[str, str] = {  # the files an export format may write -> what Sonara serves them as
    "csv": "text/csv", "tsv": "text/tab-separated-values", "txt": "text/plain", "md": "text/markdown",
    "json": "application/json", "jsonl": "application/x-ndjson", "xml": "application/xml", "yaml": "application/yaml",
    "ics": "text/calendar", "pdf": "application/pdf", "parquet": "application/vnd.apache.parquet",
    "sqlite": "application/vnd.sqlite3", "zip": "application/zip",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
}  # fmt: skip
MAX_INSIGHTS_EXTENSIONS, MAX_INSIGHTS_EXTENSION_FIELDS = 16, 10
INSIGHTS_LABEL_MAX, INSIGHTS_DESCRIPTION_MAX = 60, 300
INSIGHTS_REFRESH_HOURS = (1, 720, 24)  # minimum, maximum, default
INSIGHTS_FIRST_DAYS = (1, 3650, 365)  # how far back a metric is asked the first time
INSIGHTS_TIMEOUT_MS = (500, 10_000, 5_000)
INSIGHTS_PATH = "/insights/{key}/{operation}"  # under /sonara/v1, called by Sonara
# get_music_videos (provider capability music_videos): videos on these services, which Sonara plays in their own
# embedded players. Body {track: {title, artists, album, duration_ms, isrc, musicbrainz_recording_id}, limit};
# answer {videos: [{url, title, channel?, duration_ms?, official?, kind?, confidence?}]}.
MUSIC_VIDEO_HOSTS = ("youtube", "vimeo", "dailymotion")
VIDEO_KINDS = ("official", "lyric", "live", "acoustic", "visualizer", "user", "alternate")
MAX_VIDEOS = 10


def asset_type(path: str) -> str | None:
    """The content type Sonara serves a component file with, or None for a type it refuses."""
    return ASSET_TYPES.get(PurePosixPath(path).suffix.lower())


@dataclass
class Manifest:
    id: str
    name: str
    version: str
    entrypoint: str | None = None  # every runtime but static
    description: str = ""
    author: str = ""
    license: str = ""
    sonara_api_version: str = "1"
    minimum_sonara_version: str = "1.0.0"
    runtime: str = "container"
    capabilities: list[str] = field(default_factory=list)
    permissions: list[str] = field(default_factory=list)
    events: list[str] = field(default_factory=list)
    config_schema: dict[str, Any] = field(default_factory=dict)
    frontend: dict[str, Any] = field(default_factory=dict)
    provider: dict[str, Any] | None = None
    homepage: str | None = None
    repository: str | None = None
    documentation: str | None = None
    maximum_sonara_version: str | None = None
    network: dict[str, Any] = field(default_factory=dict)
    hooks: dict[str, Any] = field(default_factory=dict)
    assets: dict[str, Any] | None = None  # {base_url?, files: [{path, sha256}]}; see assets_from_folder()
    # Sonara Flow: {triggers: [...], actions: [...]}; Module.automation_manifest() builds it (sonara_sdk.automation)
    automation: dict[str, Any] | None = None
    # Storage adapters: {providers: [...]}; Module.storage_manifest() builds it (sonara_sdk.storage)
    storage: dict[str, Any] | None = None
    # Recording versions: [{slug, name, description?, category, same_performance?, keywords?}]; needs versions:write
    # (sonara_sdk.versions)
    version_types: list[dict[str, Any]] = field(default_factory=list)
    # Sonara Watch: [{key, label, description?, fields?, min_interval_minutes?}]; needs watch:targets and a provider
    # with the watch_targets capability (see WATCH_TARGET_KEYS)
    watch_targets: list[dict[str, Any]] = field(default_factory=list)
    # Sonara Migration: [{key, name, description?, scope?, config_schema?, categories, supported_versions?,
    # limitations?}]; needs migration:adapter and the migration_integration capability (see MIGRATION_ADAPTER_KEYS)
    migration_adapters: list[dict[str, Any]] = field(default_factory=list)
    # Sonara Blend: [{key, kind, label, description?, fields?, timeout_ms?}]; needs blend:extend (see BLEND_EXTENSION_KEYS);
    # Module.blend_manifest() builds it (sonara_sdk.blend)
    blend_extensions: list[dict[str, Any]] = field(default_factory=list)
    # Sonara Insights: [{key, kind, label, ...}]; needs insights:extend and Sonara 1.15.0 (see INSIGHTS_EXTENSION_KEYS);
    # Module.insights_manifest() builds it (sonara_sdk.insights)
    insights_extensions: list[dict[str, Any]] = field(default_factory=list)

    @classmethod
    def load(cls, path: str | Path) -> Manifest:
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Manifest:
        known = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in data.items() if k in known})

    def to_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if v not in (None, [], {})} | {
            "sonara_api_version": self.sonara_api_version
        }

    def check(self) -> list[str]:
        """Problems Sonara would refuse (empty when it looks fine)."""
        problems = []
        if not ID.fullmatch(self.id):
            problems.append("id: use a reverse-DNS style id such as community.example.scanner")
        if not SEMVER.fullmatch(self.version):
            problems.append("version: use 1.2.3")
        if self.runtime not in RUNTIMES:
            problems.append("runtime: container, remote or static")
        if self.runtime == "static":
            problems += self._static_problems()
        elif not self.entrypoint or not re.fullmatch(r"https?://\S+", self.entrypoint):
            problems.append("entrypoint: an http(s) address (only static modules have none)")
        problems += [f"permissions: unknown {p}" for p in self.permissions if p not in PERMISSIONS]
        problems += [f"events: unknown {e}" for e in self.events if e not in EVENTS]
        problems += [f"capabilities: unknown {c}" for c in self.capabilities if c not in CAPABILITIES]
        problems += [f"capabilities: {c} isn't available to modules" for c in self.capabilities
                     if c in UNSUPPORTED_CAPABILITIES]  # fmt: skip
        problems += [f"frontend: unknown {k}" for k in self.frontend if k not in FRONTEND_KEYS]
        if self.events and "events:subscribe" not in self.permissions:
            problems.append("events need the events:subscribe permission")
        from sonara_sdk import automation, storage, versions

        return (problems + self._config_problems() + self._ui_problems() + self._assets_problems()
                + automation.check(self.automation, self.permissions)
                + storage.check(self.storage, self.permissions, self.capabilities, self.runtime)
                + versions.check(self.version_types, self.permissions, self.runtime)
                + self._watch_target_problems() + self._migration_adapter_problems()
                + self._blend_extension_problems() + self._insights_extension_problems())  # fmt: skip

    def _config_problems(self) -> list[str]:
        """``config_schema`` checked like the server checks it (keys, field types, lengths, limits, unknown keys)."""
        schema: Any = self.config_schema
        if not isinstance(schema, dict):
            return ["config_schema: an object of settings"]
        problems = []
        if len(schema) > MAX_CONFIG_FIELDS:
            problems.append(f"config_schema: at most {MAX_CONFIG_FIELDS} settings")
        for key, spec in schema.items():
            where = f"config_schema.{key}"
            if not isinstance(key, str) or not CONFIG_KEY.fullmatch(key):
                problems.append(f"config key {key!r}: lower case letters, digits and _")
            if not isinstance(spec, dict):
                problems.append(f"{where}: an object with type and title")
                continue
            problems += _config_field_problems(where, spec)
        return problems

    def _watch_target_problems(self) -> list[str]:
        """``watch_targets`` checked like the server checks it: keys, labels, non-secret fields, the interval, and the
        watch:targets permission and the provider's watch_targets capability going together with the section."""
        targets: Any = self.watch_targets
        provider = self.provider if isinstance(self.provider, dict) else {}
        capable = WATCH_TARGETS_CAPABILITY in (provider.get("capabilities") or [])
        if not targets:
            problems = []
            if WATCH_TARGETS_PERMISSION in self.permissions:
                problems.append(f"permissions: {WATCH_TARGETS_PERMISSION} needs watch_targets")
            if capable:
                problems.append(f"provider.capabilities: {WATCH_TARGETS_CAPABILITY} needs watch_targets")
            return problems
        if not isinstance(targets, list):
            return ["watch_targets: a list of target types"]
        problems = []
        if self.runtime == "static":
            problems.append("watch_targets: a static module has no service to check targets")
        if WATCH_TARGETS_PERMISSION not in self.permissions:
            problems.append(f"watch_targets need the {WATCH_TARGETS_PERMISSION} permission")
        if not capable:
            problems.append(f"watch_targets need a provider with the {WATCH_TARGETS_CAPABILITY} capability")
        if len(targets) > MAX_WATCH_TARGETS:
            problems.append(f"watch_targets: at most {MAX_WATCH_TARGETS}")
        seen: set[str] = set()
        for i, spec in enumerate(targets):
            where = f"watch_targets[{i}]"
            if not isinstance(spec, dict):
                problems.append(f"{where}: an object with key and label")
                continue
            problems += [f"{where}: unknown field {k}" for k in spec if k not in WATCH_TARGET_KEYS]
            key = spec.get("key")
            if not isinstance(key, str) or not WATCH_TARGET_KEY.fullmatch(key):
                problems.append(f"{where}.key: 2-32 lower case letters, digits and _, starting with a letter")
            elif key in seen:
                problems.append("watch_targets: a key is used twice")
            else:
                seen.add(key)
            label = spec.get("label")
            if not isinstance(label, str) or not 1 <= len(label) <= WATCH_LABEL_MAX:
                problems.append(f"{where}.label: 1-{WATCH_LABEL_MAX} characters")
            description = spec.get("description")
            if description is not None and (not isinstance(description, str)
                                            or len(description) > WATCH_DESCRIPTION_MAX):  # fmt: skip
                problems.append(f"{where}.description: at most {WATCH_DESCRIPTION_MAX} characters")
            fields: Any = spec.get("fields", {})
            if not isinstance(fields, dict) or len(fields) > MAX_WATCH_TARGET_FIELDS:
                problems.append(f"{where}.fields: an object of at most {MAX_WATCH_TARGET_FIELDS} settings")
                fields = {}
            for name, field_spec in fields.items():
                at = f"{where}.fields.{name}"
                if not isinstance(name, str) or not CONFIG_KEY.fullmatch(name):
                    problems.append(f"{at}: lower case letters, digits and _")
                if not isinstance(field_spec, dict):
                    problems.append(f"{at}: an object with type and title")
                    continue
                problems += _config_field_problems(at, field_spec)
                if field_spec.get("secret") is True:
                    problems.append(f"{at}: target settings are never secret (they belong to a person)")
            interval = spec.get("min_interval_minutes", WATCH_INTERVAL_MINUTES[2])
            if (
                not isinstance(interval, int)
                or isinstance(interval, bool)
                or not (WATCH_INTERVAL_MINUTES[0] <= interval <= WATCH_INTERVAL_MINUTES[1])
            ):
                problems.append(
                    f"{where}.min_interval_minutes: {WATCH_INTERVAL_MINUTES[0]}-{WATCH_INTERVAL_MINUTES[1]}"
                )
        return problems

    def _migration_adapter_problems(self) -> list[str]:
        """``migration_adapters`` checked like the server checks it: each adapter (:func:`_migration_adapter_problems`),
        unique keys, the length of ``module:<module id>:<key>``, and the migration:adapter permission and the
        migration_integration capability going together with the section."""
        adapters: Any = self.migration_adapters
        if not adapters:
            problems = []
            if MIGRATION_PERMISSION in self.permissions:
                problems.append(f"permissions: {MIGRATION_PERMISSION} needs migration_adapters")
            if MIGRATION_CAPABILITY in self.capabilities:
                problems.append(f"capabilities: {MIGRATION_CAPABILITY} needs migration_adapters")
            return problems
        if not isinstance(adapters, list):
            return ["migration_adapters: a list of migration adapters"]
        problems = []
        if self.runtime == "static":
            problems.append("migration_adapters: a static module has no service to read sources through")
        if MIGRATION_PERMISSION not in self.permissions:
            problems.append(f"migration_adapters need the {MIGRATION_PERMISSION} permission")
        if MIGRATION_CAPABILITY not in self.capabilities:
            problems.append(f"migration_adapters need the {MIGRATION_CAPABILITY} capability")
        if len(adapters) > MAX_MIGRATION_ADAPTERS:
            problems.append(f"migration_adapters: at most {MAX_MIGRATION_ADAPTERS}")
        seen: set[str] = set()
        for i, spec in enumerate(adapters):
            where = f"migration_adapters[{i}]"
            if not isinstance(spec, dict):
                problems.append(f"{where}: an object with key, name and categories")
                continue
            problems += _migration_adapter_problems(where, spec)
            key = spec.get("key")
            if not isinstance(key, str) or not MIGRATION_ADAPTER_KEY.fullmatch(key.strip()):
                continue
            key = key.strip()
            if key in seen:
                problems.append("migration_adapters: a key is used twice")
            seen.add(key)
            if len(f"module:{self.id}:{key}") > MIGRATION_ADAPTER_MAX:
                problems.append(f"{where}.key: 'module:', the module id, ':' and the key together are at most "
                                f"{MIGRATION_ADAPTER_MAX} characters")  # fmt: skip
        return problems

    def _blend_extension_problems(self) -> list[str]:
        """``blend_extensions`` checked like the server checks it: each extension (:func:`_blend_extension_problems`),
        unique keys, at most 16, the blend:extend permission going together with the section, and never on static
        modules."""
        extensions: Any = self.blend_extensions
        if not extensions:
            if BLEND_PERMISSION in self.permissions:
                return [f"permissions: {BLEND_PERMISSION} needs blend_extensions"]
            return []
        if not isinstance(extensions, list):
            return ["blend_extensions: a list of extensions"]
        problems = []
        if self.runtime == "static":
            problems.append("blend_extensions: a static module has no service to ask")
        if BLEND_PERMISSION not in self.permissions:
            problems.append(f"blend_extensions need the {BLEND_PERMISSION} permission")
        if len(extensions) > MAX_BLEND_EXTENSIONS:
            problems.append(f"blend_extensions: at most {MAX_BLEND_EXTENSIONS}")
        seen: set[str] = set()
        for i, spec in enumerate(extensions):
            where = f"blend_extensions[{i}]"
            if not isinstance(spec, dict):
                problems.append(f"{where}: an object with key, kind and label")
                continue
            problems += _blend_extension_problems(where, spec)
            key = spec.get("key")
            if isinstance(key, str) and BLEND_EXTENSION_KEY.fullmatch(key.strip()):
                if key.strip() in seen:
                    problems.append("blend_extensions: a key is used twice")
                seen.add(key.strip())
        return problems

    def _insights_extension_problems(self) -> list[str]:
        """``insights_extensions`` checked like the server checks it: each extension
        (:func:`insights_extension_problems`), unique keys, at most 16, the insights:extend permission going together with
        the section, the permissions the extensions' inputs need, Sonara 1.15.0 or later, and never on static modules."""
        extensions: Any = self.insights_extensions
        if not extensions:
            if INSIGHTS_PERMISSION in self.permissions:
                return [f"permissions: {INSIGHTS_PERMISSION} needs insights_extensions"]
            return []
        if not isinstance(extensions, list):
            return ["insights_extensions: a list of extensions"]
        problems = []
        if self.runtime == "static":
            problems.append("insights_extensions: a static module has no service to ask")
        if INSIGHTS_PERMISSION not in self.permissions:
            problems.append(f"insights_extensions need the {INSIGHTS_PERMISSION} permission")
        oldest = re.match(r"(\d+)\.(\d+)\.(\d+)", str(self.minimum_sonara_version))
        if oldest is not None and tuple(int(part) for part in oldest.groups()) < INSIGHTS_SINCE:
            since = ".".join(str(part) for part in INSIGHTS_SINCE)
            problems.append(f"insights_extensions need minimum_sonara_version {since} or later")
        if len(extensions) > MAX_INSIGHTS_EXTENSIONS:
            problems.append(f"insights_extensions: at most {MAX_INSIGHTS_EXTENSIONS}")
        seen: set[str] = set()
        for i, spec in enumerate(extensions):
            where = f"insights_extensions[{i}]"
            if not isinstance(spec, dict):
                problems.append(f"{where}: an object with key, kind and label")
                continue
            problems += insights_extension_problems(where, spec)
            problems += [f"{where}: needs the {needed} permission" for needed in insights_extension_needs(spec)
                         if needed not in self.permissions]  # fmt: skip
            key = spec.get("key")
            if isinstance(key, str) and INSIGHTS_EXTENSION_KEY.fullmatch(key.strip()):
                if key.strip() in seen:
                    problems.append("insights_extensions: a key is used twice")
                seen.add(key.strip())
        return problems

    def _items(self, group: str) -> list[dict[str, Any]]:
        return [i for i in self.frontend.get(group) or [] if isinstance(i, dict)]

    def _static_problems(self) -> list[str]:
        """A static module has no service: nothing may need Sonara to call it."""
        used = [name for name, value in (("entrypoint", self.entrypoint), ("events", self.events),
                                         ("provider", self.provider), ("config_schema", self.config_schema),
                                         *((f"frontend.{g}", self.frontend.get(g)) for g in SERVICE_GROUPS),
                                         ("automation", self.automation)) if value]  # fmt: skip
        used += [f"{i.get('id')} (source)" for g in (*CONTENT_GROUPS, *SOURCE_ONLY_GROUPS) for i in self._items(g)
                 if i.get("source")]  # fmt: skip
        problems = [f"a static module has no service, so it can't have: {', '.join(used)}"] if used else []
        if set(self.permissions) - set(STATIC_PERMISSIONS):
            problems.append(f"a static module can only ask for {', '.join(STATIC_PERMISSIONS)}")
        if self.assets is not None and not self.assets.get("base_url"):
            problems.append("assets.base_url: a static module's files are downloaded from an https address")
        return problems

    def _ui_problems(self) -> list[str]:
        problems = []
        components = self._items("components")
        ids = [c.get("id") for c in components]
        if len(set(ids)) != len(ids):
            problems.append("frontend.components: an id is used twice")
        if components and "ui:custom_code" not in self.permissions:
            problems.append("custom components need the ui:custom_code permission")
        if components and not self.assets:
            problems.append("custom components need assets (the files to serve)")
        files = {f.get("path") for f in (self.assets or {}).get("files") or [] if isinstance(f, dict)}
        for component in components:
            where, entry = f"frontend.components.{component.get('id')}", str(component.get("entry") or "")
            if component.get("target") not in COMPONENT_TARGETS:
                problems.append(f"{where}: target is one of {', '.join(COMPONENT_TARGETS)}")
            if not entry.endswith(".html"):
                problems.append(f"{where}: entry is an .html file")
            elif self.assets and entry not in files:
                problems.append(f"{where}: entry {entry} isn't in assets.files")
            capabilities = component.get("capabilities") or []
            problems += [f"{where}: unknown capability {c}" for c in capabilities if c not in COMPONENT_CAPABILITIES]
            if "module.actions" in capabilities and not self.frontend.get("page_actions"):
                problems.append(f"{where}: module.actions needs frontend.page_actions")
            height = component.get("height", COMPONENT_HEIGHT[2])
            if not isinstance(height, int) or not COMPONENT_HEIGHT[0] <= height <= COMPONENT_HEIGHT[1]:
                problems.append(f"{where}: height is {COMPONENT_HEIGHT[0]}-{COMPONENT_HEIGHT[1]} pixels")
        embeds = {c.get("id") for c in components if c.get("target") == "embed"}
        for group in CONTENT_GROUPS:
            for item in self._items(group):
                where, shown = f"frontend.{group}.{item.get('id')}", item.get("component")
                if bool(item.get("source")) == bool(shown):
                    problems.append(f"{where}: give either source (declarative content) or component")
                elif shown and shown not in embeds:
                    problems.append(f"{where}: component {shown!r} isn't an embed component of this module")
        for group in SOURCE_ONLY_GROUPS:
            for item in self._items(group):
                if item.get("component") or not item.get("source"):
                    problems.append(f"frontend.{group}.{item.get('id')}: these are declarative only (give a source)")
        for group in (*CONTENT_GROUPS, *SOURCE_ONLY_GROUPS):
            for item in self._items(group):
                refresh = item.get("refresh_s", REFRESH_S[2])
                if group != "sidebar" and (not isinstance(refresh, int) or not REFRESH_S[0] <= refresh <= REFRESH_S[1]):
                    problems.append(
                        f"frontend.{group}.{item.get('id')}: refresh_s is {REFRESH_S[0]}-{REFRESH_S[1]} seconds"
                    )
        for slot in self._items("slots"):
            name = slot.get("slot")
            if name not in SLOTS:
                problems.append(f"frontend.slots.{slot.get('id')}: unknown slot {name!r}")
            elif (needs := SLOTS[name][1]) and needs not in self.permissions:
                problems.append(f"frontend.slots.{slot.get('id')}: the {name} slot needs the {needs} permission")
        markers = self._items("seek_bar_markers")
        if markers and "playback:read" not in self.permissions:
            problems.append("frontend.seek_bar_markers needs the playback:read permission")
        problems += [f"frontend.seek_bar_markers.{m.get('id')}: source is required" for m in markers
                     if not m.get("source")]  # fmt: skip
        for group in OPTIONAL_SOURCE_GROUPS:
            problems += [f"frontend.{group}.{i.get('id')}: settings panels take a source, not a component"
                         for i in self._items(group) if i.get("component")]  # fmt: skip
        for group in (*CONTENT_GROUPS, *SOURCE_ONLY_GROUPS, *OPTIONAL_SOURCE_GROUPS, "seek_bar_markers"):
            for item in self._items(group):
                source = item.get("source")
                if source and (not isinstance(source, str) or not SOURCE.fullmatch(source)):
                    problems.append(f"frontend.{group}.{item.get('id')}: source is a path like /cards/status")
        return problems

    def _assets_problems(self) -> list[str]:
        if self.assets is None:
            return []
        base_url, files = self.assets.get("base_url"), self.assets.get("files")
        problems = []
        if base_url is not None and not ASSET_BASE_URL.fullmatch(str(base_url)):
            problems.append("assets.base_url: an https:// address ending in /")
        if not isinstance(files, list) or not files:
            return [*problems, "assets.files: list at least one file"]
        if len(files) > MAX_ASSET_FILES:
            problems.append(f"assets.files: at most {MAX_ASSET_FILES} files")
        paths = [str(f.get("path")) if isinstance(f, dict) else "" for f in files]
        for file, path in zip(files, paths, strict=True):
            if not ASSET_PATH.fullmatch(path):
                problems.append(f"assets.files: {path!r}: letters, digits, _ . - and up to four folders")
            elif asset_type(path) is None:
                problems.append(f"assets.files: {path}: file type not allowed")
            if not isinstance(file, dict) or not re.fullmatch(r"[0-9a-f]{64}", str(file.get("sha256"))):
                problems.append(f"assets.files: {path}: sha256 is the file's SHA-256 in lower-case hex")
        if len(set(paths)) != len(paths):
            problems.append("assets.files: a file is listed twice")
        return problems


def _number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _config_field_problems(where: str, spec: dict[str, Any]) -> list[str]:
    """One setting of ``config_schema``: what the server's ConfigField refuses."""
    problems = [f"{where}: unknown field {k}" for k in spec if k not in CONFIG_FIELDS]
    if spec.get("type") not in CONFIG_FIELD_TYPES:
        problems.append(f"{where}.type: one of {', '.join(CONFIG_FIELD_TYPES)}")
    title = spec.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= CONFIG_TITLE_MAX:
        problems.append(f"{where}.title: 1-{CONFIG_TITLE_MAX} characters")
    description = spec.get("description")
    if description is not None and (
        not isinstance(description, str) or len(description.strip()) > CONFIG_DESCRIPTION_MAX
    ):
        problems.append(f"{where}.description: at most {CONFIG_DESCRIPTION_MAX} characters")
    enum = spec.get("enum")
    if enum is not None and (
        not isinstance(enum, list)
        or len(enum) > CONFIG_ENUM_MAX
        or not all(isinstance(v, str) or _number(v) for v in enum)
    ):
        problems.append(f"{where}.enum: a list of at most {CONFIG_ENUM_MAX} texts or numbers")
    problems += [f"{where}.{bound}: a number" for bound in ("minimum", "maximum")
                 if spec.get(bound) is not None and not _number(spec[bound])]  # fmt: skip
    max_length = spec.get("max_length")
    if max_length is not None and (
        not _number(max_length) or not isinstance(max_length, int)
        or not CONFIG_MAX_LENGTH[0] <= max_length <= CONFIG_MAX_LENGTH[1]
    ):  # fmt: skip
        problems.append(f"{where}.max_length: {CONFIG_MAX_LENGTH[0]}-{CONFIG_MAX_LENGTH[1]}")
    pattern = spec.get("pattern")
    if pattern is not None and (not isinstance(pattern, str) or len(pattern.strip()) > CONFIG_PATTERN_MAX):
        problems.append(f"{where}.pattern: at most {CONFIG_PATTERN_MAX} characters")
    problems += [f"{where}.{flag}: true or false" for flag in ("secret", "required")
                 if flag in spec and not isinstance(spec[flag], bool)]  # fmt: skip
    return problems


def _migration_adapter_problems(where: str, spec: dict[str, Any]) -> list[str]:
    """One entry of ``migration_adapters``: what the server's MigrationAdapterSpec refuses (texts are trimmed first, as
    the server trims them)."""
    problems = [f"{where}: unknown field {k}" for k in spec if k not in MIGRATION_ADAPTER_KEYS]
    key = spec.get("key")
    if not isinstance(key, str) or not MIGRATION_ADAPTER_KEY.fullmatch(key.strip()):
        problems.append(f"{where}.key: 2-32 lower case letters, digits and _, starting with a letter")
    name = spec.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= MIGRATION_NAME_MAX:
        problems.append(f"{where}.name: 1-{MIGRATION_NAME_MAX} characters")
    description = spec.get("description")
    if description is not None and (
        not isinstance(description, str) or len(description.strip()) > MIGRATION_DESCRIPTION_MAX
    ):
        problems.append(f"{where}.description: at most {MIGRATION_DESCRIPTION_MAX} characters")
    if spec.get("scope", "server") not in MIGRATION_SCOPES:
        problems.append(f"{where}.scope: personal (people connect it) or server (administrators connect it)")
    schema: Any = spec.get("config_schema", {})
    if not isinstance(schema, dict) or len(schema) > MAX_CONFIG_FIELDS:
        problems.append(f"{where}.config_schema: an object of at most {MAX_CONFIG_FIELDS} settings")
        schema = {}
    for setting, field_spec in schema.items():
        at = f"{where}.config_schema.{setting}"
        if not isinstance(setting, str) or not CONFIG_KEY.fullmatch(setting.strip()):
            problems.append(f"{at}: lower case letters, digits and _")
        if not isinstance(field_spec, dict):
            problems.append(f"{at}: an object with type and title")
            continue
        problems += _config_field_problems(at, field_spec)
    categories: Any = spec.get("categories")
    if not isinstance(categories, dict) or not categories:
        problems.append(f"{where}.categories: an object with at least one migration category")
        categories = {}
    for category, declared in categories.items():
        at = f"{where}.categories.{category}"
        if not isinstance(category, str) or category.strip() not in MIGRATION_CATEGORIES:
            problems.append(f"{at}: unknown migration category")
        if not isinstance(declared, dict):
            problems.append(f"{at}: an object with support")
            continue
        problems += [f"{at}: unknown field {k}" for k in declared if k not in MIGRATION_CATEGORY_KEYS]
        support, reason = declared.get("support"), declared.get("reason")
        if support not in MIGRATION_SUPPORT_LEVELS:
            problems.append(f"{at}.support: full, partial or unsupported")
        elif isinstance(category, str) and category.strip() in MIGRATION_BUNDLE_ONLY and support != "unsupported":
            problems.append(f"{at}: only Sonara bundles carry this category, declare it unsupported")
        if reason is not None and (not isinstance(reason, str) or len(reason.strip()) > MIGRATION_REASON_MAX):
            problems.append(f"{at}.reason: at most {MIGRATION_REASON_MAX} characters")
        elif support in MIGRATION_SUPPORT_LEVELS[1:] and not (reason or "").strip():
            problems.append(f"{at}: a partial or unsupported category needs a reason people can read")
        if not isinstance(declared.get("incremental", False), bool):
            problems.append(f"{at}.incremental: true or false")
    versions = spec.get("supported_versions")
    if versions is not None and (not isinstance(versions, str) or len(versions.strip()) > MIGRATION_VERSIONS_MAX):
        problems.append(f"{where}.supported_versions: at most {MIGRATION_VERSIONS_MAX} characters")
    limitations: Any = spec.get("limitations", [])
    if not isinstance(limitations, list) or len(limitations) > MAX_MIGRATION_LIMITATIONS:
        problems.append(f"{where}.limitations: a list of at most {MAX_MIGRATION_LIMITATIONS} sentences")
        limitations = []
    problems += [f"{where}.limitations[{n}]: a sentence of at most {MIGRATION_LIMITATION_MAX} characters"
                 for n, item in enumerate(limitations)
                 if not isinstance(item, str) or not 1 <= len(item.strip()) <= MIGRATION_LIMITATION_MAX]  # fmt: skip
    return problems


def _blend_extension_problems(where: str, spec: dict[str, Any]) -> list[str]:
    """One entry of ``blend_extensions``: what the server's BlendExtensionSpec refuses (texts and field names are
    trimmed first, as the server trims them; a missing key takes the default, an explicit null doesn't)."""
    problems = [f"{where}: unknown field {k}" for k in spec if k not in BLEND_EXTENSION_KEYS]
    key = spec.get("key")
    if not isinstance(key, str) or not BLEND_EXTENSION_KEY.fullmatch(key.strip()):
        problems.append(f"{where}.key: 2-32 lower case letters, digits and _, starting with a letter")
    kind = spec.get("kind")
    if not isinstance(kind, str) or kind not in BLEND_KINDS:
        problems.append(f"{where}.kind: one of {', '.join(BLEND_KINDS)}")
    label = spec.get("label")
    if not isinstance(label, str) or not 1 <= len(label.strip()) <= BLEND_LABEL_MAX:
        problems.append(f"{where}.label: 1-{BLEND_LABEL_MAX} characters")
    description = spec.get("description")
    if description is not None and (
        not isinstance(description, str) or len(description.strip()) > BLEND_DESCRIPTION_MAX
    ):
        problems.append(f"{where}.description: at most {BLEND_DESCRIPTION_MAX} characters")
    fields: Any = spec.get("fields", {})
    if not isinstance(fields, dict) or len(fields) > MAX_BLEND_EXTENSION_FIELDS:
        problems.append(f"{where}.fields: an object of at most {MAX_BLEND_EXTENSION_FIELDS} settings")
        fields = {}
    for name, field_spec in fields.items():
        at = f"{where}.fields.{name}"
        if not isinstance(name, str) or not CONFIG_KEY.fullmatch(name.strip()):
            problems.append(f"{at}: lower case letters, digits and _")
        if not isinstance(field_spec, dict):
            problems.append(f"{at}: an object with type and title")
            continue
        problems += _config_field_problems(at, field_spec)
        if field_spec.get("secret") is True:
            problems.append(f"{at}: a Blend's settings are never secret (use config_schema)")
    if kind == BLEND_PERSONAL_KIND and fields:
        problems.append(f"{where}: a taste_profile has no fields (people's settings belong in a settings panel)")
    timeout = spec.get("timeout_ms", BLEND_TIMEOUT_MS[2])
    if (
        not _number(timeout)
        or not float(timeout).is_integer()
        or not BLEND_TIMEOUT_MS[0] <= timeout <= BLEND_TIMEOUT_MS[1]
    ):
        problems.append(f"{where}.timeout_ms: {BLEND_TIMEOUT_MS[0]}-{BLEND_TIMEOUT_MS[1]} milliseconds")
    return problems


def insights_extension_needs(spec: dict[str, Any]) -> list[str]:
    """The module permissions an entry of ``insights_extensions`` needs besides insights:extend."""
    inputs = spec.get("inputs")
    known = INSIGHTS_INPUTS.get(str(spec.get("scope")), {}) if spec.get("kind") in INSIGHTS_SCOPED else {}
    needed = (
        {known[i.strip()] for i in inputs if isinstance(i, str) and i.strip() in known}
        if isinstance(inputs, list)
        else set()
    )
    if spec.get("kind") == "dimension":
        needed.add(INSIGHTS_LABELS_NEED)
    return sorted(needed)


def insights_extension_problems(where: str, spec: dict[str, Any]) -> list[str]:
    """One entry of ``insights_extensions``: what the server's InsightsExtensionSpec refuses (texts and field names are
    trimmed first, as the server trims them; a missing key takes the default)."""
    problems = [f"{where}: unknown field {k}" for k in spec if k not in INSIGHTS_EXTENSION_KEYS]
    key = spec.get("key")
    if not isinstance(key, str) or not INSIGHTS_EXTENSION_KEY.fullmatch(key.strip()):
        problems.append(f"{where}.key: 2-32 lower case letters, digits and _, starting with a letter")
    kind, scope = spec.get("kind"), spec.get("scope")
    if not isinstance(kind, str) or kind not in INSIGHTS_KINDS:
        problems.append(f"{where}.kind: one of {', '.join(INSIGHTS_KINDS)}")
        kind = None
    label = spec.get("label")
    if not isinstance(label, str) or not 1 <= len(label.strip()) <= INSIGHTS_LABEL_MAX:
        problems.append(f"{where}.label: 1-{INSIGHTS_LABEL_MAX} characters")
    description = spec.get("description")
    if description is not None and (
        not isinstance(description, str) or len(description.strip()) > INSIGHTS_DESCRIPTION_MAX
    ):
        problems.append(f"{where}.description: at most {INSIGHTS_DESCRIPTION_MAX} characters")
    scoped = kind in INSIGHTS_SCOPED
    if scope is not None and scope not in INSIGHTS_SCOPES:
        problems.append(f"{where}.scope: personal (asked for each person who turned it on) or server")
        scope = None
    elif scoped and scope is None:
        problems.append(f"{where}.scope: a {kind} names its scope: personal or server")
    if kind is not None:
        problems += _insights_misplaced(where, spec, kind, scope)
    permission = spec.get("permission")
    if permission is not None and (not isinstance(permission, str) or permission.strip() not in INSIGHTS_READERS):
        problems.append(f"{where}.permission: one of {', '.join(INSIGHTS_READERS)}")
    inputs: Any = spec.get("inputs", [])
    if not isinstance(inputs, list) or not all(isinstance(i, str) for i in inputs):
        problems.append(f"{where}.inputs: a list of names")
    elif scoped and scope is not None:
        names, known = [i.strip() for i in inputs], INSIGHTS_INPUTS[scope]
        problems += [f"{where}.inputs: unknown {i} (there are {', '.join(known)})" for i in names if i not in known]
        if len(set(names)) != len(names):
            problems.append(f"{where}.inputs: something is there twice")
    problems += _insights_field_problems(where, spec.get("fields", {}))
    unit, file, combine, multiple = (spec.get(name) for name in ("unit", "file", "combine", "multiple"))
    if kind == "metric" and (not isinstance(unit, str) or unit.strip() not in INSIGHTS_UNITS):
        problems.append(f"{where}.unit: one of {', '.join(INSIGHTS_UNITS)}")
    if combine is not None and combine not in INSIGHTS_COMBINE:
        problems.append(f"{where}.combine: one of {', '.join(INSIGHTS_COMBINE)}")
    if multiple is not None and not isinstance(multiple, bool):
        problems.append(f"{where}.multiple: true or false")
    if kind == "export" and (not isinstance(file, str) or file.strip() not in INSIGHTS_FILES):
        problems.append(f"{where}.file: one of {', '.join(INSIGHTS_FILES)}")
    for name, (low, high, default), noun in (("refresh_hours", INSIGHTS_REFRESH_HOURS, "hours"),
                                             ("timeout_ms", INSIGHTS_TIMEOUT_MS, "milliseconds"),
                                             ("first_days", INSIGHTS_FIRST_DAYS, "days")):  # fmt: skip
        value = spec.get(name, default)
        if name == "first_days" and value is None:  # like leaving it out; null isn't for the others
            continue
        if not _number(value) or not float(value).is_integer() or not low <= value <= high:
            problems.append(f"{where}.{name}: {low}-{high} {noun}")
    return problems


def _insights_misplaced(where: str, spec: dict[str, Any], kind: str, scope: Any) -> list[str]:
    """Settings of an extension that mean nothing for its kind and scope, which the server refuses."""
    scoped = kind in INSIGHTS_SCOPED
    fits = {"scope": scoped, "inputs": scoped, "unit": kind == "metric", "combine": kind == "metric",
            "first_days": kind == "metric", "multiple": kind == "dimension", "file": kind == "export"}  # fmt: skip
    if not scoped or scope is not None:  # without its scope, what depends on it can't be told
        fits |= {"permission": scoped and scope == "server", "fields": scope == "personal" or kind == "export"}
    problems = []
    for name, fitting in fits.items():
        value = spec.get(name)
        nothing = value is None or (name == "inputs" and value == []) or (name == "fields" and value == {})
        if not fitting and not nothing:
            what = f"{scope} {kind}" if scoped and name in ("permission", "fields") else kind
            problems.append(f"{where}.{name}: means nothing for {what} extensions")
    return problems


def _insights_field_problems(where: str, fields: Any) -> list[str]:
    if not isinstance(fields, dict) or len(fields) > MAX_INSIGHTS_EXTENSION_FIELDS:
        return [f"{where}.fields: an object of at most {MAX_INSIGHTS_EXTENSION_FIELDS} settings"]
    problems = []
    for name, field_spec in fields.items():
        at = f"{where}.fields.{name}"
        if not isinstance(name, str) or not CONFIG_KEY.fullmatch(name.strip()):
            problems.append(f"{at}: lower case letters, digits and _")
        if not isinstance(field_spec, dict):
            problems.append(f"{at}: an object with type and title")
            continue
        problems += _config_field_problems(at, field_spec)
        if field_spec.get("secret") is True:
            problems.append(f"{at}: a person's Insights settings are never secret (use a settings panel)")
    return problems


def _walk(root: Path, problems: list[str]) -> list[Path]:
    """Every file under ``root``. Linked folders (symlinks, Windows junctions) are followed only while they stay
    inside ``root``, and each folder is visited once, so a link that loops back can't recurse forever."""
    seen: set[Path] = set()
    stack, files = [root], []
    while stack:
        folder = stack.pop()
        real = folder.resolve()
        if not real.is_relative_to(root):
            problems.append(f"{folder.relative_to(root).as_posix()}/: points outside the folder")
            continue
        if real in seen:
            continue
        seen.add(real)
        for entry in folder.iterdir():
            if entry.is_dir():
                stack.append(entry)
            elif entry.is_file():
                files.append(entry)
    return files


def assets_from_folder(folder: str | Path, *, base_url: str | None = None) -> dict[str, Any]:
    """The manifest's ``assets`` section for every file in ``folder``: ``{base_url?, files: [{path, sha256}]}``.

    Without ``base_url``, Sonara downloads the files from the module (``Module(assets_dir=folder)`` serves them).
    Raises ``ValueError`` for files Sonara would refuse: other types, names it doesn't accept, files outside the
    folder (links), more than 30 files, files over 2 MB or more than 5 MB together.
    """
    root = Path(folder).resolve()
    if not root.is_dir():
        raise ValueError(f"{folder}: not a folder")
    problems: list[str] = []
    found = sorted((p.relative_to(root).as_posix(), p) for p in _walk(root, problems))
    files: list[dict[str, str]] = []
    total = 0
    for path, file in found:
        if not file.resolve().is_relative_to(root):
            problems.append(f"{path}: points outside the folder")
        elif not ASSET_PATH.fullmatch(path):
            problems.append(f"{path}: use letters, digits, _ . - and up to four folders")
        elif asset_type(path) is None:
            problems.append(f"{path}: file type not allowed (one of {' '.join(ASSET_TYPES)})")
        elif (size := file.stat().st_size) > MAX_ASSET_BYTES:
            problems.append(f"{path}: larger than {MAX_ASSET_BYTES // (1024 * 1024)} MB")
        else:
            total += size
            files.append({"path": path, "sha256": hashlib.sha256(file.read_bytes()).hexdigest()})
    if len(files) > MAX_ASSET_FILES:
        problems.append(f"more than {MAX_ASSET_FILES} files")
    if total > MAX_ASSETS_TOTAL:
        problems.append(f"larger than {MAX_ASSETS_TOTAL // (1024 * 1024)} MB together")
    if not found:
        problems.append(f"{folder}: no files")
    if base_url is not None:
        base_url = base_url if base_url.endswith("/") else base_url + "/"
        if not ASSET_BASE_URL.fullmatch(base_url):
            problems.append("base_url: an https:// address")
    if problems:
        raise ValueError("; ".join(problems))
    return ({"base_url": base_url} if base_url else {}) | {"files": files}
