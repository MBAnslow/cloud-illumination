/**
 * What the channel does after the leader lands. Each flash draws a
 * character, then the timing, strength, decay and lit stretch of every
 * pulse are sampled, so no two flashes play out alike:
 *
 * - single: one return stroke and a clean fade
 * - multi: several return strokes at uneven gaps, some brighter than the first
 * - flicker: a weak first stroke, then quick small flickers along parts of the
 *   channel (most in-cloud flashes)
 * - smoulder: strokes followed by a dim glow that wavers and bumps before
 *   it dies (continuing current)
 */

export type AfterflashCharacter = "single" | "multi" | "flicker" | "smoulder";

export interface StrokePulse {
  atMs: number;
  amp: number;
  tauMs: number;
  /** Stretch of the main channel this pulse lights, as fractions of its length. */
  from: number;
  to: number;
  /** Forks light with this pulse. */
  forks: boolean;
  /** Uneven brightness along the lit stretch. */
  rippleFreq: number;
  ripplePhase: number;
  rippleDepth: number;
}

export interface LingeringGlow {
  startMs: number;
  endMs: number;
  level: number;
  flickerHz: number;
  wobbleHz: number;
  phase: number;
  bumps: { atMs: number; amp: number; tauMs: number }[];
}

export interface Afterflash {
  character: AfterflashCharacter;
  pulses: StrokePulse[];
  glow: LingeringGlow | null;
  endMs: number;
}

const ATTACK_MS = 4;
const EDGE = 0.08;

function rand(): number {
  return Math.random();
}

function between(lo: number, hi: number): number {
  return lo + rand() * (hi - lo);
}

/** Interstroke gaps are skewed: mostly short, now and then long. */
function strokeGap(): number {
  const g = Math.exp(Math.log(60) + (rand() + rand() + rand() - 1.5) * 1.1);
  return Math.max(20, Math.min(320, g));
}

function pickCharacter(ground: boolean): AfterflashCharacter {
  const r = rand();
  if (ground) return r < 0.2 ? "single" : r < 0.7 ? "multi" : "smoulder";
  return r < 0.28 ? "single" : r < 0.5 ? "multi" : r < 0.88 ? "flicker" : "smoulder";
}

function ripple(): Pick<StrokePulse, "rippleFreq" | "ripplePhase" | "rippleDepth"> {
  return { rippleFreq: between(1.5, 6), ripplePhase: rand() * Math.PI * 2, rippleDepth: between(0.05, 0.4) };
}

function fullChannel(): Pick<StrokePulse, "from" | "to"> {
  return { from: 0, to: 1 };
}

function partOfChannel(ground: boolean): Pick<StrokePulse, "from" | "to"> {
  if (ground) {
    // A re-strike that fizzles before reaching the ground.
    return { from: 0, to: between(0.35, 0.85) };
  }
  const len = between(0.2, 0.6);
  const from = rand() * (1 - len);
  return { from, to: from + len };
}

function lingeringGlow(atMs: number, tauMs: number): LingeringGlow {
  const startMs = atMs + between(2, 12);
  const endMs = startMs + between(120, 450) + tauMs;
  const bumps: LingeringGlow["bumps"] = [];
  const count = 1 + Math.floor(rand() * 4);
  for (let i = 0; i < count; i++) {
    bumps.push({
      atMs: between(startMs + 20, endMs - 40),
      amp: between(0.4, 1),
      tauMs: between(15, 50),
    });
  }
  return {
    startMs,
    endMs,
    level: between(0.2, 0.45),
    flickerHz: between(5, 18),
    wobbleHz: between(0.8, 3),
    phase: rand() * Math.PI * 2,
    bumps,
  };
}

export function sampleAfterflash(
  ground: boolean,
  firstAtMs: number,
  maxRestrikes: number,
  baseTauMs: number,
): Afterflash {
  const character = pickCharacter(ground);
  const restrikes = Math.max(0, Math.floor(maxRestrikes));
  const tau = Math.max(10, baseTauMs);
  const pulses: StrokePulse[] = [];
  let glow: LingeringGlow | null = null;
  let at = firstAtMs;

  const firstAmp = character === "flicker" ? between(0.4, 0.75) : 1;
  const firstTau =
    tau *
    (character === "single"
      ? between(0.8, 1.6)
      : character === "smoulder"
        ? between(0.4, 0.8)
        : between(0.6, 1.3));
  pulses.push({ atMs: at, amp: firstAmp, tauMs: firstTau, ...fullChannel(), forks: true, ...ripple() });

  if (character === "multi" || character === "smoulder") {
    const extra =
      character === "multi"
        ? Math.max(1, Math.round(between(0.6, 1) * restrikes))
        : Math.floor(rand() * (Math.min(restrikes, 2) + 1));
    let amp = 1;
    for (let i = 0; i < extra; i++) {
      at += strokeGap();
      // Later strokes are usually weaker, but about one in five outshines the first.
      amp = rand() < 0.2 ? between(0.9, 1.2) : amp * between(0.45, 0.95);
      const partial = rand() < 0.3;
      pulses.push({
        atMs: at,
        amp: Math.max(0.15, amp),
        tauMs: tau * between(0.4, 1.3),
        ...(partial ? partOfChannel(ground) : fullChannel()),
        forks: !partial && rand() < 0.4,
        ...ripple(),
      });
    }
  }

  if (character === "flicker") {
    const count = 2 + Math.floor(rand() * (restrikes + 3));
    for (let i = 0; i < count; i++) {
      at += between(12, 75);
      pulses.push({
        atMs: at,
        amp: between(0.25, 0.75),
        tauMs: between(12, 45),
        ...partOfChannel(false),
        forks: rand() < 0.5,
        ...ripple(),
      });
    }
  }

  if (character === "smoulder") {
    const last = pulses[pulses.length - 1]!;
    glow = lingeringGlow(last.atMs, last.tauMs);
  }

  let endMs = firstAtMs;
  for (const p of pulses) endMs = Math.max(endMs, p.atMs + p.tauMs * 5);
  if (glow) endMs = Math.max(endMs, glow.endMs);
  return { character, pulses, glow, endMs };
}

function coverage(p: StrokePulse, along: number): number {
  if (p.from <= 0 && p.to >= 1) return 1;
  const inFrom = (along - (p.from - EDGE)) / EDGE;
  const inTo = (p.to + EDGE - along) / EDGE;
  return Math.max(0, Math.min(1, inFrom, inTo));
}

function pulseShape(t: number, tau: number): number {
  if (t < 0) return 0;
  return t < ATTACK_MS ? t / ATTACK_MS : Math.exp(-(t - ATTACK_MS) / tau);
}

function glowLevel(g: LingeringGlow, age: number): number {
  if (age < g.startMs || age > g.endMs) return 0;
  const span = Math.max(1, g.endMs - g.startMs);
  const x = (age - g.startMs) / span;
  const attack = Math.min(1, (age - g.startMs) / 20);
  const fade = (1 - x) ** 1.5;
  const s = (age / 1000) * Math.PI * 2;
  const waver =
    0.6 +
    0.25 * Math.sin(s * g.wobbleHz + g.phase) +
    0.15 * Math.sin(s * g.flickerHz + g.phase * 1.7) * Math.sin(s * g.flickerHz * 0.37);
  let v = g.level * attack * fade * waver;
  for (const b of g.bumps) v += g.level * b.amp * pulseShape(age - b.atMs, b.tauMs);
  return v;
}

/**
 * Channel brightness at `age` ms from birth, at a point `along` the main
 * channel (0 = origin, 1 = end). Forks pass the position they leave from.
 */
export function afterflashAt(
  a: Afterflash,
  age: number,
  along: number,
  isFork: boolean,
): number {
  if (age < (a.pulses[0]?.atMs ?? 0) || age > a.endMs) return 0;
  let v = 0;
  for (const p of a.pulses) {
    const t = age - p.atMs;
    if (t < 0) continue;
    if (isFork && !p.forks) continue;
    const cover = coverage(p, along);
    if (cover <= 0) continue;
    const texture = 1 - p.rippleDepth * (0.5 + 0.5 * Math.sin(along * p.rippleFreq * Math.PI * 2 + p.ripplePhase));
    v += p.amp * pulseShape(t, p.tauMs) * cover * texture;
  }
  if (a.glow) v += glowLevel(a.glow, age) * (isFork ? 0.5 : 1);
  return v;
}
