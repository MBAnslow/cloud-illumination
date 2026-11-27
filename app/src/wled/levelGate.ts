/** Threshold gate for WLED sampleSmth (about 0–255). */

export interface LevelGateSettings {
  threshold: number;
  hysteresis: number;
  openHoldMs: number;
  closeHoldMs: number;
}

export interface LevelGateState {
  open: boolean;
  pendingMs: number;
}

export type LevelGateEvent = "start" | "stop" | null;

export function createLevelGateState(): LevelGateState {
  return { open: false, pendingMs: 0 };
}

export function stepLevelGate(
  state: LevelGateState,
  level: number,
  settings: LevelGateSettings,
  dtMs: number,
): { state: LevelGateState; event: LevelGateEvent } {
  const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
  const safeLevel = Number.isFinite(level) && level > 0 ? level : 0;
  const threshold =
    Number.isFinite(settings.threshold) && settings.threshold > 0
      ? settings.threshold
      : 0;
  const closeAt = Math.max(0, threshold - Math.max(0, settings.hysteresis));
  let open = state.open;
  let pendingMs = state.pendingMs;
  let event: LevelGateEvent = null;

  if (!open) {
    if (threshold > 0 && safeLevel >= threshold) {
      pendingMs += dt;
      if (pendingMs >= Math.max(0, settings.openHoldMs)) {
        open = true;
        pendingMs = 0;
        event = "start";
      }
    } else {
      pendingMs = 0;
    }
  } else if (safeLevel < closeAt) {
    pendingMs += dt;
    if (pendingMs >= Math.max(0, settings.closeHoldMs)) {
      open = false;
      pendingMs = 0;
      event = "stop";
    }
  } else {
    pendingMs = 0;
  }

  return { state: { open, pendingMs }, event };
}

export function detectBeat(
  wasPeak: boolean,
  peak: boolean,
  nowMs: number,
  lastBeatMs: number,
  cooldownMs: number,
): boolean {
  if (!peak || wasPeak) return false;
  return nowMs - lastBeatMs >= Math.max(0, cooldownMs);
}
