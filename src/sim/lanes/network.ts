/**
 * Lane geometry for the lane-level engine: per directed edge the lane count, lane width, length, start and
 * end headings, whether the edge has an opposing twin (two-way road), capacity per lane, and junction
 * priority. Built from a MobilityDataset (BMOB v3 lane block) or from plain arrays in tests.
 *
 * Lane 0 is the kerb lane (rightmost; the Philippines drives on the right). Lateral position `lat` is metres
 * from the kerb to the vehicle centre, so lane l has its centre at (l + 0.5) * laneW.
 */
import type { MobilityDataset } from '../../utils/mobilityTypes';

/** Free-flow time at or above which an edge is closed to a mode (applyScenario, the mobility constants). */
const CLOSED_T0_SEC = 1e6;

/** Reference lane capacity (pcu/h/lane) the default car-following parameters reproduce (HCM base 1,900). */
export const BASE_LANE_CAPACITY = 1900;

export const TURN_STRAIGHT = 0;
export const TURN_RIGHT = 1;
export const TURN_LEFT = 2;
export const TURN_U = 3;

/**
 * Turn from an edge ending with heading `headEnd` into one starting with `headStart` (right-hand traffic: a
 * right turn is clockwise). `reverse` is true when the second edge goes straight back to where the first began.
 */
export function classifyTurn(headEnd: number, headStart: number, reverse: boolean): number {
  let d = headStart - headEnd;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  if (reverse || Math.abs(d) > 2.6) return TURN_U;
  if (d < -0.55) return TURN_RIGHT;
  if (d > 0.55) return TURN_LEFT;
  return TURN_STRAIGHT;
}

/** Per-node control codes (MobilityDataset.nodeControl). 0 = the automatic rule (signals from OSM, priority by capacity). */
export const CONTROL_AUTO = 0;
export const CONTROL_SIGNAL = 1;
export const CONTROL_PRIORITY = 2;
export const CONTROL_ALLWAY_STOP = 3;
export const CONTROL_YIELD = 4;
export const CONTROL_NONE = 5;

/** Per-edge approach rules (MobilityDataset.edgeRule). */
export const RULE_AUTO = 0;
export const RULE_MAJOR = 1;
export const RULE_MINOR = 2;

export interface LaneNetworkInput {
  nNodes: number;
  edgeSrc: ArrayLike<number>;
  edgeDst: ArrayLike<number>;
  lenM: ArrayLike<number>;
  lanes: ArrayLike<number>;
  laneWidthM: ArrayLike<number>;
  /** pcu/h per lane (mid-block capacity); scales the time headway so a lane discharges at this rate. */
  capPerLane?: ArrayLike<number>;
  /** Heading (radians, east = 0, counter-clockwise) at the start and end of each edge. */
  headStart: ArrayLike<number>;
  headEnd: ArrayLike<number>;
  /** Junction control code per node (CONTROL_*); omitted = all automatic. */
  nodeControl?: ArrayLike<number>;
  /** Approach rule per edge (RULE_*); omitted = all automatic. */
  edgeRule?: ArrayLike<number>;
  /** Banned turns as flat [fromEdge, toEdge, ...] pairs. */
  turnBans?: ArrayLike<number>;
  /**
   * 1 for an edge closed to all motor traffic (a closure, or the direction a one-way edit took away). A closed
   * edge is not a road's opposing half (the open half becomes a one-way carriageway centred on the line) and
   * is not an approach at its junction.
   */
  closed?: ArrayLike<number>;
}

/** Half the angle between a two-way road's incoming and outgoing lanes in the conflict test, radians. */
const SIDE_EPS = 0.08;
const TWO_PI = 2 * Math.PI;

export class LaneNetwork {
  readonly nNodes: number;
  readonly nEdges: number;
  readonly src: Uint16Array | Uint32Array;
  readonly dst: Uint16Array | Uint32Array;
  readonly lenM: Float32Array;
  readonly lanes: Uint8Array;
  readonly laneW: Float32Array;
  /** Carriageway width in this direction (lanes x lane width), metres. */
  readonly widthM: Float32Array;
  /** 1 when no opposing edge exists (the vehicles' lanes are centred on the drawn road line). */
  readonly oneWay: Uint8Array;
  /** Time-headway multiplier: BASE_LANE_CAPACITY / capacity per lane, clamped. */
  readonly tFactor: Float32Array;
  readonly headStart: Float32Array;
  readonly headEnd: Float32Array;
  /** Distinct upstream nodes entering each node; 2 or more makes it a junction. */
  readonly nodeInDegree: Uint8Array;
  /** 1 for an approach whose capacity is within 85% of the node's largest approach (has priority). */
  readonly isMajor: Uint8Array;
  /** 1 when every approach to the edge's end node is major (no give-way priority: first come first served). */
  readonly allMajorAtEnd: Uint8Array;
  /** 1 for an approach that must come to a full stop at its line before going (stop-controlled junctions). */
  readonly stopAtEnd: Uint8Array;
  /** Open approaches per node (CSR): inEdges[inOffs[n] .. inOffs[n + 1]). */
  readonly inOffs: Uint32Array;
  readonly inEdges: Uint32Array;
  /**
   * Where each edge meets its junctions on a circle round the node (radians, counter-clockwise): the end of
   * an approach and the start of an exit. A two-way road's incoming and outgoing lanes sit a little apart, on
   * the side right-hand traffic uses, so movements can be tested for crossing (see conflicts()).
   */
  readonly angIn: Float32Array;
  readonly angOut: Float32Array;
  readonly closed: Uint8Array;
  private readonly banned = new Set<number>();

  constructor(inp: LaneNetworkInput) {
    const nE = inp.edgeSrc.length;
    this.nNodes = inp.nNodes;
    this.nEdges = nE;
    this.src = Uint32Array.from(inp.edgeSrc as ArrayLike<number>);
    this.dst = Uint32Array.from(inp.edgeDst as ArrayLike<number>);
    this.lenM = Float32Array.from(inp.lenM, (v) => Math.max(1, v));
    this.lanes = Uint8Array.from(inp.lanes, (v) => Math.max(1, Math.min(6, Math.round(v) || 1)));
    this.laneW = Float32Array.from(inp.laneWidthM, (v) => Math.max(2.4, Math.min(4.0, v || 3.0)));
    this.widthM = new Float32Array(nE);
    this.tFactor = new Float32Array(nE).fill(1);
    this.headStart = Float32Array.from(inp.headStart);
    this.headEnd = Float32Array.from(inp.headEnd);
    for (let e = 0; e < nE; e += 1) {
      this.widthM[e] = this.lanes[e] * this.laneW[e];
      const cap = inp.capPerLane ? inp.capPerLane[e] : BASE_LANE_CAPACITY;
      this.tFactor[e] = cap > 0 ? Math.max(0.85, Math.min(2.5, BASE_LANE_CAPACITY / cap)) : 1;
    }

    this.closed = inp.closed ? Uint8Array.from(inp.closed) : new Uint8Array(nE);
    const pair = new Set<number>();
    for (let e = 0; e < nE; e += 1) if (!this.closed[e]) pair.add(this.src[e] * 65536 * 4 + this.dst[e]);
    this.oneWay = new Uint8Array(nE);
    for (let e = 0; e < nE; e += 1) this.oneWay[e] = pair.has(this.dst[e] * 65536 * 4 + this.src[e]) ? 0 : 1;

    this.angIn = new Float32Array(nE);
    this.angOut = new Float32Array(nE);
    for (let e = 0; e < nE; e += 1) {
      const side = this.oneWay[e] ? 0 : SIDE_EPS;
      // facing out of the junction along the leg, traffic leaving keeps right (clockwise) and traffic arriving
      // is on the other side
      this.angIn[e] = this.headEnd[e] + Math.PI + side;
      this.angOut[e] = this.headStart[e] - side;
    }

    // Junctions and priority (the same rule the queue model uses: an approach is major when its capacity
    // is close to the node's largest).
    const nN = Math.max(1, inp.nNodes);
    this.nodeInDegree = new Uint8Array(nN);
    const nodeMaxCap = new Float32Array(nN);
    const nodeMinCap = new Float32Array(nN).fill(Infinity);
    const capOf = (e: number) => this.lanes[e] * (BASE_LANE_CAPACITY / this.tFactor[e]);
    const inCount = new Uint32Array(nN + 1);
    for (let e = 0; e < nE; e += 1) {
      const d = this.dst[e];
      if (d >= nN || this.closed[e]) continue;
      inCount[d + 1] += 1;
      if (this.nodeInDegree[d] < 255) this.nodeInDegree[d] += 1;
      const c = capOf(e);
      if (c > nodeMaxCap[d]) nodeMaxCap[d] = c;
      if (c < nodeMinCap[d]) nodeMinCap[d] = c;
    }
    for (let n = 0; n < nN; n += 1) inCount[n + 1] += inCount[n];
    this.inOffs = inCount;
    this.inEdges = new Uint32Array(inCount[nN]);
    const fill = inCount.slice(0, nN);
    for (let e = 0; e < nE; e += 1) if (this.dst[e] < nN && !this.closed[e]) this.inEdges[fill[this.dst[e]]++] = e;
    this.isMajor = new Uint8Array(nE);
    this.allMajorAtEnd = new Uint8Array(nE);
    for (let e = 0; e < nE; e += 1) {
      const d = this.dst[e];
      this.isMajor[e] = capOf(e) >= 0.85 * nodeMaxCap[d] ? 1 : 0;
      this.allMajorAtEnd[e] = nodeMinCap[d] >= 0.85 * nodeMaxCap[d] ? 1 : 0;
    }

    // Scenario overrides: explicit control at a node, then explicit approach priority.
    this.stopAtEnd = new Uint8Array(nE);
    if (inp.nodeControl) {
      for (let e = 0; e < nE; e += 1) {
        const c = inp.nodeControl[this.dst[e]] ?? CONTROL_AUTO;
        if (c === CONTROL_ALLWAY_STOP) {
          this.stopAtEnd[e] = 1;
          this.isMajor[e] = 1;
          this.allMajorAtEnd[e] = 1; // after the stop, first come first served
        } else if (c === CONTROL_NONE) {
          this.isMajor[e] = 1;
          this.allMajorAtEnd[e] = 1;
        } else if (c === CONTROL_YIELD) {
          // every approach gives way to the busiest one, which keeps going
          this.allMajorAtEnd[e] = 0;
        }
      }
    }
    if (inp.edgeRule) {
      const touched = new Set<number>();
      for (let e = 0; e < nE; e += 1) {
        const r = inp.edgeRule[e] ?? RULE_AUTO;
        if (r === RULE_AUTO) continue;
        this.isMajor[e] = r === RULE_MAJOR ? 1 : 0;
        touched.add(this.dst[e]);
      }
      // a node whose approaches were all set major (or all minor) has no give-way ordering any more
      for (const d of touched) {
        let anyMajor = false;
        let anyMinor = false;
        for (let e = 0; e < nE; e += 1) {
          if (this.dst[e] !== d) continue;
          if (this.isMajor[e]) anyMajor = true;
          else anyMinor = true;
        }
        for (let e = 0; e < nE; e += 1) if (this.dst[e] === d) this.allMajorAtEnd[e] = anyMajor && anyMinor ? 0 : 1;
      }
    }
    if (inp.turnBans) for (let i = 0; i + 1 < inp.turnBans.length; i += 2) this.banned.add(inp.turnBans[i] * 65536 * 4 + inp.turnBans[i + 1]);
  }

  /** Whether a scenario bans the turn from edge a into edge b. */
  isTurnBanned(a: number, b: number): boolean {
    return this.banned.size > 0 && this.banned.has(a * 65536 * 4 + b);
  }

  /**
   * Whether movement a -> x and movement b -> y through the same junction cross or merge: they share an
   * exit, or their paths cut each other (the ends of one lie on both sides of the other round the node).
   * Two halves of a road, or a carriageway split where each stream keeps its own side, do not conflict;
   * a U-turn conflicts with everything.
   */
  conflicts(a: number, x: number, b: number, y: number): boolean {
    if (x === y) return true;
    if (a === b) return false;
    if (this.dst[x] === this.src[a] || this.dst[y] === this.src[b]) return true;
    const base = this.angIn[a];
    const rel = (t: number) => {
      const r = (t - base) % TWO_PI;
      return r < 0 ? r + TWO_PI : r;
    };
    const X = rel(this.angOut[x]);
    return rel(this.angIn[b]) < X !== rel(this.angOut[y]) < X;
  }

  /** Turn from edge a into edge b (right-hand traffic: a right turn is clockwise). */
  turn(a: number, b: number): number {
    return classifyTurn(this.headEnd[a], this.headStart[b], this.dst[b] === this.src[a]);
  }

  /** Whether lane `lane` of edge e may make turn `t` at its end. */
  laneAllowed(e: number, lane: number, t: number): boolean {
    const n = this.lanes[e];
    if (n <= 1) return true;
    if (t === TURN_RIGHT) return lane === 0 || (n >= 4 && lane === 1);
    if (t === TURN_LEFT || t === TURN_U) return lane === n - 1 || (n >= 4 && lane === n - 2);
    return true;
  }

  /** The lane a vehicle takes on edge b after leaving lane `lane` of a with turn t. */
  entryLane(a: number, b: number, lane: number, t: number): number {
    const n2 = this.lanes[b];
    if (t === TURN_RIGHT) return 0;
    if (t === TURN_LEFT || t === TURN_U) return n2 - 1;
    const n1 = this.lanes[a];
    // Straight on: keep the position counted from the kerb, squeezing into fewer lanes.
    return n2 >= n1 ? Math.min(lane, n2 - 1) : Math.min(n2 - 1, Math.round((lane * (n2 - 1)) / Math.max(1, n1 - 1)));
  }

  laneCentre(e: number, lane: number): number {
    return (lane + 0.5) * this.laneW[e];
  }

  /** Lateral offset (metres to the right of the drawn road line) of a vehicle at `lat` from the kerb. */
  offsetFromLine(e: number, lat: number): number {
    return this.oneWay[e] ? 0.5 * this.widthM[e] - lat : this.widthM[e] - lat;
  }

  static fromDataset(ds: MobilityDataset): LaneNetwork {
    return new LaneNetwork(LaneNetwork.inputFromDataset(ds));
  }

  /** The plain arrays a LaneNetwork is built from (also what the Web Worker receives). */
  static inputFromDataset(ds: MobilityDataset): LaneNetworkInput {
    const nE = ds.nEdges;
    const lenM = new Float32Array(nE);
    const lanes = new Uint8Array(nE);
    const laneW = new Float32Array(nE);
    const cap = new Float32Array(nE);
    const hs = new Float32Array(nE);
    const he = new Float32Array(nE);
    const closed = new Uint8Array(nE);
    for (let e = 0; e < nE; e += 1) {
      let shut = 1;
      for (let m = 1; m < 5 && shut; m += 1) if (ds.edgeT0Sec[m * nE + e] < CLOSED_T0_SEC) shut = 0;
      closed[e] = shut;
      lenM[e] = ds.edgeLenKm[e] * 1000;
      lanes[e] = ds.edgeLanes?.[e] || 1;
      laneW[e] = ds.edgeLaneWidthDm?.[e] ? ds.edgeLaneWidthDm[e] / 10 : 3.0;
      const c = ds.edgeCapacity?.[e];
      cap[e] = c && c > 0 ? c / lanes[e] : 1200;
      const p0 = ds.geomOffs[e];
      const p1 = ds.geomOffs[e + 1];
      const s = ds.edgeSrc[e];
      const d = ds.edgeDst[e];
      const lat0 = ds.nodeLat[s];
      const kx = Math.cos((lat0 * Math.PI) / 180);
      const head = (x0: number, y0: number, x1: number, y1: number) => Math.atan2(y1 - y0, (x1 - x0) * kx);
      if (p1 - p0 >= 2) {
        const g = ds.geomCoords;
        hs[e] = head(g[p0 * 2], g[p0 * 2 + 1], g[(p0 + 1) * 2], g[(p0 + 1) * 2 + 1]);
        he[e] = head(g[(p1 - 2) * 2], g[(p1 - 2) * 2 + 1], g[(p1 - 1) * 2], g[(p1 - 1) * 2 + 1]);
      } else {
        hs[e] = he[e] = head(ds.nodeLon[s], ds.nodeLat[s], ds.nodeLon[d], ds.nodeLat[d]);
      }
    }
    return {
      nodeControl: ds.nodeControl,
      edgeRule: ds.edgeRule,
      turnBans: ds.turnBans,
      nNodes: ds.nNodes,
      edgeSrc: ds.edgeSrc.slice(),
      edgeDst: ds.edgeDst.slice(),
      lenM,
      lanes,
      laneWidthM: laneW,
      capPerLane: cap,
      headStart: hs,
      headEnd: he,
      closed,
    };
  }
}
