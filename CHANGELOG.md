# Changelog

All notable changes to the Sonara SDKs. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the SDKs use [Semantic Versioning](https://semver.org/). A major SDK version is tied to a Sonara API and module protocol version.

## [Unreleased]

### Added
- **Sonara Flow automation (Sonara Phase 29):**
  - Protocol synced: the module permissions `automation:triggers` and `automation:actions`, the module-only scope `automation:events`, the manifest's `automation` section (refused for static modules) and the protocol's new `automation` description (ids, field types and keys, produced paths, limits, timeouts, the action call and the event request). Both SDKs test their constants against it.
  - **Workflow actions:** Python `@module.automation_action(...)` and TypeScript `module.automationAction(id, spec, handler)` declare an action and handle Sonara's signed `POST /sonara/v1/automation/actions/<id>`: the handler gets the step's settings and its context (execution, workflow, node, step, attempt, test, dry run, scope, owner) and returns outputs (`ActionResult` / `{ outputs, would }` for dry runs) or raises `ActionError(code, message, retry)`. Actions that don't declare `dry_run` are never run in a test run. `automation_manifest()` / `automationManifest()` build the manifest section; `field`, `produced` and `option` help declare settings and outputs.
  - **Workflow triggers:** `automation_trigger` / `automationTrigger` declare them; `Module.fire()` and `SonaraClient.fire_trigger()` / `fireTrigger()` post them to `/api/v1/modules/self/automation/events`, with an optional `user_id` (an event about one person) and `execution_id` (loop protection when an action call caused it).
  - `Manifest.check()` / `checkManifest` check the `automation` section like the server (permissions, ids without dots, field keys and types, reserved keys, select options, secret text fields only, `show_if`, produced paths and types, Sonara permissions, scopes, timeouts, limits). The test harnesses call actions (`automation()`), and the mock servers answer the events endpoint (declared `triggers`, reserved payload keys, the 64 KB limit) and record what was fired (`fired`).
- **Completing the module system (Sonara Phase 27):**
  - Protocol synced: the `library:scan`, `inbox:upload`, `analysis:write` and `notifications:read` permissions, the `notification.created` event, the `get_music_videos` provider operation, optional `source` on settings panels, and `storage_integration` marked unavailable. The protocol tests also cover the new `music_videos`, `config_schema`, `settings_panels`, `module_only_scopes`, `activation`, `inbox_upload`, `analysis` and `realtime` sections.
  - The `tracklists` provider capability and its `get_tracklist` operation: a module supplies the chapters of a long recording (`{ url?, title, duration_ms?, artist? }` → `{ chapters: [{ title, start_ms | start, end_ms? | end?, artist? }] }`) for Sonara's compilation importer.
  - **WebSocket clients:** Python `socket_events()` and `SonaraSocket` (standard library only), TypeScript `socketEvents()` and `SonaraSocket` in `sonara-sdk/socket` (Node, no dependencies). They subscribe, yield events and `resync`, and reconnect with the last `seq`.
  - **The mock server's events are real:** `MockSonara.emit()` sends events to `GET /api/v1/events` (server-sent events with `since` / `Last-Event-ID` replay, `resync` and heartbeats) and to the WebSocket `/api/v1/ws` (hello, snapshot, subscribe, ping), in both SDKs; `drop_connections()` / `dropConnections()` tests reconnecting. The Python mock's placeholder answer for `/events` is gone.
  - Client helpers for modules: library scans (`start_scan` / `startScan`, `scans`), Inbox uploads (`upload_to_inbox` / `uploadToInbox`), and analysis results (`store_analysis`, `remove_analysis`, `analysis_results` / `storeAnalysis`, `removeAnalysis`, `analysisResults`). The mock servers answer them.
  - `Manifest.check()` / `checkManifest` check `config_schema` like the server (key names, field types, title and description lengths, `enum`, `minimum`/`maximum`, `max_length`, `pattern`, booleans, unknown fields, at most 40 settings), `source` paths, and settings panels (an optional `source`, never a component).
- The protocol description now carries more of the manifest rules (component file types and their content types, the file path pattern, embed heights, refresh limits, which groups take components, what a static module can't have), and both SDKs test their own rules against them. `check()` / `checkManifest()` also check embed heights and refresh limits, and refuse Rewind cards with a `component` (they're declarative only).
- The `recognition:audio` permission: recognition modules granted it receive an MP3 clip with each request (`source: "library"` or `"microphone"`). Python `Request.audio()` and TypeScript `audioClip(request)` decode it.
- **Customize everything (Sonara Phase 26):**
  - Protocol synced: the `ui:custom_code` permission, the `slots`, `seek_bar_markers` and `components` interface keys, the `static` runtime, the manifest's `assets` section, and eight new blocks. The protocol tests also cover slots, markers, component targets and capabilities, asset types and limits, and runtimes.
  - **Slots and markers:** slot and marker requests carry their context as query parameters (`?album_id=…`, `?track_id=…`), available as `request.query`. Block helpers `chips`, `properties`, `progress`, `callout`, `albums`, `artists`, `input` (Python `input_`) and `columns`, and `marker`, `range` (Python `range_`) and `markers` for a markers answer.
  - **Custom components:** `Manifest.check()` / `checkManifest` require `ui:custom_code` and `assets` for components, check each `entry` against the asset files, and know the targets, capabilities and slots. `assets_from_folder` / `assetsFromFolder` builds the `assets` section from a folder (SHA-256 per file, optional `base_url`) and refuses file types and sizes Sonara refuses. `Module(assets_dir=…)` / `new Module(id, { assetsDir })` serves the files at the signed `GET /sonara/v1/assets/<path>`, with no path traversal and no links out of the folder.
  - **Static modules:** the checks accept `runtime: "static"` without an entrypoint, and refuse static modules with events, a provider, settings, actions, settings panels, markers, `source` items or permissions other than `ui:custom_code`. The manifest can carry `assets`.
  - **Raw answers:** Python `Module.handle_raw()` and TypeScript `handleRaw()` return any body with its headers. The built-in servers use them, so they can send files. `handle()` stays JSON-only. Python `Module.server()` returns the HTTP server without starting it.
  - **TypeScript `sonara-sdk/component`:** `connect(handlers)` is the bridge between a custom component and Sonara. It covers `ready`, the handlers by message type, requests with ids and a 10-second timeout, and shortcuts for playback, navigation, page actions and storage, with types for every message. `component.js` is the same helper as a classic script (`window.SonaraComponent.connect`).
  - Test harnesses: `ui(source, query=…)` and `asset(path)`.

### Changed
- **Security: activation needs a shared secret.** A module started without a secret used to accept the first `POST /sonara/v1/activate` from anyone who reached it, unsigned. Now it refuses it (401) and logs how to fix it: set `SONARA_MODULE_SECRET` to the secret in Sonara's connection details, or give Sonara the module's own secret (the "Module secret" field when registering, or `PUT /api/v1/modules/{id}/secret`). For development only, Python `Module(..., insecure_activation=True)`, TypeScript `{ insecureActivation: true }` or `SONARA_INSECURE_ACTIVATION=1` restores the old behaviour, with a warning. `SonaraHarness` shares a secret with the module before activating it, so tests keep working unchanged.
- **License:** the SDKs are now MIT (previously AGPL-3.0-or-later), so modules and tools built with them can use any license.
- Moved out of the Sonara repository into its own repository: `python/`, `typescript/` and `protocol/`. The example module moved to [Open-Sonara/Sonara-Modules](https://github.com/Open-Sonara/Sonara-Modules).
- Both SDKs test their permission, event, capability, interface-key and block-type lists, and the request signature, against `protocol/module-protocol-v1.json`. `scripts/sync_protocol.py` refreshes that file from Sonara.
- The Python SDK checks capabilities in `Manifest.check()`, and exports `CAPABILITIES` and `FRONTEND_KEYS`. The TypeScript SDK exports `FRONTEND_KEYS`.
- `entrypoint` is optional in both manifest types, since static modules have none. In TypeScript, `ModuleRequest` has a `query` field, block helpers return `InnerBlock` (every block but `columns`), and `audioClip` accepts any object with a `body`.

### Fixed
- **Request signatures cover the query string.** Sonara signs the path with its query string, but both SDKs (and their HTTP servers) dropped the query before checking, so slot and marker requests would have failed with 401. They now verify the full path and route on the path without the query.

## [1.0.0] - 2026-11-28

### Added
- **Python SDK:**
  - the API client (typed errors, retries, pagination) and resumable server-sent events;
  - the module toolkit: signature checks, hooks, UI pages, actions, provider and recognition operations, `on_activate`, `on_configure`, `NotFound`, `/manifest.json`, and an HTTP server that needs only the standard library;
  - UI blocks, manifest checks, JSON logging, `SonaraHarness`, `MockSonara`;
  - the `sonara-registry` tool for checksums, Ed25519 keys and signatures.
- **TypeScript SDK:** the same API client, events, module toolkit, UI blocks, manifest types, logging, harness and mock server for Node 20+. The client and events also work in browsers.
- **Example module:** Listening Journal (now in Sonara-Modules).
