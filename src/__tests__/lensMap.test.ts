import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INDICATOR_BY_ID } from '../indicators/registry';
import { mapIndicators, parseLensMapChoice, ensureLensMapProvince, lensMapColorExpression, lensMapData, lensMapLegendLabels, lensMapLevel } from '../indicators/lensMap';
import { getLensMapLegend } from '../layers/builtins/lensMapLayer';
import type { BarangayBundle } from '../utils/barangayData';
import { buildProvince, regionalInputs } from '../reports/units';

const readPath = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const files: Array<[keyof BarangayBundle, string]> = [
  ['analytics', 'barangay_analytics.json'], ['demographics', 'barangay_demographics.json'], ['demand', 'barangay_demand.json'],
  ['typology', 'barangay_typology.json'], ['landcover', 'barangay_landcover.json'], ['employment', 'barangay_employment.json'],
  ['property', 'barangay_property.json'], ['electrification', 'building_electrification.json'], ['firstSeen', 'building_first_seen.json'],
  ['population', 'building_population.json'], ['place', 'place.json'], ['manifest', 'manifest.json'], ['zonal', 'building_zonal.json'],
];
const bundle = (slug: string) =>
  Object.fromEntries([['slug', slug], ...files.map(([k, f]) => [k, readPath(`public/data/${slug}/${f}`)])]) as unknown as BarangayBundle;
const slugs = (JSON.parse(readFileSync('public/data/places.json', 'utf8')) as { places: Array<{ slug: string }> }).places.map((p) => p.slug);
const province = buildProvince(
  slugs.map(bundle),
  'Negros Occidental',
  regionalInputs(
    readPath('public/data/_region/power_use.json'),
    readPath('public/data/_region/road_inventory_index.json'),
    readPath('public/data/_region/travel_model_lgu_flows.json'),
    readPath('public/data/_region/building_socio_summary.json')
  )
);
const boundaryKeys = (() => {
  const fc = readPath<{ features: Array<{ properties: { level: string; lgu: string; name: string } }> }>('public/data/_region/boundaries.geojson');
  return new Set((fc?.features ?? []).map((f) => (f.properties.level === 'barangay' ? `${f.properties.lgu}/${f.properties.name}` : f.properties.lgu)));
})();

describe('lens map', () => {
  it('maps spread LGU figures by LGU, barangay-ranked ones by barangay', () => {
    expect(lensMapLevel(INDICATOR_BY_ID.get('poverty')!)).toBe('lgu');
    expect(lensMapLevel(INDICATOR_BY_ID.get('pop-density')!)).toBe('barangay');
    expect(lensMapLevel(INDICATOR_BY_ID.get('mwh')!)).toBe('utility');
    expect(mapIndicators().every((i) => i.levels.length > 0)).toBe(true);
    expect(mapIndicators().map((i) => i.id)).not.toContain('cars-per-1000'); // province only
    expect(parseLensMapChoice('poverty@barangay').level).toBe('lgu'); // never below its native unit
    expect(parseLensMapChoice('poverty@district').level).toBe('district');
  });

  it('is empty until the province loads, then keys every boundary feature', async () => {
    expect(lensMapData('pop-density')).toBeNull();
    expect(getLensMapLegend(null, 'dark')[0].label).toMatch(/Loading/);
    await ensureLensMapProvince(() => Promise.resolve(province));
    for (const id of ['pop-density', 'poverty', 'road-km']) {
      const data = lensMapData(id)!;
      expect(data.values.size).toBe(data.level === 'barangay' ? 662 : 32);
      for (const k of data.values.keys()) if (boundaryKeys.size) expect(boundaryKeys.has(k)).toBe(true);
      expect(data.breaks).toHaveLength(4);
      expect(lensMapLegendLabels(data)).toHaveLength(5);
    }
  });

  it('builds a match expression of colours, grey for missing values', async () => {
    await ensureLensMapProvince(() => Promise.resolve(province));
    const data = lensMapData('road-km')!;
    const ramp = ['#1', '#2', '#3', '#4', '#5'];
    const expr = lensMapColorExpression(data, ramp, '#none') as unknown[];
    expect(expr[0]).toBe('match');
    expect(expr[1]).toEqual(['get', 'lgu']);
    expect(expr[expr.length - 1]).toBe('#none');
    const bacolod = expr.indexOf('bacolod');
    expect(ramp).toContain(expr[bacolod + 1]);
  });

  it('colours each LGU with its district\'s value, classes over the 7 districts', async () => {
    await ensureLensMapProvince(() => Promise.resolve(province));
    const data = lensMapData('poverty@district')!;
    expect(data.level).toBe('district');
    expect(data.values.size).toBe(32);
    expect(new Set(data.values.values()).size).toBe(7);
    const pov = INDICATOR_BY_ID.get('poverty')!;
    const d5 = province.districts.find((g) => g.name === '5th District')!;
    expect(data.values.get('hinigaran')).toBe(pov.get(d5));
    const util = lensMapData('mwh')!;
    expect(util.level).toBe('utility');
    expect(new Set(util.values.values()).size).toBe(3);
  });
});
