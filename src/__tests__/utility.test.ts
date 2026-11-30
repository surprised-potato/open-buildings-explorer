import { describe, expect, it } from 'vitest';
import { compareKpis, type RunKpis } from '../scenario/compare';
import { computeUtility, rankTerms, UTILITY_PRESETS } from '../scenario/utility';

const base: RunKpis = { avgTripMin: 20, avgTripKm: 6, travelTimeIndex: 1.4, avgSpeedRatio: 0.5, congestedEdges: 100, peakVc: 1.2, activeAgents: 9000, travellers: 20000, avgSignalDelaySec: 30 };

describe('scenario utility', () => {
  it('is zero for no change', () => {
    const r = computeUtility(compareKpis(base, base), 0, 100);
    expect(r.score).toBeCloseTo(0, 9);
  });

  it('rewards faster trips and punishes lost connections', () => {
    const better = compareKpis(base, { ...base, avgTripMin: 18, avgSpeedRatio: 0.55, congestedEdges: 90 });
    const good = computeUtility(better, 0, 100);
    expect(good.score).toBeGreaterThan(0);
    // 10% shorter trips at weight 5 contribute +50
    expect(good.terms.find((t) => t.key === 'tripTime')!.contribution).toBeCloseTo(50, 6);
    const cut = computeUtility(better, 5, 100);
    expect(cut.score).toBeLessThan(good.score);
    expect(cut.terms.find((t) => t.key === 'unreachable')!.contribution).toBeCloseTo(-40, 6); // 5% of pairs x 8
  });

  it('weights set the ranking: a time-first preset prefers the faster scenario', () => {
    const fast = compareKpis(base, { ...base, avgTripMin: 16, congestedEdges: 110 });
    const calm = compareKpis(base, { ...base, avgTripMin: 20, congestedEdges: 60 });
    const time = UTILITY_PRESETS.find((p) => p.id === 'time')!;
    const cong = UTILITY_PRESETS.find((p) => p.id === 'congestion')!;
    const s = (d: typeof fast, w: typeof time) => computeUtility(d, 0, 100, { weights: w.weights }).score;
    expect(s(fast, time)).toBeGreaterThan(s(calm, time));
    expect(s(calm, cong)).toBeGreaterThan(s(fast, cong));
  });

  it('ignores zero-weight terms and ranks by size', () => {
    const d = compareKpis(base, { ...base, avgTripMin: 22, avgSignalDelaySec: 50 });
    const r = computeUtility(d, 0, 100, { weights: { tripTime: 0, signalDelay: 3, congestedLinks: 0, speed: 0, tripLength: 0, unreachable: 0 } });
    expect(r.score).toBeCloseTo(-6, 9); // +20 s of delay = 2 units x 3
    expect(rankTerms(r)[0].key).toBe('signalDelay');
  });
});
