import type {
  EllipsoidParams,
  LightningAnimParams,
  LightningColorStop,
  LightningColorTracks,
  LightningKeyframe,
  LightningPalette,
  LightningParams,
  LightningVolume,
} from "../state";
import {
  applyCloudTransform,
  inverseCloudTransform,
  type CloudTransform,
} from "../scene/cloudTransform";
import { hexToVec3 } from "./shade";
import {
  sampleSurfaceBranches,
  sampleSurfacePolyline,
} from "./lightningSurface";
import { srgbChannelToLinear } from "./ledColor";
import {
  ensureSpriteImage,
  getCachedSpriteImage,
  sampleSpriteRgb,
} from "./spriteImageCache";

export interface BoltBranch {
  /** Flat [x,y,z,...] world-space branch polyline starting at the fork. */
  path: Float32Array;
  /** Relative brightness vs the main bolt, typically ~0.45–0.65. */
  strength: number;
  /**
   * Main-path vertex index where this branch forks. Used so the branch
   * only ignites once the main tip reaches that junction.
   */
  forkVertex: number;
}

/** In-cloud flash vs cloud-to-ground power strike. */
export type BoltKind = "cloud" | "strike";

/** What asked for the flash: the storm timer, a button, or the controller mic. */
export type BoltSource = "auto" | "manual" | "mic";

export interface BoltStrike {
  bornMs: number;
  durationMs: number;
  kind: BoltKind;
  source: BoltSource;
  /** Flat [x0,y0,z0, x1,y1,z1, ...] world-space bolt polyline. */
  path: Float32Array;
  /** Weaker side branches spawned from interior main-path vertices. */
  branches: BoltBranch[];
  /** Linear RGB of the bolt channel, baked at spawn. */
  coreColor: [number, number, number];
  /** Linear RGB of the stroke flash around the bolt, baked at spawn. */
  flashColor: [number, number, number];
  /**
   * Frozen [0,1] draw mapped through the birth intensityRange each frame
   * so the strike keeps a stable character as the storm timeline moves.
   */
  intensity01: number;
  /** Intensity range frozen at spawn from the storm timeline sample. */
  intensityRange: [number, number];
  /**
   * Peak intensity at birth (from birth intensityRange). Used for audio.
   */
  intensity: number;
  /** Per-strike bolt sample gain baked at spawn from timeline sample. */
  boltGain: number;
  /** Thunder delay (ms) baked at spawn from timeline sample. */
  thunderDelayMs: number;
  /** Stereo pan (−1…+1) baked at spawn from timeline sample. */
  pan: number;
  /** LED tail length sampled from afterglowRange at spawn. */
  afterglowMs: number;
  /** Time for the leader tip to cross the whole main path. */
  travelMs: number;
  /** Return stroke + re-strikes, timed from birth. */
  pulses: StrokePulse[];
}

export interface StrokePulse {
  atMs: number;
  amp: number;
}

/** Orthographic projection axis through the cloud AABB (sign = view direction). */
export type SpriteAxis = "x+" | "x-" | "y+" | "y-" | "z+" | "z-";

const SPRITE_AXES: SpriteAxis[] = ["x+", "x-", "y+", "y-", "z+", "z-"];

export interface SpriteFlash {
  bornMs: number;
  durationMs: number;
  sampleId: string;
  axis: SpriteAxis;
  gain: number;
  /** Live source-audio loudness, independent of the playback volume. */
  audioDynamics: number;
  strobeHz: number;
  strobeDuty: number;
}

function sampleRange(range: [number, number]): number {
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  if (hi <= lo) return lo;
  return lo + Math.random() * (hi - lo);
}

function rand(): number {
  return Math.random();
}

function vec3ToHex(v: [number, number, number]): string {
  const c = (x: number) =>
    Math.max(0, Math.min(255, Math.round(x * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(v[0])}${c(v[1])}${c(v[2])}`;
}

function lerpHex(a: string, b: string, t: number): string {
  const A = hexToVec3(a);
  const B = hexToVec3(b);
  return vec3ToHex([
    A[0] + (B[0] - A[0]) * t,
    A[1] + (B[1] - A[1]) * t,
    A[2] + (B[2] - A[2]) * t,
  ]);
}

const DEFAULT_PALETTE: LightningPalette = ["#cfe7ff", "#a8c8ff", "#fff2c9"];

/**
 * Interpolate a lightning colour-stop timeline at storm progress `u`∈[0,1].
 * Non-wrapping: clamps to first/last stop outside the stop range.
 */
export function interpolateLightningColorStops(
  stops: LightningColorStop[],
  u: number,
  fallback = "#cfe7ff",
): string {
  if (!stops || stops.length === 0) return fallback;
  if (stops.length === 1) return stops[0].color;
  const sorted = [...stops].sort((a, b) => a.t - b.t);
  const uu = u < 0 ? 0 : u > 1 ? 1 : u;
  if (uu <= sorted[0].t) return sorted[0].color;
  const last = sorted[sorted.length - 1];
  if (uu >= last.t) return last.color;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (uu < a.t || uu > b.t) continue;
    const span = b.t - a.t;
    const t = span <= 1e-9 ? 0 : (uu - a.t) / span;
    return lerpHex(a.color, b.color, t);
  }
  return last.color;
}

/** Sample main + highlight colours for the default bolt at `u`. */
export function sampleLightningColorTracks(
  tracks: LightningColorTracks,
  u: number,
): LightningPalette {
  return [
    interpolateLightningColorStops(tracks.main, u, DEFAULT_PALETTE[0]),
    interpolateLightningColorStops(tracks.highlight1, u, DEFAULT_PALETTE[1]),
    interpolateLightningColorStops(tracks.highlight2, u, DEFAULT_PALETTE[2]),
  ];
}

/**
 * Bake main → hl1 → hl2 into RGB flash stops (order preserved so main
 * leads the strike and highlights carry mid/end motion).
 */
function paletteColorStops(
  palette: LightningPalette,
): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  return [linearHex(palette[0]), linearHex(palette[1]), linearHex(palette[2])];
}

function linearHex(hex: string): [number, number, number] {
  const [r, g, b] = hexToVec3(hex);
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

function paletteTintRgb(
  palette: LightningPalette,
): [number, number, number] {
  const c0 = linearHex(palette[0]);
  const c1 = linearHex(palette[1]);
  const c2 = linearHex(palette[2]);
  return [
    (c0[0] + c1[0] + c2[0]) / 3,
    (c0[1] + c1[1] + c2[1]) / 3,
    (c0[2] + c1[2] + c2[2]) / 3,
  ];
}

/**
 * Interpolate through a 3-stop color ramp at u in [0,1]. u=0 -> stop0,
 * u=0.5 -> stop1, u=1 -> stop2. Linear between adjacent stops.
 */
function sampleColorRamp(
  stops: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ],
  u: number,
): [number, number, number] {
  const uu = u < 0 ? 0 : u > 1 ? 1 : u;
  if (uu <= 0.5) {
    const t = uu * 2;
    const a = stops[0];
    const b = stops[1];
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
  }
  const t = (uu - 0.5) * 2;
  const a = stops[1];
  const b = stops[2];
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/**
 * Mean radius the falloff distance was tuned on (the default cloud
 * ellipsoid). Arch lightning multiplies that distance by
 * archMean / this, so the glow stays the same fraction of the structure.
 */
export const LIGHTNING_REFERENCE_RADIUS = 1;

/** Cuboid in the scaled layout space bolts are sampled in. */
export function lightningVolumeBox(
  volume: LightningVolume,
  meshScale: number,
): { center: [number, number, number]; half: [number, number, number]; fit: number } {
  const absScale = Math.abs(meshScale);
  const half: [number, number, number] = [
    Math.max(1e-3, volume.size[0] * 0.5 * absScale),
    Math.max(1e-3, volume.size[1] * 0.5 * absScale),
    Math.max(1e-3, volume.size[2] * 0.5 * absScale),
  ];
  const mean = (half[0] + half[1] + half[2]) / 3;
  return {
    center: [
      volume.center[0] * meshScale,
      volume.center[1] * meshScale,
      volume.center[2] * meshScale,
    ],
    half,
    fit: mean / LIGHTNING_REFERENCE_RADIUS,
  };
}


/**
 * Sum of segment lengths of a packed `[x, y, z, x, y, z, ...]` polyline
 * in world units. Returns 0 for a degenerate (0 or 1 vertex) path.
 */
function polylineLength(path: Float32Array): number {
  const verts = path.length / 3;
  if (verts < 2) return 0;
  let total = 0;
  for (let i = 1; i < verts; i++) {
    const j = i * 3;
    const dx = path[j] - path[j - 3];
    const dy = path[j + 1] - path[j - 2];
    const dz = path[j + 2] - path[j - 1];
    total += Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  return total;
}

/**
 * Squared distance from point p to segment (a, b). Returns 0 if a == b.
 */
function pointSegmentDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const ab2 = abx * abx + aby * aby + abz * abz;
  const t = ab2 > 1e-9 ? (apx * abx + apy * aby + apz * abz) / ab2 : 0;
  const tc = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + abx * tc - px;
  const cy = ay + aby * tc - py;
  const cz = az + abz * tc - pz;
  return cx * cx + cy * cy + cz * cz;
}

/**
 * Fraction of the bolt polyline that is "lit" at `age` ms into the
 * flash. The tip races from the origin to the destination during the
 * first ~25% of the flash window, then stays fully deployed for the
 * remainder. Returns a value in [0, 1].
 */
export function boltTravelHead(age: number, travelMs: number): number {
  if (age < 0) return 0;
  return Math.min(1, age / Math.max(1, travelMs));
}

const STROKE_ATTACK_MS = 4;
const RESIDUAL_LEVEL = 0.1;
const RESTRIKE_GAP_MS: [number, number] = [55, 140];
const LEADER_HOLD_LEVEL = 0.6;

export function sampleStrokePulses(travelMs: number, maxRestrikes: number): StrokePulse[] {
  const pulses: StrokePulse[] = [{ atMs: travelMs, amp: 1 }];
  const max = Math.max(0, Math.floor(maxRestrikes));
  const count = Math.floor(rand() * (max + 1));
  let at = travelMs;
  let amp = 1;
  for (let i = 0; i < count; i++) {
    at += RESTRIKE_GAP_MS[0] + rand() * (RESTRIKE_GAP_MS[1] - RESTRIKE_GAP_MS[0]);
    amp *= 0.55 + rand() * 0.35;
    pulses.push({ atMs: at, amp });
  }
  return pulses;
}

export function strokeLevel(
  age: number,
  pulses: StrokePulse[],
  tauMs: number,
  durationMs: number,
): number {
  if (pulses.length === 0 || age < pulses[0]!.atMs || age > durationMs) return 0;
  const tau = Math.max(10, tauMs);
  let v = 0;
  for (const p of pulses) {
    const t = age - p.atMs;
    if (t < 0) continue;
    v +=
      p.amp *
      (t < STROKE_ATTACK_MS ? t / STROKE_ATTACK_MS : Math.exp(-(t - STROKE_ATTACK_MS) / tau));
  }
  const first = pulses[0]!.atMs;
  const remain = Math.max(1, durationMs - first);
  const fade = 1 - (age - first) / remain;
  return v + RESIDUAL_LEVEL * fade * fade;
}

export function strikeDurationMs(travelMs: number, pulses: StrokePulse[], tauMs: number): number {
  const last = pulses.length > 0 ? pulses[pulses.length - 1]!.atMs : travelMs;
  return Math.max(30, travelMs * 4, last + Math.max(10, tauMs) * 5);
}

function linearBolt(hex: string): [number, number, number] {
  const c = hexToVec3(hex);
  return [srgbChannelToLinear(c[0]), srgbChannelToLinear(c[1]), srgbChannelToLinear(c[2])];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPair(
  a: [number, number],
  b: [number, number],
  t: number,
): [number, number] {
  const lo = lerp(a[0], b[0], t);
  const hi = lerp(a[1], b[1], t);
  return [Math.min(lo, hi), Math.max(lo, hi)];
}

function cloneAnim(v: LightningAnimParams): LightningAnimParams {
  return {
    intensityRange: [v.intensityRange[0], v.intensityRange[1]],
    strikesPerMinute: v.strikesPerMinute,
    strikePerMinute: v.strikePerMinute,
    spritesPerMinute: v.spritesPerMinute ?? 0,
    spriteStrobeDutyRange: [
      v.spriteStrobeDutyRange?.[0] ?? 0.45,
      v.spriteStrobeDutyRange?.[1] ?? 0.45,
    ],
    subFlashes: v.subFlashes,
    spanScale: v.spanScale,
    minSpanScale: v.minSpanScale,
    boltGain: v.boltGain,
    spriteGain: v.spriteGain ?? 1,
    backgroundGain: v.backgroundGain,
    thunderDelayMs: v.thunderDelayMs,
    pan: v.pan,
  };
}

function lerpAnim(
  a: LightningAnimParams,
  b: LightningAnimParams,
  t: number,
): LightningAnimParams {
  const spanScale = lerp(a.spanScale, b.spanScale, t);
  const minSpanScale = Math.min(
    spanScale,
    lerp(a.minSpanScale, b.minSpanScale, t),
  );
  const spritesA = a.spritesPerMinute ?? 0;
  const spritesB = b.spritesPerMinute ?? 0;
  const spriteGainA = a.spriteGain ?? 1;
  const spriteGainB = b.spriteGain ?? 1;
  const dutyA = a.spriteStrobeDutyRange ?? [0.45, 0.45];
  const dutyB = b.spriteStrobeDutyRange ?? [0.45, 0.45];
  return {
    intensityRange: lerpPair(a.intensityRange, b.intensityRange, t),
    strikesPerMinute: lerp(a.strikesPerMinute, b.strikesPerMinute, t),
    strikePerMinute: lerp(a.strikePerMinute, b.strikePerMinute, t),
    spritesPerMinute: lerp(spritesA, spritesB, t),
    spriteStrobeDutyRange: lerpPair(dutyA, dutyB, t),
    subFlashes: Math.max(0, Math.min(1, lerp(a.subFlashes, b.subFlashes, t))),
    spanScale,
    minSpanScale,
    boltGain: lerp(a.boltGain, b.boltGain, t),
    spriteGain: lerp(spriteGainA, spriteGainB, t),
    backgroundGain: lerp(a.backgroundGain, b.backgroundGain, t),
    thunderDelayMs: lerp(a.thunderDelayMs, b.thunderDelayMs, t),
    pan: lerp(a.pan, b.pan, t),
  };
}

/**
 * Linearly interpolate animatable lightning snapshots at normalized
 * active-window progress `u` in [0, 1].
 */
export function sampleLightningKeyframe(
  keyframes: LightningKeyframe[],
  u: number,
): LightningAnimParams {
  if (!keyframes || keyframes.length === 0) {
    return {
      intensityRange: [0.9, 1.5],
      strikesPerMinute: 12,
      strikePerMinute: 1,
      spritesPerMinute: 1,
      spriteStrobeDutyRange: [0.3, 0.6],
      subFlashes: 0.4,
      spanScale: 0.85,
      minSpanScale: 0.5,
      boltGain: 0.8,
      spriteGain: 1.4,
      backgroundGain: 0.35,
      thunderDelayMs: 800,
      pan: 0,
    };
  }
  const uu = u < 0 ? 0 : u > 1 ? 1 : u;
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  if (uu <= sorted[0].t) return cloneAnim(sorted[0].values);
  const last = sorted[sorted.length - 1];
  if (uu >= last.t) return cloneAnim(last.values);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (uu < a.t || uu > b.t) continue;
    const span = b.t - a.t;
    const t = span <= 1e-9 ? 0 : (uu - a.t) / span;
    return lerpAnim(a.values, b.values, t);
  }
  return cloneAnim(last.values);
}

export function mapIntensity01(
  range: [number, number],
  intensity01: number,
): number {
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  const t = intensity01 < 0 ? 0 : intensity01 > 1 ? 1 : intensity01;
  return lo + (hi - lo) * t;
}

/**
 * Scalar channel extractor for the keyframe plot (normalized roughly to
 * a sensible display range per channel).
 */
export type LightningPlotChannel =
  | "intensity"
  | "strikesPerMinute"
  | "strikePerMinute"
  | "spritesPerMinute"
  | "subFlashes"
  | "span"
  | "boltGain"
  | "spriteGain"
  | "backgroundGain"
  | "thunderDelay"
  | "pan";

export function samplePlotChannel(
  keyframes: LightningKeyframe[],
  u: number,
  channel: LightningPlotChannel,
): number {
  const live = sampleLightningKeyframe(keyframes, u);
  switch (channel) {
    case "intensity":
      return (live.intensityRange[0] + live.intensityRange[1]) * 0.5;
    case "strikesPerMinute":
      return live.strikesPerMinute;
    case "strikePerMinute":
      return live.strikePerMinute;
    case "spritesPerMinute":
      return live.spritesPerMinute;
    case "subFlashes":
      return live.subFlashes;
    case "span":
      return (live.minSpanScale + live.spanScale) * 0.5;
    case "boltGain":
      return live.boltGain;
    case "spriteGain":
      return live.spriteGain;
    case "backgroundGain":
      return live.backgroundGain;
    case "thunderDelay":
      return live.thunderDelayMs / 1000;
    case "pan":
      // Map −1…+1 → 0…1 for the plot.
      return (live.pan + 1) * 0.5;
    default:
      return 0;
  }
}

/** For range channels, returns lo/hi; otherwise null (use scalar sample). */
export function samplePlotChannelRange(
  keyframes: LightningKeyframe[],
  u: number,
  channel: LightningPlotChannel,
): { lo: number; hi: number } | null {
  if (channel !== "intensity" && channel !== "span") return null;
  const live = sampleLightningKeyframe(keyframes, u);
  if (channel === "intensity") {
    const lo = Math.min(live.intensityRange[0], live.intensityRange[1]);
    const hi = Math.max(live.intensityRange[0], live.intensityRange[1]);
    return { lo, hi };
  }
  const lo = Math.min(live.minSpanScale, live.spanScale);
  const hi = Math.max(live.minSpanScale, live.spanScale);
  return { lo, hi };
}

export function isRangePlotChannel(channel: LightningPlotChannel): boolean {
  return channel === "intensity" || channel === "span";
}

/**
 * Intensity range at storm timeline progress `u` (defaults to peak stop
 * when `u` omitted — used for opacity normalisation).
 */
export function peakIntensityRange(
  keyframes: LightningKeyframe[],
  u?: number,
): [number, number] {
  if (typeof u === "number") {
    return sampleLightningKeyframe(keyframes, u).intensityRange;
  }
  // Fallback: brightest stop on the curve.
  if (!keyframes || keyframes.length === 0) return [0.9, 1.5];
  let best: [number, number] = [
    keyframes[0].values.intensityRange[0],
    keyframes[0].values.intensityRange[1],
  ];
  let bestMid =
    (Math.min(best[0], best[1]) + Math.max(best[0], best[1])) * 0.5;
  for (let i = 1; i < keyframes.length; i++) {
    const r = keyframes[i].values.intensityRange;
    const lo = Math.min(r[0], r[1]);
    const hi = Math.max(r[0], r[1]);
    const mid = (lo + hi) * 0.5;
    if (mid > bestMid) {
      bestMid = mid;
      best = [lo, hi];
    }
  }
  return [Math.min(best[0], best[1]), Math.max(best[0], best[1])];
}

/**
 * Per-flash brightness shape (independent of storm keyframes): fast
 * attack then exponential decay over the strike lifetime.
 */
function flashBrightness(u: number): number {
  const uu = u < 0 ? 0 : u > 1 ? 1 : u;
  const attack = 0.1;
  return uu < attack
    ? uu / attack
    : Math.exp((-4 * (uu - attack)) / (1 - attack));
}

export function plotChannelMax(channel: LightningPlotChannel): number {
  switch (channel) {
    case "intensity":
      return 3;
    case "strikesPerMinute":
    case "strikePerMinute":
    case "spritesPerMinute":
      return 40;
    case "subFlashes":
      return 1;
    case "span":
      return 1;
    case "boltGain":
    case "spriteGain":
    case "backgroundGain":
      return 3;
    case "thunderDelay":
      return 2;
    case "pan":
      return 1;
    default:
      return 1;
  }
}

interface PathLight {
  path: Float32Array;
  ageOffsetMs: number;
  segTravel: number;
  strength: number;
  leaderTauMs: number;
  holdUntilMs: number;
  stroke: number;
  invCutoff: number;
  cutoffSq: number;
  curve: number;
  invReach: number;
  flashGlow: number;
}

function accumulatePathContribution(
  positions: Float32Array,
  n: number,
  out: Float32Array,
  age: number,
  light: PathLight,
  core: [number, number, number],
  flash: [number, number, number],
): void {
  const { path, ageOffsetMs, segTravel, strength, stroke } = light;
  const localAge0 = age - ageOffsetMs;
  if (localAge0 < 0 || strength <= 0) return;
  const totalSegs = path.length / 3 - 1;
  if (totalSegs <= 0) return;
  const litSegs = Math.min(totalSegs, Math.ceil(localAge0 / Math.max(1e-3, segTravel)));
  if (litSegs <= 0) return;
  const segLeader = new Float32Array(litSegs);
  const segFlash = new Float32Array(litSegs);
  const attackMs = 16;
  const tau = Math.max(20, light.leaderTauMs);
  let anyLit = false;
  for (let seg = 0; seg < litSegs; seg++) {
    const localAge = age - (ageOffsetMs + seg * segTravel);
    if (localAge < 0) continue;
    let leader = localAge < attackMs ? localAge / attackMs : Math.exp(-(localAge - attackMs) / tau);
    if (light.holdUntilMs > 0 && localAge >= attackMs) {
      const hold = age < light.holdUntilMs ? 1 : Math.exp(-(age - light.holdUntilMs) / tau);
      leader = Math.max(leader, LEADER_HOLD_LEVEL * hold);
    }
    segFlash[seg] = stroke;
    segLeader[seg] = Math.max(0, leader - stroke);
    if (leader + segFlash[seg] > 1e-3) anyLit = true;
  }
  if (!anyLit) return;
  const { invCutoff, cutoffSq, curve, invReach } = light;
  const glowLevel = light.flashGlow * stroke;
  const glowCutoff = 6 / invReach;
  const glowCutoffSq = glowLevel > 1e-4 ? glowCutoff * glowCutoff : 0;
  const cr = core[0] * strength;
  const cg = core[1] * strength;
  const cb = core[2] * strength;
  const fr = flash[0] * strength;
  const fg = flash[1] * strength;
  const fb = flash[2] * strength;
  for (let i = 0; i < n; i++) {
    const i3 = i * 3;
    const px = positions[i3];
    const py = positions[i3 + 1];
    const pz = positions[i3 + 2];
    let lead = 0;
    let lit = 0;
    let nearestSq = Infinity;
    for (let seg = 0; seg < litSegs; seg++) {
      const e = segLeader[seg] + segFlash[seg];
      if (e <= 1e-3) continue;
      const a3 = seg * 3;
      const b3 = a3 + 3;
      const d2 = pointSegmentDistSq(px, py, pz, path[a3], path[a3 + 1], path[a3 + 2], path[b3], path[b3 + 1], path[b3 + 2]);
      if (d2 < nearestSq) nearestSq = d2;
      if (d2 < cutoffSq) {
        const w = Math.pow(1 - Math.sqrt(d2) * invCutoff, curve);
        if (e * w > lit) {
          lit = e * w;
          lead = segLeader[seg] * w;
        }
      }
    }
    const glow = nearestSq < glowCutoffSq ? glowLevel * Math.exp(-Math.sqrt(nearestSq) * invReach) : 0;
    const flashK = lit - lead + glow;
    if (lead + flashK <= 0) continue;
    out[i3] += cr * lead + fr * flashK;
    out[i3 + 1] += cg * lead + fg * flashK;
    out[i3 + 2] += cb * lead + fb * flashK;
  }
}

let ledNeighbourKey = "";
let ledNeighbourIndex: Int32Array = new Int32Array();
let ledNeighbourStart: Int32Array = new Int32Array();

function neighbourGraph(positions: Float32Array, n: number) {
  let checksum = 0;
  for (let i = 0; i < Math.min(n, 8); i++) checksum += positions[i * 3] + positions[i * 3 + 1];
  const key = `${n}:${checksum.toFixed(4)}`;
  if (key === ledNeighbourKey) return { start: ledNeighbourStart, index: ledNeighbourIndex };
  const reach = 0.035;
  const reachSq = reach * reach;
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const ax = positions[i * 3], ay = positions[i * 3 + 1], az = positions[i * 3 + 2];
    for (let j = i + 1; j < n; j++) {
      const dx = ax - positions[j * 3];
      const dy = ay - positions[j * 3 + 1];
      const dz = az - positions[j * 3 + 2];
      if (dx * dx + dy * dy + dz * dz <= reachSq) {
        lists[i].push(j);
        lists[j].push(i);
      }
    }
  }
  const start = new Int32Array(n + 1);
  const index: number[] = [];
  for (let i = 0; i < n; i++) {
    start[i] = index.length;
    index.push(...lists[i]);
  }
  start[n] = index.length;
  ledNeighbourKey = key;
  ledNeighbourStart = start;
  ledNeighbourIndex = Int32Array.from(index);
  return { start, index: ledNeighbourIndex };
}

export function dropStrayClusters(positions: Float32Array, n: number, out: Float32Array, minCluster: number): void {
  let peak = 0;
  for (let i = 0; i < n * 3; i++) if (out[i] > peak) peak = out[i];
  if (peak <= 1e-6) return;
  const litLevel = peak * 0.03;
  const { start, index } = neighbourGraph(positions, n);
  const isLit = (i: number) => out[i * 3] > litLevel || out[i * 3 + 1] > litLevel || out[i * 3 + 2] > litLevel;
  const seen = new Uint8Array(n);
  const stack: number[] = [];
  const members: number[] = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || !isLit(s)) continue;
    seen[s] = 1;
    stack.push(s);
    members.length = 0;
    while (stack.length > 0) {
      const i = stack.pop()!;
      members.push(i);
      for (let k = start[i]; k < start[i + 1]; k++) {
        const j = index[k];
        if (seen[j] || !isLit(j)) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (members.length >= minCluster) continue;
    for (const i of members) {
      out[i * 3] = 0;
      out[i * 3 + 1] = 0;
      out[i * 3 + 2] = 0;
    }
  }
}

/**
 * Map a cloud-local point onto [0,1]×[0,1] UV for orthographic projection
 * along `axis` through the ellipsoid AABB.
 */
function spriteUv(
  local: [number, number, number],
  axis: SpriteAxis,
  rx: number,
  ry: number,
  rz: number,
): [number, number] {
  const nx = (local[0] / Math.max(1e-6, rx) + 1) * 0.5;
  const ny = (local[1] / Math.max(1e-6, ry) + 1) * 0.5;
  const nz = (local[2] / Math.max(1e-6, rz) + 1) * 0.5;
  switch (axis) {
    case "x+":
      return [nz, ny];
    case "x-":
      return [1 - nz, ny];
    case "y+":
      return [nx, 1 - nz];
    case "y-":
      return [nx, nz];
    case "z+":
      return [nx, ny];
    case "z-":
      return [1 - nx, ny];
  }
}

function spriteStrobeOn(
  ageMs: number,
  hz: number,
  duty: number,
): boolean {
  if (hz <= 0) return true;
  const phase = (ageMs / 1000) * hz;
  const frac = phase - Math.floor(phase);
  return frac < duty;
}

/** Shared visual/audio gain envelope for one sprite event. */
export function spriteFlashEnvelope(sprite: SpriteFlash, nowMs: number): number {
  const age = nowMs - sprite.bornMs;
  if (age < 0 || age > sprite.durationMs || sprite.durationMs <= 0) return 0;
  if (!spriteStrobeOn(age, sprite.strobeHz, sprite.strobeDuty)) return 0;
  return flashBrightness(age / sprite.durationMs);
}

/** Bolt settings used whenever lightning is enabled. No sky-clock ramp. */
function constantLightning(params: LightningParams): LightningAnimParams {
  const duty = Math.max(0.05, Math.min(0.95, params.spriteStrobeDuty || 0.45));
  return {
    intensityRange: [
      params.intensityRange?.[0] ?? 0.9,
      params.intensityRange?.[1] ?? 1.5,
    ],
    strikesPerMinute: params.strikesPerMinute,
    strikePerMinute: params.strikePerMinute,
    spritesPerMinute: 0,
    spriteStrobeDutyRange: [duty, duty],
    subFlashes: params.subFlashes,
    spanScale: params.spanScale,
    minSpanScale: params.minSpanScale,
    boltGain: params.boltGain,
    spriteGain: 0,
    backgroundGain: params.backgroundGain,
    thunderDelayMs: params.thunderDelayMs,
    pan: params.pan,
  };
}

/**
 * Stateful controller that maintains active strikes and produces a
 * per-LED additive RGB contribution each frame.
 */
export class LightningController {
  private strikes: BoltStrike[] = [];
  private sprites: SpriteFlash[] = [];
  private lastUpdateMs = 0;
  /** Fractional expected cloud-flash accumulator. */
  private spawnAcc = 0;
  /** Fractional expected cloud-to-ground strike accumulator. */
  private spawnAccStrike = 0;
  /** Fractional expected sprite-flash accumulator. */
  private spawnAccSprite = 0;
  private manualCloud = 0;
  private manualStrike = 0;
  private manualSprite = 0;
  private micCloud = 0;

  requestManualTrigger(
    kind: "cloud" | "strike" | "sprite",
    source: "manual" | "mic" = "manual",
  ): void {
    if (kind === "cloud" && source === "mic") this.micCloud = Math.min(2, this.micCloud + 1);
    else if (kind === "cloud") this.manualCloud += 1;
    else if (kind === "strike") this.manualStrike += 1;
    else this.manualSprite += 1;
  }

  hasManualTriggers(): boolean {
    return (
      this.manualCloud > 0 ||
      this.manualStrike > 0 ||
      this.manualSprite > 0 ||
      this.micCloud > 0
    );
  }

  getStrikes(): BoltStrike[] {
    return this.strikes;
  }

  getSprites(): SpriteFlash[] {
    return this.sprites;
  }

  /** Timestamp of the last `update` tick; 0 before the first tick. */
  getLastUpdateMs(): number {
    return this.lastUpdateMs;
  }

  /**
   * Keep the spawn clock current without accruing strikes — call when
   * lightning is enabled but outside its active hour window (or when
   * the simulator is paused) so re-entry doesn't catch up a backlog.
   */
  pauseClock(nowMs: number): void {
    this.lastUpdateMs = nowMs;
    this.spawnAcc = 0;
    this.spawnAccStrike = 0;
    this.spawnAccSprite = 0;
  }

  update(
    nowMs: number,
    params: LightningParams,
    ellipsoid: EllipsoidParams,
    transform: CloudTransform,
    /** Progress through the active window, [0, 1]. */
    keyframeU: number,
    /** Optional area-uniform sampler for the actual uploaded mesh surface. */
    sampleSurfacePoint?: () => [number, number, number] | null,
  ): void {
    // Prune expired strikes / sprites.
    if (this.strikes.length > 0) {
      this.strikes = this.strikes.filter(
        (s) => nowMs - s.bornMs <= s.durationMs,
      );
    }
    if (this.sprites.length > 0) {
      this.sprites = this.sprites.filter(
        (s) => nowMs - s.bornMs <= s.durationMs,
      );
    }

    if (this.lastUpdateMs === 0) this.lastUpdateMs = nowMs;
    const dtMs = Math.max(0, nowMs - this.lastUpdateMs);
    this.lastUpdateMs = nowMs;

    const manualCloud = this.manualCloud;
    const manualStrike = this.manualStrike;
    const manualSprite = this.manualSprite;
    const micCloud = this.micCloud;
    this.manualCloud = 0;
    this.manualStrike = 0;
    this.manualSprite = 0;
    this.micCloud = 0;
    const automaticEnabled = params.enabled;

    if (!automaticEnabled) {
      this.spawnAcc = 0;
      this.spawnAccStrike = 0;
      this.spawnAccSprite = 0;
    }

    // Rates stay constant while lightning is enabled. They do not follow
    // the sky clock.
    const live = constantLightning(params);
    const cloudSpm = Number.isFinite(live.strikesPerMinute)
      ? Math.max(0, Math.min(40, live.strikesPerMinute))
      : Math.max(0, Math.min(40, Number(params.strikesPerMinute) || 0));
    const groundSpm = Number.isFinite(live.strikePerMinute)
      ? Math.max(0, Math.min(40, live.strikePerMinute))
      : Math.max(0, Math.min(40, Number(params.strikePerMinute) || 0));
    const spawnCount = (acc: number, spm: number): { next: number; n: number } => {
      const ratePerMs = spm / 60_000;
      let next = Math.min(8, acc + ratePerMs * dtMs);
      let n = 0;
      while (next >= 1) {
        n += 1;
        next -= 1;
      }
      return { next, n };
    };

    const cloud = automaticEnabled
      ? spawnCount(this.spawnAcc, cloudSpm)
      : { next: 0, n: 0 };
    this.spawnAcc = cloud.next;
    const ground = automaticEnabled
      ? spawnCount(this.spawnAccStrike, groundSpm)
      : { next: 0, n: 0 };
    this.spawnAccStrike = ground.next;
    this.spawnAccSprite = 0;
    this.sprites = [];

    const segs = Math.max(2, Math.floor(params.boltSegments));
    const spawn = (kind: BoltKind, source: BoltSource, count: number) => {
      for (let i = 0; i < count; i++) {
        this.pushStrike(
          nowMs,
          params,
          live,
          ellipsoid,
          transform,
          segs,
          kind,
          source,
          keyframeU,
          sampleSurfacePoint,
        );
      }
    };
    spawn("cloud", "auto", cloud.n);
    spawn("cloud", "manual", manualCloud);
    spawn("cloud", "mic", micCloud);
    spawn("strike", "auto", ground.n);
    spawn("strike", "manual", manualStrike);
  }

  private pushSprite(
    nowMs: number,
    params: LightningParams,
    live: LightningAnimParams,
  ): void {
    const library = params.spriteSamples ?? [];
    if (library.length === 0) return;
    const pick = library[Math.floor(rand() * library.length)]!;
    void ensureSpriteImage(pick.id);
    const axis = SPRITE_AXES[Math.floor(rand() * SPRITE_AXES.length)]!;
    const durationMs = Math.max(
      20,
      Math.min(3000, Number(params.spriteDurationMs) || 180),
    );
    const strobeHz = Math.max(
      1,
      Math.min(60, Number(params.spriteStrobeHz) || 18),
    );
    const dutyRange = live.spriteStrobeDutyRange ?? [
      params.spriteStrobeDuty,
      params.spriteStrobeDuty,
    ];
    const strobeDuty = Math.max(0.05, Math.min(0.95, sampleRange(dutyRange)));
    const gain = Math.max(0, live.spriteGain ?? params.spriteGain ?? 1);
    this.sprites.push({
      bornMs: nowMs,
      durationMs,
      sampleId: pick.id,
      axis,
      gain,
      audioDynamics: 1,
      strobeHz,
      strobeDuty,
    });
  }

  private pushStrike(
    nowMs: number,
    params: LightningParams,
    live: LightningAnimParams,
    ellipsoid: EllipsoidParams,
    transform: CloudTransform,
    segs: number,
    kind: BoltKind,
    source: BoltSource,
    keyframeU: number,
    sampleSurfacePoint?: () => [number, number, number] | null,
  ): void {
    const jitter = Math.max(0, sampleRange(params.boltJitterRange));
    const intensity01 = rand();
    // Ground strikes hit harder: boost the sampled intensity range.
    const force = kind === "strike" ? 1.85 : 1;
    const intensityRange: [number, number] = [
      live.intensityRange[0] * force,
      live.intensityRange[1] * force,
    ];
    const intensity = Math.max(0, mapIntensity01(intensityRange, intensity01));
    const spanHi = Math.max(0.05, Math.min(1, live.spanScale));
    const spanLo = Math.max(0, Math.min(spanHi, live.minSpanScale));
    const localBolt = sampleSurfacePolyline(
      ellipsoid,
      kind === "strike" ? segs + 4 : segs,
      jitter,
      kind === "strike" ? 1 : spanHi,
      kind === "strike" ? 0 : spanLo,
      kind === "strike",
    );
    const path = new Float32Array(localBolt.points.length * 3);
    for (let i = 0; i < localBolt.points.length; i++) {
      const world = applyCloudTransform(localBolt.points[i], transform);
      path[i * 3] = world[0];
      path[i * 3 + 1] = world[1];
      path[i * 3 + 2] = world[2];
    }
    // Flash duration is derived from the actual polyline length and a
    // per-strike sampled travel speed. Longer bolts and slower speeds
    // → longer flashes. The `* 4` keeps the existing 25% travel /
    // 75% fade envelope split intact.
    // Ground strikes travel faster (more "force") but are much longer,
    // so the flash still reads as a powerful event.
    const speedBase = Math.max(
      0.1,
      Math.min(1, sampleRange(params.travelSpeedRange)),
    );
    const speed = kind === "strike" ? speedBase * 2.2 : speedBase;
    const pathLen = polylineLength(path);
    const travelMs = Math.max(30, (pathLen / speed) * 1000);
    const afterglowMs = Math.max(20, Math.min(250, sampleRange(params.afterglowRange)));
    const flashDelayMs = Math.max(0, Math.min(1500, params.flashDelayMs ?? 0));
    const pulses = sampleStrokePulses(travelMs + flashDelayMs, params.restrikes ?? 2);
    const duration = strikeDurationMs(travelMs, pulses, afterglowMs);
    const branchProb = Math.max(0, Math.min(1, live.subFlashes));
    // Ground strikes branch a bit less often — force is in the trunk + flood.
    const branches = sampleSurfaceBranches(
      localBolt,
      kind === "strike" ? branchProb * 0.55 : branchProb,
      jitter,
      ellipsoid,
    ).map((branch) => {
      const branchPath = new Float32Array(branch.path.length * 3);
      for (let i = 0; i < branch.path.length; i++) {
        const world = applyCloudTransform(branch.path[i], transform);
        branchPath[i * 3] = world[0];
        branchPath[i * 3 + 1] = world[1];
        branchPath[i * 3 + 2] = world[2];
      }
      return {
        path: branchPath,
        strength: branch.strength,
        forkVertex: branch.forkVertex,
      };
    });
    const boltGain =
      Math.max(0, live.boltGain) * (kind === "strike" ? 1.6 : 1);
    this.strikes.push({
      bornMs: nowMs,
      durationMs: duration,
      kind,
      source,
      path,
      branches,
      coreColor: linearBolt(params.boltColor || "#ffffff"),
      flashColor: linearBolt(params.secondaryColor || "#f2f9be"),
      afterglowMs,
      travelMs,
      pulses,
      intensity01,
      intensityRange,
      intensity,
      boltGain,
      thunderDelayMs: Math.max(0, Math.min(2000, live.thunderDelayMs)),
      pan: Math.max(-1, Math.min(1, live.pan)),
    });
  }

  /**
   * Additively write per-LED RGB contribution into `out`.
   * Also zeroes `out` first so callers don't have to.
   */
  contribute(
    positions: Float32Array,
    n: number,
    out: Float32Array,
    nowMs: number,
    params: LightningParams,
    ellipsoid: EllipsoidParams,
    transform: CloudTransform,
  ): void {
    out.fill(0);
    const hasBolts = this.strikes.length > 0;
    const hasSprites = this.sprites.length > 0;
    if (!hasBolts && !hasSprites) return;

    if (hasBolts) {
      for (const s of this.strikes) {
        const age = nowMs - s.bornMs;
        if (age < 0 || age > s.durationMs) continue;
        const path = s.path;
        const totalSegs = path.length / 3 - 1;
        if (totalSegs <= 0) continue;

        const baseFall = Math.max(1e-4, Math.min(0.1, params.falloffDistance));
        const falloff = s.kind === "strike" ? Math.min(0.3, baseFall * 1.5) : baseFall;
        const cutoff = 5.5 * falloff;
        const reach = Math.max(0.005, Math.min(0.1, params.flashReach ?? 0.08));
        const segTravel = s.travelMs / totalSegs;
        const stroke = strokeLevel(age, s.pulses, s.afterglowMs, s.durationMs);
        const mainLight: PathLight = {
          path,
          ageOffsetMs: 0,
          segTravel,
          strength: s.kind === "strike" ? 1.35 : 1,
          leaderTauMs: s.afterglowMs,
          holdUntilMs: (s.pulses[0]?.atMs ?? 0) > s.travelMs ? s.pulses[0]!.atMs : 0,
          stroke,
          invCutoff: 1 / cutoff,
          cutoffSq: cutoff * cutoff,
          curve: Math.max(0.25, Math.min(8, params.falloffCurve ?? 5.5)),
          invReach: 1 / reach,
          flashGlow: Math.max(0, Math.min(0.1, params.flashGlow ?? 0.1)),
        };
        const strikeGain = Math.max(0, mapIntensity01(s.intensityRange, s.intensity01));
        const core: [number, number, number] = [
          s.coreColor[0] * strikeGain,
          s.coreColor[1] * strikeGain,
          s.coreColor[2] * strikeGain,
        ];
        const flash: [number, number, number] = [
          s.flashColor[0] * strikeGain,
          s.flashColor[1] * strikeGain,
          s.flashColor[2] * strikeGain,
        ];
        accumulatePathContribution(positions, n, out, age, mainLight, core, flash);
        for (const branch of s.branches) {
          const forkDelay = branch.forkVertex * segTravel;
          if (age < forkDelay) continue;
          if (branch.path.length / 3 - 1 <= 0) continue;
          accumulatePathContribution(positions, n, out, age, {
            ...mainLight,
            path: branch.path,
            ageOffsetMs: forkDelay,
            strength: branch.strength,
          }, core, flash);
        }
      }
      const minCluster = Math.max(1, Math.round(params.minCluster ?? 1));
      if (minCluster > 1) dropStrayClusters(positions, n, out, minCluster);
    }

    if (hasSprites) {
      const rx = Math.max(1e-6, ellipsoid.rx);
      const ry = Math.max(1e-6, ellipsoid.ry);
      const rz = Math.max(1e-6, ellipsoid.rz);
      for (const sp of this.sprites) {
        const age = nowMs - sp.bornMs;
        if (age < 0 || age > sp.durationMs) continue;
        const visualEnvelope =
          params.spriteAudioReactiveBrightness &&
          (params.spriteAudioSamples?.length ?? 0) > 0
          ? Math.max(0, Math.min(1, sp.audioDynamics))
          : spriteFlashEnvelope(sp, nowMs);
        if (visualEnvelope <= 1e-4) continue;
        const img = getCachedSpriteImage(sp.sampleId);
        if (!img) {
          void ensureSpriteImage(sp.sampleId);
          continue;
        }
        const env = visualEnvelope * sp.gain;
        if (env <= 1e-4) continue;
        for (let i = 0; i < n; i++) {
          const i3 = i * 3;
          const world: [number, number, number] = [
            positions[i3]!,
            positions[i3 + 1]!,
            positions[i3 + 2]!,
          ];
          const local = inverseCloudTransform(world, transform);
          const [uu, vv] = spriteUv(local, sp.axis, rx, ry, rz);
          const rgb = sampleSpriteRgb(
            img,
            Math.max(0, Math.min(1, uu)),
            Math.max(0, Math.min(1, vv)),
          );
          if (!rgb) continue;
          out[i3] += rgb[0] * env;
          out[i3 + 1] += rgb[1] * env;
          out[i3 + 2] += rgb[2] * env;
        }
      }
    }
  }

  /**
   * Envelope value at `nowMs` for a given strike, used for 3D visualisation
   * opacity so the drawn bolt fades along the same curve as the LEDs.
   */
  strikeEnvelope(
    strike: BoltStrike,
    nowMs: number,
  ): number {
    const age = nowMs - strike.bornMs;
    if (age < 0 || age > strike.durationMs || strike.durationMs <= 0) return 0;
    const u = age / strike.durationMs;
    const peak =
      mapIntensity01(strike.intensityRange, strike.intensity01) *
      flashBrightness(u);
    return Math.max(0, peak);
  }

  /**
   * Effective color for a strike at `nowMs`, matched to contribute.
   */
  strikeColor(
    strike: BoltStrike,
    nowMs: number,
  ): [number, number, number] {
    const age = nowMs - strike.bornMs;
    const u = strike.durationMs > 0 ? age / strike.durationMs : 0;
    return strike.coreColor;
  }
}

/**
 * Module-scoped controller shared between the LED shading pipeline and
 * the 3D bolt visualisation so both see the same active strikes.
 */
export const sharedLightningController = new LightningController();
