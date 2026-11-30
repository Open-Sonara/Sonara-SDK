"""Storage adapters: signed calls, ranged reads, verified uploads, list paging, errors, manifests and the server."""

from __future__ import annotations

import base64
import hashlib
import json
import threading
import time
from collections.abc import Iterator
from typing import Any

import httpx
import pytest

from sonara_sdk import Manifest, Module, sign
from sonara_sdk import storage as store
from sonara_sdk.testing import MemoryStorage, SonaraHarness, StorageHarness

CONFIG = {"root": "/music", "password": "hunter2+s/cret"}
SCHEMA = {"root": {"type": "string", "title": "Folder", "required": True},
          "password": {"type": "string", "title": "Password", "secret": True}}  # fmt: skip
DATA = bytes(range(256)) * 400  # 102400 bytes


def make(memory: MemoryStorage | None = None, **spec: Any) -> tuple[Module, MemoryStorage, StorageHarness]:
    module = Module("community.example.disk", secret="s3cret")
    backend = memory or MemoryStorage({"Albums/a.flac": DATA, "Albums/empty.flac": b""})
    module.storage_provider("memory", backend, name="Memory", config_schema=SCHEMA, **spec)
    return module, backend, SonaraHarness(module).storage("memory")


def test_signed_json_calls_are_checked() -> None:
    _, _, disk = make()
    assert disk.head(CONFIG, "Albums/a.flac")[0] == 200
    status, answer = disk.head(CONFIG, "Albums/a.flac", secret="wrong")
    assert (status, answer["error"]) == (401, "bad_signature")
    stale = str(int(time.time()) - 600)
    assert disk.head(CONFIG, "Albums/a.flac", timestamp=stale)[0] == 401
    # a body changed after signing
    path, raw = disk.path("head"), json.dumps({"config": CONFIG, "key": "Albums/a.flac"}).encode()
    ts = str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    tampered = raw.replace(b"a.flac", b"b.flac")
    assert disk.harness.module.handle_stream("POST", path, headers, tampered).status == 401


def test_uploads_are_signed_over_the_request_header() -> None:
    module, backend, disk = make()
    assert disk.write(CONFIG, "Albums/new.flac", b"abc")[0] == 200
    assert disk.write(CONFIG, "Albums/x.flac", b"abc", secret="wrong")[0] == 401
    assert disk.write(CONFIG, "Albums/x.flac", b"abc", timestamp=str(int(time.time()) - 600))[0] == 401
    # the signature covers the header: a header swapped after signing is refused
    path, ts = disk.path("objects"), str(int(time.time()))
    original = store.request_header(CONFIG, "Albums/x.flac", 3, hashlib.sha256(b"abc").hexdigest())
    swapped = store.request_header(CONFIG, "Albums/evil.flac", 3, hashlib.sha256(b"abc").hexdigest())
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, original.encode()),
               store.REQUEST_HEADER: swapped}  # fmt: skip
    assert module.handle_stream("PUT", path, headers, b"abc").status == 401
    # signing the body instead of the header is wrong too
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, b"abc"),
               store.REQUEST_HEADER: original}  # fmt: skip
    assert module.handle_stream("PUT", path, headers, b"abc").status == 401
    assert "Albums/x.flac" not in backend.objects and "Albums/evil.flac" not in backend.objects


def test_range_reads() -> None:
    _, _, disk = make()
    status, headers, data = disk.read(CONFIG, "Albums/a.flac")
    assert (status, data, headers["Content-Length"]) == (200, DATA, str(len(DATA)))
    assert "Content-Range" not in headers and headers["Accept-Ranges"] == "bytes" and headers["ETag"].startswith('"')
    status, headers, data = disk.read(CONFIG, "Albums/a.flac", 1000, 1999)
    assert (status, data, headers["Content-Range"], headers["Content-Length"]) == (
        206, DATA[1000:2000], f"bytes 1000-1999/{len(DATA)}", "1000")  # fmt: skip
    status, headers, data = disk.read(CONFIG, "Albums/a.flac", 100_000)  # to the end
    assert (status, data, headers["Content-Range"]) == (206, DATA[100_000:], f"bytes 100000-102399/{len(DATA)}")
    status, headers, data = disk.read(CONFIG, "Albums/a.flac", 102_300, 999_999)  # an end past the object
    assert (status, data, headers["Content-Range"]) == (206, DATA[102_300:], f"bytes 102300-102399/{len(DATA)}")
    status, headers, data = disk.read(CONFIG, "Albums/a.flac", len(DATA))
    answer = json.loads(data)
    assert (status, answer["error"], headers["Content-Range"]) == (416, "invalid_range", f"bytes */{len(DATA)}")
    assert disk.read(CONFIG, "Albums/a.flac", 10, 5)[0] == 416
    assert disk.read(CONFIG, "Albums/empty.flac")[:3:2] == (200, b"")
    assert disk.read(CONFIG, "Albums/missing.flac")[0] == 404


def test_reads_that_stop_early_fail_the_stream() -> None:
    class Short(MemoryStorage):
        def read(self, config: dict[str, Any], key: str, start: int, end: int) -> Iterator[bytes]:
            yield b"x" * 10

    _, _, disk = make(Short({"a": DATA}))
    answer = disk.call("read", {"config": CONFIG, "key": "a", "start": 0, "end": 99})
    assert answer.status == 206
    with pytest.raises(store.StreamFailed):
        answer.read()


def test_upload_mismatches_keep_nothing() -> None:
    _, backend, disk = make()
    status, answer = disk.write(CONFIG, "Albums/new.flac", [b"hello ", b"world"])
    assert status == 200 and answer["size"] == 11 and backend.objects["Albums/new.flac"][0] == b"hello world"
    status, answer = disk.write(CONFIG, "Albums/bad.flac", b"hello world", sha256=hashlib.sha256(b"other").hexdigest())
    assert (status, answer["error"]) == (400, "checksum_mismatch")
    assert disk.write(CONFIG, "Albums/bad.flac", b"hello world", size=20)[1]["error"] == "size_mismatch"
    assert disk.write(CONFIG, "Albums/bad.flac", b"hello world", size=5)[1]["error"] == "size_mismatch"
    status, answer = disk.write(CONFIG, "Albums/bad.flac", b"hello world", headers={"Content-Length": "4"})
    assert (status, answer["error"]) == (400, "size_mismatch")
    assert "Albums/bad.flac" not in backend.objects
    assert not [c for c in backend.calls if c == ("write", "Albums/bad.flac")]  # the provider never saw them
    # base64 digests are accepted too; hex is canonical
    digest = base64.b64encode(hashlib.sha256(b"abc").digest()).decode()
    assert disk.write(CONFIG, "Albums/b64.flac", b"abc", sha256=digest)[0] == 200


def test_upload_limits_and_missing_operations() -> None:
    _, _, disk = make(max_object_mb=1)
    status, answer = disk.write(CONFIG, "big.flac", b"x" * 10, size=2 * 1024 * 1024)
    assert (status, answer["error"]) == (413, "too_large")

    class ReadOnly:
        def list(self, config: dict[str, Any], prefix: str, cursor: str | None, limit: int) -> dict[str, Any]:
            return {"objects": [], "cursor": None}

        def head(self, config: dict[str, Any], key: str) -> dict[str, Any]:
            raise FileNotFoundError(key)

        def read(self, config: dict[str, Any], key: str, start: int, end: int) -> bytes:
            return b""

    module = Module("community.example.ro", secret="s3cret")
    module.storage_provider("ro", ReadOnly(), name="Read only")
    assert module.storage_manifest()["providers"][0]["capabilities"] == ["list", "head", "read", "range_read"]
    ro = SonaraHarness(module).storage("ro")
    assert ro.write({}, "a", b"abc")[1]["error"] == "not_supported"
    assert ro.copy({}, "a", "b")[0] == 501 and ro.delete({}, "a")[0] == 501 and ro.usage({})[0] == 501
    assert ro.head({}, "a")[1]["error"] == "not_found"  # FileNotFoundError maps to not_found
    assert ro.test({}, "") == (200, {"ok": True, "detail": "Listing works.", "capabilities": {"list": True}})


def test_list_paging() -> None:
    objects = {f"Albums/{n:02d}.flac": bytes([n]) for n in range(25)} | {"Other/z.flac": b"z"}
    _, _, disk = make(MemoryStorage(objects))
    status, first = disk.list(CONFIG, "Albums/", limit=10)
    assert status == 200 and len(first["objects"]) == 10 and first["cursor"] == "Albums/09.flac"
    assert set(first["objects"][0]) >= set(store.OBJECT_FIELDS) and first["objects"][0]["last_modified"].endswith("Z")
    second = disk.list(CONFIG, "Albums/", first["cursor"], 10)[1]
    third = disk.list(CONFIG, "Albums/", second["cursor"], 10)[1]
    assert [len(p["objects"]) for p in (second, third)] == [10, 5] and third["cursor"] is None
    keys = [o["key"] for o in disk.list_all(CONFIG, "Albums/", limit=7)]
    assert keys == sorted(k for k in objects if k.startswith("Albums/"))
    assert len(disk.list_all(CONFIG)) == 26
    assert len(disk.list(CONFIG, "", limit=50_000)[1]["objects"]) == 26  # limits are capped at 1000


def test_copy_delete_usage_and_test() -> None:
    _, _, disk = make()
    status, copied = disk.copy(CONFIG, "Albums/a.flac", "Albums/copy.flac")
    assert status == 200 and copied["key"] == "Albums/copy.flac" and copied["size"] == len(DATA)
    assert disk.delete(CONFIG, "Albums/copy.flac") == (200, {})
    assert disk.usage(CONFIG) == (200, {"used_bytes": len(DATA), "object_count": 2})
    assert disk.test(CONFIG, "Albums/")[1] == {"ok": True, "detail": "In memory.",
                                               "capabilities": {"write": True, "usage": True}}  # fmt: skip


def test_errors_map_to_the_protocol_and_hide_secrets() -> None:
    _, backend, disk = make()
    assert disk.head(CONFIG, "nope")[1]["error"] == "not_found"
    for exc, status, code in ((store.AccessDenied(), 403, "access_denied"), (PermissionError(), 403, "access_denied"),
                              (store.ProviderUnavailable(), 503, "unavailable"), (TimeoutError(), 503, "unavailable"),
                              (store.ObjectArchived(), 409, "archived"), (store.QuotaExceeded(), 507, "quota_exceeded")):  # fmt: skip
        backend.fail = exc
        answer = disk.head(CONFIG, "Albums/a.flac")
        assert (answer[0], answer[1]["error"]) == (status, code)
    backend.fail = store.ProviderUnavailable("https://zoey:hunter2%2Bs%2Fcret@dav.example.org refused the connection")
    assert disk.head(CONFIG, "Albums/a.flac")[1]["message"] == "https://zoey:***@dav.example.org refused the connection"
    backend.fail = RuntimeError("token hunter2+s/cret in a message")
    status, answer = disk.head(CONFIG, "Albums/a.flac")
    assert (status, answer["error"]) == (500, "error") and "hunter2" not in answer["message"]
    status, answer = disk.test(CONFIG)
    assert status == 200 and answer["ok"] is False and "hunter2" not in answer["detail"]
    backend.fail = None
    assert disk.head(CONFIG, "../etc/passwd")[1]["error"] == "invalid_key"
    assert disk.head(CONFIG, "/abs")[1]["error"] == "invalid_key"
    assert disk.list(CONFIG, "a//b")[1]["error"] == "invalid_key"
    assert disk.list(CONFIG, "Albums/")[0] == 200
    # an unknown provider is "unavailable", never "not found" (Sonara must not mark files missing)
    other = StorageHarness(disk.harness, "elsewhere")
    assert other.head(CONFIG, "Albums/a.flac")[1]["error"] == "unavailable"
    module = disk.harness.module
    path, ts = disk.path("rename"), str(int(time.time()))
    assert module.handle_stream("POST", path, {"X-Sonara-Timestamp": ts}, b"{}").status == 501
    head = disk.path("head")
    assert module.handle_stream("GET", head, {"X-Sonara-Timestamp": ts}, b"").status == 405


def test_validate_key() -> None:
    assert store.validate_key("Albums/A b/01 – Song.flac") == "Albums/A b/01 – Song.flac"
    assert store.validate_key("Albums/", prefix=True) == "Albums/"
    assert store.validate_key("", prefix=True) == ""
    for bad in ("", "/a", "a/../b", "a/./b", "a//b", "a/", "a\x00b", "a\nb", "x" * 1025):
        with pytest.raises(store.InvalidKey):
            store.validate_key(bad)


def test_manifest_storage_section() -> None:
    module, _, _ = make(capabilities=["list", "head", "read", "range_read", "write", "delete", "server_side_copy"])
    manifest = Manifest(id="community.example.disk", name="Disk", version="1.0.0", entrypoint="http://disk:8080",
                        capabilities=["storage_integration"], permissions=["storage:adapter"],
                        storage=module.storage_manifest())  # fmt: skip
    assert manifest.check() == []
    assert manifest.storage is not None and manifest.storage["providers"][0]["config_schema"] == SCHEMA
    manifest.permissions, manifest.capabilities = [], []
    assert manifest.check() == ["storage providers need the storage:adapter permission",
                                "storage providers need the storage_integration capability"]  # fmt: skip
    bad = {"providers": [{"key": "X", "name": "", "capabilities": ["list", "teleport"], "max_object_mb": -1,
                          "config_schema": {"Bad": {"type": "string"}}, "extra": 1}], "more": True}  # fmt: skip
    problems = store.check(bad, ["storage:adapter"], ["storage_integration"])
    assert problems == [
        "storage: unknown key more",
        "storage.providers.0: unknown key extra",
        "storage.providers.0.key: 2-32 lower-case letters, digits and _, starting with a letter",
        "storage.providers.0.name: 1-80 characters",
        "storage.providers.0.config_schema.Bad: lower case letters, digits and _",
        "storage.providers.0.config_schema.Bad.title: 1-80 characters",
        "storage.providers.0.capabilities: unknown teleport",
        "storage.providers.0.capabilities: every adapter needs head, read",
        "storage.providers.0.max_object_mb: a whole number of megabytes, 0 for no limit",
    ]
    assert store.check({"providers": []}, ["storage:adapter"], ["storage_integration"]) == [
        "storage.providers: list at least one provider"]  # fmt: skip
    static = store.check(module.storage_manifest(), ["storage:adapter"], ["storage_integration"], "static")
    assert static == ["storage: a static module has no service, so it can't provide storage"]
    with pytest.raises(ValueError, match="storage provider key"):
        module.storage_provider("Bad Key", MemoryStorage(), name="x")
    with pytest.raises(TypeError, match="needs list"):
        module.storage_provider("broken", object(), name="x")


def test_decorator_registration() -> None:
    module = Module("community.example.deco", secret="s3cret")

    @module.storage_provider("deco", name="Decorated", capabilities=["list", "head", "read"])
    class Deco(MemoryStorage):
        pass

    assert module.storage_manifest()["providers"][0]["key"] == "deco"
    assert SonaraHarness(module).storage("deco").list({})[0] == 200


def test_handle_and_handle_raw_serve_storage_calls() -> None:
    module, _, disk = make()
    path, raw = disk.path("head"), json.dumps({"config": CONFIG, "key": "Albums/a.flac"}).encode()
    ts = str(int(time.time()))
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    status, data = module.handle("POST", path, headers, raw)
    assert status == 200 and data["size"] == len(DATA)
    path, raw = disk.path("read"), json.dumps({"config": CONFIG, "key": "Albums/a.flac", "start": 0, "end": 9}).encode()
    headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
    status, answer_headers, body = module.handle_raw("POST", path, headers, raw)
    assert (status, body, answer_headers["Content-Range"]) == (206, DATA[:10], f"bytes 0-9/{len(DATA)}")


def test_the_http_server_streams_uploads_and_reads() -> None:
    module, backend, disk = make()
    server = module.server("127.0.0.1", 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        big = bytes(range(256)) * 20_000  # 5 MB, chunked transfer encoding
        value = store.request_header(CONFIG, "Albums/big.flac", len(big), hashlib.sha256(big).hexdigest())
        path, ts = disk.path("objects"), str(int(time.time()))
        headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, value.encode()),
                   store.REQUEST_HEADER: value}  # fmt: skip

        def chunks() -> Iterator[bytes]:
            for offset in range(0, len(big), 300_000):
                yield big[offset : offset + 300_000]

        answer = httpx.put(base + path, content=chunks(), headers=headers, timeout=30)
        assert answer.status_code == 200, answer.text
        assert backend.objects["Albums/big.flac"][0] == big
        # with Content-Length, and a mismatch refused
        bad = store.request_header(CONFIG, "Albums/bad.flac", 3, hashlib.sha256(b"xyz").hexdigest())
        headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "PUT", path, bad.encode()),
                   store.REQUEST_HEADER: bad}  # fmt: skip
        answer = httpx.put(base + path, content=b"abc", headers=headers, timeout=30)
        assert (answer.status_code, answer.json()["error"]) == (400, "checksum_mismatch")
        # a ranged read
        path = disk.path("read")
        raw = json.dumps({"config": CONFIG, "key": "Albums/big.flac", "start": 4_000_000, "end": None}).encode()
        headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
        with httpx.stream("POST", base + path, content=raw, headers=headers, timeout=30) as response:
            assert response.status_code == 206
            assert response.headers["content-range"] == f"bytes 4000000-{len(big) - 1}/{len(big)}"
            assert response.read() == big[4_000_000:]
        # JSON calls go through the same path
        path, raw = disk.path("list"), json.dumps({"config": CONFIG, "prefix": "Albums/"}).encode()
        headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
        assert len(httpx.post(base + path, content=raw, headers=headers).json()["objects"]) == 3
        # a provider that stops early: the connection closes short, the client notices
        backend.objects["short"] = (b"y" * 100, backend.objects["Albums/a.flac"][1])
        original = backend.read
        backend.read = lambda config, key, start, end: iter([b"y" * 10])  # type: ignore[method-assign]
        path, raw = disk.path("read"), json.dumps({"config": CONFIG, "key": "short"}).encode()
        headers = {"X-Sonara-Timestamp": ts, "X-Sonara-Signature": sign("s3cret", ts, "POST", path, raw)}
        with pytest.raises(httpx.RemoteProtocolError):
            httpx.post(base + path, content=raw, headers=headers, timeout=30)
        backend.read = original  # type: ignore[method-assign]
    finally:
        server.shutdown()
        server.server_close()
