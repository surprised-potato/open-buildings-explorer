import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INDICATOR_BY_ID } from '../indicators/registry';
import { barangayFacts, buildProvince, sumFacts } from '../reports/units';
import type { BarangayBundle } from '../utils/barangayData';
import type { BirZonalEntry } from '../utils/birZonal';
import { changePct, compareWithBir, median, smvForStreet, smvRowsFor, smvStreetsToCsv, smvSubdivisionsFor, type BarangaySmvData, type SmvFile, type SmvUrbanRow } from '../utils/smv';
import { normalizeStreet } from '../utils/streetNames';

const row = (street: string, barangays: string[], smv2017: number | null, smv2028: number | null, from_to = ''): SmvUrbanRow => ({
  street, from_to, barangays, barangays_raw: '', zone: null, smv2017, subclass: 'C-5', smv2028, street_key: normalizeStreet(street),
});

const FILE = {
  urban: [
    row('Lacson Street', ['Barangay 1', 'Barangay 2'], 20000, 52600, 'A - B'),
    row('Lacson Street', ['Barangay 1'], 25000, 44900, 'B - C'),
    row('Rizal St.', ['Barangay 2'], null, 7000),
  ],
  subdivisions: [{ name: 'ACCO', zone: 'ALIJIS', barangays: ['Barangay 2'], smv2017: 1200, smv2028: 1920 }],
} as unknown as SmvFile;

describe('street names', () => {
  it('matches the pipeline normaliser', () => {
    expect(normalizeStreet('A. Locsin St.')).toBe('LOCSIN');
    expect(normalizeStreet('LOCSIN STREET')).toBe('LOCSIN');
    expect(normalizeStreet('17TH STREET')).toBe('17TH');
    expect(normalizeStreet('Hernaez St. (libertad St)')).toBe('HERNAEZ');
    expect(normalizeStreet('Bacolod- Murcia Nat\'l Road')).toBe('BACOLOD MURCIA');
  });
});

describe('SMV lookups', () => {
  it('finds rows and subdivisions by barangay', () => {
    expect(smvRowsFor(FILE, 'Barangay 1')).toHaveLength(2);
    expect(smvRowsFor(FILE, 'Barangay 2')).toHaveLength(2);
    expect(smvSubdivisionsFor(FILE, 'Barangay 2').map((s) => s.name)).toEqual(['ACCO']);
  });

  it('median and change', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(changePct(1000, 1600)).toBeCloseTo(60);
    expect(changePct(null, 1600)).toBeNull();
  });

  it('compares each street with the BIR zonal value on the same street name', () => {
    const bir: BirZonalEntry[] = [
      { street: 'LACSON ST', vicinity: '', code: 'CR', group: 'commercial', value: 30000 },
      { street: 'LACSON ST', vicinity: '', code: 'CR', group: 'commercial', value: 50000 },
      { street: 'LACSON ST', vicinity: '', code: 'RR', group: 'residential', value: 9000 },
    ];
    const lines = compareWithBir(smvRowsFor(FILE, 'Barangay 1'), bir);
    expect(lines[0]).toMatchObject({ birCommercial: 40000, birResidential: 9000 });
    expect(lines[0].changePct).toBeCloseTo(163, 0);
    const none = compareWithBir(smvRowsFor(FILE, 'Barangay 2'), bir);
    expect(none[1]).toMatchObject({ birCommercial: null, birResidential: null });
  });

  it('street lookup prefers rows in the barangay, then the median over rows', () => {
    expect(smvForStreet(FILE, 'LACSON ST')?.median2028).toBe((52600 + 44900) / 2);
    expect(smvForStreet(FILE, 'Lacson Street', 'Barangay 2')?.median2028).toBe(52600);
    expect(smvForStreet(FILE, 'Unknown Road')).toBeNull();
  });

  it('CSV quotes commas and leaves missing values empty', () => {
    const csv = smvStreetsToCsv(compareWithBir([row('Rizal, Ext.', ['Barangay 2'], null, 7000)], undefined));
    expect(csv.split('\n')[1]).toBe('"Rizal, Ext.",,Barangay 2,C-5,,7000,,,');
  });
});

describe('SMV indicators', () => {
  const smv: BarangaySmvData = {
    source: 't', status: 'proposed', unit: 'm2',
    barangays: {
      Alpha: { com: { n: 2, min2028: 1, median2028: 3, max2028: 5, median2017: 2, change_pct: 50, v28: [1000, 5000], v17: [500, 4000], chg: [100, 25] }, subd: { n: 1, min2028: 2, median2028: 2000, max2028: 2000, median2017: 1000, change_pct: 60, v28: [2000], v17: [1250], chg: [60] }, by_subclass: {} },
      Beta: { com: null, subd: null, by_subclass: {} },
    },
  };
  const b = (extra: Partial<BarangayBundle> = {}) => ({
    slug: 't', analytics: { barangays: [{ name: 'Alpha', zonal_com_median: 1500 }, { name: 'Beta' }] }, smv, ...extra,
  }) as unknown as BarangayBundle;

  it('barangay facts carry the SMV rows and the BIR commercial median', () => {
    const { facts } = barangayFacts(b(), 'Alpha');
    expect(facts.has.smv).toBe(1);
    expect(facts.smv.com28).toEqual([1000, 5000]);
    expect(facts.smv.birCom).toEqual([1500]);
    expect(barangayFacts(b(), 'Beta').facts.has.smv).toBe(0);
    expect(barangayFacts(b({ smv: null }), 'Alpha').facts.has.smv).toBe(0);
  });

  it('indicators read medians, null where there is no schedule, and roll up by pooling rows', () => {
    const f = barangayFacts(b(), 'Alpha').facts;
    const unit = { facts: f } as never;
    expect(INDICATOR_BY_ID.get('smv-com')!.get(unit)).toBe(3000);
    expect(INDICATOR_BY_ID.get('smv-subd')!.get(unit)).toBe(2000);
    expect(INDICATOR_BY_ID.get('smv-change')!.get(unit)).toBe(62.5);
    expect(INDICATOR_BY_ID.get('smv-vs-bir')!.get(unit)).toBe(2);
    const none = { facts: barangayFacts(b(), 'Beta').facts } as never;
    for (const id of ['smv-com', 'smv-subd', 'smv-change', 'smv-vs-bir']) expect(INDICATOR_BY_ID.get(id)!.get(none)).toBeNull();
    const pooled = sumFacts([f, barangayFacts(b(), 'Beta').facts, f]);
    expect(pooled.has.smv).toBe(2);
    expect(INDICATOR_BY_ID.get('smv-com')!.get({ facts: pooled } as never)).toBe(3000);
  });
});

const dataFile = 'public/data/bacolod/smv_2028.json';
describe.skipIf(!existsSync(dataFile))('Bacolod SMV data', () => {
  const file = JSON.parse(readFileSync(dataFile, 'utf8')) as SmvFile;
  const agg = JSON.parse(readFileSync('public/data/bacolod/barangay_smv.json', 'utf8')) as BarangaySmvData;

  it('every street row agrees with its sub-class value', () => {
    for (const r of file.urban) expect(file.subclass.commercial[r.subclass]?.smv2028).toBe(r.smv2028);
  });

  it('the TypeScript street normaliser gives the keys the Python pipeline wrote', () => {
    for (const r of file.urban) expect(normalizeStreet(r.street)).toBe(r.street_key);
  });

  it('has every schedule and marks the values as proposed', () => {
    expect(file.meta.status).toBe('proposed');
    for (const k of ['urban', 'subdivisions', 'agri', 'buildings', 'accessories', 'condos', 'cemeteries', 'banoceh'] as const) expect(file[k].length).toBeGreaterThan(0);
  });

  it('barangay summary matches the rows', () => {
    const rows = file.urban.filter((r) => r.barangays.includes('Barangay 12'));
    expect(agg.barangays['Barangay 12'].com?.v28.sort()).toEqual(rows.map((r) => r.smv2028).sort());
  });

  it('Bacolod gets values in the province build; other LGUs do not', () => {
    const read = (slug: string, f: string) => (existsSync(`public/data/${slug}/${f}`) ? JSON.parse(readFileSync(`public/data/${slug}/${f}`, 'utf8')) : null);
    const bundle = (slug: string) => ({ slug, analytics: read(slug, 'barangay_analytics.json'), place: read(slug, 'place.json'), smv: read(slug, 'barangay_smv.json') }) as unknown as BarangayBundle;
    const p = buildProvince([bundle('bacolod'), bundle('silay')], 'Test');
    const [bacolod, silay] = p.lgus;
    expect(INDICATOR_BY_ID.get('smv-com')!.get(bacolod)).toBeGreaterThan(1000);
    expect(INDICATOR_BY_ID.get('smv-com')!.get(silay)).toBeNull();
    expect(INDICATOR_BY_ID.get('smv-com')!.get(p.province)).not.toBeNull();
  });
});
