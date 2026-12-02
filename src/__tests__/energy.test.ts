import { describe, expect, it } from 'vitest';
import { energyReport, nearestPower, powerPointsFrom } from '../reports/energy';
import type { ScopeData } from '../reports/units';

const fc = {
  features: [
    { geometry: { type: 'Point', coordinates: [123.0, 10.7] }, properties: { id: 'a', kind: 'plant', name: 'URC', plant_source: 'biomass', technology: 'Bagasse-fired Cogeneration Plant', installed_mw: 46, dependable_mw: 20, lgu: 'kabankalan', source: 'doe' } },
    { geometry: { type: 'Polygon', coordinates: [[[123.1, 10.8], [123.2, 10.8], [123.2, 10.9], [123.1, 10.9], [123.1, 10.8]]] }, properties: { id: 'b', kind: 'plant', name: 'Solar', plant_source: 'solar', installed_mw: 100, lgu: 'cadiz', source: 'doe' } },
    { geometry: { type: 'Point', coordinates: [123.15, 10.85] }, properties: { id: 'b#marker', kind: 'plant', marker_only: true, name: 'Solar' } },
    { geometry: { type: 'Point', coordinates: [123.0, 10.71] }, properties: { id: 's', kind: 'substation', name: 'Sub 1' } },
    { geometry: { type: 'Point', coordinates: [123.0, 10.5] }, properties: { id: 'u', kind: 'plant', name: '', plant_source: 'solar', lgu: 'kabankalan', source: 'osm' } },
  ],
};

const unit = (id: string, name: string, population: number) => ({ id, level: 'lgu', name, lgu: id, lguName: name, facts: { population }, children: [] });
const data = {
  scope: { level: 'province', lgu: null },
  subject: { ...unit('province', 'Negros Occidental', 3_000_000), level: 'province', lgu: null },
  children: [unit('kabankalan', 'Kabankalan', 200_000), unit('cadiz', 'Cadiz', 150_000)],
} as unknown as ScopeData;

describe('power points', () => {
  it('leaves marker-only helper points out and uses polygon centres', () => {
    const p = powerPointsFrom(fc as never);
    expect(p.plants.map((x) => x.id)).toEqual(['a', 'b', 'u']);
    expect(p.plants[1].lon).toBeCloseTo(123.15);
    expect(p.substations).toHaveLength(1);
  });

  it('finds the nearest plant and substation with straight-line km', () => {
    const p = powerPointsFrom(fc as never);
    const n = nearestPower(p, 123.0, 10.72);
    expect(n.plant?.name).toBe('URC');
    expect(n.plant?.km).toBeCloseTo(2.2, 0);
    expect(n.substation?.name).toBe('Sub 1');
  });
});

describe('energy report', () => {
  it('sums installed MW, counts cogeneration and lists LGUs', () => {
    const r = energyReport(powerPointsFrom(fc as never), data);
    const tiles = r.sections[0].tiles!;
    expect(tiles[0].value).toBe('146 MW');
    expect(tiles.find((t) => t.label === 'Sugar-mill cogeneration')?.value).toBe('46 MW');
    const table = r.sections.find((s) => s.heading === 'By LGU')!.table!;
    expect(table.rows.map((row) => row[0])).toEqual(['Kabankalan', 'Cadiz']);
    expect(table.rows[0][1]).toBe(2);
    expect(r.subtitle).toContain('1 more without a capacity figure');
  });

  it('adds estimated electricity demand by LGU when the calibration is loaded', () => {
    const use = {
      referenceYear: 2021, classes: ['residential', 'commercial', 'industrial', 'public'], utilities: {},
      lgus: { kabankalan: { utility: 'NOCECO', mwh: [100, 40, 10, 0] }, cadiz: { utility: 'NONECO', mwh: [60, 20, 20, 0] } },
    };
    const r = energyReport({ ...powerPointsFrom(fc as never), use } as never, data);
    const total = r.sections.find((x) => x.heading === 'Electricity demand (estimated)')!;
    expect(total.tiles![0].value).toBe('250 MWh');
    const byLgu = r.sections.find((x) => x.heading === 'Electricity demand by LGU (estimated)')!.table!;
    expect(byLgu.rows[0].slice(0, 3)).toEqual(['Kabankalan', 'NOCECO', '150']);
    expect(r.caveats.join(' ')).toMatch(/modelled, not metered/);
  });

  it('says it is loading, and when the data is missing', () => {
    expect(energyReport(undefined, data).subtitle).toMatch(/Loading/);
    expect(energyReport(null, data).sections[0].heading).toBe('Not built');
  });
});
