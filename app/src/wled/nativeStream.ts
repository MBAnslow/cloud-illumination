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

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

let listenerAdded = false;
let wantOpen = false;
let host = "";
let ready = false;
let inFlight = false;
let seq = 1;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function ensureListener(): void {
  if (listenerAdded) return;
  listenerAdded = true;
  void LedUdp.addListener("state", (event) => {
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
}

function scheduleReopen(): void {
  if (!wantOpen || reopenTimer) return;
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    openTarget();
  }, 1500);
}

function openTarget(): void {
  if (!wantOpen || !host) return;
  ensureListener();
  LedUdp.open({ host, port: E131_PORT }).catch((err: unknown) => {
    updateWledStatus({ lastError: messageOf(err) });
    scheduleReopen();
  });
}

export function startNativeStream(): void {
  wantOpen = true;
  void LedUdp.setKeepAwake({ enabled: true });
  openTarget();
}

export function stopNativeStream(): void {
  wantOpen = false;
  ready = false;
  if (reopenTimer) {
    clearTimeout(reopenTimer);
    reopenTimer = null;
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
  if (!ready || inFlight) return false;
  const packets = encodeE131Frame(rgb, seq).map(toBase64);
  seq = (seq % 255) + 1;
  inFlight = true;
  LedUdp.send({ packets })
    .then((result) => {
      if (!result.sent) ready = false;
    })
    .catch((err: unknown) => updateWledStatus({ lastError: messageOf(err) }))
    .finally(() => {
      inFlight = false;
    });
  return true;
}
