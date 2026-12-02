import type { BoltIntensityTag, BoltLengthTag, LightningSample } from "../state";
import type { BoltSource, BoltStrike } from "../lighting/lightning";
import { flashIntensityTag, flashLengthTag } from "./boltSampleMatch";
import type { ThunderVoice } from "./lightningPlayback";

const INTENSITY_ORDER: BoltIntensityTag[] = ["low", "medium", "high"];
const RECENT_LIMIT = 4;
const recent: string[] = [];

function remember(id: string): void {
  const at = recent.indexOf(id);
  if (at >= 0) recent.splice(at, 1);
  recent.push(id);
  while (recent.length > RECENT_LIMIT) recent.shift();
}

function intensityWeight(sample: LightningSample, need: BoltIntensityTag): number {
  const tags = sample.intensityTags ?? [];
  if (tags.length === 0) return 0.6;
  const want = INTENSITY_ORDER.indexOf(need);
  let best = 2;
  for (const tag of tags) best = Math.min(best, Math.abs(INTENSITY_ORDER.indexOf(tag) - want));
  return best === 0 ? 3 : best === 1 ? 1 : 0.3;
}

function lengthWeight(sample: LightningSample, need: BoltLengthTag): number {
  const tags = sample.lengthTags ?? [];
  return tags.includes(need) ? 1.8 : 1;
}

/**
 * Weighted pick: clips that suit the flash are likelier, but every clip
 * stays reachable and the last few played are mostly skipped.
 */
export function pickThunder(
  pool: LightningSample[],
  needIntensity: BoltIntensityTag,
  needLength: BoltLengthTag,
): LightningSample | null {
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0]!;
  const keepOut = Math.min(recent.length, pool.length - 2);
  const avoid = new Set(recent.slice(recent.length - keepOut));
  const weights = pool.map((sample) => {
    const w = intensityWeight(sample, needIntensity) * lengthWeight(sample, needLength);
    return avoid.has(sample.id) ? w * 0.04 : w;
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  let r = Math.random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i]!;
    if (r <= 0) {
      remember(pool[i]!.id);
      return pool[i]!;
    }
  }
  const last = pool[pool.length - 1]!;
  remember(last.id);
  return last;
}

function sampleGain(sample: LightningSample): number {
  return typeof sample.gain === "number" && Number.isFinite(sample.gain)
    ? Math.max(0, Math.min(1, sample.gain))
    : 1;
}

function between(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

/** Overall loudness so the catalogue gains land near full scale. */
const LOUDNESS = 2.6;

export interface ScheduledThunder {
  delayMs: number;
  voice: ThunderVoice;
}

export interface ShapeInput {
  strike: BoltStrike;
  bolts: LightningSample[];
  crack: LightningSample | null;
  baseDelayMs: number;
  pitchJitterCents: number;
}

/**
 * Turns one flash into one or two voices. Each gets its own distance,
 * which sets the delay, loudness, muffling and a slight drop in pitch.
 * Ground strikes are close: a bright crack followed by a rolling tail.
 */
export function shapeThunder(input: ShapeInput): ScheduledThunder[] {
  const { strike, bolts, crack } = input;
  const i01 = Math.max(0, Math.min(1, strike.intensity01));
  const boltGain = Math.max(0, Math.min(2, strike.boltGain));
  const base = Math.max(0, input.baseDelayMs);
  const jitter = Math.max(0, Math.min(400, input.pitchJitterCents));
  const lengthTag = flashLengthTag(strike.durationMs, true);
  const pan = Math.max(-0.85, Math.min(0.85, (strike.pan ?? 0) + between(-0.5, 0.5)));

  const voiceAt = (
    sample: LightningSample,
    distance: number,
    delayMs: number,
    strength: number,
  ): ScheduledThunder => {
    const cents = between(-jitter, jitter * 0.6) - 80 * distance;
    return {
      delayMs,
      voice: {
        sample,
        gain: Math.min(
          1,
          sampleGain(sample) * boltGain * strength * (1 - 0.55 * distance) * LOUDNESS,
        ),
        pan: pan * (0.6 + 0.4 * distance),
        rate: 2 ** (cents / 1200),
        lowpassHz: 700 + 15_500 * (1 - distance) ** 2.2,
      },
    };
  };

  if (strike.kind === "strike") {
    const distance = between(0.02, 0.25);
    const delay = base * (0.3 + 0.6 * distance) + between(0, 80);
    const out: ScheduledThunder[] = [];
    if (crack) out.push(voiceAt(crack, distance, delay, 0.75 + 0.25 * i01));
    const tail = pickThunder(
      bolts,
      Math.random() < 0.7 ? "high" : "medium",
      Math.random() < 0.5 ? "long" : "medium",
    );
    if (tail) {
      out.push(
        voiceAt(tail, Math.min(1, distance + between(0.15, 0.35)), delay + between(90, 320), 0.55 + 0.3 * i01),
      );
    }
    return out;
  }

  // Bright flashes tend to be nearer; any flash can still be far off.
  const distance = Math.min(0.95, between(0.1, 0.9) * (1 - 0.35 * i01) + between(0, 0.15));
  const sample = pickThunder(bolts, flashIntensityTag(i01), lengthTag);
  if (!sample) return [];
  const delay = base * (0.45 + 1.4 * distance) + between(0, 150);
  return [voiceAt(sample, distance, delay, 0.55 + 0.45 * i01)];
}

interface Pace {
  /** Minimum gap between thunders from this source. */
  gapMs: number;
  /** Thunders from this source allowed to ring at once. */
  maxRinging: number;
}

/** Buttons always sound; the storm and the mic are spaced out. */
const PACE: Record<BoltSource, Pace> = {
  manual: { gapMs: 0, maxRinging: Infinity },
  auto: { gapMs: 1500, maxRinging: 3 },
  mic: { gapMs: 2500, maxRinging: 2 },
};

/** Any two non-manual thunders closer than this sound like one smear. */
const SHARED_GAP_MS = 450;

export class ThunderPacer {
  private lastAt: Record<BoltSource, number> = { manual: -Infinity, auto: -Infinity, mic: -Infinity };
  private lastNonManualAt = -Infinity;
  private ringing: Array<{ source: BoltSource; until: number }> = [];

  allow(source: BoltSource, kind: BoltStrike["kind"], nowMs: number): boolean {
    if (source === "manual") return true;
    const pace = PACE[source];
    this.ringing = this.ringing.filter((r) => r.until > nowMs);
    const ringing = this.ringing.filter((r) => r.source === source).length;
    if (ringing >= pace.maxRinging) return false;
    // A ground strike may cut in after a cloud flash, but not on top of one.
    const gap = kind === "strike" ? Math.min(pace.gapMs, 700) : pace.gapMs;
    if (nowMs - this.lastAt[source] < gap) return false;
    if (nowMs - this.lastNonManualAt < SHARED_GAP_MS) return false;
    return true;
  }

  started(source: BoltSource, nowMs: number, voices: ScheduledThunder[]): void {
    this.lastAt[source] = nowMs;
    if (source !== "manual") this.lastNonManualAt = nowMs;
    let until = nowMs;
    for (const v of voices) {
      const seconds = (v.voice.sample.durationSec ?? 6) / Math.max(0.5, v.voice.rate);
      until = Math.max(until, nowMs + v.delayMs + seconds * 1000 * 0.7);
    }
    this.ringing.push({ source, until });
  }
}
