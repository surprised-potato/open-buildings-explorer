/**
 * Geometry of the lane-detail drawing, as GeoJSON features. Pure (no map): road bodies with their lane counts,
 * junction plates, stop lines, give-way teeth, zebra crossings, painted lane arrows, TM:PE-style sign clusters
 * and signal panels, lane reachability towards an exit, lane connections at an approach and a followed
 * vehicle's lane path. Lane rules come from the simulation's LaneNetwork (laneAllowed, entryLane, bans), so
 * the drawing shows what the simulation does.
 *
 * Conventions: right-hand traffic. A directed edge's lanes lie to the right of the drawn line (lane 0 at the
 * kerb) when an opposing edge exists, and are centred on it when the edge is one-way (LaneNetwork.offsetFromLine).
 */
import {
  CONTROL_ALLWAY_STOP,
  CONTROL_NONE,
  CONTROL_PRIORITY,
  CONTROL_SIGNAL,
  CONTROL_YIELD,
  LaneNetwork,
  TURN_LEFT,
  TURN_RIGHT,
  TURN_STRAIGHT,
  TURN_U,
} from '../../sim/lanes/network';
import { buildJunctionConfigs, type JunctionConfig } from '../../utils/junctionSignals';
import type { MobilityDataset } from '../../utils/mobilityTypes';
import { ARROW_LEFT, ARROW_RIGHT, ARROW_STRAIGHT, ARROW_U } from './svg';
import { arrowId, controlSignId, headId, MAX_STRIP_LANES, turnSignId } from './sprites';

export type Feature = { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> };
export type FC = { type: 'FeatureCollection'; features: Feature[] };
type LL = [number, number];

const CLOSED_SEC = 1e6;
const CAR = 3; // mode block of edgeT0Sec used for "open to traffic"

export type ApproachControl = 'signal' | 'stop' | 'yield' | 'priority' | 'none';
export type TurnName = 'left' | 'straight' | 'right' | 'u';
const TURN_NAME: Record<number, TurnName> = { [TURN_LEFT]: 'left', [TURN_STRAIGHT]: 'straight', [TURN_RIGHT]: 'right', [TURN_U]: 'u' };
const TURN_BIT: Record<number, number> = { [TURN_LEFT]: ARROW_LEFT, [TURN_STRAIGHT]: ARROW_STRAIGHT, [TURN_RIGHT]: ARROW_RIGHT, [TURN_U]: ARROW_U };

/** Everything the builders share for one dataset (built once, cached). */
export interface ArtContext {
  ds: MobilityDataset;
  net: LaneNetwork;
  lat0: number;
  kx: number;
  ky: number;
  /**
   * Opposing edge (same two nodes, reversed) or -1. A direction the scenario closed while the other stays
   * open is no opposing half: the open one is a one-way carriageway (lanes centred, no centre line).
   */
  pairOf: Int32Array;
  /** For such a closed direction, its open twin (it is drawn as part of that carriageway); else -1. */
  ghostOf: Int32Array;
  inOffs: Uint32Array;
  inEdges: Uint32Array;
  outOffs: Uint32Array;
  outEdges: Uint32Array;
  /** 1 where three or more roads meet. */
  junction: Uint8Array;
  /** Metres the road bodies stop short of the node (the junction plate's radius). */
  trim: Float32Array;
  lenM: Float32Array;
  signals: Map<number, JunctionConfig>;
}

const cache = new WeakMap<MobilityDataset, ArtContext>();

export function artContext(ds: MobilityDataset): ArtContext {
  const hit = cache.get(ds);
  if (hit) return hit;
  const net = LaneNetwork.fromDataset(ds);
  const nE = ds.nEdges;
  const nN = ds.nNodes;
  let latSum = 0;
  for (let n = 0; n < nN; n += 1) latSum += ds.nodeLat[n];
  const lat0 = nN ? latSum / nN : 0;
  const ky = 110_540;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);

  const key = new Map<number, number>();
  for (let e = 0; e < nE; e += 1) key.set(ds.edgeSrc[e] * 4_194_304 + ds.edgeDst[e], e);
  const pairOf = new Int32Array(nE).fill(-1);
  for (let e = 0; e < nE; e += 1) pairOf[e] = key.get(ds.edgeDst[e] * 4_194_304 + ds.edgeSrc[e]) ?? -1;
  const ghostOf = new Int32Array(nE).fill(-1);
  // the lane engine's rule: closed to every motor mode (so the drawing and the vehicles agree)
  const openE = (e: number) => !net.closed[e];
  for (let e = 0; e < nE; e += 1) {
    const o = pairOf[e];
    if (o < 0 || openE(e) === openE(o)) continue;
    if (!openE(e)) ghostOf[e] = o;
    pairOf[e] = -1;
  }

  const csr = (end: ArrayLike<number>) => {
    const offs = new Uint32Array(nN + 1);
    for (let e = 0; e < nE; e += 1) offs[end[e] + 1] += 1;
    for (let n = 0; n < nN; n += 1) offs[n + 1] += offs[n];
    const fill = offs.slice(0, nN);
    const edges = new Uint32Array(nE);
    for (let e = 0; e < nE; e += 1) edges[fill[end[e]]++] = e;
    return { offs, edges };
  };
  const inn = csr(ds.edgeDst);
  const out = csr(ds.edgeSrc);

  const lenM = new Float32Array(nE);
  for (let e = 0; e < nE; e += 1) {
    let m = 0;
    for (let i = ds.geomOffs[e]; i + 1 < ds.geomOffs[e + 1]; i += 1) {
      const dx = (ds.geomCoords[2 * i + 2] - ds.geomCoords[2 * i]) * kx;
      const dy = (ds.geomCoords[2 * i + 3] - ds.geomCoords[2 * i + 1]) * ky;
      m += Math.hypot(dx, dy);
    }
    lenM[e] = m;
  }

  const junction = new Uint8Array(nN);
  const trim = new Float32Array(nN);
  for (let n = 0; n < nN; n += 1) {
    const nb = new Set<number>();
    for (let p = inn.offs[n]; p < inn.offs[n + 1]; p += 1) nb.add(ds.edgeSrc[inn.edges[p]]);
    for (let p = out.offs[n]; p < out.offs[n + 1]; p += 1) nb.add(ds.edgeDst[out.edges[p]]);
    if (nb.size < 3) continue;
    junction[n] = 1;
    let r = 0;
    const half = (e: number) => {
      const o = pairOf[e];
      return 0.5 * (net.widthM[e] + (o >= 0 ? net.widthM[o] : 0)) + (o >= 0 ? 0.5 * Math.abs(net.widthM[e] - net.widthM[o]) : 0);
    };
    for (let p = inn.offs[n]; p < inn.offs[n + 1]; p += 1) r = Math.max(r, half(inn.edges[p]));
    for (let p = out.offs[n]; p < out.offs[n + 1]; p += 1) r = Math.max(r, half(out.edges[p]));
    trim[n] = Math.max(3, Math.min(16, r + 1));
  }

  const signals = new Map<number, JunctionConfig>();
  for (const j of buildJunctionConfigs(ds).junctions) if (j.enabled) signals.set(j.nodeId, j);

  const ctx: ArtContext = { ds, net, lat0, kx, ky, pairOf, ghostOf, inOffs: inn.offs, inEdges: inn.edges, outOffs: out.offs, outEdges: out.edges, junction, trim, lenM, signals };
  cache.set(ds, ctx);
  return ctx;
}

export const isOpen = (c: ArtContext, e: number) => c.ds.edgeT0Sec[CAR * c.ds.nEdges + e] < CLOSED_SEC;

// ------------------------------------------------------------------ polyline helpers

interface At {
  lon: number;
  lat: number;
  /** Unit direction of travel in local metres (x east, y north). */
  hx: number;
  hy: number;
}

function vertex(c: ArtContext, e: number, k: number): LL {
  const i = c.ds.geomOffs[e] + k;
  return [c.ds.geomCoords[2 * i], c.ds.geomCoords[2 * i + 1]];
}

const nVerts = (c: ArtContext, e: number) => c.ds.geomOffs[e + 1] - c.ds.geomOffs[e];

/** Point `d` metres along edge e from its start (fromEnd = false) or back from its end. */
export function pointOn(c: ArtContext, e: number, d: number, fromEnd: boolean): At {
  const n = nVerts(c, e);
  const at = (k: number) => vertex(c, e, fromEnd ? n - 1 - k : k);
  let left = Math.max(0, d);
  for (let k = 0; k + 1 < n; k += 1) {
    const a = at(k);
    const b = at(k + 1);
    const dx = (b[0] - a[0]) * c.kx;
    const dy = (b[1] - a[1]) * c.ky;
    const seg = Math.hypot(dx, dy);
    if (seg <= 1e-6) continue;
    if (left <= seg || k + 2 === n) {
      const t = Math.min(1, left / seg);
      const sgn = fromEnd ? -1 : 1;
      return { lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, hx: (sgn * dx) / seg, hy: (sgn * dy) / seg };
    }
    left -= seg;
  }
  const p = at(0);
  return { lon: p[0], lat: p[1], hx: 1, hy: 0 };
}

/** Shift a point `right` metres to the right of travel and `ahead` metres along it. */
export function shift(c: ArtContext, p: At, right: number, ahead = 0): LL {
  const dx = p.hy * right + p.hx * ahead;
  const dy = -p.hx * right + p.hy * ahead;
  return [p.lon + dx / c.kx, p.lat + dy / c.ky];
}

/** The edge's polyline with `d0` metres cut from its start and `d1` from its end (null when nothing is left). */
export function trimmed(c: ArtContext, e: number, d0: number, d1: number): LL[] | null {
  const len = c.lenM[e];
  if (len < 0.5) return null;
  let a = d0;
  let b = d1;
  if (a + b > len - 0.5) {
    const k = Math.max(0, len - 0.5) / Math.max(1e-6, a + b);
    a *= k;
    b *= k;
  }
  const n = nVerts(c, e);
  const out: LL[] = [];
  const s = pointOn(c, e, a, false);
  out.push([s.lon, s.lat]);
  let run = 0;
  for (let k = 0; k + 1 < n; k += 1) {
    const p = vertex(c, e, k);
    const q = vertex(c, e, k + 1);
    run += Math.hypot((q[0] - p[0]) * c.kx, (q[1] - p[1]) * c.ky);
    if (run > a && run < len - b) out.push(q);
  }
  const t = pointOn(c, e, b, true);
  out.push([t.lon, t.lat]);
  return out.length >= 2 ? out : null;
}

/** Metres edge e's drawing stops short of its start node (atDst = false) or its end node (atDst = true). */
export const trimAt = (c: ArtContext, e: number, atDst: boolean) => c.trim[atDst ? c.ds.edgeDst[e] : c.ds.edgeSrc[e]];

/** Bearing in degrees clockwise from north of a travel direction. */
export const bearingOf = (p: { hx: number; hy: number }) => ((Math.atan2(p.hx, p.hy) * 180) / Math.PI + 360) % 360;

/** Lateral offset (right of the drawn line) of lane `i`'s centre on edge e. */
export const laneOffset = (c: ArtContext, e: number, i: number) => c.net.offsetFromLine(e, c.net.laneCentre(e, i));

/** Right kerb and inner edge (towards the centre line) of edge e's carriageway, as offsets right of the line. */
function carriageway(c: ArtContext, e: number): { inner: number; outer: number } {
  return c.net.oneWay[e] ? { inner: -0.5 * c.net.widthM[e], outer: 0.5 * c.net.widthM[e] } : { inner: 0, outer: c.net.widthM[e] };
}

// ------------------------------------------------------------------ control

/** How an approach is controlled where it ends, as the simulation treats it. */
export function approachControl(c: ArtContext, e: number): ApproachControl {
  const n = c.ds.edgeDst[e];
  const nc = c.ds.nodeControl?.[n] ?? 0;
  // a scenario control other than "signal" removes the signal (applyScenario), so the signal list is enough
  if (nc === CONTROL_SIGNAL || (c.signals.has(n) && nc !== CONTROL_ALLWAY_STOP && nc !== CONTROL_YIELD && nc !== CONTROL_PRIORITY && nc !== CONTROL_NONE)) return 'signal';
  if (c.net.stopAtEnd[e]) return 'stop';
  if (!c.net.allMajorAtEnd[e]) return c.net.isMajor[e] ? 'priority' : 'yield';
  return 'none';
}

/** Turns possible from approach e (exit edges by turn kind), open roads only. */
export function exitsOf(c: ArtContext, e: number): Array<{ exit: number; turn: number }> {
  const n = c.ds.edgeDst[e];
  const out: Array<{ exit: number; turn: number }> = [];
  for (let p = c.outOffs[n]; p < c.outOffs[n + 1]; p += 1) {
    const x = c.outEdges[p];
    if (!isOpen(c, x)) continue;
    out.push({ exit: x, turn: c.net.turn(e, x) });
  }
  return out;
}

/** Turn bits lane i of approach e may make (banned turns left out). U-turns are drawn only on dead-end lanes. */
export function laneMask(c: ArtContext, e: number, i: number): number {
  let m = 0;
  for (const { exit, turn } of exitsOf(c, e)) {
    if (c.net.isTurnBanned(e, exit) || !c.net.laneAllowed(e, i, turn)) continue;
    m |= TURN_BIT[turn];
  }
  if (m & ~ARROW_U) m &= ~ARROW_U;
  return m;
}

// ------------------------------------------------------------------ bodies, plates, markings

/**
 * The line moved `right` metres to the right of its direction of travel, in map coordinates. The map's own
 * `line-offset` is in screen pixels and drifts from the ground on a heavily tilted map (near the camera the
 * road bodies slid sideways off the junction), so offsets are baked into the geometry instead.
 */
export function offsetLine(c: ArtContext, line: LL[], right: number): LL[] {
  if (!right || line.length < 2) return line;
  const segs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < line.length; i += 1) {
    const dx = (line[i + 1][0] - line[i][0]) * c.kx;
    const dy = (line[i + 1][1] - line[i][1]) * c.ky;
    const len = Math.hypot(dx, dy);
    segs.push(len > 1e-9 ? [dy / len, -dx / len] : [0, 0]);
  }
  return line.map((p, i) => {
    const a = segs[Math.max(0, i - 1)];
    const b = segs[Math.min(segs.length - 1, i)];
    let nx = b[0];
    let ny = b[1];
    const m = Math.hypot(a[0] + b[0], a[1] + b[1]);
    if (m > 1e-9) {
      // miter: the averaged normal, stretched so both segments keep their distance (capped at sharp bends)
      const mx = (a[0] + b[0]) / m;
      const my = (a[1] + b[1]) / m;
      const k = Math.min(3, 1 / Math.max(1e-6, mx * b[0] + my * b[1]));
      nx = mx * k;
      ny = my * k;
    }
    return [p[0] + (nx * right) / c.kx, p[1] + (ny * right) / c.ky] as LL;
  });
}

/**
 * Widths are drawn in classes of 0.5 m. MapLibre evaluates a width that depends on both the feature and the
 * zoom per tile, and that drifts from the ground on a heavily tilted map (near the camera roads came out about
 * three times too wide), so the map draws one layer per width class with a plain zoom-only width instead.
 */
export const WIDTH_CLASS_M = 0.5;
export const widthClass = (w: number) => Math.max(WIDTH_CLASS_M, Math.round(w / WIDTH_CLASS_M) * WIDTH_CLASS_M);

/** Road bodies: one feature per carriageway (an edge and its opposing edge drawn once). */
export function roadBodies(c: ArtContext): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  for (let e = 0; e < ds.nEdges; e += 1) {
    const o = c.pairOf[e];
    if ((o >= 0 && o < e) || c.ghostOf[e] >= 0) continue;
    const line = trimmed(c, e, c.trim[ds.edgeSrc[e]], c.trim[ds.edgeDst[e]]);
    if (!line) continue;
    const fwd = Math.min(MAX_STRIP_LANES, net.lanes[e]);
    const bwd = o >= 0 ? Math.min(MAX_STRIP_LANES, net.lanes[o]) : 0;
    const wf = net.widthM[e];
    const wb = o >= 0 ? net.widthM[o] : 0;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: offsetLine(c, line, o >= 0 ? (wf - wb) / 2 : 0) },
      properties: { edge: e, fwd, bwd, w: wf + wb, wc: widthClass(wf + wb), off: o >= 0 ? (wf - wb) / 2 : 0, open: isOpen(c, e) || (o >= 0 && isOpen(c, o)) ? 1 : 0 },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Metres of kerb either side of a bridge's carriageway, and how far out its railings stand. */
export const DECK_KERB_M = 1.2;
const RAIL_OUT_M = 1.0;
/** The deck's shadow: wider than the deck and nudged south-east, as if lit from the north-west. */
const SHADOW_EXTRA_M = 2.4;
const SHADOW_SHIFT_M = 1.2;

/**
 * Bridge decks: for each bridge carriageway (`isBridge(edge)` on either half), a concrete deck under the lane
 * strip (`deck`, the body width plus kerbs), a soft shadow beside it (`shadow`) and a railing on each side
 * (`rail`). Same lines and junction trims as the road bodies, so the deck runs exactly under the road.
 */
export function bridgeDecks(c: ArtContext, isBridge: (edge: number) => boolean): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  // a closed direction drawn as part of its open twin still makes the twin a bridge
  const ghostBridge = new Uint8Array(ds.nEdges);
  for (let g = 0; g < ds.nEdges; g += 1) if (c.ghostOf[g] >= 0 && isBridge(g)) ghostBridge[c.ghostOf[g]] = 1;
  for (let e = 0; e < ds.nEdges; e += 1) {
    const o = c.pairOf[e];
    if ((o >= 0 && o < e) || c.ghostOf[e] >= 0) continue;
    if (!isBridge(e) && !(o >= 0 && isBridge(o)) && !ghostBridge[e]) continue;
    const line = trimmed(c, e, trimAt(c, e, false), trimAt(c, e, true));
    if (!line) continue;
    const wf = net.widthM[e];
    const wb = o >= 0 ? net.widthM[o] : 0;
    const w = wf + wb;
    const mid = offsetLine(c, line, o >= 0 ? (wf - wb) / 2 : 0);
    const deckW = w + 2 * DECK_KERB_M;
    const sx = SHADOW_SHIFT_M / c.kx;
    const sy = -SHADOW_SHIFT_M / c.ky;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: mid.map(([lon, lat]) => [lon + sx, lat + sy]) }, properties: { kind: 'shadow', edge: e, wc: widthClass(deckW + SHADOW_EXTRA_M) } });
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: mid }, properties: { kind: 'deck', edge: e, wc: widthClass(deckW) } });
    for (const side of [-1, 1]) {
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, mid, side * (w / 2 + RAIL_OUT_M)) }, properties: { kind: 'rail', edge: e } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Outlines of carriageways (selected, hovered or edited roads): the same lines and widths as the road bodies,
 * drawn wider underneath them. Each carriageway once, however many of its edges are given.
 */
export function carriagewayOutlines(c: ArtContext, edges: Iterable<number>, kind: string): Feature[] {
  const features: Feature[] = [];
  const seen = new Set<number>();
  const { ds, net } = c;
  for (const g of edges) {
    if (g < 0 || g >= ds.nEdges) continue;
    const e0 = c.ghostOf[g] >= 0 ? c.ghostOf[g] : g;
    const o0 = c.pairOf[e0];
    const e = o0 >= 0 && o0 < e0 ? o0 : e0;
    if (seen.has(e)) continue;
    seen.add(e);
    const o = c.pairOf[e];
    const line = trimmed(c, e, c.trim[ds.edgeSrc[e]], c.trim[ds.edgeDst[e]]);
    if (!line) continue;
    const wf = net.widthM[e];
    const wb = o >= 0 ? net.widthM[o] : 0;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, line, o >= 0 ? (wf - wb) / 2 : 0) }, properties: { kind, w: wf + wb, wc: widthClass(wf + wb), off: o >= 0 ? (wf - wb) / 2 : 0 } });
  }
  return features;
}

function hull(pts: LL[]): LL[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: LL, a: LL, b: LL) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: LL[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: LL[] = [];
  for (let i = p.length - 1; i >= 0; i -= 1) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Corners of every carriageway end at node n (at the trim distance). */
function plateCorners(c: ArtContext, n: number): LL[] {
  const pts: LL[] = [];
  const t = c.trim[n];
  const add = (e: number, fromEnd: boolean) => {
    const o = c.pairOf[e];
    const p = pointOn(c, e, t, fromEnd);
    const cw = carriageway(c, e);
    const left = o >= 0 ? -c.net.widthM[o] : cw.inner;
    pts.push(shift(c, p, cw.outer), shift(c, p, left));
  };
  for (let k = c.inOffs[n]; k < c.inOffs[n + 1]; k += 1) if (c.ghostOf[c.inEdges[k]] < 0) add(c.inEdges[k], true);
  for (let k = c.outOffs[n]; k < c.outOffs[n + 1]; k += 1) {
    const x = c.outEdges[k];
    if (c.pairOf[x] < 0 && c.ghostOf[x] < 0) add(x, false);
  }
  return pts;
}

/** Junction plates: plain asphalt where the roads meet, so lane markings stop at the junction. */
export function junctionPlates(c: ArtContext): FC {
  const features: Feature[] = [];
  for (let n = 0; n < c.ds.nNodes; n += 1) {
    if (!c.junction[n]) continue;
    const h = hull(plateCorners(c, n));
    if (h.length < 3) continue;
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...h, h[0]]] }, properties: { node: n } });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Junction paving as lines: each carriageway continued from where its body stops to the node (same width and
 * offset as the body), plus a disc at the node. Screen-space line widths and map-plane polygons do not scale
 * alike on a tilted map, so the old filled plate stuck out past the roads; paving drawn with the same line
 * primitive as the bodies lines up at every zoom and tilt.
 */
export function junctionPaving(c: ArtContext): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  for (let e = 0; e < ds.nEdges; e += 1) {
    const o = c.pairOf[e];
    if ((o >= 0 && o < e) || c.ghostOf[e] >= 0) continue;
    const wf = net.widthM[e];
    const wb = o >= 0 ? net.widthM[o] : 0;
    const off = o >= 0 ? (wf - wb) / 2 : 0;
    const props = { kind: 'stub', w: wf + wb, wc: widthClass(wf + wb), off };
    const src = ds.edgeSrc[e];
    const dst = ds.edgeDst[e];
    if (c.junction[src] && c.trim[src] > 0) {
      const p = pointOn(c, e, c.trim[src], false);
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, [[ds.nodeLon[src], ds.nodeLat[src]], [p.lon, p.lat]], off) }, properties: { ...props, node: src } });
    }
    if (c.junction[dst] && c.trim[dst] > 0) {
      const p = pointOn(c, e, c.trim[dst], true);
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, [[p.lon, p.lat], [ds.nodeLon[dst], ds.nodeLat[dst]]], off) }, properties: { ...props, node: dst } });
    }
  }
  for (let n = 0; n < ds.nNodes; n += 1) {
    if (!c.junction[n]) continue;
    // a near-zero line with round caps is a disc of the line's width
    const lon = ds.nodeLon[n];
    const lat = ds.nodeLat[n];
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[lon, lat], [lon + 1e-7, lat]] }, properties: { kind: 'core', w: 1.4 * c.trim[n], wc: widthClass(1.4 * c.trim[n]), off: 0, node: n } });
  }
  return { type: 'FeatureCollection', features };
}

/** Distances back from the node: zebra centre, stop line and lane arrow centre. */
function approachLayout(c: ArtContext, e: number, ctl: ApproachControl) {
  const t = c.trim[c.ds.edgeDst[e]];
  const zebra = ctl === 'signal';
  const stop = t + (zebra ? 4.5 : 0.6);
  return { zebraAt: t + 2, stop, arrow: stop + 4 };
}

/** Stop lines, give-way teeth, zebra crossings and painted lane arrows of every junction approach. */
export function approachMarkings(c: ArtContext): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  for (let e = 0; e < ds.nEdges; e += 1) {
    const n = ds.edgeDst[e];
    if (!c.junction[n] || !isOpen(c, e)) continue;
    const ctl = approachControl(c, e);
    const L = approachLayout(c, e, ctl);
    if (c.lenM[e] < L.arrow + 3.5 + c.trim[ds.edgeSrc[e]]) continue;
    const cw = carriageway(c, e);
    if (ctl === 'signal' || ctl === 'stop' || ctl === 'yield') {
      const p = pointOn(c, e, L.stop, true);
      // drawn from the kerb towards the centre, so the teeth pattern points back at the approaching traffic
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [shift(c, p, cw.outer - 0.2), shift(c, p, cw.inner + 0.2)] },
        properties: { kind: ctl === 'yield' ? 'teeth' : 'stopline' },
      });
    }
    if (L.zebraAt && ctl === 'signal') {
      const p = pointOn(c, e, L.zebraAt, true);
      const o = c.pairOf[e];
      const left = o >= 0 ? -net.widthM[o] : cw.inner;
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [shift(c, p, cw.outer), shift(c, p, left)] }, properties: { kind: 'zebra' } });
    }
    const p = pointOn(c, e, L.arrow, true);
    for (let i = 0; i < net.lanes[e]; i += 1) {
      const mask = laneMask(c, e, i);
      if (!mask) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: shift(c, p, laneOffset(c, e, i)) },
        properties: { kind: 'arrow', icon: arrowId(mask), rot: bearingOf(p), edge: e, lane: i },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

// ------------------------------------------------------------------ signs and signal panels

export interface SignRules {
  /** Turns banned per approach edge. */
  bans: (edge: number) => TurnName[];
}

/** Screen direction (x right, y down) of a travel direction under a map bearing (degrees). */
function screenDir(p: { hx: number; hy: number }, mapBearing: number): [number, number] {
  const a = ((bearingOf(p) - mapBearing) * Math.PI) / 180;
  return [Math.sin(a), -Math.cos(a)];
}

/** Icon size and spacing (CSS px) of signs and panels. */
export const SIGN_CSS = 36;
/** Text size of the panel counter (px): text offsets are in ems. */
const PANEL_EM = 12;
/** icon-size of the sign layer (48 px images drawn at SIGN_CSS). */
export const SIGN_SCALE = SIGN_CSS / 48;
const SIGN_GAP = 40;

/**
 * TM:PE-style sign clusters at the given junctions: per approach a control sign (click to cycle the control),
 * one sign per possible turn (green ring = allowed, red with a bar = banned; click to toggle), and greyed signs
 * for rules the simulation does not model. `off` is the icon offset in CSS px for the current map bearing.
 */
export function signClusters(c: ArtContext, nodes: Iterable<number>, rules: SignRules, mapBearing: number): FC {
  const features: Feature[] = [];
  for (const n of nodes) {
    if (n < 0 || n >= c.ds.nNodes) continue;
    for (let k = c.inOffs[n]; k < c.inOffs[n + 1]; k += 1) {
      const e = c.inEdges[k];
      if (!isOpen(c, e)) continue;
      const ctl = approachControl(c, e);
      const p = pointOn(c, e, c.trim[n] + 1, true);
      const anchor = shift(c, p, carriageway(c, e).outer + 1);
      const [tx, ty] = screenDir(p, mapBearing);
      const ox = -ty;
      const oy = tx;
      const banned = new Set(rules.bans(e));
      const turns = new Set<number>(exitsOf(c, e).map((x) => x.turn));
      const signs: Array<{ icon: string; sign: string }> = [];
      const ctlIcon = ctl === 'signal' ? 'signal' : ctl === 'stop' ? 'allway' : ctl === 'none' ? 'free' : ctl;
      signs.push({ icon: controlSignId(ctlIcon), sign: 'control' });
      for (const t of [TURN_LEFT, TURN_STRAIGHT, TURN_RIGHT, TURN_U]) {
        if (!turns.has(t)) continue;
        const name = TURN_NAME[t];
        signs.push({ icon: turnSignId(name, banned.has(name) ? 'off' : 'on'), sign: name });
      }
      signs.push({ icon: turnSignId('lanechange', 'na'), sign: 'na-lanechange' });
      signs.push({ icon: turnSignId('blocked', 'na'), sign: 'na-blocked' });
      signs.push({ icon: turnSignId('crossing', 'na'), sign: 'na-crossing' });
      if (ctl === 'signal') signs.push({ icon: turnSignId('redturn', 'na'), sign: 'na-redturn' });
      // signal junctions keep the first rows free for the signal panel
      const row0 = ctl === 'signal' ? 2.4 : 0;
      signs.forEach((s, i) => {
        const col = i % 2;
        const row = row0 + Math.floor(i / 2);
        const across = SIGN_CSS * 0.6 + SIGN_GAP * col;
        const back = SIGN_GAP * row;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: anchor },
          // icon-offset is in icon pixels (scaled by icon-size), so divide the CSS offset by the sign scale
          properties: { kind: 'sign', icon: s.icon, sign: s.sign, node: n, edge: e, off: [(ox * across - tx * back) / SIGN_SCALE, (oy * across - ty * back) / SIGN_SCALE] },
        });
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export interface SignalLive {
  aspect: 'red' | 'amber' | 'green';
  /** Counter text (seconds). */
  counter: string;
}

/**
 * Signal panels (TM:PE manual traffic lights): beside each signalised approach a vehicle head (or one arrow head
 * per turn group in split mode), a counter box and a "change mode" button. `live` gives the aspect and counter
 * per approach; without it the head shows green and the counter the planned green time.
 */
export function signalPanels(
  c: ArtContext,
  nodes: Iterable<number>,
  mapBearing: number,
  opts: { split: (node: number) => boolean; live?: (node: number, edge: number) => SignalLive | null; greenSec?: (node: number, edge: number) => number | null }
): FC {
  const features: Feature[] = [];
  for (const n of nodes) {
    const cfg = c.signals.get(n);
    if (!cfg) continue;
    for (const ap of cfg.approaches) {
      const e = ap.edgeId;
      if (e >= c.ds.nEdges || c.ds.edgeDst[e] !== n || !isOpen(c, e)) continue;
      const p = pointOn(c, e, approachLayout(c, e, 'signal').stop, true);
      const anchor = shift(c, p, carriageway(c, e).outer + 1);
      const [tx, ty] = screenDir(p, mapBearing);
      const ox = -ty;
      const oy = tx;
      const at = (across: number, back: number) => [ox * across - tx * back, oy * across - ty * back];
      const live = opts.live?.(n, e) ?? null;
      const aspect = live?.aspect ?? 'green';
      const groups = opts.split(n)
        ? (['left', 'straight', 'right'] as const).filter((g) => exitsOf(c, e).some((x) => TURN_NAME[x.turn] === g || (g === 'left' && x.turn === TURN_U)))
        : [null];
      groups.forEach((g, j) =>
        features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: anchor }, properties: { kind: 'head', icon: headId(aspect, g), node: n, edge: e, off: at(18 + 24 * j, 0) } })
      );
      const boxAcross = 18 + 24 * groups.length + 30;
      const green = opts.greenSec?.(n, e);
      const counter = live ? live.counter : green != null ? `G ${Math.round(green)}s` : '';
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: anchor }, properties: { kind: 'counter', icon: 'la-box', label: counter, node: n, edge: e, off: at(boxAcross, -14), toff: at(boxAcross / PANEL_EM, -14 / PANEL_EM) } });
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: anchor }, properties: { kind: 'mode', icon: 'la-mode', node: n, edge: e, off: at(boxAcross, 14) } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/** Selected junction highlight: orange ring and box-junction grid over the plate. */
export function junctionHighlight(c: ArtContext, n: number): FC {
  if (n < 0 || n >= c.ds.nNodes) return { type: 'FeatureCollection', features: [] };
  const r = Math.max(6, c.trim[n] + 1.5);
  const lon = c.ds.nodeLon[n];
  const lat = c.ds.nodeLat[n];
  const ring: LL[] = [];
  for (let k = 0; k <= 48; k += 1) {
    const a = (k / 48) * 2 * Math.PI;
    ring.push([lon + (r * Math.cos(a)) / c.kx, lat + (r * Math.sin(a)) / c.ky]);
  }
  return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'highlight', node: n } }] };
}

// ------------------------------------------------------------------ lanes along edges

/** Lane `i` of edge e as a line along its centre (trimmed at junctions), moved sideways by the lane offset. */
function laneFeature(c: ArtContext, e: number, i: number, props: Record<string, unknown>): Feature[] {
  const line = trimmed(c, e, c.trim[c.ds.edgeSrc[e]] + 0.5, c.trim[c.ds.edgeDst[e]] + 0.5);
  if (!line) return [];
  const end = pointOn(c, e, c.trim[c.ds.edgeDst[e]] + 0.5, true);
  const off = laneOffset(c, e, i);
  return [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, line, off) }, properties: { ...props, off } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: shift(c, end, off) }, properties: { ...props, kind: `${props.kind}-head`, rot: bearingOf(end) } },
  ];
}

/**
 * Lane reachability towards exit `target` (TM:PE dynamic lane selection figure): the exit drawn solid green,
 * and for each lane of the upstream roads a dotted arrow, green when a vehicle in that lane reaches the exit
 * without changing lanes, dark red when it has to change lanes first. Searches up to `depth` junctions back.
 */
export function reachability(c: ArtContext, target: number, depth = 4, maxEdges = 60): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  if (target < 0 || target >= ds.nEdges) return { type: 'FeatureCollection', features };
  const tline = trimmed(c, target, c.trim[ds.edgeSrc[target]] + 0.5, c.trim[ds.edgeDst[target]] + 0.5);
  if (tline) {
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: tline }, properties: { kind: 'reach-target', off: 0 } });
    const end = pointOn(c, target, c.trim[ds.edgeDst[target]] + 0.5, true);
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [end.lon, end.lat] }, properties: { kind: 'reach-target-head', rot: bearingOf(end) } });
  }
  const good = new Map<number, boolean[]>();
  // level 0: approaches to the target's start node that may turn into it
  let frontier: number[] = [];
  const n0 = ds.edgeSrc[target];
  for (let k = c.inOffs[n0]; k < c.inOffs[n0 + 1]; k += 1) {
    const e = c.inEdges[k];
    if (!isOpen(c, e) || net.isTurnBanned(e, target)) continue;
    const t = net.turn(e, target);
    const g = Array.from({ length: net.lanes[e] }, (_, i) => net.laneAllowed(e, i, t));
    if (!g.some(Boolean)) continue;
    good.set(e, g);
    frontier.push(e);
  }
  let level = 0;
  const labels = new Set<number>([n0]);
  while (frontier.length && level < depth && good.size < maxEdges) {
    const next: number[] = [];
    for (const e of frontier) {
      const m = ds.edgeSrc[e];
      const g = good.get(e)!;
      for (let k = c.inOffs[m]; k < c.inOffs[m + 1]; k += 1) {
        const p = c.inEdges[k];
        if (good.has(p) || p === target || !isOpen(c, p) || net.isTurnBanned(p, e) || c.pairOf[p] === e) continue;
        const t = net.turn(p, e);
        if (t === TURN_U) continue;
        const can = Array.from({ length: net.lanes[p] }, (_, i) => net.laneAllowed(p, i, t));
        if (!can.some(Boolean)) continue;
        good.set(
          p,
          can.map((ok, i) => ok && g[net.entryLane(p, e, i, t)] === true)
        );
        next.push(p);
        if (c.junction[m]) labels.add(m);
        if (good.size >= maxEdges) break;
      }
    }
    // only junctions count towards the depth; plain bends carry on
    if (next.some((p) => c.junction[ds.edgeDst[p]])) level += 1;
    frontier = next;
  }
  for (const [e, g] of good) g.forEach((ok, i) => features.push(...laneFeature(c, e, i, { kind: ok ? 'reach-ok' : 'reach-bad' })));
  for (const n of labels) {
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [ds.nodeLon[n], ds.nodeLat[n]] }, properties: { kind: 'reach-label', label: n === n0 ? `node #${n} (exit)` : `node #${n}` } });
  }
  return { type: 'FeatureCollection', features };
}

/** Quadratic curve sampled into a polyline. */
function curve(a: LL, ctrl: LL, b: LL, k = 12): LL[] {
  const out: LL[] = [];
  for (let i = 0; i <= k; i += 1) {
    const t = i / k;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * ctrl[0] + t * t * b[0], u * u * a[1] + 2 * u * t * ctrl[1] + t * t * b[1]]);
  }
  return out;
}

/**
 * Lane connections of approach e (TM:PE lane connector look): from each lane at the stop line to the lane it
 * enters on every exit it may take. Banned turns are drawn too, flagged `ok: 0`.
 */
export function laneConnections(c: ArtContext, e: number): FC {
  const features: Feature[] = [];
  const { ds, net } = c;
  if (e < 0 || e >= ds.nEdges || !isOpen(c, e)) return { type: 'FeatureCollection', features };
  const n = ds.edgeDst[e];
  const ctl = approachControl(c, e);
  const pin = pointOn(c, e, c.junction[n] ? approachLayout(c, e, ctl).stop : 0, true);
  for (const { exit, turn } of exitsOf(c, e)) {
    if (turn === TURN_U && c.pairOf[e] === exit && !c.junction[n]) continue;
    const banned = net.isTurnBanned(e, exit);
    const pout = pointOn(c, exit, c.trim[n] + 0.5, false);
    for (let i = 0; i < net.lanes[e]; i += 1) {
      if (!net.laneAllowed(e, i, turn)) continue;
      const j = net.entryLane(e, exit, i, turn);
      const a = shift(c, pin, laneOffset(c, e, i));
      const b = shift(c, pout, laneOffset(c, exit, j));
      const d = Math.hypot((b[0] - a[0]) * c.kx, (b[1] - a[1]) * c.ky);
      const a2 = shift(c, { ...pin, lon: a[0], lat: a[1] }, 0, d * 0.45);
      const b2 = shift(c, { ...pout, lon: b[0], lat: b[1] }, 0, -d * 0.45);
      const ctrl: LL = [(a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2];
      const pts = curve(a, ctrl, b);
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: { kind: banned ? 'conn-bad' : 'conn-ok', edge: e, exit, lane: i } });
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const hx = (last[0] - prev[0]) * c.kx;
      const hy = (last[1] - prev[1]) * c.ky;
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: last }, properties: { kind: banned ? 'conn-bad-head' : 'conn-ok-head', rot: bearingOf({ hx, hy }) } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * The lane a vehicle has to use on each edge of its route so that every turn is allowed from its lane: worked
 * backwards from the last edge, keeping the lane closest to the one before. Returns one lane per route edge.
 */
export function plannedLanes(c: ArtContext, route: ArrayLike<number>, startLane = 0): number[] {
  const { net } = c;
  const n = route.length;
  const ok: boolean[][] = new Array(n);
  for (let k = n - 1; k >= 0; k -= 1) {
    const e = route[k];
    const L = net.lanes[e];
    if (k === n - 1) {
      ok[k] = new Array(L).fill(true);
      continue;
    }
    const t = net.turn(e, route[k + 1]);
    ok[k] = Array.from({ length: L }, (_, i) => net.laneAllowed(e, i, t));
    if (!ok[k].some(Boolean)) ok[k] = new Array(L).fill(true);
  }
  const lanes: number[] = [];
  let cur = startLane;
  for (let k = 0; k < n; k += 1) {
    const e = route[k];
    if (k > 0) {
      const prev = route[k - 1];
      cur = net.entryLane(prev, e, lanes[k - 1], net.turn(prev, e));
    }
    cur = Math.min(cur, net.lanes[e] - 1);
    if (!ok[k][cur]) {
      let best = cur;
      let bd = Infinity;
      ok[k].forEach((v, i) => {
        if (v && Math.abs(i - cur) < bd) {
          bd = Math.abs(i - cur);
          best = i;
        }
      });
      cur = best;
    }
    lanes.push(cur);
  }
  return lanes;
}

/**
 * A followed vehicle (TM:PE dynamic lane selection figure 2): its planned lane on each remaining route edge as
 * a black dotted line, and yellow numbered boxes where it was at the sampled times.
 */
export function vehicleTrace(c: ArtContext, route: ArrayLike<number>, fromIndex: number, samples: Array<{ lon: number; lat: number; n: number }>, maxEdges = 14): FC {
  const features: Feature[] = [];
  const rest = Array.from(route).slice(Math.max(0, fromIndex), Math.max(0, fromIndex) + maxEdges).filter((e) => e >= 0 && e < c.ds.nEdges);
  const lanes = plannedLanes(c, rest);
  rest.forEach((e, k) => features.push(...laneFeature(c, e, lanes[k], { kind: 'trace' })));
  for (const s of samples) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { kind: 'trace-box', label: String(s.n) } });
  return { type: 'FeatureCollection', features };
}

/**
 * Live congestion over the lanes: one feature per directed edge in the box whose V/C is at least `minVc`,
 * lying over that direction's lanes (the map tints it from green through amber to red).
 */
export function congestionTint(c: ArtContext, vc: ArrayLike<number>, bbox: [number, number, number, number], minVc = 0.35, limit = 6000): Feature[] {
  const out: Feature[] = [];
  const { ds, net } = c;
  for (let e = 0; e < ds.nEdges && e < vc.length && out.length < limit; e += 1) {
    const v = vc[e];
    if (!(v >= minVc) || !isOpen(c, e)) continue;
    const n = ds.edgeSrc[e];
    const lon = ds.nodeLon[n];
    const lat = ds.nodeLat[n];
    if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) continue;
    const line = trimmed(c, e, c.trim[ds.edgeSrc[e]], c.trim[ds.edgeDst[e]]);
    if (!line) continue;
    const off = net.oneWay[e] ? 0 : 0.5 * net.widthM[e];
    out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: offsetLine(c, line, off) }, properties: { kind: 'tint', vc: Math.round(v * 100) / 100, w: net.widthM[e], wc: widthClass(net.widthM[e]), off } });
  }
  return out;
}

/** Junction nodes inside a lon/lat box. */
export function junctionsIn(c: ArtContext, bbox: [number, number, number, number], limit = 400): number[] {
  const out: number[] = [];
  for (let n = 0; n < c.ds.nNodes && out.length < limit; n += 1) {
    if (!c.junction[n]) continue;
    const lon = c.ds.nodeLon[n];
    const lat = c.ds.nodeLat[n];
    if (lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3]) out.push(n);
  }
  return out;
}
