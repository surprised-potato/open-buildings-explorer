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

export interface BridgeProfile {
  /** Deck centre line with heights (lon, lat, metres). */
  path: LLZ[];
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

  // railings: the centre line offset either side (perpendicular in metres), a little above the deck
  const half = widthM / 2;
  const side = (s: number): LLZ[] =>
    pts.map(({ p }, i) => {
      const a = pts[Math.max(0, i - 1)].p;
      const b = pts[Math.min(pts.length - 1, i + 1)].p;
      const dx = (b[0] - a[0]) * kx;
      const dy = (b[1] - a[1]) * ky;
      const m = Math.hypot(dx, dy) || 1;
      return [p[0] + ((dy / m) * half * s) / kx, p[1] + ((-dx / m) * half * s) / ky, z[i] + 1];
    });

  const piers: BridgeProfile['piers'] = [];
  for (let at = spacing; at < run - spacing / 2; at += spacing) {
    // nearest sample to this distance
    let i = 0;
    while (i + 1 < pts.length && pts[i + 1].d <= at) i += 1;
    const h = z[i] - g[i];
    if (h >= pierMin) piers.push({ position: [pts[i].p[0], pts[i].p[1], g[i]], height: h });
  }
  return { path, rails: [side(1), side(-1)], piers, lengthM: run };
}

/** Deck width of a span: the mapped road width, or lanes x 3 m, plus kerbs and parapets. */
export const deckWidthM = (f: RoadBridgeFeature) => (f.properties.width_m > 0 ? f.properties.width_m : Math.max(1, f.properties.lanes) * 3) + 2.4;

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
