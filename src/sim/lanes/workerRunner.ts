/**
 * The lane engine in a Web Worker. The worker owns the LaneEngine; this thread keeps a mirror of its last
 * snapshot for drawing and statistics, so vehicles are shown one frame behind the worker.
 *
 * Each frame advance() (1) applies the newest snapshot, (2) returns the slots whose trips finished in it,
 * and (3) if the worker is idle, posts the next step with the time accumulated since the last post, the
 * signal aspects, and every placement and removal queued since. Only one step is in flight at a time; when
 * the worker falls behind, simulated time accumulates (up to MAX_PENDING_DT_S) instead of queueing messages.
 *
 * A slot placed after a step was posted is not overwritten by that step's snapshot (placedAt), so a new
 * trip never shows the old vehicle's position.
 */
import { LaneEngine, type SignalView } from './engine';
import { LaneNetwork, type LaneNetworkInput } from './network';
import type { LaneRunner } from './runner';

const MAX_PENDING_DT_S = 4;

interface Placement {
  slot: number;
  mode: number;
  route: Uint16Array;
  cursor: number;
  s: number;
  v: number;
  /** A new trip that waits off the road until its first edge has room. */
  insert?: boolean;
}

export interface LaneInitMessage {
  type: 'init';
  net: LaneNetworkInput;
  capacity: number;
  v0: Float32Array;
  pcu: Float32Array;
  seed: number;
}

export interface LaneStepMessage {
  type: 'step';
  id: number;
  dt: number;
  limit: number;
  scale: number;
  sigEnabled: boolean;
  sigState: Uint8Array | null;
  junction: Int32Array | null;
  places: Placement[];
  removes: number[];
}

export interface LaneSnapshot {
  type: 'snapshot';
  id: number;
  limit: number;
  active: Uint8Array;
  cursor: Int32Array;
  s: Float32Array;
  v: Float32Array;
  lat: Float32Array;
  lane: Uint8Array;
  atSignal: Uint8Array;
  edgeQueuePcu: Float32Array;
  edgeSpeedRatio: Float32Array;
  finished: Int32Array;
  releases: number;
  laneChanges: number;
}

export type LaneWorkerMessage = LaneInitMessage | LaneStepMessage;

/** The worker side: a message handler around a LaneEngine. Also used directly in tests. */
export function createLaneWorkerHandler(post: (msg: LaneSnapshot, transfer: Transferable[]) => void): (msg: LaneWorkerMessage) => void {
  let eng: LaneEngine | null = null;
  let sig: SignalView | null = null;
  return (msg) => {
    if (msg.type === 'init') {
      const net = new LaneNetwork(msg.net);
      eng = new LaneEngine(net, msg.capacity, msg.v0, msg.pcu, msg.seed);
      sig = { enabled: true, state: new Uint8Array(net.nEdges), junction: new Int32Array(net.nEdges).fill(-1) };
      return;
    }
    if (!eng || !sig) return;
    for (const slot of msg.removes) eng.remove(slot);
    for (const p of msg.places) eng.place(p.slot, p.mode, p.route, p.cursor, p.s, p.v, p.insert);
    eng.scale = msg.scale;
    sig.enabled = msg.sigEnabled;
    if (msg.sigState) sig.state.set(msg.sigState);
    if (msg.junction) sig.junction.set(msg.junction);
    const finished: number[] = [];
    eng.step(msg.dt, msg.limit, msg.sigEnabled ? sig : null, { onFinish: (slot) => finished.push(slot) });
    const n = msg.limit;
    const snap: LaneSnapshot = {
      type: 'snapshot',
      id: msg.id,
      limit: n,
      active: eng.active.slice(0, n),
      cursor: eng.cursor.slice(0, n),
      s: eng.s.slice(0, n),
      v: eng.v.slice(0, n),
      lat: eng.lat.slice(0, n),
      lane: eng.lane.slice(0, n),
      atSignal: eng.atSignal.slice(0, n),
      edgeQueuePcu: eng.edgeQueuePcu.slice(),
      edgeSpeedRatio: eng.edgeSpeedRatio.slice(),
      finished: Int32Array.from(finished),
      releases: eng.releases,
      laneChanges: eng.laneChanges,
    };
    post(snap, [
      snap.active.buffer,
      snap.cursor.buffer,
      snap.s.buffer,
      snap.v.buffer,
      snap.lat.buffer,
      snap.lane.buffer,
      snap.atSignal.buffer,
      snap.edgeQueuePcu.buffer,
      snap.edgeSpeedRatio.buffer,
      snap.finished.buffer,
    ]);
  };
}

/** Minimal port: a Worker, or an in-thread stand-in for tests. */
export interface LanePort {
  postMessage(msg: LaneWorkerMessage, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: LaneSnapshot }) => void) | null;
  terminate(): void;
}

export class WorkerLaneRunner implements LaneRunner {
  readonly net: LaneNetwork;
  readonly capacity: number;
  readonly v0: Float32Array;
  scale = 1;
  readonly active: Uint8Array;
  readonly cursor: Int32Array;
  readonly s: Float32Array;
  readonly v: Float32Array;
  readonly lat: Float32Array;
  readonly lane: Uint8Array;
  readonly atSignal: Uint8Array;
  readonly edgeQueuePcu: Float32Array;
  readonly edgeSpeedRatio: Float32Array;
  releases = 0;
  laneChanges = 0;
  readonly stepsSignals = false;

  private readonly routes: Array<ArrayLike<number> | null>;
  private readonly placedAt: Int32Array;
  private readonly places = new Map<number, Placement>();
  private readonly removes = new Set<number>();
  private msgId = 0;
  private inflight = false;
  private pendingDt = 0;
  private latest: LaneSnapshot | null = null;
  private dead = false;

  constructor(
    private readonly port: LanePort,
    netInput: LaneNetworkInput,
    capacity: number,
    v0: Float32Array,
    pcu: ArrayLike<number>,
    seed: number,
  ) {
    this.net = new LaneNetwork(netInput);
    this.capacity = capacity;
    this.v0 = v0;
    const nE = this.net.nEdges;
    this.active = new Uint8Array(capacity);
    this.cursor = new Int32Array(capacity);
    this.s = new Float32Array(capacity);
    this.v = new Float32Array(capacity);
    this.lat = new Float32Array(capacity);
    this.lane = new Uint8Array(capacity);
    this.atSignal = new Uint8Array(capacity);
    this.edgeQueuePcu = new Float32Array(nE);
    this.edgeSpeedRatio = new Float32Array(nE).fill(1);
    this.routes = new Array(capacity).fill(null);
    this.placedAt = new Int32Array(capacity);
    port.onmessage = (ev) => {
      this.latest = ev.data;
    };
    port.postMessage({ type: 'init', net: netInput, capacity, v0: v0.slice(), pcu: Float32Array.from(pcu), seed });
  }

  place(slot: number, mode: number, route: ArrayLike<number>, cursor: number, s: number, v = 0, insert = false): void {
    this.removes.delete(slot);
    this.places.set(slot, { slot, mode, route: Uint16Array.from(route), cursor, s, v, insert });
    this.routes[slot] = route;
    this.placedAt[slot] = this.msgId + 1;
    this.active[slot] = 0; // shown from its own cursor until the worker reports it
  }

  remove(slot: number): void {
    this.places.delete(slot);
    this.removes.add(slot);
    this.routes[slot] = null;
    this.placedAt[slot] = this.msgId + 1;
    this.active[slot] = 0;
  }

  edgeOf(slot: number): number {
    const r = this.routes[slot];
    return this.active[slot] && r ? r[this.cursor[slot]] : -1;
  }

  offsetFromLine(slot: number): number {
    const e = this.edgeOf(slot);
    return e < 0 ? 0 : this.net.offsetFromLine(e, this.lat[slot]);
  }

  edgeMult(e: number): number {
    const r = this.edgeSpeedRatio[e];
    return r >= 1 ? 1 : Math.min(8, 1 / Math.max(0.125, r));
  }

  private apply(snap: LaneSnapshot): number[] {
    const id = snap.id;
    for (let i = 0; i < snap.limit; i += 1) {
      if (this.placedAt[i] > id) continue; // re-placed after this step was posted
      this.active[i] = snap.active[i];
      this.cursor[i] = snap.cursor[i];
      this.s[i] = snap.s[i];
      this.v[i] = snap.v[i];
      this.lat[i] = snap.lat[i];
      this.lane[i] = snap.lane[i];
      this.atSignal[i] = snap.atSignal[i];
    }
    this.edgeQueuePcu.set(snap.edgeQueuePcu);
    this.edgeSpeedRatio.set(snap.edgeSpeedRatio);
    this.releases = snap.releases;
    this.laneChanges = snap.laneChanges;
    const finished: number[] = [];
    for (const slot of snap.finished) {
      if (this.placedAt[slot] <= id) {
        this.routes[slot] = null;
        finished.push(slot);
      }
    }
    return finished;
  }

  advance(dt: number, limit: number, sig: SignalView | null): number[] {
    if (this.dead) return [];
    let finished: number[] = [];
    if (this.latest) {
      finished = this.apply(this.latest);
      this.latest = null;
      this.inflight = false;
    }
    this.pendingDt = Math.min(MAX_PENDING_DT_S, this.pendingDt + Math.max(0, dt));
    if (!this.inflight && this.pendingDt > 0) {
      this.msgId += 1;
      const msg: LaneStepMessage = {
        type: 'step',
        id: this.msgId,
        dt: this.pendingDt,
        limit: Math.min(this.capacity, limit),
        scale: this.scale,
        sigEnabled: !!sig?.enabled,
        sigState: sig ? sig.state.slice() : null,
        junction: sig ? sig.junction.slice() : null,
        places: Array.from(this.places.values()),
        removes: Array.from(this.removes),
      };
      this.places.clear();
      this.removes.clear();
      this.pendingDt = 0;
      this.inflight = true;
      const transfer: Transferable[] = [];
      for (const p of msg.places) transfer.push(p.route.buffer);
      if (msg.sigState) transfer.push(msg.sigState.buffer);
      if (msg.junction) transfer.push(msg.junction.buffer);
      this.port.postMessage(msg, transfer);
    }
    return finished;
  }

  dispose(): void {
    this.dead = true;
    this.port.onmessage = null;
    this.port.terminate();
  }
}
