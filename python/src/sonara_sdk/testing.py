"""Testing utilities: call a module as Sonara would, and a mock Sonara server for module code that uses the API.

from sonara_sdk.testing import SonaraHarness, MockSonara

harness = SonaraHarness(module)            # shares a secret with the module and activates it (signed)
harness.hook("track.discovered", {"track_id": "t1"})
page = harness.ui("/cards/status")
facts = harness.ui("/slots/facts", query={"album_id": "a1"})   # slot and marker requests carry their context
status, headers, data = harness.asset("index.html")           # a file of Module(assets_dir=…)
answer = harness.automation("tag", {"tag": "news"}, dry_run=True)   # a workflow action, as Sonara Flow calls it
disk = harness.storage("disk")                                 # a storage adapter, as Sonara calls it
status, page = disk.list({"root": "/music"}, prefix="Albums/")
status, headers, data = disk.read({"root": "/music"}, "Albums/a.flac", start=0, end=1023)
status, written = disk.write({"root": "/music"}, "Albums/b.flac", b"...")   # signed PUT with size and SHA-256
module.storage_provider("memory", MemoryStorage(), name="Memory")  # an in-memory adapter for tests
result = harness.blend("calm_evening")                         # a Blend extension, with a made-up request
assert result.status == 200 and not result.problems, result.problems   # Sonara would use the answer
result = harness.insights("mood", withheld=["listening_days"])  # an Insights extension, when a person keeps an input

with MockSonara() as sonara:               # a real HTTP server on localhost
    sonara.tracks.append({"id": "t1", "title": "Song", "artists": [{"name": "A"}]})
    client = SonaraClient(sonara.url, sonara.api_key)
    sonara.emit("library.track_added", {"track_id": "t1"})   # to /api/v1/events (SSE) and /api/v1/ws listeners
    sonara.triggers = {"new_episode"}                        # workflow triggers the module may fire
    module.fire("new_episode", {"title": "Ep. 1"})           # recorded in sonara.fired
"""

from __future__ import annotations

import builtins
import contextlib
import hashlib
import json
import secrets
import socket
import threading
import time
import uuid
import zlib
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Self
from urllib.parse import parse_qs, urlencode

from sonara_sdk import blend as blends
from sonara_sdk import insights as insights_
from sonara_sdk import storage as store
from sonara_sdk.module import PREFIX, Module, sign
from sonara_sdk.socket import CLOSE, PING, PONG, TEXT, FrameReader, MessageAssembler, accept_key, encode_frame

CHANNELS = ("playback", "library", "playlist", "download", "workspace", "collection", "quality", "watch", "migration",
            "vault", "timemachine", "blend", "insights")  # fmt: skip
# Channels only a signed-in session reads: like Sonara, an API key never reaches them (Sonara Migration's events).
SESSION_CHANNELS = ("migration", "vault", "timemachine", "blend", "insights")
REPLAY = 200  # like Sonara: the last 200 events can be replayed


class SonaraHarness:
    """Signs requests and sends them straight to :meth:`Module.handle` (no network).

    Like an administrator, it shares a secret with the module before activating it: the module's own secret when
    it has one (``SONARA_MODULE_SECRET``), else a random one it gives the module. The activation is signed.
    """

    def __init__(self, module: Module, *, config: dict[str, Any] | None = None) -> None:
        self.module = module
        if module.secret is None:
            module.secret = secrets.token_urlsafe(24)  # pre-shared, as an administrator would
        self.secret = module.secret
        self.api_key = "snr_test_" + secrets.token_urlsafe(16)
        status, _ = self.call("POST", "/activate", {"module_id": module.id, "secret": self.secret, "api_key": self.api_key,
                                                   "api_url": "http://sonara.test/api/v1", "config": config or {},
                                                   "granted": [], "scopes": []})  # fmt: skip
        assert status == 200, "activation failed"

    def call(self, method: str, route: str, body: dict[str, Any] | None = None, *, signed: bool = True,
             user_id: str | None = None, query: dict[str, str] | None = None) -> tuple[int, dict[str, Any]]:  # fmt: skip
        path, headers, raw = self._signed(method, route, body, signed=signed, user_id=user_id, query=query)
        return self.module.handle(method, path, headers, raw)

    def _signed(self, method: str, route: str, body: dict[str, Any] | None, *, signed: bool = True,
                user_id: str | None = None, query: dict[str, str] | None = None) -> tuple[str, dict[str, str], bytes]:  # fmt: skip
        """The path (query string included), headers and body of a request as Sonara sends it."""
        path = PREFIX + route + ("?" + urlencode(query) if query else "")
        raw = json.dumps(body).encode() if body is not None else b""
        timestamp = str(int(time.time()))
        headers = {"X-Sonara-Module": self.module.id, "X-Sonara-Timestamp": timestamp}
        if signed:
            headers["X-Sonara-Signature"] = sign(self.secret, timestamp, method, path, raw)
        if user_id:
            headers["X-Sonara-User"] = user_id
        return path, headers, raw

    def hook(
        self, event_type: str, payload: dict[str, Any], *, user_id: str | None = None
    ) -> tuple[int, dict[str, Any]]:
        return self.call("POST", "/hooks", {"id": uuid.uuid4().hex, "type": event_type, "version": 1,
                                            "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ"), "user_id": user_id, "payload": payload})  # fmt: skip

    def ui(self, source: str, *, user_id: str | None = None, query: dict[str, str] | None = None) -> dict[str, Any]:
        """A page, card, slot (``query={"album_id": …}``) or markers answer (``query={"track_id": …}``)."""
        status, data = self.call("GET", "/ui" + source, user_id=user_id, query=query)
        assert status == 200, data
        return data

    def asset(self, path: str) -> tuple[int, dict[str, str], bytes]:
        """``GET /sonara/v1/assets/<path>`` as Sonara downloads component files: ``(status, headers, bytes)``."""
        full, headers, raw = self._signed("GET", "/assets/" + path, None)
        return self.module.handle_raw("GET", full, headers, raw)

    def action(self, name: str, target_type: str | None = None, target_ids: list[str] | None = None,
               value: str | None = None) -> dict[str, Any]:  # fmt: skip
        status, data = self.call("POST", f"/actions/{name}", {"action": name, "kind": "context_action", "user_id": "u1",
                                                              "target_type": target_type, "target_ids": target_ids or [],
                                                              "value": value})  # fmt: skip
        assert status == 200, data
        return data

    def health(self) -> dict[str, Any]:
        return self.call("GET", "/health")[1]

    def storage(self, key: str) -> StorageHarness:
        """Call the storage adapter registered as ``key`` the way Sonara does (signed, through
        :meth:`Module.handle_stream`)."""
        return StorageHarness(self, key)

    def blend(self, key: str, request: dict[str, Any] | None = None, *, config: dict[str, Any] | None = None,
              user_id: str | None = None, **sample: Any) -> BlendResult:  # fmt: skip
        """Call the Blend extension registered as ``key`` as Sonara does (``POST /sonara/v1/blend/<key>/<operation>``)
        and check its answer like Sonara (:func:`sonara_sdk.blend.answer_problems`). Without ``request``, a made-up one
        of the extension's kind (:func:`sonara_sdk.blend.sample_request`; ``sample`` passes ``participants``,
        ``recordings``, ``mode``…) with ``config``: the fields' defaults, then what is given. A ``taste_profile`` is
        asked about ``user_id`` (``u1`` by default), as Sonara sends the person's id."""
        spec = next((s for s in self.module.blend_manifest() if s["key"] == key), None)
        if spec is None:
            raise KeyError(f"no Blend extension {key!r} is registered")
        kind = spec["kind"]
        if request is None:
            given = {
                name: f["default"] for name, f in (spec.get("fields") or {}).items() if f.get("default") is not None
            }
            request = blends.sample_request(kind, config={**given, **(config or {})}, **sample)
        if kind == blends.PERSONAL and user_id is None:
            user_id = "u1"
        status, body = self.call("POST", blends.PATH.format(key=key, operation=blends.KINDS[kind]), request,
                                 user_id=user_id)  # fmt: skip
        problems = blends.answer_problems(request, body) if status == 200 else [f"HTTP {status}: {body}"]
        return BlendResult(status, body, request, problems)

    def insights(self, key: str, request: dict[str, Any] | None = None, *, config: dict[str, Any] | None = None,
                 withheld: Sequence[str] = (), user_id: str | None = None, **sample: Any) -> InsightsResult:  # fmt: skip
        """Call the Insights extension registered as ``key`` as Sonara does
        (``POST /sonara/v1/insights/<key>/<operation>``) and check its answer like Sonara
        (:func:`sonara_sdk.insights.answer_problems`). Without ``request``, a made-up one of the extension's kind with the
        inputs it asks for (:func:`sonara_sdk.insights.sample_request`; ``sample`` passes ``days``, ``last``,
        ``recordings``, ``providers`` or ``rows``), but not those in ``withheld`` (a person may keep any of them, so try
        that too), with ``config``: the fields' defaults, then what is given. A personal extension and an ``export`` are
        asked for ``user_id`` (``u1`` by default), as Sonara sends the person's id."""
        spec = next((s for s in self.module.insights_manifest() if s["key"] == key), None)
        if spec is None:
            raise KeyError(f"no Insights extension {key!r} is registered")
        kind, scope = spec["kind"], spec.get("scope")
        if request is None:
            given = {
                name: f["default"] for name, f in (spec.get("fields") or {}).items() if f.get("default") is not None
            }
            request = insights_.sample_request(kind, scope=scope, inputs=spec.get("inputs", ()), withheld=withheld,
                                               config={**given, **(config or {})}, **sample)  # fmt: skip
        if user_id is None and (scope == "personal" or kind == "export"):
            user_id = "u1"
        status, body = self.call("POST", insights_.PATH.format(key=key, operation=insights_.KINDS[kind]), request,
                                 user_id=user_id)  # fmt: skip
        problems = insights_.answer_problems(request, body, spec) if status == 200 else [f"HTTP {status}: {body}"]
        return InsightsResult(status, body, request, problems)

    def automation(self, action: str, config: dict[str, Any] | None = None, *, dry_run: bool = False,
                   test: bool | None = None, user_id: str | None = "u1", scope: str = "personal",
                   execution_id: str | None = None, attempt: int = 1) -> dict[str, Any]:  # fmt: skip
        """Call a workflow action as Sonara Flow does (``POST /sonara/v1/automation/actions/<action>``): the answer,
        ``{outputs, would?}`` or ``{error: {code, message, retry}}``. A dry run is a test run."""
        context = {"execution_id": execution_id or uuid.uuid4().hex, "workflow_id": "w1", "node_id": "n1",
                   "step_id": uuid.uuid4().hex, "attempt": attempt, "test": dry_run if test is None else test,
                   "dry_run": dry_run, "scope": scope, "user_id": user_id}  # fmt: skip
        status, data = self.call("POST", f"/automation/actions/{action}", {"action": action, "config": config or {},
                                                                            "context": context}, user_id=user_id)  # fmt: skip
        assert status in (200, 404), data
        return data


@dataclass
class BlendResult:
    """A Blend extension's answer to one call (``status``, ``body``), the request it got, and what Sonara would refuse
    in the answer (``problems``; empty: Sonara would use it)."""

    status: int
    body: dict[str, Any]
    request: dict[str, Any]
    problems: list[str] = field(default_factory=list)


@dataclass
class InsightsResult:
    """An Insights extension's answer to one call (``status``, ``body``), the request it got, and what Sonara would
    refuse in the answer (``problems``; empty: Sonara would use it)."""

    status: int
    body: dict[str, Any]
    request: dict[str, Any]
    problems: list[str] = field(default_factory=list)


class StorageHarness:
    """Signed storage calls to one adapter: the JSON calls answer ``(status, json)``, :meth:`read`
    ``(status, headers, bytes)``. ``timestamp`` and ``secret`` override the signature (to test refusals)."""

    def __init__(self, harness: SonaraHarness, key: str) -> None:
        self.harness, self.key = harness, key

    def path(self, operation: str) -> str:
        return PREFIX + store.PATH.format(key=self.key, operation=operation)

    def _headers(self, method: str, path: str, signed: bytes, timestamp: str | None,
                 secret: str | None) -> dict[str, str]:  # fmt: skip
        ts = timestamp or str(int(time.time()))
        return {"X-Sonara-Module": self.harness.module.id, "X-Sonara-Timestamp": ts,
                "X-Sonara-Signature": sign(secret or self.harness.secret, ts, method, path, signed)}  # fmt: skip

    def call(self, operation: str, body: dict[str, Any], *, timestamp: str | None = None,
             secret: str | None = None) -> store.Response:  # fmt: skip
        """A JSON call (``test``, ``list``, ``head``, ``copy``, ``delete``, ``usage`` or ``read``)."""
        path, raw = self.path(operation), json.dumps(body).encode()
        return self.harness.module.handle_stream("POST", path, self._headers("POST", path, raw, timestamp, secret), raw)

    def _json(self, operation: str, body: dict[str, Any], **signature: Any) -> tuple[int, dict[str, Any]]:
        answer = self.call(operation, body, **signature)
        return answer.status, json.loads(answer.read() or b"{}")

    def test(self, config: dict[str, Any], prefix: str = "", **signature: Any) -> tuple[int, dict[str, Any]]:
        return self._json("test", {"config": config, "prefix": prefix}, **signature)

    def list(self, config: dict[str, Any], prefix: str = "", cursor: str | None = None, limit: int = 1000,
             **signature: Any) -> tuple[int, dict[str, Any]]:  # fmt: skip
        return self._json("list", {"config": config, "prefix": prefix, "cursor": cursor, "limit": limit}, **signature)

    def list_all(self, config: dict[str, Any], prefix: str = "", limit: int = 1000) -> builtins.list[dict[str, Any]]:
        """Every object under ``prefix``, page by page (asserts each page answers 200)."""
        objects, cursor = [], None
        while True:
            status, page = self.list(config, prefix, cursor, limit)
            assert status == 200, page
            objects += page["objects"]
            cursor = page["cursor"]
            if not cursor:
                return objects

    def head(self, config: dict[str, Any], key: str, **signature: Any) -> tuple[int, dict[str, Any]]:
        return self._json("head", {"config": config, "key": key}, **signature)

    def read(self, config: dict[str, Any], key: str, start: int = 0, end: int | None = None,
             **signature: Any) -> tuple[int, dict[str, str], bytes]:  # fmt: skip
        answer = self.call("read", {"config": config, "key": key, "start": start, "end": end}, **signature)
        return answer.status, answer.headers, answer.read()

    def write(self, config: dict[str, Any], key: str, data: bytes | builtins.list[bytes], *, sha256: str | None = None,
              size: int | None = None, timestamp: str | None = None, secret: str | None = None,
              headers: dict[str, str] | None = None) -> tuple[int, dict[str, Any]]:  # fmt: skip
        """``PUT …/objects`` with ``data`` (bytes, or a list of chunks); ``sha256`` and ``size`` default to the
        data's own, so pass others to test a mismatch."""
        chunks = [data] if isinstance(data, bytes) else list(data)
        whole = b"".join(chunks)
        value = store.request_header(config, key, len(whole) if size is None else size,
                                     sha256 or hashlib.sha256(whole).hexdigest())  # fmt: skip
        path = self.path("objects")
        sent = self._headers("PUT", path, value.encode(), timestamp, secret)
        sent[store.REQUEST_HEADER] = value
        sent.update(headers or {})
        answer = self.harness.module.handle_stream("PUT", path, sent, iter(chunks))
        return answer.status, json.loads(answer.read() or b"{}")

    def copy(self, config: dict[str, Any], source_key: str, dest_key: str,
             **signature: Any) -> tuple[int, dict[str, Any]]:  # fmt: skip
        return self._json("copy", {"config": config, "source_key": source_key, "dest_key": dest_key}, **signature)

    def delete(self, config: dict[str, Any], key: str, **signature: Any) -> tuple[int, dict[str, Any]]:
        return self._json("delete", {"config": config, "key": key}, **signature)

    def usage(self, config: dict[str, Any], **signature: Any) -> tuple[int, dict[str, Any]]:
        return self._json("usage", {"config": config}, **signature)


class MemoryStorage:
    """An in-memory storage adapter, for tests and as a reference: sorted listing with the last key as the cursor,
    ranged reads in 64 KiB chunks, copies and deletes. ``fail`` (a StorageError) is raised by every call while set;
    ``calls`` records ``(operation, key)``."""

    def __init__(self, objects: dict[str, bytes] | None = None) -> None:
        self.objects: dict[str, tuple[bytes, datetime]] = {}
        self.calls: list[tuple[str, str]] = []
        self.fail: Exception | None = None
        for key, data in (objects or {}).items():
            self.objects[key] = (data, datetime.now(UTC))

    def _call(self, operation: str, key: str = "") -> None:
        self.calls.append((operation, key))
        if self.fail is not None:
            raise self.fail

    def _info(self, key: str) -> store.StorageObject:
        if key not in self.objects:
            raise store.ObjectNotFound(f"{key} doesn't exist.")
        data, modified = self.objects[key]
        return store.StorageObject(key=key, size=len(data), last_modified=modified,
                                   etag=hashlib.md5(data, usedforsecurity=False).hexdigest())  # fmt: skip

    def test(self, config: dict[str, Any], prefix: str) -> store.TestResult:
        self._call("test", prefix)
        return store.TestResult(ok=True, detail="In memory.", capabilities={"write": True, "usage": True})

    def list(self, config: dict[str, Any], prefix: str, cursor: str | None, limit: int) -> store.ListPage:
        self._call("list", prefix)
        keys = sorted(k for k in self.objects if k.startswith(prefix) and (cursor is None or k > cursor))
        page = keys[:limit]
        return store.ListPage([self._info(k) for k in page], page[-1] if len(keys) > limit else None)

    def head(self, config: dict[str, Any], key: str) -> store.StorageObject:
        self._call("head", key)
        return self._info(key)

    def read(self, config: dict[str, Any], key: str, start: int, end: int) -> Any:
        self._call("read", key)
        data = self.objects[key][0] if key in self.objects else None
        if data is None:
            raise store.ObjectNotFound(f"{key} doesn't exist.")
        for offset in range(start, end + 1, 65536):
            yield data[offset : min(offset + 65536, end + 1)]

    def write(self, config: dict[str, Any], key: str, stream: store.UploadStream, size: int,
              sha256: str) -> store.StorageObject:  # fmt: skip
        self._call("write", key)
        self.objects[key] = (stream.read(), datetime.now(UTC))
        return self._info(key)

    def copy(self, config: dict[str, Any], source_key: str, dest_key: str) -> store.StorageObject:
        self._call("copy", source_key)
        self.objects[dest_key] = (self._data(source_key), datetime.now(UTC))
        return self._info(dest_key)

    def delete(self, config: dict[str, Any], key: str) -> None:
        self._call("delete", key)
        self.objects.pop(key, None)

    def usage(self, config: dict[str, Any]) -> store.Usage:
        self._call("usage")
        return store.Usage(sum(len(d) for d, _ in self.objects.values()), len(self.objects))

    def _data(self, key: str) -> bytes:
        if key not in self.objects:
            raise store.ObjectNotFound(f"{key} doesn't exist.")
        return self.objects[key][0]


def solid_png(size: int = 256, color: str = "#1d4ed8") -> bytes:
    """A square PNG of one color (``#rrggbb``), for testing covers (``artwork`` extensions) without an image library."""
    rgb = bytes.fromhex(color.removeprefix("#"))
    raw = b"".join(b"\x00" + rgb * size for _ in range(size))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")

    header = size.to_bytes(4, "big") * 2 + bytes((8, 2, 0, 0, 0))  # 8 bits, RGB
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def _error(status: int, code: str, message: str) -> tuple[int, dict[str, Any]]:
    return status, {"error": {"code": code, "message": message}}


def _channel(event: dict[str, Any]) -> str:
    return str(event.get("type", "")).split(".", 1)[0]


class MockSonara:
    """A small in-memory Sonara API on localhost: tracks, search, playlists, now playing, library scans, Inbox
    uploads, module analysis results and version type suggestions, workflow triggers, and real-time events.
    ``active_version_types`` limits the slugs a module may suggest (None: any); ``version_types`` keeps what it
    suggested per track.

    :meth:`emit` records an event (``{id, type, version, ts, seq, session_id, payload}``) and sends it to every
    listener of its channel: ``GET /api/v1/events`` (server-sent events, with ``since`` / ``Last-Event-ID``
    replay) and the WebSocket ``/api/v1/ws`` (hello, snapshot, subscribe with ``since``, ping, events), both as
    Sonara speaks them. ``channels`` are the channels the key may read: every channel but ``SESSION_CHANNELS``, which
    API keys never reach (add ``migration`` to act as a signed-in session); :meth:`drop_connections` cuts every live
    connection (to test reconnecting).
    """

    def __init__(self, api_key: str = "snr_mock_key", *, heartbeat_s: float = 25.0, reconnect_ms: int = 1000) -> None:
        self.api_key = api_key
        self.heartbeat_s = heartbeat_s
        self.reconnect_ms = reconnect_ms
        self.channels: set[str] = set(CHANNELS) - set(SESSION_CHANNELS)
        self.tracks: list[dict[str, Any]] = []
        self.playlists: dict[str, dict[str, Any]] = {}
        self.now_playing: dict[str, Any] = {
            "playing": False,
            "status": "stopped",
            "track": None,
            "playback": None,
            "device": None,
        }
        self.events: list[dict[str, Any]] = []  # every event emitted (replay uses the last 200)
        self.scans: list[dict[str, Any]] = []
        self.uploads: list[dict[str, Any]] = []  # {filename, batch, complete, data}
        self.analysis: dict[str, dict[str, Any]] = {}  # track id -> values the module stored
        # Recording versions: the active version types the module may suggest (None: any) and what it suggested
        self.active_version_types: set[str] | None = None
        self.version_types: dict[str, list[dict[str, Any]]] = {}  # track id -> [{slug, confidence, evidence}]
        # Sonara Flow: the triggers the module may fire (None: any) and the events it fired, as received
        self.triggers: set[str] | None = None
        self.fired: list[dict[str, Any]] = []
        self.subscriptions: list[dict[str, Any]] = []  # WebSocket subscribe messages, as received
        self.requests: list[tuple[str, str]] = []
        self._seq = 0
        self._cond = threading.Condition()
        self._generation = 0  # bumped by drop_connections()
        self._closing = False
        self._server: ThreadingHTTPServer | None = None

    @property
    def url(self) -> str:
        assert self._server is not None
        return f"http://127.0.0.1:{self._server.server_address[1]}"

    # --- events ----------------------------------------------------------------------------------------------
    def emit(
        self, event_type: str, payload: dict[str, Any] | None = None, *, user_id: str | None = None
    ) -> dict[str, Any]:
        """Record an event and send it to the listeners of its channel (the part of the type before the first dot).
        With ``user_id`` it is a copy of someone's event as a module receives it (``payload.user_id``)."""
        body = dict(payload or {})
        if user_id is not None:
            body["user_id"] = user_id
        with self._cond:
            self._seq += 1
            event = {"id": uuid.uuid4().hex, "type": event_type, "version": 1, "ts": datetime.now(UTC).isoformat(),
                     "seq": self._seq, "session_id": None, "payload": body}  # fmt: skip
            self.events.append(event)
            self._cond.notify_all()
        return event

    def drop_connections(self) -> None:
        """Cut every open event stream and WebSocket, as a restart or a network failure would."""
        with self._cond:
            self._generation += 1
            self._cond.notify_all()

    def _since(self, since: int, channels: set[str]) -> tuple[list[dict[str, Any]], bool]:
        """(events after ``since`` in these channels, complete?) — incomplete when older ones were dropped."""
        kept = self.events[-REPLAY:]
        complete = not kept or kept[0]["seq"] <= since + 1 or since >= self._seq
        return [e for e in kept if e["seq"] > since and _channel(e) in channels], complete

    # --- the server ------------------------------------------------------------------------------------------
    def __enter__(self) -> Self:
        mock = self

        class _Handler(BaseHTTPRequestHandler):
            def _reply(self, status: int, data: Any) -> None:
                raw = json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _do(self) -> None:
                path, _, query = self.path.partition("?")
                mock.requests.append((self.command, path))
                if self.headers.get("Authorization") != f"Bearer {mock.api_key}":
                    self._reply(*_error(401, "unauthenticated", "Not signed in."))
                    return
                route = path.removeprefix("/api/v1")
                if self.command == "GET" and route == "/ws" and self.headers.get("Upgrade", "").lower() == "websocket":
                    mock._websocket(self)
                    return
                if self.command == "GET" and route == "/events":
                    mock._event_stream(self, query)
                    return
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                content_type = self.headers.get("Content-Type") or ""
                if content_type.startswith("multipart/form-data"):
                    body: Any = _form(content_type, raw)
                else:
                    body = json.loads(raw) if raw else {}
                status, data = mock.route(self.command, route, query, body)
                if status == 204:
                    self.send_response(204)
                    self.end_headers()
                    return
                self._reply(status, data)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _do

            def log_message(self, format: str, *args: Any) -> None:
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_: object) -> None:
        with self._cond:
            self._closing = True
            self._cond.notify_all()
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()

    def _allowed(self, wanted: set[str]) -> set[str]:
        return wanted & self.channels

    def _event_stream(self, handler: BaseHTTPRequestHandler, query: str) -> None:
        """``GET /api/v1/events``: server-sent events, as Sonara sends them."""
        params = parse_qs(query)
        wanted = {c.strip() for c in (params.get("channels") or ["playback"])[0].split(",") if c.strip()}
        granted = self._allowed(wanted)
        if not granted:
            status, data = _error(403, "forbidden", "None of these channels are available to you.")
            raw = json.dumps(data).encode()
            handler.send_response(status)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("Content-Length", str(len(raw)))
            handler.end_headers()
            handler.wfile.write(raw)
            return
        since_raw = (params.get("since") or [""])[0] or handler.headers.get("Last-Event-ID")
        since = int(since_raw) if since_raw and since_raw.isdigit() else None
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream")
        handler.send_header("Cache-Control", "no-store")
        handler.end_headers()

        def frame(event: dict[str, Any]) -> bytes:
            return f"id: {event['seq']}\nevent: {event['type']}\ndata: {json.dumps(event)}\n\n".encode()

        try:
            handler.wfile.write(b"retry: 5000\n\n")
            with self._cond:
                generation, position = self._generation, len(self.events)
                missed, complete = self._since(since, granted) if since is not None else ([], True)
                seq = self._seq
            if not complete:
                handler.wfile.write(f"event: resync\ndata: {json.dumps({'seq': seq})}\n\n".encode())
            for event in missed:
                handler.wfile.write(frame(event))
            handler.wfile.flush()
            while True:
                with self._cond:
                    self._cond.wait_for(lambda seen=position: self._closing or self._generation != generation  # type: ignore[misc]
                                        or len(self.events) > seen, timeout=self.heartbeat_s)  # fmt: skip
                    if self._closing or self._generation != generation:
                        return
                    new, position = self.events[position:], len(self.events)
                if not new:
                    handler.wfile.write(b": heartbeat\n\n")
                for event in new:
                    if _channel(event) in granted:
                        handler.wfile.write(frame(event))
                handler.wfile.flush()
        except (BrokenPipeError, ConnectionError, OSError):
            return
        finally:
            handler.close_connection = True

    def _websocket(self, handler: BaseHTTPRequestHandler) -> None:
        """``/api/v1/ws``: the WebSocket protocol of Sonara's api/events_api.py."""
        key = handler.headers.get("Sec-WebSocket-Key")
        if not key or handler.headers.get("Sec-WebSocket-Version") != "13":
            handler.send_response(400)
            handler.send_header("Content-Length", "0")
            handler.end_headers()
            return
        handler.send_response(101, "Switching Protocols")
        handler.send_header("Upgrade", "websocket")
        handler.send_header("Connection", "Upgrade")
        handler.send_header("Sec-WebSocket-Accept", accept_key(key))
        handler.end_headers()
        handler.wfile.flush()
        handler.close_connection = True
        sock: socket.socket = handler.connection
        lock = threading.Lock()

        def send(message: dict[str, Any]) -> None:
            with lock:
                sock.sendall(encode_frame(TEXT, json.dumps(message).encode(), mask=False))

        reader, messages = FrameReader(), MessageAssembler()
        channels: set[str] = set()
        with self._cond:
            generation, position = self._generation, len(self.events)
        try:
            send({"type": "hello", "version": 1, "seq": self._seq, "heartbeat_s": self.heartbeat_s,
                  "reconnect": {"min_ms": self.reconnect_ms, "max_ms": max(self.reconnect_ms, 30000)},
                  "channels": sorted(self.channels)})  # fmt: skip
            send({"type": "snapshot", "now_playing": self.now_playing if "playback" in self.channels else None})
            last_sent = time.monotonic()
            sock.settimeout(0.05)
            while True:
                with self._cond:
                    if self._closing or self._generation != generation:
                        with contextlib.suppress(OSError):
                            sock.sendall(encode_frame(CLOSE, (1012).to_bytes(2, "big"), mask=False))
                        return
                    new, position = self.events[position:], len(self.events)
                for event in new:
                    if _channel(event) in channels:
                        send(event)
                        last_sent = time.monotonic()
                if time.monotonic() - last_sent >= self.heartbeat_s:
                    send({"type": "ping"})
                    last_sent = time.monotonic()
                try:
                    data = sock.recv(65536)
                except TimeoutError:
                    continue
                if not data:
                    return
                reader.feed(data)
                for fin, opcode, payload in reader.frames():
                    done = messages.add(fin, opcode, payload)
                    if done is None:
                        continue
                    kind, body = done
                    if kind == CLOSE:
                        with contextlib.suppress(OSError):
                            sock.sendall(encode_frame(CLOSE, body[:2] or (1000).to_bytes(2, "big"), mask=False))
                        return
                    if kind == PING:
                        with lock:
                            sock.sendall(encode_frame(PONG, body, mask=False))
                        continue
                    if kind != TEXT:
                        continue
                    channels, position = self._ws_message(send, body, channels, position)
        except (BrokenPipeError, ConnectionError, OSError):
            return

    def _ws_message(self, send: Any, body: bytes, channels: set[str], position: int) -> tuple[set[str], int]:
        try:
            message = json.loads(body) if len(body) <= 4096 else None
        except ValueError:
            message = None
        if not isinstance(message, dict):
            send({"type": "error", "code": "bad_message", "message": "Messages are JSON objects."})
            return channels, position
        if message.get("type") == "ping":
            send({"type": "pong"})
        elif message.get("type") == "subscribe":
            self.subscriptions.append(message)
            wanted = {str(c) for c in message.get("channels") or [] if isinstance(c, str)}
            granted = self._allowed(wanted)
            send({"type": "subscribed", "channels": sorted(granted), "denied": sorted(wanted - granted)})
            since = message.get("since")
            with self._cond:
                position = len(self.events)
                missed: list[dict[str, Any]] = []
                complete = True
                if isinstance(since, int) and not isinstance(since, bool) and since >= 0:
                    missed, complete = self._since(since, granted)
                seq = self._seq
            if not complete:
                send({"type": "resync", "seq": seq})
            for event in missed:
                send(event)
            return granted, position
        else:
            send({"type": "error", "code": "unknown_type", "message": "Unknown message type."})
        return channels, position

    def route(self, method: str, path: str, query: str, body: Any) -> tuple[int, Any]:
        params = parse_qs(query)
        if method == "GET" and path == "/tracks":
            ids = params.get("ids")
            items = [t for t in self.tracks if not ids or t["id"] in ids]
            return 200, {"items": items, "next_cursor": None}
        if method == "GET" and path.startswith("/tracks/") and path.endswith("/analysis/modules"):
            stored = self.analysis.get(path.split("/")[2])
            return 200, {"items": [] if stored is None else [{"module_id": "mock", "module": "Mock module",
                                                              "values": stored, "conflicts": []}]}  # fmt: skip
        if path.startswith("/tracks/") and path.endswith("/analysis/module") and method in ("PUT", "DELETE"):
            track_id = path.split("/")[2]
            if not any(t["id"] == track_id for t in self.tracks):
                return _error(404, "not_found", "Track not found.")
            if method == "DELETE":
                self.analysis.pop(track_id, None)
                return 204, None
            self.analysis[track_id] = dict(body)
            return 200, {"module_id": "mock", "module": "Mock module", "values": dict(body), "conflicts": []}
        if path.startswith("/tracks/") and path.endswith("/version-types/module") and method in ("PUT", "DELETE"):
            return self._version_types(method, path.split("/")[2], body)
        if method == "GET" and path.startswith("/tracks/"):
            found = next((t for t in self.tracks if t["id"] == path.split("/")[2]), None)
            return (200, found) if found else _error(404, "not_found", "Track not found.")
        if method == "GET" and path == "/search":
            q = (params.get("q") or [""])[0].lower()
            return 200, {
                "query": q,
                "tracks": [t for t in self.tracks if q in t["title"].lower()],
                "albums": [],
                "artists": [],
            }
        if method == "GET" and path == "/me/now-playing":
            return 200, self.now_playing
        if method == "POST" and path == "/playlists":
            playlist = {
                "id": uuid.uuid4().hex,
                "name": body.get("name"),
                "track_ids": list(body.get("track_ids") or []),
            }
            self.playlists[playlist["id"]] = playlist
            return 201, playlist
        if method == "POST" and path.endswith("/tracks") and path.startswith("/playlists/"):
            existing = self.playlists.get(path.split("/")[2])
            if existing is None:
                return _error(404, "not_found", "Playlist not found.")
            existing["track_ids"] += list(body.get("track_ids") or [])
            return 200, {"added": len(body.get("track_ids") or [])}
        if method == "POST" and path == "/library/scan":
            if body.get("kind", "incremental") not in ("incremental", "full"):
                return 422, {"error": {"code": "validation_error", "message": "Invalid input.",
                                       "details": {"fields": {"kind": ["incremental or full"]}}}}  # fmt: skip
            scan = {"id": uuid.uuid4().hex, "root": None if not body.get("root_id") else {"id": body["root_id"]},
                    "kind": body.get("kind", "incremental"), "state": "queued", "trigger": "manual"}  # fmt: skip
            self.scans.insert(0, scan)
            return 202, scan
        if method == "GET" and path == "/library/scans":
            return 200, {"items": self.scans[: int((params.get("limit") or ["20"])[0])]}
        if method == "POST" and path == "/inbox/uploads":
            return self._upload(body)
        if method == "POST" and path == "/modules/self/automation/events":
            return self._fire(body)
        return _error(404, "not_found", f"{method} {path} is not mocked")

    def _fire(self, body: Any) -> tuple[int, Any]:
        """``POST /api/v1/modules/self/automation/events``, checked like Sonara checks it."""
        from sonara_sdk import automation

        body = body if isinstance(body, dict) else {}
        trigger, payload = body.get("trigger"), body.get("payload", {})
        fields: dict[str, list[str]] = {}
        if not isinstance(trigger, str) or (self.triggers is not None and trigger not in self.triggers):
            fields["trigger"] = [f"{trigger!r} isn't one of the triggers in the module's manifest"]
        if not isinstance(payload, dict):
            fields["payload"] = ["a JSON object"]
        elif reserved := [k for k in automation.RESERVED_PAYLOAD_KEYS if k in payload]:
            fields["payload"] = [f"{', '.join(reserved)}: set by Sonara, not by the module"]
        if fields:
            return 422, {"error": {"code": "validation_error", "message": "Invalid input.",
                                   "details": {"fields": fields}}}  # fmt: skip
        if len(json.dumps(payload).encode()) > automation.MAX_PAYLOAD_BYTES:
            return _error(413, "payload_too_large", "A trigger's payload can be at most 64 KB.")
        event = {"event_id": uuid.uuid4().hex, "trigger": trigger, "payload": payload,
                 "user_id": body.get("user_id"), "execution_id": body.get("execution_id")}  # fmt: skip
        self.fired.append(event)
        return 202, {"accepted": True, "event_id": event["event_id"], "listening": True,
                     "trigger": f"trigger.module.mock.{trigger}"}  # fmt: skip

    def _version_types(self, method: str, track_id: str, body: Any) -> tuple[int, Any]:
        """``PUT``/``DELETE /api/v1/tracks/{id}/version-types/module``, checked like Sonara checks them."""
        from sonara_sdk import versions

        fields: dict[str, list[str]] = {}
        items: list[Any] = []
        if method == "PUT":
            body = body if isinstance(body, dict) else {}
            fields |= {k: ["unknown field"] for k in body if k not in versions.ASSIGN_FIELDS}
            if not isinstance(body.get("types"), list):
                fields["types"] = ["a list of {slug, confidence, evidence?}"]
            elif len(items := body["types"]) > versions.MAX_ASSIGNED:
                fields["types"] = [f"at most {versions.MAX_ASSIGNED}"]
            for n, item in enumerate(items):
                fields |= _suggestion_problems(f"types.{n}", item)
        if fields:
            return 422, {"error": {"code": "validation_error", "message": "Invalid input.",
                                   "details": {"fields": fields}}}  # fmt: skip
        if not any(t["id"] == track_id for t in self.tracks):
            return _error(404, "not_found", "Track not found.")
        if method == "DELETE":
            self.version_types.pop(track_id, None)
            return 204, None
        active = self.active_version_types
        inactive = {f"types.{n}.slug": ["not an active version type"] for n, item in enumerate(items)
                    if active is not None and item["slug"] not in active}  # fmt: skip
        if inactive:
            return 422, {"error": {"code": "validation_error", "message": "Invalid input.",
                                   "details": {"fields": inactive}}}  # fmt: skip
        mine = {item["slug"]: {"slug": item["slug"], "confidence": float(item["confidence"]),
                               "evidence": item.get("evidence") or "Suggested by Mock module"} for item in items}  # fmt: skip
        if mine:
            self.version_types[track_id] = list(mine.values())
        else:
            self.version_types.pop(track_id, None)
        rows = [{"slug": s["slug"], "status": "confirmed" if s["confidence"] >= versions.AUTO_CONFIRM else "suggested",
                 "origin": "module", "confidence": s["confidence"], "evidence": s["evidence"],
                 "sources": [{"origin": "module", "confidence": s["confidence"], "evidence": s["evidence"],
                              "module_id": "mock"}], "module_id": "mock"} for s in mine.values()]  # fmt: skip
        return 200, sorted(rows, key=lambda r: (r["status"], r["slug"]))

    def _upload(self, form: Any) -> tuple[int, Any]:
        file = form.get("file") if isinstance(form, dict) else None
        if not isinstance(file, tuple) or not file[1]:
            return 422, {"error": {"code": "validation_error", "message": "Invalid input.",
                                   "details": {"fields": {"file": ["required"]}}}}  # fmt: skip
        filename, data = file
        batch = form.get("batch") or "upload-mock"
        complete = str(form.get("complete", "true")).lower() != "false"
        self.uploads.append({"filename": filename, "batch": batch, "complete": complete, "data": data})
        return 201, {"path": f"{batch}/{filename}", "batch": batch, "size_bytes": len(data),
                     "sha256": hashlib.sha256(data).hexdigest(), "readiness": "stable", "complete": complete}  # fmt: skip


def _suggestion_problems(where: str, item: Any) -> dict[str, list[str]]:
    """One of a module's version type suggestions: ``{slug, confidence (0-1), evidence?}``."""
    from sonara_sdk import versions

    if not isinstance(item, dict):
        return {where: ["an object with slug and confidence"]}
    fields = {f"{where}.{k}": ["unknown field"] for k in item if k not in versions.TYPE_FIELDS}
    slug, confidence, evidence = item.get("slug"), item.get("confidence"), item.get("evidence")
    if not isinstance(slug, str) or not 1 <= len(slug) <= versions.ASSIGN_SLUG_MAX:
        fields[f"{where}.slug"] = [f"a version type's slug (at most {versions.ASSIGN_SLUG_MAX} characters)"]
    if not isinstance(confidence, int | float) or isinstance(confidence, bool) or not 0 <= confidence <= 1:
        fields[f"{where}.confidence"] = ["a number from 0 to 1"]
    if evidence is not None and (not isinstance(evidence, str) or len(evidence) > versions.EVIDENCE_MAX):
        fields[f"{where}.evidence"] = [f"at most {versions.EVIDENCE_MAX} characters"]
    return fields


def _form(content_type: str, raw: bytes) -> dict[str, Any]:
    """A multipart form: text fields as strings, files as ``(filename, bytes)``."""
    message = BytesParser(policy=HTTP).parsebytes(f"Content-Type: {content_type}\r\n\r\n".encode() + raw)
    out: dict[str, Any] = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not isinstance(name, str):
            continue
        payload = part.get_payload(decode=True)
        data = payload if isinstance(payload, bytes) else b""
        filename = part.get_filename()
        out[name] = (filename, data) if filename is not None else data.decode("utf-8")
    return out
