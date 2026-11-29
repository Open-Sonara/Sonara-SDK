# Sonara SDK for TypeScript and JavaScript

The TypeScript and JavaScript SDK for [Sonara](https://github.com/Open-Sonara/Sonara). It has no runtime dependencies.

| Import | Runs in | What it is for |
|--------|---------|----------------|
| `sonara-sdk` | Node 20+ and browsers | `SonaraClient` (REST API, typed errors, retries), `events()` (server-sent events with resume), `ui` blocks, manifest types and `checkManifest` |
| `sonara-sdk/module` | Node | `Module`: signature checks, hooks, health, declarative UI pages, slots, seek bar markers, context actions, provider and recognition operations (`audioClip(request)` for modules granted `recognition:audio`), custom component files (`assetsFromFolder`, `assetsDir`), and an HTTP server |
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

Paths are relative to `/api/v1`. Use `get`, `post`, `put`, `patch` and `delete` for endpoints without a helper. Helpers for modules: `startScan({ kind })` and `scans()` (`library:scan`), `uploadToInbox(file, filename, { batch, complete })` (`inbox:upload`: the Inbox checks the file and sorts it in like any file in the folder), `storeAnalysis(trackId, values)`, `removeAnalysis(trackId)` and `analysisResults(trackId)` (`analysis:write`: kept per module, never replacing Sonara's own analysis). An API key can only reach what its scopes allow; see [docs/DEVELOPERS.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/DEVELOPERS.md). Don't put API keys in public web pages. For public pages, use the public profile and widget endpoints.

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

const sonara = await MockSonara.start();               // or MockSonara.start({ heartbeatS, reconnectMs })
sonara.tracks.push({ id: "t1", title: "Song", artists: [{ name: "A" }] });
const client = new SonaraClient(sonara.url, { apiKey: sonara.apiKey });
sonara.emit("library.track_added", { track_id: "t1" }); // to /api/v1/events and /api/v1/ws listeners
sonara.dropConnections();                              // test reconnecting (since replays what was missed)
await sonara.stop();
```

`SonaraHarness.create()` shares a secret with the module first (its own when it has one), then activates it with a signed request. `MockSonara` also answers library scans, Inbox uploads (`sonara.uploads`) and analysis results (`sonara.analysis`). Its event stream and WebSocket speak Sonara's protocol: `since` / `Last-Event-ID` replay of the last 200 events, `resync`, heartbeats, hello, snapshot, subscribe and ping; `sonara.channels` sets what the key may read.

## Development

```bash
cd typescript
npm install
npm test          # compiles to dist/ and runs node --test
```

The protocol and manifest are documented in [docs/MODULES.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md) and [docs/SDK.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/SDK.md). MIT-licensed: use it in modules and tools under any license, open or closed.
