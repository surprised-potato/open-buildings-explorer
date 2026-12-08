/**
 * Indicator registry: one list of lenses (sectors) and the indicators in each, read by the inspectors, the map
 * lenses, Reports and the LGU rankings. Rules come from docs/data-taxonomy.md:
 * - `kind`: M measured at the building, E estimated by rule, A allocated from a barangay or LGU total, N not per
 *   building. Only kinds M, E and A can be shown on a building.
 * - `rollup`: how barangays add up to an LGU and LGUs to the province. Every value is computed from the unit's summed
 *   facts (units.ts), so a ratio is always a ratio of sums.
 * - `rankAt`: the levels where a rank means something. A barangay value that is an LGU figure spread by a rule is
 *   not ranked: the rank would only reflect the rule.
 * - `direction`: 1 = higher is better, -1 = lower is better, 0 = neither (ranked by size, largest first).
 * - `tier`: A published count, B derived from published tables, C modelled or assumed.
 * - `native` and `flow` (docs/data-audit.md): the smallest unit the source publishes, and which way the data moves.
 *   A top-down figure is never shown or ranked below its native unit: smaller units show the containing unit's
 *   figure instead (contextFor). Everything rolls up to the districts, utility areas and the province.
 */
import { DARK_CLASSES } from '../utils/barangayData';
import { POP_LABEL } from '../utils/censusSource';
import { median } from '../utils/smv';
import { d, onProvinceBuilt, type ProvinceData, type ReportUnit, type UnitLevel } from '../reports/units';
import { LATEST_YEAR, PRESIDENTIAL_YEARS, adults18, displayName, ranked, slugOf, type LocalRace, type RaceId } from '../reports/elections';

export type LensId =
  | 'people'
  | 'housing'
  | 'economy'
  | 'agriculture'
  | 'education'
  | 'health'
  | 'transport'
  | 'energy'
  | 'water'
  | 'hazards'
  | 'elections'
  | 'elections-barangay'
  | 'national-vote';

export interface Lens {
  id: LensId;
  label: string;
  description: string;
}

export const LENSES: Lens[] = [
  { id: 'people', label: 'People & welfare', description: 'Residents, growth, age, households and poverty.' },
  { id: 'housing', label: 'Housing & land', description: 'Buildings, new construction, floor area and estimated value.' },
  { id: 'economy', label: 'Commerce & industry', description: 'Industry and services jobs and places of business.' },
  { id: 'agriculture', label: 'Agriculture & fisheries', description: 'Cropland and farm and fishing jobs.' },
  { id: 'education', label: 'Education', description: 'School pupils (DepEd enrolment by LGU).' },
  { id: 'health', label: 'Health', description: 'Hospital beds.' },
  { id: 'transport', label: 'Transport & mobility', description: 'Roads, bridges, car ownership and travel between LGUs.' },
  { id: 'energy', label: 'Energy', description: 'Night-light electricity access and estimated electricity use.' },
  { id: 'water', label: 'Water & sanitation', description: 'Piped water and basic sanitation.' },
  { id: 'hazards', label: 'Hazards & environment', description: 'Storm surge, low-lying land and tree cover.' },
  {
    id: 'elections', label: 'Elections: local',
    description: 'Votes cast, how close the mayor races were, and votes and offices by party (counted per city or municipality, 2010–2025).',
  },
  {
    id: 'elections-barangay', label: 'Elections 2025: barangays',
    description: 'Turnout and who led in each barangay in 2025, from the clustered precincts\' election returns. The map is drawn by barangay and a click opens the barangay.',
  },
  {
    id: 'national-vote', label: 'Elections: national',
    description: 'Vote shares of the leading candidates for president, vice president and senator in this province (partial counts of national races).',
  },
];

export type Kind = 'M' | 'E' | 'A' | 'N';
export type Rollup = 'sum' | 'ratio' | 'weighted-mean' | 'share';
export type Tier = 'A' | 'B' | 'C';
export type Direction = 1 | -1 | 0;
export type Format = 'count' | 'pct' | 'decimal' | 'peso' | 'ha' | 'km' | 'mwh';
/** Levels below the province where an indicator can exist. Districts and utility areas are groups of LGUs. */
export type Level = 'barangay' | 'lgu' | 'district' | 'utility';
/** Smallest unit the source publishes. 'building' covers anything observed on footprints, pixels, cells, points or roads. */
export type Native = 'building' | 'barangay' | 'lgu' | 'utility' | 'province';
/** up: observed and summed upward. down: published for a larger unit. hybrid: a published total placed by
 *  observed data. rule: computed per building from assumptions. */
export type Flow = 'up' | 'down' | 'hybrid' | 'rule';

export interface Indicator {
  id: string;
  lens: LensId;
  label: string;
  /** Unit shown after the value, e.g. "per km²". */
  unit?: string;
  format: Format;
  kind: Kind;
  rollup: Rollup;
  /** Levels where the indicator exists. The province always has it. An LGU level also gives the district and
   *  utility levels unless `lguOnly`. */
  levels: Level[];
  rankAt: Level[];
  native: Native;
  flow: Flow;
  /** Exists at LGU level but does not roll up to groups (the travel model's inter-LGU trips). */
  lguOnly?: boolean;
  /** Groupings an LGU level rolls up to (default both). Elections use districts only. */
  groups?: Level[];
  direction: Direction;
  tier: Tier;
  source: string;
  /** Why it is not ranked, or how to read it. */
  note?: string;
  get: (u: ReportUnit) => number | null;
}

const BOTH: Level[] = ['barangay', 'lgu'];
const LGU: Level[] = ['lgu'];
const NONE: Level[] = [];
const UTILITY: Level[] = ['utility'];

const fin = (v: number | null | undefined): number | null => (v === null || v === undefined || !Number.isFinite(v) ? null : v);
const per = (a: number, b: number, k = 1) => (b > 0 ? (k * a) / b : null);
const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
/** Value only when the unit had the file behind it (avoid reading a missing file as zero). */
const when = (ok: boolean, v: number | null) => (ok ? fin(v) : null);

const SPREAD_NOTE = 'Published per LGU. A barangay shows its LGU\'s figure.';

/** Native unit and flow of every indicator (docs/data-audit.md section 1). */
const PROVENANCE: Record<string, [Native, Flow]> = {
  population: ['barangay', 'down'], growth: ['barangay', 'down'], 'pop-density': ['barangay', 'down'],
  children: ['barangay', 'down'], seniors: ['barangay', 'down'], dependency: ['barangay', 'down'],
  households: ['barangay', 'hybrid'], poverty: ['lgu', 'down'],
  buildings: ['building', 'up'], 'new-buildings': ['building', 'up'], 'new-buildings-share': ['building', 'up'],
  'floor-per-resident': ['building', 'rule'], value: ['building', 'rule'], 'value-per-resident': ['building', 'rule'],
  'smv-com': ['building', 'up'], 'smv-subd': ['building', 'up'], 'smv-change': ['building', 'up'], 'smv-vs-bir': ['building', 'up'],
  'nonfarm-jobs': ['building', 'hybrid'], 'nonfarm-share': ['building', 'hybrid'], 'jobs-per-resident': ['building', 'hybrid'],
  'pois-per-1000': ['building', 'up'], 'commercial-buildings': ['building', 'rule'],
  cropland: ['building', 'up'], 'farm-jobs': ['building', 'hybrid'], 'farm-share': ['building', 'hybrid'], 'farm-jobs-per-ha': ['building', 'hybrid'],
  pupils: ['lgu', 'down'], 'pupils-per-1000': ['lgu', 'down'],
  beds: ['building', 'up'], 'beds-per-1000': ['building', 'up'],
  'road-km': ['building', 'up'], 'road-density': ['building', 'up'], 'major-road-km': ['building', 'up'], bridges: ['building', 'up'],
  'cars-per-1000': ['province', 'down'], 'motorcycles-per-1000': ['province', 'down'],
  'trips-out-share': ['lgu', 'hybrid'], 'trips-in': ['lgu', 'hybrid'],
  'dark-people': ['building', 'up'], 'dark-share': ['building', 'up'],
  'kwh-per-resident': ['utility', 'down'], mwh: ['utility', 'down'],
  'piped-water': ['lgu', 'down'], sanitation: ['lgu', 'down'],
  'surge-residents': ['building', 'up'], 'surge-value': ['building', 'rule'], 'low-lying': ['building', 'up'], 'tree-cover': ['building', 'up'],
};

type Def = Omit<Indicator, 'native' | 'flow'>;

const DEFS: Def[] = [
  // ------------------------------------------------------------------ people & welfare
  {
    id: 'population', lens: 'people', label: `Residents (${POP_LABEL})`, format: 'count', kind: 'A', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'PSA 2024 POPCEN',
    get: (u) => u.facts.population || null,
  },
  {
    id: 'growth', lens: 'people', label: 'Population growth 2020–2024', format: 'pct', kind: 'N', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'PSA 2020 CPH and 2024 POPCEN',
    get: (u) => (u.facts.population2020 > 0 ? (100 * (u.facts.population - u.facts.population2020)) / u.facts.population2020 : null),
  },
  {
    id: 'pop-density', lens: 'people', label: 'Population density', unit: 'per km²', format: 'count', kind: 'N', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'PSA 2024 POPCEN; boundary areas',
    get: (u) => fin(d(u).popDensity),
  },
  {
    id: 'children', lens: 'people', label: 'Children (0–14)', format: 'pct', kind: 'A', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'PSA 2020 age shape shifted to 2024',
    get: (u) => fin(d(u).childrenPct),
  },
  {
    id: 'seniors', lens: 'people', label: 'Seniors (60+)', format: 'pct', kind: 'A', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'PSA 2020 age shape shifted to 2024',
    get: (u) => fin(d(u).seniorsPct),
  },
  {
    id: 'dependency', lens: 'people', label: 'Dependants per 100 aged 15–59', unit: 'under 15 or 60+', format: 'decimal', kind: 'A',
    rollup: 'ratio', levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'PSA 2020 age shape shifted to 2024',
    get: (u) => {
      const a = u.facts.ages;
      return per((a[0] ?? 0) + (a[1] ?? 0) + (a[4] ?? 0), (a[2] ?? 0) + (a[3] ?? 0), 100);
    },
  },
  {
    id: 'households', lens: 'people', label: 'Households', format: 'count', kind: 'A', rollup: 'sum',
    levels: BOTH, rankAt: LGU, direction: 0, tier: 'B', source: 'Residents ÷ LGU household size (NOSEPT 2022)',
    note: 'A barangay\'s households are its residents times a constant, so only LGUs are ranked.',
    get: (u) => when(u.facts.has.socio > 0, u.facts.households),
  },
  {
    id: 'poverty', lens: 'people', label: 'Households in poverty', format: 'pct', kind: 'A', rollup: 'weighted-mean',
    levels: LGU, rankAt: LGU, direction: -1, tier: 'A', source: 'PSA 2018 small-area poverty estimates (NOSEPT 2022)',
    note: SPREAD_NOTE,
    get: (u) => when(u.facts.has.socio > 0, per(u.facts.poorHouseholds, u.facts.households, 100)),
  },

  // ------------------------------------------------------------------ housing & land
  {
    id: 'buildings', lens: 'housing', label: 'Buildings', format: 'count', kind: 'M', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'Overture footprints',
    get: (u) => u.facts.buildings || null,
  },
  {
    id: 'new-buildings', lens: 'housing', label: 'Buildings first seen 2017–2023', format: 'count', kind: 'M', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'Google Open Buildings 2.5D Temporal',
    get: (u) => when(u.facts.has.firstSeen > 0, d(u).newSince2017),
  },
  {
    id: 'new-buildings-share', lens: 'housing', label: 'New since 2017', unit: 'of buildings', format: 'pct', kind: 'M', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'Google Open Buildings 2.5D Temporal',
    get: (u) => when(u.facts.has.firstSeen > 0, per(d(u).newSince2017, sum(u.facts.firstSeen), 100)),
  },
  {
    id: 'floor-per-resident', lens: 'housing', label: 'Floor area per resident', unit: 'm²', format: 'decimal', kind: 'E', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'C', source: 'Footprints × estimated floors',
    note: 'Floors are estimated for almost every building.',
    get: (u) => per(u.facts.gfaM2, u.facts.population),
  },
  {
    id: 'value', lens: 'housing', label: 'Estimated property value', format: 'peso', kind: 'E', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'C', source: 'BIR zonal values × inferred lots + assumed build cost',
    note: 'Not market prices.',
    get: (u) => when(u.facts.has.property > 0, d(u).valueTotal),
  },
  {
    id: 'value-per-resident', lens: 'housing', label: 'Estimated value per resident', format: 'peso', kind: 'E', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'C', source: 'BIR zonal values × inferred lots + assumed build cost',
    get: (u) => when(u.facts.has.property > 0, per(d(u).valueTotal, u.facts.population)),
  },
  {
    id: 'smv-com', lens: 'housing', label: 'Proposed 2028 SMV, street rows (median)', unit: '/m²', format: 'peso', kind: 'A', rollup: 'weighted-mean',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'Bacolod City proposed Schedule of Market Values 2028 (urban street rows)',
    note: 'Proposed, not adopted. Median over the barangay\'s street rows; a row that lists several barangays counts in each. Bacolod City only.',
    get: (u) => when(u.facts.has.smv > 0, median(u.facts.smv.com28)),
  },
  {
    id: 'smv-subd', lens: 'housing', label: 'Proposed 2028 SMV, residential subdivisions (median)', unit: '/m²', format: 'peso', kind: 'A', rollup: 'weighted-mean',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'Bacolod City proposed Schedule of Market Values 2028 (residential subdivisions)',
    note: 'Proposed, not adopted. Barangays with no listed subdivision have no value. Bacolod City only.',
    get: (u) => when(u.facts.has.smv > 0, median(u.facts.smv.sd28)),
  },
  {
    id: 'smv-change', lens: 'housing', label: 'Proposed SMV change since 2017 (median)', format: 'pct', kind: 'A', rollup: 'weighted-mean',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'A', source: 'Bacolod City proposed Schedule of Market Values 2028 vs the 2017 values it lists',
    note: 'Proposed, not adopted. Street rows that had a 2017 value; new rows are left out. Bacolod City only.',
    get: (u) => when(u.facts.has.smv > 0, median(u.facts.smv.comChg)),
  },
  {
    id: 'smv-vs-bir', lens: 'housing', label: 'Proposed SMV vs BIR zonal value (commercial)', unit: '× BIR', format: 'decimal', kind: 'A', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'Bacolod proposed SMV 2028 street rows ÷ BIR zonal values (DO 058-2023), commercial',
    note: 'Median of the SMV street rows over the median BIR commercial value of the barangay; the two schedules list different streets, so read it as a level, not a match. Proposed, not adopted. Bacolod City only.',
    get: (u) => {
      const smv = median(u.facts.smv.com28);
      const bir = median(u.facts.smv.birCom);
      return when(u.facts.has.smv > 0 && smv !== null && bir !== null && bir > 0, smv !== null && bir ? smv / bir : null);
    },
  },

  // ------------------------------------------------------------------ commerce & industry
  {
    id: 'nonfarm-jobs', lens: 'economy', label: 'Industry and services jobs', format: 'count', kind: 'A', rollup: 'sum',
    levels: BOTH, rankAt: ['barangay'], direction: 0, tier: 'C', source: 'LFS 2024P employed, raked (employment method)',
    note: 'Across LGUs this mostly follows the population aged 15+; within an LGU it shows where the jobs sit.',
    get: (u) => when(u.facts.has.employment > 0, u.facts.jobs.industry + u.facts.jobs.services),
  },
  {
    id: 'nonfarm-share', lens: 'economy', label: 'Jobs in industry and services', unit: 'of jobs', format: 'pct', kind: 'A', rollup: 'share',
    levels: BOTH, rankAt: LGU, direction: 0, tier: 'C', source: 'LFS sector shares, cropland and floor-area proxies',
    note: 'Barangays take their LGU\'s industry:services ratio.',
    get: (u) => {
      const j = d(u).jobsTotal;
      return j ? per(u.facts.jobs.industry + u.facts.jobs.services, j, 100) : null;
    },
  },
  {
    id: 'jobs-per-resident', lens: 'economy', label: 'Jobs per resident', format: 'decimal', kind: 'A', rollup: 'ratio',
    levels: BOTH, rankAt: NONE, direction: 0, tier: 'C', source: 'LFS 2024P employed',
    note: 'LGU totals are the LFS control split by residents aged 15+, so the ratio mostly reflects age structure. Not ranked.',
    get: (u) => fin(d(u).jobsPerResident),
  },
  {
    id: 'pois-per-1000', lens: 'economy', label: 'Places of business per 1,000 residents', format: 'decimal', kind: 'M', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'OSM, Overture, Foursquare places',
    note: 'Follows mapping effort as much as activity.',
    get: (u) => per(u.facts.poiCount, u.facts.population, 1000),
  },
  {
    id: 'commercial-buildings', lens: 'economy', label: 'Commercial and mixed-use buildings', unit: 'of buildings', format: 'pct', kind: 'E',
    rollup: 'share', levels: BOTH, rankAt: BOTH, direction: 0, tier: 'C', source: 'Building classes (mostly inferred)',
    get: (u) => fin(d(u).commercialPct),
  },

  // ------------------------------------------------------------------ agriculture & fisheries
  {
    id: 'cropland', lens: 'agriculture', label: 'Cropland', format: 'ha', kind: 'N', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: 0, tier: 'B', source: 'ESA WorldCover 2021',
    get: (u) => when(u.facts.has.employment > 0, u.facts.croplandHa),
  },
  {
    id: 'farm-jobs', lens: 'agriculture', label: 'Farm and fishing jobs', format: 'count', kind: 'N', rollup: 'sum',
    levels: BOTH, rankAt: LGU, direction: 0, tier: 'C', source: 'LFS 2024P employed, sector shares',
    note: 'Inside an LGU farm jobs follow cropland hectares exactly, so barangays are ranked on cropland instead.',
    get: (u) => when(u.facts.has.employment > 0, u.facts.jobs.agriculture + u.facts.jobs.fishing),
  },
  {
    id: 'farm-share', lens: 'agriculture', label: 'Jobs in farming and fishing', unit: 'of jobs', format: 'pct', kind: 'N', rollup: 'share',
    levels: BOTH, rankAt: LGU, direction: 0, tier: 'C', source: 'LFS sector shares, cropland',
    get: (u) => fin(d(u).farmJobsPct),
  },
  {
    id: 'farm-jobs-per-ha', lens: 'agriculture', label: 'Farm jobs per hectare', format: 'decimal', kind: 'N', rollup: 'ratio',
    levels: BOTH, rankAt: NONE, direction: 0, tier: 'C', source: 'LFS 2024P employed, WorldCover cropland',
    note: 'Equal for every barangay of an LGU by construction. Reported, not ranked.',
    get: (u) => fin(d(u).farmJobsPerHa),
  },

  // ------------------------------------------------------------------ education
  {
    id: 'pupils', lens: 'education', label: 'School pupils', format: 'count', kind: 'A', rollup: 'sum',
    levels: LGU, rankAt: LGU, direction: 0, tier: 'A', source: 'DepEd enrolment by LGU (NOSEPT 2022); age-based where missing',
    note: 'DepEd publishes enrolment per LGU. A barangay shows its LGU\'s figure.',
    get: (u) => (u.facts.has.analytics > 0 ? u.facts.pupils : null),
  },
  {
    id: 'pupils-per-1000', lens: 'education', label: 'Pupils per 1,000 residents', format: 'decimal', kind: 'A', rollup: 'ratio',
    levels: LGU, rankAt: LGU, direction: 0, tier: 'A', source: 'DepEd enrolment by LGU (NOSEPT 2022)',
    note: 'Pupils who study in the LGU, wherever they live.',
    get: (u) => (u.facts.has.analytics > 0 ? per(u.facts.pupils, u.facts.population, 1000) : null),
  },

  // ------------------------------------------------------------------ health
  {
    id: 'beds', lens: 'health', label: 'Hospital beds', format: 'count', kind: 'A', rollup: 'sum',
    levels: BOTH, rankAt: LGU, direction: 0, tier: 'B', source: 'NOSEPT 2022 Table 8.10A; typical beds by level where missing',
    note: 'A barangay either has a hospital or not; access matters more than the count.',
    get: (u) => (u.facts.has.analytics > 0 ? u.facts.beds : null),
  },
  {
    id: 'beds-per-1000', lens: 'health', label: 'Hospital beds per 1,000 residents', format: 'decimal', kind: 'A', rollup: 'ratio',
    levels: BOTH, rankAt: LGU, direction: 1, tier: 'B', source: 'NOSEPT 2022 Table 8.10A',
    get: (u) => (u.facts.has.analytics > 0 ? per(u.facts.beds, u.facts.population, 1000) : null),
  },

  // ------------------------------------------------------------------ transport & mobility
  {
    id: 'road-km', lens: 'transport', label: 'Road length', format: 'km', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, direction: 0, tier: 'B', source: 'OSM road inventory',
    get: (u) => fin(u.extra?.roadKm),
  },
  {
    id: 'road-density', lens: 'transport', label: 'Road density', unit: 'km per km²', format: 'decimal', kind: 'N', rollup: 'ratio',
    levels: LGU, rankAt: LGU, direction: 1, tier: 'B', source: 'OSM road inventory; boundary areas',
    get: (u) => (u.extra ? per(u.extra.roadKm, u.facts.areaKm2) : null),
  },
  {
    id: 'major-road-km', lens: 'transport', label: 'Trunk to tertiary roads', format: 'km', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, direction: 0, tier: 'B', source: 'OSM road inventory',
    get: (u) => fin(u.extra?.roadKmMajor),
  },
  {
    id: 'bridges', lens: 'transport', label: 'Bridges', format: 'count', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, direction: 0, tier: 'B', source: 'OSM road inventory',
    get: (u) => fin(u.extra?.bridges),
  },
  {
    id: 'cars-per-1000', lens: 'transport', label: 'Private cars per 1,000 residents', format: 'decimal', kind: 'N', rollup: 'ratio',
    levels: NONE, rankAt: NONE, direction: 0, tier: 'B', source: 'LTO 2021 registrations (NOSEPT 2022 Table 12.1); PSA 2024 residents',
    note: 'Published for the whole province only.',
    get: (u) => (u.level === 'province' && u.vehicles ? per(u.vehicles.cars, u.facts.population, 1000) : null),
  },
  {
    id: 'motorcycles-per-1000', lens: 'transport', label: 'Private motorcycles per 1,000 residents', format: 'decimal', kind: 'N',
    rollup: 'ratio', levels: NONE, rankAt: NONE, direction: 0, tier: 'B',
    source: 'LTO 2021 registrations (NOSEPT 2022 Table 12.1); PSA 2024 residents', note: 'Published for the whole province only.',
    get: (u) => (u.level === 'province' && u.vehicles ? per(u.vehicles.motorcycles, u.facts.population, 1000) : null),
  },
  {
    id: 'trips-out-share', lens: 'transport', label: 'Trips that leave the LGU', unit: 'of trips starting there', format: 'pct', kind: 'N',
    rollup: 'ratio', levels: LGU, rankAt: LGU, lguOnly: true, direction: 0, tier: 'C', source: 'Province travel model (uncalibrated)',
    get: (u) => (u.extra && u.extra.tripsOut + u.extra.tripsInternal > 0 ? per(u.extra.tripsOut, u.extra.tripsOut + u.extra.tripsInternal, 100) : null),
  },
  {
    id: 'trips-in', lens: 'transport', label: 'Daily trips arriving from other LGUs', format: 'count', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, lguOnly: true, direction: 0, tier: 'C', source: 'Province travel model (uncalibrated)',
    get: (u) => (u.level !== 'lgu' ? null : fin(u.extra?.tripsIn)),
  },

  // ------------------------------------------------------------------ energy
  {
    id: 'dark-people', lens: 'energy', label: 'People in dark buildings', format: 'count', kind: 'M', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: -1, tier: 'B', source: 'HREA 2020 night lights',
    note: 'A place to check on the ground, not a fact.',
    get: (u) => when(u.facts.has.el > 0, d(u).darkPeople),
  },
  {
    id: 'dark-share', lens: 'energy', label: 'Residents in dark buildings', format: 'pct', kind: 'M', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: -1, tier: 'B', source: 'HREA 2020 night lights',
    get: (u) => when(u.facts.has.el > 0, per(sum(DARK_CLASSES.map((c) => u.facts.el.peoplePsa[c] ?? 0)), sum(u.facts.el.peoplePsa), 100)),
  },
  {
    id: 'kwh-per-resident', lens: 'energy', label: 'Electricity use per resident', unit: 'kWh per year', format: 'count', kind: 'A',
    rollup: 'ratio', levels: UTILITY, rankAt: UTILITY, direction: 0, tier: 'B', source: 'Utility sales by class (NEPC PSPP 2024; NOSEPT 13.2 2021; NONECO PSPP)',
    note: 'Published per utility. LGUs and barangays show their utility\'s figure.',
    get: (u) => when(u.facts.has.power > 0, per(u.facts.mwh * 1000, u.facts.population)),
  },
  {
    id: 'mwh', lens: 'energy', label: 'Estimated electricity use', unit: 'per year', format: 'mwh', kind: 'A', rollup: 'sum',
    levels: UTILITY, rankAt: UTILITY, direction: 0, tier: 'A', source: 'Utility sales by class (NEPC PSPP 2024; NOSEPT 13.2 2021; NONECO PSPP)',
    note: 'Published per utility. LGUs and barangays show their utility\'s figure.',
    get: (u) => when(u.facts.has.power > 0, u.facts.mwh),
  },

  // ------------------------------------------------------------------ water & sanitation
  {
    id: 'piped-water', lens: 'water', label: 'Households with piped water (level 3)', format: 'pct', kind: 'A', rollup: 'weighted-mean',
    levels: LGU, rankAt: LGU, direction: 1, tier: 'A', source: 'PHO 2021 (NOSEPT 2022 Table 13.6)', note: SPREAD_NOTE,
    get: (u) => when(u.facts.has.socio > 0, per(u.facts.pipedHouseholds, u.facts.households, 100)),
  },
  {
    id: 'sanitation', lens: 'water', label: 'Households with basic sanitation', format: 'pct', kind: 'A', rollup: 'weighted-mean',
    levels: LGU, rankAt: LGU, direction: 1, tier: 'A', source: 'PHO 2021 (NOSEPT 2022 Table 8.13A)', note: SPREAD_NOTE,
    get: (u) => when(u.facts.has.socio > 0, per(u.facts.sanitationHouseholds, u.facts.households, 100)),
  },

  // ------------------------------------------------------------------ hazards & environment
  {
    id: 'surge-residents', lens: 'hazards', label: 'Residents reached by storm surge', format: 'count', kind: 'M', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: -1, tier: 'B', source: 'Project NOAH storm surge advisories',
    get: (u) => when(u.facts.has.population > 0, d(u).surgeResidents),
  },
  {
    id: 'surge-value', lens: 'hazards', label: 'Estimated value reached by storm surge', format: 'peso', kind: 'E', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, direction: -1, tier: 'C', source: 'Project NOAH; building value estimates',
    get: (u) => when(u.facts.has.property > 0, d(u).surgeValue),
  },
  {
    id: 'low-lying', lens: 'hazards', label: 'Land below 3 m', unit: 'of area', format: 'pct', kind: 'N', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: -1, tier: 'B', source: 'Copernicus GLO-30 DEM',
    get: (u) => (u.facts.has.analytics > 0 ? fin(d(u).lowLyingPct) : null),
  },
  {
    id: 'tree-cover', lens: 'hazards', label: 'Tree cover', unit: 'of area', format: 'pct', kind: 'N', rollup: 'share',
    levels: BOTH, rankAt: BOTH, direction: 1, tier: 'B', source: 'ESA WorldCover 2021',
    get: (u) => fin(d(u).treePct),
  },
];

/** An LGU level rolls up to the districts and utility areas (both partition the LGUs). */
const withGroups = (lv: Level[], lguOnly?: boolean, groups: Level[] = ['district', 'utility']): Level[] =>
  lv.includes('lgu') && !lguOnly ? [...new Set<Level>([...lv, ...groups])] : lv;

const finish = (def: Def): Indicator => {
  const [native, flow] = PROVENANCE[def.id] ?? ['building', 'up'];
  return { ...def, native, flow, levels: withGroups(def.levels, def.lguOnly, def.groups), rankAt: withGroups(def.rankAt, def.lguOnly, def.groups) };
};

export const INDICATORS: Indicator[] = DEFS.map(finish);

export const INDICATOR_BY_ID = new Map(INDICATORS.map((i) => [i.id, i]));

// ------------------------------------------------------------------ elections
// Counted per city or municipality (native LGU), summed to congressional districts and the province; never to
// barangays (no precinct data) or utility areas (not an electoral grouping). Neutral: no direction, ranked by size.
const ELECTION_SOURCE = 'COMELEC results via OpenHalalan (2010–2025)';
const DISTRICTS_ONLY: Level[] = ['district'];
const localT = (u: ReportUnit, year: string, race: LocalRace = 'mayor') => u.elections?.local[year]?.[race];
const raceShare = (u: ReportUnit, year: string, race: RaceId, name: string) => {
  const t = u.elections?.races[year]?.[race];
  return t && t.total > 0 ? (100 * (t.votes[name] ?? 0)) / t.total : null;
};
const ELECTION_DEFS: Def[] = [
  {
    id: 'votes-cast', lens: 'elections', label: `Votes cast for mayor (${LATEST_YEAR})`, format: 'count', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ELECTION_SOURCE,
    note: 'Votes in the mayor race: close to ballots cast, less blank votes.',
    get: (u) => fin(localT(u, LATEST_YEAR)?.votes),
  },
  {
    id: 'votes-change', lens: 'elections', label: 'Change in votes cast for mayor, 2022–2025', format: 'pct', kind: 'N', rollup: 'ratio',
    levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ELECTION_SOURCE,
    get: (u) => {
      const a = localT(u, '2022')?.votes;
      const b = localT(u, LATEST_YEAR)?.votes;
      return a && b ? (100 * (b - a)) / a : null;
    },
  },
  {
    id: 'turnout-proxy', lens: 'elections', label: `Votes for mayor per 100 residents aged 18+ (${LATEST_YEAR})`, format: 'decimal', kind: 'N',
    rollup: 'ratio', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'C',
    source: `${ELECTION_SOURCE}; PSA 2024 ages`,
    note: 'A turnout proxy for comparing years: no registered-voter counts per LGU before 2025. For 2025, see Voter turnout (2025), counted from the election returns.',
    get: (u) => {
      const v = localT(u, LATEST_YEAR)?.votes;
      const a = adults18(u.facts.ages);
      return v && a > 0 ? (100 * v) / a : null;
    },
  },
  {
    id: 'mayor-margin', lens: 'elections', label: `Mayor's winning margin (${LATEST_YEAR})`, unit: 'points', format: 'decimal', kind: 'N',
    rollup: 'ratio', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ELECTION_SOURCE,
    note: 'Winner minus runner-up, as a share of the votes; 100 where uncontested. Districts: summed margins ÷ summed votes.',
    get: (u) => {
      const t = localT(u, LATEST_YEAR);
      return t && t.votes > 0 ? (100 * t.margin) / t.votes : null;
    },
  },
  {
    id: 'uncontested', lens: 'elections', label: 'Uncontested mayor races, 2010–2025', format: 'count', kind: 'N', rollup: 'sum',
    levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ELECTION_SOURCE,
    note: '2010 is missing for 5 LGUs.',
    get: (u) => (u.elections ? Object.values(u.elections.local).reduce((a, r) => a + (r.mayor?.uncontested ?? 0), 0) : null),
  },
  {
    id: 'independent-share', lens: 'elections', label: `Votes for independents, mayor and vice mayor (${LATEST_YEAR})`, format: 'pct', kind: 'N',
    rollup: 'share', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ELECTION_SOURCE,
    get: (u) => {
      const m = localT(u, LATEST_YEAR);
      const v = localT(u, LATEST_YEAR, 'vice-mayor');
      const tot = (m?.votes ?? 0) + (v?.votes ?? 0);
      return tot > 0 ? (100 * ((m?.partyVotes.IND ?? 0) + (v?.partyVotes.IND ?? 0))) / tot : null;
    },
  },
];
for (const def of ELECTION_DEFS) PROVENANCE[def.id] = ['lgu', 'up'];
for (const ind of ELECTION_DEFS.map(finish)) {
  INDICATORS.push(ind);
  INDICATOR_BY_ID.set(ind.id, ind);
}

// 2025 by barangay: COMELEC precinct election returns, summed from barangays (native) to LGUs, districts and the
// province. Turnout is real here (registered voters and voters from each return), unlike the LGU history's proxy.
const ER_SOURCE = 'COMELEC 2025 election returns per clustered precinct (via klescosia/ph-elections2025)';
const ELECTION_2025_DEFS: Def[] = [
  {
    id: 'turnout-2025', lens: 'elections-barangay', label: 'Voter turnout (2025)', format: 'pct', kind: 'N', rollup: 'ratio',
    levels: BOTH, rankAt: BOTH, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ER_SOURCE,
    note: 'Voters ÷ registered voters, from each clustered precinct\'s election return; summed before dividing.',
    get: (u) => (u.vote25 && u.vote25.registered > 0 ? (100 * u.vote25.voted) / u.vote25.registered : null),
  },
  {
    id: 'mayor-winner-share-2025', lens: 'elections-barangay', label: 'Votes for the elected mayor (2025)', format: 'pct', kind: 'N',
    rollup: 'ratio', levels: BOTH, rankAt: BOTH, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ER_SOURCE,
    note: "Share of this area's mayor votes that went to the candidate who won the LGU: strongholds and weak spots.",
    get: (u) => (u.vote25 && u.vote25.mayorVotes > 0 ? (100 * u.vote25.mayorWinnerVotes) / u.vote25.mayorVotes : null),
  },
  {
    id: 'registered-2025', lens: 'elections-barangay', label: 'Registered voters (2025)', format: 'count', kind: 'A', rollup: 'sum',
    levels: BOTH, rankAt: BOTH, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ER_SOURCE,
    note: 'From the clustered precincts\' election returns; areas where a return lacks its header are left out.',
    get: (u) => (u.vote25 && u.vote25.registered > 0 ? u.vote25.registered : null),
  },
  {
    id: 'mayor-lost-barangays-2025', lens: 'elections', label: 'Barangays the elected mayor did not carry (2025)', format: 'count',
    kind: 'N', rollup: 'sum', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A', source: ER_SOURCE,
    note: 'Barangays where another mayoral candidate led.',
    get: (u) => (u.vote25 ? u.vote25.mayorLostBarangays : null),
  },
];
for (const def of ELECTION_2025_DEFS) PROVENANCE[def.id] = ['barangay', 'up'];
for (const ind of ELECTION_2025_DEFS.map(finish)) {
  INDICATORS.push(ind);
  INDICATOR_BY_ID.set(ind.id, ind);
}

const register = (def: Def) => {
  if (INDICATOR_BY_ID.has(def.id)) return;
  PROVENANCE[def.id] = ['lgu', 'up'];
  const ind = finish(def);
  INDICATORS.push(ind);
  INDICATOR_BY_ID.set(ind.id, ind);
};

/**
 * Candidate and party indicators, named from the results once the province is built: the province's top 3 for
 * president and vice president (2010, 2016, 2022), its top 12 senators (2022, 2025), and the mayor vote share and
 * mayoralties won of each party that won a mayoralty (2022, 2025).
 */
export function registerElectionIndicators(p: ProvinceData): void {
  const e = p.province.elections;
  if (!e) return;
  const races: Array<[string, RaceId, number]> = [
    ...PRESIDENTIAL_YEARS.flatMap((y) => [[y, 'president', 3], [y, 'vice-president', 3]] as Array<[string, RaceId, number]>),
    ['2022', 'senator', 12],
    ['2025', 'senator', 12],
  ];
  for (const [year, race, top] of races) {
    const label = race === 'president' ? 'President' : race === 'vice-president' ? 'Vice President' : 'Senator';
    for (const c of ranked(e.races[year]?.[race]).slice(0, top)) {
      register({
        id: `vote-${year}-${race}-${slugOf(c.name)}`, lens: 'national-vote', label: `${year} ${label}: ${displayName(c.name)}`,
        unit: 'of votes', format: 'pct', kind: 'N', rollup: 'share', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY,
        direction: 0, tier: 'A', source: ELECTION_SOURCE,
        note: `${c.party || 'No party recorded'}. Share of this race's votes counted in the place (a partial count of a national race).`,
        get: (u) => raceShare(u, year, race, c.name),
      });
    }
  }
  for (const year of ['2022', LATEST_YEAR]) {
    const t = e.local[year]?.mayor;
    if (!t) continue;
    const parties = Object.entries(t.partyWins).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    for (const party of parties) {
      const name = p.elections?.parties[party] ?? party;
      register({
        id: `mayor-party-${year}-${slugOf(party)}`, lens: 'elections', label: `Mayor votes: ${name} (${year})`, unit: 'of votes',
        format: 'pct', kind: 'N', rollup: 'share', levels: LGU, rankAt: LGU, groups: DISTRICTS_ONLY, direction: 0, tier: 'A',
        source: ELECTION_SOURCE, note: 'Party as filed; a ticket with United Negros Alliance counts under the national party.',
        get: (u) => {
          const m = u.elections?.local[year]?.mayor;
          return m && m.votes > 0 ? (100 * (m.partyVotes[party] ?? 0)) / m.votes : null;
        },
      });
      register({
        id: `mayors-won-${year}-${slugOf(party)}`, lens: 'elections', label: `Mayoralties won: ${name} (${year})`, format: 'count',
        kind: 'N', rollup: 'sum', levels: LGU, rankAt: DISTRICTS_ONLY, groups: DISTRICTS_ONLY, direction: 0, tier: 'A',
        source: ELECTION_SOURCE, note: 'Counted per district; an LGU shows 1 or 0.',
        get: (u) => {
          const m = u.elections?.local[year]?.mayor;
          return m ? m.partyWins[party] ?? 0 : null;
        },
      });
    }
  }
}
onProvinceBuilt(registerElectionIndicators);

/** Order of units from small to large; districts and utility areas are both groups of LGUs. */
export const NATIVE_ORDER: Record<Native | Level | 'province', number> = {
  building: 0, barangay: 1, lgu: 2, district: 3, utility: 3, province: 4,
};

/** Whether an indicator can be shown at a unit level. The province shows every indicator. */
export const shownAt = (ind: Indicator, level: UnitLevel): boolean => level === 'province' || ind.levels.includes(level);

/** Indicators of a lens that exist at a level. */
export function lensIndicators(lens: LensId, level: UnitLevel): Indicator[] {
  return INDICATORS.filter((i) => i.lens === lens && shownAt(i, level));
}

/** Indicators of a lens published for a unit larger than `level`: shown as the containing unit's figure. */
export function lensContextIndicators(lens: LensId, level: UnitLevel): Indicator[] {
  if (level === 'province') return [];
  return INDICATORS.filter((i) => i.lens === lens && !shownAt(i, level) && NATIVE_ORDER[i.native] > NATIVE_ORDER[level]);
}

/** Lenses with at least one indicator at a level. */
export function lensesAt(level: UnitLevel): Lens[] {
  return LENSES.filter((l) => lensIndicators(l.id, level).length > 0);
}

export interface IndicatorRank {
  rank: number;
  of: number;
  /** "better" / "worse" half for directional indicators, null otherwise. */
  side: 'better' | 'worse' | null;
}

/** Rank of `unit` among `peers` for an indicator, or null where ranking is not meaningful (rankAt) or the value is
 *  missing. Rank 1 is the best for directional indicators and the largest for neutral ones. */
export function rankIndicator(ind: Indicator, unit: ReportUnit, peers: ReportUnit[]): IndicatorRank | null {
  if (unit.level === 'province' || !ind.rankAt.includes(unit.level)) return null;
  const v = ind.get(unit);
  if (v === null) return null;
  const vals = peers.map((p) => ind.get(p)).filter((x): x is number => x !== null);
  const sign = ind.direction === -1 ? -1 : 1;
  const rank = vals.filter((x) => sign * x > sign * v).length + 1;
  const of = vals.length;
  const side = ind.direction === 0 || of < 2 ? null : rank <= Math.ceil(of / 2) ? 'better' : 'worse';
  return { rank, of, side };
}

/** Units of a level, for ranks: the province's LGUs, districts or utility areas, or an LGU's barangays. */
export function peersOf(p: ProvinceData, unit: ReportUnit): ReportUnit[] {
  switch (unit.level) {
    case 'barangay':
      return p.lgus.find((l) => l.lgu === unit.lgu)?.children ?? [];
    case 'lgu':
      return p.lgus;
    case 'district':
      return p.districts;
    case 'utility':
      return p.utilities;
    default:
      return [];
  }
}

/** The unit of `level` that contains `unit` (a barangay's LGU, an LGU's district or utility area, the province). */
export function containingUnit(p: ProvinceData, unit: ReportUnit, level: UnitLevel): ReportUnit | null {
  if (level === unit.level) return unit;
  if (level === 'province') return p.province;
  const lgu = unit.level === 'barangay' ? p.lgus.find((l) => l.lgu === unit.lgu) ?? null : unit.level === 'lgu' ? unit : null;
  if (!lgu) return null;
  if (level === 'lgu') return lgu;
  if (level === 'district' || level === 'utility') {
    const id = lgu.groups?.[level];
    return (level === 'district' ? p.districts : p.utilities).find((g) => g.id === `${level}:${id}`) ?? null;
  }
  return null;
}

export interface ContextFigure {
  indicator: Indicator;
  /** The unit the figure belongs to (the indicator's native unit, or the smallest level it exists at). */
  unit: ReportUnit;
  value: number | null;
  rank: IndicatorRank | null;
}

/** A top-down figure for a unit below its native level: the containing unit's value and its rank there. */
export function contextFor(p: ProvinceData, ind: Indicator, unit: ReportUnit): ContextFigure | null {
  if (shownAt(ind, unit.level)) return null;
  const level: UnitLevel = ind.native === 'utility' ? 'utility' : ind.native === 'province' ? 'province' : (ind.levels[0] ?? 'province');
  const host = containingUnit(p, unit, level);
  if (!host) return null;
  return { indicator: ind, unit: host, value: ind.get(host), rank: rankIndicator(ind, host, peersOf(p, host)) };
}

/** Sort units for a ranking table: best (or largest) first, missing values last. */
export function rankTable(ind: Indicator, units: ReportUnit[]): Array<{ unit: ReportUnit; value: number | null; rank: number | null }> {
  const sign = ind.direction === -1 ? -1 : 1;
  const rows = units.map((unit) => ({ unit, value: ind.get(unit) }));
  rows.sort((a, b) => (a.value === null ? 1 : b.value === null ? -1 : sign * (b.value - a.value)));
  let last: number | null = null;
  let lastRank = 0;
  return rows.map((r, i) => {
    if (r.value === null) return { ...r, rank: null };
    if (r.value !== last) lastRank = i + 1;
    last = r.value;
    return { ...r, rank: lastRank };
  });
}

export const TIER_LABELS: Record<Tier, string> = {
  A: 'Published count',
  B: 'Derived from published data',
  C: 'Modelled or assumed',
};

const int = (v: number) => Math.round(v).toLocaleString('en-PH');
const dec = (v: number) => (Math.abs(v) >= 100 ? int(v) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

/** An indicator value as text, with its unit where the format does not carry one. */
export function formatIndicator(ind: Indicator, v: number | null, withUnit = true): string {
  if (v === null) return '–';
  let s: string;
  switch (ind.format) {
    case 'count':
      s = int(v);
      break;
    case 'pct':
      s = `${v.toFixed(Math.abs(v) < 10 ? 1 : 0)}%`;
      break;
    case 'peso':
      s = v >= 1e9 ? `₱${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `₱${(v / 1e6).toFixed(1)}M` : `₱${int(v)}`;
      break;
    case 'ha':
      s = `${int(v)} ha`;
      break;
    case 'km':
      s = `${int(v)} km`;
      break;
    case 'mwh':
      s = v >= 1e3 ? `${(v / 1e3).toFixed(v < 1e5 ? 1 : 0)} GWh` : `${int(v)} MWh`;
      break;
    default:
      s = dec(v);
  }
  return withUnit && ind.unit ? `${s} ${ind.unit}` : s;
}
