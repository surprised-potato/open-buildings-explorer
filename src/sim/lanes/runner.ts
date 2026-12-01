/**
 * What the simulation needs from the lane engine, whether it runs in this thread (LaneEngine) or in a Web
 * Worker (WorkerLaneRunner, which keeps a mirror of the worker's last snapshot). Arrays are indexed by agent
 * slot or by edge and are read-only for callers.
 */
import type { SignalView, LaneStepHooks } from './engine';
import type { LaneNetwork } from './network';

export interface LaneRunner {
  readonly net: LaneNetwork;
  readonly capacity: number;
  /** Desired speed per mode and edge, m/s: v0[mode * nEdges + edge]. */
  readonly v0: Float32Array;
  scale: number;
  readonly active: Uint8Array;
  readonly cursor: Int32Array;
  readonly s: Float32Array;
  readonly v: Float32Array;
  readonly lat: Float32Array;
  readonly lane: Uint8Array;
  readonly atSignal: Uint8Array;
  readonly edgeQueuePcu: Float32Array;
  readonly edgeSpeedRatio: Float32Array;
  readonly releases: number;
  readonly laneChanges: number;
  /** True when advance() steps the signal clocks itself through beforeSubstep (in-thread engine). */
  readonly stepsSignals: boolean;
  /** `insert`: a new trip at the start of its route, which waits off the road until its first edge has room. */
  place(slot: number, mode: number, route: ArrayLike<number>, cursor: number, s: number, v?: number, insert?: boolean): void;
  remove(slot: number): void;
  edgeOf(slot: number): number;
  offsetFromLine(slot: number): number;
  edgeMult(e: number): number;
  /**
   * Advance by dt and return slots whose trips have finished. The in-thread engine steps now; the worker
   * runner applies the worker's newest snapshot (one frame behind) and posts the next step.
   */
  advance(dt: number, limit: number, sig: SignalView | null, beforeSubstep?: LaneStepHooks['beforeSubstep']): number[];
  dispose(): void;
}
