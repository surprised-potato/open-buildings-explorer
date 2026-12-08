/**
 * Everything known about the barangays of one LGU, from the per-LGU JSON files, joined into plain numbers and
 * series for the building and barangay inspectors. Loading is cached per LGU (a few hundred kB per LGU).
 */
import type { BarangayAnalyticsDataset, BarangayAnalyticsItem, PopulationSource } from '../layers/types';
import type { PropertyData, PurposeMixData } from '../reports/types';
import type { BuildingElectrificationMeta } from './buildingElectrification';
import type { BuildingFirstSeenMeta } from './buildingFirstSeen';
import type { BuildingPopulationMeta } from './buildingPopulation';
import { placeFile, type PlaceMeta } from './place';
import { cachedByPlace } from './placeCache';
import type { BarangaySmvData } from './smv';

export interface LandcoverData {
  classes?: Record<string, string>;
  barangays: Record<string, Record<string, number>>;
}

/** Modelled jobs by sector (scripts/build_barangay_employment.py; docs/employment-methodology.md). */
export interface EmploymentSectors {
  agriculture_forestry: number;
  fishing: number;
  industry: number;
  services: number;
  total: number;
}

export interface BarangayEmploymentRecord {
  cropland_ha: number;
  fishing_cells: number;
  population: number;
  jobs: EmploymentSectors;
  jobs_low?: EmploymentSectors;
  jobs_high?: EmploymentSectors;
  jobs_per_resident: number | null;
  farm_jobs_per_ha: number | null;
}

export interface BarangayEmploymentData {
  path: string;
  source?: string;
  industry_services_split?: string;
  lgu: {
    jobs: number;
    employed_residents?: number;
    registered_jobs?: number;
    cropland_ha?: number;
    sector_jobs: Omit<EmploymentSectors, 'total'>;
    agriculture_forestry_per_cropland_ha?: number | null;
    range?: { low: { jobs: number }; high: { jobs: number } };
  };
  barangays: Record<string, BarangayEmploymentRecord>;
}

export interface BarangayBundle {
  slug: string;
  analytics: BarangayAnalyticsDataset | null;
  demographics: PurposeMixData['demographics'] | null;
  demand: PurposeMixData['demand'] | null;
  typology: PurposeMixData['typology'];
  landcover: LandcoverData | null;
  /** barangay_employment.json; absent for bundles built before the employment stage. */
  employment?: BarangayEmploymentData | null;
  property: PropertyData | null;
  electrification: BuildingElectrificationMeta | null;
  firstSeen: BuildingFirstSeenMeta | null;
  population: BuildingPopulationMeta | null;
  /** place.json: display name, kind (city / municipality), bbox. */
  place: PlaceMeta | null;
  /** manifest.json: pipeline counts (height sources, classification, POI matching). */
  manifest: LguManifest | null;
  /** barangay_smv.json: Bacolod's proposed 2028 SMV per barangay; absent for other LGUs. */
  smv?: BarangaySmvData | null;
  /** building_zonal.json: zonal match tiers for the whole LGU. */
  zonal: { available?: boolean; tierCounts?: number[]; tierLabels?: string[] } | null;
}

export interface LguManifest {
  counts: Record<string, number | Record<string, number>>;
}

const bundles = new Map<string, Promise<BarangayBundle>>();
/** Bundles loaded for a province-wide report stay loaded (32 LGUs, about 2 MB), outside the LRU above. */
const pinned = new Map<string, Promise<BarangayBundle>>();

/** Fetch the barangay files of one LGU (missing files become null). `pin` keeps it out of the small LRU. */
export function loadBarangayBundle(base: string, slug: string, opts: { pin?: boolean } = {}): Promise<BarangayBundle> {
  const held = pinned.get(slug);
  if (held) return held;
  if (opts.pin) {
    const p = bundles.get(slug) ?? fetchBundle(base, slug);
    pinned.set(slug, p);
    return p;
  }
  return cachedByPlace(bundles, slug, () => fetchBundle(base, slug));
}

function fetchBundle(base: string, slug: string): Promise<BarangayBundle> {
  return (async () => {
    const get = <T>(name: string): Promise<T | null> =>
      fetch(`${base}${placeFile(name, slug)}`)
        .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
        .catch(() => null);
    const [analytics, demographics, demand, typology, landcover, property, electrification, firstSeen, population, place, manifest, zonal, employment, smv] =
      await Promise.all([
        get<BarangayAnalyticsDataset>('barangay_analytics.json'),
        get<PurposeMixData['demographics']>('barangay_demographics.json'),
        get<PurposeMixData['demand']>('barangay_demand.json'),
        get<NonNullable<PurposeMixData['typology']>>('barangay_typology.json'),
        get<LandcoverData>('barangay_landcover.json'),
        get<PropertyData>('barangay_property.json'),
        get<BuildingElectrificationMeta>('building_electrification.json'),
        get<BuildingFirstSeenMeta>('building_first_seen.json'),
        get<BuildingPopulationMeta>('building_population.json'),
        get<PlaceMeta>('place.json'),
        get<LguManifest>('manifest.json'),
        get<BarangayBundle['zonal']>('building_zonal.json'),
        get<BarangayEmploymentData>('barangay_employment.json'),
        get<BarangaySmvData>('barangay_smv.json'),
      ]);
    return { slug, analytics, demographics, demand, typology, landcover, employment, property, electrification, firstSeen, population, place, manifest, zonal, smv };
  })();
}

export interface Rank {
  rank: number;
  of: number;
}
export interface Slice {
  label: string;
  value: number;
}

export const AGE_LABELS: Record<string, string> = {
  age_0_4: 'Under 5',
  age_5_14: '5–14',
  age_15_24: '15–24',
  age_25_59: '25–59',
  age_60_plus: '60+',
};
export const AGE_BANDS = ['age_0_4', 'age_5_14', 'age_15_24', 'age_25_59', 'age_60_plus'] as const;

/** Electricity classes counted as "dark": likely unelectrified, unelectrified and remote, remote without a score. */
export const DARK_CLASSES = [4, 5, 6];

export const LANDCOVER_LABELS: Record<string, string> = {
  tree_cover: 'Trees',
  shrubland: 'Shrubs',
  grassland: 'Grass',
  cropland: 'Crops',
  built_up: 'Built-up',
  bare: 'Bare',
  water: 'Water',
  wetland: 'Wetland',
  mangrove: 'Mangrove',
  snow_ice: 'Snow / ice',
  moss_lichen: 'Moss',
};

export const EMPLOYMENT_SECTORS: Array<{ key: keyof Omit<EmploymentSectors, 'total'>; label: string }> = [
  { key: 'agriculture_forestry', label: 'Agriculture & forestry' },
  { key: 'fishing', label: 'Fishing' },
  { key: 'industry', label: 'Industry' },
  { key: 'services', label: 'Services' },
];

function employmentView(b: BarangayBundle, name: string): BarangayView['employment'] {
  const e = b.employment;
  const rec = e?.barangays[name];
  if (!e || !rec) return null;
  const all = Object.values(e.barangays);
  const lguFarm = e.lgu.sector_jobs.agriculture_forestry + e.lgu.sector_jobs.fishing;
  const better = all.filter((x) => x.jobs.total > rec.jobs.total).length;
  return {
    record: rec,
    sectors: EMPLOYMENT_SECTORS.map((s) => ({ label: s.label, value: rec.jobs[s.key] })),
    rank: { rank: 1 + better, of: all.length },
    lgu: { jobs: e.lgu.jobs, farmShare: e.lgu.jobs > 0 ? lguFarm / e.lgu.jobs : null, farmJobsPerHa: e.lgu.agriculture_forestry_per_cropland_ha ?? null },
    path: e.path,
    splitNote: e.industry_services_split ?? null,
  };
}

export interface BarangayView {
  name: string;
  lgu: string;
  item: BarangayAnalyticsItem | null;
  /** Number of barangays in the LGU (for "rank n of m"). */
  count: number;
  typeLabel: string | null;
  population: number | null;
  popDensity: number | null;
  buildings: number | null;
  buildingDensity: number | null;
  areaKm2: number | null;
  /** Residents per building with residents (census-matched). */
  residentsPerHome: number | null;
  ranks: { population?: Rank; buildings?: Rank; density?: Rank; value?: Rank; dark?: Rank };
  /** Buildings by class: this barangay and the whole LGU, same labels. */
  classMix: { labels: string[]; mine: number[]; lgu: number[] } | null;
  ages: Slice[] | null;
  /** Buildings by first-seen year (codes 1-8: "By 2016" ... "2023"); index = code - 1. */
  years: Slice[] | null;
  newSites: number | null;
  landcover: Slice[] | null;
  /** Modelled jobs by sector and cropland for this barangay, with the LGU's figures for comparison. */
  employment: {
    record: BarangayEmploymentRecord;
    sectors: Slice[];
    rank: Rank | undefined;
    lgu: { jobs: number; farmShare: number | null; farmJobsPerHa: number | null };
    path: string;
    splitNote: string | null;
  } | null;
  value: { land: number; structure: number; total: number; byGroup: Array<{ label: string; buildings: number; total: number }> } | null;
  electricity: {
    classes: Array<{ label: string; cls: number; buildings: number; people: number }>;
    darkPeople: number;
    darkBuildings: number;
    litShare: Array<{ year: number; share: number | null }>;
    lguLitShare: Array<{ year: number; share: number | null }>;
  } | null;
  surge: { bands: Array<{ label: string; residents: number; buildings: number; value: number }>; residentsReached: number; valueReached: number } | null;
  /** Trip purpose shares [work, school, other]: this barangay and the LGU. */
  purpose: { mine: number[]; lgu: number[] } | null;
  pois: Slice[];
  zonal: { resMedian: number | null; resMax: number | null; comMedian: number | null; comMax: number | null } | null;
  meanHeight: number | null;
  lowLyingPct: number | null;
}

function rankOf<T>(rows: T[], mine: T | undefined, get: (r: T) => number | null | undefined): Rank | undefined {
  if (!mine) return undefined;
  const v = get(mine);
  // No rank for zero: "#1 of 61" would mean nothing when most barangays tie at none.
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return undefined;
  const vals = rows.map(get).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return { rank: vals.filter((x) => x > v).length + 1, of: vals.length };
}

const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);

/** Join one barangay's numbers from the bundle. Sections whose file is missing come back null. */
export function barangayView(b: BarangayBundle, name: string, source: PopulationSource = 'psa'): BarangayView {
  const items = b.analytics?.barangays ?? [];
  const item = items.find((x) => x.name === name) ?? null;
  const city = b.analytics?.citywide;
  const pop = b.population?.perBarangay[name];
  const demo = b.demographics?.barangays[name];
  const population = item?.population ?? demo?.population ?? pop?.population ?? null;

  const classLabels = ['Residential', 'Commercial', 'Mixed use', 'Industrial', 'Civic', 'Other'];
  const classMix =
    item && city
      ? {
          labels: classLabels,
          mine: [
            item.residential_count,
            item.commercial_count,
            item.mixed_use_count,
            item.industrial_count,
            item.civic_edu_health_count,
            Math.max(0, item.building_count - item.residential_count - item.commercial_count - item.mixed_use_count - item.industrial_count - item.civic_edu_health_count),
          ],
          lgu: [
            city.residential_count,
            city.commercial_count,
            city.mixed_use_count,
            city.industrial_count,
            city.civic_edu_health_count,
            Math.max(0, city.building_count - city.residential_count - city.commercial_count - city.mixed_use_count - city.industrial_count - city.civic_edu_health_count),
          ],
        }
      : null;

  const ages: Slice[] | null = demo
    ? AGE_BANDS.map((k) => ({ label: AGE_LABELS[k], value: demo[k] ?? 0 }))
    : pop && population !== null
      ? AGE_BANDS.map((k) => ({ label: AGE_LABELS[k], value: Math.round(population * (pop.age_shares[k] ?? 0)) }))
      : null;

  const fs = b.firstSeen?.perBarangay[name];
  const years: Slice[] | null = fs && b.firstSeen ? fs.byCode.slice(1).map((v, i) => ({ label: b.firstSeen!.codes[i + 1] ?? '', value: v })) : null;

  const lc = b.landcover?.barangays[name];
  const landcover: Slice[] | null = lc
    ? Object.entries(lc)
        .filter(([, v]) => v > 0)
        .sort((x, y) => y[1] - x[1])
        .map(([k, v]) => ({ label: LANDCOVER_LABELS[k] ?? k, value: v }))
    : null;

  const emp = employmentView(b, name);

  const prop = b.property?.barangays[name];
  const value = prop
    ? {
        land: prop.land,
        structure: prop.structure,
        total: prop.land + prop.structure,
        byGroup: Object.entries(prop.byGroup).map(([k, g]) => ({ label: k[0].toUpperCase() + k.slice(1), buildings: g.buildings, total: g.total })),
      }
    : null;

  const el = b.electrification?.perBarangay[name];
  const peopleKey = source === 'worldpop' ? 'peopleWorldpop' : 'peoplePsa';
  const electricity =
    el && b.electrification
      ? {
          classes: b.electrification.classes.map((label, cls) => ({ label, cls, buildings: el.buildings[cls] ?? 0, people: el[peopleKey][cls] ?? 0 })),
          darkPeople: sum(DARK_CLASSES.map((c) => el[peopleKey][c] ?? 0)),
          darkBuildings: sum(DARK_CLASSES.map((c) => el.buildings[c] ?? 0)),
          litShare: b.electrification.years.map((year, i) => ({ year, share: el.litShareByYear[i] ?? null })),
          lguLitShare: b.electrification.years.map((year, i) => ({ year, share: b.electrification!.litShareByYear[i] ?? null })),
        }
      : null;

  const surgeLabels = b.property?.surgeLabels ?? b.population?.surgeLabels ?? [];
  const surge =
    (prop?.surge || pop?.surge_residents) && surgeLabels.length
      ? {
          bands: surgeLabels.map((label, i) => ({
            label,
            residents: pop?.surge_residents[i] ?? 0,
            buildings: prop?.surge?.[i] ?? 0,
            value: prop?.surgeValue?.[i] ?? 0,
          })),
          residentsReached: sum((pop?.surge_residents ?? []).slice(1)),
          valueReached: sum((prop?.surgeValue ?? []).slice(1)),
        }
      : null;

  const dm = b.demand?.barangays[name];
  const purpose =
    dm && b.demand
      ? {
          mine: [dm.mix.hbw ?? 0, dm.mix.hbe ?? 0, dm.mix.hbo ?? 0],
          lgu: [b.demand.meta.cityShares.hbw ?? 0, b.demand.meta.cityShares.hbe ?? 0, b.demand.meta.cityShares.hbo ?? 0],
        }
      : null;

  const elRows = Object.entries(b.electrification?.perBarangay ?? {});
  const darkOf = (e: (typeof elRows)[number]) => sum(DARK_CLASSES.map((c) => e[1][peopleKey][c] ?? 0));
  const propRows = Object.values(b.property?.barangays ?? {});

  return {
    name,
    lgu: b.slug,
    item,
    count: items.length,
    typeLabel: b.typology?.barangays[name]?.label ?? null,
    population,
    popDensity: item?.pop_density_per_km2 ?? (population !== null && item ? population / item.area_km2 : null),
    buildings: item?.building_count ?? prop?.buildings ?? null,
    buildingDensity: item?.building_density_per_km2 ?? null,
    areaKm2: item?.area_km2 ?? null,
    residentsPerHome: pop && pop.buildings_with_residents > 0 ? pop.population / pop.buildings_with_residents : null,
    ranks: {
      population: rankOf(items, item ?? undefined, (x) => x.population),
      buildings: rankOf(items, item ?? undefined, (x) => x.building_count),
      density: rankOf(items, item ?? undefined, (x) => x.building_density_per_km2),
      value: rankOf(propRows, prop, (x) => x.land + x.structure),
      dark: rankOf(elRows, elRows.find(([k]) => k === name), darkOf),
    },
    classMix,
    ages,
    years,
    newSites: fs?.newSites ?? null,
    landcover,
    employment: emp,
    value,
    electricity,
    surge,
    purpose,
    pois: item
      ? Object.entries(item.poi_by_category)
          .sort((x, y) => y[1] - x[1])
          .map(([label, value]) => ({ label, value }))
      : [],
    zonal: item
      ? {
          resMedian: item.zonal_res_median ?? null,
          resMax: item.zonal_res_max ?? null,
          comMedian: item.zonal_com_median ?? null,
          comMax: item.zonal_com_max ?? null,
        }
      : null,
    meanHeight: item?.mean_height_m ?? null,
    lowLyingPct: item?.low_lying_pct ?? null,
  };
}

export interface CompareRow {
  label: string;
  building: number;
  barangay: number;
  unit: string;
}

/** This building against its barangay's typical building: residents per home, height, zonal value. */
export function buildingVsBarangay(
  view: BarangayView,
  b: { residents: number | null; height: number | null; zonal: number | null; commercial: boolean }
): CompareRow[] {
  const rows: CompareRow[] = [];
  if (b.residents !== null && b.residents > 0 && view.residentsPerHome) {
    rows.push({ label: 'Residents', building: b.residents, barangay: view.residentsPerHome, unit: '' });
  }
  if (b.height !== null && view.meanHeight) {
    rows.push({ label: 'Height', building: b.height, barangay: view.meanHeight, unit: ' m' });
  }
  const zMed = b.commercial ? view.zonal?.comMedian ?? view.zonal?.resMedian : view.zonal?.resMedian;
  if (b.zonal !== null && zMed) {
    rows.push({ label: 'Zonal ₱/m²', building: b.zonal, barangay: zMed, unit: '' });
  }
  return rows;
}
