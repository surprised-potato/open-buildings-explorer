/**
 * Lane-level microsimulation of motorised traffic.
 *
 *  Car-following   IDM (Treiber, Hennecke & Helbing 2000) per vehicle, against the nearest vehicle ahead whose
 *                  lateral band overlaps its own, on this edge or up to three edges down its route.
 *  Lane changes    MOBIL (Kesting, Treiber & Helbing 2007) for cars, tricycles and jeepneys: discretionary
 *                  changes for speed, mandatory changes into the lanes that make the next turn (urgency grows
 *                  as the junction nears), a kerb bias for tricycles and jeepneys.
 *  Motorcycles     continuous lateral position (sublane model in the style of SUMO SL2015): every half second
 *                  a motorcycle picks the lateral position with the best acceleration, so it filters between
 *                  and beside cars when there is room.
 *  Junctions       signal stop lines (red always, amber when the vehicle can stop comfortably); give-way on
 *                  minor approaches by gap acceptance (HCM critical gaps, shortened after a long wait), only to
 *                  vehicles whose movement crosses or merges with its own; left and U-turns on green or from
 *                  the main road give way to oncoming traffic the same way;
 *                  lane connections by turn angle (right turns from the kerb lane, left from the inner lane).
 *  Jeepneys        board and alight anywhere along the way (the Philippine "para" practice): kerbside stops
 *                  with exponential spacing (mean 500 m), 5-25 s dwell blocking the kerb lane.
 *  Insertion       a new trip enters its first edge only when the lane it starts in has room at the entry;
 *                  until then it waits off the road (as SUMO and MATSim do), so a gateway or a busy street
 *                  that cannot take more traffic builds its queue outside the network, not on top of it.
 *  Sampling        when each simulated vehicle stands for k real ones, its effective length and time headway
 *                  scale with k, so lanes store and discharge the real number of vehicles (the storage and flow
 *                  capacity scaling of sampled microsimulation, as in MATSim).
 *
 * Structure of arrays, no allocation per step, no DOM access: the engine can run in a Web Worker as is.
 */
import { SIGNAL_AMBER, SIGNAL_GREEN, SIGNAL_RED } from '../../utils/junctionSignals';
import { LaneNetwork, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_U } from './network';
import { mulberry32 } from '../../utils/rng';

export interface LaneModeParams {
  /** Maximum acceleration and comfortable deceleration, m/s2. */
  a: number;
  b: number;
  /** Desired time headway, s, and standstill gap, m (at the base lane capacity). */
  T: number;
  s0: number;
  /** Vehicle length and width, m. */
  L: number;
  W: number;
  sublane: boolean;
  /** MOBIL politeness, threshold (m/s2) and safe deceleration limit for the new follower (m/s2). */
  p: number;
  th: number;
  bSafe: number;
  /** Lateral speed when changing lanes, m/s. */
  latSpeed: number;
  /** Preference (m/s2) for the kerb lane. */
  kerbBias: number;
  /** Critical gap when giving way from a minor approach, s. */
  tc: number;
}

/** Mode order: walk, motorcycle, tricycle, car, puv (the simulation's mode blocks). Walk is not simulated here. */
export const LANE_MODE_PARAMS: readonly LaneModeParams[] = [
  { a: 1, b: 1, T: 1, s0: 0.5, L: 0.5, W: 0.5, sublane: true, p: 0, th: 0, bSafe: 1, latSpeed: 1, kerbBias: 0, tc: 1 },
  { a: 2.2, b: 3.0, T: 0.9, s0: 1.0, L: 2.0, W: 0.8, sublane: true, p: 0.1, th: 0.1, bSafe: 4.0, latSpeed: 1.2, kerbBias: 0, tc: 3.0 },
  { a: 1.0, b: 2.5, T: 1.3, s0: 1.5, L: 2.8, W: 1.4, sublane: false, p: 0.3, th: 0.2, bSafe: 3.0, latSpeed: 0.8, kerbBias: 0.4, tc: 4.0 },
  { a: 1.6, b: 3.0, T: 1.1, s0: 2.0, L: 4.5, W: 1.8, sublane: false, p: 0.3, th: 0.15, bSafe: 3.5, latSpeed: 1.0, kerbBias: 0.05, tc: 4.5 },
  { a: 1.1, b: 2.5, T: 1.4, s0: 2.0, L: 6.5, W: 2.1, sublane: false, p: 0.3, th: 0.2, bSafe: 3.0, latSpeed: 0.8, kerbBias: 0.6, tc: 5.0 },
];
export const MODE_PUV = 4;

const STOP_SETBACK_M = 1.5;
const LOOKAHEAD_M = 160;
const LAT_MARGIN_M = 0.15;
const MAX_DECEL = 9;
const SCAN_SAME = 24;
const SCAN_NEXT = 12;
const SCAN_QUICK = 10;
const PUV_STOP_MEAN_M = 500;
const PUV_STOP_MIN_M = 100;
const PUV_DWELL_MIN_S = 5;
const PUV_DWELL_MAX_S = 25;
const GIVE_WAY_ZONE_M = 40;
const STOP_SIGN_HOLD_S = 2;
const LANE_STOP_LINE_ZONE_M = 5;
const MERGE_ZONE_M = 60;
const MERGE_RELAX = 0.5;
const PASS_OVER_CENTRE_M = 1.2;
const DWELL_PULL_OVER_M = 0.6;
const LANE_MISMATCH_HOLD_M = 12;
const LANE_MISMATCH_PATIENCE_S = 8;
const LANE_MISMATCH_MIN_EDGE_M = 40;
const FORCED_MERGE_WAIT_S = 20;
const FORCED_MERGE_GAP_S = 2.0;
const COOPERATE_ZONE_M = 80;
const GIVE_WAY_PATIENCE_S = 10;
const DEADLOCK_WAIT_S = 60;
/** Vehicles per approach whose arrival a give-way decision looks at (one per lane on most roads). */
const LEAD_K = 3;
/** Critical gap of a permitted left or U-turn as a share of the mode's minor-road gap. */
const LEFT_GAP_SHARE = 0.85;
const SQUEEZE_S = 4;
const MAX_SUBSTEP_S = 0.5;
const EDGE_SPEED_TAU_S = 30;
const EDGE_RELAX_TAU_S = 120;

export interface SignalView {
  enabled: boolean;
  /** Aspect per edge (SIGNAL_GREEN / AMBER / RED) and the junction controlling it (-1 none). */
  state: Uint8Array;
  junction: Int32Array;
}

export interface LaneStepHooks {
  /** Called before every substep (advance signal clocks). The queue array holds PCU waiting per edge. */
  beforeSubstep?: (dt: number, edgeQueuePcu: Float32Array) => void;
  /** A vehicle reached the end of its route. The callee may place a new trip into the slot right away. */
  onFinish?: (slot: number) => void;
}

export class LaneEngine {
  readonly net: LaneNetwork;
  readonly capacity: number;
  /** Desired speed per mode and edge, m/s: v0[mode * nEdges + edge]. */
  readonly v0: Float32Array;
  readonly pcu: Float32Array;
  /** Real vehicles each simulated vehicle stands for (0.5 - 25). */
  scale = 1;
  /** Motorcycles use the continuous lateral (sublane) model; false keeps them in lanes like cars. */
  sublane = true;

  readonly active: Uint8Array;
  readonly mode: Uint8Array;
  readonly cursor: Int32Array;
  readonly s: Float32Array;
  readonly v: Float32Array;
  readonly acc: Float32Array;
  readonly lane: Uint8Array;
  readonly lat: Float32Array;
  readonly latTarget: Float32Array;
  readonly dwell: Float32Array;
  readonly toStop: Float32Array;
  readonly wait: Float32Array;
  readonly drv: Float32Array;
  readonly lcTimer: Float32Array;
  readonly squeeze: Float32Array;
  /** 1 while held at a red / amber stop line (for colouring and signal queues). */
  readonly atSignal: Uint8Array;
  /** 1 once a vehicle has accepted a gap at a give-way line (cleared on the next edge). */
  readonly committed: Uint8Array;
  /** Seconds left of a nudge to pass a jeepney stopped at the kerb (then back to the lane centre). */
  readonly passing: Float32Array;
  /** Lane centre a vehicle needs but cannot yet reach (NaN none): followers there hold back to let it in. */
  readonly wantLat: Float32Array;
  readonly routes: Array<ArrayLike<number> | null>;
  /** 1 while a new trip waits to enter its first edge (not on the road yet; `active` is 0). */
  readonly pending: Uint8Array;
  private pendingList: number[] = [];
  /** 1 for a vehicle that entered in this substep: it holds still until the next one (not yet in the edge order). */
  private readonly fresh: Uint8Array;
  /** Trips waiting to enter the network (after the last substep). */
  waitingToEnter = 0;

  private readonly edgeStart: Int32Array;
  private readonly edgeFill: Int32Array;
  private readonly order: Int32Array;
  private readonly orderPos: Int32Array;
  /** Per approach: the arrival time (s) and next edge of its first LEAD_K moving vehicles (give-way input). */
  private readonly leadTta: Float32Array;
  private readonly leadNext: Int32Array;
  private readonly leadN: Uint8Array;
  private readonly leadEdges: Int32Array;
  private nLead = 0;
  private limit = 0;
  readonly edgeQueuePcu: Float32Array;
  /** Smoothed speed / desired speed of the vehicles on each edge (1 = free flow). */
  readonly edgeSpeedRatio: Float32Array;
  private readonly edgeRatioSum: Float32Array;
  private readonly edgeRatioCnt: Uint16Array;
  private readonly rng: () => number;

  laneChanges = 0;
  releases = 0;
  /** Vehicles that crossed each edge's downstream end since the counter was reset (tests and reports). */
  readonly edgeExits: Uint32Array;

  constructor(net: LaneNetwork, capacity: number, v0: Float32Array, pcu: ArrayLike<number>, seed = 0x51a7e) {
    this.net = net;
    this.capacity = capacity;
    this.v0 = v0;
    this.pcu = Float32Array.from(pcu);
    this.active = new Uint8Array(capacity);
    this.mode = new Uint8Array(capacity);
    this.cursor = new Int32Array(capacity);
    this.s = new Float32Array(capacity);
    this.v = new Float32Array(capacity);
    this.acc = new Float32Array(capacity);
    this.lane = new Uint8Array(capacity);
    this.lat = new Float32Array(capacity);
    this.latTarget = new Float32Array(capacity);
    this.dwell = new Float32Array(capacity);
    this.toStop = new Float32Array(capacity);
    this.wait = new Float32Array(capacity);
    this.drv = new Float32Array(capacity).fill(1);
    this.lcTimer = new Float32Array(capacity);
    this.squeeze = new Float32Array(capacity);
    this.atSignal = new Uint8Array(capacity);
    this.committed = new Uint8Array(capacity);
    this.passing = new Float32Array(capacity);
    this.wantLat = new Float32Array(capacity).fill(NaN);
    this.routes = new Array(capacity).fill(null);
    this.pending = new Uint8Array(capacity);
    this.fresh = new Uint8Array(capacity);
    const nE = net.nEdges;
    this.edgeStart = new Int32Array(nE + 1);
    this.edgeFill = new Int32Array(nE);
    this.order = new Int32Array(capacity);
    this.orderPos = new Int32Array(capacity);
    this.leadTta = new Float32Array(nE * LEAD_K);
    this.leadNext = new Int32Array(nE * LEAD_K);
    this.leadN = new Uint8Array(nE);
    this.leadEdges = new Int32Array(nE);
    this.edgeQueuePcu = new Float32Array(nE);
    this.edgeSpeedRatio = new Float32Array(nE).fill(1);
    this.edgeRatioSum = new Float32Array(nE);
    this.edgeRatioCnt = new Uint16Array(nE);
    this.edgeExits = new Uint32Array(nE);
    this.rng = mulberry32(seed);
  }

  // ---------------------------------------------------------------- placement

  /**
   * Put a vehicle on its route at (cursor, s metres along that edge) with speed v. With `insert` (a new trip at
   * the start of its route) it waits off the road until its lane has room at the entry of the first edge.
   */
  place(slot: number, mode: number, route: ArrayLike<number>, cursor: number, s: number, v = 0, insert = false): void {
    const net = this.net;
    const c = Math.max(0, Math.min(route.length - 1, cursor));
    const e = route[c];
    this.active[slot] = 1;
    this.mode[slot] = mode;
    this.routes[slot] = route;
    this.cursor[slot] = c;
    this.s[slot] = Math.max(0, Math.min(net.lenM[e] - 0.01, s));
    this.v[slot] = Math.max(0, v);
    this.acc[slot] = 0;
    this.dwell[slot] = 0;
    this.wait[slot] = 0;
    this.squeeze[slot] = 0;
    this.atSignal[slot] = 0;
    this.committed[slot] = 0;
    this.passing[slot] = 0;
    this.wantLat[slot] = NaN;
    this.drv[slot] = 0.9 + 0.2 * this.rng();
    this.lcTimer[slot] = this.rng();
    this.toStop[slot] = mode === MODE_PUV ? this.nextStopGap() * this.rng() : Infinity;
    const P = LANE_MODE_PARAMS[mode];
    const n = net.lanes[e];
    if (P.sublane && this.sublane) {
      const lo = 0.5 * P.W + 0.1;
      const hi = net.widthM[e] - 0.5 * P.W - 0.1;
      const lt = hi > lo ? lo + (hi - lo) * this.rng() : 0.5 * net.widthM[e];
      this.lat[slot] = lt;
      this.latTarget[slot] = lt;
      this.lane[slot] = Math.min(n - 1, Math.floor(lt / net.laneW[e]));
    } else {
      let ln = Math.floor(this.rng() * n);
      if (c + 1 < route.length) {
        const t = net.turn(e, route[c + 1]);
        for (let k = 0; k < n && !net.laneAllowed(e, ln, t); k += 1) ln = (ln + 1) % n;
      }
      if (P.kerbBias >= 0.4 && this.rng() < 0.7) ln = 0;
      this.lane[slot] = ln;
      this.lat[slot] = net.laneCentre(e, ln);
      this.latTarget[slot] = this.lat[slot];
    }
    this.fresh[slot] = 0;
    if (insert && c === 0) {
      this.active[slot] = 0;
      this.s[slot] = 0;
      this.v[slot] = 0;
      if (!this.pending[slot]) this.pendingList.push(slot);
      this.pending[slot] = 1;
    } else {
      this.pending[slot] = 0;
    }
  }

  remove(slot: number): void {
    this.active[slot] = 0;
    this.pending[slot] = 0;
    this.routes[slot] = null;
  }

  /**
   * Let waiting trips onto their first edge where the entry has room: the nearest vehicle in the lane (or, for a
   * motorcycle, at its lateral position) must be far enough ahead to fit the newcomer and its standstill gap.
   * Uses this substep's edge order, so it runs right after bucket(); a vehicle that enters holds still until the
   * next substep. At most one vehicle enters each lane of an edge per substep.
   */
  private insertPending(limit: number): void {
    const list = this.pendingList;
    if (!list.length) {
      this.waitingToEnter = 0;
      return;
    }
    const net = this.net;
    const taken = new Set<number>();
    let w = 0;
    for (let k = 0; k < list.length; k += 1) {
      const i = list[k];
      if (!this.pending[i] || i >= this.capacity || !this.routes[i]) {
        this.pending[i] = 0;
        continue;
      }
      if (i >= limit) {
        list[w++] = i;
        continue;
      }
      const e = this.routes[i]![this.cursor[i]];
      const P = LANE_MODE_PARAMS[this.mode[i]];
      const lw = net.laneW[e];
      const nl = net.lanes[e];
      const need = this.leff(i) + P.s0 + 1;
      // the lane it was given first, then the others (cars change lanes later if they need to)
      let entered = false;
      for (let t = 0; t < nl && !entered; t += 1) {
        const ln = (this.lane[i] + t) % nl;
        const key = e * 8 + ln;
        if (taken.has(key)) continue;
        const lat = this.isSub(i) && t === 0 ? this.lat[i] : net.laneCentre(e, ln);
        let room = net.lenM[e];
        let vTail = Infinity;
        const start = this.edgeStart[e];
        for (let q = start + this.edgeFill[e] - 1, steps = 0; q >= start && steps < SCAN_SAME; q -= 1, steps += 1) {
          const j = this.order[q];
          if (this.overlaps(lat, P.W, j)) {
            room = this.s[j] - this.leff(j);
            vTail = this.v[j];
            break;
          }
        }
        // enter moving (a vehicle arriving at a gateway or pulling out behind moving traffic) when the gap
        // allows that speed at the mode's time headway; otherwise from a standstill if it fits
        // allows that speed at the mode's time headway. Behind moving traffic it waits for such a gap; it starts
        // from a standstill only behind a queue that is itself (nearly) stopped.
        const vFlow = Math.min(this.desired(i, e), vTail);
        const tGap = P.T * this.scale * net.tFactor[e];
        const vIns = Math.max(0, Math.min(vFlow, (room - this.leff(i) - P.s0) / tGap));
        if (room < need || (vTail > 2 && vIns < 0.7 * vFlow)) continue;
        taken.add(key);
        this.lane[i] = Math.min(nl - 1, Math.floor(lat / lw));
        this.lat[i] = this.latTarget[i] = lat;
        this.s[i] = 0;
        this.v[i] = vIns;
        this.acc[i] = 0;
        this.active[i] = 1;
        this.pending[i] = 0;
        this.fresh[i] = 1;
        entered = true;
      }
      if (!entered) list[w++] = i;
    }
    list.length = w;
    this.waitingToEnter = w;
  }

  private nextStopGap(): number {
    return PUV_STOP_MIN_M - PUV_STOP_MEAN_M * Math.log(Math.max(1e-9, this.rng()));
  }

  /** Current edge of a vehicle (or -1). */
  edgeOf(slot: number): number {
    const r = this.routes[slot];
    return this.active[slot] && r ? r[this.cursor[slot]] : -1;
  }

  /** Offset of the vehicle's centre to the right of the drawn road line, m. */
  offsetFromLine(slot: number): number {
    const e = this.edgeOf(slot);
    return e < 0 ? 0 : this.net.offsetFromLine(e, this.lat[slot]);
  }

  /** Travel-time multiplier on an edge (1 = free flow), for routing and colouring. */
  edgeMult(e: number): number {
    const r = this.edgeSpeedRatio[e];
    return r >= 1 ? 1 : Math.min(8, 1 / Math.max(0.125, r));
  }

  private isSub(i: number): boolean {
    return this.sublane && LANE_MODE_PARAMS[this.mode[i]].sublane;
  }

  private desired(i: number, e: number): number {
    return Math.max(1, this.v0[this.mode[i] * this.net.nEdges + e] * this.drv[i]);
  }

  /** Effective length (real vehicles in a sampled platoon) and time headway. */
  private leff(i: number): number {
    const P = LANE_MODE_PARAMS[this.mode[i]];
    // k vehicles nose to tail at the standstill gap; below k = 1 (fewer real vehicles than simulated ones) the
    // vehicle keeps at least half its length so it still looks and queues like a vehicle
    return Math.max(0.5 * P.L, this.scale * P.L + (this.scale - 1) * P.s0);
  }

  /** IDM acceleration; `relax` < 1 shortens the time gap and standstill gap (zipper merging accepts short gaps). */
  private idm(i: number, e: number, v: number, gap: number, dv: number, relax = 1): number {
    const P = LANE_MODE_PARAMS[this.mode[i]];
    const v0 = this.desired(i, e);
    const T = P.T * this.scale * this.net.tFactor[e] * relax;
    const r = v / v0;
    const free = 1 - r * r * r * r;
    if (gap === Infinity) return P.a * free;
    if (gap <= 0.05) return -MAX_DECEL;
    const sStar = P.s0 * relax + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(P.a * P.b)));
    const q = sStar / gap;
    return Math.max(-MAX_DECEL, P.a * (free - q * q));
  }

  // ---------------------------------------------------------------- neighbours

  /** Lateral overlap with vehicle j, which occupies both its current position and the one it is moving to. */
  private overlaps(latA: number, wA: number, j: number): boolean {
    const half = 0.5 * (wA + LANE_MODE_PARAMS[this.mode[j]].W) + LAT_MARGIN_M;
    return Math.abs(latA - this.lat[j]) < half || Math.abs(latA - this.latTarget[j]) < half;
  }

  /** Lateral position on edge `to` after leaving `from` at `lat` (lane `ln`) with turn t; writes lane to tmpLane. */
  private tmpLane = 0;
  private entryLat(i: number, from: number, to: number, lat: number, ln: number): number {
    const net = this.net;
    const t = net.turn(from, to);
    const P = LANE_MODE_PARAMS[this.mode[i]];
    if (this.isSub(i)) {
      const lo = 0.5 * P.W + 0.1;
      const hi = Math.max(lo, net.widthM[to] - 0.5 * P.W - 0.1);
      let lt = lat;
      if (t === TURN_RIGHT) lt = Math.min(lat, net.laneW[to] * 0.6);
      else if (t === TURN_LEFT || t === TURN_U) lt = Math.max(lat, net.widthM[to] - net.laneW[to] * 0.6);
      lt = Math.max(lo, Math.min(hi, lt));
      this.tmpLane = Math.min(net.lanes[to] - 1, Math.floor(lt / net.laneW[to]));
      return lt;
    }
    const nl = net.entryLane(from, to, ln, t);
    this.tmpLane = nl;
    return net.laneCentre(to, nl);
  }

  private leaderGap = Infinity;
  private leaderV = 0;
  private leaderIdx = -1;

  /** Nearest vehicle ahead of i on its own edge overlapping lateral position `lat`. */
  private sameEdgeLeader(i: number, lat: number, scan = SCAN_SAME): boolean {
    const r = this.routes[i]!;
    const e = r[this.cursor[i]];
    const w = LANE_MODE_PARAMS[this.mode[i]].W;
    const start = this.edgeStart[e];
    const si = this.s[i];
    let steps = 0;
    for (let k = this.orderPos[i] - 1; k >= start && steps < scan; k -= 1, steps += 1) {
      const j = this.order[k];
      const want = this.wantLat[j];
      if (this.overlaps(lat, w, j) || (want === want && Math.abs(lat - want) < 0.5 * (w + LANE_MODE_PARAMS[this.mode[j]].W))) {
        this.leaderGap = this.s[j] - this.leff(j) - si;
        this.leaderV = this.v[j];
        this.leaderIdx = j;
        return true;
      }
    }
    return false;
  }

  /** Nearest vehicle behind i on its own edge overlapping `lat` (MOBIL's new follower). */
  private sameEdgeFollower(i: number, lat: number): number {
    const r = this.routes[i]!;
    const e = r[this.cursor[i]];
    const w = LANE_MODE_PARAMS[this.mode[i]].W;
    const end = this.edgeStart[e] + this.edgeFill[e];
    let steps = 0;
    for (let k = this.orderPos[i] + 1; k < end && steps < SCAN_SAME; k += 1, steps += 1) {
      const j = this.order[k];
      if (this.overlaps(lat, w, j)) return j;
    }
    return -1;
  }

  /**
   * Zipper merge: the nearest vehicle ahead of i on its edge, in another lane, that will enter the same lane
   * of `nxt` (a lane drop, or two lanes turning into one). Vehicles within MERGE_ZONE_M of the end take turns.
   */
  private mergeLeader(i: number, e: number, nxt: number, myLat: number, w: number): number {
    const start = this.edgeStart[e];
    const lenE = this.net.lenM[e];
    for (let k = this.orderPos[i] - 1, steps = 0; k >= start && steps < SCAN_SAME; k -= 1, steps += 1) {
      const q = this.order[k];
      if (lenE - this.s[q] > MERGE_ZONE_M) break;
      const rq = this.routes[q]!;
      const cq = this.cursor[q];
      if (cq + 1 >= rq.length || rq[cq + 1] !== nxt) continue;
      const lq = this.entryLat(q, e, nxt, this.lat[q], this.lane[q]);
      if (Math.abs(lq - myLat) < 0.5 * (w + LANE_MODE_PARAMS[this.mode[q]].W) + LAT_MARGIN_M) return q;
    }
    return -1;
  }

  /** Whether vehicle i must stop at the end of edge e (signal, give-way, lane not yet reached). */
  private mustStop(i: number, e: number, nxt: number, dist: number, first: boolean, sig: SignalView | null): boolean {
    const net = this.net;
    const toLine = dist - STOP_SETBACK_M;
    if (toLine < -0.5) return false;
    if (sig && sig.enabled && sig.junction[e] >= 0) {
      const st = sig.state[e];
      if (st === SIGNAL_RED) return true;
      if (st === SIGNAL_AMBER) {
        const v = this.v[i];
        return toLine > (v * v) / (2 * LANE_MODE_PARAMS[this.mode[i]].b);
      }
      // a permitted left or U-turn on green gives way to oncoming traffic that also has green
      if (dist < GIVE_WAY_ZONE_M && this.turnsAcross(e, nxt)) return this.giveWay(i, e, nxt, toLine, first, LEFT_GAP_SHARE, 2, sig);
      return false;
    }
    const node = net.dst[e];
    if (first && net.stopAtEnd[e] && !this.committed[i] && dist < GIVE_WAY_ZONE_M) {
      // stop sign: hold at the line for a moment, then go (first come, first served)
      if (toLine < LANE_STOP_LINE_ZONE_M && this.wait[i] >= STOP_SIGN_HOLD_S) this.committed[i] = 1;
      else return true;
    }
    if (dist < GIVE_WAY_ZONE_M && net.nodeInDegree[node] >= 2) {
      if (!net.isMajor[e] && !net.allMajorAtEnd[e]) {
        // minor approach: give way to whatever on the main road crosses or joins its path
        if (this.giveWay(i, e, nxt, toLine, first, 1, 1, null)) return true;
      } else if (this.turnsAcross(e, nxt)) {
        // turning left or U from the main road (or where all roads are equal): give way to oncoming traffic
        if (this.giveWay(i, e, nxt, toLine, first, LEFT_GAP_SHARE, 1, null)) return true;
      }
    }
    if (first && !this.isSub(i) && dist < LANE_MISMATCH_HOLD_M && this.wait[i] < LANE_MISMATCH_PATIENCE_S && net.lenM[e] >= LANE_MISMATCH_MIN_EDGE_M) {
      if (!net.laneAllowed(e, this.lane[i], net.turn(e, nxt))) return true;
    }
    return false;
  }

  /** A left or U-turn from e into nxt (crosses the oncoming lanes). */
  private turnsAcross(e: number, nxt: number): boolean {
    const t = this.net.turn(e, nxt);
    return t === TURN_LEFT || t === TURN_U;
  }

  /**
   * Gap acceptance for vehicle i about to make movement e -> nxt: true (wait) while a vehicle on another
   * approach whose movement crosses or merges with it would arrive within the critical gap. `who` picks the
   * approaches that have right of way over it: 1 = the major ones, 2 = those with a green signal.
   */
  private giveWay(i: number, e: number, nxt: number, toLine: number, first: boolean, share: number, who: number, sig: SignalView | null): boolean {
    if (first && this.committed[i]) return false;
    const net = this.net;
    const P = LANE_MODE_PARAMS[this.mode[i]];
    const w = this.wait[i];
    const tc = (w > FORCED_MERGE_WAIT_S ? FORCED_MERGE_GAP_S : w > GIVE_WAY_PATIENCE_S ? 0.5 * P.tc : P.tc) * share;
    // a moving vehicle needs the lag to cover the critical gap after it reaches the line; one waiting at the
    // line (IDM holds it s0 short of it) needs just the critical gap
    const tMe = this.v[i] > 2 ? Math.max(0, toLine) / this.v[i] : 0;
    const lim = tc + tMe;
    const node = net.dst[e];
    for (let k = net.inOffs[node]; k < net.inOffs[node + 1]; k += 1) {
      const f = net.inEdges[k];
      if (f === e) continue;
      const n = this.leadN[f];
      if (n === 0) continue;
      if (who === 1 ? !net.isMajor[f] : !(sig && sig.junction[f] >= 0 && sig.state[f] === SIGNAL_GREEN)) continue;
      for (let q = 0; q < n; q += 1) {
        if (this.leadTta[f * LEAD_K + q] >= lim) break;
        if (net.conflicts(e, nxt, f, this.leadNext[f * LEAD_K + q])) return true;
      }
    }
    if (first && toLine < P.s0 + 1.5) this.committed[i] = 1;
    return false;
  }

  /**
   * IDM acceleration of vehicle i if it were at lateral position `lat` in lane `ln`: the binding constraint
   * among the leader on its edge, vehicles on the next edges of its route, stop lines and a jeepney stop.
   */
  private accAt(i: number, lat: number, ln: number, sig: SignalView | null, markSignal: boolean): number {
    const net = this.net;
    const r = this.routes[i]!;
    const c = this.cursor[i];
    let e = r[c];
    const v = this.v[i];
    let best = this.idm(i, e, v, Infinity, 0);
    if (markSignal) this.atSignal[i] = 0;

    if (this.sameEdgeLeader(i, lat)) {
      const j = this.leaderIdx;
      if (markSignal && this.dwell[j] > 0 && !this.isSub(i) && this.leaderGap < 30) this.tryPass(i, e, j);
      best = Math.min(best, this.idm(i, e, v, this.leaderGap, v - this.leaderV));
    } else if (this.squeeze[i] <= 0) {
      let dist = net.lenM[e] - this.s[i];
      let laneL = ln;
      let latL = lat;
      for (let j = 0; j < 3; j += 1) {
        if (c + j + 1 >= r.length) break;
        const nxt = r[c + j + 1];
        if (this.mustStop(i, e, nxt, dist, j === 0, sig)) {
          best = Math.min(best, this.idm(i, e, v, Math.max(0.06, dist - STOP_SETBACK_M), v));
          if (markSignal && sig && sig.enabled && sig.junction[e] >= 0 && j === 0) this.atSignal[i] = 1;
          break;
        }
        latL = this.entryLat(i, e, nxt, latL, laneL);
        laneL = this.tmpLane;
        const w = LANE_MODE_PARAMS[this.mode[i]].W;
        if (j === 0 && dist < MERGE_ZONE_M) {
          const m = this.mergeLeader(i, e, nxt, latL, w);
          if (m >= 0) {
            const g = this.s[m] - this.leff(m) - this.s[i];
            best = Math.min(best, this.idm(i, e, v, Math.max(0.5 * LANE_MODE_PARAMS[this.mode[i]].s0, g), v - this.v[m], MERGE_RELAX));
          }
        }
        const n = this.edgeFill[nxt];
        const end = this.edgeStart[nxt] + n;
        let found = -1;
        for (let k = end - 1, steps = 0; k >= this.edgeStart[nxt] && steps < SCAN_NEXT; k -= 1, steps += 1) {
          const q = this.order[k];
          if (q !== i && this.overlaps(latL, w, q)) {
            found = q;
            break;
          }
        }
        if (found >= 0) {
          const gap = dist + this.s[found] - this.leff(found);
          best = Math.min(best, this.idm(i, e, v, gap, v - this.v[found]));
          break;
        }
        dist += net.lenM[nxt];
        e = nxt;
        if (dist > LOOKAHEAD_M) break;
      }
    }

    // Jeepney stop ahead, in the kerb lane
    if (this.mode[i] === MODE_PUV && ln === 0 && this.toStop[i] < LOOKAHEAD_M) {
      best = Math.min(best, this.idm(i, r[c], v, Math.max(0.06, this.toStop[i]), v));
    }
    return best;
  }

  /**
   * Edge past a jeepney stopped at the kerb: shift away from the kerb just enough to clear it, crossing the
   * centre line by up to PASS_OVER_CENTRE_M on a two-way road (what drivers do on Philippine streets).
   */
  private tryPass(i: number, e: number, j: number): void {
    const net = this.net;
    const Wi = LANE_MODE_PARAMS[this.mode[i]].W;
    const need = this.lat[j] + 0.5 * (Wi + LANE_MODE_PARAMS[this.mode[j]].W) + LAT_MARGIN_M + 0.05;
    const maxLat = net.widthM[e] - 0.5 * Wi + (net.oneWay[e] ? 0 : PASS_OVER_CENTRE_M);
    if (need > maxLat || need - this.lat[i] > 1.8) return;
    const saved = this.leaderIdx;
    const blocked = this.sameEdgeLeader(i, need) && this.leaderIdx !== saved && this.leaderGap < 3;
    this.leaderIdx = saved;
    if (blocked) return;
    this.latTarget[i] = need;
    this.passing[i] = 6;
  }

  // ---------------------------------------------------------------- lane changes

  /**
   * Acceleration at a lateral position from the leader on this edge alone (no lookahead): enough to rank lane
   * or sublane options, at a fraction of accAt's cost. Without a leader on this edge it falls back to the
   * vehicle's full acceleration, which is the same in every lane.
   */
  private quickAcc(i: number, lat: number): number {
    const e = this.routes[i]![this.cursor[i]];
    if (this.sameEdgeLeader(i, lat, SCAN_QUICK)) return Math.min(this.acc[i] + 3, this.idm(i, e, this.v[i], this.leaderGap, this.v[i] - this.leaderV));
    return Math.max(this.acc[i], this.idm(i, e, this.v[i], Infinity, 0) * 0.5);
  }

  /** Lane `lane` of e makes turn t into nxt and, going straight on, does not end (a lane drop ends the inner lanes). */
  private laneLeads(e: number, nxt: number, lane: number, t: number): boolean {
    if (!this.net.laneAllowed(e, lane, t)) return false;
    return t !== TURN_STRAIGHT || lane < this.net.lanes[nxt];
  }

  private decideLane(i: number, sig: SignalView | null): void {
    const net = this.net;
    const r = this.routes[i]!;
    const c = this.cursor[i];
    const e = r[c];
    const P = LANE_MODE_PARAMS[this.mode[i]];
    const n = net.lanes[e];
    const dist = net.lenM[e] - this.s[i];
    const hasNext = c + 1 < r.length;
    const t = hasNext ? net.turn(e, r[c + 1]) : 0;

    // A vehicle at or near its desired speed with no lane to reach keeps its lane: skip the search.
    const free = this.acc[i] > 0.5 * P.a || this.v[i] > 0.9 * this.desired(i, e);
    const turnSoon = hasNext && dist < 250 && t !== TURN_STRAIGHT;
    const dropSoon = hasNext && dist < 250 && t === TURN_STRAIGHT && net.lanes[r[c + 1]] < net.lanes[e];
    const kerbWanted = this.mode[i] === MODE_PUV ? this.toStop[i] < 150 && this.lane[i] !== 0 : P.kerbBias >= 0.4 && this.lane[i] !== 0;
    if (free && !turnSoon && !dropSoon && !kerbWanted) return;

    if (this.isSub(i)) {
      const W = net.widthM[e];
      const lo = 0.5 * P.W + 0.1;
      const hi = W - 0.5 * P.W - 0.1;
      if (hi <= lo) {
        this.latTarget[i] = 0.5 * W;
        return;
      }
      let bestLat = this.latTarget[i];
      let bestScore = -Infinity;
      const near = hasNext && dist < 60 ? 1.5 * (1 - dist / 60) : 0;
      const nCand = 5 + (n - 1) + 2;
      for (let k = 0; k < nCand; k += 1) {
        let target: number;
        if (k < 5) target = this.lat[i] + (k === 0 ? 0 : (k % 2 === 1 ? -1 : 1) * 0.7 * Math.ceil(k / 2));
        else if (k < 5 + n - 1) target = (k - 4) * net.laneW[e]; // lane line: between cars
        else target = k === 5 + n - 1 ? lo : hi; // beside the kerb or the centre line
        if (Math.abs(target - this.lat[i]) > 2.5) continue; // one decision moves at most a lane or so
        const lt = Math.max(lo, Math.min(hi, target));
        const off = lt - this.lat[i];
        if (k > 0 && Math.abs(lt - this.lat[i]) < 0.05) continue;
        if (k > 0) {
          const f = this.sameEdgeFollower(i, lt);
          if (f >= 0 && this.s[i] - this.leff(i) - this.s[f] < 0.3) continue;
        }
        let score = this.quickAcc(i, lt) - 0.05 * Math.abs(off);
        if (near > 0) {
          if (t === TURN_RIGHT && lt > net.laneW[e]) score -= near;
          if ((t === TURN_LEFT || t === TURN_U) && lt < W - net.laneW[e]) score -= near;
        }
        if (score > bestScore + 1e-6) {
          bestScore = score;
          bestLat = lt;
        }
      }
      this.latTarget[i] = bestLat;
      this.lane[i] = Math.min(n - 1, Math.floor(bestLat / net.laneW[e]));
      return;
    }

    this.wantLat[i] = NaN;
    if (n <= 1 || this.passing[i] > 0) return;
    const cur = this.lane[i];
    if (Math.abs(this.lat[i] - net.laneCentre(e, cur)) > 0.3) return; // still moving across
    const nxt = hasNext ? r[c + 1] : -1;
    const okHere = !hasNext || this.laneLeads(e, nxt, cur, t);
    const urgency = okHere || dist > 250 ? 0 : 1 + 3 * Math.max(0, 1 - dist / 150);
    const needDir = okHere ? 0 : t === TURN_RIGHT || (t === TURN_STRAIGHT && cur >= net.lanes[nxt]) ? -1 : 1;
    const kerbPull = this.mode[i] === MODE_PUV && this.toStop[i] < 150 ? 1.5 : P.kerbBias;
    let choice = -1;
    let bestGain = P.th;
    for (let d = -1; d <= 1; d += 2) {
      const cand = cur + d;
      if (cand < 0 || cand >= n) continue;
      if (hasNext && okHere && !this.laneLeads(e, nxt, cand, t) && dist < 100) continue;
      const lt = net.laneCentre(e, cand);
      if (this.sameEdgeLeader(i, lt) && this.leaderGap < P.s0 + 0.5 * this.v[i]) continue; // no room ahead
      const aNew = urgency > 0 ? this.accAt(i, lt, cand, sig, false) : this.quickAcc(i, lt);
      const aCur = urgency > 0 ? this.acc[i] : this.quickAcc(i, this.lat[i]);
      const f = this.sameEdgeFollower(i, lt);
      let followerTerm = 0;
      if (f >= 0) {
        const gapF = this.s[i] - this.leff(i) - this.s[f];
        if (gapF < 0.5) continue;
        const ef = this.routes[f]![this.cursor[f]];
        const aF = this.idm(f, ef, this.v[f], gapF, this.v[f] - this.v[i]);
        if (aF < -P.bSafe * (urgency > 0 ? 1.5 : 1)) continue;
        followerTerm = aF - this.acc[f];
      }
      let gain = aNew - aCur + P.p * followerTerm;
      if (needDir !== 0) gain += d === needDir ? urgency : -urgency;
      gain += d < 0 ? kerbPull : -kerbPull;
      if (gain > bestGain) {
        bestGain = gain;
        choice = cand;
      }
    }
    if (choice >= 0) {
      this.lane[i] = choice;
      this.latTarget[i] = net.laneCentre(e, choice);
      this.laneChanges += 1;
    } else if (needDir !== 0 && urgency > 0 && dist < COOPERATE_ZONE_M) {
      const want = cur + needDir;
      if (want >= 0 && want < n) this.wantLat[i] = net.laneCentre(e, want); // ask the target lane to let it in
    }
  }

  // ---------------------------------------------------------------- stepping

  private bucket(limit: number): void {
    const net = this.net;
    const nE = net.nEdges;
    this.edgeFill.fill(0);
    for (let i = 0; i < limit; i += 1) {
      if (!this.active[i]) continue;
      const r = this.routes[i];
      if (!r) continue;
      this.edgeFill[r[this.cursor[i]]] += 1;
    }
    let acc = 0;
    for (let e = 0; e < nE; e += 1) {
      this.edgeStart[e] = acc;
      acc += this.edgeFill[e];
      this.edgeFill[e] = 0;
    }
    this.edgeStart[nE] = acc;
    for (let i = 0; i < limit; i += 1) {
      if (!this.active[i]) continue;
      const r = this.routes[i];
      if (!r) continue;
      const e = r[this.cursor[i]];
      const base = this.edgeStart[e];
      // insertion into the edge slice, descending by s (leader first)
      let k = base + this.edgeFill[e];
      const si = this.s[i];
      while (k > base && this.s[this.order[k - 1]] < si) {
        this.order[k] = this.order[k - 1];
        this.orderPos[this.order[k]] = k;
        k -= 1;
      }
      this.order[k] = i;
      this.orderPos[i] = k;
      this.edgeFill[e] += 1;
    }

    // Arrival time and next edge of the first few moving vehicles on each junction approach (give-way
    // input), in arrival order. A vehicle standing still is not about to arrive.
    for (let t = 0; t < this.nLead; t += 1) this.leadN[this.leadEdges[t]] = 0;
    this.nLead = 0;
    for (let e = 0; e < nE; e += 1) {
      const fill = this.edgeFill[e];
      if (fill === 0 || net.nodeInDegree[net.dst[e]] < 2) continue;
      let n = 0;
      const base = e * LEAD_K;
      for (let k = 0; k < fill && k < 2 * LEAD_K && n < LEAD_K; k += 1) {
        const j = this.order[this.edgeStart[e] + k];
        const r = this.routes[j]!;
        if (this.cursor[j] + 1 >= r.length || this.v[j] < 0.5) continue;
        const tta = (net.lenM[e] - this.s[j]) / Math.max(1, this.v[j]);
        // keep the list sorted by arrival (a faster car in another lane can arrive first)
        let p = n;
        while (p > 0 && this.leadTta[base + p - 1] > tta) {
          this.leadTta[base + p] = this.leadTta[base + p - 1];
          this.leadNext[base + p] = this.leadNext[base + p - 1];
          p -= 1;
        }
        this.leadTta[base + p] = tta;
        this.leadNext[base + p] = r[this.cursor[j] + 1];
        n += 1;
      }
      if (n > 0) {
        this.leadN[e] = n;
        this.leadEdges[this.nLead++] = e;
      }
    }
  }

  /** Advance every active vehicle in slots [0, limit) by dt seconds (split into substeps of at most 0.5 s). */
  step(dt: number, limit: number, sig: SignalView | null, hooks: LaneStepHooks = {}): void {
    if (!(dt > 0)) return;
    this.limit = Math.min(this.capacity, limit);
    const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP_S - 1e-9));
    const h = dt / n;
    for (let k = 0; k < n; k += 1) {
      hooks.beforeSubstep?.(h, this.edgeQueuePcu);
      this.substep(h, sig, hooks);
    }
  }

  private substep(dt: number, sig: SignalView | null, hooks: LaneStepHooks): void {
    const net = this.net;
    const limit = this.limit;
    this.bucket(limit);
    this.insertPending(limit);

    for (let i = 0; i < limit; i += 1) {
      if (!this.active[i] || !this.routes[i]) continue;
      if (this.dwell[i] > 0 || this.fresh[i]) {
        this.acc[i] = 0;
        continue;
      }
      this.acc[i] = this.accAt(i, this.lat[i], this.lane[i], sig, true);
    }
    for (let i = 0; i < limit; i += 1) {
      if (!this.active[i] || !this.routes[i] || this.dwell[i] > 0 || this.fresh[i]) continue;
      this.lcTimer[i] -= dt;
      if (this.lcTimer[i] <= 0) {
        this.lcTimer[i] += this.isSub(i) ? 0.5 : this.v[i] < 0.5 ? 2.5 : 1.5;
        this.decideLane(i, sig);
      }
    }

    this.edgeQueuePcu.fill(0);
    this.edgeRatioSum.fill(0);
    this.edgeRatioCnt.fill(0);
    for (let i = 0; i < limit; i += 1) {
      if (!this.active[i]) continue;
      const r = this.routes[i];
      if (!r) continue;
      const P = LANE_MODE_PARAMS[this.mode[i]];
      let e = r[this.cursor[i]];

      if (this.dwell[i] > 0) {
        this.dwell[i] -= dt;
        this.v[i] = 0;
        if (this.dwell[i] <= 0) {
          this.toStop[i] = this.nextStopGap();
          this.latTarget[i] = net.laneCentre(e, this.lane[i]);
        }
        continue;
      }

      if (this.fresh[i]) {
        // not in this substep's edge order yet: it keeps its entry speed and moves on from the next substep
        this.fresh[i] = 0;
        continue;
      }
      const v = this.v[i];
      const a = this.acc[i];
      let vn = v + a * dt;
      let ds: number;
      if (vn < 0) {
        ds = a < 0 ? (-v * v) / (2 * a) : 0;
        vn = 0;
      } else {
        ds = v * dt + 0.5 * a * dt * dt;
      }
      ds = Math.max(0, ds);
      this.v[i] = vn;
      this.s[i] += ds;
      if (this.squeeze[i] > 0) this.squeeze[i] -= dt;

      if (this.mode[i] === MODE_PUV) {
        this.toStop[i] -= ds;
        if (this.lane[i] !== 0 && this.toStop[i] < 0) this.toStop[i] = 60; // missed the kerb: try further on
        else if (this.toStop[i] < 2.5 && vn < 0.5) {
          this.dwell[i] = PUV_DWELL_MIN_S + (PUV_DWELL_MAX_S - PUV_DWELL_MIN_S) * this.rng();
          this.v[i] = 0;
          this.lat[i] = this.latTarget[i] = Math.max(0.5 * P.W - DWELL_PULL_OVER_M, 0.5 * P.W - 0.5 * net.laneW[e] + 0.5);
        }
      }

      // Waiting time and deadlock release (a jam that loops back on itself, or a junction nobody yields at)
      if (vn < 0.1) {
        this.wait[i] += dt;
        if (this.wait[i] > DEADLOCK_WAIT_S && this.squeeze[i] <= 0 && net.lenM[e] - this.s[i] < 15 && this.atSignal[i] === 0) {
          this.squeeze[i] = SQUEEZE_S;
          this.wait[i] = 0;
          this.releases += 1;
        }
      } else if (vn > 1) {
        this.wait[i] = 0;
      }

      if (this.passing[i] > 0) {
        this.passing[i] -= dt;
        if (this.passing[i] <= 0) this.latTarget[i] = net.laneCentre(e, this.lane[i]);
      }

      // Lateral motion toward the chosen lane / sublane position
      const dLat = this.latTarget[i] - this.lat[i];
      if (dLat !== 0) {
        const rate = P.latSpeed * Math.min(1, 0.6 + vn / 5);
        const step = Math.min(Math.abs(dLat), rate * dt);
        this.lat[i] += dLat > 0 ? step : -step;
      }

      // Cross onto the next edges
      let finished = false;
      while (this.s[i] >= net.lenM[e]) {
        this.edgeExits[e] += 1;
        const c = this.cursor[i];
        if (c + 1 >= r.length) {
          finished = true;
          break;
        }
        const nxt = r[c + 1];
        this.s[i] -= net.lenM[e];
        const lt = this.entryLat(i, e, nxt, this.lat[i], this.lane[i]);
        const sub = this.isSub(i);
        const shift = sub ? 0 : this.lat[i] - net.laneCentre(e, this.lane[i]);
        this.lane[i] = this.tmpLane;
        this.latTarget[i] = lt;
        this.lat[i] = sub ? lt : Math.max(0.5 * P.W, Math.min(net.widthM[nxt] - 0.5 * P.W, lt + 0.5 * shift));
        this.cursor[i] = c + 1;
        this.committed[i] = 0;
        this.passing[i] = 0;
        this.wantLat[i] = NaN;
        e = nxt;
      }
      if (finished) {
        this.active[i] = 0;
        this.routes[i] = null;
        hooks.onFinish?.(i);
        continue;
      }

      const v0 = this.desired(i, e);
      this.edgeRatioSum[e] += Math.min(1, vn / v0);
      if (this.edgeRatioCnt[e] < 65535) this.edgeRatioCnt[e] += 1;
      if (this.atSignal[i] || (vn < 2 && net.lenM[e] - this.s[i] < 100 && sig && sig.junction[e] >= 0)) {
        this.edgeQueuePcu[e] += this.pcu[this.mode[i]] * this.scale;
      }
    }

    const aSeen = 1 - Math.exp(-dt / EDGE_SPEED_TAU_S);
    const aIdle = 1 - Math.exp(-dt / EDGE_RELAX_TAU_S);
    for (let e = 0; e < net.nEdges; e += 1) {
      const cnt = this.edgeRatioCnt[e];
      const cur = this.edgeSpeedRatio[e];
      if (cnt > 0) this.edgeSpeedRatio[e] = cur + aSeen * (this.edgeRatioSum[e] / cnt - cur);
      else if (cur < 1) this.edgeSpeedRatio[e] = cur + aIdle * (1 - cur);
    }
  }

  readonly stepsSignals = true;

  /**
   * LaneRunner: advance now and return the slots whose trips finished. `beforeSubstep` runs before every
   * substep (the simulation advances its signal clocks there).
   */
  advance(dt: number, limit: number, sig: SignalView | null, beforeSubstep?: LaneStepHooks['beforeSubstep']): number[] {
    const finished: number[] = [];
    this.step(dt, limit, sig, { beforeSubstep, onFinish: (slot) => finished.push(slot) });
    return finished;
  }

  dispose(): void {}

  /** Vehicles currently on each edge (for tests). */
  countOnEdge(e: number): number {
    let n = 0;
    for (let i = 0; i < this.limit; i += 1) if (this.edgeOf(i) === e) n += 1;
    return n;
  }
}
