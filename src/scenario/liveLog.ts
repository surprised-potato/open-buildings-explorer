/**
 * What the Traffic view's live chart draws: a rolling series of the running simulation's figures (one sample
 * per simulated minute) and a marker at every moment the network was edited under it. Module store with
 * subscribe, so the chart and the map's frame loop share it.
 */
import { useSyncExternalStore } from 'react';
import { describeEdit } from '../components/plan/describeEdit';
import { getPlanState } from './store';
import type { ScenarioEdit } from './types';
import type { MobilitySimStats } from '../utils/mobilityTypes';

export interface LiveSample {
  /** Simulated clock, hours. */
  t: number;
  avgTripMin: number;
  /** Mean speed as a share of free flow. */
  speedRatio: number;
  queued: number;
  congested: number;
}

export interface EditMarker {
  t: number;
  label: string;
  rerouted: number;
  dropped: number;
}

interface LiveLog {
  samples: LiveSample[];
  markers: EditMarker[];
  version: number;
}

const KEEP_HOURS = 0.75;
let log: LiveLog = { samples: [], markers: [], version: 0 };
const listeners = new Set<() => void>();
let lastEdits: ScenarioEdit[] = [];

function emit(): void {
  log = { ...log, version: log.version + 1 };
  for (const l of listeners) l();
}

export function subscribeLiveLog(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getLiveLog(): LiveLog {
  return log;
}

export function useLiveLog(): LiveLog {
  return useSyncExternalStore(subscribeLiveLog, getLiveLog, getLiveLog);
}

/** Forget the series (a new run, another place). */
export function resetLiveLog(): void {
  log = { samples: [], markers: [], version: log.version + 1 };
  lastEdits = getPlanState().scenario?.edits ?? [];
  for (const l of listeners) l();
}

/** Add a sample when at least a simulated minute passed since the last one (the clock may also jump back). */
export function sampleLive(t: number, s: MobilitySimStats): void {
  const last = log.samples[log.samples.length - 1];
  if (last && t >= last.t && t - last.t < 1 / 60) return;
  const samples = (last && t < last.t ? [] : log.samples).filter((x) => x.t >= t - KEEP_HOURS);
  samples.push({ t, avgTripMin: s.avgTripMin, speedRatio: s.avgSpeedRatio, queued: s.queuedAgentsAtSignals, congested: s.congestedEdgeCount });
  log = { ...log, samples, markers: log.markers.filter((m) => m.t >= t - KEEP_HOURS && m.t <= t + 0.01) };
  emit();
}

/** What changed in the scenario since the last marker, in words. */
function changeLabel(): string {
  const st = getPlanState();
  const now = st.scenario?.edits ?? [];
  const prevById = new Map(lastEdits.map((e) => [e.id, JSON.stringify(e)]));
  const nowIds = new Set(now.map((e) => e.id));
  const changed = now.filter((e) => prevById.get(e.id) !== JSON.stringify(e));
  const removed = lastEdits.filter((e) => !nowIds.has(e.id));
  lastEdits = now;
  if (!st.live) return 'Today’s network';
  if (changed.length) return describeEdit(st, changed[changed.length - 1]);
  if (removed.length) return `Undone: ${describeEdit(st, removed[removed.length - 1])}`;
  return 'Scenario network';
}

/** The running simulation just took over an edited network at simulated time `t`. */
export function noteLiveSwap(t: number, swap: { rerouted: number; dropped: number }): void {
  log = { ...log, markers: [...log.markers, { t, label: changeLabel(), rerouted: swap.rerouted, dropped: swap.dropped }] };
  emit();
}
