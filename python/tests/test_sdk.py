"""The Python SDK: signatures, the module dispatcher, UI blocks, manifests, the client and the mock server."""

from __future__ import annotations

import base64
import hashlib
import json
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest

from sonara_sdk import Manifest, Module, SonaraAPIError, SonaraClient, sign, ui, verify
from sonara_sdk.manifest import assets_from_folder
from sonara_sdk.testing import MockSonara, SonaraHarness


def make_module() -> Module:
    module = Module("community.example.hello", secret=None, api_key=None, api_url=None)

    @module.on("track.discovered")
    def discovered(event):  # type: ignore[no-untyped-def]
        module.state.setdefault("tracks", []).append(event.payload["track_id"])

    @module.ui("/cards/status")
    def status(request):  # type: ignore[no-untyped-def]
        return ui.page("Hello", ui.stats(("Tracks seen", str(len(module.state.get("tracks", []))))))

    @module.action("count")
    def count(request):  # type: ignore[no-untyped-def]
        return ui.result(f"{len(request.body['target_ids'])} selected")

    @module.provider("search_tracks")
    def search(request):  # type: ignore[no-untyped-def]
        return {"tracks": [{"id": "1", "title": request.body["query"].title(), "artists": ["Someone"]}]}

    return module


def test_signatures() -> None:
    now = time.time()
    ts = str(int(now))
    sig = sign("s3cret", ts, "POST", "/sonara/v1/hooks", b"{}")
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sig}
    assert verify("s3cret", headers, "POST", "/sonara/v1/hooks", b"{}", now=now)
    assert not verify("other", headers, "POST", "/sonara/v1/hooks", b"{}", now=now)
    assert not verify("s3cret", headers, "POST", "/sonara/v1/hooks", b'{"x":1}', now=now)
    assert not verify("s3cret", headers, "POST", "/sonara/v1/hooks", b"{}", now=now + 3600)  # stale


def test_module_protocol_through_the_harness() -> None:
    module = make_module()
    harness = SonaraHarness(module, config={"folder": "/nas"})
    assert module.secret == harness.secret and module.config == {"folder": "/nas"}
    assert harness.health() == {"version": "1.0.0", "status": "ok"}
    assert harness.hook("track.discovered", {"track_id": "t1"}) == (200, {"ok": True})
    assert harness.ui("/cards/status")["blocks"][0]["items"][0]["value"] == "1"
    assert harness.action("count", "track", ["a", "b"]) == {"message": "2 selected", "blocks": []}
    status, data = harness.call("POST", "/provider/search_tracks", {"query": "road", "limit": 5})
    assert status == 200 and data["tracks"][0]["title"] == "Road"
    assert harness.call("POST", "/provider/get_album", {"id": "x"})[0] == 404
    assert harness.call("POST", "/hooks", {"type": "x"}, signed=False)[0] == 401  # unsigned requests are refused


def test_ui_and_manifest_helpers() -> None:
    with pytest.raises(ValueError):
        ui.link("Docs", "javascript:alert(1)")
    block = ui.list_(ui.item("Song", "Artist", track_id="t1", badge="new"))
    assert block["items"][0] == {"title": "Song", "subtitle": "Artist", "track_id": "t1", "badge": "new"}
    manifest = Manifest(id="community.example.hello", name="Hello", version="1.0.0", entrypoint="http://hello:8080",
                        permissions=["library:read"], events=["track.discovered"])  # fmt: skip
    assert manifest.check() == ["events need the events:subscribe permission"]
    manifest.permissions.append("events:subscribe")
    assert manifest.check() == [] and manifest.to_dict()["sonara_api_version"] == "1"


def test_client_and_mock_server() -> None:
    with MockSonara() as sonara:
        sonara.tracks.append({"id": "t1", "title": "Open Road", "artists": [{"name": "Highway Band"}]})
        with SonaraClient(sonara.url, sonara.api_key) as client:
            assert client.tracks()[0]["title"] == "Open Road"
            assert client.search("road")["tracks"][0]["id"] == "t1"
            playlist = client.create_playlist("Mix", ["t1"])
            assert sonara.playlists[playlist["id"]]["track_ids"] == ["t1"]
            with pytest.raises(SonaraAPIError) as missing:
                client.track("nope")
            assert missing.value.status == 404 and missing.value.code == "not_found"
        with SonaraClient(sonara.url, "wrong") as client, pytest.raises(SonaraAPIError) as denied:
            client.tracks()
        assert denied.value.status == 401


def test_client_retries_and_errors() -> None:
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(422, json={"error": {"code": "validation_error", "message": "bad",
                                                   "details": {"fields": {"name": ["required"]}}}})  # fmt: skip

    client = SonaraClient("https://music.example.org", "snr_x", transport=httpx.MockTransport(handler))
    with pytest.raises(SonaraAPIError) as exc:
        client.post("playlists", {})
    assert calls == ["/api/v1/playlists", "/api/v1/playlists"] and exc.value.fields == {"name": ["required"]}
    assert json.dumps(exc.value.details)


def test_manifest_document_is_served_unsigned() -> None:
    module = Module("community.example.hello", secret="s", manifest={"id": "community.example.hello"})
    assert module.handle("GET", "/manifest.json", {}, b"") == (200, {"id": "community.example.hello"})
    assert module.handle("GET", "/sonara/v1/health", {}, b"")[0] == 401


def test_registry_tools(tmp_path) -> None:  # type: ignore[no-untyped-def]
    from sonara_sdk import registry

    pem, public = registry.generate_key()
    raw = json.dumps({"id": "community.example.hello", "version": "1.2.0", "sonara_api_version": "1",
                      "minimum_sonara_version": "1.0.0"}).encode()  # fmt: skip
    entry = registry.release_entry(raw, "https://example.org/hello/1.2.0/manifest.json", private_pem=pem, notes="Fixes")
    assert entry["manifest_sha256"] == registry.checksum(raw) and entry["version"] == "1.2.0"
    assert registry.verify(raw, entry["manifest_signature"], public)
    with pytest.raises(ValueError):
        registry.release_entry(raw, "http://example.org/manifest.json")
    index = {"registry_version": 1, "name": "Mine", "modules": [{"id": "community.example.hello", "name": "Hello",
                                                                   "releases": [entry]}]}  # fmt: skip
    path = tmp_path / "registry.json"
    path.write_text(json.dumps(index), encoding="utf-8")
    key = tmp_path / "key.pem"
    key.write_bytes(pem)
    assert registry.main(["sign", str(path), "--key", str(key)]) == 0
    assert registry.main(["verify", str(path), "--public-key", public]) == 0
    path.write_text(json.dumps(index) + " ", encoding="utf-8")  # changed after signing
    assert registry.main(["verify", str(path), "--public-key", public]) == 1
    assert registry.check_index({"registry_version": 1, "modules": [{"id": "x", "releases": [{}]}]}) == [
        "modules[0]: name is required", "modules[0].releases[0]: manifest_url must be https",
        "modules[0].releases[0]: manifest_sha256 is required"]  # fmt: skip


def test_signature_vector_shared_with_the_server_and_typescript() -> None:
    assert (
        sign("k", "1", "post", "/p", b"b") == "sha256=c72820576ec1464f7e3adfe2de0f8e1ad5111ce5f0ab80e2f0f75e9066604844"
    )


def test_recognition_requests_carry_audio_for_granted_modules() -> None:
    module = Module("community.example.listen")
    heard: list[tuple[str, bytes | None]] = []

    @module.recognize
    def identify(request):  # type: ignore[no-untyped-def]
        heard.append((request.body["source"], request.audio()))
        return {"candidates": [{"score": 0.9, "title": "Road", "artist": "Band"}] if request.audio() else []}

    harness = SonaraHarness(module)
    clip = {"format": "mp3", "data": base64.b64encode(b"ID3-clip").decode(), "duration_s": 15.0}
    status, data = harness.call("POST", "/recognition/identify", {"source": "microphone", "audio": clip})
    assert status == 200 and data["candidates"][0]["title"] == "Road"
    harness.call("POST", "/recognition/identify", {"source": "library", "fingerprint": "AAAA", "duration_s": 3.0})
    harness.call("POST", "/recognition/identify", {"source": "library", "audio": {"format": "mp3", "data": "!!"}})
    assert heard == [("microphone", b"ID3-clip"), ("library", None), ("library", None)]


def test_slot_and_marker_requests_carry_a_signed_query() -> None:
    module = Module("community.example.facts")
    seen: list[dict[str, str]] = []

    @module.ui("/slots/facts")
    def facts(request):  # type: ignore[no-untyped-def]
        seen.append(request.query)
        return ui.page(None, ui.properties(("Album", request.query["album_id"])))

    @module.ui("/markers/chapters")
    def chapters(request):  # type: ignore[no-untyped-def]
        return ui.markers([ui.marker(61000, "Verse 2")], [ui.range_(0, 4200, "Silence", "warning")])

    harness = SonaraHarness(module)
    assert harness.ui("/slots/facts", query={"album_id": "a1"})["blocks"][0]["items"][0]["value"] == "a1"
    assert seen == [{"album_id": "a1"}]
    assert harness.ui("/markers/chapters", query={"track_id": "t1"}) == {
        "markers": [{"position_ms": 61000, "label": "Verse 2", "kind": "chapter"}],
        "ranges": [{"start_ms": 0, "end_ms": 4200, "label": "Silence", "tone": "warning"}]}  # fmt: skip
    # Sonara signs the path with its query string: a query changed (or dropped) in transit is refused.
    ts = str(int(time.time()))
    path = "/sonara/v1/ui/slots/facts?album_id=a1"
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign(harness.secret, ts, "GET", path, b"")}
    assert module.handle("GET", path, headers, b"")[0] == 200
    assert module.handle("GET", path.replace("a1", "a2"), headers, b"") == (401, {"error": "bad signature"})
    assert module.handle("GET", "/sonara/v1/ui/slots/facts", headers, b"")[0] == 401
    assert seen == [{"album_id": "a1"}, {"album_id": "a1"}]


def test_component_files_are_served_from_assets_dir(tmp_path: Path) -> None:
    (tmp_path / "assets" / "js").mkdir(parents=True)
    (tmp_path / "assets" / "index.html").write_bytes(b"<!doctype html>")
    (tmp_path / "assets" / "js" / "bars.js").write_bytes(b"draw()")
    (tmp_path / "assets" / "notes.md").write_bytes(b"not a component file")
    (tmp_path / "secret.txt").write_bytes(b"private")
    module = Module("community.example.bars", assets_dir=tmp_path / "assets")
    harness = SonaraHarness(module)
    assert harness.asset("index.html") == (200, {"Content-Type": "text/html; charset=utf-8"}, b"<!doctype html>")
    assert harness.asset("js/bars.js") == (200, {"Content-Type": "text/javascript; charset=utf-8"}, b"draw()")
    assert harness.asset("missing.js")[0] == 404
    assert harness.asset("notes.md")[0] == 404  # not a type Sonara asks for
    for escape in ("../secret.txt", "js/../../secret.txt", "%2e%2e/secret.txt", "/secret.txt", r"js\..\..\secret.txt"):
        assert harness.asset(escape)[0] == 404, escape
    # Links that lead out of the folder: to a folder (a junction on Windows works without privileges), to a file.
    outside = tmp_path / "assets" / "outside"
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(tmp_path), str(outside))
    else:
        outside.symlink_to(tmp_path, target_is_directory=True)
    assert harness.asset("outside/secret.txt")[0] == 404
    try:
        (tmp_path / "assets" / "out.txt").symlink_to(tmp_path / "secret.txt")
    except OSError:  # Windows without the privilege to create links
        pass
    else:
        assert harness.asset("out.txt")[0] == 404
    assert module.handle_raw("GET", "/sonara/v1/assets/index.html", {}, b"")[0] == 401  # signed like every request
    status, headers, raw = module.handle_raw("GET", "/sonara/v1/health", {}, b"")
    assert (status, headers, json.loads(raw)) == (401, {"Content-Type": "application/json"}, {"error": "bad signature"})
    assert SonaraHarness(Module("community.example.plain")).asset("index.html")[0] == 404  # no assets_dir


def test_the_http_server_checks_queries_and_sends_files(tmp_path: Path) -> None:
    (tmp_path / "index.html").write_bytes(b"<p>hi</p>")
    module = Module("community.example.facts", secret="s3cret", assets_dir=tmp_path)

    @module.ui("/slots/facts")
    def facts(request):  # type: ignore[no-untyped-def]
        return ui.page(None, ui.text(request.query.get("album_id", "none")))

    server = module.server("127.0.0.1", 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"

    def get(path: str, signed: str | None = None) -> httpx.Response:
        ts = str(int(time.time()))
        return httpx.get(base + path, headers={"X-Sonara-Timestamp": ts,
                                               "X-Sonara-Signature": sign("s3cret", ts, "GET", signed or path, b"")})  # fmt: skip

    try:
        answer = get("/sonara/v1/ui/slots/facts?album_id=a1")
        assert answer.status_code == 200 and answer.json()["blocks"][0]["text"] == "a1"
        assert get("/sonara/v1/ui/slots/facts?album_id=a2", "/sonara/v1/ui/slots/facts?album_id=a1").status_code == 401
        file = get("/sonara/v1/assets/index.html")
        assert file.status_code == 200 and file.content == b"<p>hi</p>"
        assert file.headers["content-type"] == "text/html; charset=utf-8"
        assert get("/sonara/v1/assets/other.html").status_code == 404
    finally:
        server.shutdown()
        server.server_close()


def test_static_modules_components_and_assets(tmp_path: Path) -> None:
    (tmp_path / "js").mkdir()
    (tmp_path / "index.html").write_bytes(b"<!doctype html>")
    (tmp_path / "js" / "bars.js").write_bytes(b"draw()")
    assets = assets_from_folder(tmp_path, base_url="https://example.org/bars/v1")
    assert assets == {"base_url": "https://example.org/bars/v1/", "files": [
        {"path": "index.html", "sha256": hashlib.sha256(b"<!doctype html>").hexdigest()},
        {"path": "js/bars.js", "sha256": hashlib.sha256(b"draw()").hexdigest()}]}  # fmt: skip
    bars = {
        "id": "bars",
        "title": "Bars",
        "target": "seek_bar",
        "entry": "index.html",
        "capabilities": ["playback.state"],
    }
    static = Manifest(id="community.example.bars", name="Bars", version="1.0.0", runtime="static",
                      capabilities=["ui_extension"], permissions=["ui:custom_code"], assets=assets,
                      frontend={"components": [bars]})  # fmt: skip
    assert static.check() == []
    assert "entrypoint" not in static.to_dict() and static.to_dict()["assets"] == assets
    static.events, static.permissions = ["system.started"], ["ui:custom_code", "events:subscribe"]
    static.frontend["dashboard_cards"] = [{"id": "status", "title": "Status", "source": "/cards/status"}]
    static.assets = {"files": assets["files"]}
    assert static.check() == [
        "a static module has no service, so it can't have: events, status (source)",
        "a static module can only ask for ui:custom_code",
        "assets.base_url: a static module's files are downloaded from an https address"]  # fmt: skip

    service = Manifest(id="community.example.bars", name="Bars", version="1.0.0", entrypoint="http://bars:8080",
                       frontend={"components": [bars | {"entry": "other.html"}],
                                 "slots": [{"id": "board", "title": "Board", "slot": "home.top", "component": "bars"}]})  # fmt: skip
    assert service.check() == ["custom components need the ui:custom_code permission",
                               "custom components need assets (the files to serve)",
                               "frontend.slots.board: component 'bars' isn't an embed component of this module"]  # fmt: skip
    service.permissions, service.assets = ["ui:custom_code"], {"files": assets["files"]}
    service.frontend["slots"] = [{"id": "facts", "title": "Facts", "slot": "album.header", "source": "/slots/facts"}]
    service.frontend["seek_bar_markers"] = [{"id": "chapters", "title": "Chapters", "source": "/markers/chapters"}]
    assert service.check() == ["frontend.components.bars: entry other.html isn't in assets.files",
                               "frontend.slots.facts: the album.header slot needs the library:read permission",
                               "frontend.seek_bar_markers needs the playback:read permission"]  # fmt: skip
    service.permissions += ["library:read", "playback:read"]
    service.frontend["components"] = [bars]
    assert service.check() == []
    assert Manifest(id="community.example.x", name="X", version="1.0.0").check() == [
        "entrypoint: an http(s) address (only static modules have none)"]  # fmt: skip

    (tmp_path / "notes.md").write_bytes(b"x")
    with pytest.raises(ValueError, match=r"notes\.md: file type not allowed"):
        assets_from_folder(tmp_path)
    with pytest.raises(ValueError, match="base_url"):
        assets_from_folder(tmp_path / "js", base_url="http://example.org/")


def test_new_blocks() -> None:
    assert ui.chips("FLAC", ("Jazz", "/genres/jazz")) == {"type": "chips", "items": [
        {"text": "FLAC"}, {"text": "Jazz", "href": "/genres/jazz"}]}  # fmt: skip
    assert ui.progress("Scanned", 42, hint="42 of 100")["max"] == 100
    assert ui.input_("note", "Save", placeholder="Add a note") == {
        "type": "input", "action": "note", "placeholder": "Add a note", "button": "Save"}  # fmt: skip
    for bad in (lambda: ui.chips(("x", "javascript:alert(1)")), lambda: ui.progress("x", 1, 0),
                lambda: ui.columns([ui.text("only one")]), lambda: ui.range_(10, 5, "backwards"),
                lambda: ui.columns([ui.columns([], [])], [])):  # fmt: skip
        with pytest.raises(ValueError):
            bad()
