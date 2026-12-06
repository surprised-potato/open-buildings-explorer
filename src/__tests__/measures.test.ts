import { describe, expect, it } from 'vitest';
import { INDICATORS, INDICATOR_BY_ID, lensIndicators } from '../indicators/registry';
import { measureOf, measuresOf } from '../indicators/measures';

describe('measures', () => {
  it('puts every indicator in exactly one measure, whose variants share its lens', () => {
    const owner = new Map<string, string>();
    for (const ind of INDICATORS) {
      const m = measureOf(ind.id)!;
      expect(m, ind.id).toBeTruthy();
      expect(m.lens, ind.id).toBe(ind.lens);
      expect(m.variants.some((v) => v.indicator === ind.id), ind.id).toBe(true);
      for (const v of m.variants) {
        expect(INDICATOR_BY_ID.get(v.indicator)?.lens, v.indicator).toBe(m.lens);
        const prev = owner.get(v.indicator);
        if (prev) expect(prev, v.indicator).toBe(m.id);
        owner.set(v.indicator, m.id);
      }
    }
  });

  it('merges counts and shares of the same quantity', () => {
    expect(measureOf('farm-share')!.variants.map((v) => v.indicator)).toEqual(['farm-jobs', 'farm-share', 'farm-jobs-per-ha']);
    expect(measureOf('dark-share')!.id).toBe('dark-people');
    expect(measureOf('poverty')!.variants).toHaveLength(1);
  });

  it('keeps only the variants present at a level', () => {
    const brgy = measuresOf(lensIndicators('agriculture', 'barangay'));
    const farm = brgy.find((m) => m.id === 'farm-jobs')!;
    expect(farm.variants.length).toBeGreaterThan(0);
    expect(brgy.filter((m) => m.id === 'farm-jobs')).toHaveLength(1);
    const lgu = measuresOf(lensIndicators('energy', 'lgu'));
    expect(lgu.map((m) => m.id)).toEqual(['dark-people']);
  });
});
