"""Activation with a shared secret, config_schema and settings panel checks, the mock server's events (server-sent
and WebSocket), the WebSocket client, and the client helpers for scans, Inbox uploads and analysis results."""

from __future__ import annotations

import hashlib
import json
import logging
import queue
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from sonara_sdk import Manifest, Module, SonaraAPIError, SonaraClient, SonaraSocket, events, sign, socket_events
from sonara_sdk.testing import MockSonara, SonaraHarness


def _activation(secret: str | None, body: dict[str, Any]) -> tuple[str, dict[str, str], bytes]:
    path, raw, ts = "/sonara/v1/activate", json.dumps(body).encode(), str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts}
    if secret is not None:
        headers["X-Sonara-Signature"] = sign(secret, ts, "POST", path, raw)
    return path, headers, raw


def test_activation_needs_a_shared_secret(caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SONARA_INSECURE_ACTIVATION", raising=False)
    monkeypatch.delenv("SONARA_MODULE_SECRET", raising=False)
    body = {"module_id": "community.example.hello", "secret": "from-sonara", "api_key": "snr_x", "config": {"a": 1}}
    # No secret: whoever reaches the module first can't take it over.
    module = Module("community.example.hello")
    caplog.set_level(logging.WARNING, logger="sonara_sdk.module")
    status, answer = module.handle("POST", *_activation(None, body))
    assert status == 401 and "SONARA_MODULE_SECRET" in answer["error"]
    module.handle("POST", *_activation(None, body))
    assert sum("No module secret" in r.getMessage() for r in caplog.records) == 1  # explained once
    assert module.secret is None and module.api_key is None
    # A pre-shared secret: Sonara's signed activation is accepted; anything else is refused.
    module = Module("community.example.hello", secret="shared-secret")
    assert module.handle("POST", *_activation(None, body))[0] == 401
    assert module.handle("POST", *_activation("guessed", body))[0] == 401
    assert module.handle("POST", *_activation("shared-secret", body)) == (200, {})
    assert (module.secret, module.api_key, module.config) == ("from-sonara", "snr_x", {"a": 1})  # rotated
    assert module.handle("POST", *_activation("shared-secret", body))[0] == 401  # the old secret is gone
    assert module.handle("POST", *_activation("from-sonara", body | {"secret": "next"}))[0] == 200
    assert module.secret == "next"
    # The secret from the environment.
    monkeypatch.setenv("SONARA_MODULE_SECRET", "env-secret")
    assert Module("community.example.hello").handle("POST", *_activation("env-secret", body))[0] == 200
    monkeypatch.delenv("SONARA_MODULE_SECRET")
    # Development only: the old first activation, unsigned.
    loose = Module("community.example.hello", insecure_activation=True)
    assert loose.handle("POST", *_activation(None, body)) == (200, {}) and loose.secret == "from-sonara"
    assert loose.handle("POST", *_activation(None, body))[0] == 401  # only the first one
    monkeypatch.setenv("SONARA_INSECURE_ACTIVATION", "1")
    assert Module("community.example.hello").handle("POST", *_activation(None, body))[0] == 200


def test_the_harness_shares_a_secret_first() -> None:
    module = Module("community.example.hello", secret=None)
    harness = SonaraHarness(module, config={"x": 1})
    assert module.secret == harness.secret and module.config == {"x": 1}
    own = Module("community.example.hello", secret="mine")
    assert SonaraHarness(own).secret == "mine"


def test_config_schema_is_checked_like_the_server() -> None:
    good = Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                    config_schema={"folder": {"type": "string", "title": "Folder", "required": True, "max_length": 200},
                                   "depth": {"type": "integer", "title": "Depth", "minimum": 1, "maximum": 5, "default": 2},
                                   "mode": {"type": "string", "title": "Mode", "enum": ["fast", "slow", 3]},
                                   "token": {"type": "string", "title": "Token", "secret": True, "pattern": "^[a-z]+$"}})  # fmt: skip
    assert good.check() == []
    bad = Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                   config_schema={"Folder": {"type": "text", "title": " "},
                                  "depth": {"type": "integer", "title": "Depth", "minimum": "1", "max_length": 0,
                                            "secret": "yes", "colour": "red"},
                                  "mode": {"type": "string", "title": "x" * 81, "description": "d" * 301,
                                           "enum": [True], "pattern": "p" * 201},
                                  "plain": "not an object"})  # fmt: skip
    assert bad.check() == [
        "config key 'Folder': lower case letters, digits and _",
        "config_schema.Folder.type: one of string, integer, number, boolean",
        "config_schema.Folder.title: 1-80 characters",
        "config_schema.depth: unknown field colour",
        "config_schema.depth.minimum: a number",
        "config_schema.depth.max_length: 1-10000",
        "config_schema.depth.secret: true or false",
        "config_schema.mode.title: 1-80 characters",
        "config_schema.mode.description: at most 300 characters",
        "config_schema.mode.enum: a list of at most 50 texts or numbers",
        "config_schema.mode.pattern: at most 200 characters",
        "config_schema.plain: an object with type and title",
    ]
    many = Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                    config_schema={f"k{i}": {"type": "boolean", "title": "K"} for i in range(41)})  # fmt: skip
    assert many.check() == ["config_schema: at most 40 settings"]


def test_settings_panels_take_an_optional_source() -> None:
    manifest = Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                        frontend={"settings_panels": [{"id": "mine", "title": "Your settings", "source": "/settings/me"},
                                                      {"id": "admin", "title": "Module settings"}]})  # fmt: skip
    assert manifest.check() == []
    manifest.frontend["settings_panels"] = [{"id": "x", "title": "X", "component": "bars"},
                                            {"id": "y", "title": "Y", "source": "javascript:alert(1)"}]  # fmt: skip
    assert manifest.check() == ["frontend.settings_panels.x: settings panels take a source, not a component",
                                "frontend.settings_panels.y: source is a path like /cards/status"]  # fmt: skip
    for permission in ("library:scan", "inbox:upload", "analysis:write", "notifications:read"):
        assert Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                        permissions=[permission]).check() == []  # fmt: skip
    assert Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                    capabilities=["authentication_integration"]).check() == [
        "capabilities: authentication_integration isn't available to modules"]  # fmt: skip
    # storage adapters are supported since Sonara Storage (Phase 31), with a storage section
    assert Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                    capabilities=["storage_integration"]).check() == [
        "capabilities: storage_integration needs the storage section (storage.providers)"]  # fmt: skip


def _collect(iterator: Any, out: queue.Queue[Any]) -> threading.Thread:
    def run() -> None:
        try:
            for item in iterator:
                out.put(item)
        except Exception as exc:  # surfaced by the test
            out.put(exc)
        out.put(None)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def _wait(condition: Any, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.02)


def test_mock_server_sent_events() -> None:
    with MockSonara(heartbeat_s=0.2) as sonara:
        first = sonara.emit("library.track_added", {"track_id": "t1"})
        sonara.emit("playback.started", {"track_id": "t1"})
        assert first["seq"] == 1 and first["version"] == 1 and first["session_id"] is None
        got: queue.Queue[Any] = queue.Queue()
        _collect(events(sonara.url, sonara.api_key, channels=["library"], since=0, reconnect=False), got)
        replayed = got.get(timeout=5)
        assert (replayed["type"], replayed["seq"], replayed["payload"]) == (
            "library.track_added",
            1,
            {"track_id": "t1"},
        )
        _wait(lambda: any(path == "/api/v1/events" for _, path in sonara.requests))
        time.sleep(0.3)  # a heartbeat goes by
        sonara.emit("playback.paused", {})  # another channel: not sent
        live = sonara.emit("library.track_removed", {"track_id": "t1"}, user_id="u1")
        received = got.get(timeout=5)
        assert received["seq"] == live["seq"] and received["payload"] == {"track_id": "t1", "user_id": "u1"}
        sonara.drop_connections()
        assert got.get(timeout=5) is None  # the stream ended (reconnect=False)
    with MockSonara() as sonara:
        sonara.channels = {"playback"}
        with pytest.raises(SonaraAPIError) as refused:
            next(events(sonara.url, sonara.api_key, channels=["library"], reconnect=False))
        assert refused.value.status == 403


def test_websocket_protocol_and_client() -> None:
    with MockSonara(heartbeat_s=5) as sonara:
        sonara.channels = {"library", "playback"}
        sonara.emit("library.track_added", {"track_id": "old"})
        with SonaraSocket(sonara.url, sonara.api_key, timeout=5) as ws:
            assert (
                ws.hello["type"] == "hello" and ws.hello["seq"] == 1 and ws.hello["channels"] == ["library", "playback"]
            )
            assert ws.snapshot == {"now_playing": sonara.now_playing}
            ws.subscribe(["library", "download"], since=0)
            assert ws.receive(timeout=5) == {"type": "subscribed", "channels": ["library"], "denied": ["download"]}
            assert ws.receive(timeout=5)["payload"] == {"track_id": "old"}  # replayed
            ws.ping()
            assert ws.receive(timeout=5) == {"type": "pong"}
            ws.send({"type": "dance"})
            assert ws.receive(timeout=5)["code"] == "unknown_type"
            sonara.emit("playback.started", {})  # not subscribed
            sonara.emit("library.track_added", {"track_id": "new"})
            assert ws.receive(timeout=5)["payload"] == {"track_id": "new"}
            assert ws.receive(timeout=0.2) is None
        assert sonara.subscriptions == [{"type": "subscribe", "channels": ["library", "download"], "since": 0}]
        with pytest.raises(SonaraAPIError) as refused:
            SonaraSocket(sonara.url, "wrong", timeout=5).connect()
        assert refused.value.status == 401


def test_socket_events_reconnect_with_since() -> None:
    with MockSonara(heartbeat_s=5, reconnect_ms=50) as sonara:
        got: queue.Queue[Any] = queue.Queue()
        stream = socket_events(sonara.url, sonara.api_key, channels=["library"], timeout=5)
        _collect(stream, got)
        _wait(lambda: len(sonara.subscriptions) == 1)
        sonara.emit("library.track_added", {"track_id": "a"})
        assert got.get(timeout=5)["payload"] == {"track_id": "a"}
        sonara.drop_connections()
        sonara.emit("library.track_added", {"track_id": "b"})  # while it reconnects
        _wait(lambda: len(sonara.subscriptions) == 2)
        assert sonara.subscriptions[1] == {"type": "subscribe", "channels": ["library"], "since": 1}
        assert got.get(timeout=5)["payload"] == {"track_id": "b"}  # replayed from seq 1
        sonara.emit("library.track_added", {"track_id": "c"})
        assert got.get(timeout=5)["payload"] == {"track_id": "c"}


def test_client_helpers_for_modules(tmp_path: Path) -> None:
    with MockSonara() as sonara, SonaraClient(sonara.url, sonara.api_key) as client:
        sonara.tracks.append({"id": "t1", "title": "Open Road", "artists": []})
        scan = client.start_scan(kind="full")
        assert scan["state"] == "queued" and client.scans()[0]["id"] == scan["id"]
        with pytest.raises(SonaraAPIError) as bad:
            client.start_scan(kind="sometimes")
        assert bad.value.fields == {"kind": ["incremental or full"]}
        song = tmp_path / "01 Song.flac"
        song.write_bytes(b"fLaC-data")
        stored = client.upload_to_inbox(song, batch="Album", complete=False)
        assert stored == {"path": "Album/01 Song.flac", "batch": "Album", "size_bytes": 9, "complete": False,
                          "sha256": hashlib.sha256(b"fLaC-data").hexdigest(), "readiness": "stable"}  # fmt: skip
        assert client.upload_to_inbox(b"ID3", filename="02 Song.mp3")["batch"] == "upload-mock"
        assert [(u["filename"], u["data"], u["complete"]) for u in sonara.uploads] == [
            ("01 Song.flac", b"fLaC-data", False), ("02 Song.mp3", b"ID3", True)]  # fmt: skip
        with pytest.raises(ValueError, match="filename"):
            client.upload_to_inbox(b"ID3")
        result = client.store_analysis("t1", {"bpm": 120.5, "key": "A", "mode": "minor", "labels": ["ambient"]})
        assert result["values"]["bpm"] == 120.5
        assert client.analysis_results("t1")[0]["values"]["labels"] == ["ambient"]
        client.remove_analysis("t1")
        assert client.analysis_results("t1") == []
        with pytest.raises(SonaraAPIError):
            client.store_analysis("nope", {"bpm": 90})
