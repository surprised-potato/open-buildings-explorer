import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INDICATORS, INDICATOR_BY_ID, LENSES, NATIVE_ORDER, containingUnit, contextFor, lensContextIndicators, lensIndicators, lensesAt, rankIndicator, rankTable } from '../indicators/registry';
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
    smv: read(slug, 'barangay_smv.json'),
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
    // national-vote is filled from the election results when a province with them is built.
    for (const l of LENSES.filter((x) => x.id !== 'national-vote')) expect(lensIndicators(l.id, 'lgu').length).toBeGreaterThan(0);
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

describe('native units and roll-ups', () => {
  const p2 = buildProvince(
    slugs.map(bundle),
    'Negros Occidental',
    regionalInputs(
      powerUse as never,
      readPath('public/data/_region/road_inventory_index.json'),
      readPath('public/data/_region/travel_model_lgu_flows.json'),
      readPath('public/data/_region/building_socio_summary.json'),
    ),
  );

  it('never shows or ranks an indicator below its native unit', () => {
    for (const i of INDICATORS) {
      for (const lv of [...i.levels, ...i.rankAt]) expect(NATIVE_ORDER[lv], `${i.id} at ${lv}`).toBeGreaterThanOrEqual(NATIVE_ORDER[i.native]);
      if (i.native === 'utility') expect(i.levels).toEqual(['utility']);
      if (i.native === 'province') expect(i.levels).toEqual([]);
    }
  });

  it('districts and utility areas partition the LGUs and add up to the province', () => {
    for (const groups of [p2.districts, p2.utilities]) {
      const members = groups.flatMap((g) => g.children.map((c) => c.lgu));
      expect(new Set(members).size).toBe(p2.lgus.length);
      expect(members.length).toBe(p2.lgus.length);
      close(groups.reduce((a, g) => a + g.facts.population, 0), p2.province.facts.population, 0.5);
      close(groups.reduce((a, g) => a + g.facts.households, 0), p2.province.facts.households, 1);
    }
    expect(p2.districts).toHaveLength(7);
    expect(p2.utilities.map((u) => u.id)).toEqual(['utility:CENECO', 'utility:NOCECO', 'utility:NONECO']);
  });

  it('a district\'s poverty is the household-weighted mean of its LGUs', () => {
    const pov = INDICATOR_BY_ID.get('poverty')!;
    for (const g of p2.districts) {
      const hh = g.children.reduce((a, c) => a + c.facts.households, 0);
      const w = g.children.reduce((a, c) => a + c.facts.households * pov.get(c)!, 0);
      close(pov.get(g)!, w / hh, 1e-6);
    }
    expect(rankIndicator(pov, p2.districts[0], p2.districts)?.of).toBe(7);
  });

  it('utility electricity is the utility\'s own sales, ranked among the 3', () => {
    const mwh = INDICATOR_BY_ID.get('mwh')!;
    const sales = Object.fromEntries(Object.entries((powerUse as unknown as { utilities: Record<string, { mwh: number[] }> }).utilities).map(([k, u]) => [k, u.mwh.reduce((a, x) => a + x, 0)]));
    for (const u of p2.utilities) close(mwh.get(u)!, sales[u.id.slice('utility:'.length)], 1e-6);
    const lgu = p2.lgus.find((u) => u.lgu === 'hinigaran')!;
    expect(lensIndicators('energy', 'lgu').map((i) => i.id)).not.toContain('mwh');
    const ctx = contextFor(p2, mwh, lgu)!;
    expect(ctx.unit.id).toBe('utility:NOCECO');
    expect(ctx.rank?.of).toBe(3);
  });

  it('a barangay gets its LGU\'s poverty and the province\'s vehicles as context', () => {
    const lgu = p2.lgus.find((u) => u.lgu === 'hinigaran')!;
    const b = lgu.children[0];
    const pov = contextFor(p2, INDICATOR_BY_ID.get('poverty')!, b)!;
    expect(pov.unit).toBe(lgu);
    expect(pov.rank?.of).toBe(p2.lgus.length);
    const cars = contextFor(p2, INDICATOR_BY_ID.get('cars-per-1000')!, b)!;
    expect(cars.unit.level).toBe('province');
    close(cars.value!, (1000 * 68433) / p2.province.facts.population, 1e-6);
    expect(lensContextIndicators('people', 'barangay').map((i) => i.id)).toContain('poverty');
    expect(containingUnit(p2, lgu, 'district')?.name).toBe('5th District');
  });
});
