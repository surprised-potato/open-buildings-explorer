import { describe, expect, it } from 'vitest';
import { CHOROPLETH_CONFIG } from '../layers/builtins/boundariesLayer';

describe('CHOROPLETH_CONFIG', () => {
  const entries = Object.entries(CHOROPLETH_CONFIG);

  it('has no barangay options for figures published per LGU or province (they are in the Lens map)', () => {
    for (const m of ['car_hh_pct', 'poverty_pct', 'piped_water_pct', 'sanitation_pct', 'cars_per_1000', 'pupils']) {
      expect(CHOROPLETH_CONFIG).not.toHaveProperty(m);
    }
    expect(CHOROPLETH_CONFIG).toHaveProperty('hospital_beds');
  });

  it.each(entries)('%s has labels, a matching key and strictly ascending breaks', (key, cfg) => {
    expect(cfg.metric).toBe(key);
    expect(cfg.label.trim().length).toBeGreaterThan(0);
    expect(cfg.shortLabel.trim().length).toBeGreaterThan(0);
    expect(cfg.breaks.length).toBeGreaterThanOrEqual(2);
    const stops = cfg.logScale ? cfg.breaks.map((b) => Math.log(Math.max(1, b))) : cfg.breaks;
    for (let i = 1; i < stops.length; i++) expect(stops[i]).toBeGreaterThan(stops[i - 1]);
  });
});
