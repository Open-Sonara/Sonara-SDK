# Sonara SDK

The official software development kits for [Sonara](https://github.com/Open-Sonara/Sonara), the self-hosted music platform. Both kits cover the REST API, live events and the module protocol, and both come with testing tools.

| Folder | What it is |
|--------|------------|
| [python/](python) | `sonara-sdk` for Python 3.11+: API client, events, module toolkit (storage adapters, Sonara Blend and Sonara Insights extensions included), UI blocks, manifest checks, JSON logging, test harness, mock server, and the `sonara-registry` tool for module directories |
| [typescript/](typescript) | `sonara-sdk` for Node 20+ (the API client and events also work in browsers): the same pieces, with no runtime dependencies, plus the bridge that custom components use to talk to Sonara (`sonara-sdk/component`, or `component.js` as a classic script) |
| [protocol/](protocol) | `module-protocol-v1.json`, a machine-readable description of the module protocol, copied from Sonara. Both SDKs test their constants against it. |

Modules built with the SDKs, including Listening Journal, the complete example to start from, are in [Open-Sonara/Sonara-Modules](https://github.com/Open-Sonara/Sonara-Modules).

## Install

The packages aren't on PyPI or npm yet. Install them from this repository:

```bash
pip install "sonara-sdk @ git+https://github.com/Open-Sonara/Sonara-SDK#subdirectory=python"
# with the module directory signing tools:
pip install "sonara-sdk[registry] @ git+https://github.com/Open-Sonara/Sonara-SDK#subdirectory=python"
```

For TypeScript, clone the repository and build the package (`cd typescript && npm install && npm run build`). Then depend on it by path, or with `npm pack`.

## Documentation

- [python/README.md](python/README.md) and [typescript/README.md](typescript/README.md) cover how to use each SDK.
- [Sonara's docs/SDK.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/SDK.md) is the overview, and holds the versioning and deprecation policy.
- [Sonara's docs/MODULES.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md) is the module protocol reference: requests, hooks, interface blocks, providers, recognition and the community module directory.
- [Sonara's docs/DEVELOPERS.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/DEVELOPERS.md) covers API keys, scopes and real-time events.
- [Sonara's FLOW.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/FLOW.md) is the guide to Sonara Flow, the workflows modules can add triggers and actions to.

## Compatibility

The SDKs speak module protocol version 1 (`sonara_api_version: "1"`) and Sonara's `/api/v1` REST API. Within a version, Sonara only adds things. Removals come with a new version and a deprecation period; see the policy in docs/SDK.md.

`protocol/module-protocol-v1.json` is the contract. Sonara generates it from its own code and checks it in its tests. Both SDKs check their permission, event, capability, interface and block lists, and the request signature, against it. To pick up changes from Sonara:

```bash
python scripts/sync_protocol.py          # downloads the current file from Open-Sonara/Sonara
```

Then run the tests. Anything that fails is what the SDKs need to catch up on.

SDK 1.1 speaks the storage adapter calls of Sonara Storage (Sonara Phase 31): a module serves `storage.providers` from its manifest, and Sonara keeps media on it. Older Sonara servers refuse manifests with a `storage` section. It also knows Sonara's recording versions (Sonara Phase 33, Sonara 1.5.0): the `versions:write` permission, the manifest's `version_types` and suggesting version types for tracks, which servers before 1.5.0 refuse. And it answers Sonara Blend's calls (Sonara Phase 42, Sonara 1.14.0): the `blend:extend` permission and the manifest's `blend_extensions`, which servers before 1.14.0 refuse, so such modules set `minimum_sonara_version` to 1.14.0. It answers Sonara Insights' calls as well (Sonara Phase 43, Sonara 1.15.0): the `insights:extend` permission and the manifest's `insights_extensions`, which need a `minimum_sonara_version` of 1.15.0.

## Development

```bash
cd python && python -m pytest && ruff check . && ruff format --check . && mypy src
cd typescript && npm install && npm test
```

CI runs from the Actions tab: [.github/workflows/ci.yml](.github/workflows/ci.yml).

## License

MIT ([LICENSE](LICENSE)). Modules and tools built with the SDKs can use any license, open or closed. Sonara itself stays AGPL-3.0-or-later; modules run as separate services that talk to it over HTTP.
