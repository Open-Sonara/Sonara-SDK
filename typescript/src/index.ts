/**
 * Sonara SDK for TypeScript and JavaScript.
 *
 * - `SonaraClient`: the REST API with an API key (or a module's service key), with typed errors. Node and browsers.
 * - `events()`: server-sent events (`/api/v1/events`) as an async iterator, resuming with `since`.
 * - `sonara-sdk/socket`: the real-time WebSocket (`/api/v1/ws`) for Node, with no dependencies.
 * - `ui`: the declarative interface blocks; `checkManifest` and the manifest types.
 * - Sonara Flow: `ActionError`, `field`, `produced`, `checkAutomation` and the automation types; modules declare and
 *   handle workflow actions and fire triggers with `sonara-sdk/module` (`automationAction`, `automationTrigger`,
 *   `fire`).
 * - Storage adapters: the errors (`ObjectNotFound`, `AccessDenied`, `ProviderUnavailable`…), types, `checkStorage`
 *   and `storageRequestHeader`; modules register adapters with `sonara-sdk/module` (`storageProvider`).
 * - Recording versions: `checkVersionTypes`, the `VersionType` type and the rules of the manifest's `version_types`;
 *   modules suggest version types for tracks with `SonaraClient.setVersionTypes()` (`versions:write`).
 * - Sonara Blend: the types of each kind of extension's request and answer, `sampleBlendRequest`,
 *   `blendAnswerProblems` (what Sonara would refuse in an answer), `pngAnswer` and the rules of the manifest's
 *   `blend_extensions`; modules answer Blend calls with `sonara-sdk/module` (`blendExtension`).
 * - Sonara Insights: the types of each kind of extension's request and answer, `sampleInsightsRequest`,
 *   `insightsAnswerProblems` (what Sonara would refuse in an answer), `insightsChart`, `fileAnswer` and the rules of the
 *   manifest's `insights_extensions`; modules answer Insights' calls with `sonara-sdk/module` (`insightsExtension`).
 * - `sonara-sdk/module`: everything a module service needs (Node): signatures, hooks, health, UI pages, slots,
 *   markers, actions, provider and recognition operations, storage adapters, Blend and Insights extensions, component
 *   files, and an HTTP server.
 * - `sonara-sdk/component`: the bridge between a custom component and Sonara (browser, inside the component's frame).
 * - `sonara-sdk/testing`: a mock Sonara server (REST, server-sent events, WebSocket) and a harness that calls a module
 *   as Sonara would (Node).
 * - `sonara-sdk/log`: JSON logging.
 */

export { SonaraAPIError, SonaraClient, apiRoot, query } from "./client.js";
export type {
  AnalysisValues, ClientOptions, InboxUpload, Json, Page, Params, Scan, Track, VersionTypeAssignment, VersionTypeSuggestion,
} from "./client.js";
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
export {
  ACTION_PATH, AUTOMATION_CONTEXT_FIELDS, AUTOMATION_FIELD_TYPES, AUTOMATION_LIMITS, AUTOMATION_MAX_PAYLOAD_BYTES,
  AUTOMATION_MAX_RESPONSE_BYTES, AUTOMATION_PERMISSIONS, AUTOMATION_SCOPES, AUTOMATION_TIMEOUT_MS, AUTOMATION_VALUE_TYPES,
  ActionError, EVENTS_PATH, actionAnswer, automationContext, checkAutomation, field, option, produced,
} from "./automation.js";
export type {
  ActionRequest, ActionResult, Automation, AutomationAction, AutomationContext, AutomationField, AutomationFieldType,
  AutomationProduced, AutomationScope, AutomationTrigger, AutomationValueType,
} from "./automation.js";

export {
  AccessDenied, ChecksumMismatch, InvalidKey, InvalidRequest, NotSupported, ObjectArchived, ObjectNotFound, PreconditionFailed,
  ProviderUnavailable, QuotaExceeded, SizeMismatch, STORAGE_CAPABILITIES, STORAGE_CAPABILITY, STORAGE_ERRORS, STORAGE_JSON_OPERATIONS,
  STORAGE_KEY, STORAGE_LIMITS, STORAGE_MAX_JSON_RESPONSE, STORAGE_OBJECT_FIELDS, STORAGE_OPERATIONS, STORAGE_PATH, STORAGE_PERMISSION,
  STORAGE_PROVIDER_KEYS, STORAGE_REQUEST_FIELDS, STORAGE_REQUEST_HEADER, STORAGE_REQUIRED_CAPABILITIES, StorageError, TooLarge,
  checkStorage, decodeStorageRequest, isoTime, objectJson, parseSha256, storageRequestHeader, validateKey,
} from "./storage.js";
export type {
  ListPage, Storage, StorageBytes, StorageCapability, StorageErrorCode, StorageObject, StorageProvider, StorageProviderSpec,
  StorageTestResult, StorageUsage,
} from "./storage.js";

export {
  VERSIONS_PERMISSION, VERSION_KEYWORD, VERSION_TYPES_FIELDS, VERSION_TYPES_METHODS, VERSION_TYPES_PATH, VERSION_TYPE_AUTO_CONFIRM,
  VERSION_TYPE_CATEGORIES, VERSION_TYPE_FIELDS, VERSION_TYPE_INACTIVE_WHEN, VERSION_TYPE_KEYS, VERSION_TYPE_LIMITS, VERSION_TYPE_SLUG,
  checkVersionTypes, cleanKeywords,
} from "./versions.js";
export type { VersionType, VersionTypeCategory } from "./versions.js";

export {
  BLEND_EXTENSION_KEY, BLEND_EXTENSION_KEYS, BLEND_KINDS, BLEND_LIMITS, BLEND_PATH, BLEND_PERMISSION, BLEND_PERSONAL_KIND,
  BLEND_TIMEOUT_MS,
} from "./manifest.js";
export type { BlendExtension, BlendKind } from "./manifest.js";
export {
  BLEND_ANSWER_LIMITS, BLEND_BLEND_FIELDS, BLEND_CARD_FIELDS, BLEND_COMPATIBILITY_CATEGORIES, BLEND_IMAGE_SIZES,
  BLEND_KIND_REQUEST_FIELDS, BLEND_KNOWN_FIELDS, BLEND_MODES, BLEND_ONE_PER_BLEND, BLEND_OPTION_FIELDS, BLEND_PAIR_FIELDS,
  BLEND_PARTICIPANT_FIELDS, BLEND_PARTS, BLEND_QUESTION_FIELDS, BLEND_RECORDING_FIELDS, BLEND_REQUEST_FIELDS,
  BLEND_RESPONSE_FIELDS, BLEND_SWITCHES, BLEND_TASTE_PROFILE_REQUEST_FIELDS, BLEND_TOP, BLEND_TYPES, BLEND_VERSION,
  BLEND_VOTED_RECORDING_FIELDS, BLEND_VOTES, blendAnswerProblems, blendExtensionSpec, pngAnswer, pngSize, sampleBlendRequest,
} from "./blend.js";
export type {
  BlendAnswers, BlendCard, BlendCategories, BlendContext, BlendHabits, BlendHandler, BlendKnownItem, BlendOption,
  BlendParticipant, BlendQuestion, BlendRecording, BlendRequest, BlendRequests, BlendScore, BlendSound, BlendVotedRecording,
  SampleOptions,
} from "./blend.js";

export {
  INSIGHTS_COMBINE, INSIGHTS_EXTENSION_KEY, INSIGHTS_EXTENSION_KEYS, INSIGHTS_FILES, INSIGHTS_FIRST_DAYS, INSIGHTS_INPUTS,
  INSIGHTS_KINDS, INSIGHTS_LABELS_NEED, INSIGHTS_LIMITS, INSIGHTS_PATH, INSIGHTS_PERMISSION, INSIGHTS_READERS, INSIGHTS_REFRESH_HOURS,
  INSIGHTS_SCOPED, INSIGHTS_SCOPES, INSIGHTS_SINCE, INSIGHTS_TIMEOUT_MS, INSIGHTS_UNITS,
} from "./manifest.js";
export type {
  InsightsExtension, InsightsFile, InsightsInput, InsightsKind, InsightsReader, InsightsScope, InsightsUnit,
} from "./manifest.js";
export {
  INSIGHTS_ALONG, INSIGHTS_ANSWER_LIMITS, INSIGHTS_BLOCKS, INSIGHTS_CHARGE_FIELDS, INSIGHTS_CHARTS, INSIGHTS_CHART_FIELDS,
  INSIGHTS_COLUMN_FIELDS, INSIGHTS_INPUT_FIELDS, INSIGHTS_KIND_REQUEST_FIELDS, INSIGHTS_LABEL_FIELDS, INSIGHTS_LABEL_ID,
  INSIGHTS_PROVIDER_FIELDS, INSIGHTS_RECORDING_FIELDS, INSIGHTS_REQUEST_FIELDS, INSIGHTS_RESPONSE_FIELDS, INSIGHTS_TOP,
  INSIGHTS_VALUE_FIELDS, INSIGHTS_VERSION, fileAnswer, insightsAnswerProblems, insightsChart, insightsExtensionSpec,
  sampleInsightsRequest,
} from "./insights.js";
export type {
  InsightsAnswers, InsightsCharge, InsightsChart, InsightsColumn, InsightsContent, InsightsContext, InsightsHandler, InsightsInputs,
  InsightsListeningDay, InsightsProvider, InsightsRecording, InsightsRequest, InsightsRequests, InsightsSampleOptions,
  InsightsTopArtist, InsightsTopGenre, InsightsTopTrack,
} from "./insights.js";

export const VERSION = "1.1.0";
export const API_VERSION = "1";
