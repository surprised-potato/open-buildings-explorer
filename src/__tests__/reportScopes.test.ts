import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BarangayBundle } from '../utils/barangayData';
import { reportToCsv, reportToHtml } from '../reports/export';
import { TOPICS, lguContext } from '../reports/topics';
import type { RoadInventoryFile, RoadInventoryIndex } from '../utils/roadInventory';
import { buildProvince, d, derive, emptyFacts, rankAmong, resolveScope, sumFacts, type ReportUnit } from '../reports/units';

const read = <T,>(slug: string, f: string): T | null => {
  const p = `public/data/${slug}/${f}`;
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null;
};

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
const province = buildProvince(slugs.map(bundle));

describe('report units', () => {
  it('province = sum of LGUs = sum of barangays', () => {
    const p = province.province;
    expect(province.lgus).toHaveLength(32);
    const viaBarangays = sumFacts(province.barangays.map((b) => b.facts));
    for (const get of [
      (u: ReportUnit) => u.facts.population,
      (u: ReportUnit) => u.facts.buildings,
      (u: ReportUnit) => d(u).valueTotal,
      (u: ReportUnit) => d(u).darkPeople,
    ]) {
      const lguSum = province.lgus.reduce((s, u) => s + get(u), 0);
      expect(get(p)).toBeCloseTo(lguSum, 0);
      expect(get({ ...p, facts: viaBarangays })).toBeCloseTo(lguSum, 0);
    }
    expect(p.facts.barangays).toBe(province.barangays.length);
    expect(province.barangays.length).toBeGreaterThan(600);
  });

  it('LGU totals match the pipeline’s own LGU files', () => {
    for (const slug of ['bacolod', 'kabankalan', 'talisay']) {
      const u = province.lgus.find((x) => x.lgu === slug)!;
      const b = province.bundles.get(slug)!;
      expect(u.facts.buildings).toBe(b.analytics!.citywide.building_count);
      // Electricity totals: the LGU file's own sums.
      expect(u.facts.el.buildings.reduce((s, v) => s + v, 0)).toBe(b.electrification!.buildings.reduce((s, v) => s + v, 0));
    }
  });

  it('derives ratios from counts', () => {
    const f = emptyFacts(2);
    f.areaKm2 = 2;
    f.buildings = 100;
    f.population = 500;
    f.withResidents = 50;
    f.footprintM2 = 200_000;
    f.ages = [50, 100, 100, 200, 50];
    const x = derive(f);
    expect(x.buildingDensity).toBe(50);
    expect(x.popDensity).toBe(250);
    expect(x.coveragePct).toBeCloseTo(10);
    expect(x.residentsPerHome).toBe(10);
    expect(x.childrenPct).toBeCloseTo(30);
    expect(x.seniorsPct).toBeCloseTo(10);
  });

  it('ranks ignore zero values', () => {
    const mk = (v: number) => ({ facts: { ...emptyFacts(), population: v } }) as ReportUnit;
    const peers = [mk(0), mk(5), mk(10)];
    expect(rankAmong(peers, peers[0], (u) => u.facts.population)).toBeUndefined();
    expect(rankAmong(peers, peers[1], (u) => u.facts.population)).toEqual({ rank: 2, of: 3 });
  });

  it('falls back one level when the scope is unknown', () => {
    expect(resolveScope(province, { level: 'barangay', lgu: 'talisay', barangay: 'Nowhere' }).scope).toEqual({ level: 'lgu', lgu: 'talisay' });
    expect(resolveScope(province, { level: 'lgu', lgu: 'atlantis' }).scope).toEqual({ level: 'province' });
  });
});

describe('topic reports', () => {
  const scopes = [
    { level: 'province' as const },
    { level: 'lgu' as const, lgu: 'talisay' },
    { level: 'lgu' as const, lgu: 'kabankalan' },
    { level: 'barangay' as const, lgu: 'bacolod', barangay: province.lgus.find((u) => u.lgu === 'bacolod')!.children[0].name },
  ];

  it('every topic builds at every scope, with tiles, and exports', () => {
    for (const scope of scopes) {
      const data = resolveScope(province, scope);
      const ctx = data.bundle ? lguContext(data.bundle, scope.level === 'barangay' ? data.subject.name : null) : null;
      for (const t of TOPICS) {
        const views = t.views?.(data.subject.level) ?? [{ id: 'main' }];
        for (const v of views) {
          const roads = t.needs?.roads && data.scope.lgu ? read<RoadInventoryFile>(data.scope.lgu, 'road_inventory.json') : undefined;
          const roadIndex = t.needs?.roads && scope.level === 'province' ? read<RoadInventoryIndex>('_region', 'road_inventory_index.json') : undefined;
          const out = t.build({ data, ctx, view: v.id, isActivePlace: false, roads, roadIndex });
          expect(out.title.length).toBeGreaterThan(0);
          expect(reportToCsv(out)).toContain(out.title);
          expect(reportToHtml(out)).toContain('<h1>');
          // Roads has no tiles for an LGU without an inventory yet, or at province scope without the rollup.
          const noRoadData = t.id === 'roads' && (scope.level === 'province' ? !roadIndex : !roads);
          if ((v.id === 'main' || v.id === 'purpose') && !noRoadData) expect(out.sections[0].tiles?.length, `${t.id} @ ${scope.level}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('province tables list every LGU with drill-down ids', () => {
    const data = resolveScope(province, { level: 'province' });
    const out = TOPICS.find((t) => t.id === 'overview')!.build({ data, ctx: null, view: null, isActivePlace: false });
    const table = out.sections.find((s) => s.table?.rowIds)!.table!;
    expect(table.rows).toHaveLength(32);
    expect(table.rowIds).toContain('bacolod');
  });

  it.skipIf(!existsSync('public/data/_region/road_inventory_index.json'))('province roads table lists every LGU with drill-down ids', () => {
    const data = resolveScope(province, { level: 'province' });
    const roadIndex = read<RoadInventoryIndex>('_region', 'road_inventory_index.json');
    const out = TOPICS.find((t) => t.id === 'roads')!.build({ data, ctx: null, view: 'main', isActivePlace: false, roadIndex });
    const table = out.sections.find((s) => s.heading === 'LGUs side by side')!.table!;
    expect(table.rows).toHaveLength(roadIndex!.places.length);
    expect(table.rowIds).toContain('bacolod');
    expect(table.rowIds!.every((id) => id !== null)).toBe(true);
    expect(out.sections[0].tiles![0].value).toMatch(/km$/);
  });

  it('barangay tiles carry ranks in the LGU and the province', () => {
    const data = resolveScope(province, scopes[3]);
    const ctx = lguContext(data.bundle!, data.subject.name);
    const out = TOPICS[0].build({ data, ctx, view: null, isActivePlace: false });
    expect(out.sections[0].tiles![0].sub).toMatch(/#\d+ of \d+ in Bacolod City · #\d+ of \d+ in province/);
  });

  it('LGU scope keeps the LGU report sections', () => {
    const data = resolveScope(province, { level: 'lgu', lgu: 'kabankalan' });
    const ctx = lguContext(data.bundle!, null);
    const out = TOPICS.find((t) => t.id === 'electricity')!.build({ data, ctx, view: null, isActivePlace: false });
    expect(out.sections.map((s) => s.heading)).toContain('By barangay');
    expect(out.caveats.join(' ')).not.toContain('RDO 77');
  });
});
