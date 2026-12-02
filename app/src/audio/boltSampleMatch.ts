import type {
  BoltIntensityTag,
  BoltLengthTag,
  LightningSample,
} from "../state";

/** Recent flash durations, so length bands follow the configured range. */
const recentDurations: number[] = [];
const DURATION_HISTORY = 36;
const MIN_HISTORY = 6;
let lastPickedId: string | null = null;

function tagFromUnit(u: number): BoltLengthTag {
  if (u < 1 / 3) return "short";
  if (u < 2 / 3) return "medium";
  return "long";
}

/**
 * Flash duration (ms) → short / medium / long, split into thirds of the
 * durations the current span and speed settings produce. Fixed cut-offs
 * stand in until a few flashes have been seen. A range with no real spread
 * is shared across the three tags, so every sample stays reachable.
 */
export function flashLengthTag(durationMs: number, record = false): BoltLengthTag {
  const d = Math.max(0, durationMs);
  if (record) {
    recentDurations.push(d);
    if (recentDurations.length > DURATION_HISTORY) recentDurations.shift();
  }
  if (recentDurations.length < MIN_HISTORY) return tagFromUnit(Math.random());
  let lo = Infinity;
  let hi = -Infinity;
  for (const value of recentDurations) {
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  if (hi - lo < Math.max(80, hi * 0.08)) return tagFromUnit(Math.random());
  return tagFromUnit((d - lo) / (hi - lo));
}

function choose(samples: LightningSample[]): LightningSample {
  const fresh =
    samples.length > 1 ? samples.filter((sample) => sample.id !== lastPickedId) : samples;
  const pick = fresh[Math.floor(Math.random() * fresh.length)]!;
  lastPickedId = pick.id;
  return pick;
}

/** Per-strike intensity01 [0,1] → low / medium / high band. */
export function flashIntensityTag(intensity01: number): BoltIntensityTag {
  const u = intensity01 < 0 ? 0 : intensity01 > 1 ? 1 : intensity01;
  if (u < 1 / 3) return "low";
  if (u < 2 / 3) return "medium";
  return "high";
}

function hasIntensity(
  sample: LightningSample,
  tag: BoltIntensityTag,
): boolean {
  const tags = sample.intensityTags ?? [];
  // Untagged clips are usable as a last-resort fallback only.
  return tags.length > 0 && tags.includes(tag);
}

function hasLength(sample: LightningSample, tag: BoltLengthTag): boolean {
  const tags = sample.lengthTags ?? [];
  return tags.length > 0 && tags.includes(tag);
}

function isUntagged(sample: LightningSample): boolean {
  const i = sample.intensityTags ?? [];
  const l = sample.lengthTags ?? [];
  return i.length === 0 && l.length === 0;
}

/**
 * Pick a bolt sample that best matches the flash's intensity and length
 * bands. Preference order:
 * 1. both tags match
 * 2. intensity only
 * 3. length only
 * 4. untagged clips (legacy / not yet classified)
 * 5. any remaining sample
 */
export function pickBoltSample(
  samples: LightningSample[],
  intensity01: number,
  durationMs: number,
): LightningSample | null {
  if (!samples || samples.length === 0) return null;
  const needI = flashIntensityTag(intensity01);
  const needL = flashLengthTag(durationMs, true);

  const both = samples.filter(
    (s) => hasIntensity(s, needI) && hasLength(s, needL),
  );
  if (both.length > 0) return choose(both);

  const byIntensity = samples.filter((s) => hasIntensity(s, needI));
  if (byIntensity.length > 0) return choose(byIntensity);

  const byLength = samples.filter((s) => hasLength(s, needL));
  if (byLength.length > 0) return choose(byLength);

  const untagged = samples.filter(isUntagged);
  if (untagged.length > 0) return choose(untagged);

  return choose(samples);
}
