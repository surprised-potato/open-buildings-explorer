export type WaterProjectKind = 'hydro' | 'bulk_water' | 'impounding';

export interface ReachRecord {
  id: number;
  dn: number | null;
  basin: number;
  ord: number;
  name: string | null;
  lgu: string | null;
  len_m: number;
  z0: number;
  z1: number;
  gz0: number;
  gz1: number;
  head_m: number;
  head_diff_m: number;
  slope_pct: number;
  loc_km2: number;
  tot_km2: number;
  /** [tree, crop, built] fractions (0..1) */
  lc: [number, number, number];
  p_mean: number[];
  p_dry: number[];
  p_wet: number[];
  q_mon: number[];
  q_mean: number;
  q30: number;
  q50: number;
  q80: number;
  q95: number;
  start: [number, number];
  end: [number, number];
  mid: [number, number];
}

export interface ReachGraph {
  meta: {
    region: string;
    primary_dem: string;
    crosscheck_dem: string;
    rainfall: string;
    landcover: string;
    threshold_km2: number;
    reach_count: number;
  };
  reaches: ReachRecord[];
}

export interface HydroCandidate {
  id: string;
  kind: 'hydro';
  reach_id: number;
  name: string;
  lgu: string;
  coord: [number, number];
  tot_km2: number;
  head_m: number;
  head_diff_m: number;
  penstock_m: number;
  q50: number;
  q80: number;
  q95: number;
  firm_kw: number;
  design_kw: number;
  gwh_yr: number;
  grid_km: number;
  dark_km: number | null;
  dark_pop: number;
  offgrid_fit: boolean;
  capex_m_php: number;
  lcoe_php: number;
  weir_coord?: [number, number];
  weir_elev_m?: number;
  forebay_coord?: [number, number];
  forebay_elev_m?: number;
  powerhouse_coord?: [number, number];
  powerhouse_elev_m?: number;
  chosen_bank?: 'left' | 'right';
  headrace_m?: number;
  penstock_diam_m?: number;
  penstock_tons?: number;
  gross_head_m?: number;
  net_head_m?: number;
  turbine?: TurbineType;
  road_km?: number | null;
  /** 'reach': one reach with a short headrace; 'diversion': long contour headrace (Bago 3 type). */
  scheme?: 'reach' | 'diversion';
  headrace_path?: [number, number][];
  bypass_km?: number;
  q_mean?: number;
  design_q?: number;
  eflow_q?: number;
  /** Id of the known project this candidate reproduces. */
  known_match?: string;
  /** Known projects whose diverted river stretch this candidate overlaps. */
  conflicts?: Array<{ project_id: string; project_name: string; note: string }>;
}

/** An existing, permitted or proposed hydro plant (config/water/known_projects.json). */
export interface KnownHydroProject {
  id: string;
  name: string;
  short_name: string;
  status: 'existing' | 'permitted' | 'proposed' | string;
  status_note?: string;
  proponent?: string;
  river?: string;
  barangays?: string[];
  scheme?: string;
  installed_mw: number;
  gwh_yr?: number;
  gross_head_m?: number;
  net_head_m?: number;
  catchment_km2?: number;
  mean_flow_m3s?: number;
  rated_flow_m3s?: number;
  headrace_m?: number;
  penstock_m?: number;
  capex_m_php?: number;
  weir_coord: [number, number];
  forebay_coord?: [number, number];
  powerhouse_coord: [number, number];
  tailrace_coord?: [number, number];
  headrace_path?: [number, number][];
  penstock_path?: [number, number][];
  source?: { title: string; url?: string };
}

export interface BulkWaterCandidate {
  id: string;
  kind: 'bulk_water';
  reach_id: number;
  name: string;
  lgu: string;
  coord: [number, number];
  tot_km2: number;
  elev_m: number;
  q95: number;
  q50: number;
  yield_mld: number;
  pop_served: number;
  target_name: string;
  pipe_km: number;
  gravity: boolean;
  capex_m_php: number;
  unit_cost_php: number;
}

export interface ImpoundingCandidate {
  id: string;
  kind: 'impounding';
  reach_id: number;
  name: string;
  lgu: string;
  coord: [number, number];
  tot_km2: number;
  q50: number;
  q95: number;
  head_diff_m: number;
  dam_height_m: number;
  crest_elev_m: number;
  crest_length_m: number;
  fill_m3: number;
  storage_mcm: number;
  area_ha: number;
  storage_fill_ratio: number;
  capex_m_php: number;
  cost_per_m3_php: number;
  axis: [[number, number], [number, number]];
}

export type WaterCandidate = HydroCandidate | BulkWaterCandidate | ImpoundingCandidate;

export interface WatershedCandidates {
  meta: {
    region: string;
    eflow_reserve_pct: number;
    caveat: string;
  };
  hydro: HydroCandidate[];
  /** Long-diversion run-of-river schemes (scripts/hydro_diversion.py). */
  diversion?: HydroCandidate[];
  known_projects?: KnownHydroProject[];
  bulk_water: BulkWaterCandidate[];
  impounding: ImpoundingCandidate[];
}

export interface DamGridMeta {
  width: number;
  height: number;
  bbox: [number, number, number, number];
  scale: number;
  nodata: number;
  cell_m: number;
  fabdem_file: string;
  gedtm30_file: string;
}

export interface WatershedGrids {
  meta: DamGridMeta;
  fabdem: Int16Array;
  gedtm30: Int16Array;
}

export type ClimateScenario = 'elnino' | 'normal' | 'wet';

export interface WhatIfParams {
  climate: ClimateScenario;
  eflowPct: number; // 0..40
  forestDeltaPct: number; // -30..+30
  penstockHeadM?: number;
}

export interface DelineationResult {
  reach: ReachRecord;
  upstreamIds: number[];
  totalAreaKm2: number;
  landCover: { tree: number; crop: number; built: number; other: number };
  monthlyRainMm: number[];
  monthlyQ: number[];
  qMean: number;
  q30: number;
  q50: number;
  q80: number;
  q95: number;
  hydro: {
    headM: number;
    firmKw: number;
    designKw: number;
    gwhYr: number;
    capexMPhp: number;
    lcoePhp: number;
  };
  bulkWater: {
    dependableMld: number;
    meanMld: number;
    popServed: number;
    capexMPhp: number;
    unitCostPhp: number;
  };
}

export type DamType = 'earthfill' | 'concrete';

export interface CrossSectionSample {
  distM: number;
  lon: number;
  lat: number;
  zFabdem: number;
  zGedtm: number;
}

export interface DamDesignResult {
  axis: [number, number][];
  profile: CrossSectionSample[];
  thalwegElevM: number;
  thalwegCoord: [number, number];
  leftAbutmentM: number;
  rightAbutmentM: number;
  maxSafeHeightM: number;
  suggestedHeightM: number;
  suggestedType: DamType;
  damType: DamType;
  damHeightM: number;
  crestElevM: number;
  crestLengthM: number;
  crestWidthM: number;
  upstreamSlope: number;
  downstreamSlope: number;
  fillVolumeM3: number;
  storageMcm: number;
  surfaceAreaHa: number;
  meanDepthM: number;
  storageFillRatio: number;
  crossDemDeltaM: number;
  capexMPhp: number;
  costPerM3Php: number;
  reservoirGeoJson: GeoJSON.FeatureCollection;
  inundatedCells: number;
  cappedSearch: boolean;
}

export type TurbineType = 'Pelton' | 'Francis' | 'Crossflow' | 'Kaplan';
export type BankSide = 'auto' | 'left' | 'right';

export interface HydroProfileSample {
  distM: number;
  lon: number;
  lat: number;
  zGround: number;
  zGedtm: number;
  zPipe: number;
  segment: 'headrace' | 'penstock';
}

export interface HydroLayoutResult {
  weirCoord: [number, number];
  weirElevM: number;
  forebayCoord: [number, number];
  forebayElevM: number;
  powerhouseCoord: [number, number];
  powerhouseElevM: number;
  chosenBank: 'left' | 'right';
  headracePath: [number, number][];
  penstockPath: [number, number][];
  profile: HydroProfileSample[];
  headraceLengthM: number;
  penstockLengthM: number;
  grossHeadM: number;
  headraceLossM: number;
  frictionLossM: number;
  netHeadM: number;
  crossDemHeadDeltaM: number;
  designFlowCms: number;
  firmFlowCms: number;
  penstockDiameterM: number;
  penstockVelocityMs: number;
  penstockThicknessMm: number;
  penstockSteelTons: number;
  turbineType: TurbineType;
  designKw: number;
  firmKw: number;
  gwhYr: number;
  capexMPhp: number;
  lcoePhp: number;
}

export interface DemValidationStat {
  n: number;
  bias_m: number;
  mae_m: number;
  rmse_m: number;
  corr: number;
}

export interface MaragandangCaseStudy {
  meta: {
    name: string;
    location: string;
    point_count: number;
    survey_date: string;
    weir_coord: [number, number];
    powerhouse_coord: [number, number];
    study_gross_head_m: number;
    study_net_head_m: number;
    study_design_flow_cms: number;
    study_firm_flow_cms: number;
    study_capacity_kw: number;
    study_gwh_yr: number;
    study_grid_km: number;
    alignment_note: string;
  };
  dem_validation: Record<'fabdem' | 'gedtm30' | 'copernicus', DemValidationStat>;
  corridor: [number, number][];
  corridor_profile: Array<{
    dist_m: number;
    z_survey: number;
    z_fabdem: number;
    z_gedtm30: number;
  }>;
  landmarks: Array<{
    id: number;
    label: string;
    coord: [number, number];
    elev_m: number;
  }>;
  sample_points: Array<[number, number, number]>;
}
