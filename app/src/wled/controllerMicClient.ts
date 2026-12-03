/**
 * Live GLEDOPTO / WLED microphone summaries forwarded by the local relay.
 *
 * The relay throttles its forward rate to about 20 Hz, so we drive the
 * level gate and publish subscribers from each incoming packet. No
 * requestAnimationFrame loop runs here.
 */

import { LedUdp, type LedUdpAudioEvent } from "capacitor-led-udp";
import {
  createLevelGateState,
  detectBeat,
  stepLevelGate,
  type LevelGateState,
} from "./levelGate";
import { isNativeApp } from "./nativeStream";
import { createClapState, stepClap, type ClapState } from "./clapDetector";

export type ControllerMicEventType = "start" | "stop" | "beat" | "clap";

export interface ControllerMicEvent {
  type: ControllerMicEventType;
  atMs: number;
  level: number;
}

export interface ControllerMicMonitor {
  connected: boolean;
  listening: boolean;
  relayError: string | null;
  ageMs: number;
  sampleSmth: number;
  sampleRaw: number;
  samplePeak: boolean;
  fft: number[];
  majorPeakHz: number;
  open: boolean;
  recentEvents: ControllerMicEvent[];
}

export interface ControllerMicGate {
  armed: boolean;
  threshold: number;
  hysteresis: number;
  openHoldMs: number;
  closeHoldMs: number;
  beatCooldownMs: number;
  clapLevel: number;
}

const EMPTY_FFT = Array.from({ length: 16 }, () => 0);
const STALE_MS = 500;

const SILENT: ControllerMicMonitor = {
  connected: false,
  listening: false,
  relayError: null,
  ageMs: Number.POSITIVE_INFINITY,
  sampleSmth: 0,
  sampleRaw: 0,
  samplePeak: false,
  fft: EMPTY_FFT,
  majorPeakHz: 0,
  open: false,
  recentEvents: [],
};

let monitor: ControllerMicMonitor = SILENT;
let gate: LevelGateState = createLevelGateState();
let settings: ControllerMicGate = {
  armed: false,
  threshold: 48,
  hysteresis: 16,
  openHoldMs: 60,
  closeHoldMs: 280,
  beatCooldownMs: 120,
  clapLevel: 60,
};
let clap: ClapState = createClapState();
let ws: WebSocket | null = null;
let wantOpen = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let staleTimer: ReturnType<typeof setTimeout> | null = null;
let lastPacketAt = 0;
let lastStepAt = 0;
let sampleSmth = 0;
let sampleRaw = 0;
let samplePeak = false;
let wasPeak = false;
let fft = EMPTY_FFT;
let majorPeakHz = 0;
let lastBeatAt = -1_000_000;
let recentEvents: ControllerMicEvent[] = [];
let pendingPort: number | null = null;
let linkOpen = false;
const native = isNativeApp();
const listeners = new Set<() => void>();
const eventListeners = new Set<(event: ControllerMicEvent) => void>();

function publish(): void {
  const now = performance.now();
  monitor = {
    connected: native ? linkOpen : ws?.readyState === WebSocket.OPEN,
    listening: monitor.listening,
    relayError: monitor.relayError,
    ageMs: lastPacketAt > 0 ? now - lastPacketAt : Number.POSITIVE_INFINITY,
    sampleSmth,
    sampleRaw,
    samplePeak,
    fft,
    majorPeakHz,
    open: gate.open,
    recentEvents,
  };
  for (const listener of listeners) listener();
}

export function getControllerMic(): ControllerMicMonitor {
  return monitor;
}

export function subscribeControllerMic(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onControllerMicEvent(
  listener: (event: ControllerMicEvent) => void,
): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

export function configureControllerMic(next: ControllerMicGate): void {
  if (next.armed !== settings.armed) {
    gate = createLevelGateState();
    clap = createClapState();
    wasPeak = samplePeak;
  }
  settings = next;
}

function pushEvent(type: ControllerMicEventType, level: number, atMs: number): void {
  const event = { type, atMs, level };
  recentEvents = [event, ...recentEvents].slice(0, 8);
  if (settings.armed) {
    for (const listener of eventListeners) listener(event);
  }
}

function sendPort(port: number): void {
  pendingPort = port;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "wledAudioListen", port }));
}

export function setControllerMicPort(port: number): void {
  if (!Number.isFinite(port)) return;
  const next = Math.round(port);
  if (native) {
    pendingPort = next;
    if (wantOpen) {
      void LedUdp.listenAudio({ port: next }).catch((err: unknown) => {
        monitor = {
          ...monitor,
          relayError: err instanceof Error ? err.message : String(err),
        };
        publish();
      });
    }
    return;
  }
  sendPort(next);
}

function scheduleStaleCheck(): void {
  if (staleTimer) return;
  staleTimer = setTimeout(() => {
    staleTimer = null;
    const now = performance.now();
    if (lastPacketAt > 0 && now - lastPacketAt > STALE_MS) {
      if (gate.open) gate = createLevelGateState();
      publish();
    }
  }, STALE_MS + 20);
}

function onFrame(data: {
  sampleRaw?: number;
  sampleSmth?: number;
  samplePeak?: boolean;
  fft?: number[];
  majorPeakHz?: number;
}): void {
  const now = performance.now();
  const peak = Boolean(data.samplePeak);
  const level = Number(data.sampleSmth);
  sampleSmth = Number.isFinite(level) ? Math.max(0, level) : 0;
  const raw = Number(data.sampleRaw);
  sampleRaw = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  samplePeak = peak;
  if (Array.isArray(data.fft) && data.fft.length >= 16) {
    fft = data.fft.slice(0, 16).map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0));
  }
  const hz = Number(data.majorPeakHz);
  majorPeakHz = Number.isFinite(hz) ? hz : 0;

  const dt = lastStepAt === 0 ? 50 : Math.min(500, Math.max(0, now - lastStepAt));
  lastStepAt = now;
  lastPacketAt = now;

  if (settings.armed) {
    const stepped = stepLevelGate(gate, sampleSmth, settings, dt);
    gate = stepped.state;
    if (stepped.event) pushEvent(stepped.event, sampleSmth, now);
    if (detectBeat(wasPeak, peak, now, lastBeatAt, settings.beatCooldownMs)) {
      lastBeatAt = now;
      pushEvent("beat", sampleSmth, now);
    }
    const clapped = stepClap(clap, sampleRaw, fft, now, { minLevel: settings.clapLevel });
    clap = clapped.state;
    if (clapped.clap !== null) pushEvent("clap", clapped.clap, now);
  }
  wasPeak = peak;
  scheduleStaleCheck();
  publish();
}

function onNativeAudio(event: LedUdpAudioEvent): void {
  if (event.kind === "status") {
    linkOpen = Boolean(event.listening);
    monitor = {
      ...monitor,
      listening: linkOpen,
      relayError: event.error ? String(event.error) : null,
      connected: linkOpen,
    };
    publish();
    return;
  }
  linkOpen = true;
  onFrame(event);
}

let nativeHooked = false;
function startNativeMic(): void {
  if (!nativeHooked) {
    nativeHooked = true;
    void LedUdp.addListener("audio", onNativeAudio);
  }
  void LedUdp.listenAudio({ port: pendingPort ?? 11988 }).catch((err: unknown) => {
    monitor = {
      ...monitor,
      listening: false,
      relayError: err instanceof Error ? err.message : String(err),
    };
    publish();
  });
}

function openSocket(url: string): void {
  if (!wantOpen) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const socket = new WebSocket(url);
  ws = socket;
  socket.onopen = () => {
    linkOpen = true;
    if (pendingPort != null) sendPort(pendingPort);
    publish();
  };
  socket.onclose = () => {
    ws = null;
    linkOpen = false;
    publish();
    if (wantOpen) reconnectTimer = setTimeout(() => openSocket(url), 1000);
  };
  socket.onmessage = (ev) => {
    if (typeof ev.data !== "string") return;
    try {
      const msg = JSON.parse(ev.data) as {
        type?: string;
        listening?: boolean;
        error?: string | null;
      };
      if (msg.type === "wledAudioStatus") {
        monitor = {
          ...monitor,
          listening: Boolean(msg.listening),
          relayError: msg.error ? String(msg.error) : null,
          connected: true,
        };
        publish();
        return;
      }
      if (msg.type === "wledAudio") onFrame(msg as Parameters<typeof onFrame>[0]);
    } catch {
      // LED frames are binary; ignore anything else.
    }
  };
}

let started = false;
export function startControllerMicClient(url = "ws://localhost:7890"): void {
  wantOpen = true;
  if (native) {
    startNativeMic();
    started = true;
    return;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  openSocket(url);
  started = true;
}

// Silence an unused-export warning when started is referenced only by the init path.
void started;
