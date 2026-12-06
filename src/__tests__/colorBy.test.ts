import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ordinalPercentile, percentileRanks, rampColor, valueDomain, valuePosition } from '../indicators/lensMap';
import { bandLabel, percentileBands, percentileStepExpression } from '../layers/builtins/buildingPercentiles';
import { buildingPctDeciles, getBuildingLegend } from '../layers/builtins/buildingsLayer';

describe('percentile and value colouring', () => {
  it('ranks values as percentiles, ties sharing one', () => {
    const p = percentileRanks(new Map<string, number | null>([['a', 1], ['b', 2], ['c', 2], ['d', 10], ['e', null]]));
    expect(p.get('a')).toBeLessThan(p.get('b')!);
    expect(p.get('b')).toBe(p.get('c'));
    expect(p.get('d')).toBeGreaterThan(p.get('c')!);
    expect(p.has('e')).toBe(false);
    expect(ordinalPercentile(63.6)).toBe('64th percentile');
    expect(ordinalPercentile(21)).toBe('21st percentile');
    expect(ordinalPercentile(12)).toBe('12th percentile');
  });

  it('uses a log scale only for very skewed values', () => {
    const skewed = valueDomain([10, 12, 14, 15, 18, 20, 600])!;
    expect(skewed.log).toBe(true);
    expect(valueDomain([1, 2, 3, 4, 5])!.log).toBe(false);
    expect(valuePosition(600, skewed)).toBe(1);
    expect(valuePosition(10, skewed)).toBe(0);
    expect(valuePosition(18, skewed)).toBeGreaterThan(0.05); // log spreads the small values out
    expect(rampColor(['#000000', '#ffffff'], 0.5)).toBe('#808080');
  });

  it('merges tied building cut points into wider bands', () => {
    const bands = percentileBands([3, 4.2, 4.2, 4.2, 4.2, 4.2, 4.2, 6, 6]);
    expect(bands.map(bandLabel)).toEqual(['Bottom 20%', '20–80%', 'Top 20%']);
    expect(bands[1]).toMatchObject({ from: 4.2, to: 6 });
    const expr = percentileStepExpression(['get', 'h'], [3, 4.2, 4.2, 4.2, 4.2, 4.2, 4.2, 6, 6], ['#000000', '#ffffff'], '#888888');
    const stops = expr.slice(3).filter((_, i) => i % 2 === 0) as number[];
    expect(stops).toEqual([0, 4.2, 6]); // strictly increasing, as MapLibre needs
  });

  it('the pipeline cut points increase, and only numeric colourings use them', () => {
    const path = 'public/data/_region/building_percentiles.json';
    if (existsSync(path)) {
      const d = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { deciles: number[] }>;
      for (const a of ['height', 'res', 'res_wp', 'zv']) {
        const dec = d[a].deciles;
        expect(dec).toHaveLength(9);
        for (let i = 1; i < dec.length; i++) expect(dec[i], a).toBeGreaterThanOrEqual(dec[i - 1]);
      }
    }
    expect(buildingPctDeciles('electricity', 'worldpop', 'percentile')).toBeNull();
    expect(buildingPctDeciles('height', 'worldpop', 'value')).toBeNull();
    expect(getBuildingLegend('electricity', 'dark', 'worldpop', 'percentile').some((l) => l.label.includes('percentile'))).toBe(false);
  });
});
