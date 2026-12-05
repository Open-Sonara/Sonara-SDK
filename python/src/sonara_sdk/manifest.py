"""Building and checking module manifests before registering them with Sonara.

The server validates manifests strictly (``POST /api/v1/modules/validate`` gives the full report); :meth:`check`
catches the common mistakes offline, the ``automation``, ``storage`` and ``version_types`` sections included.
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
               "storage:adapter", "versions:write"}  # fmt: skip
# Scopes only a module's service key gets (personal API keys can't use the endpoints behind them).
MODULE_ONLY_SCOPES = ("analysis:write", "automation:events", "versions:write")
CAPABILITIES = {"discovery_provider", "metadata_provider", "external_service", "music_video_provider",
                "recognition_provider", "acquisition_provider", "library_scanner", "filesystem_integration",
                "storage_integration", "notification_integration", "automation_integration", "ui_extension",
                "audio_analysis", "recommendation_engine", "export_provider", "theme",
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
          "quality.backup_expired", "quality.backup_quota_reached", "quality.rollback_completed"}  # fmt: skip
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
                       "get_artist_discography", "get_release_group", "get_release", "get_upcoming_releases")  # fmt: skip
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
                + versions.check(self.version_types, self.permissions, self.runtime))  # fmt: skip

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
