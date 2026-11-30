"""Storage adapters: Sonara stores, reads and streams media through a module (the manifest's ``storage`` section).

    from sonara_sdk import Module
    from sonara_sdk.storage import ListPage, ObjectNotFound, StorageObject

    module = Module("community.example.disk")

    class Disk:
        def list(self, config, prefix, cursor, limit): ...          # -> ListPage (or {objects, cursor})
        def head(self, config, key): ...                            # -> StorageObject, or raise ObjectNotFound
        def read(self, config, key, start, end): ...                # yields bytes start..end (end inclusive)
        def write(self, config, key, stream, size, sha256): ...     # stream: a verified UploadStream
        def copy(self, config, source_key, dest_key): ...
        def delete(self, config, key): ...
        def usage(self, config): ...                                # -> Usage, or None when unknown

    module.storage_provider("disk", Disk(), name="Disk", config_schema={...},
                            capabilities=["list", "head", "read", "range_read", "write", "delete"])
    manifest = {..., "capabilities": ["storage_integration"], "permissions": ["storage:adapter"],
                "storage": module.storage_manifest()}

**Calls.** Sonara signs every call like any other request and sends the location's configuration with each one
(``config``: the provider's ``config_schema`` fields, secrets included). Keys are full object keys under the
adapter's root: the location's prefix is already part of them. JSON calls are ``POST /sonara/v1/storage/<key>/<op>``
for ``test``, ``list``, ``head``, ``copy``, ``delete`` and ``usage``. Two calls carry bytes:

* ``POST …/read`` with ``{config, key, start, end}`` (``end`` inclusive, or null for the rest) answers the bytes:
  ``200`` for the whole object, ``206`` with ``Content-Range`` for a range, ``416`` past the end. The SDK asks the
  provider's ``head`` for the size first, so ``read`` always gets a concrete ``end``.
* ``PUT …/objects``: the body is the object. ``X-Sonara-Storage-Request`` is ``base64url(JSON {config, key, size,
  sha256})`` and the signature covers ``"<ts>.PUT.<path>.<that header value>"`` instead of the body. The SDK keeps the
  upload in a temporary file (memory below 8 MiB) while hashing it, and calls ``write`` only when its size and SHA-256
  match the header; otherwise it answers 400 and keeps nothing.

**Errors.** Raise :class:`ObjectNotFound` (404 ``not_found``), :class:`AccessDenied` (403 ``access_denied``) or
:class:`ProviderUnavailable` (503 ``unavailable``), and the others below; ``FileNotFoundError``, ``PermissionError``,
``TimeoutError`` and ``ConnectionError`` map the same way. Messages go back to Sonara with every secret value of the
configuration replaced by ``***``; write them for administrators, without credentials.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import io
import json
import logging
import re
import tempfile
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import IO, TYPE_CHECKING, Any, Protocol
from urllib.parse import quote

from sonara_sdk.manifest import CONFIG_KEY, MAX_CONFIG_FIELDS, _config_field_problems

if TYPE_CHECKING:
    from sonara_sdk.module import Module

logger = logging.getLogger("sonara_sdk.storage")

PERMISSION = "storage:adapter"
CAPABILITY = "storage_integration"
PATH = "/storage/{key}/{operation}"  # under /sonara/v1, called by Sonara
KEY = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
PROVIDER_KEYS = ("key", "name", "description", "config_schema", "capabilities", "max_object_mb")
CAPABILITIES = ("list", "head", "read", "range_read", "write", "delete", "server_side_copy", "usage")
REQUIRED_CAPABILITIES = ("list", "head", "read")
MAX_PROVIDERS = 10
NAME_MAX, DESCRIPTION_MAX = 80, 300
MAX_OBJECT_MB = 10_000_000  # the largest max_object_mb a manifest may declare (0 means no limit)
JSON_OPERATIONS = ("test", "list", "head", "copy", "delete", "usage")
OPERATIONS = (*JSON_OPERATIONS, "read", "objects")
REQUEST_HEADER = "X-Sonara-Storage-Request"
REQUEST_FIELDS = ("config", "key", "size", "sha256")
OBJECT_FIELDS = ("key", "size", "etag", "last_modified", "version")
MAX_LIST = 1000  # objects per list page
MAX_KEY_BYTES = 1024
MAX_JSON_RESPONSE = 1_000_000  # Sonara refuses larger JSON answers
MAX_JSON_REQUEST = 2_000_000
CHUNK = 1024 * 1024
SPOOL_MEMORY = 8 * 1024 * 1024
# error code -> HTTP status; every error answer is {"error": code, "message": text}
ERRORS = {"invalid_request": 400, "invalid_key": 400, "checksum_mismatch": 400, "size_mismatch": 400,
          "bad_signature": 401, "access_denied": 403, "not_found": 404, "method_not_allowed": 405, "archived": 409,
          "precondition_failed": 412, "too_large": 413, "invalid_range": 416, "error": 500, "not_supported": 501,
          "unavailable": 503, "quota_exceeded": 507}  # fmt: skip


# --- errors --------------------------------------------------------------------------------------------------
class StorageError(Exception):
    """A storage failure with a protocol error code. The message reaches Sonara (secrets redacted)."""

    code = "error"
    default = "The storage adapter failed."

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message or self.default)
        self.message = message or self.default

    @property
    def status(self) -> int:
        return ERRORS.get(self.code, 500)


class InvalidRequest(StorageError):
    code, default = "invalid_request", "The request is invalid."


class InvalidKey(StorageError):
    code, default = "invalid_key", "The object key isn't allowed."


class AccessDenied(StorageError):
    code, default = "access_denied", "The storage service refused access. Check the credentials and permissions."


class ObjectNotFound(StorageError):
    code, default = "not_found", "The object doesn't exist."


class ObjectArchived(StorageError):
    code, default = "archived", "The object is archived and must be restored before it can be read."


class PreconditionFailed(StorageError):
    code, default = "precondition_failed", "The storage service refused the change."


class SizeMismatch(StorageError):
    code, default = "size_mismatch", "The upload's size doesn't match; nothing was kept."


class ChecksumMismatch(StorageError):
    code, default = "checksum_mismatch", "The upload's SHA-256 doesn't match; nothing was kept."


class TooLarge(StorageError):
    code, default = "too_large", "The object is larger than this adapter accepts."


class NotSupported(StorageError):
    code, default = "not_supported", "This adapter doesn't support that operation."


class ProviderUnavailable(StorageError):
    code, default = "unavailable", "The storage service can't be reached right now."


class QuotaExceeded(StorageError):
    code, default = "quota_exceeded", "The storage service has no space left for this object."


def _from_builtin(exc: BaseException) -> StorageError | None:
    if isinstance(exc, StorageError):
        return exc
    if isinstance(exc, FileNotFoundError):
        return ObjectNotFound()
    if isinstance(exc, PermissionError):
        return AccessDenied()
    if isinstance(exc, TimeoutError | ConnectionError):
        return ProviderUnavailable()
    return None


# --- values --------------------------------------------------------------------------------------------------
def iso(value: datetime | str | None) -> str | None:
    """A timestamp as Sonara reads it: ISO 8601 in UTC (``2026-11-30T01:02:03Z``)."""
    if value is None or isinstance(value, str):
        return value
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True, slots=True)
class StorageObject:
    """One object. ``etag`` is opaque (Sonara never treats it as a checksum); ``last_modified`` is UTC."""

    key: str
    size: int
    last_modified: datetime | str | None = None
    etag: str | None = None
    version: str | None = None
    storage_class: str | None = None
    archived: bool = False
    content_type: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"key": self.key, "size": int(self.size), "etag": self.etag,
                               "last_modified": iso(self.last_modified), "version": self.version}  # fmt: skip
        if self.storage_class:
            out["storage_class"] = self.storage_class
        if self.archived:
            out["archived"] = True
        if self.content_type:
            out["content_type"] = self.content_type
        return out


@dataclass(slots=True)
class ListPage:
    """A page of ``list``: up to ``limit`` objects and the cursor for the next page (None at the end)."""

    objects: list[StorageObject | dict[str, Any]] = field(default_factory=list)
    cursor: str | None = None


@dataclass(frozen=True, slots=True)
class Usage:
    used_bytes: int
    object_count: int | None = None


@dataclass(slots=True)
class TestResult:
    """What ``test`` found. ``capabilities`` are the ones the test checked: ``{"write": True, "usage": False}``."""

    __test__ = False  # not a pytest test class

    ok: bool
    detail: str = ""
    capabilities: dict[str, bool] = field(default_factory=dict)


class UploadStream:
    """The verified bytes of an upload: a seekable, read-only file object. Iterating yields 1 MiB chunks from the
    current position, so ``httpx`` can send it as a request body. ``sha256`` is lower-case hex."""

    def __init__(self, file: IO[bytes], size: int, sha256: str) -> None:
        self._file, self.size, self.sha256 = file, size, sha256
        self._file.seek(0)

    def read(self, n: int = -1) -> bytes:
        return self._file.read(n)

    def readinto(self, buffer: bytearray | memoryview) -> int:
        data = self._file.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        return self._file.seek(offset, whence)

    def tell(self) -> int:
        return self._file.tell()

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def __iter__(self) -> Iterator[bytes]:
        while chunk := self._file.read(CHUNK):
            yield chunk

    def chunks(self, size: int = CHUNK) -> Iterator[bytes]:
        """Every chunk from the start of the object."""
        self._file.seek(0)
        while chunk := self._file.read(size):
            yield chunk

    def close(self) -> None:
        self._file.close()


class StorageProvider(Protocol):
    """What :meth:`Module.storage_provider` needs: ``list``, ``head`` and ``read``. ``test``, ``write``, ``copy``,
    ``delete`` and ``usage`` are optional (missing ones answer ``not_supported``; ``test`` defaults to a list)."""

    def list(self, config: dict[str, Any], prefix: str, cursor: str | None, limit: int) -> Any: ...

    def head(self, config: dict[str, Any], key: str) -> Any: ...

    def read(self, config: dict[str, Any], key: str, start: int, end: int) -> Any: ...


# --- keys ----------------------------------------------------------------------------------------------------
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def validate_key(key: Any, *, prefix: bool = False) -> str:
    """A safe object key (or list prefix with ``prefix=True``): relative POSIX, no ``.`` or ``..`` segments, no empty
    segments, no leading ``/``, no control characters, at most 1024 bytes. Raises :class:`InvalidKey`."""
    if not isinstance(key, str) or (not key and not prefix):
        raise InvalidKey("The object key is missing.")
    if len(key.encode("utf-8")) > MAX_KEY_BYTES:
        raise InvalidKey("The object key is longer than 1024 bytes.")
    if key.startswith("/") or _CONTROL.search(key):
        raise InvalidKey("The object key must be a relative path without control characters.")
    segments = key.split("/")
    if prefix and segments[-1] == "":
        segments = segments[:-1]  # a prefix may end with /
    if any(s in ("", ".", "..") for s in segments):
        raise InvalidKey("The object key can't have empty, . or .. segments.")
    return key


# --- the manifest --------------------------------------------------------------------------------------------
def provider_spec(key: str, *, name: str, description: str = "", config_schema: dict[str, Any] | None = None,
                  capabilities: Iterable[str] = (), max_object_mb: int = 0) -> dict[str, Any]:  # fmt: skip
    """One entry of the manifest's ``storage.providers``."""
    return {"key": key, "name": name, "description": description, "config_schema": dict(config_schema or {}),
            "capabilities": list(capabilities), "max_object_mb": max_object_mb}  # fmt: skip


def check(storage: Any, permissions: list[str], capabilities: list[str], runtime: str = "container") -> list[str]:
    """Problems Sonara would refuse in a manifest's ``storage`` section (empty when it looks fine)."""
    problems: list[str] = []
    if storage is None:
        if CAPABILITY in capabilities:
            problems.append(f"capabilities: {CAPABILITY} needs the storage section (storage.providers)")
        if PERMISSION in permissions:
            problems.append(f"permissions: {PERMISSION} needs the storage section (storage.providers)")
        return problems
    if not isinstance(storage, dict):
        return ["storage: an object with providers"]
    problems += [f"storage: unknown key {k}" for k in storage if k != "providers"]
    if runtime == "static":
        problems.append("storage: a static module has no service, so it can't provide storage")
    if PERMISSION not in permissions:
        problems.append(f"storage providers need the {PERMISSION} permission")
    if CAPABILITY not in capabilities:
        problems.append(f"storage providers need the {CAPABILITY} capability")
    providers = storage.get("providers")
    if not isinstance(providers, list) or not providers:
        return [*problems, "storage.providers: list at least one provider"]
    if len(providers) > MAX_PROVIDERS:
        problems.append(f"storage.providers: at most {MAX_PROVIDERS}")
    keys = [p.get("key") for p in providers if isinstance(p, dict)]
    if len(set(keys)) != len(keys):
        problems.append("storage.providers: a key is used twice")
    for n, provider in enumerate(providers):
        where = f"storage.providers.{n}"
        if not isinstance(provider, dict):
            problems.append(f"{where}: an object")
            continue
        problems += _provider_problems(where, provider)
    return problems


def _provider_problems(where: str, provider: dict[str, Any]) -> list[str]:
    problems = [f"{where}: unknown key {k}" for k in provider if k not in PROVIDER_KEYS]
    if not KEY.fullmatch(str(provider.get("key", ""))):
        problems.append(f"{where}.key: 2-32 lower-case letters, digits and _, starting with a letter")
    name = provider.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= NAME_MAX:
        problems.append(f"{where}.name: 1-{NAME_MAX} characters")
    description = provider.get("description")
    if description is not None and (not isinstance(description, str) or len(description) > DESCRIPTION_MAX):
        problems.append(f"{where}.description: at most {DESCRIPTION_MAX} characters")
    schema = provider.get("config_schema", {})
    if not isinstance(schema, dict):
        problems.append(f"{where}.config_schema: an object of settings")
    else:
        if len(schema) > MAX_CONFIG_FIELDS:
            problems.append(f"{where}.config_schema: at most {MAX_CONFIG_FIELDS} settings")
        for key, spec in schema.items():
            here = f"{where}.config_schema.{key}"
            if not isinstance(key, str) or not CONFIG_KEY.fullmatch(key):
                problems.append(f"{here}: lower case letters, digits and _")
            if not isinstance(spec, dict):
                problems.append(f"{here}: an object with type and title")
                continue
            problems += _config_field_problems(here, spec)
    capabilities = provider.get("capabilities")
    if not isinstance(capabilities, list) or not all(isinstance(c, str) for c in capabilities):
        problems.append(f"{where}.capabilities: a list of {', '.join(CAPABILITIES)}")
    else:
        problems += [f"{where}.capabilities: unknown {c}" for c in capabilities if c not in CAPABILITIES]
        if len(set(capabilities)) != len(capabilities):
            problems.append(f"{where}.capabilities: a capability is listed twice")
        missing = [c for c in REQUIRED_CAPABILITIES if c not in capabilities]
        if missing:
            problems.append(f"{where}.capabilities: every adapter needs {', '.join(missing)}")
    limit = provider.get("max_object_mb", 0)
    if not isinstance(limit, int) or isinstance(limit, bool) or not 0 <= limit <= MAX_OBJECT_MB:
        problems.append(f"{where}.max_object_mb: a whole number of megabytes, 0 for no limit")
    return problems


# --- the request header of uploads ---------------------------------------------------------------------------
def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def request_header(config: dict[str, Any], key: str, size: int, sha256: str | bytes) -> str:
    """The ``X-Sonara-Storage-Request`` value of an upload (``sha256`` as bytes or lower-case hex)."""
    digest = sha256.hex() if isinstance(sha256, bytes) else sha256
    body = json.dumps({"config": config, "key": key, "size": size, "sha256": digest}, separators=(",", ":"),
                      ensure_ascii=False)  # fmt: skip
    return _b64url(body.encode("utf-8"))


def decode_request_header(value: str) -> dict[str, Any]:
    """The JSON of an ``X-Sonara-Storage-Request`` value (base64url, padding optional). Raises InvalidRequest."""
    try:
        raw = base64.urlsafe_b64decode(value.strip() + "=" * (-len(value.strip()) % 4))
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, binascii.Error, UnicodeDecodeError) as exc:
        raise InvalidRequest(f"{REQUEST_HEADER} isn't base64url-encoded JSON.") from exc
    if not isinstance(data, dict):
        raise InvalidRequest(f"{REQUEST_HEADER} isn't a JSON object.")
    return data


def parse_sha256(value: Any) -> str:
    """A SHA-256 as lower-case hex, from hex (canonical) or base64. Raises InvalidRequest."""
    if isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{64}", value):
        return value.lower()
    if isinstance(value, str) and len(value) in (43, 44):
        with contextlib.suppress(ValueError, binascii.Error):
            raw = base64.b64decode(
                value + "=" * (-len(value) % 4), altchars=b"-_" if "-" in value or "_" in value else None
            )
            if len(raw) == 32:
                return raw.hex()
    raise InvalidRequest("sha256 is the object's SHA-256 in lower-case hex.")


# --- serving the protocol ------------------------------------------------------------------------------------
@dataclass(slots=True)
class Registered:
    spec: dict[str, Any]
    provider: Any


@dataclass(slots=True)
class Response:
    """A storage answer: status, headers and the body as chunks (``close`` releases what the body holds)."""

    status: int
    headers: dict[str, str]
    body: Iterable[bytes]
    close: Callable[[], None] | None = None

    def read(self) -> bytes:
        try:
            return b"".join(self.body)
        finally:
            if self.close is not None:
                self.close()


class StreamFailed(Exception):
    """The provider failed after the answer started; the connection must be closed (the client sees it short)."""


def _json(status: int, data: dict[str, Any]) -> Response:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return Response(status, {"Content-Type": "application/json", "Content-Length": str(len(raw))}, [raw])


def error(code: str, message: str) -> Response:
    return _json(ERRORS.get(code, 500), {"error": code, "message": message})


def _secret_values(spec: dict[str, Any], config: dict[str, Any]) -> list[str]:
    """Secret values of the configuration: fields marked secret, and fields whose names say they are."""
    schema = spec.get("config_schema") or {}
    hints = ("password", "secret", "token", "key", "passphrase", "credential", "sas")
    out = []
    for name, value in config.items():
        marked = isinstance(schema.get(name), dict) and schema[name].get("secret") is True
        if (marked or any(h in name.lower() for h in hints)) and isinstance(value, str) and len(value) >= 4:
            out.append(value)
    return out


def redact(text: str, secrets: Iterable[str]) -> str:
    """``text`` with every secret (and its URL-encoded form) replaced by ``***``."""
    for secret in sorted(set(secrets), key=len, reverse=True):
        for form in {secret, quote(secret, safe=""), quote(secret, safe="/:")}:
            if form:
                text = text.replace(form, "***")
    return text


def _plain_object(value: Any) -> dict[str, Any]:
    if isinstance(value, StorageObject):
        return value.to_dict()
    if isinstance(value, dict):
        out = dict(value)
        out["last_modified"] = iso(out.get("last_modified"))
        return out
    raise TypeError("a storage provider must return a StorageObject or a dict")


def _number(value: Any, name: str, *, default: int | None = None) -> int | None:
    if value is None:
        return default
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise InvalidRequest(f"{name} is a whole number of bytes, 0 or more.")
    return value


def _chunks(value: Any) -> Iterator[bytes]:
    """A provider's read answer (bytes, an iterable of bytes, or a file object) as chunks."""
    if isinstance(value, bytes | bytearray | memoryview):
        yield bytes(value)
        return
    read = getattr(value, "read", None)
    if callable(read):
        while chunk := read(CHUNK):
            yield bytes(chunk)
        return
    for chunk in value:
        yield bytes(chunk)


def _close_quietly(value: Any) -> None:
    close = getattr(value, "close", None)
    if callable(close):
        with contextlib.suppress(Exception):
            close()


def _body_chunks(body: Any) -> Iterator[bytes]:
    if body is None:
        return
    if isinstance(body, bytes | bytearray | memoryview):
        if body:
            yield bytes(body)
        return
    read = getattr(body, "read", None)
    if callable(read):
        while chunk := read(CHUNK):
            yield bytes(chunk)
        return
    for chunk in body:
        if chunk:
            yield bytes(chunk)


def _read_bytes(body: Any) -> bytes:
    if isinstance(body, bytes):
        raw = body
    else:
        buffer = bytearray()
        for chunk in _body_chunks(body):
            buffer += chunk
            if len(buffer) > MAX_JSON_REQUEST:
                break
        raw = bytes(buffer)
    if len(raw) > MAX_JSON_REQUEST:
        raise TooLarge("The request is too large.")
    return raw


def _parse_json(raw: bytes) -> dict[str, Any]:
    try:
        data = json.loads(raw) if raw else {}
    except ValueError as exc:
        raise InvalidRequest("The request isn't JSON.") from exc
    if not isinstance(data, dict):
        raise InvalidRequest("The request isn't a JSON object.")
    return data


def handle(module: Module, method: str, path: str, headers: dict[str, str], body: Any) -> Response:
    """Serve one storage call (``path`` as received, query string included; ``body`` as bytes, a file object or an
    iterable of chunks). Used by :meth:`Module.handle_stream` and the built-in server."""
    from sonara_sdk.module import PREFIX, verify

    method = method.upper()
    target = path.partition("?")[0]
    parts = target[len(PREFIX) :].split("/") if target.startswith(PREFIX) else []
    if len(parts) != 4 or parts[1] != "storage":
        return error("not_supported", "Unknown storage call.")
    provider_key, operation = parts[2], parts[3]
    if operation not in OPERATIONS:
        return error("not_supported", f"Unknown storage operation {operation!r}.")
    if method != ("PUT" if operation == "objects" else "POST"):
        return error("method_not_allowed", f"{operation} takes {'PUT' if operation == 'objects' else 'POST'}.")
    lower = {k.lower(): v for k, v in headers.items()}
    if operation == "objects":  # the signature covers the request header, not the bytes
        signed = lower.get(REQUEST_HEADER.lower(), "").encode("utf-8")
    else:
        try:
            signed = _read_bytes(body)
        except StorageError as exc:
            return error(exc.code, exc.message)
        except Exception:  # the connection broke while the body arrived
            return error("invalid_request", "The request body couldn't be read.")
    if module.secret is None or not verify(module.secret, headers, method, path, signed):
        return error("bad_signature", "The request isn't signed by Sonara (or it's older than five minutes).")
    registered = module._storage.get(provider_key)
    if registered is None:
        # never 404: Sonara must not take a missing provider for a missing object
        return error("unavailable", f"This module has no storage provider {provider_key!r}.")
    config: dict[str, Any] = {}
    try:
        data = decode_request_header(signed.decode("utf-8")) if operation == "objects" else _parse_json(signed)
        raw_config = data.get("config")
        config = raw_config if isinstance(raw_config, dict) else {}
        return _dispatch(registered, operation, data, config, lower, body)
    except Exception as exc:
        return _failure(registered, operation, config, exc)


def _failure(registered: Registered, operation: str, config: dict[str, Any], exc: Exception) -> Response:
    secrets = _secret_values(registered.spec, config)
    mapped = _from_builtin(exc)
    if mapped is not None:
        message = redact(mapped.message, secrets)[:500]
        if operation == "test":
            return _json(200, {"ok": False, "detail": message, "capabilities": {}})
        return error(mapped.code, message)
    # an unexpected failure: log and answer without a traceback (tracebacks can hold secrets)
    detail = redact(f"{type(exc).__name__}: {exc}", secrets)[:300]
    logger.warning("storage call failed", extra={"operation": operation, "error": detail})
    if operation == "test":
        return _json(200, {"ok": False, "detail": detail, "capabilities": {}})
    return error("error", detail)


def _dispatch(registered: Registered, operation: str, data: dict[str, Any], config: dict[str, Any],
              headers: dict[str, str], body: Any) -> Response:  # fmt: skip
    provider, spec = registered.provider, registered.spec
    if operation == "test":
        prefix = validate_key(data.get("prefix") or "", prefix=True)
        return _json(200, _test_answer(provider, config, prefix))
    if operation == "list":
        prefix = validate_key(data.get("prefix") or "", prefix=True)
        cursor = data.get("cursor")
        if cursor is not None and not isinstance(cursor, str):
            raise InvalidRequest("cursor is a string or null.")
        limit = _number(data.get("limit"), "limit", default=MAX_LIST) or MAX_LIST
        page = provider.list(config, prefix, cursor or None, max(1, min(limit, MAX_LIST)))
        if isinstance(page, ListPage):
            objects, next_cursor = page.objects, page.cursor
        elif isinstance(page, dict):
            objects, next_cursor = list(page.get("objects") or []), page.get("cursor")
        else:
            objects, next_cursor = list(page[0]), page[1]
        answer = {"objects": [_plain_object(o) for o in objects], "cursor": next_cursor or None}
        return _json(200, answer)
    if operation == "head":
        return _json(200, _plain_object(provider.head(config, validate_key(data.get("key")))))
    if operation == "read":
        return _read(provider, config, data)
    if operation == "objects":
        return _write(provider, spec, config, data, headers, body)
    if operation == "copy":
        source, dest = validate_key(data.get("source_key")), validate_key(data.get("dest_key"))
        copy = getattr(provider, "copy", None)
        if not callable(copy):
            raise NotSupported("This adapter can't copy objects.")
        result = copy(config, source, dest)
        return _json(200, _plain_object(result if result is not None else provider.head(config, dest)))
    if operation == "delete":
        key = validate_key(data.get("key"))
        delete = getattr(provider, "delete", None)
        if not callable(delete):
            raise NotSupported("This adapter can't delete objects.")
        delete(config, key)
        return _json(200, {})
    usage = getattr(provider, "usage", None)
    result = usage(config) if callable(usage) else None
    if result is None:
        raise NotSupported("This adapter can't report its usage.")
    if isinstance(result, Usage):
        return _json(200, {"used_bytes": result.used_bytes, "object_count": result.object_count})
    return _json(200, {"used_bytes": int(result["used_bytes"]), "object_count": result.get("object_count")})


def _test_answer(provider: Any, config: dict[str, Any], prefix: str) -> dict[str, Any]:
    test = getattr(provider, "test", None)
    if not callable(test):  # the default test: list one object
        provider.list(config, prefix, None, 1)
        return {"ok": True, "detail": "Listing works.", "capabilities": {"list": True}}
    result = test(config, prefix)
    if result is None or result is True:
        return {"ok": True, "detail": "", "capabilities": {}}
    if result is False:
        return {"ok": False, "detail": "The test failed.", "capabilities": {}}
    if isinstance(result, TestResult):
        ok, detail, capabilities = result.ok, result.detail, result.capabilities
    else:
        ok, detail, capabilities = bool(result.get("ok")), str(result.get("detail") or ""), result.get("capabilities")
    if isinstance(capabilities, list | tuple | set):
        capabilities = dict.fromkeys(capabilities, True)
    return {"ok": ok, "detail": detail, "capabilities": {str(k): bool(v) for k, v in (capabilities or {}).items()}}


def _etag_header(etag: str) -> str:
    return etag if etag.startswith(('"', 'W/"')) else f'"{etag}"'


def _read(provider: Any, config: dict[str, Any], data: dict[str, Any]) -> Response:
    key = validate_key(data.get("key"))
    start = _number(data.get("start"), "start", default=0) or 0
    end = _number(data.get("end"), "end")
    ranged = start > 0 or end is not None
    info = _plain_object(provider.head(config, key))
    size = int(info.get("size") or 0)
    if size == 0 and not ranged:
        headers = {"Content-Type": "application/octet-stream", "Content-Length": "0", "Accept-Ranges": "bytes"}
        return Response(200, headers, [])
    if start >= size or (end is not None and end < start):
        answer = error("invalid_range", f"The range starts past the end of the object ({size} bytes).")
        answer.headers["Content-Range"] = f"bytes */{size}"
        return answer
    last = size - 1 if end is None else min(end, size - 1)
    length = last - start + 1
    source = provider.read(config, key, start, last)
    chunks = _chunks(source)
    try:
        first = next(chunks, b"")  # errors before the first byte still get their own status
    except BaseException:
        _close_quietly(source)
        raise
    headers = {"Content-Type": "application/octet-stream", "Content-Length": str(length), "Accept-Ranges": "bytes"}
    if ranged:
        headers["Content-Range"] = f"bytes {start}-{last}/{size}"
    if info.get("etag"):
        headers["ETag"] = _etag_header(str(info["etag"]))

    def body() -> Iterator[bytes]:
        sent = 0
        try:
            for chunk in _prepend(first, chunks):
                if sent + len(chunk) > length:
                    chunk = chunk[: length - sent]
                if chunk:
                    sent += len(chunk)
                    yield chunk
                if sent >= length:
                    return
        except Exception as exc:
            raise StreamFailed(f"the read stopped after {sent} of {length} bytes: {type(exc).__name__}") from None
        if sent < length:
            raise StreamFailed(f"the provider sent {sent} of {length} bytes")

    return Response(206 if ranged else 200, headers, body(), close=lambda: _close_quietly(source))


def _prepend(first: bytes, rest: Iterator[bytes]) -> Iterator[bytes]:
    if first:
        yield first
    yield from rest


def _write(provider: Any, spec: dict[str, Any], config: dict[str, Any], data: dict[str, Any],
           headers: dict[str, str], body: Any) -> Response:  # fmt: skip
    key = validate_key(data.get("key"))
    size = _number(data.get("size"), "size")
    if size is None:
        raise InvalidRequest("size is required.")
    expected = parse_sha256(data.get("sha256"))
    limit = int(spec.get("max_object_mb") or 0)
    if limit and size > limit * 1024 * 1024:
        raise TooLarge(f"The object is larger than {limit} MB, the most this adapter accepts.")
    declared = headers.get("content-length")
    if declared is not None and declared.strip() != str(size):
        raise SizeMismatch(f"Content-Length isn't the declared size ({size} bytes); nothing was kept.")
    write = getattr(provider, "write", None)
    if not callable(write):
        raise NotSupported("This adapter can't write objects.")
    spool = tempfile.SpooledTemporaryFile(max_size=SPOOL_MEMORY)  # noqa: SIM115 - closed in finally
    try:
        digest, received = hashlib.sha256(), 0
        for chunk in _body_chunks(body):
            received += len(chunk)
            if received > size:
                raise SizeMismatch(f"The upload is larger than the declared {size} bytes; nothing was kept.")
            digest.update(chunk)
            spool.write(chunk)
        if received != size:
            raise SizeMismatch(f"Received {received} of {size} bytes; nothing was kept.")
        if digest.hexdigest() != expected:
            raise ChecksumMismatch()
        stream = UploadStream(spool, size, expected)
        result = write(config, key, stream, size, expected)
        return _json(200, _plain_object(result if result is not None else provider.head(config, key)))
    finally:
        spool.close()
