# Sonara SDK for Python

The Python SDK for [Sonara](https://github.com/Open-Sonara/Sonara). It covers three jobs:

- **Calling the API.** `SonaraClient` works with an API key or a module's service key. Errors come back typed, and rate-limited calls are retried.
- **Receiving events.** `events()` reads server-sent events, and `socket_events()` the WebSocket (standard library only). Both resume where they left off after a reconnect.
- **Writing modules.** `Module` handles signature checks, hooks, health, declarative UI pages, slots, seek bar markers, context actions, catalog provider and recognition operations, the files of custom components, and a small HTTP server that needs nothing outside the standard library. Recognition modules granted `recognition:audio` read the clip Sonara sends with `request.audio()`.

It also includes manifest helpers, JSON logging, a mock Sonara server (REST, server-sent events and WebSocket) and a test harness. The `sonara-registry` tool publishes modules in a module directory.

Requires Python 3.11+ and `httpx`.

```bash
pip install "sonara-sdk @ git+https://github.com/Open-Sonara/Sonara-SDK#subdirectory=python"
pip install "sonara-sdk[registry] @ git+https://github.com/Open-Sonara/Sonara-SDK#subdirectory=python"   # with the signing tools
```

## Calling the API

```python
from sonara_sdk import SonaraClient, SonaraAPIError

with SonaraClient("https://music.example.org", "snr_…") as sonara:
    for track in sonara.paginate("tracks"):
        print(track["title"])
    try:
        sonara.create_playlist("Road trip", ["<track id>"])
    except SonaraAPIError as error:
        print(error.status, error.code, error.fields)
```

Paths are relative to `/api/v1`. Use `get`, `post`, `put`, `patch` and `delete` for endpoints without a helper. Helpers for modules:

```python
sonara.start_scan(kind="incremental")  # library:scan
sonara.upload_to_inbox("Album/01 Song.flac", batch="Album")  # inbox:upload: the Inbox sorts it in
sonara.store_analysis(track_id, {"bpm": 121.5, "key": "A", "mode": "minor", "labels": ["ambient"]})  # analysis:write
sonara.analysis_results(track_id)  # every module's result, with conflicts
```

Inbox uploads replace mounting the inbox folder into a module: Sonara checks the file (an audio type the Inbox imports, at most 2 GB) and processes it like any file in the folder. Analysis results are kept per module and never replace Sonara's own analysis. An API key can only reach what its scopes allow; see [docs/DEVELOPERS.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/DEVELOPERS.md).

## Events

```python
from sonara_sdk import events, socket_events

for event in events("https://music.example.org", "snr_…", channels=["playback"]):  # server-sent events
    print(event["type"], event["payload"])

for event in socket_events("https://music.example.org", "snr_…", channels=["library"]):  # the WebSocket
    print(event["type"], event["payload"])
```

`socket_events()` subscribes, skips `hello`, `snapshot`, `ping` and `pong`, yields events and `resync` (fetch the state again), and reconnects with the last `seq`, honoring the delays in the server's `hello`. `SonaraSocket` is the connection itself (`connect()`, `subscribe()`, `receive()`, `ping()`, `close()`). A key needs any channel's scope to open the socket; each channel then needs its own. A module's service key receives the library events (`library:read`), its own downloads, and the playback and playlist events of people who share their activity with modules, each with their `user_id`.

## A module

```python
from sonara_sdk import Module, ui
from sonara_sdk.log import configure_logging

configure_logging()
module = Module("community.example.hello", manifest=MANIFEST)


@module.on("track.discovered")
def discovered(event):
    module.state.setdefault("seen", []).append(event.payload["track_id"])


@module.ui("/cards/status")
def status(request):
    return ui.page("Hello", ui.stats(("Tracks seen", str(len(module.state.get("seen", []))))))


module.serve(port=8080)
```

Sonara signs every request it sends. `Module.handle` refuses requests that are unsigned, older than five minutes or changed in transit. The signature covers the request path **with its query string** (`/sonara/v1/ui/slots/facts?album_id=…`), so if you plug `handle()` into another web framework, pass it the raw path including the query. The API key and configuration arrive on activation.

**The secret is shared before activation.** Activation is signed too, so a module started without a secret refuses it (401) and says why in its log: otherwise whoever reached the module first could take it over. Either set `SONARA_MODULE_SECRET` to the secret in the module's connection details in Sonara, or start the module with a secret of your own (`openssl rand -base64 32`) and enter the same value in Sonara (the "Module secret" field when registering, or `PUT /api/v1/modules/{id}/secret`). For local development only, `Module(..., insecure_activation=True)` or `SONARA_INSECURE_ACTIVATION=1` accepts the first activation unsigned. With `manifest=` set, `GET /manifest.json` serves the manifest, so an administrator can register the module by its address. [Listening Journal](https://github.com/Open-Sonara/Sonara-Modules/tree/main/listening-journal) in Sonara-Modules is a complete module with tests and a Dockerfile.

UI blocks: `heading`, `text`, `stats`, `list_` (with `item`), `table`, `tracks`, `badge`, `link`, `button`, `divider`, `chips`, `properties`, `progress`, `callout`, `albums`, `artists`, `input_` (a text field that runs a page action) and `columns` (two or three lists of blocks). See [User interface](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#user-interface).

Music video modules (provider capability `music_videos`) answer `get_music_videos`: `{track: {title, artists, album, duration_ms, isrc, musicbrainz_recording_id}, limit}` → `{videos: [{url, title, channel?, duration_ms?, official?, kind?, confidence?}]}`, with YouTube, Vimeo or Dailymotion addresses. Sonara scores them like its own matches and suggests them for review.

`Manifest.check()` checks `config_schema` like the server (keys, types, lengths, limits, unknown fields) and settings panels: with a `source`, the module's blocks for each person in Settings; without one, the module's settings form for administrators; never a component.

## Workflow triggers and actions (Sonara Flow)

A module can add its own steps to Sonara's workflows: **actions** workflows call, and **triggers** that start workflows. Declare them on the module, put `module.automation_manifest()` in the manifest's `automation` section, and ask for the permissions `automation:actions` and `automation:triggers`:

```python
from sonara_sdk import ActionError, ActionResult, Module
from sonara_sdk.automation import field, produced

module = Module("community.example.podcasts")
module.automation_trigger("new_episode", label="New episode", produces=[produced("title", "text", "Title")])


@module.automation_action(
    "tag",
    label="Tag the episode",
    fields=[field("tag", "Tag", required=True)],
    produces=[produced("tagged", "boolean", "Tagged")],
    dry_run=True,
    idempotent=True,
)
def tag(request):
    if request.dry_run:  # a test run: change nothing, say what you would do
        return ActionResult({"tagged": False}, would=f"Tag as {request.config['tag']}")
    if out_of_quota():
        raise ActionError("quota", "Out of quota for today.", retry=False)
    return {"tagged": True}  # the step's output: nodes.<id>.tagged


MANIFEST["automation"] = module.automation_manifest()
module.fire("new_episode", {"title": "Episode 12"})  # after activation
```

Sonara calls an action with a signed `POST /sonara/v1/automation/actions/<id>`: the handler gets `request.config` (expressions rendered, secrets decrypted) and `request.context` (`execution_id`, `workflow_id`, `node_id`, `step_id`, `attempt`, `test`, `dry_run`, `scope`, `user_id`). Return the outputs (a dict) or an `ActionResult`, or raise `ActionError(code, message, retry=…)`; answers stay under 256 KB and within the action's `timeout_ms` (default 10 s). **Declare `dry_run=True` only if the handler changes nothing when `request.dry_run` is set**: Sonara skips other actions in test runs, and the SDK never runs them in one. A condition is an action whose output holds a boolean, followed by an If node.

`module.fire()` (or `SonaraClient.fire_trigger()`) starts workflows with `trigger.module.<module id>.<trigger id>`. With `user_id=` the event is about one person: only their workflows receive it, and only when they share their activity with modules. When an action call causes the event, pass `execution_id=request.execution_id`, so Sonara's loop protection knows which run it came from. `Manifest.check()` checks the `automation` section like the server; `SonaraHarness.automation()` calls an action as Sonara does and `MockSonara` records fired triggers in `fired`. See [Automation](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#automation-sonara-flow).

## Slots and seek bar markers

A slot item puts content in one of the web app's places: Home, an album, artist or playlist page, track details, Now Playing, the player bar. Sonara asks for it with the place's context as a query parameter, which arrives in `request.query`:

```python
# "slots": [{"id": "pressings", "title": "Pressings", "slot": "album.header", "source": "/slots/pressings"}]
@module.ui("/slots/pressings")
def pressings(request):
    pressing = module.state.get("pressings", {}).get(request.query["album_id"], "Unknown")
    return ui.page(None, ui.properties(("Pressing", pressing)), ui.chips("Mono", ("Jazz", "/genres/jazz")))


# "seek_bar_markers": [{"id": "chapters", "title": "Chapters", "source": "/markers/chapters"}]
@module.ui("/markers/chapters")
def chapters(request):  # request.query["track_id"]: the track being played
    return ui.markers([ui.marker(61000, "Verse 2", "chapter")], [ui.range_(0, 4200, "Silence", "warning")])
```

Album and track slots need `library:read`, playlist slots `playlists:read`, and Now Playing slots and markers `playback:read` (Sonara only asks for those for people who share their listening with modules). `Manifest.check()` knows the slots and what each needs: see [Slots](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#slots).

## Custom components and static modules

Custom components are the module's own HTML, CSS and JavaScript, which Sonara shows in a sandbox. They need the `ui:custom_code` permission and an `assets` section listing every file with its SHA-256. `assets_from_folder` builds it, and refuses what Sonara would refuse: other file types, odd names, links out of the folder, more than 30 files, files over 2 MB or more than 5 MB together.

```python
from sonara_sdk.manifest import Manifest, assets_from_folder

manifest = Manifest.load("manifest.json")
manifest.assets = assets_from_folder("assets")  # Sonara downloads the files from the module
module = Module("community.example.bars", manifest=manifest.to_dict(), assets_dir="assets")
```

Without `base_url`, Sonara downloads each file once with a signed `GET /sonara/v1/assets/<path>`, and `Module(assets_dir=…)` answers with the file's bytes and content type. Unknown files, other types, paths that leave the folder and links out of it get 404. `serve()` and `handle_raw()` send these non-JSON answers; `handle()` stays JSON-only. Inside the component, the TypeScript SDK's bridge helper talks to Sonara: `sonara-sdk/component`, or `component.js` as a classic script.

A module that only changes the interface can be **static**: `runtime="static"`, no entrypoint and no service. Its files come from `assets_from_folder("assets", base_url="https://example.org/bars/v1.0.0/")`. `Manifest.check()` refuses static modules with events, a provider, settings, actions, settings panels, markers, `source` items or permissions other than `ui:custom_code`. It also checks components: `ui:custom_code`, `assets`, an `entry` among the asset files, known targets and capabilities. See [Custom components](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#custom-components).

## Testing

```python
from sonara_sdk.testing import SonaraHarness, MockSonara

harness = SonaraHarness(module, config={"greeting": "Hi"})  # shares a secret, then signs requests like Sonara does
assert harness.hook("track.discovered", {"track_id": "t1"})[0] == 200
page = harness.ui("/cards/status")
facts = harness.ui("/slots/pressings", query={"album_id": "a1"})  # the query is signed with the path
status, headers, body = harness.asset("index.html")  # a file of assets_dir, as Sonara downloads it

with MockSonara() as sonara:  # a real HTTP server on localhost
    sonara.tracks.append({"id": "t1", "title": "Song", "artists": [{"name": "A"}]})
    client = SonaraClient(sonara.url, sonara.api_key)
    sonara.emit("library.track_added", {"track_id": "t1"})  # to /api/v1/events and /api/v1/ws listeners
    sonara.drop_connections()  # test reconnecting (since replays what was missed)
```

`MockSonara` also answers library scans, Inbox uploads (`sonara.uploads`) and analysis results (`sonara.analysis`). Its event stream and WebSocket speak Sonara's protocol: `since` / `Last-Event-ID` replay of the last 200 events, `resync`, heartbeats, hello, snapshot, subscribe and ping; `sonara.channels` sets what the key may read.

## Publishing in a module directory

```bash
sonara-registry keygen registry-key.pem          # prints the public key for SONARA_OFFICIAL_/COMMUNITY_MODULES_PUBLIC_KEY
sonara-registry release manifest.json https://example.org/hello/1.0.0/manifest.json --key registry-key.pem
sonara-registry sign registry.json --key registry-key.pem
sonara-registry verify registry.json --public-key <base64 public key>
```

The index format is described in [docs/MODULES.md](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#community-module-directory).

## Development

```bash
cd python
python -m pytest            # tests
ruff check . && ruff format --check . && mypy src
```

MIT-licensed: use it in modules and tools under any license, open or closed.
