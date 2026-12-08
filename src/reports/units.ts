/**
 * One model for every report scope. A barangay's raw counts come from its LGU's files; an LGU is the sum of its
 * barangays and the province the sum of its LGUs. Only additive counts are stored, and every ratio is derived in
 * one place (derive), so the province, an LGU and a barangay always agree.
 */
import type { BarangayAnalyticsItem } from '../layers/types';
import { AGE_BANDS, LANDCOVER_LABELS, DARK_CLASSES, loadBarangayBundle, type BarangayBundle } from '../utils/barangayData';
import { loadPlaceIndex } from '../utils/place';
import { DISTRICTS, utilityGroups, type Group, type GroupLevel } from '../indicators/groupings';
import { lguElectionFacts, sumElections, sumVote25, vote25Of, withNativeTotals, type Barangays2025File, type ElectionFacts, type ElectionsFile, type Vote25 } from './elections';

export type ScopeLevel = 'province' | 'lgu' | 'barangay';
/** Report scopes plus the LGU groupings (congressional districts, utility areas), which exist only as roll-ups. */
export type UnitLevel = ScopeLevel | GroupLevel;

export interface ReportScope {
  level: ScopeLevel;
  /** LGU slug, for the LGU and barangay levels. */
  lgu?: string;
  /** Barangay name, for the barangay level. */
  barangay?: string;
}

/** Building classes in display order; "Unclassified" is the pipeline's unknown class. */
export const CLASS_LABELS = ['Residential', 'Commercial', 'Mixed use', 'Industrial', 'Civic / education / health', 'Other', 'Unclassified'];
export const PURPOSE_LABELS = ['Work', 'School', 'Other'];

export interface UnitFacts {
  barangays: number;
  areaKm2: number;
  buildings: number;
  footprintM2: number;
  gfaM2: number;
  /** Sum of mean height x footprint, for a footprint-weighted mean height. */
  heightFootprint: number;
  /** Buildings per CLASS_LABELS entry. */
  classes: number[];
  population: number;
  worldpop: number;
  withResidents: number;
  /** Residents per AGE_BANDS entry. */
  ages: number[];
  /** km² per land-cover class (WorldCover keys). */
  landcoverKm2: Record<string, number>;
  greenKm2: number;
  lowLyingKm2: number;
  /** Modelled jobs by sector (central, low, high) and WorldCover cropland hectares. */
  jobs: { agriculture: number; fishing: number; industry: number; services: number; low: number; high: number };
  croplandHa: number;
  /** Sum of mean elevation x area over the area that has elevation, and that area. */
  elevArea: number;
  elevAreaKm2: number;
  elevMin: number | null;
  elevMax: number | null;
  pois: Record<string, number>;
  poiCount: number;
  value: {
    buildings: number;
    land: number;
    structure: number;
    tiers: number[];
    byGroup: Record<string, { buildings: number; total: number }>;
    lowLying: number;
    lowLyingValue: number;
    withElev: number;
    surge: number[];
    surgeValue: number[];
  };
  surgeResidents: number[];
  el: {
    buildings: number[];
    peoplePsa: number[];
    peopleWp: number[];
    /** Per year: sum of lit share x scored buildings, and the scored buildings that had a share. */
    litW: number[];
    litN: number[];
  };
  /** Buildings per first-seen code (0 = no 2023 signal, 1 = by 2016, 2..8 = 2017..2023). */
  firstSeen: number[];
  newSites: number;
  /** Expected daily trip productions per purpose [work, school, other]. */
  trips: number[];
  /** PSA 2020 census population (for growth to 2024). */
  population2020: number;
  /** Estimated households, and households in poverty, with a car, with piped water (level 3), with basic sanitation
   *  (NOSEPT 2022 LGU figures spread over barangays; meaningful as LGU totals). */
  households: number;
  poorHouseholds: number;
  carHouseholds: number;
  pipedHouseholds: number;
  sanitationHouseholds: number;
  /** School pupils (DepEd LGU totals split over schools) and hospital beds, by the barangay of the building. */
  pupils: number;
  beds: number;
  /** Estimated electricity use, MWh per year (_region/power_use.json). */
  mwh: number;
  /** Number of barangays that had each data file. */
  has: { analytics: number; population: number; property: number; surge: number; el: number; firstSeen: number; demand: number; landcover: number; employment: number; socio: number; power: number; smv: number };
  /** Bacolod's proposed 2028 SMV rows (₱/m²): street rows' 2028 and 2017 values and % changes, subdivisions' 2028 values,
   *  and the BIR zonal commercial median of each barangay, for LGU or province medians. */
  smv: { com28: number[]; com17: number[]; comChg: number[]; sd28: number[]; birCom: number[] };
}

/** Figures that exist only per LGU (no barangay split): roads and the province travel model. */
export interface LguExtra {
  roadKm: number;
  roadKmMajor: number;
  bridges: number;
  /** Daily person trips leaving for, arriving from, and staying inside the LGU (province travel model). */
  tripsOut: number;
  tripsIn: number;
  tripsInternal: number;
}

/** Province-wide files that add to the per-LGU bundles. */
export interface RegionalInputs {
  /** MWh per barangay per LGU (sum of the classes), from _region/power_use.json. */
  mwhByBarangay?: Record<string, Record<string, number>>;
  extras?: Record<string, LguExtra>;
  /** Utility franchise areas and each utility's own sales (MWh, all classes): the native unit of electricity use. */
  utilities?: Group[];
  utilityMwh?: Record<string, number>;
  /** Province LTO registrations (NOSEPT 2022 Tables 12.1-12.3): the native unit of vehicle figures. */
  vehicles?: ProvinceVehicles | null;
  /** Election results per LGU (_region/elections.json). */
  elections?: ElectionsFile | null;
  /** 2025 results per barangay from the precinct returns (_region/elections_2025_barangays.json). */
  barangays2025?: Barangays2025File | null;
}

export interface ProvinceVehicles {
  cars: number;
  motorcycles: number;
  year: number;
}

export interface ReportUnit {
  /** "province", the LGU slug, or "slug/barangay name". */
  id: string;
  level: UnitLevel;
  name: string;
  lgu: string | null;
  lguName: string | null;
  /** "city" / "municipality" for LGUs; area type label for barangays. */
  kind: string | null;
  bbox: [number, number, number, number] | null;
  facts: UnitFacts;
  children: ReportUnit[];
  /** The barangay's analytics record (non-additive extras: zonal medians, top streets, hubs). */
  item?: BarangayAnalyticsItem | null;
  /** LGU-only figures (LGU and province units). */
  extra?: LguExtra | null;
  /** Province LTO registrations, on the province unit only. */
  vehicles?: ProvinceVehicles | null;
  /** Election tallies (LGUs, districts and the province; not barangays or utility areas). */
  elections?: ElectionFacts | null;
  /** 2025 turnout and mayor votes from the precinct returns: barangays, summed upward (not utility areas). */
  vote25?: Vote25 | null;
  /** For an LGU: the district and utility area it belongs to (group ids). */
  groups?: Partial<Record<GroupLevel, string>>;
}

const zeros = (n: number) => new Array<number>(n).fill(0);
const addInto = (a: number[], b: number[] | undefined) => {
  if (!b) return a;
  for (let i = 0; i < b.length; i++) a[i] = (a[i] ?? 0) + (b[i] ?? 0);
  return a;
};
const addRec = (a: Record<string, number>, b: Record<string, number> | undefined) => {
  for (const [k, v] of Object.entries(b ?? {})) a[k] = (a[k] ?? 0) + v;
  return a;
};
const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);

export function emptyFacts(years = 8): UnitFacts {
  return {
    barangays: 0,
    areaKm2: 0,
    buildings: 0,
    footprintM2: 0,
    gfaM2: 0,
    heightFootprint: 0,
    classes: zeros(CLASS_LABELS.length),
    population: 0,
    worldpop: 0,
    withResidents: 0,
    ages: zeros(AGE_BANDS.length),
    landcoverKm2: {},
    jobs: { agriculture: 0, fishing: 0, industry: 0, services: 0, low: 0, high: 0 },
    croplandHa: 0,
    greenKm2: 0,
    lowLyingKm2: 0,
    elevArea: 0,
    elevAreaKm2: 0,
    elevMin: null,
    elevMax: null,
    pois: {},
    poiCount: 0,
    value: { buildings: 0, land: 0, structure: 0, tiers: zeros(4), byGroup: {}, lowLying: 0, lowLyingValue: 0, withElev: 0, surge: zeros(5), surgeValue: zeros(5) },
    surgeResidents: zeros(5),
    el: { buildings: zeros(7), peoplePsa: zeros(7), peopleWp: zeros(7), litW: zeros(years), litN: zeros(years) },
    firstSeen: zeros(9),
    newSites: 0,
    trips: zeros(3),
    population2020: 0,
    households: 0,
    poorHouseholds: 0,
    carHouseholds: 0,
    pipedHouseholds: 0,
    sanitationHouseholds: 0,
    pupils: 0,
    beds: 0,
    mwh: 0,
    has: { analytics: 0, population: 0, property: 0, surge: 0, el: 0, firstSeen: 0, demand: 0, landcover: 0, employment: 0, socio: 0, power: 0, smv: 0 },
    smv: { com28: [], com17: [], comChg: [], sd28: [], birCom: [] },
  };
}

/** Raw counts of one barangay, joined from its LGU's files. */
export function barangayFacts(b: BarangayBundle, name: string, regional?: RegionalInputs): { facts: UnitFacts; item: BarangayAnalyticsItem | null } {
  const years = b.electrification?.years.length ?? 8;
  const f = emptyFacts(years);
  f.barangays = 1;
  const item = b.analytics?.barangays.find((x) => x.name === name) ?? null;
  const pop = b.population?.perBarangay[name];
  const demo = b.demographics?.barangays[name];
  if (item) {
    f.has.analytics = 1;
    f.areaKm2 = item.area_km2;
    f.buildings = item.building_count;
    f.footprintM2 = item.footprint_m2;
    f.gfaM2 = item.est_gfa_m2;
    f.heightFootprint = (item.mean_height_m ?? 0) * item.footprint_m2;
    const named = item.residential_count + item.commercial_count + item.mixed_use_count + item.industrial_count + item.civic_edu_health_count;
    f.classes = [
      item.residential_count,
      item.commercial_count,
      item.mixed_use_count,
      item.industrial_count,
      item.civic_edu_health_count,
      Math.max(0, item.building_count - named - item.unknown_count),
      // Unknown can overlap the named counts; cap it so the classes add up to the buildings.
      Math.max(0, Math.min(item.unknown_count, item.building_count - named)),
    ];
    f.greenKm2 = (item.green_space_pct / 100) * item.area_km2;
    f.lowLyingKm2 = (item.low_lying_pct / 100) * item.area_km2;
    if (item.mean_elev_m !== null) {
      f.elevArea = item.mean_elev_m * item.area_km2;
      f.elevAreaKm2 = item.area_km2;
    }
    f.elevMin = item.min_elev_m;
    f.elevMax = item.max_elev_m;
    f.pois = { ...item.poi_by_category };
    f.poiCount = item.poi_count;
    if (item.households !== undefined && item.households !== null) {
      const hh = item.households;
      const part = (pct: number | null | undefined) => (pct === null || pct === undefined ? 0 : (hh * pct) / 100);
      f.has.socio = 1;
      f.households = hh;
      f.poorHouseholds = part(item.poverty_pct);
      f.carHouseholds = part(item.car_hh_pct);
      f.pipedHouseholds = part(item.piped_water_pct);
      f.sanitationHouseholds = part(item.sanitation_pct);
    }
    f.pupils = item.pupils ?? 0;
    f.beds = item.hospital_beds ?? 0;
  }
  const mwh = regional?.mwhByBarangay?.[b.slug];
  if (mwh) {
    f.has.power = 1;
    f.mwh = mwh[name] ?? 0;
  }
  f.population = item?.population ?? demo?.population ?? pop?.population ?? 0;
  if (pop) {
    f.has.population = 1;
    f.worldpop = pop.worldpop ?? 0;
    f.withResidents = pop.buildings_with_residents;
    f.surgeResidents = addInto(zeros(5), pop.surge_residents);
  }
  f.population2020 = demo?.population_2020 ?? 0;
  f.ages = demo
    ? AGE_BANDS.map((k) => demo[k] ?? 0)
    : pop
      ? AGE_BANDS.map((k) => f.population * (pop.age_shares[k] ?? 0))
      : zeros(AGE_BANDS.length);
  const lc = b.landcover?.barangays[name];
  if (lc && item) {
    f.has.landcover = 1;
    for (const [k, v] of Object.entries(lc)) f.landcoverKm2[k] = (v / 100) * item.area_km2;
  }
  const emp = b.employment?.barangays[name];
  if (emp) {
    f.has.employment = 1;
    f.jobs = {
      agriculture: emp.jobs.agriculture_forestry, fishing: emp.jobs.fishing, industry: emp.jobs.industry,
      services: emp.jobs.services, low: emp.jobs_low?.total ?? emp.jobs.total, high: emp.jobs_high?.total ?? emp.jobs.total,
    };
    f.croplandHa = emp.cropland_ha;
  }
  const prop = b.property?.barangays[name];
  if (prop) {
    f.has.property = 1;
    if (prop.surge) f.has.surge = 1;
    f.value = {
      buildings: prop.buildings,
      land: prop.land,
      structure: prop.structure,
      tiers: addInto(zeros(4), prop.tiers),
      byGroup: Object.fromEntries(Object.entries(prop.byGroup).map(([k, g]) => [k, { ...g }])),
      lowLying: prop.lowLying,
      lowLyingValue: prop.lowLyingValue,
      withElev: prop.withElev,
      surge: addInto(zeros(5), prop.surge),
      surgeValue: addInto(zeros(5), prop.surgeValue),
    };
  }
  const smv = b.smv?.barangays[name];
  if (smv && (smv.com || smv.subd)) {
    f.has.smv = 1;
    f.smv = {
      com28: [...(smv.com?.v28 ?? [])],
      com17: [...(smv.com?.v17 ?? [])],
      comChg: [...(smv.com?.chg ?? [])],
      sd28: [...(smv.subd?.v28 ?? [])],
      birCom: item?.zonal_com_median ? [item.zonal_com_median] : [],
    };
  }
  const el = b.electrification?.perBarangay[name];
  if (el) {
    f.has.el = 1;
    f.el.buildings = addInto(zeros(7), el.buildings);
    f.el.peoplePsa = addInto(zeros(7), el.peoplePsa);
    f.el.peopleWp = addInto(zeros(7), el.peopleWorldpop);
    // Scored = buildings that existed by 2020 and had a settlement score (classes 2-5).
    const scored = (el.buildings[2] ?? 0) + (el.buildings[3] ?? 0) + (el.buildings[4] ?? 0) + (el.buildings[5] ?? 0);
    el.litShareByYear.forEach((s, i) => {
      if (s === null || s === undefined) return;
      f.el.litW[i] = s * scored;
      f.el.litN[i] = scored;
    });
  }
  const fs = b.firstSeen?.perBarangay[name];
  if (fs) {
    f.has.firstSeen = 1;
    f.firstSeen = addInto(zeros(9), fs.byCode);
    f.newSites = fs.newSites;
  }
  const dm = b.demand?.barangays[name];
  if (dm) {
    f.has.demand = 1;
    f.trips = [dm.prod.hbw ?? 0, dm.prod.hbe ?? 0, dm.prod.hbo ?? 0];
  }
  return { facts: f, item };
}

/** Add up the facts of several units. */
export function sumFacts(list: UnitFacts[]): UnitFacts {
  const years = list[0]?.el.litW.length ?? 8;
  const out = emptyFacts(years);
  for (const f of list) {
    out.barangays += f.barangays;
    out.areaKm2 += f.areaKm2;
    out.buildings += f.buildings;
    out.footprintM2 += f.footprintM2;
    out.gfaM2 += f.gfaM2;
    out.heightFootprint += f.heightFootprint;
    addInto(out.classes, f.classes);
    out.population += f.population;
    out.worldpop += f.worldpop;
    out.withResidents += f.withResidents;
    addInto(out.ages, f.ages);
    addRec(out.landcoverKm2, f.landcoverKm2);
    for (const k of Object.keys(out.jobs) as Array<keyof UnitFacts['jobs']>) out.jobs[k] += f.jobs[k];
    out.croplandHa += f.croplandHa;
    out.greenKm2 += f.greenKm2;
    out.lowLyingKm2 += f.lowLyingKm2;
    out.elevArea += f.elevArea;
    out.elevAreaKm2 += f.elevAreaKm2;
    if (f.elevMin !== null) out.elevMin = out.elevMin === null ? f.elevMin : Math.min(out.elevMin, f.elevMin);
    if (f.elevMax !== null) out.elevMax = out.elevMax === null ? f.elevMax : Math.max(out.elevMax, f.elevMax);
    addRec(out.pois, f.pois);
    out.poiCount += f.poiCount;
    const v = out.value;
    v.buildings += f.value.buildings;
    v.land += f.value.land;
    v.structure += f.value.structure;
    addInto(v.tiers, f.value.tiers);
    for (const [k, g] of Object.entries(f.value.byGroup)) {
      const cur = (v.byGroup[k] ??= { buildings: 0, total: 0 });
      cur.buildings += g.buildings;
      cur.total += g.total;
    }
    v.lowLying += f.value.lowLying;
    v.lowLyingValue += f.value.lowLyingValue;
    v.withElev += f.value.withElev;
    addInto(v.surge, f.value.surge);
    addInto(v.surgeValue, f.value.surgeValue);
    addInto(out.surgeResidents, f.surgeResidents);
    addInto(out.el.buildings, f.el.buildings);
    addInto(out.el.peoplePsa, f.el.peoplePsa);
    addInto(out.el.peopleWp, f.el.peopleWp);
    addInto(out.el.litW, f.el.litW);
    addInto(out.el.litN, f.el.litN);
    addInto(out.firstSeen, f.firstSeen);
    out.newSites += f.newSites;
    addInto(out.trips, f.trips);
    out.smv.com28.push(...f.smv.com28);
    out.smv.com17.push(...f.smv.com17);
    out.smv.comChg.push(...f.smv.comChg);
    out.smv.sd28.push(...f.smv.sd28);
    out.smv.birCom.push(...f.smv.birCom);
    out.population2020 += f.population2020;
    out.households += f.households;
    out.poorHouseholds += f.poorHouseholds;
    out.carHouseholds += f.carHouseholds;
    out.pipedHouseholds += f.pipedHouseholds;
    out.sanitationHouseholds += f.sanitationHouseholds;
    out.pupils += f.pupils;
    out.beds += f.beds;
    out.mwh += f.mwh;
    for (const k of Object.keys(out.has) as Array<keyof UnitFacts['has']>) out.has[k] += f.has[k];
  }
  return out;
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const share = (a: number, b: number) => (b > 0 ? (100 * a) / b : null);

export interface Derived {
  popDensity: number | null;
  buildingDensity: number | null;
  coveragePct: number | null;
  meanHeight: number | null;
  residentsPerHome: number | null;
  childrenPct: number | null;
  seniorsPct: number | null;
  classPct: Array<number | null>;
  commercialPct: number | null;
  unclassifiedPct: number | null;
  landcoverPct: Record<string, number>;
  treePct: number | null;
  builtPct: number | null;
  cropPct: number | null;
  /** Modelled jobs (null where the employment files are missing). */
  jobsTotal: number | null;
  jobsLow: number | null;
  jobsHigh: number | null;
  farmJobsPct: number | null;
  jobsPerResident: number | null;
  croplandHa: number | null;
  farmJobsPerHa: number | null;
  greenPct: number | null;
  lowLyingPct: number | null;
  meanElev: number | null;
  poiDensity: number | null;
  topPoi: string | null;
  valueTotal: number;
  valuePerBuilding: number | null;
  streetMatchPct: number | null;
  darkPeople: number;
  darkPeopleWp: number;
  darkBuildings: number;
  remoteBuildings: number;
  elScored: number;
  electrifiedPct: number | null;
  litShare: Array<number | null>;
  surgeBuildings: number;
  surgeResidents: number;
  surgeValue: number;
  surgeSharePct: number | null;
  lowLyingBuildings: number;
  lowLyingValue: number;
  /** Buildings first seen 2017-2023 (codes 2..8). */
  newSince2017: number;
  purposeMix: number[] | null;
  worldpopDiffPct: number | null;
}

/** Every ratio a report shows, from one unit's counts. */
export function derive(f: UnitFacts): Derived {
  const ageTotal = sum(f.ages);
  const elTotal = sum(f.el.buildings);
  const tripTotal = sum(f.trips);
  const area = f.areaKm2;
  const lcPct: Record<string, number> = {};
  for (const [k, v] of Object.entries(f.landcoverKm2)) lcPct[k] = area > 0 ? (100 * v) / area : 0;
  const hasLc = f.has.landcover > 0;
  const hasEmp = f.has.employment > 0;
  const jobsTotal = f.jobs.agriculture + f.jobs.fishing + f.jobs.industry + f.jobs.services;
  const topPoi = Object.entries(f.pois).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const surgeBuildings = sum(f.value.surge.slice(1));
  return {
    popDensity: f.population > 0 ? ratio(f.population, area) : null,
    buildingDensity: ratio(f.buildings, area),
    coveragePct: area > 0 ? (100 * f.footprintM2) / (area * 1e6) : null,
    meanHeight: ratio(f.heightFootprint, f.footprintM2),
    residentsPerHome: ratio(f.population, f.withResidents),
    childrenPct: share((f.ages[0] ?? 0) + (f.ages[1] ?? 0), ageTotal),
    seniorsPct: share(f.ages[4] ?? 0, ageTotal),
    classPct: f.classes.map((c) => share(c, f.buildings)),
    commercialPct: share(f.classes[1] + f.classes[2], f.buildings),
    unclassifiedPct: share(f.classes[6], f.buildings),
    landcoverPct: lcPct,
    treePct: hasLc ? (lcPct.tree_cover ?? 0) : null,
    builtPct: hasLc ? (lcPct.built_up ?? 0) : null,
    cropPct: hasLc ? (lcPct.cropland ?? 0) : null,
    jobsTotal: hasEmp ? jobsTotal : null,
    jobsLow: hasEmp ? f.jobs.low : null,
    jobsHigh: hasEmp ? f.jobs.high : null,
    farmJobsPct: hasEmp ? share(f.jobs.agriculture + f.jobs.fishing, jobsTotal) : null,
    jobsPerResident: hasEmp ? ratio(jobsTotal, f.population) : null,
    croplandHa: hasEmp ? f.croplandHa : null,
    farmJobsPerHa: hasEmp && f.croplandHa > 0 ? f.jobs.agriculture / f.croplandHa : null,
    greenPct: share(f.greenKm2, area),
    lowLyingPct: share(f.lowLyingKm2, area),
    meanElev: ratio(f.elevArea, f.elevAreaKm2),
    poiDensity: ratio(f.poiCount, area),
    topPoi,
    valueTotal: f.value.land + f.value.structure,
    valuePerBuilding: ratio(f.value.land + f.value.structure, f.value.buildings),
    streetMatchPct: share(f.value.tiers[0] + f.value.tiers[1], f.value.buildings),
    darkPeople: sum(DARK_CLASSES.map((c) => f.el.peoplePsa[c] ?? 0)),
    darkPeopleWp: sum(DARK_CLASSES.map((c) => f.el.peopleWp[c] ?? 0)),
    darkBuildings: sum(DARK_CLASSES.map((c) => f.el.buildings[c] ?? 0)),
    remoteBuildings: (f.el.buildings[5] ?? 0) + (f.el.buildings[6] ?? 0),
    elScored: elTotal,
    electrifiedPct: share(f.el.buildings[2] ?? 0, elTotal),
    litShare: f.el.litW.map((w, i) => (f.el.litN[i] > 0 ? w / f.el.litN[i] : null)),
    surgeBuildings,
    surgeResidents: sum(f.surgeResidents.slice(1)),
    surgeValue: sum(f.value.surgeValue.slice(1)),
    surgeSharePct: share(surgeBuildings, f.value.buildings),
    lowLyingBuildings: f.value.lowLying,
    lowLyingValue: f.value.lowLyingValue,
    newSince2017: sum(f.firstSeen.slice(2)),
    purposeMix: tripTotal > 0 ? f.trips.map((t) => t / tripTotal) : null,
    worldpopDiffPct: f.population > 0 && f.worldpop > 0 ? (100 * (f.worldpop - f.population)) / f.population : null,
  };
}

const derivedCache = new WeakMap<ReportUnit, Derived>();
/** derive(), memoised per unit. */
export function d(u: ReportUnit): Derived {
  let v = derivedCache.get(u);
  if (!v) {
    v = derive(u.facts);
    derivedCache.set(u, v);
  }
  return v;
}

export interface Rank {
  rank: number;
  of: number;
}

/** 1-based rank of `unit` among `peers` (higher value = 1). No rank for zero or missing values. */
export function rankAmong(peers: ReportUnit[], unit: ReportUnit, get: (u: ReportUnit) => number | null | undefined): Rank | undefined {
  const v = get(unit);
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return undefined;
  const vals = peers.map(get).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return { rank: vals.filter((x) => x > v).length + 1, of: vals.length };
}

export function lguUnit(b: BarangayBundle, regional?: RegionalInputs): ReportUnit {
  const lguName = b.place?.displayName ?? b.slug;
  const names = b.analytics?.barangays.map((x) => x.name) ?? Object.keys(b.population?.perBarangay ?? {});
  const children: ReportUnit[] = names.map((name) => {
    const { facts, item } = barangayFacts(b, name, regional);
    return {
      id: `${b.slug}/${name}`,
      level: 'barangay',
      name,
      lgu: b.slug,
      lguName,
      kind: b.typology?.barangays[name]?.label ?? null,
      bbox: (item?.bbox as [number, number, number, number] | undefined) ?? null,
      facts,
      children: [],
      item,
      vote25: vote25Of(regional?.barangays2025?.barangays[`${b.slug}/${name}`]),
    };
  });
  return {
    id: b.slug,
    level: 'lgu',
    name: lguName,
    lgu: b.slug,
    lguName,
    kind: b.place?.kind ?? null,
    bbox: b.place?.bbox ?? null,
    facts: sumFacts(children.map((c) => c.facts)),
    children,
    extra: regional?.extras?.[b.slug] ?? null,
    elections: lguElectionFacts(regional?.elections?.lgus[b.slug]),
    vote25: sumVote25(children.map((c) => c.vote25)),
  };
}

/** Add up LGU extras (null when no LGU has them). */
export function sumExtras(list: Array<LguExtra | null | undefined>): LguExtra | null {
  const have = list.filter((x): x is LguExtra => !!x);
  if (!have.length) return null;
  const out: LguExtra = { roadKm: 0, roadKmMajor: 0, bridges: 0, tripsOut: 0, tripsIn: 0, tripsInternal: 0 };
  for (const x of have) for (const k of Object.keys(out) as Array<keyof LguExtra>) out[k] += x[k];
  return out;
}

/** Turn the province-wide files into RegionalInputs. */
export function regionalInputs(
  powerUse: {
    lgus: Record<string, { perBarangayMwh?: Record<string, number[]> }>;
    utilities?: Record<string, { lgus: string[]; mwh: number[] }>;
  } | null,
  roads: { places: Array<{ slug: string; km: number; km_major: number; bridges: number }> } | null,
  flows: { lgus: string[]; daily_person_trips: number[][] } | null,
  socioSummary?: { private_cars_2021?: number; private_motorcycles_2021?: number } | null,
  elections?: ElectionsFile | null,
  barangays2025?: Barangays2025File | null,
): RegionalInputs {
  const mwhByBarangay: Record<string, Record<string, number>> = {};
  for (const [slug, l] of Object.entries(powerUse?.lgus ?? {})) {
    if (!l.perBarangayMwh) continue;
    mwhByBarangay[slug] = Object.fromEntries(Object.entries(l.perBarangayMwh).map(([n, v]) => [n, v.reduce((a, x) => a + x, 0)]));
  }
  const extras: Record<string, LguExtra> = {};
  for (const r of roads?.places ?? []) {
    extras[r.slug] = { roadKm: r.km, roadKmMajor: r.km_major, bridges: r.bridges, tripsOut: 0, tripsIn: 0, tripsInternal: 0 };
  }
  if (flows) {
    const m = flows.daily_person_trips;
    flows.lgus.forEach((slug, i) => {
      const e = (extras[slug] ??= { roadKm: 0, roadKmMajor: 0, bridges: 0, tripsOut: 0, tripsIn: 0, tripsInternal: 0 });
      e.tripsInternal = m[i]?.[i] ?? 0;
      e.tripsOut = (m[i] ?? []).reduce((a, v, j) => (j === i ? a : a + v), 0);
      e.tripsIn = m.reduce((a, row, j) => (j === i ? a : a + (row[i] ?? 0)), 0);
    });
  }
  const utilityMwh = Object.fromEntries(Object.entries(powerUse?.utilities ?? {}).map(([k, u]) => [k, u.mwh.reduce((a, x) => a + x, 0)]));
  const vehicles =
    socioSummary?.private_cars_2021 !== undefined
      ? { cars: socioSummary.private_cars_2021, motorcycles: socioSummary.private_motorcycles_2021 ?? 0, year: 2021 }
      : null;
  return { mwhByBarangay, extras, utilities: utilityGroups(powerUse?.utilities), utilityMwh, vehicles, elections: elections ?? null, barangays2025: barangays2025 ?? null };
}

export interface ProvinceData {
  name: string;
  province: ReportUnit;
  lgus: ReportUnit[];
  /** Congressional districts and utility franchise areas: sums of their LGUs. */
  districts: ReportUnit[];
  utilities: ReportUnit[];
  /** Province-only figures (never spread to LGUs). */
  vehicles: ProvinceVehicles | null;
  /** The election results file, for reports and inspectors (candidate detail per LGU). */
  elections: ElectionsFile | null;
  /** 2025 results per barangay (precinct returns): leaders, winners and turnout. */
  barangays2025: Barangays2025File | null;
  bundles: Map<string, BarangayBundle>;
  /** All barangays of the province, for province-wide barangay ranks. */
  barangays: ReportUnit[];
  years: number[];
  elClasses: string[];
  surgeLabels: string[];
  tierLabels: string[];
  firstSeenCodes: string[];
  landcoverLabels: Record<string, string>;
}

const provinceListeners: Array<(p: ProvinceData) => void> = [];
/** Called with every province built (the indicator registry names candidate and party indicators from it). */
export function onProvinceBuilt(fn: (p: ProvinceData) => void): void {
  provinceListeners.push(fn);
}

export function buildProvince(bundles: BarangayBundle[], name = 'Negros Occidental', regional?: RegionalInputs): ProvinceData {
  const p = buildProvinceData(bundles, name, regional);
  for (const fn of provinceListeners) fn(p);
  return p;
}

function buildProvinceData(bundles: BarangayBundle[], name: string, regional?: RegionalInputs): ProvinceData {
  const lgus = bundles.filter((b) => b.analytics).map((b) => lguUnit(b, regional)).sort((a, b) => a.name.localeCompare(b.name));
  const bbox = lgus.reduce<[number, number, number, number] | null>((acc, u) => {
    if (!u.bbox) return acc;
    if (!acc) return [...u.bbox];
    return [Math.min(acc[0], u.bbox[0]), Math.min(acc[1], u.bbox[1]), Math.max(acc[2], u.bbox[2]), Math.max(acc[3], u.bbox[3])];
  }, null);
  const first = <T>(get: (b: BarangayBundle) => T | null | undefined, fallback: T): T => {
    for (const b of bundles) {
      const v = get(b);
      if (v !== null && v !== undefined) return v;
    }
    return fallback;
  };
  const byLgu = new Map(lgus.map((u) => [u.lgu!, u]));
  const groupUnit = (g: Group): ReportUnit | null => {
    const members = g.lgus.map((s) => byLgu.get(s)).filter((u): u is ReportUnit => !!u);
    if (!members.length) return null;
    for (const m of members) (m.groups ??= {})[g.level] = g.id;
    const facts = sumFacts(members.map((u) => u.facts));
    const own = g.level === 'utility' ? regional?.utilityMwh?.[g.id] : undefined;
    if (own !== undefined) facts.mwh = own; // the utility's own sales, not the sum of its spread
    const box = members.reduce<[number, number, number, number] | null>((acc, u) => {
      if (!u.bbox) return acc;
      if (!acc) return [...u.bbox];
      return [Math.min(acc[0], u.bbox[0]), Math.min(acc[1], u.bbox[1]), Math.max(acc[2], u.bbox[2]), Math.max(acc[3], u.bbox[3])];
    }, null);
    // Elections roll up to congressional districts (plus totals published per district), not to utility areas.
    const elections =
      g.level === 'district' ? withNativeTotals(sumElections(members.map((u) => u.elections)), regional?.elections?.districts[g.id]) : null;
    return {
      id: `${g.level}:${g.id}`, level: g.level, name: g.name, lgu: null, lguName: null, kind: g.level, bbox: box,
      facts, children: members, extra: sumExtras(members.map((u) => u.extra)), elections,
      vote25: g.level === 'district' ? sumVote25(members.map((u) => u.vote25)) : null,
    };
  };
  const districts = DISTRICTS.map(groupUnit).filter((u): u is ReportUnit => !!u);
  const utilities = (regional?.utilities ?? []).map(groupUnit).filter((u): u is ReportUnit => !!u);
  const provinceFacts = sumFacts(lgus.map((u) => u.facts));
  if (regional?.utilityMwh && Object.keys(regional.utilityMwh).length) {
    provinceFacts.mwh = Object.values(regional.utilityMwh).reduce((a, v) => a + v, 0);
  }
  return {
    name,
    districts,
    utilities,
    vehicles: regional?.vehicles ?? null,
    elections: regional?.elections ?? null,
    barangays2025: regional?.barangays2025 ?? null,
    province: { id: 'province', level: 'province', name, lgu: null, lguName: null, kind: 'province', bbox, facts: provinceFacts, vehicles: regional?.vehicles ?? null,
      elections: withNativeTotals(sumElections(lgus.map((u) => u.elections)), regional?.elections?.province), vote25: sumVote25(lgus.map((u) => u.vote25)), children: lgus, extra: sumExtras(lgus.map((u) => u.extra)) },
    lgus,
    bundles: new Map(bundles.map((b) => [b.slug, b])),
    barangays: lgus.flatMap((u) => u.children),
    years: first((b) => b.electrification?.years, [2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020]),
    elClasses: first((b) => b.electrification?.classes, []),
    surgeLabels: first((b) => b.property?.surgeLabels ?? b.population?.surgeLabels, ['No surge', 'Surge 2-3 m', 'Surge 3-4 m', 'Surge 4-5 m', 'Surge over 5 m']),
    tierLabels: first((b) => b.property?.tierLabels, ['Street match', 'Street (fuzzy)', 'Barangay default', 'No value']),
    firstSeenCodes: first((b) => b.firstSeen?.codes, []),
    landcoverLabels: LANDCOVER_LABELS,
  };
}

let provincePromise: Promise<ProvinceData> | null = null;

/** Load every LGU's barangay files (6 at a time, kept loaded) and build the province. */
export function loadProvince(base: string, onProgress?: (done: number, total: number) => void): Promise<ProvinceData> {
  if (provincePromise) return provincePromise;
  provincePromise = (async () => {
    const index = (await loadPlaceIndex(base)).filter((p) => p.status !== 'planned');
    const slugs = index.map((p) => p.slug);
    const out: BarangayBundle[] = [];
    const getJson = <T,>(f: string): Promise<T | null> =>
      fetch(`${base}data/_region/${f}`).then((r) => (r.ok ? (r.json() as Promise<T>) : null)).catch(() => null);
    const regionalP = Promise.all([
      getJson<Parameters<typeof regionalInputs>[0]>('power_use.json'),
      getJson<Parameters<typeof regionalInputs>[1]>('road_inventory_index.json'),
      getJson<Parameters<typeof regionalInputs>[2]>('travel_model_lgu_flows.json'),
      getJson<Parameters<typeof regionalInputs>[3]>('building_socio_summary.json'),
      getJson<ElectionsFile>('elections.json'),
      getJson<Barangays2025File>('elections_2025_barangays.json'),
    ]);
    let done = 0;
    onProgress?.(0, slugs.length);
    let next = 0;
    const worker = async () => {
      while (next < slugs.length) {
        const slug = slugs[next++];
        out.push(await loadBarangayBundle(base, slug, { pin: true }));
        onProgress?.(++done, slugs.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, slugs.length) }, worker));
    const province = out.find((b) => b.place?.province)?.place?.province ?? 'Negros Occidental';
    const [pu, roads, flows, socio, elections, brgy2025] = await regionalP;
    return buildProvince(out, province.replace(/,.*$/, ''), regionalInputs(pu, roads, flows, socio, elections, brgy2025));
  })();
  provincePromise.catch(() => {
    provincePromise = null;
  });
  return provincePromise;
}

export interface ScopeData {
  scope: ReportScope;
  province: ProvinceData;
  subject: ReportUnit;
  /** LGU for a barangay, province for an LGU, null for the province. */
  parent: ReportUnit | null;
  /** Units ranked against the subject: LGUs for an LGU, the LGU's barangays for a barangay. */
  peers: ReportUnit[];
  /** Units listed in comparison tables: LGUs at province scope, barangays at LGU scope, none for a barangay. */
  children: ReportUnit[];
  /** The LGU bundle behind an LGU or barangay scope. */
  bundle: BarangayBundle | null;
}

/** Resolve a scope against the loaded province; unknown LGUs or barangays fall back one level up. */
export function resolveScope(p: ProvinceData, scope: ReportScope): ScopeData {
  const lgu = scope.lgu ? p.lgus.find((u) => u.lgu === scope.lgu) : undefined;
  if ((scope.level === 'lgu' || scope.level === 'barangay') && lgu) {
    const bundle = p.bundles.get(lgu.lgu!) ?? null;
    const brgy = scope.level === 'barangay' ? lgu.children.find((c) => c.name === scope.barangay) : undefined;
    if (brgy) {
      return { scope: { level: 'barangay', lgu: lgu.lgu!, barangay: brgy.name }, province: p, subject: brgy, parent: lgu, peers: lgu.children, children: [], bundle };
    }
    return { scope: { level: 'lgu', lgu: lgu.lgu! }, province: p, subject: lgu, parent: p.province, peers: p.lgus, children: lgu.children, bundle };
  }
  return { scope: { level: 'province' }, province: p, subject: p.province, parent: null, peers: [], children: p.lgus, bundle: null };
}

export function scopeKey(s: ReportScope): string {
  return s.level === 'province' ? 'province' : s.level === 'lgu' ? `lgu/${s.lgu}` : `barangay/${s.lgu}/${s.barangay}`;
}

export function parseScopeKey(key: string | null | undefined): ReportScope | null {
  if (!key) return null;
  const [level, lgu, ...rest] = key.split('/');
  if (level === 'province') return { level: 'province' };
  if (level === 'lgu' && lgu) return { level: 'lgu', lgu };
  if (level === 'barangay' && lgu && rest.length) return { level: 'barangay', lgu, barangay: rest.join('/') };
  return null;
}

/** Scope of a table row's unit id ("slug" or "slug/name"). */
export function scopeOfUnitId(id: string): ReportScope {
  const i = id.indexOf('/');
  return i < 0 ? { level: 'lgu', lgu: id } : { level: 'barangay', lgu: id.slice(0, i), barangay: id.slice(i + 1) };
}
