/**
 * The scenario scoring function. A scenario's utility relative to today's network is
 *
 *     U = - sum_k  w_k x change_k
 *
 * where each change is expressed relative to today's value (so the weights are comparable across measures):
 *   tripTime, tripLength, congestedLinks   relative increase (+10% = 0.10 x 100 = 10 points)
 *   signalDelay                            increase in seconds of average delay, per 10 s
 *   speed                                  relative increase in speed vs free flow (a gain counts in the scenario's favour)
 *   unreachable                            percentage of zone pairs that lose their car connection
 * All changes are in "points" (percent), so a weight of 5 on trip time means a 10% longer average trip costs 50.
 * A higher U is better; 0 is no change. Terms with zero weight are ignored.
 */
import { DEFAULT_UTILITY, type UtilitySpec, type UtilityWeights } from './types';
import type { KpiDelta } from './compare';

export interface UtilityTerm {
  key: keyof UtilityWeights;
  label: string;
  weight: number;
  /** The change in points (positive = the measure got worse, except speed where positive = better). */
  change: number;
  /** Contribution to the score (negative = hurts the scenario). */
  contribution: number;
  detail: string;
}

export interface UtilityResult {
  score: number;
  terms: UtilityTerm[];
}

export const UTILITY_LABELS: Record<keyof UtilityWeights, { label: string; help: string }> = {
  tripTime: { label: 'Trip time', help: 'Average trip time, % change' },
  signalDelay: { label: 'Signal delay', help: 'Average signal delay, per 10 s' },
  congestedLinks: { label: 'Congested links', help: 'Links with V/C of 0.85 or more, % change' },
  speed: { label: 'Speed', help: 'Average speed vs free flow, % change (higher is better)' },
  tripLength: { label: 'Trip length', help: 'Average trip length, % change' },
  unreachable: { label: 'Disconnected pairs', help: 'Zone pairs that lose their car connection, % of all pairs' },
};

export const UTILITY_PRESETS: Array<{ id: string; name: string; weights: UtilityWeights }> = [
  { id: 'balanced', name: 'Balanced', weights: { ...DEFAULT_UTILITY } },
  { id: 'time', name: 'Minimise travel time', weights: { tripTime: 10, signalDelay: 2, congestedLinks: 2, speed: 3, tripLength: 0, unreachable: 8 } },
  { id: 'congestion', name: 'Reduce congestion', weights: { tripTime: 3, signalDelay: 3, congestedLinks: 10, speed: 2, tripLength: 1, unreachable: 8 } },
  { id: 'access', name: 'Keep everything connected', weights: { tripTime: 2, signalDelay: 1, congestedLinks: 2, speed: 1, tripLength: 1, unreachable: 20 } },
];

const MIN_BASE = 1e-6;
const pct = (base: number, scen: number, floor = MIN_BASE) => (100 * (scen - base)) / Math.max(Math.abs(base), floor);

/** Score a comparison. `deltas` are the KPI rows of the compare run; `unreachablePairs` counts lost zone pairs. */
export function computeUtility(
  deltas: KpiDelta[],
  unreachablePairs: number,
  totalPairs: number,
  spec?: UtilitySpec
): UtilityResult {
  const w = { ...DEFAULT_UTILITY, ...(spec?.weights ?? {}) };
  const row = (k: KpiDelta['key']) => deltas.find((d) => d.key === k);
  const rel = (k: KpiDelta['key'], floor?: number) => {
    const r = row(k);
    return r ? pct(r.base, r.scenario, floor) : 0;
  };
  const delay = row('avgSignalDelaySec');
  const raw: Record<keyof UtilityWeights, { change: number; detail: string; sign: 1 | -1 }> = {
    tripTime: { change: rel('avgTripMin'), detail: fmtRow(row('avgTripMin'), 'min'), sign: 1 },
    signalDelay: { change: delay ? (delay.scenario - delay.base) / 10 : 0, detail: fmtRow(delay, 's'), sign: 1 },
    congestedLinks: { change: rel('congestedEdges', 5), detail: fmtRow(row('congestedEdges'), ''), sign: 1 },
    speed: { change: rel('avgSpeedRatio'), detail: fmtRow(row('avgSpeedRatio'), ''), sign: -1 },
    tripLength: { change: rel('avgTripKm'), detail: fmtRow(row('avgTripKm'), 'km'), sign: 1 },
    unreachable: {
      change: totalPairs > 0 ? (100 * unreachablePairs) / totalPairs : 0,
      detail: `${unreachablePairs} of ${totalPairs} zone pairs`,
      sign: 1,
    },
  };
  const terms: UtilityTerm[] = (Object.keys(raw) as Array<keyof UtilityWeights>).map((key) => {
    const r = raw[key];
    const weight = Math.max(0, w[key]);
    return {
      key,
      label: UTILITY_LABELS[key].label,
      weight,
      change: r.change,
      contribution: -r.sign * weight * r.change,
      detail: r.detail,
    };
  });
  return { score: terms.reduce((a, t) => a + t.contribution, 0), terms };
}

function fmtRow(r: KpiDelta | undefined, unit: string): string {
  if (!r) return '';
  const f = (v: number) => (Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1));
  return `${f(r.base)} → ${f(r.scenario)}${unit ? ` ${unit}` : ''}`;
}

/** Terms ordered by the size of their effect on the score, largest first (zero-weight terms last). */
export function rankTerms(result: UtilityResult): UtilityTerm[] {
  return [...result.terms].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
}
