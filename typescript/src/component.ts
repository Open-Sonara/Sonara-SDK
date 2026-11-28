/**
 * The custom component bridge, for code running in a component's sandboxed frame in Sonara (browser only, no
 * Node APIs and no dependencies).
 *
 * ```ts
 * import { connect } from "sonara-sdk/component";
 *
 * const sonara = connect({
 *   init: (message) => applyTheme(message.theme),
 *   playback: ({ track, position_ms, playing }) => draw(track, position_ms, playing),
 * });
 * await sonara.playback.seek(30_000);
 * ```
 *
 * Every message is a flat object with `sonara: 1` and a `type` (MODULES.md, "The bridge"). The component sends
 * `ready` once and Sonara answers with `init`; then `theme`, `context`, `playback`, `waveform`, `spectrum` and
 * `pointer` arrive as they apply. Requests are answered with `response`, and each needs its capability in the
 * manifest. Only messages from the parent frame (Sonara) are accepted. `component.js` in this package is the
 * same helper as a classic script: `window.SonaraComponent.connect(handlers)`.
 */

import type { ComponentCapability, ComponentTarget } from "./manifest.js";
import type { ActionResult } from "./ui.js";

export type { ComponentCapability, ComponentTarget } from "./manifest.js";

export const BRIDGE_PROTOCOL = 1;
/** How long a request waits for Sonara's answer. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** Sonara's theme: `tokens` holds its colors (`accent`, `surface`, `waveform_played`…) as `#rrggbb`. */
export interface ComponentTheme {
  mode: "dark" | "light";
  tokens: Record<string, string>;
  radius: number;
  font: string;
  components: Record<string, Record<string, unknown>>;
}

/** An embed's slot context: the ids of the place it's shown in. */
export interface ComponentContext {
  track_id?: string;
  album_id?: string;
  artist_id?: string;
  playlist_id?: string;
}

export interface PlayingTrack {
  id: string;
  title: string;
  artists: string[];
  album: string | null;
  duration_ms: number;
  /** The artwork as an image file (components have no network), or null. */
  artwork: Blob | null;
}

interface Envelope<T extends string> {
  sonara: 1;
  type: T;
}

export interface InitMessage extends Envelope<"init"> {
  protocol: number;
  component: { module: string; id: string; target: ComponentTarget };
  /** What this component may use for this person (it can be less than the manifest declares). */
  capabilities: ComponentCapability[];
  context: ComponentContext;
  theme: ComponentTheme;
  reduced_motion: boolean;
  locale: string;
}

export interface ThemeMessage extends Envelope<"theme"> {
  theme: ComponentTheme;
}

export interface ContextMessage extends Envelope<"context"> {
  context: ComponentContext;
}

/** On every change, and every second while playing (`playback.state`). */
export interface PlaybackMessage extends Envelope<"playback"> {
  track: PlayingTrack | null;
  position_ms: number;
  playing: boolean;
}

/** `track.waveform`: `bars` is null when the track isn't analyzed. */
export interface WaveformMessage extends Envelope<"waveform"> {
  track_id: string;
  bars: number[] | null;
}

/** `audio.spectrum`: 64 values 0–255, up to 30 times a second while music plays. */
export interface SpectrumMessage extends Envelope<"spectrum"> {
  bins: number[];
}

/** Seek bars: where the pointer is over the bar, null when it leaves. */
export interface PointerMessage extends Envelope<"pointer"> {
  position_ms: number | null;
}

export type ResponseMessage = Envelope<"response"> & { id: number } & (
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }
);

/** Messages from Sonara. */
export type SonaraMessage =
  | InitMessage
  | ThemeMessage
  | ContextMessage
  | PlaybackMessage
  | WaveformMessage
  | SpectrumMessage
  | PointerMessage
  | ResponseMessage;

export type ReadyMessage = Envelope<"ready">;

/** Embeds only: 40–1200 pixels. */
export interface ResizeMessage extends Envelope<"resize"> {
  height: number;
}

export interface RequestMessage extends Envelope<"request"> {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

/** Messages to Sonara. */
export type ComponentMessage = ReadyMessage | ResizeMessage | RequestMessage;

type NoParams = Record<string, never>;

/** The requests a component can make, with their params and results (each needs a capability). */
export interface Requests {
  "playback.play": { params: NoParams; result: null };
  "playback.pause": { params: NoParams; result: null };
  "playback.toggle": { params: NoParams; result: null };
  "playback.next": { params: NoParams; result: null };
  "playback.previous": { params: NoParams; result: null };
  "playback.seek": { params: { position_ms: number }; result: null };
  navigate: { params: { path: string }; result: null };
  "action.run": { params: { action: string; value?: string }; result: ActionResult };
  "storage.get": { params: { key: string }; result: unknown };
  "storage.set": { params: { key: string; value: unknown }; result: null };
  "storage.remove": { params: { key: string }; result: null };
}

export type RequestMethod = keyof Requests;

type Incoming = Exclude<SonaraMessage, ResponseMessage>;

/** A function per message type from Sonara; each gets the whole message. */
export type Handlers = { [M in Incoming as M["type"]]?: (message: M) => void };

/** What the bridge needs of the component's `window` (tests pass a fake). */
export interface FrameWindow {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: "message", listener: (event: { source: unknown; data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { source: unknown; data: unknown }) => void): void;
}

export interface ConnectOptions {
  /** The component's window; the global `window` by default. */
  window?: FrameWindow;
  /** How long a request waits for an answer (10 s by default). */
  timeoutMs?: number;
}

/** A request Sonara refused (`code` from its answer), didn't answer in time (`timeout`) or that `close()` ended (`closed`). */
export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

export interface Bridge {
  request<M extends RequestMethod>(method: M, params?: Requests[M]["params"]): Promise<Requests[M]["result"]>;
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** Embeds: ask for a new height (40–1200 pixels). */
  resize(height: number): void;
  /** `playback.control` */
  playback: {
    play(): Promise<null>;
    pause(): Promise<null>;
    toggle(): Promise<null>;
    next(): Promise<null>;
    previous(): Promise<null>;
    seek(positionMs: number): Promise<null>;
  };
  /** `navigate`: open a page of Sonara (a path starting with `/`). */
  navigate(path: string): Promise<null>;
  /** `module.actions`: run one of the module's page actions. */
  runAction(action: string, value?: string): Promise<ActionResult>;
  /** `storage`: small values kept for the person (up to 4 KB each, 64 KB per component). */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<null>;
    remove(key: string): Promise<null>;
  };
  /** Stop listening; pending requests reject with code `closed`. */
  close(): void;
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

/** Start talking to Sonara: sends `ready`, calls `handlers` by message type, and returns the requests. */
export function connect(handlers: Handlers = {}, options: ConnectOptions = {}): Bridge {
  const frame = options.window ?? (globalThis as { window?: FrameWindow }).window;
  if (!frame) throw new Error("connect() runs inside a component's frame in Sonara (there is no window here)");
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  let next = 1;
  const send = (message: ComponentMessage): void => frame.parent.postMessage(message, "*");

  const listener = (event: { source: unknown; data: unknown }): void => {
    if (event.source !== frame.parent) return;
    const message = event.data as { sonara?: unknown; type?: unknown } | null;
    if (!message || typeof message !== "object" || message.sonara !== 1 || typeof message.type !== "string") return;
    if (message.type === "response") {
      const answer = message as ResponseMessage;
      const waiting = pending.get(answer.id);
      if (!waiting) return;
      pending.delete(answer.id);
      clearTimeout(waiting.timer);
      if (answer.ok) waiting.resolve(answer.result);
      else waiting.reject(new BridgeError(answer.error?.code ?? "refused", answer.error?.message ?? "Refused"));
      return;
    }
    const handler = (handlers as Record<string, ((message: never) => void) | undefined>)[message.type];
    if (typeof handler === "function") handler(message as never);
  };
  frame.addEventListener("message", listener);

  const request = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new BridgeError("timeout", "Sonara didn't answer"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ sonara: 1, type: "request", id, method, params });
    });
  const call = <M extends RequestMethod>(method: M, params?: Requests[M]["params"]) =>
    request(method, params) as Promise<Requests[M]["result"]>;

  send({ sonara: 1, type: "ready" });
  return {
    request: request as Bridge["request"],
    resize: (height) => send({ sonara: 1, type: "resize", height: Math.min(1200, Math.max(40, Math.round(height))) }),
    playback: {
      play: () => call("playback.play"),
      pause: () => call("playback.pause"),
      toggle: () => call("playback.toggle"),
      next: () => call("playback.next"),
      previous: () => call("playback.previous"),
      seek: (positionMs) => call("playback.seek", { position_ms: Math.max(0, Math.round(positionMs)) }),
    },
    navigate: (path) => call("navigate", { path }),
    runAction: (action, value) => call("action.run", value === undefined ? { action } : { action, value }),
    storage: {
      get: (key) => call("storage.get", { key }) as Promise<never>,
      set: (key, value) => call("storage.set", { key, value }),
      remove: (key) => call("storage.remove", { key }),
    },
    close() {
      frame.removeEventListener("message", listener);
      for (const waiting of pending.values()) {
        clearTimeout(waiting.timer);
        waiting.reject(new BridgeError("closed", "The bridge was closed"));
      }
      pending.clear();
    },
  };
}
