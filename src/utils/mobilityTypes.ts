import { MODE_COLORS, hexToRgb } from '../theme/palette';
export type MobilityModeId = 'walk' | 'motorcycle' | 'tricycle' | 'car' | 'puv';

export type MobilityPurposeId = 'hbw' | 'hbe' | 'hbo';

export type MobilityRole = 'home' | 'work' | 'school' | 'other';

export type MobilityBarangayFilter = 'all' | 'from' | 'to' | 'both';

export type MobilityColorMode = 'mode' | 'speed';

export type SignalControlMode = 'fixed' | 'adaptive';

export type MobilityPhaseLabel = 'AM Rush' | 'Midday' | 'PM Rush' | 'Night';

export interface MobilityModeMeta {
  id: MobilityModeId;
  name: string;
  color: [number, number, number];
  asc: number;
  beta_cost: number;
  beta_duration: number;
  cost_per_km: number;
  target_share: number;
  occupancy_min?: number;
  occupancy_max?: number;
  pcu?: number;
  congests?: boolean;
  lane_filter?: number;
}

export interface MobilityPurposeMeta {
  name: string;
  share: number;
  beta: number;
  attr: 'jobs' | 'students' | 'commerce' | string;
}

export interface MobilityZoneMeta {
  idx: number;
  id: string;
  name: string;
  centroid: [number, number];
  hub_node: number;
  pop: number;
  jobs: number;
  students: number;
  commerce: number;
  access_nodes: Record<MobilityRole, Array<[number, number]>>;
  access_spurs: Record<string, [number[], number[], number[]]>;
  /** "campus" for a college, mall, mill, hospital or large school zone (scripts/campus_zones.py); absent for barangays. */
  kind?: 'campus';
  /** Campus zones: the barangay that surrounds it, its OSM id and its type (school, higher_ed, mall, sugar_mill, hospital). */
  parent?: string;
  campus_id?: string;
  category?: string;
  /** Nearest-neighbour road distance to another zone hub, km (intrazonal distance basis). */
  nn_km?: number;
  /** Trips/day produced by residents per purpose (PSA age bands x survey rates); absent in older files. */
  prod?: Record<MobilityPurposeId, number>;
  /** Purpose shares of this zone's production (sums to 1). */
  purpose_mix?: Record<MobilityPurposeId, number>;
  /** Area type from scripts/classify_barangays.py. */
  area_type?: { key: string; label: string };
  /** Summed building role weights (home/work/school/other) from the building table. */
  bldg_attr?: Record<MobilityRole, number>;
  /** Weight-averaged building centroid per role [lon, lat]. */
  bldg_centroid?: Partial<Record<MobilityRole, [number, number]>>;
}

export interface MobilitySkims {
  /** Hub-to-hub road distance (km), motorized profile; -1 when unreachable. */
  od_km: number[][];
  /** Hub-to-hub free-flow car time (minutes). */
  od_min: number[][];
  od_walk_km: number[][];
}

export interface MobilityZonesMetadata {
  generated_at: string;
  source: string;
  n_nodes: number;
  n_edges: number;
  n_pts: number;
  modes: MobilityModeMeta[];
  purposes: Record<MobilityPurposeId, MobilityPurposeMeta>;
  routing_profiles: string[];
  mode_profile_map: Record<MobilityModeId, number>;
  zones: MobilityZoneMeta[];
  skims?: MobilitySkims;
  /** Survey-derived anchors used to size the concurrent peak-hour traveller count. */
  demand?: { population: number; trips_per_person: number; peak_share: number };
}

export interface MobilitySimStats {
  activeAgents: number;
  targetAgents: number;
  totalTravellers: number;
  phaseLabel: MobilityPhaseLabel;
  modeCounts: Record<MobilityModeId, number>;
  modeTravellers: Record<MobilityModeId, number>;
  purposeCounts: Record<MobilityPurposeId, number>;
  avgTripMin: number;
  /** Mean route length of active trips, km. */
  avgTripKm: number;
  /** Wall-clock cost of the last sim step (ms) and trips spawned in it. */
  stepMs: number;
  spawnsPerStep: number;
  /** Share (0-1) of active trips that start and end in the same barangay. */
  intraZoneShare: number;
  avgSpeedRatio: number;
  travelTimeIndex: number;
  congestedEdgeCount: number;
  peakVcRatio: number;
  signalizedJunctionCount: number;
  queuedAgentsAtSignals: number;
  avgSignalDelaySec: number;
  selectedBarangayOutbound: number;
  /** Purposes of active trips whose home end is in the selected barangay (residents' trips). */
  selectedBarangayPurposes: Record<MobilityPurposeId, number>;
  selectedBarangayInbound: number;
  loaded: boolean;
}

export interface SelectedAgentInfo {
  agentId: number;
  originZone: string;
  destZone: string;
  purpose: MobilityPurposeId;
  purposeLabel: string;
  mode: MobilityModeId;
  modeLabel: string;
  passengers: number;
  pcu: number;
  freeFlowSpeedKmh: number;
  speedKmh: number;
  currentLinkVc: number;
  channel: 'carriageway' | 'sidewalk';
  distanceKm: number;
  durationMin: number;
  progressPct: number;
  etaMin: number;
  coordinates: [number, number];
  routePath: [number, number, number][];
  /** Monotonic id of the trip occupying this slot; changes when the agent respawns. */
  tripSerial: number;
  /** Real-world vehicles each simulated dot stands for (sampling factor). */
  sampleScale: number;
  /** Real travellers this dot stands for = passengers * sampleScale. */
  representedTravellers: number;
  departHours: number;
  /** Simulated minutes since departure (wall clock of the sim). */
  elapsedMin: number;
  /** Elapsed minus free-flow elapsed, minutes (>= 0). */
  delayMin: number;
  distanceTravelledKm: number;
  distanceRemainingKm: number;
  linkIndex: number;
  linkCount: number;
  originCoords: [number, number];
  destCoords: [number, number];
  originBuilding: MobilityBuildingRef | null;
  destBuilding: MobilityBuildingRef | null;
}

export type TrafficLosGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface CongestedEdgeSegment {
  path: [number, number, number][];
  vc: number;
  pcu: number;
  speedRatio: number;
  los: TrafficLosGrade;
}

export const BUILDING_WEIGHT_SCALE = 64;
export const MOBILITY_BUILDINGS_MAGIC = 0x444c4242; // 'BBLD'

export interface MobilityBuildings {
  count: number;
  /** Start index of each zone's buildings (length nZones + 1). Buildings are sorted by zone. */
  zoneOffs: Uint32Array;
  lon: Float32Array;
  lat: Float32Array;
  areaM2: Float32Array;
  /** Nearest road node used as the building's access point. */
  node: Uint16Array;
  cls: Uint8Array;
  classes: string[];
  /** Role weights: [home, work, school, other], fixed point x BUILDING_WEIGHT_SCALE. */
  weights: [Uint16Array, Uint16Array, Uint16Array, Uint16Array];
  /** Next edge toward each zone hub for any node: (profile * nZones + zone) * nNodes + node. */
  toHubNextEdge: Uint16Array;
  /** 16 raw UUID bytes per building (GERS id); absent in older files. */
  gersIds?: Uint8Array;
  /** Row index -> [GERS id, name] for buildings with a known name. */
  named: Record<string, [string, string]>;
}

export interface MobilityBuildingRef {
  index: number;
  role: MobilityRole;
  lon: number;
  lat: number;
  bclass: string;
  areaM2: number;
  name: string | null;
  id: string | null;
  /** Straight-line distance from the building to its road access node, metres. */
  accessM: number;
}

export interface MobilityDataset {
  meta: MobilityZonesMetadata;
  nNodes: number;
  nEdges: number;
  nPts: number;
  nZones: number;
  nProfiles: number;
  nodeLon: Float32Array;
  nodeLat: Float32Array;
  nodeElev: Float32Array;
  edgeSrc: Uint16Array;
  edgeDst: Uint16Array;
  edgeLenKm: Float32Array;
  edgeCapacity: Float32Array;
  /** BMOB v3 lane block (absent in older files): lanes in this edge's direction, lane width (decimetres),
   *  side-friction class 0 VL .. 4 VH (MKJI/PKJI), signal saturation flow per lane (pcu/h of green). */
  edgeLanes?: Uint8Array;
  edgeLaneWidthDm?: Uint8Array;
  edgeFriction?: Uint8Array;
  edgeSatFlow?: Uint16Array;
  edgeT0Sec: Float32Array;
  geomOffs: Uint32Array;
  geomCoords: Float32Array;
  fromHubPrevEdge: Uint16Array;
  ptCumFrac: Float32Array;
  /** Optional building-level origin/destination table (mobility_buildings.bin). */
  buildings?: MobilityBuildings;
  /** Optional OSM highway=traffic_signals coordinates [lon, lat] from transport_osm.json. */
  osmSignals?: Array<[number, number]>;
  /** Trips from the province travel model (demand_od.bin / .json); absent when the model has not run. */
  demand?: import('../demand/odSampler').DemandMatrix;
  /** Nodes that must not be signalised (a scenario removed their signal); applies to OSM and inferred. */
  signalExclusions?: number[];
  /** Scenario junction control per node (CONTROL_* in sim/lanes/network.ts); absent = automatic everywhere. */
  nodeControl?: Uint8Array;
  /** Scenario approach rule per edge (RULE_*): 1 forced major, 2 forced minor. */
  edgeRule?: Uint8Array;
  /** Banned turns as flat [fromEdge, toEdge, ...] pairs. Routes are repaired around them. */
  turnBans?: Uint16Array;
}

export interface MobilitySimParams {
  targetAgents: number;
  /** Ignored: trips come from the travel model's matrices (kept for older callers). */
  betaScale: number;
  enabledModes: Record<MobilityModeId, boolean>;
  selectedBarangayName: string | null;
  barangayFilter: MobilityBarangayFilter;
  terrainEnabled: boolean;
  terrainExaggeration: number;
  opacity: number;
  congestionEnabled?: boolean;
  congestionLoadScale?: number;
  signalsEnabled?: boolean;
  signalControlMode?: SignalControlMode;
  colorMode?: MobilityColorMode;
  /** Ignored since trips come from the travel model (kept so older callers still type-check). */
  gravityLambdaKm?: number;
  /** Ignored (see gravityLambdaKm). */
  attrBlend?: number;
  /** Ignored (see gravityLambdaKm). */
  gravityBalance?: number;
}

export interface MobilityRenderSlice {
  count: number;
  positions: Float64Array;
  tailPositions: Float64Array;
  colors: Uint8Array;
  radii: Float32Array;
  widths: Float32Array;
  brakeCount: number;
  brakePositions: Float64Array;
}

export interface MobilityDiurnalState {
  intensity: number;
  paShare: Record<MobilityPurposeId, number>;
  phaseLabel: MobilityPhaseLabel;
}

export const MOBILITY_MODES_ORDER: readonly MobilityModeId[] = [
  'walk',
  'motorcycle',
  'tricycle',
  'car',
  'puv',
] as const;

/** Travel mode colours, from the shared palette (theme/palette.ts MODE_COLORS). */
export const MOBILITY_MODE_HEX: Record<MobilityModeId, string> = { ...MODE_COLORS };

export const MOBILITY_MODE_COLORS: Record<MobilityModeId, [number, number, number]> = {
  walk: hexToRgb(MODE_COLORS.walk),
  motorcycle: hexToRgb(MODE_COLORS.motorcycle),
  tricycle: hexToRgb(MODE_COLORS.tricycle),
  car: hexToRgb(MODE_COLORS.car),
  puv: hexToRgb(MODE_COLORS.puv),
};

export const MOBILITY_MODE_LABELS: Record<MobilityModeId, string> = {
  walk: 'Walk',
  motorcycle: 'Motorcycle',
  tricycle: 'Tricycle',
  car: 'Car',
  puv: 'Jeepney / bus',
};

export const MOBILITY_PURPOSE_LABELS: Record<MobilityPurposeId, string> = {
  hbw: 'Home–Work',
  hbe: 'Home–School',
  hbo: 'Home–Other',
};

export function createEmptyMobilityStats(): MobilitySimStats {
  return {
    activeAgents: 0,
    targetAgents: 15000,
    totalTravellers: 0,
    phaseLabel: 'AM Rush',
    modeCounts: {
      walk: 0,
      motorcycle: 0,
      tricycle: 0,
      car: 0,
      puv: 0,
    },
    modeTravellers: {
      walk: 0,
      motorcycle: 0,
      tricycle: 0,
      car: 0,
      puv: 0,
    },
    purposeCounts: {
      hbw: 0,
      hbe: 0,
      hbo: 0,
    },
    avgTripMin: 0,
    avgTripKm: 0,
    stepMs: 0,
    spawnsPerStep: 0,
    intraZoneShare: 0,
    avgSpeedRatio: 1,
    travelTimeIndex: 1,
    congestedEdgeCount: 0,
    peakVcRatio: 0,
    signalizedJunctionCount: 0,
    queuedAgentsAtSignals: 0,
    avgSignalDelaySec: 0,
    selectedBarangayOutbound: 0,
    selectedBarangayPurposes: { hbw: 0, hbe: 0, hbo: 0 },
    selectedBarangayInbound: 0,
    loaded: false,
  };
}
