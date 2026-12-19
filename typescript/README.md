# Sonara SDK for TypeScript and JavaScript

The TypeScript and JavaScript SDK for [Sonara](https://github.com/Open-Sonara/Sonara). It has no runtime dependencies.

| Import | Runs in | What it is for |
|--------|---------|----------------|
| `sonara-sdk` | Node 20+ and browsers | `SonaraClient` (REST API, typed errors, retries), `events()` (server-sent events with resume), `ui` blocks, manifest types and `checkManifest`, Sonara Blend's request and answer types and `blendAnswerProblems`, Sonara Insights' and `insightsAnswerProblems` |
| `sonara-sdk/module` | Node | `Module`: signature checks, hooks, health, declarative UI pages, slots, seek bar markers, context actions, provider and recognition operations (`audioClip(request)` for modules granted `recognition:audio`), Sonara Blend extensions (`blendExtension`), Sonara Insights extensions (`insightsExtension`), custom component files (`assetsFromFolder`, `assetsDir`), and an HTTP server |
| `sonara-sdk/component` | Browsers, inside a custom component's frame | `connect()`: the bridge between a custom component and Sonara, with types for every message |
| `component.js` | Browsers, as a classic `<script>` | The same bridge with no build step: `window.SonaraComponent.connect(handlers)` |
| `sonara-sdk/socket` | Node | `socketEvents()` and `SonaraSocket`: the real-time WebSocket with resume, no dependencies |
| `sonara-sdk/testing` | Node | `SonaraHarness`, which calls a module the way Sonara does, and `MockSonara`, an in-memory API server on localhost with server-sent events and a WebSocket |
| `sonara-sdk/log` | Node | JSON logging |

## Calling the API

```ts
import { SonaraClient, SonaraAPIError } from "sonara-sdk";

const sonara = new SonaraClient("https://music.example.org", { apiKey: "snr_…" });
for await (const track of sonara.paginate("tracks")) console.log(track.title);
try {
  await sonara.createPlaylist("Road trip", ["<track id>"]);
} catch (error) {
  if (error instanceof SonaraAPIError) console.log(error.status, error.code, error.fields);
}
```

Paths are relative to `/api/v1`. Use `get`, `post`, `put`, `patch` and `delete` for endpoints without a helper. Helpers for modules: `startScan({ kind })` and `scans()` (`library:scan`), `uploadToInbox(file, filename, { batch, complete })` (`inbox:upload`: the Inbox checks the file and sorts it in like any file in the folder), `storeAnalysis(trackId, values)`, `removeAnalysis(trackId)` and `analysisResults(trackId)` (`analysis:write`: kept per module, never replacing Sonara's own analysis), `setVersionTypes(trackId, types)` and `clearVersionTypes(trackId)` (`versions:write`, below). An API key can only reach what its scopes allow; see [docs/DEVELOPERS.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/DEVELOPERS.md). Don't put API keys in public web pages. For public pages, use the public profile and widget endpoints.

## Events

```ts
import { events } from "sonara-sdk";

const stop = new AbortController();
for await (const event of events("https://music.example.org", "snr_…", { channels: ["playback"], signal: stop.signal })) {
  console.log(event.type, event.payload);
}

// Node: the WebSocket, with no dependencies
import { socketEvents } from "sonara-sdk/socket";
for await (const event of socketEvents("https://music.example.org", "snr_…", { channels: ["library"], signal: stop.signal })) {
  console.log(event.type, event.payload);
}
```

`socketEvents()` subscribes, skips `hello`, `snapshot`, `ping` and `pong`, yields events and `resync` (fetch the state again), and reconnects with the last `seq`, honoring the delays in the server's `hello`. `SonaraSocket` is the connection itself (`connect()`, `subscribe()`, `receive()`, `ping()`, `close()`). A key needs any channel's scope to open the socket; each channel then needs its own. A module's service key receives library events (`library:read`), its own downloads, and the playback and playlist events of people who share their activity with modules, each with their `user_id`. Browsers use the standard `WebSocket` with the session cookie.

## A module

```ts
import { ui } from "sonara-sdk";
import { Module } from "sonara-sdk/module";
import { createLogger } from "sonara-sdk/log";

const log = createLogger("hello");
const module = new Module("community.example.hello", { manifest });
let seen = 0;

module.on("track.discovered", () => void seen++);
module.ui("/cards/status", () => ui.page("Hello", [ui.stats(["Tracks seen", String(seen)])]));
module.action("count", (request) => ui.result(`${(request.body.target_ids as string[]).length} selected`));
module.serve(8080);
log.info("listening", { port: 8080 });
```

Sonara signs every request it sends: `X-Sonara-Signature: sha256=HMAC(secret, "<ts>.<METHOD>.<path>.<body>")`. `<path>` is the request path **with its query string** (`/sonara/v1/ui/slots/facts?album_id=…`), so if you call `handle()` from another web framework, pass it the raw path including the query. `handle()` refuses requests that are unsigned, older than five minutes or changed in transit. The service key and configuration arrive on activation.

**The secret is shared before activation.** Activation is signed too, so a module started without a secret refuses it (401) and says why in its log: otherwise whoever reached the module first could take it over. Either set `SONARA_MODULE_SECRET` to the secret in the module's connection details in Sonara, or start the module with a secret of your own (`openssl rand -base64 32`) and enter the same value in Sonara (the "Module secret" field when registering, or `PUT /api/v1/modules/{id}/secret`). For local development only, `new Module(id, { insecureActivation: true })` or `SONARA_INSECURE_ACTIVATION=1` accepts the first activation unsigned.

Music video modules (provider capability `music_videos`) answer `get_music_videos`: `{ track: { title, artists, album, duration_ms, isrc, musicbrainz_recording_id }, limit }` → `{ videos: [{ url, title, channel?, duration_ms?, official?, kind?, confidence? }] }`, with YouTube, Vimeo or Dailymotion addresses. Sonara scores them like its own matches and suggests them for review. `checkManifest` checks `config_schema` like the server, and settings panels: with a `source`, the module's blocks for each person in Settings; without one, the module's settings form for administrators; never a component. With `manifest` set, `GET /manifest.json` serves it, so an administrator can register the module by its address.

UI blocks: `heading`, `text`, `stats`, `list` (with `item`), `table`, `tracks`, `badge`, `link`, `button`, `divider`, `chips`, `properties`, `progress`, `callout`, `albums`, `artists`, `input` (a text field that runs a page action) and `columns` (two or three lists of blocks). See [User interface](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#user-interface).

## Workflow triggers and actions (Sonara Flow)

A module can add its own steps to Sonara's workflows: **actions** workflows call, and **triggers** that start workflows. Declare them on the module, put `module.automationManifest()` in the manifest's `automation` section, and ask for the permissions `automation:actions` and `automation:triggers`:

```ts
import { ActionError, field, produced } from "sonara-sdk";
import { Module } from "sonara-sdk/module";

const module = new Module("community.example.podcasts");
module.automationTrigger("new_episode", { label: "New episode", produces: [produced("title", "text", "Title")] });
module.automationAction("tag", {
  label: "Tag the episode", fields: [field("tag", "Tag", "text", { required: true })],
  produces: [produced("tagged", "boolean", "Tagged")], dry_run: true, idempotent: true,
}, (request) => {
  if (request.dryRun) return { outputs: { tagged: false }, would: `Tag as ${String(request.config.tag)}` };
  if (outOfQuota()) throw new ActionError("quota", "Out of quota for today.");
  return { tagged: true }; // the step's output: nodes.<id>.tagged
});
manifest.automation = module.automationManifest();
await module.fire("new_episode", { title: "Episode 12" }); // after activation
```

Sonara calls an action with a signed `POST /sonara/v1/automation/actions/<id>`: the handler gets `request.config` (expressions rendered, secrets decrypted) and `request.context` (`execution_id`, `workflow_id`, `node_id`, `step_id`, `attempt`, `test`, `dry_run`, `scope`, `user_id`). Return the outputs (an object) or `{ outputs, would }`, or throw `ActionError(code, message, { retry })`; answers stay under 256 KB and within the action's `timeout_ms` (default 10 s). **Declare `dry_run: true` only if the handler changes nothing when `request.dryRun` is set**: Sonara skips other actions in test runs, and the SDK never runs them in one. A condition is an action whose output holds a boolean, followed by an If node.

`module.fire()` (or `client.fireTrigger()`) starts workflows with `trigger.module.<module id>.<trigger id>`. With `{ userId }` the event is about one person: only their workflows receive it, and only when they share their activity with modules. When an action call causes the event, pass `{ executionId: request.executionId }`, so Sonara's loop protection knows which run it came from. `checkManifest` checks the `automation` section like the server; `harness.automation()` calls an action as Sonara does and `MockSonara` records fired triggers in `fired`. See [Automation](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#automation-sonara-flow).

## Storage adapters

A module can be a place where Sonara keeps media: Sonara lists, reads, writes, copies and deletes objects through it, and streams them to listeners through itself. Register a provider with `module.storageProvider()`, put `module.storageManifest()` in the manifest's `storage` section, and ask for the `storage:adapter` permission and the `storage_integration` capability:

```ts
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { Module } from "sonara-sdk/module";

const module = new Module("community.example.folder");
const path = (config: Record<string, unknown>, key: string) => join(String(config.root), key); // keys are already checked
const object = async (config: Record<string, unknown>, key: string) => {
  const info = await stat(path(config, key)); // ENOENT answers not_found
  return { key, size: info.size, last_modified: info.mtime, etag: String(info.mtimeMs) };
};

module.storageProvider("folder", {
  name: "Folder",
  config_schema: { root: { type: "string", title: "Folder", required: true } },
  capabilities: ["list", "head", "read", "range_read", "write", "delete"],
}, {
  async list(config, prefix, _cursor, limit) {
    const root = String(config.root);
    const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
    const keys = files.map((e) => relative(root, join(e.parentPath, e.name)).split("\\").join("/")).filter((k) => k.startsWith(prefix)).sort();
    return { objects: await Promise.all(keys.slice(0, limit).map((k) => object(config, k))), cursor: null };
  },
  head: (config, key) => object(config, key),
  read: (config, key, start, end) => createReadStream(path(config, key), { start, end }), // end is inclusive
  async write(config, key, stream) { // the SDK verified size and SHA-256 already
    await mkdir(dirname(path(config, key)), { recursive: true });
    await pipeline(stream, createWriteStream(path(config, key)));
    return object(config, key);
  },
  delete: (config, key) => unlink(path(config, key)).catch(() => undefined),
});
const manifest = { ...rest, capabilities: ["storage_integration"], permissions: ["storage:adapter"], storage: module.storageManifest() };
module.serve(8080);
```

What the SDK does for you:

- **Calls.** Sonara signs every storage call like any other request and sends the location's settings with each one (`config`, secrets included): `POST /sonara/v1/storage/<key>/test|list|head|copy|delete|usage` with JSON, `POST …/read` for bytes and `PUT …/objects` for uploads. Keys are full object keys under the adapter's root (the location's prefix is part of them), and the SDK refuses keys with `..`, `.` or empty segments, a leading `/` or control characters.
- **Reads.** The SDK asks `head` for the size, answers `416` past the end, and calls `read(config, key, start, end)` with a concrete inclusive `end`. It answers `200`, or `206` with `Content-Range`, and streams what `read` returns (bytes, an iterable or async iterable of bytes, or a Node `Readable`). If `read` stops early, the connection is closed.
- **Uploads.** `X-Sonara-Storage-Request` carries `base64url(JSON { config, key, size, sha256 })`, and the signature covers `"<ts>.PUT.<path>.<that header>"` instead of the body. The SDK keeps the body in a temporary file (memory below 8 MiB, mode 0600) while hashing it, and calls `write` only when the size and SHA-256 match; otherwise it answers 400 and keeps nothing. `write` gets the verified upload as a `Readable` and the SHA-256 in lower-case hex. Uploads larger than `max_object_mb` are refused with 413 before they are read. The built-in server accepts headers up to 64 KB, because the upload header carries the settings.
- **Errors.** Throw `ObjectNotFound` (404 `not_found`), `AccessDenied` (403 `access_denied`), `ProviderUnavailable` (503 `unavailable`), `ObjectArchived`, `PreconditionFailed`, `QuotaExceeded` or `NotSupported`. Node errors with `ENOENT`, `EACCES`/`EPERM` and network codes map the same way. Every secret value of the configuration is replaced by `***` in messages and logs. An unknown provider key answers `unavailable`, never `not_found`.
- **Optional parts.** `test(config, prefix)` returns `{ ok, detail, capabilities }`; without it the test lists one object. `copy`, `delete` and `usage` answer `not_supported` when missing. Declare `server_side_copy` only when `copy` runs inside the storage service.
- **Other frameworks.** Storage calls stream: use `module.handleStorage(method, path, headers, body)`, where `body` can be Node's `IncomingMessage`, and the answer's `body` is an async iterable. `handleRaw()` works too, with whole bodies in memory.

`checkManifest()` and `checkStorage()` check the `storage` section like the server. `harness.storage("folder")` calls an adapter as Sonara does (`test`, `list`, `listAll`, `head`, `read`, `write`, `copy`, `delete`, `usage`), and `MemoryStorage` in `sonara-sdk/testing` is an in-memory adapter to test against. See [Storage adapters](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#storage-adapters) for the protocol.

## Version types

A module granted `versions:write` can add its own version types next to Sonara's (cover, nightcore, live…) and suggest version types for tracks. Declare the types in the manifest's `version_types`, and send suggestions with the module's service key:

```ts
import type { VersionType } from "sonara-sdk";

const musicBox: VersionType = { slug: "music_box", name: "Music box", category: "arrangement", keywords: ["music box", "musicbox"] };
const manifest = { ...rest, permissions: ["versions:write"], version_types: [musicBox] };

const sonara = module.client(); // after activation
await sonara.setVersionTypes(trackId, [{ slug: "music_box", confidence: 0.92, evidence: "Music box timbre" }]);
await sonara.clearVersionTypes(trackId); // withdraw everything the module said about the track
```

- **Types.** Up to 20, each with a `slug` (2–32 lower-case letters, digits and `_`, starting with a letter), a `name` (up to 60 characters), an optional `description`, a `category` (`edit`, `performance`, `arrangement`, `derivative`, `release` or `other`, the default), `same_performance` and up to 20 `keywords`. Keywords are plain words or phrases (letters, digits, spaces and `' & + . -`, up to 60 characters) that detection finds as whole words in a title's decorations, never patterns. A slug Sonara already has isn't taken over: the module's type is skipped and the module log says so.
- **Active or not.** The types exist while the module is enabled, granted `versions:write` and declaring them. Switched off, the permission revoked, a type no longer declared, or the module removed without its data: the type stays with its assignments but is inactive (not offered, browsed, detected or assignable).
- **Suggestions.** `setVersionTypes()` sends up to 10 active types (the module's own or Sonara's), each with a confidence from 0 to 1, and replaces what the module said about the track before. Each one is kept as the module's source on the assignment: confirmed from Sonara's `type_auto_confirm` setting (0.8 by default), a suggestion below it. A person's decision always wins. `versions:write` is a module-only scope, so personal API keys can't use it.

`checkManifest()` and `checkVersionTypes()` check `version_types` like the server. `MockSonara` answers the suggestions endpoint: `activeVersionTypes` limits the slugs it accepts, and `versionTypes` keeps what the module said about each track. The versions events modules can subscribe to are `track.alternative_imported`, `track.original_discovered`, `track.alternative_version_discovered`, `track.relationship_established` and `track.relationship_review_requested`.

## Sonara Blend extensions

A Blend is a shared playlist made from several people's taste (Sonara 1.14.0 and later). A module granted `blend:extend` can add to Blends: a compatibility score, a way of ranking a Blend's tracks, a rule that keeps tracks out, a way of counting votes, statistics cards, challenge questions, a cover, or a person's taste from somewhere Sonara doesn't see. Declare each extension with `module.blendExtension()`, which answers Sonara's calls; `blendManifest()` builds the manifest's `blend_extensions`:

```ts
import { Module } from "sonara-sdk/module";

const module = new Module("community.example.calm");
module.blendExtension("calm_evening", {
  kind: "strategy", label: "Calm evening",
  fields: { most: { type: "number", title: "Highest energy", default: 0.5, minimum: 0, maximum: 1 } },
}, (request) => {
  const scores: Record<string, number> = {};
  for (const recording of request.recordings) { // the tracks the playlist may be chosen from
    const weights = Object.values(recording.weights); // how much each person may like it, 0 to 1
    const liked = weights.reduce((a, b) => a + b, 0) / Math.max(1, weights.length);
    const calm = (recording.sound.energy ?? 0.5) <= Number(request.config["most"]);
    scores[recording.ref] = Math.round(liked * (calm ? 1 : 0.3) * 1000) / 1000;
  }
  return { scores }; // 0 to 1 for each recording ref
});

const manifest = { ...rest, minimum_sonara_version: "1.14.0", permissions: ["blend:extend"], blend_extensions: module.blendManifest() };
```

- **Kinds.** Each kind has one call, `POST /sonara/v1/blend/<key>/<operation>`, signed like every request: `compatibility` (`score`: `overall`, `categories`, `pairs`), `strategy` (`rank`: `scores`), `rule` (`filter`: `exclude`), `voting` (`decide`: `keep`), `statistics` (`cards`: up to 12 cards), `challenge` (`questions`: up to 20, each with 2 to 6 options) and `artwork` (`draw`: a square PNG of 256 to 2048 pixels; the handler may return its bytes). Whoever may change a Blend's rules picks these per Blend and fills in `fields` (the request's `config`, defaults included; never secret). A Blend uses at most one compatibility, strategy, voting and artwork extension. A `taste_profile` (`profile`) is different: each person turns it on for themselves, its request is only `{ version: 1, kind: "taste_profile" }`, the person's id is `context.userId` (the handler's second argument, from the `X-Sonara-User` header), and it has no `fields` (put its settings in a settings panel). It answers weighted `artists` and `genres` (by Sonara id, MusicBrainz id or name), `decades`, `languages` and `moods`.
- **What is sent.** Only participants who turned on "Modules" in their Blend choices, which is off by default. Compatibility also needs their "Compatibility" switch, statistics their "Statistics" switch, and challenges "Statistics" and "Attribution"; anonymous participants are never in a challenge. Guests can't turn "Modules" on, so they are never sent. No names, accounts or roles, no titles, no numbers of plays, and nothing about which Blend it is (its name, id or size); only its type and mode. Tastes are proportions from 0 to 1. People, recordings, artists and albums are references (`m1`, `r1`, `a1`, `b1`) that mean something in one request only: don't store them or link them across calls. Measured sound is rounded (tempo to 5 BPM, loudness to 2 dB, the rest to a tenth), and so is how sure Sonara is about each person's taste. `BLEND_SWITCHES`, `BLEND_PARTS` and `BLEND_TOP` say who and what each kind gets.
- **Answers.** Sonara waits `timeout_ms` (500 to 10,000, 5,000 by default), reads at most 300 KB of JSON (1 MB for a cover) and reads answers strictly: a number in quotes isn't a number, references must be the request's, and fields it doesn't know are ignored. When anything doesn't fit, or the module fails or is too slow, Sonara uses none of the answer: the Blend is made without the extension and shows that it didn't answer. `blendAnswerProblems(request, answer)` tells you what Sonara would refuse, and the module logs it as a warning before sending the answer. Sonara puts in the names and titles an answer points at (`member`, `recording`) when somebody looks, as far as that person may see them, and draws covers again, keeping only the pixels.
- **Rules.** Up to 16 extensions, each with a `key` (2–32 lower-case letters, digits and `_`, starting with a letter), a `kind`, a `label` (up to 60 characters), an optional `description` (up to 300) and up to 10 `fields` (`string`, `integer`, `number` or `boolean`). The section needs `blend:extend` and the other way round, and static modules can't have it. `checkManifest()` checks it like the server.

`BlendRequests` and `BlendAnswers` type every kind's request and answer (the handler's are typed from its `kind`), and `sampleBlendRequest(kind)` builds a request with made-up references to test with. `harness.blend(key)` calls an extension as Sonara does and checks its answer.

## Sonara Insights extensions

Sonara Insights is Sonara's statistics, dashboards, reports and files (Sonara 1.15.0 and later). A module granted `insights:extend` can add to it: a number per day, a way of sorting the library's recordings, a part of a dashboard, a part of a report, what a storage provider charged, or a format for the files people make. Declare each extension with `module.insightsExtension()`, which answers Sonara's calls; `insightsManifest()` builds the manifest's `insights_extensions`:

```ts
import { Module } from "sonara-sdk/module";

const module = new Module("community.example.mood");
module.insightsExtension("mood", {
  kind: "metric", scope: "personal", label: "Mood", unit: "score", combine: "average", inputs: ["listening_days"],
  fields: { usual: { type: "integer", title: "Minutes on a usual day", default: 60, minimum: 1 } },
}, (request) => {
  const days = request.inputs.listening_days ?? []; // not there when the person keeps it to themselves
  const usual = Number(request.config["usual"]) * 60_000;
  return { values: days.map((d) => ({ day: d.day, value: Math.round(Math.min(100, (100 * d.listened_ms) / usual)) })) };
});

const manifest = { ...rest, minimum_sonara_version: "1.15.0", permissions: ["insights:extend", "statistics:read"], insights_extensions: module.insightsManifest() };
```

- **Kinds.** Each kind has one call, `POST /sonara/v1/insights/<key>/<operation>`, signed like every request: `metric` (`values`: `values`, a number per day, in one of Sonara's units, with a `currency` for money), `dimension` (`labels`: up to 50 `values` with an `id` and a `label`, and `labels` by recording, one each, or up to 5 with `multiple`), `widget` (`content`: up to 6 `blocks`, 2 of them charts), `report` (`document`: up to 40 `blocks`, 12 of them charts), `billing` (`charges`: what each provider charged for some days, shown beside Sonara's own estimates and never added to them) and `export` (`file`: a file's `text` or `base64`; the handler may return its text or bytes). Blocks are `ui`'s, without links, buttons or track ids, and `insightsChart()` makes a chart.
- **Scope.** A `metric`, `widget` or `report` is `personal` (about one person, whose id is `context.userId` (the handler's second argument), from the `X-Sonara-User` header) or about the `server` (`library_totals` is its only input, and only holders of its `permission`, `system.manage` by default, see it). An `export` is asked for one person too. `fields` is a form each person fills in (the request's `config`, defaults included; never secret), so only personal extensions and file formats have one. Settings of the whole server belong in `config_schema`.
- **What is sent, and what isn't.** Nothing about a person until they turn this one extension on for themselves, and then only those of its `inputs` they tick: `listening_days` (plays and listening time per day), `top_artists` (at most 100), `top_tracks` (200) and `top_genres` (50), without what their library restrictions hide. Inputs they keep to themselves are in `withheld`, so the extension has to work without them (`request.withheld`). A file format gets the table the person exports, as they see it, with the names of music in it; a table that names other people is never sent. Labels are asked for with the titles and artists of the library's recordings, never with who played them. Charges are asked for with your storage providers' ids and kinds, not with addresses, buckets or keys. Never sent: single plays, the times of plays, and anybody's name or account. When somebody turns an extension off, Sonara deletes what the module said about them, and the module isn't told: keep nothing you were sent.
- **When.** From Sonara's background jobs only, never while somebody waits. Sonara keeps the answers. It asks for a metric and for charges again every `refresh_hours` (1 to 720, 24 by default): a metric for `first_days` the first time (365 by default) and for the last 35 days afterwards, charges for 400 days. It asks for a widget or report when somebody opens one whose answer is older than that, and for the labels of new recordings within an hour, at most 200 in a call, and for all of them again every `refresh_hours`.
- **Answers.** Sonara waits `timeout_ms` (500 to 10,000, 5,000 by default) and reads at most 300 KB of JSON (1 MB for a file, which may have 700,000 bytes). When anything doesn't fit, or the module fails or is too slow, Sonara uses none of the answer: what it knew before stays, with a note, and it waits longer before each new try. Leave a day out, or make its value `null`, when you don't know it; Sonara never shows it as 0. `insightsAnswerProblems(request, answer, spec)` tells you what Sonara would refuse, and the module logs it as a warning before sending the answer.
- **Rules.** Up to 16 extensions, each with a `key` (2–32 lower-case letters, digits and `_`, starting with a letter), a `kind`, a `label` (up to 60 characters), an optional `description` (up to 300) and up to 10 `fields`. The section needs `insights:extend` and the other way round, `minimum_sonara_version` 1.15.0, `statistics:read` for what it asks about people, and `library:read` for `library_totals` and for a `dimension`. Static modules can't have it. `checkManifest()` checks it like the server.

`InsightsRequests` and `InsightsAnswers` type every kind's request and answer (the handler's are typed from its `kind`), and `sampleInsightsRequest(kind)` builds a made-up request to test with. `harness.insights(key)` calls an extension as Sonara does and checks its answer; call it once more with `{ withheld: […] }` to see what people get who keep an input.

## Slots and seek bar markers

A slot item puts content in one of the web app's places: Home, an album, artist or playlist page, track details, Now Playing, the player bar. Sonara asks for it with the place's context as a query parameter, which arrives in `request.query`:

```ts
// "slots": [{ "id": "pressings", "title": "Pressings", "slot": "album.header", "source": "/slots/pressings" }]
module.ui("/slots/pressings", (request) =>
  ui.page(null, [ui.properties(["Pressing", pressings.get(request.query.album_id ?? "") ?? "Unknown"]), ui.chips("Mono", ["Jazz", "/genres/jazz"])]),
);

// "seek_bar_markers": [{ "id": "chapters", "title": "Chapters", "source": "/markers/chapters" }]
// request.query.track_id is the track being played
module.ui("/markers/chapters", () => ui.markers([ui.marker(61000, "Verse 2", "chapter")], [ui.range(0, 4200, "Silence", "warning")]));
```

Album and track slots need `library:read`, playlist slots `playlists:read`, and Now Playing slots and markers `playback:read` (Sonara only asks for those for people who share their listening with modules). `checkManifest` knows the slots (`SLOTS`) and what each needs: see [Slots](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#slots).

## Custom components and static modules

Custom components are the module's own HTML, CSS and JavaScript, which Sonara shows in a sandbox. They need the `ui:custom_code` permission and an `assets` section listing every file with its SHA-256. `assetsFromFolder` (Node) builds it, and refuses what Sonara would refuse: other file types, odd names, links out of the folder, more than 30 files, files over 2 MB or more than 5 MB together.

```ts
import { Module, assetsFromFolder } from "sonara-sdk/module";

manifest.assets = assetsFromFolder("assets"); // Sonara downloads the files from the module
const module = new Module("community.example.bars", { manifest, assetsDir: "assets" });
```

Without `base_url`, Sonara downloads each file once with a signed `GET /sonara/v1/assets/<path>`, and a module with `assetsDir` answers with the file's bytes and content type. Unknown files, other types, paths that leave the folder and links out of it get 404. `serve()` and `handleRaw()` send these non-JSON answers; `handle()` stays JSON-only.

A module that only changes the interface can be **static**: `runtime: "static"`, no `entrypoint` and no service. Its files come from `assetsFromFolder("assets", { baseUrl: "https://example.org/bars/v1.0.0/" })`. `checkManifest` refuses static modules with events, a provider, settings, actions, settings panels, markers, `source` items or permissions other than `ui:custom_code`. It also checks components: `ui:custom_code`, `assets`, an `entry` among the asset files, known targets and capabilities. See [Custom components](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#custom-components).

### The bridge

Inside the component's frame, `sonara-sdk/component` talks to Sonara. It has no dependencies and uses no Node APIs:

```ts
import { connect } from "sonara-sdk/component";

const sonara = connect({
  init: ({ theme, reduced_motion }) => setup(theme.tokens, reduced_motion),
  playback: ({ track, position_ms, playing }) => draw(track, position_ms, playing), // playback.state
  waveform: ({ track_id, bars }) => setBars(track_id, bars),                       // track.waveform
  pointer: ({ position_ms }) => hover(position_ms),                                 // seek bars
});
await sonara.playback.seek(30_000);          // playback.control
await sonara.storage.set("style", "mirror"); // storage
sonara.resize(240);                          // embeds
```

`connect(handlers)` sends `ready`, then calls a handler for each message from Sonara (`init`, `theme`, `context`, `playback`, `waveform`, `spectrum`, `pointer`) with the whole message. Messages are flat objects with `sonara: 1` and a `type`, as in [The bridge](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#the-bridge), and only messages from the parent frame count. It returns `request(method, params)` and the shortcuts `playback.{play, pause, toggle, next, previous, seek}`, `navigate(path)`, `runAction(action, value?)` and `storage.{get, set, remove}`. Requests reject with a `BridgeError` whose `code` is Sonara's error code, `timeout` (after 10 s) or `closed`.

For components without a build step, `component.js` at the root of this package is the same helper as a classic script. Copy it into your assets, load it with `<script src="component.js"></script>` before your own script, and call `window.SonaraComponent.connect(handlers)`. `dist/src/component.js` has no imports either, so it also works as `<script type="module">` when copied next to your files.

## Testing

```ts
import { MockSonara, SonaraHarness } from "sonara-sdk/testing";

const harness = await SonaraHarness.create(module, { greeting: "Hi" });
await harness.hook("track.discovered", { track_id: "t1" });
const page = await harness.ui("/cards/status");
const facts = await harness.ui("/slots/pressings", undefined, { album_id: "a1" }); // the query is signed with the path
const file = await harness.asset("index.html");                                    // { status, headers, body } from assetsDir
const blend = await harness.blend("calm_evening"); // a Blend extension, with a made-up request of its kind and its fields' defaults
assert.deepEqual(blend.problems, []);              // what Sonara would refuse in the answer
const mood = await harness.insights("mood", undefined, { withheld: ["listening_days"] }); // an Insights extension, when a person keeps an input
assert.deepEqual(mood.problems, []);

const sonara = await MockSonara.start();               // or MockSonara.start({ heartbeatS, reconnectMs })
sonara.tracks.push({ id: "t1", title: "Song", artists: [{ name: "A" }] });
const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
sonara.emit("library.track_added", { track_id: "t1" }); // to /api/v1/events and /api/v1/ws listeners
sonara.dropConnections();                              // test reconnecting (since replays what was missed)
await sonara.stop();
```

`SonaraHarness.create()` shares a secret with the module first (its own when it has one), then activates it with a signed request. `harness.blend(key, request?, options?)` takes `sampleBlendRequest()`'s options (`participants`, `recordings`, `length`, `count`, `size`, `colors`, `config`…); a `taste_profile` is asked about `"u1"` unless you pass `userId`. `harness.insights(key, request?, options?)` takes `sampleInsightsRequest()`'s options (`withheld`, `config`, `days`, `last`, `recordings`, `providers`, `rows`) and asks personal extensions and file formats about `"u1"` too. `solidPng(size, color)` makes a PNG to test covers with. `MockSonara` also answers library scans, Inbox uploads (`sonara.uploads`), analysis results (`sonara.analysis`) and version type suggestions (`sonara.versionTypes`). Its event stream and WebSocket speak Sonara's protocol: `since` / `Last-Event-ID` replay of the last 200 events, `resync`, heartbeats, hello, snapshot, subscribe and ping; `sonara.channels` sets what the key may read.

## Development

```bash
cd typescript
npm install
npm test          # compiles to dist/ and runs node --test
```

The protocol and manifest are documented in [docs/MODULES.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md) and [docs/SDK.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/SDK.md). MIT-licensed: use it in modules and tools under any license, open or closed.
