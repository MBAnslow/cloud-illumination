/**
 * Phone path for LED frames: E1.31 is framed here and sent by the native
 * LedUdp plugin straight to the controller, with no desktop relay.
 */

import { Capacitor } from "@capacitor/core";
import { LedUdp } from "capacitor-led-udp";
import { updateWledStatus } from "../stream/wledStatus";
import { E131_PORT, encodeE131Frame } from "./e131";

/** The controller's own access point address in WLED. */
export const WLED_AP_HOST = "4.3.2.1";

/** A flow that has not become ready by then is rebuilt from scratch. */
const STUCK_OPEN_MS = 6000;
/** A send the bridge never answers stops blocking later frames. */
const STUCK_SEND_MS = 1000;
const WATCHDOG_MS = 1000;
const REOPEN_DELAY_MS = 1500;

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

let listenerAdded = false;
let wantOpen = false;
let host = "";
let ready = false;
let inFlightSince = 0;
let seq = 1;
let openedAt = 0;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function ensureListener(): void {
  if (listenerAdded) return;
  listenerAdded = true;
  void LedUdp.addListener("state", (event) => {
    if (event.state === "sendError") {
      updateWledStatus({ lastError: event.error ?? "Send failed" });
      return;
    }
    ready = event.state === "ready";
    if (event.state === "ready") {
      updateWledStatus({ connected: true, lastError: null });
    } else if (event.state === "waiting") {
      updateWledStatus({
        connected: false,
        lastError:
          event.error ??
          "Waiting for the controller's Wi-Fi or Local Network permission",
      });
    } else if (event.state === "failed") {
      updateWledStatus({ connected: false, lastError: event.error ?? "UDP flow failed" });
      scheduleReopen();
    } else {
      updateWledStatus({ connected: false });
    }
  });
  // iOS suspends the web view in the background; the flow may be stale on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !wantOpen) return;
    void LedUdp.setKeepAwake({ enabled: true });
    inFlightSince = 0;
    if (!ready) openTarget(true);
  });
}

function scheduleReopen(): void {
  if (!wantOpen || reopenTimer) return;
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    openTarget(true);
  }, REOPEN_DELAY_MS);
}

function openTarget(restart = false): void {
  if (!wantOpen || !host) return;
  ensureListener();
  openedAt = performance.now();
  LedUdp.open({ host, port: E131_PORT, restart }).catch((err: unknown) => {
    updateWledStatus({ lastError: messageOf(err) });
    scheduleReopen();
  });
}

function checkHealth(): void {
  if (!wantOpen) return;
  const now = performance.now();
  if (inFlightSince && now - inFlightSince > STUCK_SEND_MS) inFlightSince = 0;
  if (!ready && !reopenTimer && now - openedAt > STUCK_OPEN_MS) openTarget(true);
}

export function startNativeStream(): void {
  wantOpen = true;
  void LedUdp.setKeepAwake({ enabled: true });
  openTarget();
  if (!watchdog) watchdog = setInterval(checkHealth, WATCHDOG_MS);
}

export function stopNativeStream(): void {
  wantOpen = false;
  ready = false;
  inFlightSince = 0;
  if (reopenTimer) {
    clearTimeout(reopenTimer);
    reopenTimer = null;
  }
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  void LedUdp.close();
  void LedUdp.setKeepAwake({ enabled: false });
}

export function setNativeTarget(next: string): void {
  if (next === host) return;
  host = next;
  ready = false;
  openTarget();
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

/** Returns false (frame dropped) until the flow is ready or while a send is pending. */
export function sendNativeFrame(rgb: Uint8Array): boolean {
  if (!ready || inFlightSince) return false;
  const packets = encodeE131Frame(rgb, seq).map(toBase64);
  seq = (seq % 255) + 1;
  const started = performance.now();
  inFlightSince = started;
  LedUdp.send({ packets })
    .then((result) => {
      if (!result.sent) ready = false;
    })
    .catch((err: unknown) => updateWledStatus({ lastError: messageOf(err) }))
    .finally(() => {
      if (inFlightSince === started) inFlightSince = 0;
    });
  return true;
}
