/**
 * Run the traffic simulation headlessly on a baseline and a scenario network and compare them.
 * Both runs use the same seed, agents and time window, so differences come from the network edits.
 * KPIs are averaged over the measured window (after a warm-up) rather than read from one instant.
 */
import { MobilitySimulation } from '../utils/mobilitySim';
import type { MobilityDataset, MobilitySimParams, MobilitySimStats } from '../utils/mobilityTypes';
import { applySignalTimings, type SignalTiming } from './applyScenario';

export interface RunOptions {
  startHour: number;
  warmupHours: number;
  endHour: number;
  agents: number;
  /** Simulated seconds per step. */
  stepSimSec: number;
  seed: number;
  /** Sample edge loads every this many steps. */
  sampleEvery: number;
}

export const AM_PEAK: RunOptions = {
  startHour: 6.25,
  warmupHours: 0.5,
  endHour: 8.5,
  agents: 9000,
  stepSimSec: 4,
  seed: 20261127,
  sampleEvery: 15,
};

export interface RunKpis {
  avgTripMin: number;
  avgTripKm: number;
  travelTimeIndex: number;
  avgSpeedRatio: number;
  congestedEdges: number;
  peakVc: number;
  activeAgents: number;
  /** Travellers on the road at once, real-world scale (mean over the window). */
  travellers: number;
  avgSignalDelaySec: number;
}

export interface RunResult {
  kpis: RunKpis;
  /** Mean PCU per edge over the window (scaled to the real population). */
  edgePcu: Float32Array;
  /** Mean V/C per edge. */
  edgeVc: Float32Array;
  lastStats: MobilitySimStats | null;
  simSteps: number;
}

export function headlessParams(agents: number): MobilitySimParams {
  return {
    targetAgents: agents,
    betaScale: 1,
    enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
    selectedBarangayName: null,
    barangayFilter: 'all',
    terrainEnabled: false,
    terrainExaggeration: 1,
    opacity: 1,
    congestionEnabled: true,
    congestionLoadScale: 1,
    signalsEnabled: true,
    signalControlMode: 'fixed',
    colorMode: 'mode',
    gravityLambdaKm: 3,
    attrBlend: 0.5,
    gravityBalance: 0.5,
  };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function runHeadless(
  dataset: MobilityDataset,
  opts: RunOptions = AM_PEAK,
  extras: { signalTimings?: SignalTiming[]; onProgress?: (f: number) => void; signal?: AbortSignal; chunkMs?: number } = {}
): Promise<RunResult> {
  const sim = new MobilitySimulation(dataset, opts.seed);
  if (extras.signalTimings?.length) applySignalTimings(sim, extras.signalTimings);
  const p = headlessParams(opts.agents);
  const dtReal = 1 / 15;
  const speed = opts.stepSimSec / dtReal;
  const dtHours = opts.stepSimSec / 3600;
  const total = Math.round((opts.endHour - opts.startHour) / dtHours);
  const measureFrom = Math.round(opts.warmupHours / dtHours);
  const nE = dataset.nEdges;
  const pcuSum = new Float64Array(nE);
  const vcSum = new Float64Array(nE);
  let samples = 0;
  const acc = { avgTripMin: 0, avgTripKm: 0, travelTimeIndex: 0, avgSpeedRatio: 0, congestedEdges: 0, peakVc: 0, activeAgents: 0, travellers: 0, avgSignalDelaySec: 0 };
  let n = 0;
  let hour = opts.startHour;
  let stats: MobilitySimStats | null = null;
  let done = 0;
  const chunkMs = extras.chunkMs ?? 12;
  while (done < total) {
    if (extras.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const t0 = performance.now();
    while (done < total && performance.now() - t0 < chunkMs) {
      stats = sim.step(dtReal, speed, hour, p);
      hour += dtHours;
      done += 1;
      if (done >= measureFrom && stats) {
        n += 1;
        acc.avgTripMin += stats.avgTripMin;
        acc.avgTripKm += stats.avgTripKm;
        acc.travelTimeIndex += stats.travelTimeIndex;
        acc.avgSpeedRatio += stats.avgSpeedRatio;
        acc.congestedEdges += stats.congestedEdgeCount;
        acc.peakVc += stats.peakVcRatio;
        acc.activeAgents += stats.activeAgents;
        acc.travellers += stats.totalTravellers;
        acc.avgSignalDelaySec += stats.avgSignalDelaySec;
        if (done % opts.sampleEvery === 0) {
          const l = sim.getEdgeLoad();
          for (let e = 0; e < nE; e += 1) {
            pcuSum[e] += l.pcu[e];
            vcSum[e] += l.vc[e];
          }
          samples += 1;
        }
      }
    }
    extras.onProgress?.(done / total);
    if (chunkMs !== Infinity) await tick();
  }
  const k = Math.max(1, n);
  const kpis: RunKpis = {
    avgTripMin: acc.avgTripMin / k,
    avgTripKm: acc.avgTripKm / k,
    travelTimeIndex: acc.travelTimeIndex / k,
    avgSpeedRatio: acc.avgSpeedRatio / k,
    congestedEdges: acc.congestedEdges / k,
    peakVc: acc.peakVc / k,
    activeAgents: acc.activeAgents / k,
    travellers: acc.travellers / k,
    avgSignalDelaySec: acc.avgSignalDelaySec / k,
  };
  const s = Math.max(1, samples);
  return {
    kpis,
    edgePcu: Float32Array.from(pcuSum, (v) => v / s),
    edgeVc: Float32Array.from(vcSum, (v) => v / s),
    lastStats: stats,
    simSteps: done,
  };
}

export interface KpiDelta {
  key: keyof RunKpis;
  label: string;
  unit: string;
  base: number;
  scenario: number;
  delta: number;
  pct: number;
  /** true when a higher value is worse for traffic. */
  higherIsWorse: boolean;
}

const KPI_META: Array<[keyof RunKpis, string, string, boolean]> = [
  ['avgTripMin', 'Average trip time', 'min', true],
  ['avgTripKm', 'Average trip length', 'km', true],
  ['travelTimeIndex', 'Travel time index', '×', true],
  ['avgSpeedRatio', 'Speed vs free flow', '', false],
  ['congestedEdges', 'Congested links (V/C ≥ 0.85)', '', true],
  ['peakVc', 'Peak V/C', '', true],
  ['avgSignalDelaySec', 'Average signal delay', 's', true],
  ['travellers', 'Travellers on the road', '', true],
];

export function compareKpis(base: RunKpis, scen: RunKpis): KpiDelta[] {
  return KPI_META.map(([key, label, unit, higherIsWorse]) => ({
    key,
    label,
    unit,
    base: base[key],
    scenario: scen[key],
    delta: scen[key] - base[key],
    pct: base[key] !== 0 ? (100 * (scen[key] - base[key])) / Math.abs(base[key]) : 0,
    higherIsWorse,
  }));
}

/**
 * Edge volume change, scenario minus baseline, for base edges; appended scenario edges are compared with
 * zero (they had no traffic before). Split halves of a base edge are mapped back to it via appendedFrom.
 */
export function edgeVolumeDelta(base: RunResult, scen: RunResult, baseEdges: number, appendedFrom: number[]): Float32Array {
  const out = new Float32Array(scen.edgePcu.length);
  for (let e = 0; e < scen.edgePcu.length; e += 1) {
    const before = e < baseEdges ? base.edgePcu[e] : appendedFrom[e - baseEdges] >= 0 ? base.edgePcu[appendedFrom[e - baseEdges]] : 0;
    out[e] = scen.edgePcu[e] - before;
  }
  // a split base edge is closed in the scenario: its traffic moved to its halves, not elsewhere
  for (let k = 0; k < appendedFrom.length; k += 1) if (appendedFrom[k] >= 0) out[appendedFrom[k]] = 0;
  return out;
}
