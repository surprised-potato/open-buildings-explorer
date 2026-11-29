import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BarList, Columns, StackBar } from '../components/inspector/charts';
import { barangayView, buildingVsBarangay, type BarangayBundle } from '../utils/barangayData';

const item = (name: string, population: number, buildings: number) => ({
  id: name,
  name,
  centroid: [0, 0] as [number, number],
  bbox: [0, 0, 1, 1] as [number, number, number, number],
  area_km2: 2,
  building_count: buildings,
  building_density_per_km2: buildings / 2,
  footprint_m2: 0,
  built_coverage_pct: 0,
  est_gfa_m2: 0,
  mean_height_m: 6,
  max_height_m: 20,
  commercial_count: 10,
  commercial_share_pct: 0,
  mixed_use_count: 0,
  residential_count: buildings - 10,
  industrial_count: 0,
  civic_edu_health_count: 0,
  unknown_count: 0,
  poi_count: 3,
  poi_density_per_km2: 1,
  poi_by_category: { food: 2, retail: 1 },
  mean_elev_m: 5,
  min_elev_m: 1,
  max_elev_m: 9,
  low_lying_pct: 12,
  green_space_pct: 1,
  top_hubs: [],
  population,
  zonal_res_median: 4000,
});

const bundle: BarangayBundle = {
  slug: 'x',
  place: null,
  manifest: null,
  zonal: null,
  analytics: {
    generated_at: '2026-01-01',
    citywide: {
      barangays: 2, area_km2: 4, building_count: 300, footprint_m2: 0, built_coverage_pct: 0, est_gfa_m2: 0,
      commercial_count: 20, commercial_share_pct: 0, mixed_use_count: 0, residential_count: 280, industrial_count: 0,
      civic_edu_health_count: 0, poi_count: 6, mean_elev_m: 5, low_lying_pct: 0, green_space_pct: 0,
    },
    barangays: [item('A', 1000, 100), item('B', 3000, 200)],
  },
  demographics: { barangays: { A: { population: 1000, age_0_4: 100, age_5_14: 200, age_15_24: 200, age_25_59: 400, age_60_plus: 100 } } },
  demand: null,
  typology: { barangays: { A: { type: 'core', label: 'Urban core' } } },
  landcover: { barangays: { A: { tree_cover: 30, built_up: 70, water: 0 } } },
  property: null,
  electrification: {
    source: '', citation: '', method: '', note: '',
    classes: ['No data', 'Built after 2020', 'Likely electrified', 'Uncertain', 'Likely unelectrified', 'Unelectrified, remote', 'Remote, no settlement score'],
    thresholds: { lit: 0.5, unlit: 0.2, remoteM: 1000, bufferM: 15, clusterM: 250 },
    years: [2019, 2020], clusters: 0,
    buildings: [], peoplePsa: [], peopleWorldpop: [], litShareByYear: [0.9, 0.95],
    perBarangay: {
      A: { buildings: [0, 0, 80, 5, 10, 3, 2], peoplePsa: [0, 0, 800, 50, 100, 30, 20], peopleWorldpop: [0, 0, 700, 40, 90, 20, 10], litShareByYear: [0.8, 0.85] },
      B: { buildings: [0, 0, 200, 0, 0, 0, 0], peoplePsa: [0, 0, 3000, 0, 0, 0, 0], peopleWorldpop: [0, 0, 3000, 0, 0, 0, 0], litShareByYear: [1, 1] },
    },
  },
  firstSeen: null,
  population: {
    source: '', method: '', note: '', residentScale: 10, barangays: ['A'], ageBands: [], surgeLabels: ['Not reached', 'Surge 2-3 m'],
    perBarangay: { A: { population: 1000, buildings: 100, buildings_with_residents: 80, age_shares: {}, surge_residents: [900, 100] } },
    population: 1000, placed: 1000, unplacedPopulation: 0,
  },
};

describe('barangay view', () => {
  const v = barangayView(bundle, 'A');

  it('joins the files and ranks against the other barangays', () => {
    expect(v.population).toBe(1000);
    expect(v.typeLabel).toBe('Urban core');
    expect(v.ranks.population).toEqual({ rank: 2, of: 2 });
    expect(v.ranks.dark).toEqual({ rank: 1, of: 2 });
    expect(v.residentsPerHome).toBeCloseTo(12.5);
  });

  it('sums the dark classes and keeps the age bands', () => {
    expect(v.electricity?.darkPeople).toBe(150);
    expect(v.electricity?.darkBuildings).toBe(15);
    expect(barangayView(bundle, 'A', 'worldpop').electricity?.darkPeople).toBe(120);
    expect(v.ages?.reduce((s, a) => s + a.value, 0)).toBe(1000);
    expect(v.landcover?.map((l) => l.label)).toEqual(['Built-up', 'Trees']);
    expect(v.surge?.residentsReached).toBe(100);
  });

  it('leaves sections null when their file is missing', () => {
    expect(v.value).toBeNull();
    expect(v.years).toBeNull();
    expect(v.purpose).toBeNull();
    const empty = barangayView({ ...bundle, analytics: null, demographics: null, population: null }, 'A');
    expect(empty.population).toBeNull();
    expect(empty.classMix).toBeNull();
  });

  it('compares a building with its barangay', () => {
    const rows = buildingVsBarangay(v, { residents: 25, height: 3, zonal: 8000, commercial: false });
    expect(rows.map((r) => r.label)).toEqual(['Residents', 'Height', 'Zonal ₱/m²']);
    expect(rows[0].barangay).toBeCloseTo(12.5);
    expect(rows[2].barangay).toBe(4000);
    expect(buildingVsBarangay(v, { residents: 0, height: null, zonal: null, commercial: false })).toEqual([]);
  });
});

describe('inspector charts', () => {
  it('scales bars to the largest value and marks the highlight', () => {
    const { container } = render(
      <BarList ariaLabel="test bars" highlight={1} items={[{ label: 'a', value: 5 }, { label: 'b', value: 10 }]} />
    );
    const fills = container.querySelectorAll<HTMLElement>('.insp-bar-fill');
    expect(fills[0].style.width).toBe('50%');
    expect(fills[1].style.width).toBe('100%');
    expect(container.querySelectorAll('.insp-bar-row')[1].className).toContain('hl');
    expect(screen.getByRole('img', { name: 'test bars' })).toBeTruthy();
  });

  it('labels the highlighted column', () => {
    const { container } = render(
      <Columns ariaLabel="cols" highlight={0} items={[{ label: '16', value: 2 }, { label: '17', value: 8 }]} />
    );
    const cols = container.querySelectorAll('.insp-col');
    expect(cols[0].className).toContain('hl');
    expect(cols[0].querySelector('.insp-col-value')?.textContent).toBe('2');
  });

  it('shows each segment share in the legend', () => {
    render(<StackBar ariaLabel="mix" series={['Land', 'Structure']} rows={[{ label: 'v', values: [1, 3] }]} />);
    expect(screen.getByText('25%')).toBeTruthy();
    expect(screen.getByText('75%')).toBeTruthy();
  });
});
