# Changelog

All notable changes to the Sonara SDKs. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the SDKs use [Semantic Versioning](https://semver.org/). A major SDK version is tied to a Sonara API and module protocol version.

## [Unreleased]

### Added
- The `recognition:audio` permission: recognition modules granted it receive an MP3 clip with each request (`source: "library"` or `"microphone"`). Python `Request.audio()` and TypeScript `audioClip(request)` decode it.

### Changed
- **License:** the SDKs are now MIT (previously AGPL-3.0-or-later), so modules and tools built with them can use any license.
- Moved out of the Sonara repository into its own repository: `python/`, `typescript/` and `protocol/`. The example module moved to [Open-Sonara/Sonara-Modules](https://github.com/Open-Sonara/Sonara-Modules).
- Both SDKs test their permission, event, capability, interface-key and block-type lists, and the request signature, against `protocol/module-protocol-v1.json`. `scripts/sync_protocol.py` refreshes that file from Sonara.
- The Python SDK checks capabilities in `Manifest.check()`, and exports `CAPABILITIES` and `FRONTEND_KEYS`. The TypeScript SDK exports `FRONTEND_KEYS`.

## [1.0.0] - 2026-11-28

### Added
- **Python SDK:**
  - the API client (typed errors, retries, pagination) and resumable server-sent events;
  - the module toolkit: signature checks, hooks, UI pages, actions, provider and recognition operations, `on_activate`, `on_configure`, `NotFound`, `/manifest.json`, and an HTTP server that needs only the standard library;
  - UI blocks, manifest checks, JSON logging, `SonaraHarness`, `MockSonara`;
  - the `sonara-registry` tool for checksums, Ed25519 keys and signatures.
- **TypeScript SDK:** the same API client, events, module toolkit, UI blocks, manifest types, logging, harness and mock server for Node 20+. The client and events also work in browsers.
- **Example module:** Listening Journal (now in Sonara-Modules).
