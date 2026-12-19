# Sonara SDK for Python

The Python SDK for [Sonara](https://github.com/Open-Sonara/Sonara). It covers three jobs:

- **Calling the API.** `SonaraClient` works with an API key or a module's service key. Errors come back typed, and rate-limited calls are retried.
- **Receiving events.** `events()` reads server-sent events, and `socket_events()` the WebSocket (standard library only). Both resume where they left off after a reconnect.
- **Writing modules.** `Module` handles signature checks, hooks, health, declarative UI pages, slots, seek bar markers, context actions, catalog provider and recognition operations, storage adapters, Sonara Blend and Sonara Insights extensions, the files of custom components, and a small HTTP server that needs nothing outside the standard library. Recognition modules granted `recognition:audio` read the clip Sonara sends with `request.audio()`.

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
sonara.set_version_types(track_id, [{"slug": "cover", "confidence": 0.9}])  # versions:write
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

## Storage adapters

A module can be a place where Sonara keeps media: Sonara lists, reads, writes, copies and deletes objects through it, and streams them to listeners through itself. WebDAV, SFTP and Azure Blob Storage are built this way in [Sonara-Modules](https://github.com/Open-Sonara/Sonara-Modules). Register a provider object, put `module.storage_manifest()` in the manifest's `storage` section, and ask for the `storage:adapter` permission and the `storage_integration` capability:

```python
from datetime import UTC, datetime
from pathlib import Path

from sonara_sdk import ListPage, Module, ObjectNotFound, StorageObject

module = Module("community.example.folder")


class Folder:
    """Objects as files under a folder (a minimal adapter: no paging, no error mapping beyond not found)."""

    def _path(self, config, key):
        return Path(config["root"]) / key  # the SDK has already refused keys with .., empty or absolute segments

    def _object(self, config, key):
        stat = self._path(config, key).stat()  # FileNotFoundError answers not_found
        return StorageObject(key, stat.st_size, datetime.fromtimestamp(stat.st_mtime, UTC), etag=str(stat.st_mtime_ns))

    def list(self, config, prefix, cursor, limit):
        root = Path(config["root"])
        keys = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
        return ListPage([self._object(config, k) for k in keys if k.startswith(prefix)][:limit], None)

    def head(self, config, key):
        return self._object(config, key)

    def read(self, config, key, start, end):  # end is inclusive
        with self._path(config, key).open("rb") as file:
            file.seek(start)
            left = end - start + 1
            while left > 0 and (chunk := file.read(min(left, 1 << 20))):
                left -= len(chunk)
                yield chunk

    def write(self, config, key, stream, size, sha256):  # the SDK verified size and SHA-256 already
        path = self._path(config, key)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as file:
            for chunk in stream:
                file.write(chunk)
        return self._object(config, key)

    def delete(self, config, key):
        self._path(config, key).unlink(missing_ok=True)


module.storage_provider(
    "folder",
    Folder(),
    name="Folder",
    config_schema={"root": {"type": "string", "title": "Folder", "required": True}},
    capabilities=["list", "head", "read", "range_read", "write", "delete"],
)
MANIFEST.update(
    capabilities=["storage_integration"], permissions=["storage:adapter"], storage=module.storage_manifest()
)
module.serve(port=8080)
```

What the SDK does for you:

- **Calls.** Sonara signs every storage call like any other request and sends the location's settings with each one (`config`, secrets included). It calls `POST /sonara/v1/storage/<key>/test|list|head|copy|delete|usage` with JSON, `POST …/read` for bytes and `PUT …/objects` for uploads. Keys are full object keys under the adapter's root: the location's prefix is already part of them. The SDK refuses keys with `..`, `.` or empty segments, a leading `/` or control characters.
- **Reads.** The SDK asks `head` for the size, answers `416` past the end, and calls `read(config, key, start, end)` with a concrete inclusive `end`. It answers `200`, or `206` with `Content-Range`, and streams what `read` yields (bytes, an iterable of bytes, or a file object). If `read` stops early, the connection is closed, so Sonara never takes a short answer for the whole object.
- **Uploads.** The upload's `X-Sonara-Storage-Request` header carries `base64url(JSON {config, key, size, sha256})`, and the signature covers `"<ts>.PUT.<path>.<that header>"` instead of the body. The SDK keeps the body in a temporary file (memory below 8 MiB) while hashing it, and calls `write` only when the size and SHA-256 match; otherwise it answers 400 and keeps nothing. `write` gets an `UploadStream`: a seekable file object that iterates in 1 MiB chunks, with `size` and `sha256`. Uploads larger than `max_object_mb` are refused with 413 before they are read. Keep enough free space in the temporary folder (`TMPDIR`) for the largest upload.
- **Errors.** Raise `ObjectNotFound` (404 `not_found`), `AccessDenied` (403 `access_denied`), `ProviderUnavailable` (503 `unavailable`), `ObjectArchived`, `PreconditionFailed`, `QuotaExceeded` or `NotSupported` from `sonara_sdk.storage`. `FileNotFoundError`, `PermissionError`, `TimeoutError` and `ConnectionError` map the same way. Answers are `{"error": code, "message": text}`, and every secret value of the configuration is replaced by `***` in messages and logs. An unknown provider key answers `unavailable`, never `not_found`, so Sonara never marks files missing because of a misconfigured module.
- **Optional parts.** `test(config, prefix)` returns a `TestResult(ok, detail, capabilities)`; without it the test lists one object. `copy`, `delete` and `usage` (a `Usage(used_bytes, object_count)`, or None when unknown) answer `not_supported` when missing. Declare `server_side_copy` only when `copy` runs inside the storage service; otherwise Sonara copies by reading and writing.
- **Other frameworks.** Storage calls stream, so use `module.handle_stream(method, path, headers, body)`: `body` is bytes, a file object or an iterable of chunks, and the answer's `body` is an iterable of chunks. `handle_raw()` works too, with whole bodies in memory.

`Manifest.check()` checks the `storage` section like the server: provider keys, names, `config_schema`, capabilities (every adapter needs `list`, `head` and `read`) and `max_object_mb`. `SonaraHarness.storage("folder")` calls an adapter as Sonara does (`test`, `list`, `list_all`, `head`, `read`, `write`, `copy`, `delete`, `usage`), and `sonara_sdk.testing.MemoryStorage` is an in-memory adapter to test against. See [Storage adapters](https://github.com/Open-Sonara/Sonara-Docs/blob/main/MODULES.md#storage-adapters) for the protocol.

## Version types

A module granted `versions:write` can add its own version types next to Sonara's (cover, nightcore, live…) and suggest version types for tracks. Declare the types in the manifest's `version_types`, and send suggestions with the module's service key:

```python
music_box = {"slug": "music_box", "name": "Music box", "category": "arrangement", "keywords": ["music box", "musicbox"]}
MANIFEST.update(permissions=["versions:write"], version_types=[music_box])

sonara = module.client()  # after activation
sonara.set_version_types(track_id, [{"slug": "music_box", "confidence": 0.92, "evidence": "Music box timbre"}])
sonara.clear_version_types(track_id)  # withdraw everything the module said about the track
```

- **Types.** Up to 20, each with a `slug` (2–32 lower-case letters, digits and `_`, starting with a letter), a `name` (up to 60 characters), an optional `description`, a `category` (`edit`, `performance`, `arrangement`, `derivative`, `release` or `other`, the default), `same_performance` and up to 20 `keywords`. Keywords are plain words or phrases (letters, digits, spaces and `' & + . -`, up to 60 characters) that detection finds as whole words in a title's decorations, never patterns. A slug Sonara already has isn't taken over: the module's type is skipped and the module log says so.
- **Active or not.** The types exist while the module is enabled, granted `versions:write` and declaring them. Switched off, the permission revoked, a type no longer declared, or the module removed without its data: the type stays with its assignments but is inactive (not offered, browsed, detected or assignable).
- **Suggestions.** `set_version_types()` sends up to 10 active types (the module's own or Sonara's), each with a confidence from 0 to 1, and replaces what the module said about the track before. Each one is kept as the module's source on the assignment: confirmed from Sonara's `type_auto_confirm` setting (0.8 by default), a suggestion below it. A person's decision always wins. `versions:write` is a module-only scope, so personal API keys can't use it.

`Manifest.check()` checks `version_types` like the server. `MockSonara` answers the suggestions endpoint: `active_version_types` limits the slugs it accepts, and `version_types` keeps what the module said about each track. The versions events modules can subscribe to are `track.alternative_imported`, `track.original_discovered`, `track.alternative_version_discovered`, `track.relationship_established` and `track.relationship_review_requested`.

## Sonara Blend extensions

A Blend is a shared playlist made from several people's taste (Sonara 1.14.0 and later). A module granted `blend:extend` can add to Blends: a compatibility score, a way of ranking a Blend's tracks, a rule that keeps tracks out, a way of counting votes, statistics cards, challenge questions, a cover, or a person's taste from somewhere Sonara doesn't see. Declare each extension with `@module.blend_extension`; the decorator answers Sonara's calls and `blend_manifest()` builds the manifest's `blend_extensions`:

```python
from sonara_sdk import BlendRequest, Module

module = Module("community.example.calm")
most = {"type": "number", "title": "Highest energy", "default": 0.5, "minimum": 0, "maximum": 1}


@module.blend_extension("calm_evening", kind="strategy", label="Calm evening", fields={"most": most})
def calm_evening(request: BlendRequest):
    scores = {}
    for recording in request.recordings:  # the tracks the playlist may be chosen from
        weights = recording["weights"]  # how much each person may like it, 0 to 1
        liked = sum(weights.values()) / max(1, len(weights))
        calm = recording["sound"].get("energy", 0.5) <= request.config["most"]
        scores[recording["ref"]] = round(liked * (1.0 if calm else 0.3), 3)
    return {"scores": scores}  # 0 to 1 for each recording ref


MANIFEST.update(minimum_sonara_version="1.14.0", permissions=["blend:extend"], blend_extensions=module.blend_manifest())
```

- **Kinds.** Each kind has one call, `POST /sonara/v1/blend/<key>/<operation>`, signed like every request: `compatibility` (`score`: `overall`, `categories`, `pairs`), `strategy` (`rank`: `scores`), `rule` (`filter`: `exclude`), `voting` (`decide`: `keep`), `statistics` (`cards`: up to 12 cards), `challenge` (`questions`: up to 20, each with 2 to 6 options) and `artwork` (`draw`: a square PNG of 256 to 2048 pixels, or return its bytes). Whoever may change a Blend's rules picks these per Blend and fills in `fields` (the request's `config`, defaults included; never secret). A Blend uses at most one compatibility, strategy, voting and artwork extension. A `taste_profile` (`profile`) is different: each person turns it on for themselves, its request is only `{"version": 1, "kind": "taste_profile"}`, the person's id is `request.user_id` (the `X-Sonara-User` header), and it has no `fields` (put its settings in a settings panel). It answers weighted `artists` and `genres` (by Sonara id, MusicBrainz id or name), `decades`, `languages` and `moods`.
- **What is sent.** Only participants who turned on "Modules" in their Blend choices, which is off by default. Compatibility also needs their "Compatibility" switch, statistics their "Statistics" switch, and challenges "Statistics" and "Attribution"; anonymous participants are never in a challenge. Guests can't turn "Modules" on, so they are never sent. No names, accounts or roles, no titles, no numbers of plays, and nothing about which Blend it is (its name, id or size); only its type and mode. Tastes are proportions from 0 to 1. People, recordings, artists and albums are references (`m1`, `r1`, `a1`, `b1`) that mean something in one request only: don't store them or link them across calls. Measured sound is rounded (tempo to 5 BPM, loudness to 2 dB, the rest to a tenth), and so is how sure Sonara is about each person's taste. `blend.SWITCHES`, `blend.PARTS` and `blend.TOP` say who and what each kind gets.
- **Answers.** Sonara waits `timeout_ms` (500 to 10,000, 5,000 by default), reads at most 300 KB of JSON (1 MB for a cover) and reads answers strictly: a number in quotes isn't a number, references must be the request's, and fields it doesn't know are ignored. When anything doesn't fit, or the module fails or is too slow, Sonara uses none of the answer: the Blend is made without the extension and shows that it didn't answer. `blend.answer_problems(request, answer)` tells you what Sonara would refuse, and the module logs it as a warning before sending the answer. Sonara puts in the names and titles an answer points at (`member`, `recording`) when somebody looks, as far as that person may see them, and draws covers again, keeping only the pixels.
- **Rules.** Up to 16 extensions, each with a `key` (2–32 lower-case letters, digits and `_`, starting with a letter), a `kind`, a `label` (up to 60 characters), an optional `description` (up to 300) and up to 10 `fields` (`string`, `integer`, `number` or `boolean`). The section needs `blend:extend` and the other way round, and static modules can't have it. `Manifest.check()` checks it like the server.

`sonara_sdk.blend` has `TypedDict`s for every kind's request and answer, and `blend.sample_request(kind)` builds a request with made-up references to test with. `SonaraHarness.blend(key)` calls an extension as Sonara does and checks its answer.

## Sonara Insights extensions

Sonara Insights is Sonara's statistics, dashboards, reports and files (Sonara 1.15.0 and later). A module granted `insights:extend` can add to it: a number per day, a way of sorting the library's recordings, a part of a dashboard, a part of a report, what a storage provider charged, or a format for the files people make. Declare each extension with `@module.insights_extension`; the decorator answers Sonara's calls and `insights_manifest()` builds the manifest's `insights_extensions`:

```python
from sonara_sdk import InsightsRequest, Module

module = Module("community.example.mood")
usual = {"type": "integer", "title": "Minutes on a usual day", "default": 60, "minimum": 1}


@module.insights_extension(
    "mood",
    kind="metric",
    scope="personal",
    label="Mood",
    unit="score",
    combine="average",
    inputs=["listening_days"],
    fields={"usual": usual},
)
def mood(request: InsightsRequest):
    usual_ms = request.config["usual"] * 60_000
    days = request.inputs.get("listening_days", [])  # not there when the person keeps it to themselves
    return {"values": [{"day": d["day"], "value": round(min(100, 100 * d["listened_ms"] / usual_ms))} for d in days]}


MANIFEST.update(
    minimum_sonara_version="1.15.0",
    permissions=["insights:extend", "statistics:read"],
    insights_extensions=module.insights_manifest(),
)
```

- **Kinds.** Each kind has one call, `POST /sonara/v1/insights/<key>/<operation>`, signed like every request: `metric` (`values`: `values`, a number per day, in one of Sonara's units, with a `currency` for money), `dimension` (`labels`: up to 50 `values` with an `id` and a `label`, and `labels` by recording, one each, or up to 5 with `multiple`), `widget` (`content`: up to 6 `blocks`, 2 of them charts), `report` (`document`: up to 40 `blocks`, 12 of them charts), `billing` (`charges`: what each provider charged for some days, shown beside Sonara's own estimates and never added to them) and `export` (`file`: a file's `text` or `base64`, or return its text or bytes). Blocks are `ui`'s, without links, buttons or track ids, and `insights.chart()` makes a chart.
- **Scope.** A `metric`, `widget` or `report` is `personal` (about one person, whose id is `request.user_id`, from the `X-Sonara-User` header) or about the `server` (`library_totals` is its only input, and only holders of its `permission`, `system.manage` by default, see it). An `export` is asked for one person too. `fields` is a form each person fills in (the request's `config`, defaults included; never secret), so only personal extensions and file formats have one. Settings of the whole server belong in `config_schema`.
- **What is sent, and what isn't.** Nothing about a person until they turn this one extension on for themselves, and then only those of its `inputs` they tick: `listening_days` (plays and listening time per day), `top_artists` (at most 100), `top_tracks` (200) and `top_genres` (50), without what their library restrictions hide. Inputs they keep to themselves are in `withheld`, so the extension has to work without them (`request.withheld`). A file format gets the table the person exports, as they see it, with the names of music in it; a table that names other people is never sent. Labels are asked for with the titles and artists of the library's recordings, never with who played them. Charges are asked for with your storage providers' ids and kinds, not with addresses, buckets or keys. Never sent: single plays, the times of plays, and anybody's name or account. When somebody turns an extension off, Sonara deletes what the module said about them, and the module isn't told: keep nothing you were sent.
- **When.** From Sonara's background jobs only, never while somebody waits. Sonara keeps the answers. It asks for a metric and for charges again every `refresh_hours` (1 to 720, 24 by default): a metric for `first_days` the first time (365 by default) and for the last 35 days afterwards, charges for 400 days. It asks for a widget or report when somebody opens one whose answer is older than that, and for the labels of new recordings within an hour, at most 200 in a call, and for all of them again every `refresh_hours`.
- **Answers.** Sonara waits `timeout_ms` (500 to 10,000, 5,000 by default) and reads at most 300 KB of JSON (1 MB for a file, which may have 700,000 bytes). When anything doesn't fit, or the module fails or is too slow, Sonara uses none of the answer: what it knew before stays, with a note, and it waits longer before each new try. Leave a day out, or make its value `None`, when you don't know it; Sonara never shows it as 0. `insights.answer_problems(request, answer, spec)` tells you what Sonara would refuse, and the module logs it as a warning before sending the answer.
- **Rules.** Up to 16 extensions, each with a `key` (2–32 lower-case letters, digits and `_`, starting with a letter), a `kind`, a `label` (up to 60 characters), an optional `description` (up to 300) and up to 10 `fields`. The section needs `insights:extend` and the other way round, `minimum_sonara_version` 1.15.0, `statistics:read` for what it asks about people, and `library:read` for `library_totals` and for a `dimension`. Static modules can't have it. `Manifest.check()` checks it like the server.

`sonara_sdk.insights` has `TypedDict`s for every kind's request and answer, and `insights.sample_request(kind)` builds a made-up request to test with. `SonaraHarness.insights(key)` calls an extension as Sonara does and checks its answer; call it once more with `withheld=[…]` to see what people get who keep an input.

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
result = harness.blend("calm_evening")  # a Blend extension, with a made-up request of its kind and its fields' defaults
assert result.status == 200 and result.problems == []  # what Sonara would refuse in the answer
mood = harness.insights("mood", withheld=["listening_days"])  # an Insights extension, when a person keeps an input
assert mood.problems == []

with MockSonara() as sonara:  # a real HTTP server on localhost
    sonara.tracks.append({"id": "t1", "title": "Song", "artists": [{"name": "A"}]})
    client = SonaraClient(sonara.url, sonara.api_key)
    sonara.emit("library.track_added", {"track_id": "t1"})  # to /api/v1/events and /api/v1/ws listeners
    sonara.drop_connections()  # test reconnecting (since replays what was missed)
```

`harness.blend(key, request=None, config=…, user_id=…)` takes `blend.sample_request()`'s options (`participants`, `recordings`, `length`, `count`, `size`, `colors`…); a `taste_profile` is asked about `"u1"` unless you pass `user_id`. `harness.insights(key, request=None, config=…, withheld=…, user_id=…)` takes `insights.sample_request()`'s options (`days`, `last`, `recordings`, `providers`, `rows`) and asks personal extensions and file formats about `"u1"` too. `solid_png(size, color)` makes a PNG to test covers with. `MockSonara` also answers library scans, Inbox uploads (`sonara.uploads`), analysis results (`sonara.analysis`) and version type suggestions (`sonara.version_types`). Its event stream and WebSocket speak Sonara's protocol: `since` / `Last-Event-ID` replay of the last 200 events, `resync`, heartbeats, hello, snapshot, subscribe and ping; `sonara.channels` sets what the key may read.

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
