/**
 * Apply a Scenario to a MobilityDataset: a pure function that returns a new dataset (the base is untouched)
 * plus diagnostics. Edits never renumber existing nodes or edges, they only append, so edge-indexed data
 * (street names, inventory link, corridor tables) stays valid for every base edge:
 *  - close:   the edge's time for the closed modes becomes CLOSED_T0_SEC (impassable)
 *  - modify:  lanes scale capacity; a new speed recomputes every mode's time; one-way bans a direction or
 *             appends the missing reverse edge
 *  - addRoad: an end snapped part-way along an edge splits it: the old edge (and its reverse twin) is closed
 *             and two halves are appended through a new node; the road's own edges are appended
 *  - signal:  adds / removes the signal (osmSignals + the fixed 20 s delay the exporter bakes in), or
 *             records a timing that applySignalTimings sets on the running simulation
 * Routing trees, access spurs and skims are then rebuilt (routing.ts).
 */
import { computePolylineCumFractions } from '../utils/mobilityLoader';
import type { MobilityDataset, MobilityModeId } from '../utils/mobilityTypes';
import { NO_EDGE } from '../utils/routeTrees';
import type { EdgeInventoryLink, RoadInventoryFile } from '../utils/roadInventory';
import {
  BANNED_EDGE_SEC,
  CLOSED_T0_SEC,
  MODE_BLOCKS,
  N_MODES,
  SIGNAL_DELAY_SEC,
  SIGNAL_SNAP_M,
  STOP_DELAY_SEC,
  YIELD_DELAY_SEC,
  pkjiCapacity,
  modeT0Sec,
} from './modeSpeeds';
import { rebuildRouting } from './routing';
import {
  CONTROL_ALLWAY_STOP,
  CONTROL_NONE,
  CONTROL_PRIORITY,
  CONTROL_SIGNAL,
  CONTROL_YIELD,
  RULE_MAJOR,
  RULE_MINOR,
  classifyTurn,
  TURN_LEFT,
  TURN_RIGHT,
  TURN_STRAIGHT,
  TURN_U,
} from '../sim/lanes/network';
import type { AddRoadEdit, JunctionControl, JunctionEdit, ModifyEdit, Scenario, ScenarioEdit, SnapTarget, TurnKind } from './types';

export const MAX_U16 = 0xffff;

export interface SignalTiming {
  node: number;
  cycleSec?: number;
  greenSplitsSec?: number[];
}

export interface ScenarioDiagnostics {
  closedEdges: number;
  modifiedEdges: number;
  addedNodes: number;
  addedEdges: number;
  signalsAdded: number;
  signalsRemoved: number;
  /** Junctions whose control type an edit set, and turns it banned. */
  controlsSet: number;
  turnsBanned: number;
  /** Zone pairs (by index) reachable by car before but not after. */
  unreachablePairs: Array<[number, number]>;
  movedHubs: Array<{ zone: number; from: number; to: number }>;
  /** Per new edge (index - base nEdges): the base edge it was split from, or -1 for a new road. */
  appendedFrom: number[];
  /** Per edit id: the edges it changed or created. */
  editEdges: Record<string, number[]>;
  warnings: string[];
  ms: number;
}

export interface ScenarioResult {
  dataset: MobilityDataset;
  diagnostics: ScenarioDiagnostics;
  signalTimings: SignalTiming[];
}

export interface ScenarioContext {
  link?: EdgeInventoryLink | null;
  inventory?: RoadInventoryFile | null;
  /** Reachability to compare against (skip to compare with the base dataset's own skims). */
  baselineOdKm?: number[][];
  /**
   * Build the edited network only, without re-routing (route trees, skims and reachability keep the base's).
   * Fast enough to redraw the map while an edit is being changed; never hand the result to a simulation.
   */
  networkOnly?: boolean;
}

const R_EARTH_KM = 6371.0088;
function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.sqrt(a));
}
function lineKm(pts: Array<[number, number]>): number {
  let s = 0;
  for (let i = 1; i < pts.length; i += 1) s += haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
  return Math.max(s, 0.001);
}

/** Split a polyline at fraction t of its length; returns [first part, second part, split point]. */
export function splitPolyline(
  pts: Array<[number, number]>,
  t: number
): [Array<[number, number]>, Array<[number, number]>, [number, number]] {
  const total = lineKm(pts);
  const target = Math.min(Math.max(t, 0), 1) * total;
  let acc = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const seg = haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (acc + seg >= target || i === pts.length - 1) {
      const f = seg > 0 ? Math.min(1, Math.max(0, (target - acc) / seg)) : 0;
      const p: [number, number] = [
        pts[i - 1][0] + f * (pts[i][0] - pts[i - 1][0]),
        pts[i - 1][1] + f * (pts[i][1] - pts[i - 1][1]),
      ];
      return [[...pts.slice(0, i), p], [p, ...pts.slice(i)], p];
    }
    acc += seg;
  }
  return [pts, [pts[pts.length - 1]], pts[pts.length - 1]];
}

/** Mutable copy of the network arrays; appends only. */
class NetworkBuilder {
  nodeLon: number[];
  nodeLat: number[];
  nodeElev: number[];
  src: number[];
  dst: number[];
  len: number[];
  cap: number[];
  t0: number[][]; // [mode][edge]
  geom: Array<Array<[number, number]>>;
  closed: boolean[][]; // [mode][edge]
  signalNodes: Set<number>;
  osmSignals: Array<[number, number]>;
  exclusions: Set<number>;
  readonly baseEdges: number;
  appendedFrom: number[] = [];
  /** Scenario junction controls (node -> CONTROL_*), approach rules (edge -> RULE_*) and banned turns. */
  nodeControl = new Map<number, number>();
  edgeRule = new Map<number, number>();
  bans = new Map<number, number>();
  /** Delay (s) a control edit added per edge, so a later edit at the same node replaces it. */
  private ctrlDelay = new Map<number, number>();
  /** BMOB v3 lane block, carried through edits (null for older networks). */
  lane: { lanes: number[]; width: number[]; friction: number[]; sat: number[] } | null;

  constructor(readonly ds: MobilityDataset) {
    this.nodeLon = Array.from(ds.nodeLon);
    this.nodeLat = Array.from(ds.nodeLat);
    this.nodeElev = Array.from(ds.nodeElev);
    this.src = Array.from(ds.edgeSrc);
    this.dst = Array.from(ds.edgeDst);
    this.len = Array.from(ds.edgeLenKm);
    this.cap = Array.from(ds.edgeCapacity);
    this.lane =
      ds.edgeLanes && ds.edgeLaneWidthDm && ds.edgeFriction && ds.edgeSatFlow
        ? {
            lanes: Array.from(ds.edgeLanes),
            width: Array.from(ds.edgeLaneWidthDm),
            friction: Array.from(ds.edgeFriction),
            sat: Array.from(ds.edgeSatFlow),
          }
        : null;
    const n = ds.nEdges;
    this.baseEdges = n;
    this.t0 = MODE_BLOCKS.map((_, m) => Array.from(ds.edgeT0Sec.subarray(m * n, (m + 1) * n)));
    this.closed = MODE_BLOCKS.map(() => new Array<boolean>(n).fill(false));
    this.geom = [];
    for (let e = 0; e < n; e += 1) {
      const pts: Array<[number, number]> = [];
      for (let i = ds.geomOffs[e]; i < ds.geomOffs[e + 1]; i += 1) pts.push([ds.geomCoords[2 * i], ds.geomCoords[2 * i + 1]]);
      this.geom.push(pts);
    }
    this.osmSignals = (ds.osmSignals ?? []).map((p) => [p[0], p[1]]);
    this.exclusions = new Set(ds.signalExclusions ?? []);
    this.signalNodes = new Set();
    for (const [lon, lat] of this.osmSignals) {
      const n0 = this.nearestNode(lon, lat, SIGNAL_SNAP_M);
      if (n0 >= 0) this.signalNodes.add(n0);
    }
  }

  get nNodes() {
    return this.nodeLon.length;
  }
  get nEdges() {
    return this.src.length;
  }

  private kx() {
    return 111_320 * Math.max(0.2, Math.cos(((this.nodeLat[0] ?? 10.67) * Math.PI) / 180));
  }

  nearestNode(lon: number, lat: number, maxM: number): number {
    const kx = this.kx();
    let best = -1;
    let bestD = maxM;
    for (let n = 0; n < this.nodeLon.length; n += 1) {
      const d = Math.hypot((this.nodeLon[n] - lon) * kx, (this.nodeLat[n] - lat) * 110_540);
      if (d <= bestD) {
        bestD = d;
        best = n;
      }
    }
    return best;
  }

  addNode(lon: number, lat: number, elev: number): number {
    this.nodeLon.push(lon);
    this.nodeLat.push(lat);
    this.nodeElev.push(elev);
    return this.nodeLon.length - 1;
  }

  addEdge(src: number, dst: number, geom: Array<[number, number]>, cap: number, t0: number[], from: number, lanes?: number): number {
    if (this.lane) {
      const L = this.lane;
      const p = from >= 0 && from < L.lanes.length;
      L.lanes.push(lanes ?? (p ? L.lanes[from] : 1));
      L.width.push(p ? L.width[from] : 33);
      L.friction.push(p ? L.friction[from] : 1);
      L.sat.push(p ? L.sat[from] : 1900);
    }
    this.src.push(src);
    this.dst.push(dst);
    this.len.push(lineKm(geom));
    this.cap.push(cap);
    for (let m = 0; m < N_MODES; m += 1) {
      this.t0[m].push(t0[m]);
      this.closed[m].push(false);
    }
    this.geom.push(geom);
    this.appendedFrom.push(from);
    return this.src.length - 1;
  }

  closeEdge(e: number, modes?: MobilityModeId[]) {
    for (let m = 0; m < N_MODES; m += 1) if (!modes || modes.includes(MODE_BLOCKS[m])) this.closed[m][e] = true;
  }

  /** The edge running the other way between the same two nodes, if any. */
  twin(e: number): number {
    const s = this.src[e];
    const d = this.dst[e];
    let best = -1;
    let bestDiff = Infinity;
    for (let k = 0; k < this.src.length; k += 1) {
      if (this.src[k] !== d || this.dst[k] !== s || k === e) continue;
      const diff = Math.abs(this.len[k] - this.len[e]);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = k;
      }
    }
    return best;
  }

  signalDelay(e: number): number {
    return this.signalNodes.has(this.dst[e]) ? SIGNAL_DELAY_SEC : 0;
  }

  /** Times of edge e with its signal delay removed, scaled to `frac` of its length. */
  scaledT0(e: number, frac: number, signalAtEnd: boolean): number[] {
    const delay = this.signalDelay(e);
    return MODE_BLOCKS.map((_, m) => {
      const t = this.t0[m][e];
      if (t >= BANNED_EDGE_SEC) return t;
      const base = m >= 1 ? t - delay : t;
      return Math.max(0.05, base * frac) + (m >= 1 && signalAtEnd ? SIGNAL_DELAY_SEC : 0);
    });
  }

  setSignal(node: number, on: boolean) {
    if (on === this.signalNodes.has(node)) return false;
    for (let e = 0; e < this.src.length; e += 1) {
      if (this.dst[e] !== node) continue;
      for (let m = 1; m < N_MODES; m += 1) {
        if (this.t0[m][e] < BANNED_EDGE_SEC) this.t0[m][e] += on ? SIGNAL_DELAY_SEC : -SIGNAL_DELAY_SEC;
      }
    }
    const kx = this.kx();
    if (on) {
      this.signalNodes.add(node);
      this.exclusions.delete(node);
      this.osmSignals.push([this.nodeLon[node], this.nodeLat[node]]);
    } else {
      this.signalNodes.delete(node);
      this.exclusions.add(node);
      this.osmSignals = this.osmSignals.filter(
        ([lon, lat]) => Math.hypot((lon - this.nodeLon[node]) * kx, (lat - this.nodeLat[node]) * 110_540) > SIGNAL_SNAP_M
      );
    }
    return true;
  }

  /** Heading (radians, east = 0) at the start or end of an edge, as LaneNetworkInput.headStart / headEnd. */
  heading(e: number, atEnd: boolean): number {
    const g = this.geom[e];
    const kx = Math.cos((this.nodeLat[this.src[e]] * Math.PI) / 180);
    const [p, q] = g.length >= 2 ? (atEnd ? [g[g.length - 2], g[g.length - 1]] : [g[0], g[1]]) : [[this.nodeLon[this.src[e]], this.nodeLat[this.src[e]]], [this.nodeLon[this.dst[e]], this.nodeLat[this.dst[e]]]];
    return Math.atan2(q[1] - p[1], (q[0] - p[0]) * kx);
  }

  turnOf(a: number, c: number): number {
    return classifyTurn(this.heading(a, true), this.heading(c, false), this.dst[c] === this.src[a] && this.src[c] === this.dst[a]);
  }

  /** Edges that end at `node`. */
  approachesOf(node: number): number[] {
    const out: number[] = [];
    for (let e = 0; e < this.dst.length; e += 1) if (this.dst[e] === node && !this.isClosedAll(e)) out.push(e);
    return out;
  }

  isClosedAll(e: number): boolean {
    return this.closed.every((c) => c[e]);
  }

  /** Automatic major approaches at a node: capacity within 85% of the largest (the lane engine's rule). */
  autoMajor(node: number): Set<number> {
    const ap = this.approachesOf(node);
    const max = Math.max(0, ...ap.map((e) => this.cap[e]));
    return new Set(ap.filter((e) => this.cap[e] >= 0.85 * max));
  }

  /** Set a junction's control type, adjusting signals and the routing delay of its approaches. */
  setControl(node: number, control: JunctionControl): void {
    const code =
      control === 'signal' ? CONTROL_SIGNAL : control === 'priority' ? CONTROL_PRIORITY : control === 'allway-stop' ? CONTROL_ALLWAY_STOP : control === 'yield' ? CONTROL_YIELD : CONTROL_NONE;
    this.setSignal(node, control === 'signal');
    // undo what an earlier control edit here added, then add this control's delay
    for (const [e, sec] of [...this.ctrlDelay]) {
      if (this.dst[e] !== node) continue;
      for (let m = 1; m < N_MODES; m += 1) if (this.t0[m][e] < BANNED_EDGE_SEC) this.t0[m][e] -= sec;
      this.ctrlDelay.delete(e);
    }
    const major = this.autoMajor(node);
    for (const e of this.approachesOf(node)) {
      const sec = control === 'allway-stop' ? STOP_DELAY_SEC : (control === 'yield' || control === 'priority') && !major.has(e) ? YIELD_DELAY_SEC : 0;
      if (!sec) continue;
      for (let m = 1; m < N_MODES; m += 1) if (this.t0[m][e] < BANNED_EDGE_SEC) this.t0[m][e] += sec;
      this.ctrlDelay.set(e, sec);
    }
    this.nodeControl.set(node, code);
  }

  /** Ban turns of `kinds` from approach edge `from` into every edge leaving its end node; returns how many. */
  banTurns(from: number, kinds: TurnKind[]): number {
    const want = new Set<number>(kinds.map((k) => (k === 'left' ? TURN_LEFT : k === 'right' ? TURN_RIGHT : k === 'u' ? TURN_U : TURN_STRAIGHT)));
    let n = 0;
    for (let c = 0; c < this.src.length; c += 1) {
      if (this.src[c] !== this.dst[from] || this.isClosedAll(c)) continue;
      if (want.has(this.turnOf(from, c))) {
        this.bans.set(from * 65536 + c, from);
        n += 1;
      }
    }
    return n;
  }

  allowTurns(from: number): void {
    for (const key of [...this.bans.keys()]) if (this.bans.get(key) === from) this.bans.delete(key);
  }

  build(): Omit<MobilityDataset, 'meta' | 'fromHubPrevEdge' | 'buildings'> {
    const nE = this.src.length;
    const t0 = new Float32Array(N_MODES * nE);
    for (let m = 0; m < N_MODES; m += 1) {
      for (let e = 0; e < nE; e += 1) t0[m * nE + e] = this.closed[m][e] ? CLOSED_T0_SEC : this.t0[m][e];
    }
    const geomOffs = new Uint32Array(nE + 1);
    let nPts = 0;
    for (let e = 0; e < nE; e += 1) {
      nPts += this.geom[e].length;
      geomOffs[e + 1] = nPts;
    }
    const geomCoords = new Float32Array(2 * nPts);
    let k = 0;
    for (const g of this.geom) for (const [lon, lat] of g) {
      geomCoords[k++] = lon;
      geomCoords[k++] = lat;
    }
    return {
      nNodes: this.nodeLon.length,
      nEdges: nE,
      nPts,
      nZones: this.ds.nZones,
      nProfiles: this.ds.nProfiles,
      nodeLon: Float32Array.from(this.nodeLon),
      nodeLat: Float32Array.from(this.nodeLat),
      nodeElev: Float32Array.from(this.nodeElev),
      edgeSrc: Uint16Array.from(this.src),
      edgeDst: Uint16Array.from(this.dst),
      edgeLenKm: Float32Array.from(this.len),
      edgeCapacity: Float32Array.from(this.cap),
      edgeT0Sec: t0,
      geomOffs,
      geomCoords,
      ptCumFrac: computePolylineCumFractions(nE, geomOffs, geomCoords),
      osmSignals: this.osmSignals,
      signalExclusions: [...this.exclusions],
      ...(this.nodeControl.size
        ? { nodeControl: Uint8Array.from({ length: this.nodeLon.length }, (_, n) => this.nodeControl.get(n) ?? this.ds.nodeControl?.[n] ?? 0) }
        : this.ds.nodeControl ? { nodeControl: this.ds.nodeControl } : {}),
      ...(this.edgeRule.size
        ? { edgeRule: Uint8Array.from({ length: nE }, (_, e) => this.edgeRule.get(e) ?? this.ds.edgeRule?.[e] ?? 0) }
        : {}),
      ...(this.bans.size
        ? { turnBans: Uint16Array.from([...this.bans.keys()].flatMap((k) => [Math.floor(k / 65536), k % 65536])) }
        : this.ds.turnBans ? { turnBans: this.ds.turnBans } : {}),
      ...(this.lane
        ? {
            edgeLanes: Uint8Array.from(this.lane.lanes),
            edgeLaneWidthDm: Uint8Array.from(this.lane.width),
            edgeFriction: Uint8Array.from(this.lane.friction),
            edgeSatFlow: Uint16Array.from(this.lane.sat),
          }
        : {}),
    };
  }
}

/** Edges an edit targets: its explicit edges plus every simulation edge on its inventory segments. */
function targetEdges(
  edit: { segments?: number[]; edges?: number[] },
  link: EdgeInventoryLink | null | undefined,
  warnings: string[],
  id: string
): number[] {
  const out = new Set<number>(edit.edges ?? []);
  if (edit.segments?.length) {
    if (!link) warnings.push(`${id}: road segments need mobility_edge_inventory.json; skipped them`);
    else for (const s of edit.segments) for (const e of link.segmentEdges(s)) out.add(e);
  }
  return [...out];
}

function inventoryLanesDir(inv: RoadInventoryFile | null | undefined, seg: number): number | null {
  const col = inv?.columns.lanes_dir;
  return Array.isArray(col) && seg >= 0 && seg < col.length ? col[seg] : null;
}

/** Lanes of edge e in the builder (from the lane block, else estimated from its capacity). */
/** Most lanes one direction of a road can have after an edit (the lane art and the lane engine draw up to 6). */
const MAX_EDGE_LANES = 6;

function lanesOf(b: NetworkBuilder, e: number): number {
  return (b.lane ? b.lane.lanes[e] : 0) || Math.max(1, Math.round(b.cap[e] / 800));
}

/**
 * Make roads one-way along ('ab') or against ('ba') the OSM drawing direction, or two-way ('both', adding
 * missing reverse edges). Without the inventory link only 'both' is possible. Returns false if it was skipped.
 * A two-way road made one-way keeps its whole carriageway: the lanes that went the other way now go this way
 * too (a 2 + 2 road becomes 4 lanes one way), with the capacity of the lanes it gained.
 */
function applyFlow(b: NetworkBuilder, edges: number[], flow: 'ab' | 'ba' | 'both', link: EdgeInventoryLink | null | undefined, touched: Set<number>): boolean {
  if (!link && flow !== 'both') return false;
  const CAR_BLOCK = 3;
  const shuts = (x: number) => {
    const d = link && x < link.edgeDir.length ? link.edgeDir[x] : 0;
    return (flow === 'ab' && d === -1) || (flow === 'ba' && d === 1);
  };
  for (const e of edges) {
    if (e < 0 || e >= b.nEdges) continue;
    const shut = shuts(e);
    if (shut && !b.closed[CAR_BLOCK][e]) {
      const tw = b.twin(e);
      if (tw >= 0 && !b.closed[CAR_BLOCK][tw] && !shuts(tw)) {
        const keep = lanesOf(b, tw);
        const total = Math.min(MAX_EDGE_LANES, keep + lanesOf(b, e));
        b.cap[tw] = (b.cap[tw] / keep) * total;
        if (b.lane) b.lane.lanes[tw] = total;
        touched.add(tw);
      }
    }
    if (shut) b.closeEdge(e);
    if (flow === 'both' && b.twin(e) < 0) {
      const rev = [...b.geom[e]].reverse();
      const t = b.scaledT0(e, 1, b.signalNodes.has(b.src[e]));
      touched.add(b.addEdge(b.dst[e], b.src[e], rev, b.cap[e], t, e));
    }
    if (flow !== 'both' && !shut) touched.add(e); // the edges traffic keeps using
  }
  return true;
}

function applyModify(b: NetworkBuilder, edit: ModifyEdit, ctx: ScenarioContext, d: ScenarioDiagnostics): number[] {
  const edges = targetEdges(edit, ctx.link, d.warnings, edit.id);
  const touched = new Set<number>();
  // per-direction lanes: the edge's direction along the OSM way; reverse lanes a direction edit added
  // earlier are not in the link, so they follow their twin with the direction flipped
  const dirOf = new Map<number, number>();
  if (edit.lanesFwd !== undefined || edit.lanesBwd !== undefined) {
    for (const e of [...edges]) {
      const dir = ctx.link && e < ctx.link.edgeDir.length ? ctx.link.edgeDir[e] : 0;
      dirOf.set(e, dir);
      const tw = e >= 0 && e < b.nEdges ? b.twin(e) : -1;
      if (tw >= b.baseEdges && !dirOf.has(tw)) {
        dirOf.set(tw, dir === -1 ? 1 : -1);
        edges.push(tw);
      }
    }
  }
  const setLanes = (e: number, n: number) => {
    const seg = ctx.link && e < ctx.link.edgeSegment.length ? ctx.link.edgeSegment[e] : -1;
    const oldLanes = (b.lane ? b.lane.lanes[e] : 0) || inventoryLanesDir(ctx.inventory, seg) || Math.max(1, Math.round(b.cap[e] / 800));
    b.cap[e] = (b.cap[e] / Math.max(1, oldLanes)) * n;
    if (b.lane) b.lane.lanes[e] = Math.min(255, Math.round(n));
  };
  for (const e of edges) {
    if (e < 0 || e >= b.nEdges) continue;
    const dirLanes = dirOf.has(e) ? (dirOf.get(e) === -1 ? edit.lanesBwd : edit.lanesFwd) : undefined;
    if (dirLanes !== undefined && dirLanes > 0) {
      setLanes(e, dirLanes);
    } else if (dirLanes === 0) {
      // no lanes this way: the road is one-way the other way (its lanes are kept as they are)
      b.closeEdge(e);
    } else if (edit.lanesPerDir !== undefined && edit.lanesPerDir > 0) {
      const seg = ctx.link && e < ctx.link.edgeSegment.length ? ctx.link.edgeSegment[e] : -1;
      const oldLanes = inventoryLanesDir(ctx.inventory, seg) ?? Math.max(1, Math.round(b.cap[e] / 800));
      b.cap[e] = (b.cap[e] / Math.max(1, oldLanes)) * edit.lanesPerDir;
      if (b.lane) b.lane.lanes[e] = Math.min(255, Math.round(edit.lanesPerDir));
    }
    if (edit.capacityFactor !== undefined && edit.capacityFactor > 0) b.cap[e] *= edit.capacityFactor;
    if (edit.speedKmh !== undefined && edit.speedKmh > 0) {
      const t = modeT0Sec(b.len[e], edit.speedKmh, b.signalNodes.has(b.dst[e]));
      for (let m = 0; m < N_MODES; m += 1) b.t0[m][e] = t[m];
    }
    touched.add(e);
  }
  if (edit.oneway) {
    const flow = edit.oneway === 'forward' ? 'ab' : edit.oneway === 'backward' ? 'ba' : 'both';
    if (!applyFlow(b, edges, flow, ctx.link, touched)) d.warnings.push(`${edit.id}: one-way changes need road segments; skipped`);
  }
  d.modifiedEdges += touched.size;
  return [...touched];
}

/** Resolve a snap target to a node, splitting the edge (and its reverse twin) when it lands mid-edge. */
function snapNode(b: NetworkBuilder, s: SnapTarget, created: number[], d: ScenarioDiagnostics): number {
  if ('node' in s) return s.node;
  const e = s.edge;
  if (s.t <= 0.02) return b.src[e];
  if (s.t >= 0.98) return b.dst[e];
  const [a, c, p] = splitPolyline(b.geom[e], s.t);
  const elev = b.nodeElev[b.src[e]] + s.t * (b.nodeElev[b.dst[e]] - b.nodeElev[b.src[e]]);
  const mid = b.addNode(p[0], p[1], elev);
  d.addedNodes += 1;
  const split = (edge: number, first: Array<[number, number]>, second: Array<[number, number]>) => {
    const fa = lineKm(first) / Math.max(lineKm(first) + lineKm(second), 1e-9);
    created.push(b.addEdge(b.src[edge], mid, first, b.cap[edge], b.scaledT0(edge, fa, false), edge));
    created.push(b.addEdge(mid, b.dst[edge], second, b.cap[edge], b.scaledT0(edge, 1 - fa, b.signalNodes.has(b.dst[edge])), edge));
    // the old edge stays in place (indices are stable) but closed, so nothing routes over both
    const wasClosed = MODE_BLOCKS.map((_, m) => b.closed[m][edge]);
    b.closeEdge(edge);
    wasClosed.forEach((c0, m) => {
      if (c0) {
        b.closed[m][created[created.length - 1]] = true;
        b.closed[m][created[created.length - 2]] = true;
      }
    });
  };
  const tw = b.twin(e);
  split(e, a, c);
  if (tw >= 0) {
    const [ta, tc] = splitPolyline(b.geom[tw], 1 - s.t);
    // re-route the twin's halves through the same new node
    const fa = lineKm(ta) / Math.max(lineKm(ta) + lineKm(tc), 1e-9);
    const g1 = [...ta.slice(0, -1), p] as Array<[number, number]>;
    const g2 = [p, ...tc.slice(1)] as Array<[number, number]>;
    created.push(b.addEdge(b.src[tw], mid, g1, b.cap[tw], b.scaledT0(tw, fa, false), tw));
    created.push(b.addEdge(mid, b.dst[tw], g2, b.cap[tw], b.scaledT0(tw, 1 - fa, b.signalNodes.has(b.dst[tw])), tw));
    b.closeEdge(tw);
  }
  return mid;
}

function applyAddRoad(b: NetworkBuilder, edit: AddRoadEdit, d: ScenarioDiagnostics): number[] {
  const created: number[] = [];
  const s = snapNode(b, edit.start, created, d);
  const t = snapNode(b, edit.end, created, d);
  if (s === t) {
    d.warnings.push(`${edit.id}: both ends snap to the same node; road skipped`);
    return created;
  }
  const pts = edit.points.map((p) => [p[0], p[1]] as [number, number]);
  pts[0] = [b.nodeLon[s], b.nodeLat[s]];
  pts[pts.length - 1] = [b.nodeLon[t], b.nodeLat[t]];
  // New roads follow the network's capacity rule (PKJI, scripts/lanes.py); a new road has little roadside
  // activity yet, and a bridge or tunnel none.
  const cap = pkjiCapacity({
    roadClass: edit.roadClass,
    lanesPerDir: edit.lanesPerDir,
    twoWay: edit.twoWay,
    friction: edit.structure === 'bridge' || edit.structure === 'tunnel' ? 'VL' : 'L',
  });
  const km = lineKm(pts);
  created.push(b.addEdge(s, t, pts, cap, modeT0Sec(km, edit.speedKmh, b.signalNodes.has(t)), -1, edit.lanesPerDir));
  if (edit.twoWay) created.push(b.addEdge(t, s, [...pts].reverse(), cap, modeT0Sec(km, edit.speedKmh, b.signalNodes.has(s)), -1, edit.lanesPerDir));
  return created;
}

function applyEdit(b: NetworkBuilder, edit: ScenarioEdit, ctx: ScenarioContext, d: ScenarioDiagnostics, timings: SignalTiming[]): number[] {
  switch (edit.kind) {
    case 'close': {
      const edges = targetEdges(edit, ctx.link, d.warnings, edit.id).filter((e) => e >= 0 && e < b.nEdges);
      for (const e of edges) b.closeEdge(e, edit.modes);
      d.closedEdges += edges.length;
      return edges;
    }
    case 'modify':
      return applyModify(b, edit, ctx, d);
    case 'addRoad': {
      const before = b.nEdges;
      const out = applyAddRoad(b, edit, d);
      d.addedEdges += b.nEdges - before;
      return out;
    }
    case 'signal': {
      if (edit.node < 0 || edit.node >= b.nNodes) {
        d.warnings.push(`${edit.id}: node ${edit.node} is not in the network`);
        return [];
      }
      if (edit.action === 'add') {
        if (b.setSignal(edit.node, true)) d.signalsAdded += 1;
        if (edit.cycleSec || edit.greenSplitsSec) timings.push({ node: edit.node, cycleSec: edit.cycleSec, greenSplitsSec: edit.greenSplitsSec });
      } else if (edit.action === 'remove') {
        b.setSignal(edit.node, false);
        b.exclusions.add(edit.node);
        d.signalsRemoved += 1;
      } else {
        timings.push({ node: edit.node, cycleSec: edit.cycleSec, greenSplitsSec: edit.greenSplitsSec });
      }
      return [];
    }
    case 'direction': {
      const edges = targetEdges(edit, ctx.link, d.warnings, edit.id).filter((e) => e >= 0 && e < b.nEdges);
      const touched = new Set<number>();
      if (!applyFlow(b, edges, edit.flow, ctx.link, touched)) d.warnings.push(`${edit.id}: a one-way direction needs road segments; skipped`);
      d.modifiedEdges += touched.size;
      return [...touched];
    }
    case 'junction':
      return applyJunction(b, edit, d, timings);
    default:
      return [];
  }
}

function applyJunction(b: NetworkBuilder, edit: JunctionEdit, d: ScenarioDiagnostics, timings: SignalTiming[]): number[] {
  if (edit.node < 0 || edit.node >= b.nNodes) {
    d.warnings.push(`${edit.id}: node ${edit.node} is not in the network`);
    return [];
  }
  if (edit.control) {
    const hadSignal = b.signalNodes.has(edit.node);
    b.setControl(edit.node, edit.control);
    d.controlsSet += 1;
    if (edit.control === 'signal' && !hadSignal) d.signalsAdded += 1;
    if (edit.control !== 'signal' && hadSignal) d.signalsRemoved += 1;
  }
  if (edit.cycleSec || edit.greenSplitsSec) timings.push({ node: edit.node, cycleSec: edit.cycleSec, greenSplitsSec: edit.greenSplitsSec });
  const touched: number[] = [];
  for (const a of edit.approaches ?? []) {
    if (a.edge < 0 || a.edge >= b.nEdges || b.dst[a.edge] !== edit.node) {
      d.warnings.push(`${edit.id}: edge ${a.edge} does not end at junction ${edit.node}; approach skipped`);
      continue;
    }
    b.allowTurns(a.edge);
    if (a.banTurns?.length) d.turnsBanned += b.banTurns(a.edge, a.banTurns);
    if (a.priority) b.edgeRule.set(a.edge, a.priority === 'major' ? RULE_MAJOR : RULE_MINOR);
    else b.edgeRule.delete(a.edge);
    touched.push(a.edge);
  }
  return touched;
}

export function applyScenario(base: MobilityDataset, scenario: Scenario, ctx: ScenarioContext = {}): ScenarioResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const d: ScenarioDiagnostics = {
    closedEdges: 0,
    modifiedEdges: 0,
    addedNodes: 0,
    addedEdges: 0,
    signalsAdded: 0,
    signalsRemoved: 0,
    controlsSet: 0,
    turnsBanned: 0,
    unreachablePairs: [],
    movedHubs: [],
    appendedFrom: [],
    editEdges: {},
    warnings: [],
    ms: 0,
  };
  if (scenario.base.nNodes !== base.nNodes || scenario.base.nEdges !== base.nEdges) {
    d.warnings.push(
      `Scenario was drawn on a network of ${scenario.base.nNodes} nodes / ${scenario.base.nEdges} edges; this one has ${base.nNodes} / ${base.nEdges}. Edits may hit the wrong roads.`
    );
  }
  const b = new NetworkBuilder(base);
  const timings: SignalTiming[] = [];
  for (const edit of scenario.edits) d.editEdges[edit.id] = edit.enabled === false ? [] : applyEdit(b, edit, ctx, d, timings);
  if (b.nNodes >= MAX_U16 || b.nEdges >= MAX_U16) {
    throw new Error(`Scenario network has ${b.nNodes} nodes / ${b.nEdges} edges; the format allows ${MAX_U16 - 1}`);
  }
  d.appendedFrom = b.appendedFrom;

  const built = b.build();
  const partial: MobilityDataset = {
    ...built,
    meta: { ...base.meta, n_nodes: built.nNodes, n_edges: built.nEdges, n_pts: built.nPts },
    fromHubPrevEdge: new Uint16Array(0),
  };
  if (ctx.networkOnly) {
    if (base.osmSignals && !partial.osmSignals) partial.osmSignals = base.osmSignals;
    d.ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    return { dataset: partial, diagnostics: d, signalTimings: timings };
  }
  const routing = rebuildRouting(partial);
  partial.fromHubPrevEdge = routing.fromHubPrevEdge;
  partial.meta = { ...partial.meta, zones: routing.zones, skims: routing.skims };
  if (base.buildings) {
    partial.buildings = { ...base.buildings, toHubNextEdge: routing.toHubNextEdge };
  }
  // The travel model's trips are unchanged by the network edit (fixed demand); gateways keep their nodes.
  if (base.demand) partial.demand = base.demand;
  if (base.osmSignals && !partial.osmSignals) partial.osmSignals = base.osmSignals;
  d.movedHubs = routing.movedHubs;

  const before = ctx.baselineOdKm ?? base.meta.skims?.od_km;
  if (before) {
    for (let i = 0; i < routing.skims.od_km.length; i += 1) {
      for (let j = 0; j < routing.skims.od_km.length; j += 1) {
        if (i !== j && (before[i]?.[j] ?? -1) >= 0 && routing.skims.od_km[i][j] < 0) d.unreachablePairs.push([i, j]);
      }
    }
  }
  d.ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  return { dataset: partial, diagnostics: d, signalTimings: timings };
}

/** The base network re-routed by the same code as scenarios, for a like-for-like comparison. */
export function baselineDataset(base: MobilityDataset): MobilityDataset {
  const empty: Scenario = {
    version: 1,
    id: 'baseline',
    name: 'Baseline',
    place: '',
    createdAt: '',
    base: { nNodes: base.nNodes, nEdges: base.nEdges },
    edits: [],
  };
  return applyScenario(base, empty).dataset;
}

/** Set recorded signal timings on a running simulation (junctions are found by node). */
export function applySignalTimings(
  sim: { junctionIdAtNode(node: number): number | null; setJunctionOverride(id: number, patch: { cycleSec?: number; greenSplitsSec?: number[] }): boolean },
  timings: SignalTiming[]
): number {
  let n = 0;
  for (const t of timings) {
    const id = sim.junctionIdAtNode(t.node);
    if (id !== null && sim.setJunctionOverride(id, { cycleSec: t.cycleSec, greenSplitsSec: t.greenSplitsSec })) n += 1;
  }
  return n;
}

export { NO_EDGE };
