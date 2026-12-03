import type { EllipsoidParams } from "../state";

/**
 * Bolts crawl the skin of a capsule fitted inside the lightning volume:
 * its longest side is the axis, the other two set an oval cross-section,
 * and the ends are rounded. A chord through the interior would stay far
 * from the LEDs, which sit out near the boundary.
 *
 * Work happens in a unit space where the capsule is a segment of
 * half-length `len` along `axis` with radius 1; `scale` maps it back.
 */

type Vec3 = [number, number, number];

/** Furthest a kink may push sideways, as a share of the capsule radius. */
const MAX_KINK = 0.55;

interface Capsule {
  axis: 0 | 1 | 2;
  /** Straight half-length in unit space. */
  len: number;
  scale: Vec3;
}

export interface SurfacePolyline {
  points: Vec3[];
  /** The same vertices in the capsule's unit space. */
  unit: Vec3[];
}

function rand(): number {
  return Math.random();
}

export function capsuleOf(box: EllipsoidParams): Capsule {
  const half: Vec3 = [
    Math.max(1e-4, box.rx),
    Math.max(1e-4, box.ry),
    Math.max(1e-4, box.rz),
  ];
  const axis = (half[0] >= half[1] && half[0] >= half[2] ? 0 : half[1] >= half[2] ? 1 : 2) as
    | 0
    | 1
    | 2;
  const others = [0, 1, 2].filter((i) => i !== axis);
  const cap = Math.min(half[others[0]!]!, half[others[1]!]!);
  const scale: Vec3 = [half[0], half[1], half[2]];
  scale[axis] = cap;
  return { axis, len: Math.max(0, half[axis] - cap) / cap, scale };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3, k = 1): Vec3 {
  return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unitVec(a: Vec3): Vec3 {
  const n = norm(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
}

function randomDirection(): Vec3 {
  for (;;) {
    const v: Vec3 = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
    const n = norm(v);
    if (n > 1e-3 && n <= 1) return [v[0] / n, v[1] / n, v[2] / n];
  }
}

function axisPoint(c: Capsule, q: Vec3): Vec3 {
  const p: Vec3 = [0, 0, 0];
  p[c.axis] = Math.max(-c.len, Math.min(c.len, q[c.axis]));
  return p;
}

/** Outward unit normal at a surface point (unit space). */
function normalAt(c: Capsule, q: Vec3): Vec3 {
  return unitVec(sub(q, axisPoint(c, q)));
}

/** Nearest point on the capsule skin, pushing out from the axis. */
function project(c: Capsule, q: Vec3): Vec3 {
  const s = axisPoint(c, q);
  let d = sub(q, s);
  if (norm(d) < 1e-9) {
    d = randomDirection();
    d[c.axis] = 0;
    if (norm(d) < 1e-9) d[(c.axis + 1) % 3] = 1;
  }
  return add(s, unitVec(d));
}

function toWorld(c: Capsule, q: Vec3): Vec3 {
  return [q[0] * c.scale[0], q[1] * c.scale[1], q[2] * c.scale[2]];
}

/** Area-weighted point on the skin; `span` keeps it toward the middle. */
function sampleAnywhere(c: Capsule, span: number): Vec3 {
  const s = Math.max(0.05, Math.min(1, span));
  const tube = c.len / (c.len + 1);
  if (rand() < tube) {
    const around = randomDirection();
    around[c.axis] = 0;
    const q = unitVec(around);
    q[c.axis] = (rand() * 2 - 1) * c.len * s;
    return project(c, q);
  }
  for (let i = 0; i < 32; i++) {
    const dir = randomDirection();
    if (Math.abs(dir[c.axis]) > s) continue;
    const q: Vec3 = [dir[0], dir[1], dir[2]];
    q[c.axis] += dir[c.axis] >= 0 ? c.len : -c.len;
    return q;
  }
  const q = randomDirection();
  q[c.axis] = 0;
  return project(c, q);
}

/** A point whose outward normal leans up (+y) or down (−y). */
function sampleFacing(c: Capsule, up: boolean, span: number): Vec3 {
  const s = Math.max(0.05, Math.min(1, span));
  const minLean = Math.cos(s * (Math.PI / 3));
  const sign = up ? 1 : -1;
  let best: Vec3 | null = null;
  let bestLean = -Infinity;
  for (let i = 0; i < 64; i++) {
    const q = sampleAnywhere(c, 1);
    const lean = normalAt(c, q)[1] * sign;
    if (lean >= minLean) return q;
    if (lean > bestLean) {
      bestLean = lean;
      best = q;
    }
  }
  return best ?? project(c, [0, sign * (c.axis === 1 ? c.len + 1 : 1), 0]);
}

/** Straight chord pressed onto the skin, detouring when it would cut through the axis. */
function routeWaypoints(c: Capsule, a: Vec3, b: Vec3): Vec3[] {
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const offAxis = norm(sub(mid, axisPoint(c, mid)));
  if (offAxis >= 0.35) return [a, b];
  const along = unitVec(sub(b, a));
  let side = randomDirection();
  side = unitVec(sub(side, [along[0] * dot(side, along), along[1] * dot(side, along), along[2] * dot(side, along)]));
  if (norm(side) < 1e-6) side = normalAt(c, a);
  return [a, project(c, add(mid, side, 1.5)), b];
}

function arcLength(points: Vec3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += norm(sub(points[i]!, points[i - 1]!));
  return total;
}

function trace(c: Capsule, a: Vec3, b: Vec3, segments: number, jitter: number): Vec3[] {
  const stops = routeWaypoints(c, a, b);
  const legLens = stops.slice(1).map((p, i) => norm(sub(p, stops[i]!)));
  const totalChord = legLens.reduce((s, n) => s + n, 0) || 1;
  const n = Math.max(2, Math.floor(segments));
  const counts = legLens.map((len) => Math.max(1, Math.round(n * (len / totalChord))));

  const base: Vec3[] = [project(c, stops[0]!)];
  for (let li = 0; li < legLens.length; li++) {
    const from = stops[li]!;
    const to = stops[li + 1]!;
    const k = counts[li]!;
    for (let i = 1; i <= k; i++) {
      const t = i / k;
      base.push(project(c, add(from, sub(to, from), t)));
    }
  }

  // Points pressed out from near the axis land unevenly; split long steps
  // on the skin so no straight segment cuts through the inside.
  for (let pass = 0; pass < 4; pass++) {
    const limit = (arcLength(base) / n) * 1.6;
    let split = false;
    for (let i = base.length - 1; i > 0; i--) {
      const a = base[i - 1]!;
      const b = base[i]!;
      if (norm(sub(b, a)) <= limit) continue;
      base.splice(i, 0, project(c, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]));
      split = true;
    }
    if (!split) break;
  }

  const lateral = Math.max(0, jitter) * arcLength(base);
  const freq = 1 + Math.floor(rand() * 3);
  const phase = rand() * Math.PI * 2;
  const waveAmp = (rand() * 2 - 1) * lateral * 0.55;
  const last = base.length - 1;
  const out: Vec3[] = [base[0]!];
  for (let i = 1; i < last; i++) {
    const t = i / last;
    const anchor = Math.sin(t * Math.PI);
    const tangent = unitVec(sub(base[i + 1]!, base[i - 1]!));
    const side = unitVec(cross(tangent, normalAt(c, base[i]!)));
    // A round skin has no edge to stop a kink; unchecked it wraps around.
    const off = Math.max(
      -MAX_KINK,
      Math.min(
        MAX_KINK,
        (rand() * 2 - 1) * lateral * 0.3 * anchor +
          Math.sin(t * Math.PI * freq + phase) * waveAmp * anchor,
      ),
    );
    out.push(project(c, add(base[i]!, side, off)));
  }
  out.push(base[last]!);
  return out;
}

export function sampleSurfacePolyline(
  box: EllipsoidParams,
  segments: number,
  jitter: number,
  spanScale: number,
  minSpanScale: number,
  ground: boolean,
): SurfacePolyline {
  const c = capsuleOf(box);
  const mean = (Math.max(1e-4, box.rx) + Math.max(1e-4, box.ry) + Math.max(1e-4, box.rz)) / 3;
  const minLen = Math.max(0, minSpanScale) * mean;
  const ends = (): [Vec3, Vec3] =>
    ground
      ? [sampleFacing(c, true, spanScale), sampleFacing(c, false, spanScale)]
      : [sampleAnywhere(c, spanScale), sampleAnywhere(c, spanScale)];
  let unit: Vec3[] = [];
  let points: Vec3[] = [];
  for (let tries = 0; tries < 13; tries++) {
    const [a, b] = ends();
    unit = trace(c, a, b, segments, jitter);
    points = unit.map((q) => toWorld(c, q));
    if (arcLength(points) >= minLen) break;
  }
  return { points, unit };
}

export interface SurfaceBranch {
  path: Vec3[];
  strength: number;
  forkVertex: number;
}

/** Short forks that leave the main channel sideways along the skin. */
export function sampleSurfaceBranches(
  bolt: SurfacePolyline,
  branchProb: number,
  jitter: number,
  box: EllipsoidParams,
): SurfaceBranch[] {
  const p = Math.max(0, Math.min(1, branchProb));
  if (p <= 0 || bolt.unit.length < 3) return [];
  const c = capsuleOf(box);
  const branches: SurfaceBranch[] = [];
  const remainFrom = (index: number) => arcLength(bolt.unit.slice(index));
  for (let vi = 1; vi < bolt.unit.length - 1; vi++) {
    if (rand() >= p) continue;
    const origin = bolt.unit[vi]!;
    const normal = normalAt(c, origin);
    const along = unitVec(sub(bolt.unit[vi + 1]!, bolt.unit[vi - 1]!));
    const side = unitVec(cross(along, normal));
    const lean = rand() * 2 - 1;
    let dir = unitVec(add(along, side, lean * 1.6));
    const branchLen = Math.max(1e-4, remainFrom(vi) * (0.25 + rand() * 0.2));
    const segs = 2 + Math.floor(rand() * 3);
    const step = branchLen / segs;
    const unitPath: Vec3[] = [origin];
    let at = origin;
    for (let k = 1; k <= segs; k++) {
      const anchor = Math.sin((k / segs) * Math.PI);
      const n = normalAt(c, at);
      const across = unitVec(cross(dir, n));
      const j = (rand() * 2 - 1) * jitter * branchLen * 0.25 * anchor;
      const next = project(c, add(add(at, dir, step), across, j));
      dir = unitVec(sub(next, at));
      at = next;
      unitPath.push(next);
    }
    branches.push({
      path: unitPath.map((q) => toWorld(c, q)),
      strength: 0.45 + rand() * 0.2,
      forkVertex: vi,
    });
  }
  return branches;
}

/** Line segments outlining the capsule, for the volume guide. */
export function capsuleOutline(box: EllipsoidParams, rings = 48): Float32Array {
  const c = capsuleOf(box);
  const others = [0, 1, 2].filter((i) => i !== c.axis) as [number, number];
  const segs: number[] = [];
  const push = (a: Vec3, b: Vec3) => {
    const wa = toWorld(c, a);
    const wb = toWorld(c, b);
    segs.push(wa[0], wa[1], wa[2], wb[0], wb[1], wb[2]);
  };
  const ringAt = (axial: number, radius: number) => {
    for (let i = 0; i < rings; i++) {
      const a0 = (i / rings) * Math.PI * 2;
      const a1 = ((i + 1) / rings) * Math.PI * 2;
      const p0: Vec3 = [0, 0, 0];
      const p1: Vec3 = [0, 0, 0];
      p0[c.axis] = axial;
      p1[c.axis] = axial;
      p0[others[0]] = Math.cos(a0) * radius;
      p0[others[1]] = Math.sin(a0) * radius;
      p1[others[0]] = Math.cos(a1) * radius;
      p1[others[1]] = Math.sin(a1) * radius;
      push(p0, p1);
    }
  };
  ringAt(-c.len, 1);
  ringAt(0, 1);
  ringAt(c.len, 1);
  for (let m = 0; m < 4; m++) {
    const ang = (m / 4) * Math.PI * 2;
    const dir: Vec3 = [0, 0, 0];
    dir[others[0]] = Math.cos(ang);
    dir[others[1]] = Math.sin(ang);
    const meridian: Vec3[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const th = -Math.PI / 2 + (i / steps) * (Math.PI / 2);
      const q: Vec3 = [dir[0] * Math.cos(th), dir[1] * Math.cos(th), dir[2] * Math.cos(th)];
      q[c.axis] = -c.len + Math.sin(th);
      meridian.push(q);
    }
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * (Math.PI / 2);
      const q: Vec3 = [dir[0] * Math.cos(th), dir[1] * Math.cos(th), dir[2] * Math.cos(th)];
      q[c.axis] = c.len + Math.sin(th);
      meridian.push(q);
    }
    for (let i = 1; i < meridian.length; i++) push(meridian[i - 1]!, meridian[i]!);
  }
  return new Float32Array(segs);
}
