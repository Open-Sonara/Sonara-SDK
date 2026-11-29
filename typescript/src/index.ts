/**
 * Sonara SDK for TypeScript and JavaScript.
 *
 * - `SonaraClient`: the REST API with an API key (or a module's service key), with typed errors. Node and browsers.
 * - `events()`: server-sent events (`/api/v1/events`) as an async iterator, resuming with `since`.
 * - `sonara-sdk/socket`: the real-time WebSocket (`/api/v1/ws`) for Node, with no dependencies.
 * - `ui`: the declarative interface blocks; `checkManifest` and the manifest types.
 * - `sonara-sdk/module`: everything a module service needs (Node): signatures, hooks, health, UI pages, slots,
 *   markers, actions, provider and recognition operations, component files, and an HTTP server.
 * - `sonara-sdk/component`: the bridge between a custom component and Sonara (browser, inside the component's frame).
 * - `sonara-sdk/testing`: a mock Sonara server (REST, server-sent events, WebSocket) and a harness that calls a module
 *   as Sonara would (Node).
 * - `sonara-sdk/log`: JSON logging.
 */

export { SonaraAPIError, SonaraClient, apiRoot, query } from "./client.js";
export type { AnalysisValues, ClientOptions, InboxUpload, Json, Page, Params, Scan, Track } from "./client.js";
export { EventParser, events } from "./events.js";
export type { EventOptions, SonaraEvent } from "./events.js";
export {
  ASSET_TYPES, CAPABILITIES, COMPONENT_CAPABILITIES, COMPONENT_TARGETS, CONFIG_FIELD_TYPES, EVENTS, FRONTEND_KEYS,
  LISTENING_CAPABILITIES, MARKER_KINDS, MAX_ASSETS_TOTAL, MAX_ASSET_BYTES, MAX_ASSET_FILES, MAX_MARKERS, MAX_RANGES,
  MODULE_ONLY_SCOPES, MUSIC_VIDEO_HOSTS, PERMISSIONS, PROVIDER_OPERATIONS, RUNTIMES, SLOTS, UNSUPPORTED_CAPABILITIES,
  VIDEO_KINDS, assetType, checkManifest,
} from "./manifest.js";
export type {
  Assets, Capability, Component, ComponentCapability, ComponentTarget, ConfigField, Content, EventType, Frontend, Manifest,
  MarkerKind, Permission, Runtime, Slot, SlotName,
} from "./manifest.js";
export * as ui from "./ui.js";

export const VERSION = "1.0.0";
export const API_VERSION = "1";
