/**
 * Bridge decks over 3D terrain. The terrain mesh drapes every road onto the DEM, so a bridge dips into its river
 * valley; these helpers lift the span: a straight deck between its two abutments (each on the ground), raised
 * where the ground in between would poke through, with piers down to the ground where the deck stands high.
 * Pure (heights come from a sampler), so it is tested without a map.
 */
import { loadRoadBridges, type RoadBridgeCollection, type RoadBridgeFeature } from './roadInventory';

type LL = [number, number];
export type LLZ = [number, number, number];

export interface BridgeProfileOptions {
  /** Least height of the deck above the ground between the abutments (m). */
  clearanceM?: number;
  /** Distance between piers along the deck (m). */
  pierSpacingM?: number;
  /** A pier stands only where the deck is at least this far above the ground (m). */
  pierMinM?: number;
  /** Sampling step along the span (m). */
  stepM?: number;
}

/** One sample along the deck: position, deck height, distance along, and the unit normal to the right (metres). */
export interface DeckSample {
  lon: number;
  lat: number;
  z: number;
  d: number;
  nx: number;
  ny: number;
}

export interface BridgeProfile {
  /** Deck centre line with heights (lon, lat, metres). */
  path: LLZ[];
  /** The samples the path, railings and paint are built from. */
  frame: DeckSample[];
  /** Railing lines either side, about 1 m above the deck. */
  rails: [LLZ[], LLZ[]];
  /** Piers: foot on the ground, and height up to the deck. */
  piers: Array<{ position: LLZ; height: number }>;
  lengthM: number;
}

const metresPerDeg = (lat: number) => ({ kx: 111_320 * Math.cos((lat * Math.PI) / 180), ky: 110_540 });

/** Join polylines that meet end to end (an OSM bridge split into pieces) into as few chains as possible. */
export function chainLines(lines: LL[][], tolM = 1): LL[][] {
  const rest = lines.filter((l) => l.length >= 2).map((l) => [...l]);
  const out: LL[][] = [];
  if (rest.length === 0) return out;
  const { kx, ky } = metresPerDeg(rest[0][0][1]);
  const near = (a: LL, b: LL) => Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky) <= tolM;
  while (rest.length) {
    let chain = rest.shift()!;
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < rest.length; i += 1) {
        const l = rest[i];
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (near(tail, l[0])) chain = [...chain, ...l.slice(1)];
        else if (near(tail, l[l.length - 1])) chain = [...chain, ...[...l].reverse().slice(1)];
        else if (near(head, l[l.length - 1])) chain = [...l.slice(0, -1), ...chain];
        else if (near(head, l[0])) chain = [...[...l].reverse().slice(0, -1), ...chain];
        else continue;
        rest.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(chain);
  }
  return out;
}

/**
 * The deck of one span: `line` in lon/lat, `widthM` across, `ground(lon, lat)` the drawn terrain height (already
 * exaggerated). Null for a degenerate line.
 */
export function bridgeProfile(line: LL[], widthM: number, ground: (lon: number, lat: number) => number, opts: BridgeProfileOptions = {}): BridgeProfile | null {
  const clearance = opts.clearanceM ?? 1.5;
  const spacing = opts.pierSpacingM ?? 25;
  const pierMin = opts.pierMinM ?? 2;
  const step = opts.stepM ?? 5;
  if (line.length < 2) return null;
  const { kx, ky } = metresPerDeg(line[0][1]);
  // densify, keeping the vertices
  const pts: Array<{ p: LL; d: number }> = [{ p: line[0], d: 0 }];
  let run = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1];
    const b = line[i];
    const len = Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * ky);
    if (len < 1e-6) continue;
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k += 1) {
      const t = k / n;
      pts.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d: run + len * t });
    }
    run += len;
  }
  if (run < 1 || pts.length < 2) return null;
  const g = pts.map(({ p }) => ground(p[0], p[1]));
  const z0 = g[0];
  const z1 = g[g.length - 1];
  const z = pts.map(({ d }, i) => {
    if (i === 0 || i === pts.length - 1) return g[i];
    return Math.max(z0 + ((z1 - z0) * d) / run, g[i] + clearance);
  });
  const path: LLZ[] = pts.map(({ p }, i) => [p[0], p[1], z[i]]);

  const frame: DeckSample[] = pts.map(({ p, d }, i) => {
    const a = pts[Math.max(0, i - 1)].p;
    const b = pts[Math.min(pts.length - 1, i + 1)].p;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const m = Math.hypot(dx, dy) || 1;
    return { lon: p[0], lat: p[1], z: z[i], d, nx: dy / m, ny: -dx / m };
  });
  // railings: the centre line offset either side, a little above the deck
  const half = widthM / 2;
  const side = (s: number): LLZ[] => offsetFrame(frame, half * s, 1);

  const piers: BridgeProfile['piers'] = [];
  for (let at = spacing; at < run - spacing / 2; at += spacing) {
    // nearest sample to this distance
    let i = 0;
    while (i + 1 < pts.length && pts[i + 1].d <= at) i += 1;
    const h = z[i] - g[i];
    if (h >= pierMin) piers.push({ position: [pts[i].p[0], pts[i].p[1], g[i]], height: h });
  }
  return { path, frame, rails: [side(1), side(-1)], piers, lengthM: run };
}

/** The deck line moved `right` metres to the right of travel and `dz` metres up. */
export function offsetFrame(frame: DeckSample[], right: number, dz = 0, from = 0, to = Infinity): LLZ[] {
  const out: LLZ[] = [];
  if (frame.length < 2) return out;
  const { kx, ky } = metresPerDeg(frame[0].lat);
  const at = (d: number): DeckSample => {
    let i = 0;
    while (i + 2 < frame.length && frame[i + 1].d < d) i += 1;
    const a = frame[i];
    const b = frame[i + 1];
    const t = b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0;
    return { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t, z: a.z + (b.z - a.z) * t, d, nx: a.nx, ny: a.ny };
  };
  const push = (s: DeckSample) => out.push([s.lon + (s.nx * right) / kx, s.lat + (s.ny * right) / ky, s.z + dz]);
  const end = Math.min(to, frame[frame.length - 1].d);
  if (from > 0) push(at(from));
  for (const s of frame) if (s.d >= from && s.d <= end) push(s);
  if (end < frame[frame.length - 1].d) push(at(end));
  return out;
}

/** Lanes of a bridge carriageway: along the drawn line (fwd) and against it (bwd); oneway -1 runs against it. */
export interface LaneSpec {
  carriagewayM: number;
  fwd: number;
  bwd: number;
}

export interface LanePaint {
  /** White edge lines along both kerbs. */
  edges: LLZ[][];
  /** Yellow centre line between the two directions (solid: no overtaking on a bridge). */
  centre: LLZ[][];
  /** White dashed lines between lanes of the same direction (one path per dash). */
  dashes: LLZ[][];
}

/** Paint height above the deck, so it is not lost in the deck surface. */
const PAINT_DZ = 0.08;
const DASH_M = 3;
const GAP_M = 5;
const EDGE_INSET_M = 0.25;

/**
 * Lane paint on a deck (right-hand traffic): lanes against the line occupy its left side, lanes along it the
 * right side, the centre line between them; dashes split lanes of one direction. A one-way bridge has no
 * centre line, and a single two-way lane none either.
 */
export function lanePaint(p: BridgeProfile, lanes: LaneSpec): LanePaint {
  const W = lanes.carriagewayM;
  const fwd = Math.max(0, lanes.fwd);
  const bwd = Math.max(0, lanes.bwd);
  const n = Math.max(1, fwd + bwd);
  const lw = W / n;
  const left = -W / 2;
  const paint: LanePaint = { edges: [], centre: [], dashes: [] };
  paint.edges.push(offsetFrame(p.frame, left + EDGE_INSET_M, PAINT_DZ), offsetFrame(p.frame, -left - EDGE_INSET_M, PAINT_DZ));
  const twoWay = fwd > 0 && bwd > 0;
  if (twoWay) paint.centre.push(offsetFrame(p.frame, left + bwd * lw, PAINT_DZ));
  const dashedAt: number[] = [];
  for (let k = 1; k < bwd; k += 1) dashedAt.push(left + k * lw);
  for (let k = 1; k < fwd; k += 1) dashedAt.push(left + bwd * lw + k * lw);
  for (const off of dashedAt) {
    for (let d = GAP_M / 2; d + 0.5 < p.lengthM; d += DASH_M + GAP_M) {
      const dash = offsetFrame(p.frame, off, PAINT_DZ, d, Math.min(p.lengthM, d + DASH_M));
      if (dash.length >= 2) paint.dashes.push(dash);
    }
  }
  return paint;
}

/** Carriageway width of a span: the mapped road width, or lanes x 3 m. */
export const carriagewayM = (f: RoadBridgeFeature) => (f.properties.width_m > 0 ? f.properties.width_m : Math.max(1, f.properties.lanes) * 3);
/** Deck width: the carriageway plus kerbs and parapets. */
export const deckWidthM = (f: RoadBridgeFeature) => carriagewayM(f) + 2.4;

/** Lanes per direction of a span (older span files: the lanes split evenly, or all one way). */
export function laneSpec(f: RoadBridgeFeature): LaneSpec {
  const pr = f.properties;
  const lanes = Math.max(1, pr.lanes);
  let fwd = pr.lanes_fwd ?? (pr.oneway ? lanes : Math.ceil(lanes / 2));
  let bwd = pr.lanes_bwd ?? (pr.oneway ? 0 : Math.floor(lanes / 2));
  if (fwd + bwd === 0) fwd = lanes;
  if (pr.oneway === -1 && bwd === 0) [fwd, bwd] = [0, fwd];
  return { carriagewayM: carriagewayM(f), fwd, bwd };
}

// ------------------------------------------------------------------ loading (per place)

const loaded = new Map<string, RoadBridgeCollection | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();

/** The place's bridge spans if loaded; otherwise starts loading them and returns null (listeners hear when ready). */
export function bridgesFor(slug: string): RoadBridgeCollection | null {
  if (loaded.has(slug)) return loaded.get(slug) ?? null;
  if (!pending.has(slug)) {
    pending.add(slug);
    void loadRoadBridges(slug).then((fc) => {
      loaded.set(slug, fc);
      pending.delete(slug);
      if (fc) for (const fn of listeners) fn();
    });
  }
  return null;
}

/** Called when a place's bridge spans arrive (to redraw the deck.gl layers). */
export function onBridgesLoaded(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
