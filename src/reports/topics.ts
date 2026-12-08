/**
 * Topic reports. Each topic works at every scope: at the province it compares the LGUs, at an LGU it compares
 * its barangays (reusing the LGU reports in lguReports.ts), and for a barangay it profiles the one place against
 * its LGU and the province. All comparison numbers come from the unit model (units.ts).
 */
import type { BuildingPoiRecord } from '../layers/types';
import type { BarangayBundle } from '../utils/barangayData';
import { AGE_LABELS, AGE_BANDS } from '../utils/barangayData';
import type { MobilitySimStats } from '../utils/mobilityTypes';
import type { ReportChart } from './charts';
import type { CorridorSnapshot } from './corridors';
import {
  PROPERTY_CAVEAT,
  barangayProfile,
  businessReport,
  citySnapshot,
  corridorReport,
  dataQuality,
  electricityReport,
  hazardCaveats,
  mobilityReport,
  propertyReport,
  purposeReport,
  ranking,
  terrainReport,
  tripGenReport,
  zonalCaveat,
} from './lguReports';
import type { TripGenSnapshot } from './tripGeneration';
import { decodeSegment, roadClassLabel, type RoadIndexPlace, type RoadInventoryFile, type RoadInventoryIndex, type RoadInventorySummary } from '../utils/roadInventory';
import { getRecordsState } from '../records/store';
import { summarizeGovernanceRecords } from '../records/rptCalculator';
import type { WatershedCandidates } from '../watershed/types';
import { energyReport, type PowerPoints } from './energy';
import { ELECTION_VIEWS, electionsReport } from './electionsReport';
import type { ReportContext, ReportOutput, ReportSection, ReportTable, ReportTile, UnelectrifiedCluster } from './types';
import { CLASS_LABELS, PURPOSE_LABELS, d, rankAmong, type ReportUnit, type ScopeData, type ScopeLevel } from './units';
import { POP_CITATION, POP_LABEL } from '../utils/censusSource';
import { median } from '../utils/smv';

// ---------------------------------------------------------------- formatting

const fin = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
export const n0 = (v: number | null | undefined) => (fin(v) ? Math.round(v).toLocaleString('en-PH') : '–');
export const n1 = (v: number | null | undefined) => (fin(v) ? v.toLocaleString('en-PH', { maximumFractionDigits: 1 }) : '–');
export const p1 = (v: number | null | undefined) => (fin(v) ? `${v.toFixed(1)}%` : '–');
const p0 = (v: number | null | undefined) => (fin(v) ? `${v.toFixed(0)}%` : '–');
/** ₱ with a B / M suffix. */
export function money(v: number | null | undefined): string {
  if (!fin(v)) return '–';
  if (Math.abs(v) >= 1e9) return `₱${(v / 1e9).toLocaleString('en-PH', { maximumFractionDigits: 1 })} B`;
  if (Math.abs(v) >= 1e6) return `₱${(v / 1e6).toLocaleString('en-PH', { maximumFractionDigits: 0 })} M`;
  return `₱${n0(v)}`;
}
const mPeso = (v: number) => Math.round(v / 1e6);
const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);

// ---------------------------------------------------------------- scope helpers

const peerNoun = (u: ReportUnit) => (u.level === 'lgu' ? 'LGUs' : 'barangays');
const childNoun = (data: ScopeData) => (data.subject.level === 'province' ? 'LGU' : 'Barangay');
/** Lower-case child noun for running text ("LGU" stays upper case). */
const childWord = (data: ScopeData) => (data.subject.level === 'province' ? 'LGU' : 'barangay');

/** The subject, then its LGU (for a barangay), then the province: the rows of "this vs that" charts. */
function chain(data: ScopeData): ReportUnit[] {
  const out = [data.subject];
  if (data.parent && data.parent !== data.province.province) out.push(data.parent);
  if (data.subject !== data.province.province) out.push(data.province.province);
  return out;
}

/** "#4 of 32 LGUs · 2.1× province" for the subject's value of `get`. */
function compareLine(data: ScopeData, get: (u: ReportUnit) => number | null | undefined, opts: { ratio?: boolean } = {}): string | undefined {
  const parts: string[] = [];
  const s = data.subject;
  if (s.level !== 'province') {
    const r = rankAmong(data.peers, s, get);
    if (r) parts.push(`#${r.rank} of ${r.of} ${s.level === 'barangay' ? `in ${s.lguName}` : peerNoun(s)}`);
    if (s.level === 'barangay') {
      const rp = rankAmong(data.province.barangays, s, get);
      if (rp) parts.push(`#${rp.rank} of ${rp.of} in province`);
    }
    if (opts.ratio && data.parent) {
      const mine = get(s);
      const theirs = get(data.parent);
      if (fin(mine) && fin(theirs) && theirs > 0) {
        parts.push(`${(mine / theirs).toLocaleString('en-PH', { maximumFractionDigits: 1 })}× ${data.parent.level === 'province' ? 'province' : 'LGU'}`);
      }
    }
  }
  return parts.length ? parts.join(' · ') : undefined;
}

function tile(data: ScopeData, label: string, value: string, get?: (u: ReportUnit) => number | null | undefined, ratio = false): ReportTile {
  return { label, value, sub: get ? compareLine(data, get, { ratio }) : undefined };
}

type Col = [string, (u: ReportUnit) => string | number | null];

/** One row per unit, with row ids so the panel can drill into it. */
function unitTable(units: ReportUnit[], cols: Col[], sortBy: (u: ReportUnit) => number, nameCol: string): ReportTable {
  const rows = [...units].sort((a, b) => sortBy(b) - sortBy(a));
  return {
    columns: [nameCol, ...cols.map((c) => c[0])],
    rows: rows.map((u) => [u.name, ...cols.map((c) => c[1](u))]),
    rowIds: rows.map((u) => u.id),
  };
}

const top = (units: ReportUnit[], by: (u: ReportUnit) => number, n = 15) => [...units].sort((a, b) => by(b) - by(a)).slice(0, n);
const shortName = (u: ReportUnit) => u.name.replace(/ City$/, '');

function header(data: ScopeData, title: string): Pick<ReportOutput, 'title' | 'subtitle'> {
  const s = data.subject;
  const where =
    s.level === 'province'
      ? `${data.province.name} · ${data.province.lgus.length} LGUs · ${n0(s.facts.barangays)} barangays`
      : s.level === 'lgu'
        ? `${s.name} · ${s.kind === 'city' ? 'City' : 'Municipality'} · ${n0(s.facts.barangays)} barangays`
        : `${/^barangay\b/i.test(s.name) ? s.name : `Barangay ${s.name}`} · ${s.lguName}${s.kind ? ` · ${s.kind}` : ''}`;
  return { title: `${title}: ${s.name}`, subtitle: where };
}

function tilesSection(tiles: ReportTile[]): ReportSection {
  return { heading: 'At a glance', tiles };
}

// ---------------------------------------------------------------- LGU report context (old reports)

export interface LiveInputs {
  pois?: Record<string, BuildingPoiRecord> | null;
  clusters?: UnelectrifiedCluster[] | null;
  mobilityStats?: MobilitySimStats | null;
  tripGen?: TripGenSnapshot | null;
  corridors?: CorridorSnapshot | null;
  corridorA?: string | null;
  corridorB?: string | null;
}

/** The context the LGU reports were written against, built from one LGU's bundle. */
export function lguContext(b: BarangayBundle, barangay: string | null, live: LiveInputs = {}): ReportContext | null {
  if (!b.analytics) return null;
  return {
    placeName: b.place?.displayName ?? b.slug,
    analytics: b.analytics,
    property: b.property,
    population: b.population,
    electrification: b.electrification ? { meta: b.electrification, clusters: live.clusters ?? [] } : null,
    purposeMix: b.demand && b.demographics ? { demand: b.demand, demographics: b.demographics, typology: b.typology } : null,
    pois: live.pois ?? {},
    barangay,
    mobilityStats: live.mobilityStats ?? null,
    tripGen: live.tripGen ?? null,
    corridors: live.corridors ?? null,
    corridorA: live.corridorA ?? null,
    corridorB: live.corridorB ?? null,
    zonalTierCounts: b.zonal?.tierCounts ?? null,
    zonalTierLabels: b.zonal?.tierLabels ?? null,
  };
}

// ---------------------------------------------------------------- topic type

export interface TopicView {
  id: string;
  label: string;
  /** Reads the mobility simulation, which runs only for the LGU open on the map. */
  needsSim?: boolean;
  needsCorridors?: boolean;
  needsTripTally?: boolean;
}

export interface TopicInput {
  data: ScopeData;
  /** LGU-report context for LGU and barangay scope. */
  ctx: ReportContext | null;
  view: string | null;
  /** True when the scope's LGU is the one open on the map (the simulation is available). */
  isActivePlace: boolean;
  /** The LGU's road inventory, for topics with needs.roads (undefined while loading, null if not built). */
  roads?: RoadInventoryFile | null;
  /** Province rollup of every LGU's inventory, for roads at province scope (undefined while loading). */
  roadIndex?: RoadInventoryIndex | null;
  /** Province-wide screened water resource candidates (undefined while loading). */
  water?: WatershedCandidates | null;
  /** Province power plants and substations for the energy report (undefined while loading, null if not built). */
  power?: PowerPoints | null;
}

export interface Topic {
  id: string;
  title: string;
  description: string;
  /** Sub-reports at a scope (only Mobility has more than one). */
  views?: (level: ScopeLevel) => TopicView[];
  /** Extra per-LGU files the panel should load for this topic at LGU / barangay scope. */
  needs?: { pois?: boolean; clusters?: boolean; roads?: boolean };
  build: (input: TopicInput) => ReportOutput;
}

/** Sections of an LGU report, without its own title (the topic header replaces it). */
const lguSections = (out: ReportOutput) => out.sections;

// ---------------------------------------------------------------- shared column sets

const overviewCols = (level: ScopeLevel): Col[] => [
  ...(level === 'province' ? ([['Barangays', (u) => u.facts.barangays]] as Col[]) : ([['Area type', (u) => u.kind ?? '–']] as Col[])),
  ['Residents', (u) => Math.round(u.facts.population)],
  ['Area km²', (u) => n1(u.facts.areaKm2)],
  ['Buildings', (u) => u.facts.buildings],
  ['Buildings/km²', (u) => Math.round(d(u).buildingDensity ?? 0)],
  ['Coverage %', (u) => n1(d(u).coveragePct)],
  ['Commercial %', (u) => n1(d(u).commercialPct)],
  ['POIs', (u) => u.facts.poiCount],
  ['Value ₱M', (u) => mPeso(d(u).valueTotal)],
  ['People in dark buildings', (u) => Math.round(d(u).darkPeople)],
  ['Residents reached by surge', (u) => Math.round(d(u).surgeResidents)],
];

function overviewTiles(data: ScopeData): ReportTile[] {
  const s = data.subject;
  const x = d(s);
  return [
    tile(data, `Residents (${POP_LABEL})`, n0(s.facts.population), (u) => u.facts.population),
    tile(data, 'Buildings', n0(s.facts.buildings), (u) => u.facts.buildings),
    tile(data, 'Buildings per km²', n0(x.buildingDensity), (u) => d(u).buildingDensity, true),
    tile(data, 'Est. property value', money(x.valueTotal), (u) => d(u).valueTotal),
    tile(data, 'People in dark buildings', n0(x.darkPeople), (u) => d(u).darkPeople),
    tile(data, 'Residents reached by surge', n0(x.surgeResidents), (u) => d(u).surgeResidents),
  ];
}

function classDonut(u: ReportUnit): ReportChart {
  return {
    kind: 'donut',
    title: 'Buildings by class',
    centerLabel: 'buildings',
    items: CLASS_LABELS.map((label, i) => ({ label, value: u.facts.classes[i] ?? 0 })),
  };
}

function childrenSection(data: ScopeData, heading: string, cols: Col[], sortBy: (u: ReportUnit) => number, charts: ReportChart[] = [], note?: string): ReportSection[] {
  if (!data.children.length) return [];
    const noun = childWord(data);
  const keepNote = note && data.subject.level === 'province';
  const fix = (c: ReportChart): ReportChart => ({ ...c, title: c.title.replace(/LGUs/g, `${noun}s`) });
  return [{ heading, charts: charts.map(fix), table: unitTable(data.children, cols, sortBy, childNoun(data)), note: keepNote ? note : `Click a row to open that ${noun}.` }];
}

// ---------------------------------------------------------------- topics

const overview: Topic = {
  id: 'overview',
  title: 'Overview',
  description: 'Headline numbers, building mix and how this place compares.',
  build: ({ data, ctx }) => {
    const s = data.subject;
    const head = header(data, 'Overview');
    const tiles = tilesSection(overviewTiles(data));
    if (s.level === 'province') {
      return {
        ...head,
        sections: [
          tiles,
          { heading: 'Building mix', charts: [classDonut(s)], facts: [['Area', `${n0(s.facts.areaKm2)} km²`], ['Floor area', `${n1(s.facts.gfaM2 / 1e6)} million m²`], ['Points of interest', n0(s.facts.poiCount)]] },
          ...childrenSection(data, 'LGUs side by side', overviewCols('province'), (u) => u.facts.population, [
            { kind: 'bar', title: 'Residents by LGU', items: top(data.children, (u) => u.facts.population, 32).map((u) => ({ label: shortName(u), value: u.facts.population })) },
            {
              kind: 'scatter',
              title: 'Density vs tree cover',
              xLabel: 'Buildings per km²',
              yLabel: 'Tree cover %',
              points: data.children.filter((u) => d(u).treePct !== null).map((u) => ({ label: shortName(u), x: d(u).buildingDensity ?? 0, y: d(u).treePct ?? 0 })),
              note: 'Each dot is one LGU.',
            },
          ]),
        ],
        caveats: ['Building classes come from OSM tags, Overture and heuristics; many buildings are unclassified.', `Population is ${POP_LABEL}, spread to buildings by residential floor area.`],
      };
    }
    if (s.level === 'lgu' && ctx) {
      const snap = citySnapshot.build(ctx);
      const rank = ranking.build(ctx);
      return {
        ...head,
        sections: [
          tiles,
          ...lguSections(snap).filter((x) => x.heading !== 'Most built-up barangays'),
          ...childrenSection(data, 'Barangays side by side', overviewCols('lgu'), (u) => u.facts.population, rank.sections[0].charts ?? []),
        ],
        caveats: snap.caveats,
      };
    }
    if (s.level === 'barangay' && ctx) {
      const prof = barangayProfile.build(ctx);
      return { ...head, sections: [tiles, ...lguSections(prof)], caveats: prof.caveats };
    }
    return { ...head, sections: [tiles], caveats: [] };
  },
};

const people: Topic = {
  id: 'people',
  title: 'People',
  description: 'Residents, age structure, density, and the census against WorldPop.',
  build: ({ data }) => {
    const s = data.subject;
    const x = d(s);
    const ages = AGE_BANDS.map((k) => AGE_LABELS[k]);
    return {
      ...header(data, 'People'),
      sections: [
        tilesSection([
          tile(data, `Residents (${POP_LABEL})`, n0(s.facts.population), (u) => u.facts.population),
          { label: 'WorldPop 2020 estimate', value: n0(s.facts.worldpop), sub: fin(x.worldpopDiffPct) ? `${x.worldpopDiffPct > 0 ? '+' : ''}${x.worldpopDiffPct.toFixed(0)}% vs census` : undefined },
          tile(data, 'Residents per km²', n0(x.popDensity), (u) => d(u).popDensity, true),
          tile(data, 'Children (0–14)', p1(x.childrenPct), (u) => d(u).childrenPct),
          tile(data, 'Seniors (60+)', p1(x.seniorsPct), (u) => d(u).seniorsPct),
          tile(data, 'Residents per home', n1(x.residentsPerHome), (u) => d(u).residentsPerHome),
        ]),
        {
          heading: 'Age structure',
          charts: [
            { kind: 'bar', title: 'Residents by age', items: ages.map((label, i) => ({ label, value: Math.round(s.facts.ages[i] ?? 0) })) },
            ...(chain(data).length > 1
              ? ([{ kind: 'stack', title: 'Age mix compared', series: ages, normalize: true, rows: chain(data).map((u) => ({ label: shortName(u), values: u.facts.ages })) }] as ReportChart[])
              : []),
          ],
          table: { columns: ['Age', 'Residents', 'Share'], rows: ages.map((a, i) => [a, n0(s.facts.ages[i]), p1((100 * (s.facts.ages[i] ?? 0)) / Math.max(1, sum(s.facts.ages)))]) },
        },
        ...childrenSection(
          data,
          `Residents by ${childWord(data)}`,
          [
            ...(s.level === 'lgu' ? ([['Area type', (u) => u.kind ?? '–']] as Col[]) : []),
            ['Residents', (u) => Math.round(u.facts.population)],
            ['WorldPop', (u) => Math.round(u.facts.worldpop)],
            ['WorldPop vs census', (u) => (fin(d(u).worldpopDiffPct) ? `${d(u).worldpopDiffPct! > 0 ? '+' : ''}${d(u).worldpopDiffPct!.toFixed(0)}%` : '–')],
            ['Per km²', (u) => Math.round(d(u).popDensity ?? 0)],
            ['Children %', (u) => n1(d(u).childrenPct)],
            ['Seniors %', (u) => n1(d(u).seniorsPct)],
            ['Per home', (u) => n1(d(u).residentsPerHome)],
          ],
          (u) => u.facts.population,
          [
            { kind: 'bar', title: `Most residents, top 15`, items: top(data.children, (u) => u.facts.population).map((u) => ({ label: shortName(u), value: Math.round(u.facts.population) })) },
            {
              kind: 'scatter',
              title: 'Census vs WorldPop',
              xLabel: `${POP_LABEL} residents`,
              yLabel: 'WorldPop 2020',
              points: data.children.filter((u) => u.facts.worldpop > 0).map((u) => ({ label: shortName(u), x: u.facts.population, y: u.facts.worldpop })),
              note: 'Dots above the diagonal are where WorldPop counts more people than the census.',
            },
          ]
        ),
      ],
      caveats: [
        `Residents: ${POP_CITATION}, spread over each barangay’s homes by residential floor area.`,
        'WorldPop 2020 (constrained, 100 m) is a modelled grid, shown as a second opinion; it often differs from the census in rural barangays.',
      ],
    };
  },
};

const buildings: Topic = {
  id: 'buildings',
  title: 'Buildings & land use',
  description: 'Building classes, floor area, height, land cover and new construction.',
  build: ({ data }) => {
    const s = data.subject;
    const x = d(s);
    const codes = data.province.firstSeenCodes;
    const lcKeys = Object.entries(s.facts.landcoverKm2).sort((a, b) => b[1] - a[1]).map(([k]) => k).filter((k) => (x.landcoverPct[k] ?? 0) >= 0.5);
    const lcLabel = (k: string) => data.province.landcoverLabels[k] ?? k;
    return {
      ...header(data, 'Buildings & land use'),
      sections: [
        tilesSection([
          tile(data, 'Buildings', n0(s.facts.buildings), (u) => u.facts.buildings),
          tile(data, 'Floor area (est.)', `${n1(s.facts.gfaM2 / 1e6)} M m²`, (u) => u.facts.gfaM2),
          tile(data, 'Built coverage', p1(x.coveragePct), (u) => d(u).coveragePct, true),
          tile(data, 'Mean height', `${n1(x.meanHeight)} m`, (u) => d(u).meanHeight),
          tile(data, 'Commercial and mixed use', p1(x.commercialPct), (u) => d(u).commercialPct),
          tile(data, 'First seen 2017–2023', n0(x.newSince2017), (u) => d(u).newSince2017),
        ]),
        {
          heading: 'Building mix',
          charts: [
            classDonut(s),
            ...(chain(data).length > 1
              ? ([{ kind: 'stack', title: 'Class mix compared', series: CLASS_LABELS, normalize: true, rows: chain(data).map((u) => ({ label: shortName(u), values: u.facts.classes })) }] as ReportChart[])
              : []),
          ],
          table: { columns: ['Class', 'Buildings', 'Share'], rows: CLASS_LABELS.map((c, i) => [c, n0(s.facts.classes[i]), p1(x.classPct[i])]) },
        },
        ...(lcKeys.length
          ? [
              {
                heading: 'Land cover (satellite, 10 m)',
                charts: [
                  {
                    kind: 'stack',
                    title: 'Share of area',
                    series: lcKeys.map(lcLabel),
                    normalize: true,
                    rows: chain(data).map((u) => ({ label: shortName(u), values: lcKeys.map((k) => u.facts.landcoverKm2[k] ?? 0) })),
                  },
                ] as ReportChart[],
                table: { columns: ['Land cover', 'km²', 'Share'], rows: lcKeys.map((k) => [lcLabel(k), n1(s.facts.landcoverKm2[k]), p1(x.landcoverPct[k])]) },
                note: 'Tree cover includes canopy over houses and gardens, so it is much higher than mapped parks.',
              } as ReportSection,
            ]
          : []),
        ...(s.facts.has.firstSeen
          ? [
              {
                heading: 'When buildings first appear (satellite)',
                charts: [
                  {
                    kind: 'bar',
                    title: 'Buildings by first-seen year',
                    items: s.facts.firstSeen.slice(1).map((v, i) => ({ label: codes[i + 1] ?? String(i + 1), value: v })),
                  },
                ] as ReportChart[],
                facts: [
                  ['Present by 2016', n0(s.facts.firstSeen[1])],
                  ['First seen 2017–2023', n0(x.newSince2017)],
                  ['New building sites', n0(s.facts.newSites)],
                  ['No building signal in 2023', n0(s.facts.firstSeen[0])],
                ] as Array<[string, string]>,
              } as ReportSection,
            ]
          : []),
        ...childrenSection(
          data,
          `Buildings by ${childWord(data)}`,
          [
            ['Buildings', (u) => u.facts.buildings],
            ['Per km²', (u) => Math.round(d(u).buildingDensity ?? 0)],
            ['Coverage %', (u) => n1(d(u).coveragePct)],
            ['Floor area m²', (u) => Math.round(u.facts.gfaM2)],
            ['Mean height m', (u) => n1(d(u).meanHeight)],
            ['Residential %', (u) => n1(d(u).classPct[0])],
            ['Commercial + mixed %', (u) => n1(d(u).commercialPct)],
            ['Industrial %', (u) => n1(d(u).classPct[3])],
            ['Unclassified %', (u) => n1(d(u).unclassifiedPct)],
            ['Tree cover %', (u) => n1(d(u).treePct)],
            ['Built-up %', (u) => n1(d(u).builtPct)],
            ['First seen 2017+', (u) => d(u).newSince2017],
          ],
          (u) => u.facts.buildings,
          [{ kind: 'bar', title: 'Buildings first seen 2017–2023, top 15', items: top(data.children, (u) => d(u).newSince2017).map((u) => ({ label: shortName(u), value: d(u).newSince2017 })) }]
        ),
      ],
      caveats: [
        'Building classes come from OSM tags, Overture and heuristics; many buildings are unclassified.',
        'Heights are mostly estimated from footprint and context; few buildings have a measured height.',
        'First-seen years come from the Open Buildings 2.5D Temporal dataset (presence score ≥ 0.5 by year).',
      ],
    };
  },
};

const JOB_SECTOR_LABELS = ['Agriculture & forestry', 'Fishing', 'Industry', 'Services'];
const jobSectors = (u: ReportUnit) => [u.facts.jobs.agriculture, u.facts.jobs.fishing, u.facts.jobs.industry, u.facts.jobs.services];

const jobs: Topic = {
  id: 'jobs',
  title: 'Jobs & cropland',
  description: 'Modelled jobs by sector, farm and fishing jobs on cropland, and the range around them.',
  build: ({ data }) => {
    const s = data.subject;
    const x = d(s);
    if (!s.facts.has.employment) {
      return {
        ...header(data, 'Jobs & cropland'),
        sections: [{ heading: 'Not available', note: 'The employment files (barangay_employment.json) are missing for this place. Run the pipeline stages employment and barangay-employment.' }],
        caveats: [],
      };
    }
    const range = x.jobsLow !== null && x.jobsHigh !== null ? `${n0(x.jobsLow)} – ${n0(x.jobsHigh)}` : '–';
    return {
      ...header(data, 'Jobs & cropland'),
      sections: [
        tilesSection([
          tile(data, 'Jobs (modelled)', n0(x.jobsTotal), (u) => d(u).jobsTotal),
          { label: 'Range (95%, sampling error)', value: range },
          tile(data, 'Farm and fishing jobs', p1(x.farmJobsPct), (u) => d(u).farmJobsPct, true),
          tile(data, 'Cropland', `${n0(x.croplandHa)} ha`, (u) => d(u).croplandHa),
          tile(data, 'Farm jobs per cropland ha', n1(x.farmJobsPerHa), (u) => d(u).farmJobsPerHa),
          tile(data, 'Jobs per resident', n1(x.jobsPerResident), (u) => d(u).jobsPerResident),
        ]),
        {
          heading: 'Jobs by sector',
          charts: [
            { kind: 'donut', title: 'Jobs by sector', items: JOB_SECTOR_LABELS.map((label, i) => ({ label, value: jobSectors(s)[i] })) },
            ...(chain(data).length > 1
              ? ([{ kind: 'stack', title: 'Sector mix compared', series: JOB_SECTOR_LABELS, normalize: true, rows: chain(data).map((u) => ({ label: shortName(u), values: jobSectors(u) })) }] as ReportChart[])
              : []),
          ],
          table: {
            columns: ['Sector', 'Jobs', 'Share'],
            rows: JOB_SECTOR_LABELS.map((label, i) => [label, n0(jobSectors(s)[i]), p1(x.jobsTotal ? (100 * jobSectors(s)[i]) / x.jobsTotal : null)]),
          },
          note: 'Farm and fishing jobs are placed on cropland and shore cells by area. Industry and services follow the buildings, split at the LGU ratio.',
        },
        ...childrenSection(
          data,
          `Jobs and cropland by ${childWord(data)}`,
          [
            ['Jobs', (u) => Math.round(d(u).jobsTotal ?? 0)],
            ['Low', (u) => Math.round(d(u).jobsLow ?? 0)],
            ['High', (u) => Math.round(d(u).jobsHigh ?? 0)],
            ['Agriculture', (u) => Math.round(u.facts.jobs.agriculture)],
            ['Fishing', (u) => Math.round(u.facts.jobs.fishing)],
            ['Industry', (u) => Math.round(u.facts.jobs.industry)],
            ['Services', (u) => Math.round(u.facts.jobs.services)],
            ['Farm + fishing %', (u) => n1(d(u).farmJobsPct)],
            ['Cropland ha', (u) => Math.round(u.facts.croplandHa)],
            ['Farm jobs per ha', (u) => n1(d(u).farmJobsPerHa)],
            ['Jobs per resident', (u) => n1(d(u).jobsPerResident)],
          ],
          (u) => d(u).jobsTotal ?? 0,
          [{ kind: 'bar', title: 'Jobs by LGU, top 15', items: top(data.children, (u) => d(u).jobsTotal ?? 0).map((u) => ({ label: shortName(u), value: Math.round(d(u).jobsTotal ?? 0) })) }],
          'Farm jobs per hectare are equal across barangays of one LGU because jobs are spread by cropland area.'
        ),
      ],
      caveats: [
        'Modelled, not counted: PSA Labor Force Survey 2024 totals for the province, split with the Negros Island Region industry shares (January 2026) and spread by cropland (ESA WorldCover 2021), shore cells and buildings.',
        'The range is sampling error only (LFS standard errors). The regional-proxy and year-mismatch errors come on top and are not quantified.',
        'Jobs are persons employed, including part-time and seasonal work, at the place of work. Jobs per resident differ from residence-based rates because people commute.',
        'Bacolod keeps its calibrated network, so its farm jobs appear here but not in the trip simulation.',
      ],
    };
  },
};

function zonalSources(data: ScopeData, units: ReportUnit[]): string[] {
  const byDo = new Map<string, string[]>();
  for (const u of units) {
    const z = data.province.bundles.get(u.lgu ?? '')?.analytics?.zonal;
    if (!z) continue;
    const key = `DO ${z.department_order} (effective ${z.effectivity})`;
    byDo.set(key, [...(byDo.get(key) ?? []), shortName(u)]);
  }
  return [...byDo.entries()].map(([k, v]) => `${k}: ${v.join(', ')}`);
}

const property: Topic = {
  id: 'property',
  title: 'Property value',
  description: 'Estimated land and structure value from BIR zonal values and building size.',
  build: ({ data, ctx }) => {
    const s = data.subject;
    const x = d(s);
    const v = s.facts.value;
    const tiles = tilesSection([
      tile(data, 'Est. total value', money(x.valueTotal), (u) => d(u).valueTotal),
      tile(data, 'Land', money(v.land), (u) => u.facts.value.land),
      tile(data, 'Structures', money(v.structure), (u) => u.facts.value.structure),
      tile(data, 'Mean per building', money(x.valuePerBuilding), (u) => d(u).valuePerBuilding, true),
      tile(data, 'Matched to a named street', p1(x.streetMatchPct), (u) => d(u).streetMatchPct),
    ]);
    const head = header(data, 'Property value');
    const recState = getRecordsState();
    const scopedRecords =
      s.level === 'barangay'
        ? recState.records.filter(
            (r) => (r.barangay ?? '').toLowerCase() === s.name.toLowerCase()
          )
        : recState.records;
    const overlaySection: ReportSection | null =
      scopedRecords.length > 0
        ? (() => {
            const gov = summarizeGovernanceRecords(scopedRecords, recState.rptConfig);
            return {
              heading: 'Field-verified overlay summary (local CRUD)',
              facts: [
                ['Encoded records', `${n0(gov.totalRecords)} (${n0(gov.verifiedCount)} verified, ${n0(gov.createdCount)} newly added)`],
                ['Encoded assessed value', money(gov.encodedAssessedValuePhp)],
                ['Encoded annual RPT + SEF', `${money(gov.encodedAnnualRptPhp)}/yr`],
                ['Identified RPT uplift vs. baseline', `${gov.identifiedRptUpliftPhp >= 0 ? '+' : ''}${money(gov.identifiedRptUpliftPhp)}/yr`],
                ['Delinquent / unpermitted flags', `${n0(gov.delinquentCount)} delinquent (${money(gov.delinquentArrearsPhp)} arrears) · ${n0(gov.unpermittedCommercialCount)} unpermitted`],
              ],
              note: 'Calculated from local non-destructive field overlays stored in IndexedDB using RA 7160 assessment levels.',
            };
          })()
        : null;
    if (s.level === 'lgu' && ctx?.property) {
      const out = propertyReport.build(ctx);
      return { ...head, sections: [tiles, ...(overlaySection ? [overlaySection] : []), ...lguSections(out)], caveats: out.caveats };
    }
    const groups = Object.entries(v.byGroup).sort((a, b) => b[1].total - a[1].total);
    const tierLabels = data.province.tierLabels;
    const sections: ReportSection[] = [
      tiles,
      ...(overlaySection ? [overlaySection] : []),
      {
        heading: 'Value by land use',
        charts: [
          { kind: 'donut', title: 'Land vs structures', centerLabel: '₱ total', items: [{ label: 'Land', value: v.land }, { label: 'Structures', value: v.structure }] },
          { kind: 'bar', title: 'Value by land use (₱M)', items: groups.map(([k, g]) => ({ label: k[0].toUpperCase() + k.slice(1), value: mPeso(g.total) })) },
        ],
        table: {
          columns: ['Land use', 'Buildings', 'Value ₱M', 'Mean per building'],
          rows: groups.map(([k, g]) => [k[0].toUpperCase() + k.slice(1), n0(g.buildings), n0(mPeso(g.total)), money(g.total / Math.max(1, g.buildings))]),
        },
      },
      {
        heading: 'How reliable is the zonal match?',
        charts: [
          {
            kind: 'bar',
            title: 'Buildings by match level',
            items: v.tiers.map((t, i) => ({ label: tierLabels[i] ?? `Tier ${i + 1}`, value: t })).filter((t) => t.value > 0),
          },
        ],
        note: 'Only buildings matched to a named street use that street’s value; the rest use the barangay “all other streets” value.',
      },
    ];
    if (s.level === 'barangay' && s.item) {
      const it = s.item;
      sections.push({
        heading: 'BIR zonal values (land)',
        facts: [
          ['Residential median', it.zonal_res_median ? `₱${n0(it.zonal_res_median)}/m²` : '–'],
          ['Residential max', it.zonal_res_max ? `₱${n0(it.zonal_res_max)}/m²` : '–'],
          ['Commercial median', it.zonal_com_median ? `₱${n0(it.zonal_com_median)}/m²` : '–'],
          ['Commercial max', it.zonal_com_max ? `₱${n0(it.zonal_com_max)}/m²` : '–'],
        ],
        table: it.zonal_top_commercial?.length
          ? { columns: ['Top commercial street', 'Vicinity', '₱/m²'], rows: it.zonal_top_commercial.map((t) => [t.street, t.vicinity, n0(t.value)]) }
          : undefined,
      });
    }
    if (s.facts.has.smv > 0) {
      const sm = s.facts.smv;
      const c28 = median(sm.com28);
      const c17 = median(sm.com17);
      const chg = median(sm.comChg);
      const sd = median(sm.sd28);
      const bir = it_birCom(s);
      sections.push({
        heading: 'Proposed 2028 SMV (Bacolod)',
        facts: [
          ['Street rows (median)', c28 ? `₱${n0(c28)}/m²` : '–'],
          ['Same rows in 2017 (median)', c17 ? `₱${n0(c17)}/m²` : '–'],
          ['Median change vs 2017', chg !== null && chg !== undefined ? `${chg >= 0 ? '+' : ''}${n0(chg)}%` : '–'],
          ['Residential subdivisions (median)', sd ? `₱${n0(sd)}/m²` : '–'],
          ['BIR commercial median, for comparison', bir ? `₱${n0(bir)}/m²` : '–'],
        ],
        note: 'Proposed 2028 values, not yet adopted. BIR zonal values are a separate schedule.',
      });
    }
    sections.push(
      ...childrenSection(
        data,
        `Value by ${childWord(data)}`,
        [
          ['Buildings valued', (u) => u.facts.value.buildings],
          ['Land ₱M', (u) => mPeso(u.facts.value.land)],
          ['Structures ₱M', (u) => mPeso(u.facts.value.structure)],
          ['Total ₱M', (u) => mPeso(d(u).valueTotal)],
          ['Mean ₱ per building', (u) => Math.round(d(u).valuePerBuilding ?? 0)],
          ['Street-level match %', (u) => n1(d(u).streetMatchPct)],
        ],
        (u) => d(u).valueTotal,
        [
          {
            kind: 'stack',
            title: 'Estimated value, top 15 LGUs (₱)',
            series: ['Land', 'Structures'],
            normalize: false,
            rows: top(data.children, (u) => d(u).valueTotal).map((u) => ({ label: shortName(u), values: [u.facts.value.land, u.facts.value.structure] })),
          },
        ]
      )
    );
    const zs = s.level === 'province' ? zonalSources(data, data.children) : ctx ? [zonalCaveat(ctx)] : [];
    if (s.level === 'province' && zs.length) sections.push({ heading: 'Zonal value sources', facts: zs.map((z) => { const [k, ...r] = z.split(': '); return [k, r.join(': ')] as [string, string]; }) });
    return { ...head, sections, caveats: [PROPERTY_CAVEAT, ...(s.level === 'province' ? ['Zonal values are BIR tax floors per street, not market prices, and cover land only. Each LGU uses its own BIR department order (listed above).'] : zs)] };
  },
};

const EL_SHORT = ['No data', 'Built after 2020', 'Electrified', 'Uncertain', 'Unelectrified', 'Unelectrified, remote', 'Remote, no score'];

const electricity: Topic = {
  id: 'electricity',
  title: 'Electricity',
  description: 'Likely electricity access from night-time light (HREA 2013–2020), and who lives in dark areas.',
  needs: { clusters: true },
  build: ({ data, ctx }) => {
    const s = data.subject;
    const x = d(s);
    const years = data.province.years;
    const lastLit = x.litShare[x.litShare.length - 1];
    const firstLit = x.litShare[0];
    const tiles = tilesSection([
      tile(data, 'Buildings likely electrified', p1(x.electrifiedPct), (u) => d(u).electrifiedPct),
      tile(data, 'People in dark buildings (census)', n0(x.darkPeople), (u) => d(u).darkPeople),
      { label: 'People in dark buildings (WorldPop)', value: n0(x.darkPeopleWp) },
      tile(data, 'Dark buildings', n0(x.darkBuildings), (u) => d(u).darkBuildings),
      tile(data, 'Remote buildings (1 km+ from light)', n0(x.remoteBuildings), (u) => d(u).remoteBuildings),
      { label: `Lit share ${years[years.length - 1]}`, value: fin(lastLit) ? p1(100 * lastLit) : '–', sub: fin(firstLit) ? `${p1(100 * firstLit)} in ${years[0]}` : undefined },
    ]);
    const head = header(data, 'Electricity');
    if (s.level === 'lgu' && ctx?.electrification) {
      const out = electricityReport.build(ctx);
      return { ...head, sections: [tiles, ...lguSections(out)], caveats: out.caveats };
    }
    const meta = [...data.province.bundles.values()].find((b) => b.electrification)?.electrification;
    const sections: ReportSection[] = [
      tiles,
      {
        heading: 'People by likely access',
        charts: [
          { kind: 'donut', title: 'People by class (census-matched)', centerLabel: 'people', items: s.facts.el.peoplePsa.map((v, i) => ({ label: EL_SHORT[i], value: Math.round(v) })).filter((i) => i.value > 0) },
          {
            kind: 'bar',
            title: 'Share of scored buildings lit (light score ≥ 0.5)',
            items: years.map((y, i) => ({ label: String(y), value: (x.litShare[i] ?? 0) * 100, display: fin(x.litShare[i]) ? `${(100 * x.litShare[i]!).toFixed(1)}%` : '–' })),
          },
        ],
        table: {
          columns: ['Class', 'Buildings', 'People (census)', 'People (WorldPop)'],
          rows: EL_SHORT.map((c, i) => [c, n0(s.facts.el.buildings[i]), n0(s.facts.el.peoplePsa[i]), n0(s.facts.el.peopleWp[i])]).filter((_, i) => (s.facts.el.buildings[i] ?? 0) > 0),
        },
      },
    ];
    sections.push(
      ...childrenSection(
        data,
        `Access by ${childWord(data)}`,
        [
          ['Buildings', (u) => sum(u.facts.el.buildings)],
          ['Electrified %', (u) => n1(d(u).electrifiedPct)],
          ['Uncertain', (u) => u.facts.el.buildings[3] ?? 0],
          ['Unelectrified', (u) => u.facts.el.buildings[4] ?? 0],
          ['Remote', (u) => d(u).remoteBuildings],
          ['People dark (census)', (u) => Math.round(d(u).darkPeople)],
          ['People dark (WorldPop)', (u) => Math.round(d(u).darkPeopleWp)],
          [`Lit ${years[0]}`, (u) => p0(fin(d(u).litShare[0]) ? 100 * d(u).litShare[0]! : null)],
          [`Lit ${years[years.length - 1]}`, (u) => p0(fin(d(u).litShare[years.length - 1]) ? 100 * d(u).litShare[years.length - 1]! : null)],
          ['Dark clusters', (u) => data.province.bundles.get(u.lgu ?? '')?.electrification?.clusters ?? null],
        ],
        (u) => d(u).darkPeople,
        [
          {
            kind: 'stack',
            title: 'People by class, top 15 LGUs by people in dark buildings',
            series: ['Electrified', 'Uncertain', 'Unelectrified', 'Remote'],
            normalize: false,
            rows: top(data.children, (u) => d(u).darkPeople).map((u) => ({
              label: shortName(u),
              values: [u.facts.el.peoplePsa[2], u.facts.el.peoplePsa[3], u.facts.el.peoplePsa[4], (u.facts.el.peoplePsa[5] ?? 0) + (u.facts.el.peoplePsa[6] ?? 0)],
            })),
          },
        ],
        'Click a row to open that LGU, with its barangays and largest remote dark clusters.'
      )
    );
    return {
      ...head,
      sections,
      caveats: [
        meta?.note ?? 'Estimate from night-time satellite light; dark does not mean unelectrified for certain.',
        meta?.source ?? 'HREA v1.1 (University of Michigan / World Bank), CC BY 4.0.',
        'Lit share for an LGU or the province weights each barangay by its scored buildings.',
      ],
    };
  },
};

const hazards: Topic = {
  id: 'hazards',
  title: 'Hazards',
  description: 'Buildings, residents and value reached by modelled storm surge or below 3 m elevation.',
  build: ({ data, ctx }) => {
    const s = data.subject;
    const x = d(s);
    const v = s.facts.value;
    const lowM = [...data.province.bundles.values()].find((b) => b.property)?.property?.lowLyingM ?? 3;
    const tiles = tilesSection([
      tile(data, 'Buildings reached by surge', n0(x.surgeBuildings), (u) => d(u).surgeBuildings),
      tile(data, 'Residents reached by surge', n0(x.surgeResidents), (u) => d(u).surgeResidents),
      tile(data, 'Value reached by surge', money(x.surgeValue), (u) => d(u).surgeValue),
      tile(data, 'Share of buildings reached', p1(x.surgeSharePct), (u) => d(u).surgeSharePct),
      tile(data, `Buildings below ${lowM} m`, n0(x.lowLyingBuildings), (u) => d(u).lowLyingBuildings),
      tile(data, `Value below ${lowM} m`, money(x.lowLyingValue), (u) => d(u).lowLyingValue),
    ]);
    const head = header(data, 'Hazards');
    if (s.level === 'lgu' && ctx?.property) {
      const out = terrainReport.build(ctx);
      return { ...head, sections: [tiles, ...lguSections(out)], caveats: out.caveats };
    }
    const labels = data.province.surgeLabels;
    const sections: ReportSection[] = [
      tiles,
      {
        heading: 'Storm surge: by the lowest surge that reaches a building',
        charts: [{ kind: 'bar', title: 'Buildings by lowest surge band', items: [1, 2, 3, 4].map((l) => ({ label: labels[l] ?? `Level ${l}`, value: v.surge[l] ?? 0 })) }],
        table: {
          columns: ['Surge band', 'Buildings', 'Residents', 'Value ₱M'],
          rows: [1, 2, 3, 4].map((l) => [labels[l] ?? `Level ${l}`, n0(v.surge[l]), n0(s.facts.surgeResidents[l]), n0(mPeso(v.surgeValue[l] ?? 0))]),
        },
        note: 'Surge areas are nested: a building listed under 2-3 m is also reached by every larger surge.',
      },
      {
        heading: 'Terrain',
        facts: [
          ['Mean elevation', fin(x.meanElev) ? `${n1(x.meanElev)} m` : '–'],
          ['Elevation range', s.facts.elevMin === null ? '–' : `${n1(s.facts.elevMin)} to ${n1(s.facts.elevMax)} m`],
          ['Low-lying land share', p1(x.lowLyingPct)],
          [`Buildings below ${lowM} m`, `${n0(v.lowLying)} of ${n0(v.withElev)}`],
        ],
      },
    ];
    sections.push(
      ...childrenSection(
        data,
        `Exposure by ${childWord(data)}`,
        [
          ['Buildings', (u) => u.facts.value.buildings],
          ['Reached by surge', (u) => d(u).surgeBuildings],
          ['Share reached %', (u) => n1(d(u).surgeSharePct)],
          ['Reached at 2-3 m', (u) => u.facts.value.surge[1] ?? 0],
          ['Residents reached', (u) => Math.round(d(u).surgeResidents)],
          ['Value reached ₱M', (u) => mPeso(d(u).surgeValue)],
          [`Below ${lowM} m`, (u) => d(u).lowLyingBuildings],
          [`Value below ${lowM} m ₱M`, (u) => mPeso(d(u).lowLyingValue)],
          ['Low-lying land %', (u) => n1(d(u).lowLyingPct)],
        ],
        (u) => d(u).surgeValue,
        [
          { kind: 'bar', title: 'Value reached by surge, top 15 (₱M)', items: top(data.children, (u) => d(u).surgeValue).filter((u) => d(u).surgeValue > 0).map((u) => ({ label: shortName(u), value: mPeso(d(u).surgeValue) })) },
          { kind: 'bar', title: 'Residents reached by surge, top 15', items: top(data.children, (u) => d(u).surgeResidents).filter((u) => d(u).surgeResidents > 0).map((u) => ({ label: shortName(u), value: Math.round(d(u).surgeResidents) })) },
        ]
      )
    );
    return { ...head, sections, caveats: [...hazardCaveats(lowM), PROPERTY_CAVEAT] };
  },
};

const business: Topic = {
  id: 'business',
  title: 'Business & places',
  description: 'Points of interest by category, commercial buildings and hubs.',
  needs: { pois: true },
  build: ({ data, ctx }) => {
    const s = data.subject;
    const x = d(s);
    const cats = Object.entries(s.facts.pois).sort((a, b) => b[1] - a[1]);
    const tiles = tilesSection([
      tile(data, 'Points of interest', n0(s.facts.poiCount), (u) => u.facts.poiCount),
      tile(data, 'POIs per km²', n1(x.poiDensity), (u) => d(u).poiDensity, true),
      tile(data, 'Commercial and mixed-use buildings', n0(s.facts.classes[1] + s.facts.classes[2]), (u) => u.facts.classes[1] + u.facts.classes[2]),
      { label: 'Most common category', value: x.topPoi ?? '–', sub: cats[0] ? `${n0(cats[0][1])} places` : undefined },
    ]);
    const head = header(data, 'Business & places');
    if (s.level === 'lgu' && ctx) {
      const out = businessReport.build(ctx);
      const hasPins = Object.keys(ctx.pois).length > 0;
      return {
        ...head,
        sections: [tiles, ...lguSections(out).filter((x) => hasPins || (x.heading !== 'Location trust' && x.heading !== 'Unverified pins to check on the ground'))],
        caveats: out.caveats,
      };
    }
    const sections: ReportSection[] = [
      tiles,
      {
        heading: 'POIs by category',
        charts: [{ kind: 'bar', title: 'POIs by category, top 12', items: cats.slice(0, 12).map(([k, v]) => ({ label: k, value: v })) }],
        table: { columns: ['Category', 'POIs', 'Share'], rows: cats.map(([k, v]) => [k, n0(v), p1((100 * v) / Math.max(1, s.facts.poiCount))]) },
      },
    ];
    if (s.level === 'barangay' && s.item?.top_hubs?.length) {
      sections.push({
        heading: 'Hubs (buildings with the most places)',
        table: { columns: ['Building', 'Class', 'Places inside'], rows: s.item.top_hubs.map((h) => [h.name ?? '(unnamed)', h.bclass ?? '', h.poi_count]) },
      });
    }
    sections.push(
      ...childrenSection(
        data,
        `Places by ${childWord(data)}`,
        [
          ['POIs', (u) => u.facts.poiCount],
          ['Per km²', (u) => n1(d(u).poiDensity)],
          ['Commercial + mixed buildings', (u) => u.facts.classes[1] + u.facts.classes[2]],
          ['Top category', (u) => d(u).topPoi ?? '–'],
        ],
        (u) => u.facts.poiCount,
        [{ kind: 'bar', title: 'POIs, top 15 LGUs', items: top(data.children, (u) => u.facts.poiCount).map((u) => ({ label: shortName(u), value: u.facts.poiCount })) }],
        'Click a row to open that LGU, with its pins to check on the ground.'
      )
    );
    return { ...head, sections, caveats: ['POIs come from OSM and Overture, matched to buildings; categories are grouped.'] };
  },
};

const MOBILITY_VIEWS: TopicView[] = [
  { id: 'purpose', label: 'Trip purpose' },
  { id: 'snapshot', label: 'Simulation', needsSim: true },
  { id: 'corridors', label: 'Corridors', needsSim: true, needsCorridors: true },
  { id: 'trips', label: 'Trip generation', needsSim: true, needsTripTally: true },
];

const mobility: Topic = {
  id: 'mobility',
  title: 'Mobility',
  description: 'Expected trip purpose everywhere; simulated traffic for the LGU open on the map.',
  views: (level) => (level === 'lgu' ? MOBILITY_VIEWS : MOBILITY_VIEWS.slice(0, 1)),
  build: ({ data, ctx, view, isActivePlace }) => {
    const s = data.subject;
    const x = d(s);
    const head = header(data, 'Mobility');
    const mix = x.purposeMix;
    const tiles = tilesSection([
      tile(data, 'Expected trips per day', n0(sum(s.facts.trips)), (u) => sum(u.facts.trips)),
      // Each LGU's mix is scaled to the same model totals, so only barangays are ranked on it.
      ...PURPOSE_LABELS.map((label, i) =>
        s.level === 'barangay'
          ? tile(data, label, p1(mix ? 100 * mix[i] : null), (u) => (d(u).purposeMix ? 100 * d(u).purposeMix![i] : null))
          : { label, value: p1(mix ? 100 * mix[i] : null) }
      ),
    ]);
    const v = view ?? 'purpose';
    if (s.level === 'lgu' && v !== 'purpose') {
      if (!isActivePlace || !ctx) {
        return {
          ...head,
          sections: [{ heading: 'Simulation', note: `The traffic simulation runs for the LGU open on the map. Use “Show on map” to open ${s.name}, then come back to this report.` }],
          caveats: [],
        };
      }
      const def = v === 'snapshot' ? mobilityReport : v === 'corridors' ? corridorReport : tripGenReport;
      const out = def.build(ctx);
      return { ...head, title: `${out.title}: ${s.name}`, subtitle: out.subtitle, sections: out.sections, caveats: out.caveats };
    }
    if (s.level === 'lgu' && ctx?.purposeMix) {
      const out = purposeReport.build(ctx);
      return { ...head, sections: [tiles, ...lguSections(out)], caveats: out.caveats };
    }
    const sections: ReportSection[] = [
      tiles,
      ...(chain(data).length > 0
        ? [
            {
              heading: 'Residents’ trip purpose (expected)',
              charts: [{ kind: 'stack', title: 'Trip purpose compared', series: PURPOSE_LABELS, normalize: true, rows: chain(data).filter((u) => d(u).purposeMix).map((u) => ({ label: shortName(u), values: u.facts.trips })) }] as ReportChart[],
            } as ReportSection,
          ]
        : []),
      ...childrenSection(
        data,
        `Trip purpose by ${childWord(data)}`,
        [
          ['Residents', (u) => Math.round(u.facts.population)],
          ['Trips per day', (u) => Math.round(sum(u.facts.trips))],
          ['Work', (u) => p1(d(u).purposeMix ? 100 * d(u).purposeMix![0] : null)],
          ['School', (u) => p1(d(u).purposeMix ? 100 * d(u).purposeMix![1] : null)],
          ['Other', (u) => p1(d(u).purposeMix ? 100 * d(u).purposeMix![2] : null)],
          ['Aged 5–24 %', (u) => p1((100 * ((u.facts.ages[1] ?? 0) + (u.facts.ages[2] ?? 0))) / Math.max(1, sum(u.facts.ages)))],
        ],
        (u) => (d(u).purposeMix?.[1] ?? 0),
        [
          {
            kind: 'stack',
            title: 'Purpose mix by LGU',
            series: PURPOSE_LABELS,
            normalize: true,
            rows: [...data.children].sort((a, b) => (d(b).purposeMix?.[1] ?? 0) - (d(a).purposeMix?.[1] ?? 0)).map((u) => ({ label: shortName(u), values: u.facts.trips })),
          },
        ],
        'Click a row to open that LGU and its simulation.'
      ),
    ];
    if (s.level === 'province') sections.push({ heading: 'Simulation', note: 'Traffic is simulated per LGU. Open an LGU to see its simulation, corridors and trip generation.' });
    return {
      ...head,
      sections,
      caveats: [
        'Trip rates are from the JICA Metro Cebu 2014 household survey (not Negros Occidental). The survey gives no purpose split by age; the matrix is an assumption.',
        'Mix describes residents’ trips; commuting inflows are handled by the gravity model, not here.',
      ],
    };
  },
};

const quality: Topic = {
  id: 'quality',
  title: 'Data quality',
  description: 'How much is measured vs estimated, classified vs not, and matched to a street.',
  needs: { pois: true },
  build: ({ data, ctx }) => {
    const s = data.subject;
    const x = d(s);
    const counts = (u: ReportUnit) => data.province.bundles.get(u.lgu ?? '')?.manifest?.counts ?? {};
    const num = (u: ReportUnit, k: string) => {
      const v = counts(u)[k];
      return typeof v === 'number' ? v : 0;
    };
    const lgusOf = s.level === 'province' ? data.children : s.level === 'lgu' ? [s] : [];
    const hs = (k: string) => sum(lgusOf.map((u) => num(u, k)));
    const hTotal = hs('buildings');
    const heightKnown = hs('buildings_measured') + hs('buildings_floors');
    const tiles = tilesSection([
      tile(data, 'Classified buildings', p1(x.unclassifiedPct === null ? null : 100 - x.unclassifiedPct), (u) => (d(u).unclassifiedPct === null ? null : 100 - d(u).unclassifiedPct!)),
      tile(data, 'Matched to a named street', p1(x.streetMatchPct), (u) => d(u).streetMatchPct),
      ...(hTotal ? [{ label: 'Height measured or from floors', value: p1((100 * heightKnown) / hTotal), sub: `${n0(heightKnown)} of ${n0(hTotal)} buildings` }] : []),
      ...(s.facts.has.population < s.facts.barangays ? [{ label: 'Barangays without population data', value: n0(s.facts.barangays - s.facts.has.population) }] : []),
    ]);
    const head = header(data, 'Data quality');
    const heightSection: ReportSection | null = hTotal
      ? {
          heading: 'Building height source',
          charts: [
            {
              kind: 'donut',
              title: 'Buildings by height source',
              centerLabel: 'buildings',
              items: [
                { label: 'Measured', value: hs('buildings_measured') },
                { label: 'From floor count', value: hs('buildings_floors') },
                { label: 'Estimated', value: hs('buildings_estimated') },
              ],
            },
          ],
        }
      : null;
    if (s.level === 'lgu' && ctx) {
      const out = dataQuality.build(ctx);
      const hasPins = Object.keys(ctx.pois).length > 0;
      return {
        ...head,
        sections: [tiles, ...(heightSection ? [heightSection] : []), ...lguSections(out).filter((x) => hasPins || x.heading !== 'POI location trust')],
        caveats: out.caveats,
      };
    }
    const sections: ReportSection[] = [
      tiles,
      ...(heightSection ? [heightSection] : []),
      {
        heading: 'Building classification',
        charts: [{ kind: 'donut', title: 'Classified vs unclassified buildings', centerLabel: 'buildings', items: [{ label: 'Classified', value: s.facts.buildings - s.facts.classes[6] }, { label: 'Unclassified', value: s.facts.classes[6] }] }],
      },
      {
        heading: 'Zonal value match level (per building)',
        charts: [{ kind: 'bar', title: 'Buildings by match level', items: s.facts.value.tiers.map((t, i) => ({ label: data.province.tierLabels[i] ?? `Tier ${i + 1}`, value: t })).filter((t) => t.value > 0) }],
      },
      ...childrenSection(
        data,
        `Quality by ${childWord(data)}`,
        [
          ['Buildings', (u) => u.facts.buildings],
          ['Classified %', (u) => n1(d(u).unclassifiedPct === null ? null : 100 - d(u).unclassifiedPct!)],
          ['Height measured', (u) => num(u, 'buildings_measured')],
          ['Height from floors', (u) => num(u, 'buildings_floors')],
          ['POIs matched %', (u) => (num(u, 'pois_total') ? n1((100 * num(u, 'pois_matched')) / num(u, 'pois_total')) : '–')],
          ['Street-level zonal match %', (u) => n1(d(u).streetMatchPct)],
        ],
        (u) => u.facts.buildings
      ),
    ];
    return {
      ...head,
      sections,
      caveats: [
        'Property value estimates assume lot coverage and construction cost per m²; they are indicative only.',
        'Terrain figures use a coarse DEM; low-lying share is a proxy, not a flood model.',
        'POI location trust (verified / unverified pins) is listed per LGU; open an LGU to see it.',
      ],
    };
  },
};


// ---------------------------------------------------------------- roads (road inventory)

const MAJOR_ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];
const baseHw = (hw: string) => hw.replace(/_link$/, '');
/** Lower = more important road; non-major classes rank after tertiary. */
const classRank = (hw: string) => {
  const i = MAJOR_ROADS.indexOf(baseHw(hw));
  return i < 0 ? MAJOR_ROADS.length : i;
};
const kmRows = (rec: Record<string, number>, total: number, label: (k: string) => string = (k) => k) =>
  Object.entries(rec)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => [label(k), n1(v), p1((100 * v) / Math.max(total, 1e-9))]);
/** Merge *_link classes into their parent for charts. */
function byBaseClass(rec: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) out[baseHw(k)] = (out[baseHw(k)] ?? 0) + v;
  return out;
}
const SURFACE_LABEL: Record<string, string> = { paved: 'Paved', unpaved: 'Unpaved', unknown: 'Not recorded' };
const JURIS_LABEL: Record<string, string> = { national: 'National', provincial: 'Provincial', city: 'City', barangay: 'Barangay', private: 'Private' };
const NETWORK_LABEL: Record<string, string> = { simulation: 'In the traffic simulation', track: 'Tracks (not simulated)', service: 'Other service roads (not simulated)' };
/** "of which N km simulated" for inventories that list tracks and service roads. */
const simSub = (km: number, kmSim: number | undefined) => (kmSim !== undefined && kmSim < km - 0.05 ? `${n0(kmSim)} km in the simulation` : null);
const GAP_LABEL: Record<string, string> = { lanes: 'Lanes', speed: 'Speed limit', surface: 'Surface', width: 'Width', juris: 'Jurisdiction' };

/** Named roads inside one barangay, longest first, from the segment table. */
function namedRoads(file: RoadInventoryFile, barangay: string): Array<[string, string, number]> {
  const brgy = file.columns.brgy as { values: string[]; index: number[] };
  const bi = brgy.values.indexOf(barangay);
  if (bi < 0) return [];
  const acc = new Map<string, { hw: string; m: number }>();
  for (let i = 0; i < brgy.index.length; i += 1) {
    if (brgy.index[i] !== bi) continue;
    const seg = decodeSegment(file, i);
    if (!seg || !seg.name) continue;
    const cur = acc.get(seg.name);
    if (cur) {
      cur.m += seg.length_m;
      if (classRank(seg.hw) < classRank(cur.hw)) cur.hw = seg.hw;
    } else acc.set(seg.name, { hw: seg.hw, m: seg.length_m });
  }
  return [...acc.entries()].sort((a, b) => b[1].m - a[1].m).map(([name, v]) => [name, v.hw, v.m]);
}

/** Province scope: every LGU's inventory side by side, from the rollup. */
function provinceRoads(data: ScopeData, head: ReturnType<typeof header>, idx: RoadInventoryIndex | null | undefined): ReportOutput {
  if (idx === undefined) return { ...head, sections: [{ heading: 'Road inventory', note: 'Loading the province road inventory…' }], caveats: [] };
  if (!idx || !idx.places.length) {
    return {
      ...head,
      sections: [{ heading: 'Road inventory', note: 'The province rollup has not been built yet (npm run data:roads:all). Open an LGU to see its roads.' }],
      caveats: [],
    };
  }
  const t = idx.totals;
  const idBySlug = new Map(data.children.map((u) => [u.lgu, u.id]));
  const nameBySlug = new Map(data.children.map((u) => [u.lgu, shortName(u)]));
  const label = (p: RoadIndexPlace) => nameBySlug.get(p.slug) ?? p.name;
  const places = [...idx.places].sort((a, b) => b.km - a.km);
  const classes = byBaseClass(t.km_by_class);
  const paved = t.km_by_paved.paved ?? 0;
  const unpaved = t.km_by_paved.unpaved ?? 0;
  const flagged = places.filter((p) => p.qa.length);
  return {
    ...head,
    sections: [
      tilesSection([
        { label: 'Road length', value: `${n0(t.km)} km`, sub: simSub(t.km, t.km_sim) ?? `${t.lgus} LGUs · ${n0(t.segments)} segments` },
        { label: 'Trunk to tertiary', value: `${n0(t.km_major)} km`, sub: `${p1((100 * t.km_major) / Math.max(t.km, 1e-9))} of length` },
        { label: 'National roads', value: `${n0(t.km_by_jurisdiction.national ?? 0)} km` },
        { label: 'Paved (where recorded)', value: paved + unpaved > 0 ? p0((100 * paved) / (paved + unpaved)) : '–', sub: `${p0((100 * (t.km_by_paved.unknown ?? 0)) / Math.max(t.km, 1e-9))} of length not recorded` },
        { label: 'Bridges and flyovers', value: n0(t.bridges), sub: `${n1(t.bridge_m / 1000)} km in total` },
        { label: 'Signalised junctions', value: n0(t.signals), sub: `of ${n0(t.junctions)} junctions` },
      ]),
      {
        heading: 'LGUs side by side',
        charts: [{ kind: 'bar', title: 'Trunk to tertiary km by LGU', items: [...places].sort((a, b) => b.km_major - a.km_major).map((p) => ({ label: label(p), value: p.km_major })) }],
        table: {
          columns: ['LGU', 'km', 'Simulated km', 'Trunk–tertiary km', 'National km', 'Paved km', 'Unpaved km', 'Bridges', 'Signals', 'Lanes estimated'],
          rows: places.map((p) => [
            label(p),
            n0(p.km),
            n0(p.km_sim ?? p.km),
            n0(p.km_major),
            n1(p.km_by_jurisdiction.national ?? 0),
            n0(p.km_by_paved.paved ?? 0),
            n0(p.km_by_paved.unpaved ?? 0),
            p.bridges,
            p.signals,
            p0(100 * (p.share_not_from_osm.lanes ?? 0)),
          ]),
          rowIds: places.map((p) => idBySlug.get(p.slug) ?? null),
        },
        note: 'Click a row to open that LGU’s road inventory.',
      },
      {
        heading: 'Length by road class',
        charts: [{ kind: 'bar', title: 'km by class', items: Object.entries(classes).sort((x, y) => y[1] - x[1]).map(([k, v]) => ({ label: roadClassLabel(k), value: v })) }],
        table: { columns: ['Class', 'km', 'Share'], rows: kmRows(classes, t.km, roadClassLabel) },
      },
      ...(t.km_by_network && Object.keys(t.km_by_network).length > 1
        ? [
            {
              heading: 'Simulated and not simulated',
              table: { columns: ['Network', 'km', 'Share'], rows: kmRows(t.km_by_network, t.km, (k) => NETWORK_LABEL[k] ?? k) },
              note: 'Urban public service roads are simulated; tracks, driveways, parking aisles, private and rural service roads are listed in the inventory only.',
            } as ReportSection,
          ]
        : []),
      {
        heading: 'Jurisdiction',
        charts: [{ kind: 'donut', title: 'km by jurisdiction', centerLabel: 'km', items: Object.entries(t.km_by_jurisdiction).map(([k, v]) => ({ label: JURIS_LABEL[k] ?? k, value: v })) }],
        table: { columns: ['Jurisdiction', 'km', 'Share'], rows: kmRows(t.km_by_jurisdiction, t.km, (k) => JURIS_LABEL[k] ?? k) },
        note: 'Jurisdiction is mostly inferred from road class and route number; only DPWH-designated roads in OSM are certain.',
      },
      ...(t.km_by_lanes_src && Object.keys(t.km_by_lanes_src).length
        ? lanesSections({
            km_by_lanes_src: t.km_by_lanes_src,
            km_by_friction: t.km_by_friction ?? {},
            km_by_area: {},
            km_with_turn_lanes: 0,
            km_with_center_turn: 0,
            median_capacity_by_class: {},
            method: '',
          })
        : []),
      {
        heading: 'Data gaps',
        table: {
          columns: ['Attribute', 'Share of length estimated'],
          rows: Object.entries(t.share_not_from_osm).map(([k, v]) => [GAP_LABEL[k] ?? k, p0(100 * v)]),
        },
        note: flagged.length
          ? `Check: ${flagged.map((p) => `${label(p)} (${p.qa.join('; ')})`).join(', ')}.`
          : 'Every LGU’s inventory passed the checks (simulation edges linked, main roads present).',
      },
    ],
    caveats: [
      `Built ${idx.generated_at.slice(0, 10)} from the OpenStreetMap snapshot, one inventory per LGU.`,
      ...(idx.missing.length ? [`No inventory yet for: ${idx.missing.join(', ')}.`] : []),
    ],
  };
}

const LANE_SRC_LABEL: Record<string, string> = { osm: 'Tagged in OSM', derived: 'From road width', default: 'Assumed by class and area', override: 'Corrected by hand' };
const FRICTION_LABEL: Record<string, string> = { VL: 'Very low', L: 'Low', M: 'Medium', H: 'High', VH: 'Very high' };

/** Where lane counts come from, side friction and capacity (simulated roads), for the Roads report. */
const bridgeSrcLabel = (src: string | undefined) => (src === 'inferred' ? 'Inferred' : 'OSM');
const crossesLabel = (b: { waterway?: string; waterway_name?: string }) => (b.waterway ? b.waterway_name || `(${b.waterway})` : '–');

/** Bridges found against NOSEPT 2022 Table 12.8 (DPWH national bridges, 2021), and culvert crossings. */
function bridgeCheckSections(sum_: RoadInventorySummary): ReportSection[] {
  if (sum_.bridges_osm === undefined) return [];
  const facts: Array<[string, string]> = [
    ['Bridges in OpenStreetMap', n0(sum_.bridges_osm)],
    ['Inferred from road–waterway crossings', n0(sum_.bridges_inferred ?? 0)],
    ['Culvert crossings (streams, drains, culverted waterways)', n0(sum_.culverts ?? 0)],
    ['Bridges on national roads (found here)', `${n0(sum_.bridges_national ?? 0)} · ${n0(sum_.bridges_national_m ?? 0)} m`],
  ];
  if (sum_.nosept) facts.push(['National bridges, NOSEPT 2022 (DPWH, 2021)', `${n0(sum_.nosept.national)} · ${n0(sum_.nosept.national_m)} m`]);
  const n = sum_.nosept;
  const found = sum_.bridges_national ?? 0;
  const note = !n
    ? 'NOSEPT 2022 does not list this city’s bridges (highly urbanised cities are inventoried by their DPWH district).'
    : found < n.national
      ? `${n0(n.national - found)} fewer national bridges here than DPWH lists: some are probably on roads OSM does not mark as national, or crossings mapped as culverts.`
      : 'Twin bridges (one per carriageway) and short spans DPWH may count as one structure can make the count here higher than DPWH’s.';
  return [{ heading: 'Bridge check', facts, note }];
}

function lanesSections(q: RoadInventorySummary['lanes_qa']): ReportSection[] {
  if (!q) return [];
  const km = Object.values(q.km_by_lanes_src).reduce((a, b) => a + b, 0);
  const caps = Object.entries(q.median_capacity_by_class).sort((a, b) => classRank(a[0]) - classRank(b[0]));
  return [
    {
      heading: 'Lanes and capacity',
      charts: [
        { kind: 'donut', title: 'Where lane counts come from', centerLabel: 'km', items: Object.entries(q.km_by_lanes_src).map(([k, v]) => ({ label: LANE_SRC_LABEL[k] ?? k, value: v })) },
        { kind: 'bar', title: 'Side friction (km)', items: ['VL', 'L', 'M', 'H', 'VH'].map((k) => ({ label: FRICTION_LABEL[k], value: q.km_by_friction[k] ?? 0 })) },
      ],
      table: caps.length
        ? { columns: ['Class', 'Median capacity (pcu/h per direction)'], rows: caps.map(([k, v]) => [roadClassLabel(k), n0(v)]) }
        : undefined,
      note:
        `${p0((100 * (km - (q.km_by_lanes_src.default ?? 0))) / Math.max(km, 1e-9))} of the simulated length has lanes from OSM tags, width or a correction; the rest assumes lanes by road class and area type. ` +
        'Capacity follows the Indonesian Highway Capacity Manual (MKJI 1997 / PKJI 2014): base capacity by road type × lane width × side friction (stopping jeepneys and tricycles, roadside shops, pedestrians) × city size. ' +
        'Fix lanes on main corridors in overrides/<place>/lanes.json.',
    } as ReportSection,
  ];
}

const roads: Topic = {
  id: 'roads',
  title: 'Roads',
  description: 'Road inventory: length by class, jurisdiction and surface, bridges, junctions and data gaps.',
  needs: { roads: true },
  views: (level) =>
    level === 'province'
      ? [{ id: 'main', label: 'Summary' }]
      : [
          { id: 'main', label: 'Summary' },
          { id: 'segments', label: 'All segments' },
        ],
  build: ({ data, roads: file, view, roadIndex }) => {
    const s = data.subject;
    const head = header(data, 'Roads');
    if (s.level === 'province') return provinceRoads(data, head, roadIndex);
    if (file === undefined) return { ...head, sections: [{ heading: 'Road inventory', note: 'Loading the road inventory…' }], caveats: [] };
    if (file === null) {
      return {
        ...head,
        sections: [{ heading: 'Road inventory', note: `No road inventory has been built for ${s.lguName ?? s.name} yet (pipeline stage road-inventory, npm run data:roads).` }],
        caveats: [],
      };
    }
    const sum_ = file.summary;
    const caveats = [`${file.source}.`, ...file.notes];

    if (view === 'segments') {
      // The table itself is interactive (RoadSegmentTable in the Reports panel); this is its header.
      const b = s.level === 'barangay' ? sum_.by_barangay[s.name] : null;
      const brgyCol = file.columns.brgy as { values: string[]; index: number[] };
      const bi = b ? brgyCol.values.indexOf(s.name) : -1;
      const segCount = b ? brgyCol.index.filter((i) => i === bi).length : sum_.segments;
      return {
        ...head,
        title: `Road segments: ${s.name}`,
        sections: [
          tilesSection([
            { label: 'Road length', value: `${n1(b ? b.km : sum_.km)} km` },
            { label: 'Segments', value: n0(segCount), sub: 'junction to junction' },
            { label: 'Bridges and flyovers', value: n0(b ? b.bridges : file.bridges.length) },
          ]),
          {
            heading: 'Every road segment',
            note: 'Search, filter and sort below; tick “One row per road” to merge the pieces of each named road. Click a row to show it on the map. The CSV has every attribute with its source.',
          },
        ],
        caveats,
      };
    }

    if (s.level === 'barangay') {
      const b = sum_.by_barangay[s.name];
      if (!b) return { ...head, sections: [{ heading: 'Road inventory', note: 'No mapped roads fall in this barangay’s outline.' }], caveats };
      const major = MAJOR_ROADS.reduce((acc, c) => acc + (byBaseClass(b.km_by_class)[c] ?? 0), 0);
      const known = b.km_paved + b.km_unpaved;
      const bridgeRows = file.bridges.filter((x) => x.barangay === s.name);
      const named = namedRoads(file, s.name);
      const lguKm = Object.values(sum_.by_barangay).map((x) => x.km);
      return {
        ...head,
        sections: [
          tilesSection([
            { label: 'Road length', value: `${n1(b.km)} km`, sub: `#${lguKm.filter((k) => k > b.km).length + 1} of ${lguKm.length} barangays${b.km_sim !== undefined && b.km_sim < b.km - 0.05 ? ` · ${n1(b.km_sim)} km simulated` : ''}` },
            { label: 'Trunk to tertiary', value: `${n1(major)} km`, sub: p1((100 * major) / Math.max(b.km, 1e-9)) + ' of length' },
            { label: 'Paved (where recorded)', value: known > 0 ? p0((100 * b.km_paved) / known) : '–', sub: `${n1(b.km - known)} km not recorded` },
            { label: 'Bridges and flyovers', value: n0(b.bridges) },
          ]),
          {
            heading: 'Length by road class',
            charts: [{ kind: 'bar', title: 'km by class', items: Object.entries(byBaseClass(b.km_by_class)).sort((x, y) => y[1] - x[1]).map(([k, v]) => ({ label: roadClassLabel(k), value: v })) }],
            table: { columns: ['Class', 'km', 'Share'], rows: kmRows(b.km_by_class, b.km, roadClassLabel) },
          },
          ...(named.length
            ? [{ heading: 'Named roads', table: { columns: ['Road', 'Class', 'Length in barangay (m)'], rows: named.slice(0, 25).map(([n, hw, m]) => [n, roadClassLabel(hw), n0(m)]) } } as ReportSection]
            : []),
          ...(bridgeRows.length
            ? [{ heading: 'Bridges and flyovers', table: { columns: ['Name', 'Road', 'Source', 'Crosses', 'Length (m)', 'Lanes'], rows: bridgeRows.map((x) => [x.name || '(unnamed)', x.road || '–', bridgeSrcLabel(x.src), crossesLabel(x), n0(x.length_m), x.lanes]) } } as ReportSection]
            : []),
        ],
        caveats,
      };
    }

    // LGU
    const classes = byBaseClass(sum_.km_by_class);
    const majorKm = MAJOR_ROADS.reduce((acc, c) => acc + (classes[c] ?? 0), 0);
    const paved = sum_.km_by_paved.paved ?? 0;
    const unpaved = sum_.km_by_paved.unpaved ?? 0;
    const childByName = new Map(data.children.map((u) => [u.name, u]));
    const brgyRows = Object.entries(sum_.by_barangay).sort((a, b) => b[1].km - a[1].km);
    const signals = sum_.junctions_by_control.signal ?? 0;
    return {
      ...head,
      sections: [
        tilesSection([
          { label: 'Road length', value: `${n0(sum_.km)} km`, sub: simSub(sum_.km, sum_.km_sim) ?? `${n0(sum_.segments)} segments` },
          { label: 'Trunk to tertiary', value: `${n0(majorKm)} km`, sub: `${p1((100 * majorKm) / sum_.km)} of length` },
          { label: 'National roads', value: `${n1(sum_.km_by_jurisdiction.national ?? 0)} km` },
          { label: 'Paved (where recorded)', value: paved + unpaved > 0 ? p0((100 * paved) / (paved + unpaved)) : '–', sub: `${p0((100 * (sum_.km_by_paved.unknown ?? 0)) / sum_.km)} of length not recorded` },
          { label: 'Bridges and flyovers', value: n0(file.bridges.length), sub: sum_.bridges_inferred ? `${n0(sum_.bridges_osm ?? 0)} OSM · ${n0(sum_.bridges_inferred)} inferred` : undefined },
          { label: 'Signalised junctions', value: n0(signals), sub: `of ${n0(sum_.junctions)} junctions` },
        ]),
        {
          heading: 'Length by road class',
          charts: [{ kind: 'bar', title: 'km by class', items: Object.entries(classes).sort((x, y) => y[1] - x[1]).map(([k, v]) => ({ label: roadClassLabel(k), value: v })) }],
          table: { columns: ['Class', 'km', 'Share'], rows: kmRows(sum_.km_by_class, sum_.km, roadClassLabel) },
        },
        ...(sum_.km_by_network && Object.keys(sum_.km_by_network).length > 1
          ? [
              {
                heading: 'Simulated and not simulated',
                table: { columns: ['Network', 'km', 'Share'], rows: kmRows(sum_.km_by_network, sum_.km, (k) => NETWORK_LABEL[k] ?? k) },
                note: 'The simulation drives on public service roads and alleys in urban barangays (20 km/h unless tagged). Tracks (farm and cane roads), driveways, parking aisles, private roads and service roads in suburban and rural barangays are listed in the inventory only.',
              } as ReportSection,
            ]
          : []),
        {
          heading: 'Jurisdiction',
          charts: [{ kind: 'donut', title: 'km by jurisdiction', centerLabel: 'km', items: Object.entries(sum_.km_by_jurisdiction).map(([k, v]) => ({ label: JURIS_LABEL[k] ?? k, value: v })) }],
          table: { columns: ['Jurisdiction', 'km', 'Share'], rows: kmRows(sum_.km_by_jurisdiction, sum_.km, (k) => JURIS_LABEL[k] ?? k) },
          note: `Only ${p0(100 * (1 - (sum_.share_not_from_osm.juris ?? 0)))} of the length carries a DPWH designation in OSM; the rest is inferred from class and route number, so the city / barangay split is indicative.`,
        },
        {
          heading: 'Surface and lanes',
          charts: [
            { kind: 'donut', title: 'Surface', centerLabel: 'km', items: Object.entries(sum_.km_by_paved).map(([k, v]) => ({ label: SURFACE_LABEL[k] ?? k, value: v })) },
            { kind: 'bar', title: 'km by number of lanes', items: Object.entries(sum_.km_by_lanes).sort((a, b) => Number(a[0]) - Number(b[0])).map(([k, v]) => ({ label: `${k} lane${k === '1' ? '' : 's'}`, value: v })) },
          ],
          table: { columns: ['Surface tag', 'km', 'Share'], rows: kmRows(sum_.km_by_surface, sum_.km, (k) => k.replace(/_/g, ' ')) },
          note: `${n1(sum_.km_oneway)} km is one-way. Untagged roads count as 2 lanes (1 each way), the simulation’s capacity rule.`,
        },
        {
          heading: 'Bridges and flyovers',
          table: {
            columns: ['Name', 'Road', 'Class', 'Source', 'Crosses', 'Length (m)', 'Lanes', 'Barangay'],
            rows: file.bridges.slice(0, 40).map((x) => [x.name || '(unnamed)', x.road || '–', roadClassLabel(x.class), bridgeSrcLabel(x.src), crossesLabel(x), n0(x.length_m), x.lanes, x.barangay || '–']),
          },
          note:
            (file.bridges.length > 40 ? `The 40 longest of ${file.bridges.length}. ` : '') +
            'Names ending in “bridge” are made from the river or road name. Inferred bridges are roads crossing a river or canal (or a stream under a major road) with no bridge tag in OSM; their length is an estimate.',
        },
        ...bridgeCheckSections(sum_),
        {
          heading: 'Junction control',
          facts: Object.entries(sum_.junctions_by_control).map(([k, v]) => [k === 'none' ? 'No mapped control' : k === 'signal' ? 'Traffic signals' : 'Roundabouts', n0(v)] as [string, string]),
          note: 'Stop and give-way signs are rarely mapped in OSM, so most junctions show no control.',
        },
        {
          heading: 'Roads by barangay',
          table: {
            columns: ['Barangay', 'km', 'Trunk–tertiary km', 'Paved km', 'Unpaved km', 'Bridges'],
            rows: brgyRows.map(([name, b]) => [
              name,
              n1(b.km),
              n1(MAJOR_ROADS.reduce((acc, c) => acc + (byBaseClass(b.km_by_class)[c] ?? 0), 0)),
              n1(b.km_paved),
              n1(b.km_unpaved),
              b.bridges,
            ]),
            rowIds: brgyRows.map(([name]) => childByName.get(name)?.id ?? null),
          },
          note: 'Click a row to open that barangay. Segments are placed by their midpoint.',
        },
        ...lanesSections(sum_.lanes_qa),
        {
          heading: 'Data gaps',
          table: {
            columns: ['Attribute', 'Share of length estimated'],
            rows: Object.entries(sum_.share_not_from_osm).map(([k, v]) => [GAP_LABEL[k] ?? k, p0(100 * v)]),
          },
          note: file.edge_link
            ? `${p1(100 * file.edge_link.rate)} of the simulation’s road edges are linked to an inventory segment.`
            : undefined,
        },
      ],
      caveats,
    };
  },
};

const energy: Topic = {
  id: 'energy',
  title: 'Energy',
  description: 'Installed and dependable generation capacity by fuel and LGU, sugar-mill cogeneration, residents per MW.',
  build: ({ data, power }): ReportOutput => energyReport(power, data),
};

const elections: Topic = {
  id: 'elections',
  title: 'Elections',
  description: 'Mayors, governors, House, president and senators, 2010–2025: results per city or municipality, by district and by party.',
  views: () => ELECTION_VIEWS,
  build: ({ data, view }): ReportOutput => electionsReport(data, view),
};

const water: Topic = {
  id: 'water',
  title: 'Water resources',
  description: 'Screened run-of-river mini-hydro, dry-season bulk water intakes, and small impounding reservoir sites.',
  build: ({ data, water: w }): ReportOutput => {
    const s = data.subject;
    if (w === undefined) {
      return {
        title: `Water resources · ${s.name}`,
        subtitle: 'Loading watershed screening data…',
        sections: [
          {
            heading: 'Screened potential',
            tiles: [
              { label: 'Mini-hydro capacity', value: '…' },
              { label: 'Bulk water (Q95 net)', value: '…' },
              { label: 'Impounding storage', value: '…' },
            ],
            note: 'Loading province watershed candidates…',
          },
        ],
        caveats: [],
      };
    }
    if (!w) {
      return {
        title: 'Water resources',
        subtitle: 'Watershed dataset unavailable',
        sections: [{ heading: 'Not built', note: 'Run npm run data:watershed to build the province watershed network and candidate screener.' }],
        caveats: [],
      };
    }
    const slug = s.level === 'province' ? null : data.scope.lgu ?? null;
    const hydro = slug ? w.hydro.filter((x) => x.lgu === slug) : w.hydro;
    const bulk = slug ? w.bulk_water.filter((x) => x.lgu === slug) : w.bulk_water;
    const imp = slug ? w.impounding.filter((x) => x.lgu === slug) : w.impounding;
    const diversion = (w.diversion ?? []).filter((x) => !slug || x.lgu === slug);
    const known = w.known_projects ?? [];
    const knownName = (id: string) => known.find((k) => k.id === id)?.short_name ?? id;
    const totalDiversionMw = sum(diversion.filter((x) => !x.known_match).map((x) => x.design_kw)) / 1000;
    const totalHydroMw = sum(hydro.map((x) => x.design_kw)) / 1000;
    const totalBulkMld = sum(bulk.map((x) => x.yield_mld));
    const totalStorageMcm = sum(imp.map((x) => x.storage_mcm));

    return {
      title: `Water resources · ${s.name}`,
      subtitle: `${hydro.length} mini-hydro · ${bulk.length} bulk water · ${imp.length} impounding candidates`,
      sections: [
        {
          heading: 'Screened potential',
          tiles: [
            { label: 'Mini-hydro capacity', value: `${n1(totalHydroMw)} MW`, sub: `${hydro.length} screened sites` },
            ...(diversion.length > 0
              ? [{ label: 'Long-diversion hydro', value: `${n1(totalDiversionMw)} MW`, sub: `${diversion.length} schemes (excl. known plants)` }]
              : []),
            { label: 'Bulk water (Q95 net)', value: `${n1(totalBulkMld)} MLD`, sub: `${bulk.length} intakes after 20% e-flow` },
            { label: 'Impounding storage', value: `${n1(totalStorageMcm)} MCM`, sub: `${imp.length} valley sites` },
          ],
        },
        ...(hydro.length > 0
          ? [
              {
                heading: 'Run-of-river mini / micro-hydro candidates',
                charts: [
                  {
                    kind: 'bar',
                    title: 'Top sites by design capacity (kW)',
                    items: hydro.slice(0, 12).map((h) => ({ label: h.name, value: Math.round(h.design_kw) })),
                  },
                ] as ReportChart[],
                table: {
                  columns: ['River / Reach', 'LGU', 'Design kW', 'Turbine', 'Net Head m', 'Headrace / Penstock', 'Road / Grid km', 'LCOE ₱/kWh', 'Weir (lat, lon)', 'Powerhouse (lat, lon)'],
                  rows: hydro.slice(0, 30).map((h) => [
                    h.name,
                    h.lgu || '–',
                    n0(h.design_kw),
                    h.turbine || '–',
                    `${n1(h.net_head_m ?? h.head_m)} (±${n1(h.head_diff_m)})`,
                    `${n0(h.headrace_m)} / ${n0(h.penstock_m)} m`,
                    `${h.road_km !== undefined && h.road_km !== null ? n1(h.road_km) : '–'} / ${n1(h.grid_km)}`,
                    `₱${h.lcoe_php.toFixed(2)}`,
                    h.weir_coord ? `${h.weir_coord[1].toFixed(4)}, ${h.weir_coord[0].toFixed(4)}` : '–',
                    h.powerhouse_coord ? `${h.powerhouse_coord[1].toFixed(4)}, ${h.powerhouse_coord[0].toFixed(4)}` : '–',
                  ]),
                },
              } as ReportSection,
            ]
          : []),
        ...(diversion.length > 0
          ? [
              {
                heading: 'Long-diversion run-of-river schemes (contour headrace, Bago 3 type)',
                note:
                  'A weir diverts water into an open channel that follows the valley side for several kilometres, then a penstock drops it to a powerhouse far downstream. Found by a least-cost headrace search on the 90 m bare-earth DEM; schemes never share a river stretch. Overlaps with known or proposed plants are flagged.',
                table: {
                  columns: ['River', 'LGU', 'MW', 'GWh/yr', 'Gross head m', 'Headrace / Penstock', 'Design Q m³/s', 'LCOE ₱/kWh', 'Weir (lat, lon)', 'Powerhouse (lat, lon)', 'Known plant'],
                  rows: diversion.slice(0, 30).map((h) => [
                    h.name,
                    h.lgu || '–',
                    n1(h.design_kw / 1000),
                    n1(h.gwh_yr),
                    n0(h.gross_head_m ?? h.head_m),
                    `${n0(h.headrace_m)} / ${n0(h.penstock_m)} m`,
                    n1(h.design_q ?? 0),
                    `₱${h.lcoe_php.toFixed(2)}`,
                    h.weir_coord ? `${h.weir_coord[1].toFixed(4)}, ${h.weir_coord[0].toFixed(4)}` : '–',
                    h.powerhouse_coord ? `${h.powerhouse_coord[1].toFixed(4)}, ${h.powerhouse_coord[0].toFixed(4)}` : '–',
                    h.known_match
                      ? `Same as ${knownName(h.known_match)}`
                      : h.conflicts?.length
                        ? `Overlaps ${h.conflicts.map((c) => c.project_name).join(', ')}`
                        : '–',
                  ]),
                },
              } as ReportSection,
            ]
          : []),
        ...(known.length > 0
          ? [
              {
                heading: 'Known and proposed hydro plants',
                table: {
                  columns: ['Plant', 'Status', 'MW', 'GWh/yr', 'Gross head m', 'River', 'Barangays', 'Source'],
                  rows: known.map((k) => [
                    k.name,
                    k.status,
                    n1(k.installed_mw),
                    k.gwh_yr !== undefined ? n1(k.gwh_yr) : '–',
                    k.gross_head_m !== undefined ? n0(k.gross_head_m) : '–',
                    k.river ?? '–',
                    (k.barangays ?? []).join('; '),
                    k.source?.title ?? '–',
                  ]),
                },
              } as ReportSection,
            ]
          : []),
        ...(bulk.length > 0
          ? [
              {
                heading: 'Bulk water intake candidates (dry-season Q95)',
                table: {
                  columns: ['River / Reach', 'LGU', 'Yield MLD', 'Pop. served', 'Target barangay', 'Pipe km', 'Mode', 'Unit ₱/m³'],
                  rows: bulk.slice(0, 30).map((b) => [
                    b.name,
                    b.lgu || '–',
                    n1(b.yield_mld),
                    n0(b.pop_served),
                    b.target_name,
                    n1(b.pipe_km),
                    b.gravity ? 'Gravity' : 'Pumped',
                    `₱${b.unit_cost_php.toFixed(2)}`,
                  ]),
                },
              } as ReportSection,
            ]
          : []),
        ...(imp.length > 0
          ? [
              {
                heading: 'Small impounding / reservoir candidates',
                table: {
                  columns: ['River / Reach', 'LGU', 'Storage MCM', 'Height m', 'Crest m', 'Area ha', 'Storage/Fill', 'CAPEX ₱M'],
                  rows: imp.slice(0, 25).map((r) => [
                    r.name,
                    r.lgu || '–',
                    r.storage_mcm.toFixed(2),
                    n1(r.dam_height_m),
                    n0(r.crest_length_m),
                    n1(r.area_ha),
                    `${r.storage_fill_ratio.toFixed(1)}×`,
                    `₱${n1(r.capex_m_php)}M`,
                  ]),
                },
              } as ReportSection,
            ]
          : []),
      ],
      caveats: [
        w.meta.caveat,
        'Open the Water workspace (key 6) to inspect any river reach, test El Niño / reforestation scenarios, or draw a custom dam axis across a valley.',
      ],
    };
  },
};

export const TOPICS: Topic[] = [overview, people, buildings, jobs, property, electricity, energy, hazards, water, business, elections, mobility, roads, quality];

export function findTopic(id: string | null | undefined): Topic {
  return TOPICS.find((t) => t.id === id) ?? TOPICS[0];
}

function it_birCom(s: ReportUnit): number | null {
  return s.item?.zonal_com_median || null;
}
