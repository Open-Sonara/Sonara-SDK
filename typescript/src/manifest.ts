/**
 * Module manifest types and an offline check. The server validates strictly; `POST /api/v1/modules/validate`
 * gives the full report. `assetsFromFolder` (in `sonara-sdk/module`, Node) builds the `assets` section.
 */

export const PERMISSIONS = [
  "library:read", "library:write", "playback:read", "playback:write", "playlists:read", "playlists:write",
  "statistics:read", "imports:create", "downloads:read", "downloads:request", "events:subscribe",
  "recognition:audio", "users:read", "ui:custom_code",
] as const;

export const EVENTS = [
  "track.discovered", "track.imported", "track.identification_requested", "track.metadata_updated",
  "track.analysis_completed", "track.duplicate_detected", "playlist.created", "playlist.updated",
  "playlist.sync_completed", "playback.started", "playback.completed", "discovery.requested",
  "library.scan_requested", "library.scan_completed", "download.requested", "download.completed",
  "rewind.generated", "user.created", "system.started",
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
  settings_panels?: FrontendItem[];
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
}

const ID = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
/** Items with content: a source (blocks) or an embed component; Rewind cards take a source only. And what a static
 * module can't have (Sonara would call it). All of these are in the protocol description (protocol/). */
export const CONTENT_GROUPS = ["sidebar", "dashboard_cards", "discovery_sections", "right_panels", "slots"] as const;
export const SOURCE_ONLY_GROUPS = ["rewind_cards"] as const;
export const SERVICE_GROUPS = ["context_actions", "page_actions", "import_providers", "seek_bar_markers", "settings_panels"] as const;
export const STATIC_FORBIDDEN = ["entrypoint", "events", "provider", "config_schema", ...SERVICE_GROUPS.map((g) => `frontend.${g}`)] as const;
export const STATIC_PERMISSIONS = ["ui:custom_code"] as const;
/** Minimum, maximum and default height of embed components, in pixels. */
export const COMPONENT_HEIGHT = { minimum: 40, maximum: 1200, default: 160 } as const;
/** Minimum, maximum and default refresh of content items, in seconds. */
export const REFRESH_S = { minimum: 30, maximum: 86400, default: 300 } as const;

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
  return [...problems, ...uiProblems(manifest, frontend, permissions), ...assetsProblems(manifest.assets)];
}

/** A static module has no service: nothing may need Sonara to call it. */
function staticProblems(manifest: Manifest): string[] {
  const problems: string[] = [];
  const frontend = manifest.frontend ?? {};
  const used = ([
    ["entrypoint", manifest.entrypoint], ["events", manifest.events], ["provider", manifest.provider],
    ["config_schema", manifest.config_schema], ...SERVICE_GROUPS.map((group) => [`frontend.${group}`, frontend[group]]),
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
