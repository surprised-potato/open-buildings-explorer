import type {
  BarangayAnalyticsDataset,
  BuildingPoiRecord,
} from '../layers/types';
import type { ReportChart } from './charts';
import type { BuildingPopulationMeta } from '../utils/buildingPopulation';
import type { BuildingElectrificationMeta } from '../utils/buildingElectrification';
import type { MobilitySimStats } from '../utils/mobilityTypes';
import type { CorridorSnapshot } from './corridors';
import type { TripGenSnapshot } from './tripGeneration';

export interface ReportTable {
  columns: string[];
  rows: Array<Array<string | number | null>>;
  /** Per row: the unit it describes ("slug" or "slug/barangay"), so the panel can drill into it. */
  rowIds?: Array<string | null>;
}

/** A headline number at the top of a report. */
export interface ReportTile {
  label: string;
  value: string;
  /** Comparison line, e.g. "#4 of 32 LGUs · 2.1× province". */
  sub?: string;
}

export interface ReportSection {
  heading: string;
  /** Headline numbers drawn as tiles. */
  tiles?: ReportTile[];
  /** Label / value pairs shown as a compact list. */
  facts?: Array<[string, string]>;
  /** Graphs drawn above the table; the table stays as the exact numbers. */
  charts?: ReportChart[];
  table?: ReportTable;
  note?: string;
}

export interface ReportOutput {
  title: string;
  subtitle: string;
  sections: ReportSection[];
  /** Caveats printed at the end of every report. */
  caveats: string[];
}

/** Per-barangay property estimates (public/data/bacolod/barangay_property.json). */
export interface BarangayPropertyEntry {
  buildings: number;
  footprintM2: number;
  land: number;
  structure: number;
  byGroup: Record<string, { buildings: number; total: number }>;
  tiers: number[];
  lowLying: number;
  lowLyingValue: number;
  withElev: number;
  /** Buildings (and PHP value) by lowest storm-surge advisory that reaches them: [none, SSA1..SSA4]. */
  surge?: number[];
  surgeValue?: number[];
}

export interface PropertyData {
  valuation: { note: string; costSource: string };
  lowLyingM: number;
  tierLabels: string[];
  surgeLabels?: string[];
  barangays: Record<string, BarangayPropertyEntry>;
}

/** Age-based trip purpose model and barangay typology (barangay_demand / _demographics / _typology). */
export interface PurposeMixData {
  demand: {
    meta: { tripRates: Record<string, number>; purposeMatrix: Record<string, Record<string, number>>; cityShares: Record<string, number> };
    barangays: Record<string, { population: number; prod: Record<string, number>; mix: Record<string, number> }>;
  };
  demographics: {
    barangays: Record<string, { population: number; age_0_4: number; age_5_14: number; age_15_24: number; age_25_59: number; age_60_plus: number; population_2020?: number }>;
  };
  typology: { barangays: Record<string, { type: string; label: string }> } | null;
}

export interface UnelectrifiedCluster {
  barangay: string;
  buildings: number;
  remote_buildings: number;
  people_psa: number;
  people_wp: number;
  dist_lit_km: number | null;
  remote: boolean;
  /** Cell centre [lon, lat]. */
  center: [number, number];
}

export interface ElectrificationData {
  meta: BuildingElectrificationMeta;
  clusters: UnelectrifiedCluster[];
}

export interface ReportContext {
  /** Display name of the LGU the report is about. */
  placeName?: string;
  /** Null until the age-based purpose model files have loaded. */
  purposeMix: PurposeMixData | null;
  /** Live per-building trip generation roll-up; null when the simulation is unavailable. */
  tripGen: TripGenSnapshot | null;
  /** Live street-level simulation roll-up; null when the simulation or street names are unavailable. */
  corridors: CorridorSnapshot | null;
  /** Street keys chosen for the corridor comparison (see corridors.streetKey). */
  corridorA: string | null;
  corridorB: string | null;
  /** Null until barangay_property.json has loaded. */
  property: PropertyData | null;
  /** Estimated residents per building / barangay (building_population.json); absent until loaded. */
  population?: BuildingPopulationMeta | null;
  /** Night-light electrification (building_electrification.json + unelectrified_clusters.geojson); absent until loaded. */
  electrification?: ElectrificationData | null;
  analytics: BarangayAnalyticsDataset;
  pois: Record<string, BuildingPoiRecord>;
  barangay: string | null;
  mobilityStats: MobilitySimStats | null;
  /** Counts per zonal estimate tier (building_zonal.json), when loaded. */
  zonalTierCounts: number[] | null;
  zonalTierLabels: string[] | null;
}

export type ReportCategory = 'City' | 'Barangay' | 'Business' | 'Quality' | 'Mobility' | 'Property' | 'Terrain';

export interface ReportDefinition {
  id: string;
  title: string;
  description: string;
  category: ReportCategory;
  /** True when the report needs a barangay selected. */
  needsBarangay?: boolean;
  /** True when the report compares two streets chosen in the panel. */
  needsCorridors?: boolean;
  /** True when the report reads the live per-building trip tally (panel offers a reset button). */
  needsTripTally?: boolean;
  /** True when the report reads the mobility simulation (live, or the background run when none is open). */
  needsSim?: boolean;
  build: (ctx: ReportContext) => ReportOutput;
}
