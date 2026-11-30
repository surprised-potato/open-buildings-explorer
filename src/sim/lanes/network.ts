/**
 * Lane geometry for the lane-level engine: per directed edge the lane count, lane width, length, start and
 * end headings, whether the edge has an opposing twin (two-way road), capacity per lane, and junction
 * priority. Built from a MobilityDataset (BMOB v3 lane block) or from plain arrays in tests.
 *
 * Lane 0 is the kerb lane (rightmost; the Philippines drives on the right). Lateral position `lat` is metres
 * from the kerb to the vehicle centre, so lane l has its centre at (l + 0.5) * laneW.
 */
import type { MobilityDataset } from '../../utils/mobilityTypes';

/** Reference lane capacity (pcu/h/lane) the default car-following parameters reproduce (HCM base 1,900). */
export const BASE_LANE_CAPACITY = 1900;

export const TURN_STRAIGHT = 0;
export const TURN_RIGHT = 1;
export const TURN_LEFT = 2;
export const TURN_U = 3;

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
}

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

    const pair = new Set<number>();
    for (let e = 0; e < nE; e += 1) pair.add(this.src[e] * 65536 * 4 + this.dst[e]);
    this.oneWay = new Uint8Array(nE);
    for (let e = 0; e < nE; e += 1) this.oneWay[e] = pair.has(this.dst[e] * 65536 * 4 + this.src[e]) ? 0 : 1;

    // Junctions and priority (the same rule the queue model uses: an approach is major when its capacity
    // is close to the node's largest).
    const nN = Math.max(1, inp.nNodes);
    this.nodeInDegree = new Uint8Array(nN);
    const nodeMaxCap = new Float32Array(nN);
    const nodeMinCap = new Float32Array(nN).fill(Infinity);
    const capOf = (e: number) => this.lanes[e] * (BASE_LANE_CAPACITY / this.tFactor[e]);
    for (let e = 0; e < nE; e += 1) {
      const d = this.dst[e];
      if (d >= nN) continue;
      if (this.nodeInDegree[d] < 255) this.nodeInDegree[d] += 1;
      const c = capOf(e);
      if (c > nodeMaxCap[d]) nodeMaxCap[d] = c;
      if (c < nodeMinCap[d]) nodeMinCap[d] = c;
    }
    this.isMajor = new Uint8Array(nE);
    this.allMajorAtEnd = new Uint8Array(nE);
    for (let e = 0; e < nE; e += 1) {
      const d = this.dst[e];
      this.isMajor[e] = capOf(e) >= 0.85 * nodeMaxCap[d] ? 1 : 0;
      this.allMajorAtEnd[e] = nodeMinCap[d] >= 0.85 * nodeMaxCap[d] ? 1 : 0;
    }
  }

  /** Turn from edge a into edge b (right-hand traffic: a right turn is clockwise). */
  turn(a: number, b: number): number {
    let d = this.headStart[b] - this.headEnd[a];
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    if (this.dst[b] === this.src[a] || Math.abs(d) > 2.6) return TURN_U;
    if (d < -0.55) return TURN_RIGHT;
    if (d > 0.55) return TURN_LEFT;
    return TURN_STRAIGHT;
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
    for (let e = 0; e < nE; e += 1) {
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
      nNodes: ds.nNodes,
      edgeSrc: ds.edgeSrc.slice(),
      edgeDst: ds.edgeDst.slice(),
      lenM,
      lanes,
      laneWidthM: laneW,
      capPerLane: cap,
      headStart: hs,
      headEnd: he,
    };
  }
}
