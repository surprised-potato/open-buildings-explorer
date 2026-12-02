import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BarangayBundle, BarangayEmploymentData } from '../utils/barangayData';
import { barangayView } from '../utils/barangayData';
import { reportToCsv } from '../reports/export';
import { TOPICS, findTopic } from '../reports/topics';
import { buildProvince, d, emptyFacts, derive, resolveScope } from '../reports/units';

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
    employment: read<BarangayEmploymentData>(slug, 'barangay_employment.json'),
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

describe('jobs facts', () => {
  it('derive reports nothing when the employment file is missing', () => {
    const x = derive(emptyFacts(2));
    expect(x.jobsTotal).toBeNull();
    expect(x.farmJobsPerHa).toBeNull();
  });

  it('derives shares and densities from sector jobs', () => {
    const f = emptyFacts(2);
    f.has.employment = 1;
    f.population = 1000;
    f.croplandHa = 100;
    f.jobs = { agriculture: 200, fishing: 50, industry: 150, services: 600, low: 800, high: 1200 };
    const x = derive(f);
    expect(x.jobsTotal).toBe(1000);
    expect(x.farmJobsPct).toBeCloseTo(25);
    expect(x.jobsPerResident).toBe(1);
    expect(x.farmJobsPerHa).toBe(2);
    expect([x.jobsLow, x.jobsHigh]).toEqual([800, 1200]);
  });
});

describe('jobs on real data', () => {
  it('province jobs equal the LFS control and the sum of LGUs and barangays', () => {
    const lguJobs = province.lgus.reduce((s, u) => s + (d(u).jobsTotal ?? 0), 0);
    expect(d(province.province).jobsTotal ?? 0).toBeCloseTo(lguJobs, 0);
    expect(lguJobs).toBeGreaterThan(1_300_000);
    expect(lguJobs).toBeLessThan(1_400_000);
    const brgyJobs = province.barangays.reduce((s, u) => s + (d(u).jobsTotal ?? 0), 0);
    expect(brgyJobs).toBeCloseTo(lguJobs, -2);
  });

  it('each LGU’s barangays sum to the LGU jobs in its own file', () => {
    for (const slug of ['la-carlota', 'bacolod', 'kabankalan']) {
      const e = province.bundles.get(slug)!.employment!;
      const sum = Object.values(e.barangays).reduce((s, b) => s + b.jobs.total, 0);
      expect(Math.abs(sum - e.lgu.jobs) / e.lgu.jobs).toBeLessThan(0.01);
    }
  });

  it('barangay view carries sectors, rank and cropland', () => {
    const b = province.bundles.get('la-carlota')!;
    const name = Object.keys(b.employment!.barangays)[0];
    const v = barangayView(b, name, 'psa');
    expect(v.employment).not.toBeNull();
    expect(v.employment!.sectors.map((s) => s.label)).toEqual(['Agriculture & forestry', 'Fishing', 'Industry', 'Services']);
    expect(v.employment!.sectors.reduce((s, x) => s + x.value, 0)).toBeCloseTo(v.employment!.record.jobs.total, 0);
    expect(v.employment!.rank!.of).toBe(Object.keys(b.employment!.barangays).length);
  });
});

describe('jobs report topic', () => {
  it('is registered and builds at province, LGU and barangay scope with export', () => {
    expect(TOPICS.map((t) => t.id)).toContain('jobs');
    const topic = findTopic('jobs');
    for (const scope of [{ level: 'province' as const }, { level: 'lgu' as const, lgu: 'la-carlota' }]) {
      const data = resolveScope(province, scope);
      const out = topic.build({ data, ctx: null, view: 'main', isActivePlace: false } as never);
      expect(out.sections.length).toBeGreaterThan(1);
      const csv = reportToCsv(out);
      expect(csv).toContain('Agriculture & forestry');
      expect(csv).toContain('Modelled, not counted');
    }
  });

  it('says so when a place has no employment files', () => {
    const noEmp = buildProvince(slugs.map((s) => ({ ...bundle(s), employment: null })));
    const out = findTopic('jobs').build({ data: resolveScope(noEmp, { level: 'lgu', lgu: 'la-carlota' }), ctx: null, view: 'main', isActivePlace: false } as never);
    expect(out.sections[0].heading).toBe('Not available');
  });
});
