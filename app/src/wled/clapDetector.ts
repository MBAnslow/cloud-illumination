/**
 * Claps from WLED sound-sync frames: a sharp jump out of the room's
 * background, bright in the upper bands, and gone again within a fifth
 * of a second. Speech, music and shouts stay loud for longer and are
 * turned away.
 */

export interface ClapState {
  /** Slow-moving room level, raw units (0–255). */
  background: number;
  candidate: { atMs: number; peak: number; bright: number } | null;
  /** After a long sound, wait for quiet before listening again. */
  waitingForQuiet: boolean;
  lastClapMs: number;
  lastFrameMs: number;
}

export interface ClapSettings {
  /** Minimum peak loudness for a clap, raw units (0–255). */
  minLevel: number;
}

export interface ClapResult {
  state: ClapState;
  /** Peak loudness of the clap that just ended, or null. */
  clap: number | null;
}

/** A clap's peak must be this many times the background. */
const RISE_RATIO = 2.5;
const RISE_MARGIN = 20;
/** It has to fall under this share of its peak... */
const DECAY_SHARE = 0.45;
/** ...within this long, or it was not a clap. */
const MAX_RING_MS = 200;
/** Share of spectrum energy in the upper eight bands. */
const MIN_BRIGHT = 0.25;
const COOLDOWN_MS = 250;
const BACKGROUND_TAU_MS = 1500;

export function createClapState(): ClapState {
  return {
    background: 0,
    candidate: null,
    waitingForQuiet: false,
    lastClapMs: -Infinity,
    lastFrameMs: 0,
  };
}

function brightness(fft: number[]): number {
  let total = 0;
  let upper = 0;
  for (let i = 0; i < fft.length; i++) {
    const v = Math.max(0, fft[i] ?? 0);
    total += v;
    if (i >= 8) upper += v;
  }
  // No spectrum (silent bands or an old firmware): judge on loudness alone.
  return total > 0 ? upper / total : 1;
}

export function stepClap(
  prev: ClapState,
  raw: number,
  fft: number[],
  nowMs: number,
  settings: ClapSettings,
): ClapResult {
  const level = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  const minLevel = Math.max(1, settings.minLevel);
  const dt = prev.lastFrameMs > 0 ? Math.min(1000, Math.max(0, nowMs - prev.lastFrameMs)) : 50;
  const state: ClapState = { ...prev, lastFrameMs: nowMs };

  if (state.candidate) {
    const cand = { ...state.candidate };
    const elapsed = nowMs - cand.atMs;
    if (level > cand.peak && elapsed <= 60) {
      cand.peak = level;
      cand.bright = Math.max(cand.bright, brightness(fft));
    }
    if (level <= cand.peak * DECAY_SHARE) {
      state.candidate = null;
      if (cand.bright >= MIN_BRIGHT) {
        state.lastClapMs = nowMs;
        return { state, clap: cand.peak };
      }
      return { state, clap: null };
    }
    if (elapsed >= MAX_RING_MS) {
      state.candidate = null;
      state.waitingForQuiet = true;
    } else {
      state.candidate = cand;
    }
    return { state, clap: null };
  }

  if (state.waitingForQuiet) {
    if (level <= Math.max(state.background * 1.5, minLevel * 0.4)) state.waitingForQuiet = false;
  } else if (
    level >= minLevel &&
    level >= state.background * RISE_RATIO &&
    level >= state.background + RISE_MARGIN &&
    nowMs - state.lastClapMs >= COOLDOWN_MS
  ) {
    state.candidate = { atMs: nowMs, peak: level, bright: brightness(fft) };
    return { state, clap: null };
  }

  const k = 1 - Math.exp(-dt / BACKGROUND_TAU_MS);
  state.background += (level - state.background) * k;
  return { state, clap: null };
}
