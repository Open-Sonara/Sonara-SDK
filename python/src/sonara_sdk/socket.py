"""Sonara's real-time WebSocket (``/api/v1/ws``) with only the standard library.

    from sonara_sdk import socket_events

    for event in socket_events("https://music.example.org", "snr_…", channels=["library"]):
        print(event["type"], event["payload"])

:func:`socket_events` subscribes, yields events (and ``resync`` messages, after which a client should fetch the
state again), and reconnects with the last ``seq`` so the server replays what was missed. :class:`SonaraSocket` is
the connection itself, for clients that also send messages. A key opens the socket when it has any channel's scope;
each channel then needs its own (``playback:read``, ``library:read``, ``playlists:read``, ``downloads:read``). A
module's service key receives what its grants cover: library events, its own downloads, and the playback and
playlist events of people who share their activity with modules (each carrying their ``user_id``).

This is a small RFC 6455 client: text messages, fragmented messages, ping/pong and close; no extensions.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import os
import socket
import ssl
import struct
import time
from collections.abc import Iterator
from typing import Any, Self
from urllib.parse import urlsplit

from sonara_sdk.client import SonaraAPIError

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_MESSAGE = 16 * 1024 * 1024
TEXT, BINARY, CLOSE, PING, PONG, CONTINUATION = 0x1, 0x2, 0x8, 0x9, 0xA, 0x0
SKIPPED = frozenset({"hello", "snapshot", "ping", "pong", "subscribed"})


class WebSocketError(Exception):
    """The connection failed or broke the protocol."""


class ConnectionClosed(WebSocketError):
    """The other side closed the connection (``code``, ``reason``)."""

    def __init__(self, code: int | None, reason: str = "") -> None:
        super().__init__(f"closed ({code}) {reason}".strip())
        self.code, self.reason = code, reason


def accept_key(key: str) -> str:
    """``Sec-WebSocket-Accept`` for a ``Sec-WebSocket-Key``."""
    return base64.b64encode(hashlib.sha1((key + GUID).encode(), usedforsecurity=False).digest()).decode()


def encode_frame(opcode: int, payload: bytes, *, mask: bool, fin: bool = True) -> bytes:
    """One frame. Clients mask what they send; servers don't."""
    head = bytes([(0x80 if fin else 0) | opcode])
    length = len(payload)
    bit = 0x80 if mask else 0
    if length < 126:
        head += bytes([bit | length])
    elif length < 1 << 16:
        head += bytes([bit | 126]) + struct.pack("!H", length)
    else:
        head += bytes([bit | 127]) + struct.pack("!Q", length)
    if not mask:
        return head + payload
    key = os.urandom(4)
    return head + key + bytes(b ^ key[i % 4] for i, b in enumerate(payload))


class FrameReader:
    """Frames from a byte stream, fed as it arrives: ``feed(data)`` then ``frames()`` → ``(fin, opcode, payload)``."""

    def __init__(self, *, max_size: int = MAX_MESSAGE) -> None:
        self.buffer = bytearray()
        self.max_size = max_size

    def feed(self, data: bytes) -> None:
        self.buffer += data

    def frames(self) -> Iterator[tuple[bool, int, bytes]]:
        while True:
            frame = self._next()
            if frame is None:
                return
            yield frame

    def _next(self) -> tuple[bool, int, bytes] | None:
        buf = self.buffer
        if len(buf) < 2:
            return None
        fin, opcode = bool(buf[0] & 0x80), buf[0] & 0x0F
        masked, length = bool(buf[1] & 0x80), buf[1] & 0x7F
        offset = 2
        if length == 126:
            if len(buf) < 4:
                return None
            length, offset = struct.unpack("!H", bytes(buf[2:4]))[0], 4
        elif length == 127:
            if len(buf) < 10:
                return None
            length, offset = struct.unpack("!Q", bytes(buf[2:10]))[0], 10
        if length > self.max_size:
            raise WebSocketError(f"a frame of {length} bytes is too large")
        key = b""
        if masked:
            if len(buf) < offset + 4:
                return None
            key, offset = bytes(buf[offset : offset + 4]), offset + 4
        if len(buf) < offset + length:
            return None
        payload = bytes(buf[offset : offset + length])
        del buf[: offset + length]
        if masked:
            payload = bytes(b ^ key[i % 4] for i, b in enumerate(payload))
        return fin, opcode, payload


class MessageAssembler:
    """Joins fragmented messages; ``add()`` returns ``(opcode, payload)`` once a message is complete."""

    def __init__(self, *, max_size: int = MAX_MESSAGE) -> None:
        self.opcode: int | None = None
        self.parts: list[bytes] = []
        self.size = 0
        self.max_size = max_size

    def add(self, fin: bool, opcode: int, payload: bytes) -> tuple[int, bytes] | None:
        if opcode >= CLOSE:  # control frames are never fragmented
            return opcode, payload
        if opcode == CONTINUATION:
            if self.opcode is None:
                raise WebSocketError("a continuation without a message")
        else:
            if self.opcode is not None:
                raise WebSocketError("a new message before the last one ended")
            self.opcode = opcode
        self.parts.append(payload)
        self.size += len(payload)
        if self.size > self.max_size:
            raise WebSocketError("message too large")
        if not fin:
            return None
        done = (self.opcode, b"".join(self.parts))
        self.opcode, self.parts, self.size = None, [], 0
        return done


def _check_handshake(status: int, headers: dict[str, str], key: str) -> None:
    if status != 101:
        code = "unauthorized" if status in (401, 403) else "http_error"
        raise SonaraAPIError(status, code, "the WebSocket was refused (check the key and its scopes)")
    if headers.get("sec-websocket-accept") != accept_key(key):
        raise WebSocketError("the server's handshake doesn't match")


def _heard(message: dict[str, Any] | None) -> dict[str, Any]:
    """A message, or the end of a connection that went quiet for longer than its heartbeat."""
    if message is None:
        raise ConnectionClosed(None, "no heartbeat")
    return message


def _endpoint(base_url: str, path: str) -> tuple[str, int, bool, str, str]:
    """(host, port, tls, request path, Host header) of ``<base>/api/v1/ws``."""
    parts = urlsplit(base_url.rstrip("/"))
    tls = parts.scheme in ("https", "wss")
    if parts.scheme not in ("http", "https", "ws", "wss") or not parts.hostname:
        raise ValueError("base_url: an http(s) address such as https://music.example.org")
    port = parts.port or (443 if tls else 80)
    root = parts.path.rstrip("/")
    root = root if root.endswith("/api/v1") else root + "/api/v1"
    host = parts.hostname if ":" not in parts.hostname else f"[{parts.hostname}]"
    header = host if parts.port is None else f"{host}:{port}"
    return parts.hostname, port, tls, root + path, header


class SonaraSocket:
    """One WebSocket connection to Sonara (``/api/v1/ws``) with an API key.

    ``connect()`` returns the server's ``hello`` (``version``, ``seq``, ``heartbeat_s``, ``reconnect``,
    ``channels``) and keeps its ``snapshot``; then ``subscribe()``, ``receive()`` messages, ``ping()``, ``close()``.
    Also a context manager (connects on enter).
    """

    def __init__(self, base_url: str, api_key: str, *, timeout: float = 10.0,
                 user_agent: str = "sonara-sdk-python/1.0", ssl_context: ssl.SSLContext | None = None) -> None:  # fmt: skip
        self.base_url, self.api_key, self.timeout, self.user_agent = base_url, api_key, timeout, user_agent
        self.ssl_context = ssl_context
        self.hello: dict[str, Any] = {}
        self.snapshot: dict[str, Any] = {}
        self._sock: socket.socket | None = None
        self._reader = FrameReader()
        self._messages = MessageAssembler()
        self._pending: list[dict[str, Any]] = []

    def __enter__(self) -> Self:
        self.connect()
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    @property
    def connected(self) -> bool:
        return self._sock is not None

    def connect(self) -> dict[str, Any]:
        host, port, tls, path, header = _endpoint(self.base_url, "/ws")
        raw = socket.create_connection((host, port), timeout=self.timeout)
        try:
            if tls:
                context = self.ssl_context or ssl.create_default_context()
                raw = context.wrap_socket(raw, server_hostname=host)
            key = base64.b64encode(os.urandom(16)).decode()
            request = (f"GET {path} HTTP/1.1\r\nHost: {header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                       f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                       f"Authorization: Bearer {self.api_key}\r\nUser-Agent: {self.user_agent}\r\n\r\n")  # fmt: skip
            raw.sendall(request.encode())
            status, headers, rest = self._handshake(raw)
            _check_handshake(status, headers, key)
        except BaseException:
            raw.close()
            raise
        self._sock = raw
        self._reader.feed(rest)
        hello = self._next_message(self.timeout)
        if hello is None or hello.get("type") != "hello":
            self.close()
            raise WebSocketError("no hello from the server")
        self.hello = hello
        first = self._next_message(self.timeout)
        if first is not None and first.get("type") == "snapshot":
            self.snapshot = {k: v for k, v in first.items() if k != "type"}
        elif first is not None:
            self._pending.append(first)
        return hello

    @staticmethod
    def _handshake(raw: socket.socket) -> tuple[int, dict[str, str], bytes]:
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = raw.recv(4096)
            if not chunk:
                raise WebSocketError("the server closed the connection during the handshake")
            data += chunk
            if len(data) > 65536:
                raise WebSocketError("the handshake answer is too large")
        head, _, rest = data.partition(b"\r\n\r\n")
        lines = head.decode("latin-1").split("\r\n")
        try:
            status = int(lines[0].split(" ", 2)[1])
        except (IndexError, ValueError) as exc:
            raise WebSocketError("not an HTTP answer") from exc
        headers = {}
        for line in lines[1:]:
            name, _, value = line.partition(":")
            headers[name.strip().lower()] = value.strip()
        return status, headers, rest

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        if self._sock is None:
            raise WebSocketError("not connected")
        self._sock.sendall(encode_frame(opcode, payload, mask=True))

    def send(self, message: dict[str, Any]) -> None:
        self._send_frame(TEXT, json.dumps(message).encode())

    def subscribe(self, channels: list[str], since: int | None = None) -> None:
        """Ask for these channels; with ``since``, the server first replays the newer events it still has."""
        message: dict[str, Any] = {"type": "subscribe", "channels": list(channels)}
        if since is not None:
            message["since"] = since
        self.send(message)

    def ping(self) -> None:
        self.send({"type": "ping"})

    def receive(self, timeout: float | None = None) -> dict[str, Any] | None:
        """The next message (a dict), or None when nothing arrives within ``timeout`` seconds. Raises
        :class:`ConnectionClosed` when the connection ends."""
        if self._pending:
            return self._pending.pop(0)
        return self._next_message(timeout)

    def _next_message(self, timeout: float | None) -> dict[str, Any] | None:
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            for fin, opcode, payload in self._reader.frames():
                done = self._messages.add(fin, opcode, payload)
                if done is None:
                    continue
                kind, data = done
                if kind == PING:
                    self._send_frame(PONG, data)
                elif kind == CLOSE:
                    code = struct.unpack("!H", data[:2])[0] if len(data) >= 2 else None
                    self._closed_by_server(code)
                    raise ConnectionClosed(code, data[2:].decode("utf-8", "replace"))
                elif kind == TEXT:
                    try:
                        message = json.loads(data.decode("utf-8"))
                    except ValueError as exc:
                        raise WebSocketError("a message that isn't JSON") from exc
                    if isinstance(message, dict):
                        return message
            if self._sock is None:
                raise ConnectionClosed(None, "not connected")
            left = None if deadline is None else deadline - time.monotonic()
            if left is not None and left <= 0:
                return None
            self._sock.settimeout(left)
            try:
                chunk = self._sock.recv(65536)
            except TimeoutError:
                return None
            if not chunk:
                self._drop()
                raise ConnectionClosed(None, "connection lost")
            self._reader.feed(chunk)

    def _closed_by_server(self, code: int | None) -> None:
        with contextlib.suppress(OSError):
            self._send_frame(CLOSE, struct.pack("!H", code or 1000))
        self._drop()

    def _drop(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            finally:
                self._sock = None

    def close(self, code: int = 1000) -> None:
        if self._sock is None:
            return
        with contextlib.suppress(OSError):
            self._send_frame(CLOSE, struct.pack("!H", code))
        self._drop()


def socket_events(base_url: str, api_key: str, *, channels: list[str] | None = None, since: int | None = None,
                  reconnect: bool = True, timeout: float = 10.0) -> Iterator[dict[str, Any]]:  # fmt: skip
    """Yield Sonara events from the WebSocket: ``{id, type, version, ts, seq, session_id, payload}``, and
    ``{"type": "resync", "seq"}`` when events were missed (fetch the state again). Without ``channels``, every
    channel the key may read. Reconnects with the last ``seq`` (honoring the server's reconnect delays); refused keys
    raise :class:`~sonara_sdk.SonaraAPIError`."""
    last = since
    delay, longest = 1.0, 30.0
    while True:
        try:
            with SonaraSocket(base_url, api_key, timeout=timeout) as ws:
                hints = ws.hello.get("reconnect") or {}
                delay = float(hints.get("min_ms", 1000)) / 1000
                longest = float(hints.get("max_ms", 30000)) / 1000
                quiet = float(ws.hello.get("heartbeat_s") or 25) * 2 + 5  # no ping for this long: the line is dead
                ws.subscribe(channels if channels is not None else list(ws.hello.get("channels") or []), since=last)
                while True:
                    message = _heard(ws.receive(timeout=quiet))
                    kind = message.get("type")
                    if kind in SKIPPED or kind == "error":
                        continue
                    if kind == "resync":
                        last = message.get("seq", last)
                        yield message
                        continue
                    if isinstance(message.get("seq"), int):
                        last = message["seq"]
                    yield message
        except SonaraAPIError:
            raise
        except ConnectionClosed:
            if not reconnect:
                return
        except (OSError, WebSocketError):
            if not reconnect:
                raise
        if not reconnect:
            return
        time.sleep(delay)
        delay = min(delay * 2, longest)
