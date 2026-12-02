import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INDICATORS, INDICATOR_BY_ID, LENSES, lensIndicators, lensesAt, rankIndicator, rankTable } from '../indicators/registry';
import type { BarangayBundle } from '../utils/barangayData';
import { buildProvince, emptyFacts, regionalInputs, type ReportUnit } from '../reports/units';

const readPath = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const read = <T,>(slug: string, f: string): T | null => readPath<T>(`public/data/${slug}/${f}`);

function bundle(slug: string): BarangayBundle {
  return {
    slug,
    analytics: read(slug, 'barangay_analytics.json'),
    demographics: read(slug, 'barangay_demographics.json'),
    demand: read(slug, 'barangay_demand.json'),
    typology: read(slug, 'barangay_typology.json'),
    landcover: read(slug, 'barangay_landcover.json'),
    employment: read(slug, 'barangay_employment.json'),
    property: read(slug, 'barangay_property.json'),
    electrification: read(slug, 'building_electrification.json'),
    firstSeen: read(slug, 'building_first_seen.json'),
    population: read(slug, 'building_population.json'),
    place: read(slug, 'place.json'),
    manifest: read(slug, 'manifest.json'),
    zonal: read(slug, 'building_zonal.json'),
  };
}

const slugs = (JSON.parse(readFileSync('public/data/places.json', 'utf8')) as { places: Array<{ slug: string }> }).places.map((p) => p.slug);
const powerUse = readPath<{ lgus: Record<string, { totalMwh: number; perBarangayMwh?: Record<string, number[]> }> }>('public/data/_region/power_use.json');
const regional = regionalInputs(
  powerUse,
  readPath('public/data/_region/road_inventory_index.json'),
  readPath('public/data/_region/travel_model_lgu_flows.json'),
);
const province = buildProvince(slugs.map(bundle), 'Negros Occidental', regional);

const close = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

describe('indicator registry', () => {
  it('has unique ids, known lenses, and ranks only where the indicator exists', () => {
    expect(new Set(INDICATORS.map((i) => i.id)).size).toBe(INDICATORS.length);
    const lensIds = new Set(LENSES.map((l) => l.id));
    for (const i of INDICATORS) {
      expect(lensIds.has(i.lens)).toBe(true);
      for (const lv of i.rankAt) expect(i.levels).toContain(lv);
    }
  });

  it('every lens has LGU indicators; barangay lenses leave out the LGU-only ones', () => {
    for (const l of LENSES) expect(lensIndicators(l.id, 'lgu').length).toBeGreaterThan(0);
    expect(lensIndicators('transport', 'barangay').map((i) => i.id)).not.toContain('road-km');
    expect(lensesAt('barangay').length).toBeLessThanOrEqual(LENSES.length);
  });

  it('missing files give null, not zero', () => {
    const u = { level: 'lgu', facts: emptyFacts(), extra: null } as unknown as ReportUnit;
    for (const id of ['poverty', 'piped-water', 'road-km', 'cropland', 'dark-people', 'mwh']) expect(INDICATOR_BY_ID.get(id)!.get(u)).toBeNull();
  });
});

describe('indicator values on the built data', () => {
  const p = province.province;

  it('sum indicators add up: barangays to LGU, LGUs to province', () => {
    for (const ind of INDICATORS.filter((i) => i.rollup === 'sum')) {
      const lguVals = province.lgus.map((u) => ind.get(u));
      if (ind.id === 'trips-in') continue; // province-internal by definition
      if (lguVals.every((v) => v !== null)) close(ind.get(p)!, lguVals.reduce((a, v) => a! + v!, 0)!, 1e-6 * Math.abs(ind.get(p)!) + 1);
      if (!ind.levels.includes('barangay')) continue;
      for (const u of province.lgus) {
        const kids = u.children.map((c) => ind.get(c));
        if (kids.some((v) => v === null) || ind.get(u) === null) continue;
        close(ind.get(u)!, kids.reduce((a, v) => a! + v!, 0)!, 1e-6 * Math.abs(ind.get(u)!) + 1);
      }
    }
  });

  it('residents equal the 2024 census; growth is from the 2020 census', () => {
    expect(INDICATOR_BY_ID.get('population')!.get(p)).toBe(3305264);
    const g = INDICATOR_BY_ID.get('growth')!.get(p)!;
    expect(g).toBeGreaterThan(0);
    expect(g).toBeLessThan(10);
  });

  it('pupils, beds and electricity tie to the LGU files', () => {
    for (const u of province.lgus) {
      const fac = read<{ schools: Record<string, { total: number }>; hospitals: Record<string, { beds: number }> }>(u.lgu!, 'facility_capacity.json');
      if (fac) {
        const pupils = Object.values(fac.schools).reduce((a, s) => a + s.total, 0);
        close(u.facts.pupils, pupils, 1 + u.facts.barangays); // barangay totals are rounded
        close(u.facts.beds, Object.values(fac.hospitals).reduce((a, h) => a + h.beds, 0), 1);
      }
      const pu = powerUse?.lgus[u.lgu!];
      if (pu) close(u.facts.mwh, pu.totalMwh, 0.01 * pu.totalMwh + 1);
    }
  });

  it('LGU-only extras: roads for every LGU, and trips in = trips out across the province', () => {
    expect(province.lgus.every((u) => (u.extra?.roadKm ?? 0) > 0)).toBe(true);
    const e = p.extra!;
    close(e.tripsIn, e.tripsOut, 1e-6 * e.tripsOut + 1);
  });

  it('ranks follow direction and rankAt', () => {
    const lgu = province.lgus[0];
    const brgy = lgu.children[0];
    expect(rankIndicator(INDICATOR_BY_ID.get('poverty')!, brgy, lgu.children)).toBeNull();
    expect(rankIndicator(INDICATOR_BY_ID.get('jobs-per-resident')!, lgu, province.lgus)).toBeNull();
    const pov = INDICATOR_BY_ID.get('poverty')!;
    const table = rankTable(pov, province.lgus);
    expect(table[0].value!).toBeLessThanOrEqual(table[table.length - 1].value ?? Infinity);
    const best = table[0].unit;
    expect(rankIndicator(pov, best, province.lgus)?.rank).toBe(1);
    expect(rankIndicator(pov, best, province.lgus)?.side).toBe('better');
    const pop = INDICATOR_BY_ID.get('population')!;
    expect(rankTable(pop, province.lgus)[0].unit.lgu).toBe('bacolod');
  });
});
