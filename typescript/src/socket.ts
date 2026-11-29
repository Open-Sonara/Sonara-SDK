/**
 * Sonara's real-time WebSocket (`/api/v1/ws`) for Node, with no dependencies (`sonara-sdk/socket`).
 *
 * ```ts
 * import { socketEvents } from "sonara-sdk/socket";
 * for await (const event of socketEvents("https://music.example.org", "snr_…", { channels: ["library"] })) {
 *   console.log(event.type, event.payload);
 * }
 * ```
 *
 * `socketEvents()` subscribes, yields events (and `resync` messages, after which a client should fetch the state
 * again), and reconnects with the last `seq` so the server replays what was missed. `SonaraSocket` is the connection
 * itself, for clients that also send messages. A key opens the socket when it has any channel's scope; each channel
 * then needs its own. A module's service key receives what its grants cover: library events, its own downloads, and
 * the playback and playlist events of people who share their activity with modules (each with their `user_id`).
 * Browsers use the standard `WebSocket` with the session cookie instead.
 *
 * A small RFC 6455 client: text messages, fragmented messages, ping/pong and close; no extensions.
 */

import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";

import { SonaraAPIError, apiRoot } from "./client.js";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_MESSAGE = 16 * 1024 * 1024;
export const OPCODES = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;
const SKIPPED = new Set(["hello", "snapshot", "ping", "pong", "subscribed", "error"]);

export type SocketMessage = Record<string, unknown> & { type?: string };

/** The connection failed or broke the protocol. */
export class WebSocketError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebSocketError";
  }
}

/** The other side closed the connection. */
export class ConnectionClosed extends WebSocketError {
  constructor(readonly code: number | null, readonly reason = "") {
    super(`closed (${code ?? "no code"}) ${reason}`.trim());
    this.name = "ConnectionClosed";
  }
}

/** `Sec-WebSocket-Accept` for a `Sec-WebSocket-Key`. */
export function acceptKey(key: string): string {
  return createHash("sha1").update(key + GUID).digest("base64");
}

/** One frame. Clients mask what they send; servers don't. */
export function encodeFrame(opcode: number, payload: Uint8Array, mask: boolean, fin = true): Buffer {
  const length = payload.length;
  const bit = mask ? 0x80 : 0;
  let head: Buffer;
  if (length < 126) head = Buffer.from([(fin ? 0x80 : 0) | opcode, bit | length]);
  else if (length < 65536) {
    head = Buffer.alloc(4);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = bit | 126;
    head.writeUInt16BE(length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0) | opcode;
    head[1] = bit | 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  if (!mask) return Buffer.concat([head, Buffer.from(payload)]);
  const key = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] = body[i]! ^ key[i % 4]!;
  return Buffer.concat([head, key, body]);
}

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** Frames from a byte stream, fed as it arrives. */
export class FrameReader {
  private buffer = Buffer.alloc(0);

  constructor(private readonly maxSize = MAX_MESSAGE) {}

  feed(data: Uint8Array): Frame[] {
    this.buffer = Buffer.concat([this.buffer, Buffer.from(data)]);
    const out: Frame[] = [];
    for (let frame = this.next(); frame; frame = this.next()) out.push(frame);
    return out;
  }

  private next(): Frame | null {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0]! & 0x80) !== 0;
    const opcode = buf[0]! & 0x0f;
    const masked = (buf[1]! & 0x80) !== 0;
    let length = buf[1]! & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) return null;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(this.maxSize)) throw new WebSocketError("frame too large");
      length = Number(big);
      offset = 10;
    }
    if (length > this.maxSize) throw new WebSocketError("frame too large");
    let key: Buffer | null = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      key = buf.subarray(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + length) return null;
    const payload = Buffer.from(buf.subarray(offset, offset + length));
    this.buffer = buf.subarray(offset + length);
    if (key) for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ key[i % 4]!;
    return { fin, opcode, payload };
  }
}

/** Joins fragmented messages: `add()` returns `[opcode, payload]` once a message is complete. */
export class MessageAssembler {
  private opcode: number | null = null;
  private parts: Buffer[] = [];
  private size = 0;

  constructor(private readonly maxSize = MAX_MESSAGE) {}

  add({ fin, opcode, payload }: Frame): [number, Buffer] | null {
    if (opcode >= OPCODES.close) return [opcode, payload]; // control frames are never fragmented
    if (opcode === OPCODES.continuation) {
      if (this.opcode === null) throw new WebSocketError("a continuation without a message");
    } else {
      if (this.opcode !== null) throw new WebSocketError("a new message before the last one ended");
      this.opcode = opcode;
    }
    this.parts.push(payload);
    this.size += payload.length;
    if (this.size > this.maxSize) throw new WebSocketError("message too large");
    if (!fin) return null;
    const done: [number, Buffer] = [this.opcode, Buffer.concat(this.parts)];
    this.opcode = null;
    this.parts = [];
    this.size = 0;
    return done;
  }
}

export interface SocketOptions {
  timeoutMs?: number;
  userAgent?: string;
}

/**
 * One WebSocket connection to Sonara (`/api/v1/ws`) with an API key. `connect()` resolves with the server's `hello`
 * (`version`, `seq`, `heartbeat_s`, `reconnect`, `channels`) and keeps its `snapshot`; then `subscribe()`,
 * `receive()` messages, `ping()`, `close()`.
 */
export class SonaraSocket {
  hello: SocketMessage = {};
  snapshot: SocketMessage = {};
  private socket: Duplex | null = null;
  private readonly reader = new FrameReader();
  private readonly messages = new MessageAssembler();
  private readonly queue: SocketMessage[] = [];
  private waiting: { resolve: () => void } | null = null;
  private closed: ConnectionClosed | WebSocketError | null = null;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(private readonly baseUrl: string, private readonly apiKey: string, options: SocketOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.userAgent = options.userAgent ?? "sonara-sdk-js/1.0";
  }

  get connected(): boolean {
    return this.socket !== null && this.closed === null;
  }

  async connect(): Promise<SocketMessage> {
    const url = new URL(`${apiRoot(this.baseUrl)}/ws`);
    const tls = url.protocol === "https:" || url.protocol === "wss:";
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) throw new Error("baseUrl: an http(s) address");
    const key = randomBytes(16).toString("base64");
    const request = (tls ? httpsRequest : httpRequest)({
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || (tls ? 443 : 80),
      path: url.pathname + url.search,
      method: "GET",
      timeout: this.timeoutMs,
      headers: {
        Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13",
        Authorization: `Bearer ${this.apiKey}`, "User-Agent": this.userAgent,
      },
    });
    const socket = await new Promise<Duplex>((resolve, reject) => {
      request.on("upgrade", (response: IncomingMessage, upgraded: Duplex, head: Buffer) => {
        if (response.headers["sec-websocket-accept"] !== acceptKey(key)) {
          upgraded.destroy();
          reject(new WebSocketError("the server's handshake doesn't match"));
          return;
        }
        if (head.length) this.onData(head);
        resolve(upgraded);
      });
      request.on("response", (response: IncomingMessage) => {
        response.resume();
        const status = response.statusCode ?? 0;
        reject(new SonaraAPIError(status, status === 401 || status === 403 ? "unauthorized" : "http_error", "the WebSocket was refused (check the key and its scopes)"));
      });
      request.on("timeout", () => request.destroy(new WebSocketError("no answer in time")));
      request.on("error", reject);
      request.end();
    });
    this.socket = socket;
    socket.on("data", (data: Buffer) => this.onData(data));
    socket.on("close", () => this.fail(new ConnectionClosed(null, "connection lost")));
    socket.on("error", (error: Error) => this.fail(new WebSocketError(error.message)));
    const hello = await this.receive(this.timeoutMs);
    if (!hello || hello.type !== "hello") {
      this.close();
      throw new WebSocketError("no hello from the server");
    }
    this.hello = hello;
    const first = await this.receive(this.timeoutMs);
    if (first && first.type === "snapshot") {
      const { type: _type, ...rest } = first;
      this.snapshot = rest;
    } else if (first) this.queue.unshift(first);
    return hello;
  }

  private onData(data: Buffer): void {
    try {
      for (const frame of this.reader.feed(data)) {
        const done = this.messages.add(frame);
        if (!done) continue;
        const [opcode, payload] = done;
        if (opcode === OPCODES.ping) this.write(OPCODES.pong, payload);
        else if (opcode === OPCODES.close) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : null;
          this.write(OPCODES.close, payload.subarray(0, 2));
          this.socket?.end();
          this.fail(new ConnectionClosed(code, payload.subarray(2).toString("utf8")));
        } else if (opcode === OPCODES.text) {
          const message = JSON.parse(payload.toString("utf8")) as unknown;
          if (message && typeof message === "object" && !Array.isArray(message)) this.queue.push(message as SocketMessage);
        }
      }
    } catch (error) {
      this.fail(error instanceof WebSocketError ? error : new WebSocketError(String(error)));
      this.socket?.destroy();
    }
    this.wake();
  }

  private fail(error: ConnectionClosed | WebSocketError): void {
    this.closed ??= error;
    this.wake();
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.resolve();
  }

  private write(opcode: number, payload: Uint8Array): void {
    if (!this.socket || this.socket.destroyed || !this.socket.writable) return;
    this.socket.write(encodeFrame(opcode, payload, true));
  }

  send(message: Record<string, unknown>): void {
    if (!this.socket || this.closed) throw this.closed ?? new WebSocketError("not connected");
    this.write(OPCODES.text, Buffer.from(JSON.stringify(message)));
  }

  /** Ask for these channels; with `since`, the server first replays the newer events it still has. */
  subscribe(channels: string[], since?: number | null): void {
    this.send(since === undefined || since === null ? { type: "subscribe", channels } : { type: "subscribe", channels, since });
  }

  ping(): void {
    this.send({ type: "ping" });
  }

  /** The next message, or null when nothing arrives within `timeoutMs`. Rejects with `ConnectionClosed` at the end. */
  async receive(timeoutMs?: number): Promise<SocketMessage | null> {
    const deadline = timeoutMs === undefined ? null : Date.now() + timeoutMs;
    for (;;) {
      const next = this.queue.shift();
      if (next) return next;
      if (this.closed) throw this.closed;
      const left = deadline === null ? null : deadline - Date.now();
      if (left !== null && left <= 0) return null;
      await new Promise<void>((resolve) => {
        const timer = left === null ? null : setTimeout(resolve, left);
        this.waiting = { resolve: () => { if (timer) clearTimeout(timer); resolve(); } };
      });
    }
  }

  close(code = 1000): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    this.fail(new ConnectionClosed(code, "closed by the client"));
    if (socket.destroyed || !socket.writable) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    socket.end(encodeFrame(OPCODES.close, payload, true));
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}

export interface SocketEventOptions extends SocketOptions {
  /** Without channels: every channel the key may read. */
  channels?: string[];
  since?: number;
  reconnect?: boolean;
  signal?: AbortSignal;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Sonara events from the WebSocket: `{ id, type, version, ts, seq, session_id, payload }`, and `{ type: "resync",
 * seq }` when events were missed (fetch the state again). Reconnects with the last `seq`, honoring the server's
 * reconnect delays; refused keys reject with `SonaraAPIError`.
 */
export async function* socketEvents(baseUrl: string, apiKey: string, options: SocketEventOptions = {}): AsyncGenerator<SocketMessage> {
  const reconnect = options.reconnect ?? true;
  let last = options.since;
  let delay = 1000;
  let longest = 30_000;
  while (!options.signal?.aborted) {
    const ws = new SonaraSocket(baseUrl, apiKey, options);
    const abort = () => ws.close();
    options.signal?.addEventListener("abort", abort);
    try {
      await ws.connect();
      const hints = (ws.hello["reconnect"] ?? {}) as { min_ms?: number; max_ms?: number };
      delay = hints.min_ms ?? 1000;
      longest = hints.max_ms ?? 30_000;
      const quiet = (Number(ws.hello["heartbeat_s"] ?? 25) * 2 + 5) * 1000; // no ping for this long: the line is dead
      ws.subscribe(options.channels ?? ((ws.hello["channels"] as string[] | undefined) ?? []), last);
      for (;;) {
        const message = await ws.receive(quiet);
        if (!message) throw new ConnectionClosed(null, "no heartbeat");
        if (message.type === "resync") {
          if (typeof message["seq"] === "number") last = message["seq"];
          yield message;
          continue;
        }
        if (SKIPPED.has(String(message.type))) continue;
        if (typeof message["seq"] === "number") last = message["seq"];
        yield message;
      }
    } catch (error) {
      if (error instanceof SonaraAPIError) throw error;
      if (options.signal?.aborted) return;
      if (!reconnect) {
        if (error instanceof ConnectionClosed) return;
        throw error;
      }
    } finally {
      options.signal?.removeEventListener("abort", abort);
      ws.close();
    }
    if (!reconnect) return;
    await sleep(delay, options.signal);
    delay = Math.min(delay * 2, longest);
  }
}
