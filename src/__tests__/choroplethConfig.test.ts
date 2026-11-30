import { describe, expect, it } from 'vitest';
import { CHOROPLETH_CONFIG } from '../layers/builtins/boundariesLayer';

describe('CHOROPLETH_CONFIG', () => {
  const entries = Object.entries(CHOROPLETH_CONFIG);

  it('includes the NOSEPT 2022 barangay metrics', () => {
    for (const m of ['car_hh_pct', 'poverty_pct', 'piped_water_pct', 'sanitation_pct', 'cars_per_1000', 'pupils', 'hospital_beds']) {
      expect(CHOROPLETH_CONFIG).toHaveProperty(m);
    }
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
