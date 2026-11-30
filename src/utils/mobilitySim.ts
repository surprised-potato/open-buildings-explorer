import { TreeSolver, buildOutAdjacency } from './routeTrees';
import { buildingGersId } from './mobilityLoader';
import { OdSampler } from '../demand/odSampler';
import { LaneEngine, type SignalView } from '../sim/lanes/engine';
import { LaneNetwork } from '../sim/lanes/network';
import type { LaneRunner } from '../sim/lanes/runner';
import { spawnLaneWorker } from '../sim/lanes/spawnWorker';
import { WorkerLaneRunner } from '../sim/lanes/workerRunner';
import {
  BAKED_OSM_SIGNAL_DELAY_SEC,
  JunctionSignalController,
  SIGNAL_GREEN,
  type JunctionOverride,
  type JunctionSnapshot,
  type SignalApproachHighlightItem,
  type SignalCountdownArcRenderItem,
  type SignalHeadRenderItem,
  type SignalJunctionRenderItem,
  type SignalStopBarRenderItem,
} from './junctionSignals';
import {
  BUILDING_WEIGHT_SCALE,
  MOBILITY_MODES_ORDER,
  MOBILITY_MODE_COLORS,
  MOBILITY_MODE_LABELS,
  MOBILITY_PURPOSE_LABELS,
  type CongestedEdgeSegment,
  type MobilityBuildingRef,
  type MobilityDataset,
  type MobilityDiurnalState,
  type MobilityModeId,
  type MobilityPhaseLabel,
  type MobilityPurposeId,
  type MobilityRenderSlice,
  type MobilityRole,
  type MobilitySimParams,
  type MobilitySimStats,
  type MobilityZoneMeta,
  type SelectedAgentInfo,
} from './mobilityTypes';

/** Agent slots (buffer size). The automatic count follows the travel model up to this cap. */
export const MAX_AGENTS = 60000;
/** Floor for the automatic agent count (small towns at night still show some traffic). */
const AUTO_MIN_AGENTS = 150;
/** Trip time over free-flow time assumed when sizing the swarm (moderate peak delay). */
const AUTO_DELAY_ALLOWANCE = 1.2;
const INVALID_EDGE = 0xffff;
const ROLE_INDEX: Record<MobilityRole, number> = { home: 0, work: 1, school: 2, other: 3 };
const ROLES: readonly MobilityRole[] = ['home', 'work', 'school', 'other'] as const;
const K_ALTERNATIVES = 8;
/** Trips inside one barangay favour nearby buildings: exp(-d / this) (sitio-scale decay). */
const INTRAZONAL_DECAY_KM = 0.8;
/** Travel-model purposes -> the simulation's three purpose labels (hbw, hbe, hbo). */
const MODEL_PURPOSE_TO_SIM: Record<string, number> = { hbw: 0, hbe_basic: 1, hbe_tertiary: 1, hbe: 1, hbo: 2, nhb: 2 };
const CONGESTION_EVERY_N_STEPS = 3;
/** One destination tree is re-solved on live congested times every this many steps. */
const REROUTE_EVERY_N_STEPS = 6;
/**
 * Each destination keeps this many route trees, solved on differently perturbed edge costs, and a
 * trip picks one at random. Near-equal corridors (e.g. Burgos vs C.L. Montelibano) then share
 * traffic instead of the marginally cheaper one taking all of it.
 */
const ROUTE_VARIANTS = 3;
/** Std-dev of the log-normal per-edge cost perturbation (about +/-25 %). */
const ROUTE_NOISE_SIGMA = 0.25;
/** Car edge times at or above this (s) are banned edges and never traversed. */
const BANNED_EDGE_SEC = 1e6;


const PURPOSE_IDS: readonly MobilityPurposeId[] = ['hbw', 'hbe', 'hbo'] as const;
const CONGESTION_SMOOTH_TAU_SEC = 4.0;
const BPR_ALPHA = 0.15;
const MAX_BPR_MULT = 8.0;
/** Right-hand carriageway offset (Philippines RHT) so opposing directions separate cleanly. */
const CARRIAGEWAY_OFFSET_M = 2.0;
/** Pedestrian sidewalk offset outside the motorized carriageway. */
const SIDEWALK_OFFSET_M = 4.2;
/** Stop-line setback from junction center node before the first queued vehicle. */
const STOP_LINE_SETBACK_M = 5.0;
/** Physical vehicle capsule lengths (m) by mode: walk, motorcycle, tricycle, car, puv. */
const MODE_LENGTH_M: readonly number[] = [0.65, 1.5, 2.0, 3.0, 5.0];
/** Physical vehicle capsule widths (m) by mode. */
const MODE_WIDTH_M: readonly number[] = [0.65, 0.9, 1.3, 1.7, 2.1];
/** Height of particles above the ground surface (just enough to avoid flickering into the terrain). */
const PARTICLE_LIFT_M = 1.0;
/** Minimum bumper-to-bumper clearance (m) between vehicles on the same lane. */
const MIN_BUMPER_GAP_M = 1.8;
/** Distance (m) from an unsignalized node within which a major-road vehicle claims right-of-way. */
const MAJOR_APPROACH_ZONE_M = 14.0;
/** Maximum seconds a minor-road vehicle waits before asserting a gap at an unsignalized junction. */
const MINOR_YIELD_PATIENCE_SEC = 6.0;
/** Minimum box-clearance headway (s) between crossing vehicles at an unsignalized junction. */
const UNSIGNALIZED_BOX_HEADWAY_SEC = 1.0;
/** Maximum seconds a vehicle waits on downstream spillback before anti-gridlock creep release. */
const DEADLOCK_RELEASE_SEC = 12.0;
/** Height of route / congestion lines above the ground surface. */
const PATH_LIFT_M = 0.8;
const CONCURRENT_CITY_PEOPLE_PEAK = 32000;
/** Tunable congestion calibration (edge storage multiplier on capacity*t0/3600). */
export const CONGESTION_TUNING = { critScale: 3.0 };

const MODE_BASE_RADIUS: readonly number[] = [
  1.9, // walk (compact sidewalk dot)
  2.5, // motorcycle
  2.6, // tricycle
  3.0, // car
  4.2, // puv (15-20 passenger jeepney)
];

const DEFAULT_MODE_PHYSICS: ReadonlyArray<{
  occMin: number;
  occMax: number;
  pcu: number;
  congests: boolean;
  laneFilter: number;
}> = [
  { occMin: 1, occMax: 1, pcu: 0.0, congests: false, laneFilter: 0.0 }, // walk
  { occMin: 1, occMax: 2, pcu: 0.4, congests: true, laneFilter: 0.65 }, // motorcycle
  { occMin: 1, occMax: 4, pcu: 0.6, congests: true, laneFilter: 1.0 }, // tricycle
  { occMin: 1, occMax: 3, pcu: 1.0, congests: true, laneFilter: 1.0 }, // car
  { occMin: 15, occMax: 20, pcu: 2.0, congests: true, laneFilter: 1.0 }, // puv
];

interface DiurnalKnot {
  hour: number;
  hbw: number;
  hbe: number;
  hbo: number;
}

const DIURNAL_KNOTS: readonly DiurnalKnot[] = [
  { hour: 0.0, hbw: 0.32, hbe: 0.30, hbo: 0.42 },
  { hour: 5.0, hbw: 0.55, hbe: 0.60, hbo: 0.50 },
  { hour: 7.5, hbw: 0.85, hbe: 0.88, hbo: 0.55 },
  { hour: 10.5, hbw: 0.68, hbe: 0.70, hbo: 0.52 },
  { hour: 12.5, hbw: 0.50, hbe: 0.50, hbo: 0.50 },
  { hour: 15.0, hbw: 0.32, hbe: 0.28, hbo: 0.48 },
  { hour: 17.5, hbw: 0.15, hbe: 0.12, hbo: 0.45 },
  { hour: 20.5, hbw: 0.20, hbe: 0.16, hbo: 0.42 },
  { hour: 22.0, hbw: 0.25, hbe: 0.22, hbo: 0.42 },
  { hour: 24.0, hbw: 0.32, hbe: 0.30, hbo: 0.42 },
];

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Compute 24-hour Bacolod diurnal demand intensity, production->attraction share,
 * and rush/off-peak phase label.
 */
export function getDiurnalState(timeHours: number): MobilityDiurnalState {
  const h = ((timeHours % 24) + 24) % 24;

  const amPeak = Math.exp(-0.5 * ((h - 7.5) / 1.45) ** 2);
  const midPeak = Math.exp(-0.5 * ((h - 12.5) / 1.8) ** 2);
  const pmPeak = Math.exp(-0.5 * ((h - 17.5) / 1.65) ** 2);
  const intensity = Math.max(
    0.08,
    Math.min(1.0, 0.1 + 0.88 * amPeak + 0.45 * midPeak + 0.85 * pmPeak)
  );

  let k0 = DIURNAL_KNOTS[0];
  let k1 = DIURNAL_KNOTS[DIURNAL_KNOTS.length - 1];
  for (let i = 0; i < DIURNAL_KNOTS.length - 1; i += 1) {
    if (h >= DIURNAL_KNOTS[i].hour && h <= DIURNAL_KNOTS[i + 1].hour) {
      k0 = DIURNAL_KNOTS[i];
      k1 = DIURNAL_KNOTS[i + 1];
      break;
    }
  }
  const span = Math.max(1e-6, k1.hour - k0.hour);
  const w = smoothstep((h - k0.hour) / span);

  const paShare: Record<MobilityPurposeId, number> = {
    hbw: k0.hbw + (k1.hbw - k0.hbw) * w,
    hbe: k0.hbe + (k1.hbe - k0.hbe) * w,
    hbo: k0.hbo + (k1.hbo - k0.hbo) * w,
  };

  let phaseLabel: MobilityPhaseLabel;
  if (h >= 5.5 && h < 10.0) {
    phaseLabel = 'AM Rush';
  } else if (h >= 10.0 && h < 15.5) {
    phaseLabel = 'Midday';
  } else if (h >= 15.5 && h < 20.5) {
    phaseLabel = 'PM Rush';
  } else {
    phaseLabel = 'Night';
  }

  return { intensity, paShare, phaseLabel };
}

function binarySearchCdf(cdf: Float64Array, u: number): number {
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cdf[mid] < u) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function binarySearchCumFrac(
  ptCumFrac: Float32Array,
  start: number,
  end: number,
  u: number
): number {
  const count = end - start;
  if (count <= 2) return start;
  if (count <= 8) {
    for (let i = start; i < end - 2; i += 1) {
      if (u <= ptCumFrac[i + 1]) return i;
    }
    return end - 2;
  }
  let lo = start;
  let hi = end - 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ptCumFrac[mid + 1] < u) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export interface TripTally {
  out: Uint32Array;
  in: Uint32Array;
  outScaled: Float32Array;
  inScaled: Float32Array;
  /** Simulated seconds covered by the tally. */
  simSec: number;
}

/**
 * How motorised vehicles move. 'lane': the lane-level microsimulation (src/sim/lanes: IDM car-following,
 * MOBIL lane changes, motorcycle sublanes, give-way, jeepney stops). 'queue': the earlier single-file model
 * with BPR slow-downs. Fast-forward (more than LANE_MAX_DT_SEC of simulated time per frame) always uses the
 * queue model with analytical signal delay.
 */
export type MovementModel = 'lane' | 'queue';
const LANE_MAX_DT_SEC = 4;
let preferredMovementModel: MovementModel = 'lane';
let autoAgentCount = true;
/** Whether the agent count follows the travel model (true) or the slider (false). */
export function getAutoAgentCount(): boolean {
  return autoAgentCount;
}
export function setAutoAgentCount(on: boolean): void {
  autoAgentCount = on;
}
export function getPreferredMovementModel(): MovementModel {
  return preferredMovementModel;
}
/** Set the movement model for the running simulation and any started later. */
export function setPreferredMovementModel(m: MovementModel): void {
  preferredMovementModel = m;
  activeSimulation?.setMovementModel(m);
}

/** The running simulation, for read-only consumers outside the map (reports). */
let activeSimulation: MobilitySimulation | null = null;
export function setActiveSimulation(sim: MobilitySimulation | null, keepPreviousLive = false): void {
  // The live map's simulation runs its lane engine in a Web Worker and sizes its swarm from the travel model;
  // report and scenario runs stay in-thread with the agent count they are given.
  if (activeSimulation && activeSimulation !== sim && !keepPreviousLive) activeSimulation.setLive(false);
  activeSimulation = sim;
  sim?.setLive(true);
}
export function getActiveSimulation(): MobilitySimulation | null {
  return activeSimulation;
}

/** Combine per-LGU simulation stats into a single viewport summary. */
export function aggregateMobilityStats(statsList: MobilitySimStats[]): MobilitySimStats {
  if (statsList.length === 1) return statsList[0];
  const modeCounts = { puv: 0, motorcycle: 0, car: 0, tricycle: 0, walk: 0 };
  const modeTravellers = { puv: 0, motorcycle: 0, car: 0, tricycle: 0, walk: 0 };
  const purposeCounts = { hbw: 0, hbe: 0, hbo: 0 };
  const selectedBarangayPurposes = { hbw: 0, hbe: 0, hbo: 0 };

  let activeAgents = 0;
  let targetAgents = 0;
  let totalTravellers = 0;
  let stepMs = 0;
  let spawnsPerStep = 0;
  let congestedEdgeCount = 0;
  let peakVcRatio = 0;
  let signalizedJunctionCount = 0;
  let queuedAgentsAtSignals = 0;
  let selectedBarangayOutbound = 0;
  let selectedBarangayInbound = 0;
  let loaded = false;
  let wAvgTripMin = 0;
  let wAvgTripKm = 0;
  let wIntraZoneShare = 0;
  let wAvgSpeedRatio = 0;
  let wTravelTimeIndex = 0;
  let wAvgSignalDelaySec = 0;

  for (const s of statsList) {
    const w = s.activeAgents;
    activeAgents += w;
    targetAgents += s.targetAgents;
    totalTravellers += s.totalTravellers;
    stepMs += s.stepMs;
    spawnsPerStep += s.spawnsPerStep;
    congestedEdgeCount += s.congestedEdgeCount;
    if (s.peakVcRatio > peakVcRatio) peakVcRatio = s.peakVcRatio;
    signalizedJunctionCount += s.signalizedJunctionCount;
    queuedAgentsAtSignals += s.queuedAgentsAtSignals;
    selectedBarangayOutbound += s.selectedBarangayOutbound;
    selectedBarangayInbound += s.selectedBarangayInbound;
    if (s.loaded) loaded = true;

    wAvgTripMin += s.avgTripMin * w;
    wAvgTripKm += s.avgTripKm * w;
    wIntraZoneShare += s.intraZoneShare * w;
    wAvgSpeedRatio += s.avgSpeedRatio * w;
    wTravelTimeIndex += s.travelTimeIndex * w;
    wAvgSignalDelaySec += s.avgSignalDelaySec * w;

    for (const k of ['puv', 'motorcycle', 'car', 'tricycle', 'walk'] as const) {
      modeCounts[k] += s.modeCounts[k];
      modeTravellers[k] += s.modeTravellers[k];
    }
    for (const k of ['hbw', 'hbe', 'hbo'] as const) {
      purposeCounts[k] += s.purposeCounts[k];
      selectedBarangayPurposes[k] += s.selectedBarangayPurposes[k];
    }
  }

  const denom = activeAgents > 0 ? activeAgents : 1;
  const fallbackN = statsList.length || 1;
  return {
    activeAgents,
    targetAgents,
    totalTravellers,
    phaseLabel: statsList[0]?.phaseLabel ?? 'Night',
    modeCounts,
    modeTravellers,
    purposeCounts,
    avgTripMin: activeAgents > 0 ? wAvgTripMin / denom : statsList.reduce((a, b) => a + b.avgTripMin, 0) / fallbackN,
    avgTripKm: activeAgents > 0 ? wAvgTripKm / denom : statsList.reduce((a, b) => a + b.avgTripKm, 0) / fallbackN,
    stepMs,
    spawnsPerStep,
    intraZoneShare: activeAgents > 0 ? wIntraZoneShare / denom : 0,
    avgSpeedRatio: activeAgents > 0 ? wAvgSpeedRatio / denom : 1,
    travelTimeIndex: activeAgents > 0 ? wTravelTimeIndex / denom : 1,
    congestedEdgeCount,
    peakVcRatio,
    signalizedJunctionCount,
    queuedAgentsAtSignals,
    avgSignalDelaySec: activeAgents > 0 ? wAvgSignalDelaySec / denom : 0,
    selectedBarangayOutbound,
    selectedBarangayInbound,
    selectedBarangayPurposes,
    loaded,
  };
}

export class MobilitySimulation {
  readonly dataset: MobilityDataset;
  readonly rng: () => number;
  readonly signals: JunctionSignalController;

  // Preallocated render buffers (Float64 for lon/lat avoids ~0.84 m Float32 quantization wiggle)
  readonly positions = new Float64Array(MAX_AGENTS * 3);
  readonly tailPositions = new Float64Array(MAX_AGENTS * 3);
  readonly colors = new Uint8Array(MAX_AGENTS * 4);
  readonly radii = new Float32Array(MAX_AGENTS);
  readonly widths = new Float32Array(MAX_AGENTS);
  readonly brakePositions = new Float64Array(MAX_AGENTS * 3);
  private brakeCount = 0;

  // Per-agent simulation state
  private readonly agentActive = new Uint8Array(MAX_AGENTS);
  private readonly agentOrigZone = new Uint16Array(MAX_AGENTS);
  private readonly agentDestZone = new Uint16Array(MAX_AGENTS);
  private readonly agentMode = new Uint8Array(MAX_AGENTS);
  private readonly agentPurpose = new Uint8Array(MAX_AGENTS);
  private readonly agentPassengers = new Uint8Array(MAX_AGENTS);
  private readonly agentEdgeCursor = new Uint16Array(MAX_AGENTS);
  private readonly agentEdgeElapsedSec = new Float32Array(MAX_AGENTS);
  private readonly agentTotalElapsedSec = new Float32Array(MAX_AGENTS);
  private readonly agentTotalDurSec = new Float32Array(MAX_AGENTS);
  private readonly agentTotalDistKm = new Float32Array(MAX_AGENTS);
  private readonly agentTripSerial = new Uint32Array(MAX_AGENTS);
  private readonly agentOrigBldg = new Int32Array(MAX_AGENTS).fill(-1);
  private readonly agentDestBldg = new Int32Array(MAX_AGENTS).fill(-1);
  /** Role (0 home, 1 work, 2 school, 3 other) the origin / destination building plays on this trip. */
  private readonly agentOrigRole = new Uint8Array(MAX_AGENTS);
  private readonly agentDestRole = new Uint8Array(MAX_AGENTS);
  private readonly spurScratch: Uint16Array;
  private buildingCdfs: Array<Float64Array | null> | null = null;
  private readonly agentDepartHours = new Float32Array(MAX_AGENTS);
  private tripSerialCounter = 0;
  private simHours = 7.75;
  private lastSampleScale = 1;
  // Per-building trip tally since the sim started (or resetTripTally): simulated spawns, and the
  // same weighted by how many real trips each sampled agent stands for at spawn time.
  private tallyOut = new Uint32Array(0);
  private tallyIn = new Uint32Array(0);
  private tallyOutScaled = new Float32Array(0);
  private tallyInScaled = new Float32Array(0);
  private tallySimSec = 0;
  private readonly agentRoutes: Array<Uint16Array | null> = new Array(
    MAX_AGENTS
  ).fill(null);

  // Preallocated per-edge congestion & signal queue buffers (zero per-frame allocations)
  private readonly edgeCritPcu: Float32Array;
  private readonly edgePcuInstant: Float32Array;
  private readonly edgePcuSmooth: Float32Array;
  private readonly edgeVcRatio: Float32Array;
  private readonly edgeBprMult: Float32Array;
  private readonly edgeQueuePcu: Float32Array;
  private readonly edgeDischargedFirst: Uint8Array;
  private readonly edgeHead: Int32Array;
  private readonly occupiedEdges: Int32Array;
  private readonly edgeEntryBlocked: Uint8Array;
  private readonly edgeEntryBlockedNext: Uint8Array;
  private readonly nodeInDegree: Uint8Array;
  private readonly edgeIsMajorApproach: Uint8Array;
  private readonly nodeMajorApproaching: Uint8Array;
  private readonly nodeBoxCooldownSec: Float32Array;
  private readonly nodeLastServedEdge: Int32Array;
  private readonly agentNextOnEdge = new Int32Array(MAX_AGENTS).fill(-1);
  private readonly edgeAgentsScratch = new Int32Array(MAX_AGENTS);
  private readonly agentPosMScratch = new Float32Array(MAX_AGENTS);
  private readonly agentMaxDistM = new Float32Array(MAX_AGENTS);
  private readonly agentBlockedBySig = new Uint8Array(MAX_AGENTS);
  private readonly agentWaitingAtSignal = new Uint8Array(MAX_AGENTS);
  private readonly agentBlockedSec = new Float32Array(MAX_AGENTS);
  /** Smoothly steered visual heading per agent (eliminates vertex-crossing wiggle). */
  private readonly agentVisUx = new Float32Array(MAX_AGENTS);
  private readonly agentVisUy = new Float32Array(MAX_AGENTS);
  private readonly agentVisSerial = new Uint32Array(MAX_AGENTS);
  private lastDtRealSec = 1 / 60;
  private lastHighSpeedBlend = 0;
  private hasCongestionInit = false;
  private prevTotalTravellers = 0;

  // Mode physics tables
  private readonly modeOccMin = new Uint8Array(5);
  private readonly modeOccMax = new Uint8Array(5);
  private readonly modeAvgOcc = new Float32Array(5);
  private readonly modePcu = new Float32Array(5);
  private readonly modeCongests = new Uint8Array(5);
  private readonly modeLaneFilter = new Float32Array(5);

  // Reusable scratch buffers for zero-alloc route assembly & loop trimming
  private readonly visitedNodePos: Int32Array;
  private readonly stackNodes: Int32Array;
  private readonly stackEdges: Int32Array;
  private readonly trunkScratch: Uint16Array;

  // Lane-level movement (built on first use)
  private movementModel: MovementModel = preferredMovementModel;
  private lane: LaneRunner | null = null;
  private laneWorkerWanted = false;
  /** 1 when the lane engine holds this slot's current trip in sync with the cursor arrays. */
  private readonly laneValid = new Uint8Array(MAX_AGENTS);
  private laneRan = false;
  private readonly laneCursor0 = new Int32Array(MAX_AGENTS);
  private readonly laneElapsed0 = new Float32Array(MAX_AGENTS);
  private laneSig: SignalView | null = null;
  private laneCompletionsPerHour = 0;
  /** Mean free-flow duration of trips as they start (s), and actual / free-flow time of completed trips. */
  private spawnFreeDurEmaSec = 0;

  private lastAutoTarget = 0;

  // Trips come from the province travel model (src/demand/odSampler.ts)
  private odSampler: OdSampler | null = null;
  private gatewayZone = new Int32Array(0);
  private spawnCounter = 0;
  private congAccumDtSec = 0;
  private congStepCounter = 0;
  /** Live motorized hub trees (profile 0), refreshed round-robin on congested times. */
  private dynPrev: Uint16Array[] | null = null;
  private routeNoise: Float32Array[] = [];
  private treeSolver: TreeSolver | null = null;
  private rerouteWeights: Float32Array | null = null;
  private nextRerouteZone = 0;
  private reroutedTrees = 0;
  private lastCongestion = { congestedEdgeCount: 0, peakVcRatio: 0 };

  // Precomputed mode profile lookup & zone name lookup
  private readonly modeProfileIdx = new Uint8Array(5);
  private readonly zoneNameToIdx = new Map<string, number>();

  private activeDrawCount = 0;
  private lastDiurnal: MobilityDiurnalState = getDiurnalState(7.75);
  private lastStats: MobilitySimStats;

  /**
   * Ground height (terrain-exaggerated metres) at every road-geometry vertex, taken from the terrain the
   * map actually draws (see updateGroundHeights). NaN = not sampled yet; node elevations are the fallback.
   */
  private vertZ: Float32Array = new Float32Array(0);
  private vertZExag = Number.NaN;

  /**
   * Sample the drawn terrain at road vertices inside `bounds` ([west, south, east, north]). `sample`
   * returns terrain-exaggerated metres (MapLibre's own terrain lookup), so particles sit on the surface
   * the user sees. Returns the number of vertices updated.
   */
  updateGroundHeights(
    sample: (lon: number, lat: number) => number | null,
    exaggeration: number,
    bounds: [number, number, number, number]
  ): number {
    const ds = this.dataset;
    const nPts = ds.ptCumFrac.length;
    if (this.vertZ.length !== nPts || exaggeration !== this.vertZExag) {
      this.vertZ = new Float32Array(nPts).fill(Number.NaN);
      this.vertZExag = exaggeration;
    }
    const [w, s, e, n] = bounds;
    let updated = 0;
    for (let pt = 0; pt < nPts; pt += 1) {
      const lon = ds.geomCoords[pt * 2];
      const lat = ds.geomCoords[pt * 2 + 1];
      if (lon < w || lon > e || lat < s || lat > n) continue;
      const z = sample(lon, lat);
      if (z === null || !Number.isFinite(z)) continue;
      this.vertZ[pt] = z;
      updated += 1;
    }
    return updated;
  }

  /** Forget sampled ground heights (terrain switched off or its source changed). */
  clearGroundHeights(): void {
    this.vertZ.fill(Number.NaN);
  }

  /** Ground height at geometry vertex `pt`: sampled terrain when available, else the node-elevation estimate. */
  private groundAt(pt: number, fallbackElev: number, terrainEnabled: boolean, exaggeration: number): number {
    if (!terrainEnabled) return 0;
    if (pt >= 0 && pt < this.vertZ.length && exaggeration === this.vertZExag) {
      const v = this.vertZ[pt];
      // MapLibre answers 0 where no terrain tile is loaded; trust 0 only where the ground really is that low.
      if (Number.isFinite(v) && !(v === 0 && fallbackElev * exaggeration > 2)) return v;
    }
    return fallbackElev * exaggeration;
  }

  constructor(dataset: MobilityDataset, seed = 20261127) {
    this.dataset = dataset;
    this.rng = createMulberry32(seed);

    const nNodes = Math.max(1, dataset.nNodes);
    const nEdges = Math.max(1, dataset.nEdges);
    const scratchCap = Math.max(256, nNodes + 16);
    this.visitedNodePos = new Int32Array(nNodes).fill(-1);
    this.stackNodes = new Int32Array(scratchCap);
    this.stackEdges = new Int32Array(scratchCap);
    this.trunkScratch = new Uint16Array(scratchCap);
    this.spurScratch = new Uint16Array(scratchCap);

    this.edgeCritPcu = new Float32Array(nEdges);
    this.edgePcuInstant = new Float32Array(nEdges);
    this.edgePcuSmooth = new Float32Array(nEdges);
    this.edgeVcRatio = new Float32Array(nEdges);
    this.edgeBprMult = new Float32Array(nEdges).fill(1);
    this.edgeQueuePcu = new Float32Array(nEdges);
    this.edgeDischargedFirst = new Uint8Array(nEdges);
    this.edgeHead = new Int32Array(nEdges).fill(-1);
    this.occupiedEdges = new Int32Array(nEdges);
    this.edgeEntryBlocked = new Uint8Array(nEdges);
    this.edgeEntryBlockedNext = new Uint8Array(nEdges);
    this.nodeInDegree = new Uint8Array(nNodes);
    this.edgeIsMajorApproach = new Uint8Array(nEdges);
    this.nodeMajorApproaching = new Uint8Array(nNodes);
    this.nodeBoxCooldownSec = new Float32Array(nNodes);
    this.nodeLastServedEdge = new Int32Array(nNodes).fill(-1);
    this.signals = new JunctionSignalController(dataset);

    const carOffset = 3 * dataset.nEdges;
    const nodeMaxCap = new Float32Array(nNodes);
    for (let e = 0; e < dataset.nEdges; e += 1) {
      const capHr =
        dataset.edgeCapacity && dataset.edgeCapacity.length > e && dataset.edgeCapacity[e] > 0
          ? dataset.edgeCapacity[e]
          : 1200;
      const carT0Sec = Math.max(1, dataset.edgeT0Sec[carOffset + e] ?? 6);
      this.edgeCritPcu[e] = Math.max(1.2, (capHr * carT0Sec) / 3600) * CONGESTION_TUNING.critScale;
      if (carT0Sec < BANNED_EDGE_SEC) {
        const dst = dataset.edgeDst[e];
        if (dst < nNodes) {
          if (this.nodeInDegree[dst] < 255) this.nodeInDegree[dst] += 1;
          if (capHr > nodeMaxCap[dst]) nodeMaxCap[dst] = capHr;
        }
      }
    }
    for (let e = 0; e < dataset.nEdges; e += 1) {
      const dst = dataset.edgeDst[e];
      const capHr =
        dataset.edgeCapacity && dataset.edgeCapacity.length > e && dataset.edgeCapacity[e] > 0
          ? dataset.edgeCapacity[e]
          : 1200;
      this.edgeIsMajorApproach[e] =
        dst < nNodes && capHr >= 0.85 * Math.max(1, nodeMaxCap[dst]) ? 1 : 0;
    }

    for (let m = 0; m < 5; m += 1) {
      const id = MOBILITY_MODES_ORDER[m];
      const mapped = dataset.meta.mode_profile_map?.[id];
      this.modeProfileIdx[m] =
        typeof mapped === 'number' && mapped < dataset.nProfiles ? mapped : 0;

      const metaMode = dataset.meta.modes?.[m];
      const def = DEFAULT_MODE_PHYSICS[m];
      const oMin = Math.max(1, Math.round(metaMode?.occupancy_min ?? def.occMin));
      const oMax = Math.max(oMin, Math.round(metaMode?.occupancy_max ?? def.occMax));
      this.modeOccMin[m] = oMin;
      this.modeOccMax[m] = oMax;
      this.modeAvgOcc[m] = 0.5 * (oMin + oMax);
      this.modePcu[m] =
        typeof metaMode?.pcu === 'number' ? metaMode.pcu : def.pcu;
      this.modeCongests[m] =
        typeof metaMode?.congests === 'boolean'
          ? metaMode.congests
            ? 1
            : 0
          : def.congests
            ? 1
            : 0;
      this.modeLaneFilter[m] =
        typeof metaMode?.lane_filter === 'number'
          ? metaMode.lane_filter
          : def.laneFilter;
    }

    for (let i = 0; i < dataset.meta.zones.length; i += 1) {
      const z = dataset.meta.zones[i];
      this.zoneNameToIdx.set(z.name.trim().toLowerCase(), i);
    }

    this.lastStats = {
      activeAgents: 0,
      targetAgents: 15000,
      totalTravellers: 0,
      phaseLabel: 'AM Rush',
      modeCounts: { walk: 0, motorcycle: 0, tricycle: 0, car: 0, puv: 0 },
      modeTravellers: { walk: 0, motorcycle: 0, tricycle: 0, car: 0, puv: 0 },
      purposeCounts: { hbw: 0, hbe: 0, hbo: 0 },
      avgTripMin: 0,
      avgTripKm: 0,
      stepMs: 0,
      spawnsPerStep: 0,
      intraZoneShare: 0,
      avgSpeedRatio: 1,
      travelTimeIndex: 1,
      congestedEdgeCount: 0,
      peakVcRatio: 0,
      signalizedJunctionCount: this.signals.getEnabledCount(),
      queuedAgentsAtSignals: 0,
      avgSignalDelaySec: 0,
      selectedBarangayOutbound: 0,
      selectedBarangayPurposes: { hbw: 0, hbe: 0, hbo: 0 },
      selectedBarangayInbound: 0,
      loaded: true,
    };
  }

  setMovementModel(m: MovementModel): void {
    if (m === this.movementModel) return;
    this.movementModel = m;
    this.laneValid.fill(0);
  }

  getMovementModel(): MovementModel {
    return this.movementModel;
  }

  /** The lane engine when it moved vehicles in the last step (null in queue mode or fast-forward). */
  getLaneEngine(): LaneRunner | null {
    return this.laneRan ? this.lane : null;
  }

  private live = false;

  /** The live map's simulation: lane engine in a Web Worker, agent count from the travel model when auto. */
  setLive(on: boolean): void {
    this.live = on;
    this.useLaneWorker(on);
  }

  /** Whether the lane engine runs in a Web Worker (the live map) or in this thread (reports, tests). */
  useLaneWorker(on: boolean): void {
    if (on === this.laneWorkerWanted) return;
    this.laneWorkerWanted = on;
    this.lane?.dispose();
    this.lane = null;
    this.laneValid.fill(0);
  }

  /** True when the lane engine is running in a Web Worker. */
  isLaneInWorker(): boolean {
    return this.lane !== null && !this.lane.stepsSignals;
  }

  private ensureLaneEngine(): LaneRunner {
    if (this.lane) return this.lane;
    const ds = this.dataset;
    const nE = ds.nEdges;
    const netInput = LaneNetwork.inputFromDataset(ds);
    const net = new LaneNetwork(netInput);
    // Desired speeds from the free-flow times, without the static signal delay (the engine stops at signals)
    const v0 = new Float32Array(5 * nE);
    for (let m = 0; m < 5; m += 1) {
      for (let e = 0; e < nE; e += 1) {
        const raw = ds.edgeT0Sec[m * nE + e];
        if (!(raw < BANNED_EDGE_SEC)) {
          v0[m * nE + e] = 1;
          continue;
        }
        const t = this.signals.edgeOsmBaked[e] === 1 && m >= 1 ? Math.max(0.5, raw - BAKED_OSM_SIGNAL_DELAY_SEC) : raw;
        v0[m * nE + e] = Math.max(1.5, Math.min(30, (net.lenM[e]) / Math.max(0.05, t)));
      }
    }
    const port = this.laneWorkerWanted ? spawnLaneWorker() : null;
    this.lane = port
      ? new WorkerLaneRunner(port, netInput, MAX_AGENTS, v0, this.modePcu, 0x1a2e)
      : new LaneEngine(net, MAX_AGENTS, v0, this.modePcu, 0x1a2e);
    this.laneSig = { enabled: true, state: this.signals.edgeSignalState, junction: this.signals.edgeJunctionIdx };
    return this.lane;
  }

  /** Put slot i's current trip into the lane engine at its present cursor and progress. */
  private placeInLane(i: number, signalsEnabled: boolean): void {
    const eng = this.lane!;
    const route = this.agentRoutes[i];
    if (!route || route.length === 0 || !this.agentActive[i] || this.agentMode[i] === 0) {
      eng.remove(i); // also clears a vehicle the worker holds but has not reported yet
      this.laneValid[i] = 1;
      return;
    }
    const m = this.agentMode[i];
    const c = Math.min(route.length - 1, this.agentEdgeCursor[i]);
    const e = route[c];
    const freeDur = this.effectiveEdgeFreeDur(m, e, signalsEnabled);
    const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[i] / freeDur));
    const atStart = c === 0 && this.agentEdgeElapsedSec[i] <= 0;
    const vStart = atStart ? 0 : 0.6 * eng.v0[m * this.dataset.nEdges + e];
    eng.place(i, m, route, c, u * eng.net.lenM[e], vStart);
    this.laneValid[i] = 1;
  }

  /** Copy the engine's position of slot i back into the cursor / elapsed arrays the rest of the sim reads. */
  private syncFromLane(i: number, signalsEnabled: boolean): void {
    const eng = this.lane!;
    const route = this.agentRoutes[i];
    if (!route || !eng.active[i]) return;
    const m = this.agentMode[i];
    const c1 = eng.cursor[i];
    const e1 = route[c1];
    const fd1 = this.effectiveEdgeFreeDur(m, e1, signalsEnabled);
    const el1 = Math.min(fd1, (eng.s[i] / eng.net.lenM[e1]) * fd1);
    const c0 = this.laneCursor0[i];
    let progress: number;
    if (c1 === c0) progress = el1 - this.laneElapsed0[i];
    else {
      progress = this.effectiveEdgeFreeDur(m, route[c0], signalsEnabled) - this.laneElapsed0[i] + el1;
      for (let k = c0 + 1; k < c1; k += 1) progress += this.effectiveEdgeFreeDur(m, route[k], signalsEnabled);
    }
    this.agentEdgeCursor[i] = c1;
    this.agentEdgeElapsedSec[i] = el1;
    this.agentTotalElapsedSec[i] = Math.min(this.agentTotalDurSec[i], this.agentTotalElapsedSec[i] + Math.max(0, progress));
    this.agentWaitingAtSignal[i] = eng.atSignal[i];
  }

  /** Speed as a share of the desired speed: the vehicle's own in lane mode, else the edge's congestion. */
  private agentSpeedRatio(slot: number, modeIdx: number, edgeId: number, congestionEnabled: boolean): number {
    if (this.laneRan && modeIdx !== 0 && this.lane && this.lane.active[slot]) {
      const v0 = this.lane.v0[modeIdx * this.dataset.nEdges + edgeId];
      return Math.max(0, Math.min(1, this.lane.v[slot] / Math.max(0.5, v0)));
    }
    return 1.0 / Math.max(1.0, this.getEffectiveEdgeMult(modeIdx, edgeId, congestionEnabled));
  }

  /**
   * Agents the travel model implies right now: trips starting per hour (every mode, as vehicles; walkers as
   * people) times the mean trip time (free-flow route time of the trips as drawn, times a fixed delay
   * allowance), so each agent is about one real vehicle or walker (Little's law). Bounded by MAX_AGENTS (then
   * each agent stands for more). Congestion beyond the allowance shows up as each agent standing for more
   * vehicles (the lane engine's flow-based scale), not as more agents.
   */
  private autoTargetAgents(timeHours: number): number {
    const sampler = this.getOdSampler();
    if (!sampler) return 0;
    const free = this.spawnFreeDurEmaSec > 0 ? this.spawnFreeDurEmaSec : 15 * 60;
    // A fixed peak delay allowance, not the live slowdown: sizing the swarm from the simulation's own jams
    // would feed back (slower -> more agents -> slower) until the city locks up.
    const slow = AUTO_DELAY_ALLOWANCE;
    const target = sampler.hourTotals(timeHours).vehicles * ((free * slow) / 3600);
    // move at most 2% per step toward the new target so the count does not jump
    const prev = this.lastAutoTarget > 0 ? this.lastAutoTarget : target;
    const next = prev + Math.max(-0.02 * prev - 20, Math.min(0.02 * prev + 20, target - prev));
    this.lastAutoTarget = next;
    return Math.max(AUTO_MIN_AGENTS, Math.min(MAX_AGENTS, Math.round(next)));
  }

  getActiveDrawCount(): number {
    return this.activeDrawCount;
  }

  getRenderSlice(): MobilityRenderSlice {
    return {
      count: this.activeDrawCount,
      positions: this.positions,
      tailPositions: this.tailPositions,
      colors: this.colors,
      radii: this.radii,
      widths: this.widths,
      brakeCount: this.brakeCount,
      brakePositions: this.brakePositions,
    };
  }

  getStats(): MobilitySimStats {
    return this.lastStats;
  }


  /**
   * Assemble a loop-trimmed edge sequence from `origNode` to `destNode` via
   * `origZone.access_spurs[origNode][profileIdx]` and `fromHubPrevEdge`.
   */
  assembleLoopTrimmedRoute(
    origZoneIdx: number,
    origNode: number,
    destNode: number,
    profileIdx: number
  ): Uint16Array {
    const ds = this.dataset;
    const {
      nNodes,
      nZones,
      edgeSrc,
      edgeDst,
      fromHubPrevEdge,
      meta,
    } = ds;
    const origZone = meta.zones[origZoneIdx];
    const hubNode = origZone.hub_node;

    let spurEdges: ArrayLike<number> | undefined =
      origZone.access_spurs?.[String(origNode)]?.[profileIdx];
    const toHub = ds.buildings?.toHubNextEdge;
    if (toHub && origNode !== hubNode) {
      // Building-level access: trace any node to the hub via the next-edge tree.
      const spurBase = (profileIdx * nZones + origZoneIdx) * nNodes;
      let n = 0;
      let cur = origNode;
      while (cur !== hubNode && n < this.spurScratch.length) {
        const e = toHub[spurBase + cur];
        if (e === INVALID_EDGE || e >= ds.nEdges) break;
        this.spurScratch[n] = e;
        n += 1;
        cur = edgeDst[e];
      }
      spurEdges = cur === hubNode ? this.spurScratch.subarray(0, n) : undefined;
    }
    const hasSpur = !!spurEdges && spurEdges.length > 0;
    const startNode =
      origNode === hubNode || hasSpur ? origNode : hubNode;

    // Trace shortest path backwards from destNode to hubNode
    let trunkLen = 0;
    let curr = destNode;
    const baseOff = (profileIdx * nZones + origZoneIdx) * nNodes;
    const trunkPrev =
      profileIdx === 0 && this.dynPrev
        ? this.dynPrev[Math.floor(this.rng() * ROUTE_VARIANTS)]
        : fromHubPrevEdge;
    const trunkBase = trunkPrev === fromHubPrevEdge ? baseOff : origZoneIdx * nNodes;
    let reachedHub = curr === hubNode;

    while (!reachedHub && trunkLen < this.trunkScratch.length) {
      const prevEdge = trunkPrev[trunkBase + curr];
      if (prevEdge === INVALID_EDGE || prevEdge >= ds.nEdges) {
        break;
      }
      this.trunkScratch[trunkLen] = prevEdge;
      trunkLen += 1;
      curr = edgeSrc[prevEdge];
      if (curr === hubNode) {
        reachedHub = true;
      }
    }

    if (!reachedHub) {
      trunkLen = 0;
    }

    // Walk combined sequence [spurEdges..., reversed(trunkScratch)] with loop trimming
    const visited = this.visitedNodePos;
    const sNodes = this.stackNodes;
    const sEdges = this.stackEdges;
    let len = 0;
    sNodes[0] = startNode;
    visited[startNode] = 0;

    const pushEdge = (e: number) => {
      if (e >= ds.nEdges) return;
      const u = edgeSrc[e];
      const v = edgeDst[e];
      if (u !== sNodes[len]) return;

      const prevPos = visited[v];
      if (prevPos >= 0) {
        for (let p = len; p > prevPos; p -= 1) {
          visited[sNodes[p]] = -1;
        }
        len = prevPos;
      } else if (len + 1 < sNodes.length) {
        sEdges[len] = e;
        len += 1;
        sNodes[len] = v;
        visited[v] = len;
      }
    };

    if (hasSpur && spurEdges && startNode === origNode) {
      for (let i = 0; i < spurEdges.length; i += 1) {
        pushEdge(spurEdges[i]);
      }
    }

    for (let i = trunkLen - 1; i >= 0; i -= 1) {
      pushEdge(this.trunkScratch[i]);
    }

    for (let p = 0; p <= len; p += 1) {
      visited[sNodes[p]] = -1;
    }

    const out = new Uint16Array(len);
    for (let i = 0; i < len; i += 1) {
      out[i] = sEdges[i];
    }
    return out;
  }

  /**
   * Real travellers on the road at the daily peak: population x trips/person/day x peak-hour
   * share x mean trip duration (h). Falls back to the legacy constant without demand data.
   */
  peakConcurrentPeople(): number {
    const tripMin = Math.max(5, Math.min(60, this.lastStats.avgTripMin > 0 ? this.lastStats.avgTripMin : 15));
    const sampler = this.getOdSampler();
    if (sampler && sampler.peakPersonsPerHour > 0) return sampler.peakPersonsPerHour * (tripMin / 60);
    const demand = this.dataset.meta.demand;
    if (!demand || !(demand.population > 0)) return CONCURRENT_CITY_PEOPLE_PEAK;
    return demand.population * demand.trips_per_person * demand.peak_share * (tripMin / 60);
  }




  /** Home-end weights for car and motorcycle trips (dataset building order), from building_socio.bin. */
  private homeVehicleWeights: { car: Float32Array; moto: Float32Array } | null = null;
  private homeVehicleCdfs: Array<Float64Array | null> | null = null;

  /**
   * Place the home end of car and motorcycle trips on buildings in proportion to their estimated vehicles
   * (building_socio.bin) instead of residents only, so car trips start from car-owning areas. Arrays are in
   * dataset building order; null clears it.
   */
  setHomeVehicleWeights(w: { car: Float32Array; moto: Float32Array } | null): void {
    const n = this.dataset.buildings?.count ?? 0;
    this.homeVehicleWeights = w && w.car.length === n && w.moto.length === n ? w : null;
    this.homeVehicleCdfs = null;
  }

  private sampleHomeBuilding(zoneIdx: number, mode: number): number {
    const b = this.dataset.buildings;
    const id = MOBILITY_MODES_ORDER[mode];
    const w = this.homeVehicleWeights;
    if (!b || !w || (id !== 'car' && id !== 'motorcycle')) return this.sampleBuilding(zoneIdx, 'home');
    const k = id === 'car' ? 0 : 1;
    if (!this.homeVehicleCdfs) this.homeVehicleCdfs = new Array(this.dataset.nZones * 2).fill(null);
    let cdf = this.homeVehicleCdfs[zoneIdx * 2 + k];
    if (!cdf) {
      const arr = k === 0 ? w.car : w.moto;
      const home = b.weights[ROLE_INDEX.home];
      const start = b.zoneOffs[zoneIdx];
      const end = b.zoneOffs[zoneIdx + 1];
      cdf = new Float64Array(end - start);
      let acc = 0;
      for (let i = start; i < end; i += 1) {
        acc += home[i] > 0 ? arr[i] : 0;
        cdf[i - start] = acc;
      }
      this.homeVehicleCdfs[zoneIdx * 2 + k] = cdf;
    }
    if (cdf.length === 0 || cdf[cdf.length - 1] <= 0) return this.sampleBuilding(zoneIdx, 'home');
    const idx = binarySearchCdf(cdf, this.rng() * cdf[cdf.length - 1]);
    return b.zoneOffs[zoneIdx] + Math.min(cdf.length - 1, Math.max(0, idx));
  }

  /** Cumulative role-weight table for one zone (index = zone*4 + role). */
  private getBuildingCdf(zoneIdx: number, roleIdx: number): Float64Array | null {
    const b = this.dataset.buildings;
    if (!b) return null;
    if (!this.buildingCdfs) {
      this.buildingCdfs = new Array(this.dataset.nZones * 4).fill(null);
    }
    const key = zoneIdx * 4 + roleIdx;
    const cached = this.buildingCdfs[key];
    if (cached) return cached;
    const start = b.zoneOffs[zoneIdx];
    const end = b.zoneOffs[zoneIdx + 1];
    const w = b.weights[roleIdx];
    const cdf = new Float64Array(end - start);
    let acc = 0;
    for (let i = start; i < end; i += 1) {
      acc += w[i] / BUILDING_WEIGHT_SCALE;
      cdf[i - start] = acc;
    }
    this.buildingCdfs[key] = cdf;
    return cdf;
  }

  /** Pick a specific building in a zone weighted by its suitability for the given role. */
  private sampleBuilding(zoneIdx: number, role: MobilityRole): number {
    const b = this.dataset.buildings;
    if (!b) return -1;
    const roleIdx = ROLE_INDEX[role];
    let cdf = this.getBuildingCdf(zoneIdx, roleIdx);
    if (!cdf || cdf.length === 0 || cdf[cdf.length - 1] <= 0) {
      cdf = this.getBuildingCdf(zoneIdx, 3);
    }
    if (!cdf || cdf.length === 0 || cdf[cdf.length - 1] <= 0) return -1;
    const idx = binarySearchCdf(cdf, this.rng() * cdf[cdf.length - 1]);
    return b.zoneOffs[zoneIdx] + Math.min(cdf.length - 1, Math.max(0, idx));
  }

  private describeBuilding(index: number, role: MobilityRole): MobilityBuildingRef | null {
    const b = this.dataset.buildings;
    if (!b || index < 0 || index >= b.count) return null;
    const named = b.named[String(index)];
    const ds = this.dataset;
    const nid = b.node[index];
    const dxM = (b.lon[index] - ds.nodeLon[nid]) * 111320 * Math.cos((b.lat[index] * Math.PI) / 180);
    const dyM = (b.lat[index] - ds.nodeLat[nid]) * 110574;
    return {
      accessM: Math.hypot(dxM, dyM),
      index,
      role,
      lon: b.lon[index],
      lat: b.lat[index],
      bclass: b.classes[b.cls[index]] ?? 'unknown',
      areaM2: b.areaM2[index],
      name: named ? named[1] : null,
      id: buildingGersId(b, index) ?? (named && named[0] ? named[0] : null),
    };
  }

  private sampleAccessNode(zone: MobilityZoneMeta, role: MobilityRole): number {
    const list =
      zone.access_nodes?.[role]?.length
        ? zone.access_nodes[role]
        : zone.access_nodes?.other;
    if (!list || list.length === 0) {
      return zone.hub_node;
    }
    let totalW = 0;
    for (let i = 0; i < list.length; i += 1) {
      totalW += Math.max(0, list[i][1]);
    }
    if (totalW <= 0) {
      return list[Math.floor(this.rng() * list.length)][0];
    }
    let target = this.rng() * totalW;
    for (let i = 0; i < list.length; i += 1) {
      target -= Math.max(0, list[i][1]);
      if (target <= 0) return list[i][0];
    }
    return list[list.length - 1][0];
  }


  /**
   * Effective free-flow travel time for an edge. When dynamic junction signals are enabled,
   * strips the static 20 s delay baked into OSM signal edges by export_trafficsim_network.py
   * so signalized approaches are not double-penalized.
   */
  private effectiveEdgeFreeDur(
    modeIdx: number,
    edgeId: number,
    signalsEnabled: boolean
  ): number {
    const raw = this.dataset.edgeT0Sec[modeIdx * this.dataset.nEdges + edgeId];
    if (
      signalsEnabled &&
      modeIdx >= 1 &&
      edgeId < this.signals.edgeOsmBaked.length &&
      this.signals.edgeOsmBaked[edgeId] === 1 &&
      raw < BANNED_EDGE_SEC
    ) {
      const minPhysSec = Math.max(0.5, (this.dataset.edgeLenKm[edgeId] / 60) * 3600);
      return Math.max(minPhysSec, raw - BAKED_OSM_SIGNAL_DELAY_SEC);
    }
    return Math.max(0.05, raw);
  }

  private getEffectiveEdgeMult(
    modeIdx: number,
    edgeId: number,
    congestionEnabled: boolean
  ): number {
    if (!congestionEnabled || !this.modeCongests[modeIdx]) {
      return 1.0;
    }
    const baseMult = this.edgeBprMult[edgeId];
    if (baseMult <= 1.0001) return 1.0;
    return 1.0 + this.modeLaneFilter[modeIdx] * (baseMult - 1.0);
  }

  private updateCongestionField(
    dtSimSec: number,
    diurnalIntensity: number,
    params: MobilitySimParams
  ): { congestedEdgeCount: number; peakVcRatio: number } {
    const congestionEnabled = params.congestionEnabled ?? true;
    const nEdges = this.dataset.nEdges;

    {
      const ls = Math.max(0.25, Math.min(3.0, params.congestionLoadScale ?? 1.0));
      const people = this.peakConcurrentPeople() * diurnalIntensity * ls;
      const cur =
        this.prevTotalTravellers > 0
          ? this.prevTotalTravellers
          : Math.max(1, this.activeDrawCount * 1.8);
      this.lastSampleScale = Math.max(0.1, Math.min(25.0, people / Math.max(1, cur)));
    }

    if (!congestionEnabled || nEdges === 0) {
      this.edgePcuSmooth.fill(0);
      this.edgeVcRatio.fill(0);
      this.edgeBprMult.fill(1);
      this.hasCongestionInit = false;
      return { congestedEdgeCount: 0, peakVcRatio: 0 };
    }

    const loadScale = Math.max(0.25, Math.min(3.0, params.congestionLoadScale ?? 1.0));
    this.edgePcuInstant.fill(0);

    const realCityPeople = this.peakConcurrentPeople() * diurnalIntensity * loadScale;
    let currentTravellers = this.prevTotalTravellers;
    if (currentTravellers <= 0) {
      currentTravellers = Math.max(1, this.activeDrawCount * 1.8);
    }
    const pcuScale = Math.max(
      0.1,
      Math.min(25.0, realCityPeople / Math.max(1, currentTravellers))
    );

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (!this.agentActive[i]) continue;
      const m = this.agentMode[i];
      if (!this.modeCongests[m]) continue;
      const route = this.agentRoutes[i];
      if (!route || route.length === 0) continue;
      const cursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      const e = route[cursor];
      if (e < nEdges) {
        this.edgePcuInstant[e] += this.modePcu[m] * pcuScale;
      }
    }

    const alpha = !this.hasCongestionInit
      ? 1.0
      : dtSimSec > 0
        ? 1.0 - Math.exp(-dtSimSec / CONGESTION_SMOOTH_TAU_SEC)
        : 0.25;
    this.hasCongestionInit = true;

    let congestedEdgeCount = 0;
    let peakVcRatio = 0;
    const signalsEnabled = params.signalsEnabled ?? true;
    const highSpeedBlend = this.lastHighSpeedBlend;

    for (let e = 0; e < nEdges; e += 1) {
      const smoothed =
        this.edgePcuSmooth[e] +
        alpha * (this.edgePcuInstant[e] - this.edgePcuSmooth[e]);
      this.edgePcuSmooth[e] = smoothed;
      let effCrit = Math.max(0.5, this.edgeCritPcu[e]);
      const isControlled = signalsEnabled && this.signals.edgeJunctionIdx[e] >= 0;
      if (isControlled) {
        const gRatio = Math.max(0.25, this.signals.edgeGreenRatio[e]);
        // At normal speed physical queues already inflate PCU; blend toward full g/C capacity
        // reduction at high sim speeds where discrete stop-line gating hands off to analytical delay.
        const capFactor = (1 - highSpeedBlend) * (0.65 + 0.35 * gRatio) + highSpeedBlend * gRatio;
        effCrit = Math.max(0.5, effCrit * capFactor);
      }
      const vc = smoothed / effCrit;
      this.edgeVcRatio[e] = vc;
      if (vc > peakVcRatio) peakVcRatio = vc;
      if (vc >= 0.85) congestedEdgeCount += 1;
      const vc4 = vc * vc * vc * vc;
      let mult = this.laneRan && this.lane ? this.lane.edgeMult(e) : 1.0 + BPR_ALPHA * vc4;
      if (isControlled && highSpeedBlend > 0 && !this.laneRan) {
        const delaySec = this.signals.getAnalyticalDelaySec(e, vc);
        const carT0 = Math.max(1, this.effectiveEdgeFreeDur(3, e, signalsEnabled));
        if (carT0 < BANNED_EDGE_SEC) {
          mult += (delaySec / carT0) * highSpeedBlend;
        }
      }
      this.edgeBprMult[e] = Math.min(MAX_BPR_MULT, mult);
    }

    return { congestedEdgeCount, peakVcRatio };
  }

  /**
   * Re-solve one destination zone's motorized hub tree on live congested car times, so new trips
   * route around jams. Round-robin: a full cycle takes nZones x REROUTE_EVERY_N_STEPS steps.
   */
  private refreshRoutingTree(): void {
    const ds = this.dataset;
    const { nNodes, nEdges, nZones } = ds;
    if (nZones === 0 || nEdges === 0) return;
    if (!this.dynPrev) {
      this.dynPrev = [];
      for (let v = 0; v < ROUTE_VARIANTS; v += 1) {
        this.dynPrev.push(ds.fromHubPrevEdge.slice(0, nZones * nNodes));
        const noiseRng = createMulberry32(0x9e3779b1 ^ (v * 7919 + 1));
        const noise = new Float32Array(nEdges);
        for (let e = 0; e < nEdges; e += 1) {
          const u1 = Math.max(1e-9, noiseRng());
          const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * noiseRng());
          noise[e] = Math.exp(ROUTE_NOISE_SIGMA * g);
        }
        this.routeNoise.push(noise);
      }
      this.rerouteWeights = new Float32Array(nEdges);
      this.treeSolver = new TreeSolver(
        nNodes,
        nEdges,
        buildOutAdjacency(nNodes, ds.edgeSrc, nEdges),
        ds.edgeDst
      );
    }
    const w = this.rerouteWeights!;
    const carBase = 3 * nEdges;
    const mult = this.edgeBprMult;
    // Round-robin over (variant, zone) pairs; each variant has its own fixed cost perturbation.
    const slot = this.nextRerouteZone;
    const z = slot % nZones;
    const v = Math.floor(slot / nZones) % ROUTE_VARIANTS;
    const noise = this.routeNoise[v];
    for (let e = 0; e < nEdges; e += 1) {
      const t = ds.edgeT0Sec[carBase + e];
      w[e] = t >= BANNED_EDGE_SEC ? Infinity : t * mult[e] * noise[e];
    }
    this.treeSolver!.solve(
      ds.meta.zones[z].hub_node,
      w,
      Infinity,
      this.dynPrev[v],
      z * nNodes
    );
    this.nextRerouteZone = (slot + 1) % (nZones * ROUTE_VARIANTS);
    this.reroutedTrees += 1;
  }

  /** Number of tree refreshes performed (diagnostics/tests). */
  /**
   * Per-edge live load for corridor reports: sampled agents currently on each edge, smoothed PCU
   * (scaled to the represented population), volume/capacity and car speed as a share of free flow.
   * Instantaneous agent counts are noisy; the smoothed fields average over about a sim minute.
   */
  getEdgeLoad(): { agents: Uint16Array; pcu: Float32Array; vc: Float32Array; speedRatio: Float32Array } {
    const n = this.dataset.nEdges;
    const agents = new Uint16Array(n);
    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (!this.agentActive[i]) continue;
      const route = this.agentRoutes[i];
      if (!route || route.length === 0) continue;
      const e = route[Math.min(route.length - 1, this.agentEdgeCursor[i])];
      if (e < n && agents[e] < 0xffff) agents[e] += 1;
    }
    const speedRatio = new Float32Array(n);
    for (let e = 0; e < n; e += 1) speedRatio[e] = 1 / Math.max(1, this.edgeBprMult[e]);
    return { agents, pcu: this.edgePcuSmooth.slice(), vc: this.edgeVcRatio.slice(), speedRatio };
  }

  private tallyTrip(orig: number, dest: number): void {
    const n = this.dataset.buildings?.count ?? 0;
    if (n === 0) return;
    if (this.tallyOut.length !== n) {
      this.tallyOut = new Uint32Array(n);
      this.tallyIn = new Uint32Array(n);
      this.tallyOutScaled = new Float32Array(n);
      this.tallyInScaled = new Float32Array(n);
    }
    const w = this.lastSampleScale;
    if (orig >= 0 && orig < n) {
      this.tallyOut[orig] += 1;
      this.tallyOutScaled[orig] += w;
    }
    if (dest >= 0 && dest < n) {
      this.tallyIn[dest] += 1;
      this.tallyInScaled[dest] += w;
    }
  }

  /** Trips produced (out) and attracted (in) per building since start or the last reset. */
  getTripTally(): TripTally {
    const n = this.dataset.buildings?.count ?? 0;
    if (this.tallyOut.length !== n) {
      this.tallyOut = new Uint32Array(n);
      this.tallyIn = new Uint32Array(n);
      this.tallyOutScaled = new Float32Array(n);
      this.tallyInScaled = new Float32Array(n);
    }
    return {
      out: this.tallyOut,
      in: this.tallyIn,
      outScaled: this.tallyOutScaled,
      inScaled: this.tallyInScaled,
      simSec: this.tallySimSec,
    };
  }

  resetTripTally(): void {
    this.tallyOut.fill(0);
    this.tallyIn.fill(0);
    this.tallyOutScaled.fill(0);
    this.tallyInScaled.fill(0);
    this.tallySimSec = 0;
  }

  getEdgeLengthsKm(): Float32Array {
    return this.dataset.edgeLenKm;
  }

  getRerouteCount(): number {
    return this.reroutedTrees;
  }

  /** Travel-model sampler for this dataset (null when demand_od.bin is missing). */
  private getOdSampler(): OdSampler | null {
    const dm = this.dataset.demand;
    if (!dm) return null;
    if (this.odSampler && this.odSampler.dm === dm) return this.odSampler;
    this.odSampler = new OdSampler(dm, Array.from(this.modeAvgOcc));
    // Each gateway is routed from the zone whose hub is nearest to it.
    const ds = this.dataset;
    this.gatewayZone = new Int32Array(dm.nGateways);
    const kx = Math.cos(((ds.nodeLat[0] ?? 10.6) * Math.PI) / 180);
    dm.meta.gateways.forEach((g, k) => {
      let best = 0;
      let bestD = Infinity;
      ds.meta.zones.forEach((z, zi) => {
        const d = ((ds.nodeLon[z.hub_node] - g.lon) * kx) ** 2 + (ds.nodeLat[z.hub_node] - g.lat) ** 2;
        if (d < bestD) {
          bestD = d;
          best = zi;
        }
      });
      this.gatewayZone[k] = best;
    });
    return this.odSampler;
  }

  /** Daily pattern for this hour; agent numbers follow the travel model's vehicles per hour when present. */
  private diurnalFor(timeHours: number): MobilityDiurnalState {
    const d = getDiurnalState(timeHours);
    const s = this.getOdSampler();
    return s ? { ...d, intensity: Math.max(0.02, s.intensity(timeHours)) } : d;
  }

  /** A destination building in the same zone, near the origin building (trips inside one barangay). */
  private nearbyBuilding(zoneIdx: number, role: MobilityRole, fromBldg: number): number {
    const b = this.dataset.buildings;
    if (!b || fromBldg < 0) return this.sampleBuilding(zoneIdx, role);
    let best = -1;
    let bestW = -1;
    const kx = 111.32 * Math.cos((b.lat[fromBldg] * Math.PI) / 180);
    for (let c = 0; c < K_ALTERNATIVES; c += 1) {
      const cand = this.sampleBuilding(zoneIdx, role);
      if (cand < 0 || cand === fromBldg) continue;
      const dKm = Math.hypot((b.lon[cand] - b.lon[fromBldg]) * kx, (b.lat[cand] - b.lat[fromBldg]) * 110.57);
      const w = Math.exp(-dKm / INTRAZONAL_DECAY_KM) * this.rng();
      if (w > bestW) {
        bestW = w;
        best = cand;
      }
    }
    return best >= 0 ? best : this.sampleBuilding(zoneIdx, role);
  }

  /**
   * Start a trip in `slot`: (purpose, mode, origin, destination) sampled from the province travel model's
   * subarea matrix for the current hour. Zone ends are placed on buildings by role weight; gateway ends
   * enter or leave at the LGU boundary node and are routed through the nearest zone's hub tree.
   */
  private spawnAgent(
    slot: number,
    _diurnal: MobilityDiurnalState,
    _betaScale: number,
    randomizeProgress: boolean,
    _congestionEnabled = true
  ): void {
    const ds = this.dataset;
    this.laneValid[slot] = 0;
    const sampler = this.getOdSampler();
    if (!sampler || ds.nZones === 0 || ds.nEdges === 0) {
      this.agentActive[slot] = 0;
      return;
    }
    const nZ = sampler.dm.nZones;
    const purposes = sampler.dm.meta.purposes;

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const trip = sampler.sample(this.simHours, this.rng);
      if (!trip) break;
      const modelPurpose = purposes[trip.purpose] ?? 'hbo';
      const purposeIdx = MODEL_PURPOSE_TO_SIM[modelPurpose] ?? 2;
      const attrRole: MobilityRole = purposeIdx === 0 ? 'work' : purposeIdx === 1 ? 'school' : 'other';
      const origRole: MobilityRole = !trip.homeBased ? 'other' : trip.outbound ? 'home' : attrRole;
      const destRole: MobilityRole = !trip.homeBased ? 'other' : trip.outbound ? attrRole : 'home';

      const origIsZone = trip.from < nZ;
      const destIsZone = trip.to < nZ;
      const gws = sampler.dm.meta.gateways;
      const origZoneIdx = origIsZone ? trip.from : this.gatewayZone[trip.from - nZ];
      const destZoneIdx = destIsZone ? trip.to : this.gatewayZone[trip.to - nZ];
      const bt = ds.buildings;

      const pick = (zone: number, role: MobilityRole) =>
        role === 'home' ? this.sampleHomeBuilding(zone, trip.mode) : this.sampleBuilding(zone, role);
      const origBldg = origIsZone ? pick(trip.from, origRole) : -1;
      let destBldg = -1;
      if (destIsZone) {
        destBldg = origIsZone && trip.to === trip.from ? this.nearbyBuilding(trip.to, destRole, origBldg) : pick(trip.to, destRole);
      }
      const origNode = origIsZone
        ? bt && origBldg >= 0
          ? bt.node[origBldg]
          : this.sampleAccessNode(ds.meta.zones[trip.from], origRole)
        : gws[trip.from - nZ].node;
      let destNode = destIsZone
        ? bt && destBldg >= 0
          ? bt.node[destBldg]
          : this.sampleAccessNode(ds.meta.zones[trip.to], destRole)
        : gws[trip.to - nZ].node;
      if (destNode === origNode) {
        if (!destIsZone || destBldg < 0) continue;
        destNode = ds.meta.zones[trip.to].hub_node;
        if (destNode === origNode) continue;
      }
      if (origNode >= ds.nNodes || destNode >= ds.nNodes) continue;

      const chosenMode = trip.mode;
      const profile = this.modeProfileIdx[chosenMode];
      const route = this.assembleLoopTrimmedRoute(origZoneIdx, origNode, destNode, profile);
      if (route.length === 0) continue;
      let freeDurSec = 0;
      let distKm = 0;
      const t0Base = chosenMode * ds.nEdges;
      for (let i = 0; i < route.length; i += 1) {
        freeDurSec += ds.edgeT0Sec[t0Base + route[i]];
        distKm += ds.edgeLenKm[route[i]];
      }
      if (!Number.isFinite(freeDurSec) || freeDurSec <= 0 || freeDurSec >= 1e7) continue;

      const oMin = this.modeOccMin[chosenMode];
      const oMax = this.modeOccMax[chosenMode];
      const passengers = oMin === oMax ? oMin : oMin + Math.floor(this.rng() * (oMax - oMin + 1));

      this.agentActive[slot] = 1;
      this.agentOrigZone[slot] = origZoneIdx;
      this.agentDestZone[slot] = destZoneIdx;
      this.agentMode[slot] = chosenMode;
      this.agentPurpose[slot] = purposeIdx;
      this.agentPassengers[slot] = passengers;
      this.agentTotalDurSec[slot] = freeDurSec;
      this.agentTotalDistKm[slot] = distKm;
      this.agentRoutes[slot] = route;
      this.agentOrigRole[slot] = ROLE_INDEX[origRole];
      this.agentDestRole[slot] = ROLE_INDEX[destRole];
      this.agentOrigBldg[slot] = origBldg;
      this.agentDestBldg[slot] = destBldg;
      if (!randomizeProgress) this.tallyTrip(origBldg, destBldg); // initial seeding is not a real arrival
      // every trip as drawn, before any length bias of the ones on the road
      this.spawnFreeDurEmaSec = this.spawnFreeDurEmaSec > 0 ? this.spawnFreeDurEmaSec + 0.002 * (freeDurSec - this.spawnFreeDurEmaSec) : freeDurSec;
      this.tripSerialCounter += 1;
      this.spawnCounter += 1;
      this.agentTripSerial[slot] = this.tripSerialCounter;

      if (randomizeProgress && freeDurSec > 0) {
        this.seekAgentToTime(slot, chosenMode, route, this.rng() * freeDurSec);
      } else {
        this.agentEdgeCursor[slot] = 0;
        this.agentEdgeElapsedSec[slot] = 0;
        this.agentTotalElapsedSec[slot] = 0;
      }
      this.agentDepartHours[slot] = (((this.simHours - this.agentTotalElapsedSec[slot] / 3600) % 24) + 24) % 24;
      return;
    }

    this.agentActive[slot] = 0;
  }

  private seekAgentToTime(
    slot: number,
    modeIdx: number,
    route: Uint16Array,
    targetSec: number
  ): void {
    const t0Base = modeIdx * this.dataset.nEdges;
    let rem = Math.max(0, targetSec);
    let cursor = 0;
    while (cursor < route.length - 1) {
      const dur = Math.max(0.05, this.dataset.edgeT0Sec[t0Base + route[cursor]]);
      if (rem < dur) break;
      rem -= dur;
      cursor += 1;
    }
    const lastDur = Math.max(
      0.05,
      this.dataset.edgeT0Sec[t0Base + route[cursor]]
    );
    this.agentEdgeCursor[slot] = cursor;
    this.agentEdgeElapsedSec[slot] = Math.min(lastDur, rem);
    this.agentTotalElapsedSec[slot] = Math.min(
      this.agentTotalDurSec[slot],
      targetSec
    );
  }

  /**
   * Compute right-hand lateral offset (in metres: east, north) at the start or end of `edgeId`,
   * written into a zero-alloc reusable scratch tuple.
   */
  private readonly cornerOffScratch = [0, 0];

  private computeEdgeEndRightOffsetM(
    edgeId: number,
    atEnd: boolean,
    offsetM: number,
    mPerDegLon: number,
    mPerDegLat: number
  ): void {
    const ds = this.dataset;
    const startPt = ds.geomOffs[edgeId];
    const endPt = ds.geomOffs[edgeId + 1];
    let dxDeg: number;
    let dyDeg: number;
    if (endPt - startPt >= 2) {
      if (atEnd) {
        dxDeg = ds.geomCoords[(endPt - 1) * 2] - ds.geomCoords[(endPt - 2) * 2];
        dyDeg = ds.geomCoords[(endPt - 1) * 2 + 1] - ds.geomCoords[(endPt - 2) * 2 + 1];
      } else {
        dxDeg = ds.geomCoords[(startPt + 1) * 2] - ds.geomCoords[startPt * 2];
        dyDeg = ds.geomCoords[(startPt + 1) * 2 + 1] - ds.geomCoords[startPt * 2 + 1];
      }
    } else {
      const s = ds.edgeSrc[edgeId];
      const d = ds.edgeDst[edgeId];
      dxDeg = ds.nodeLon[d] - ds.nodeLon[s];
      dyDeg = ds.nodeLat[d] - ds.nodeLat[s];
    }
    const dxM = dxDeg * mPerDegLon;
    const dyM = dyDeg * mPerDegLat;
    const lenM = Math.hypot(dxM, dyM);
    if (lenM > 0.1) {
      this.cornerOffScratch[0] = (dyM / lenM) * offsetM;
      this.cornerOffScratch[1] = (-dxM / lenM) * offsetM;
    } else {
      this.cornerOffScratch[0] = 0;
      this.cornerOffScratch[1] = 0;
    }
  }

  private writeAgentPositionAndVisuals(
    slot: number,
    params: MobilitySimParams,
    selectedZoneIdx: number
  ): void {
    const route = this.agentRoutes[slot];
    if (!route || route.length === 0 || !this.agentActive[slot]) {
      this.colors[slot * 4 + 3] = 0;
      this.radii[slot] = 0;
      return;
    }

    const ds = this.dataset;
    const modeIdx = this.agentMode[slot];
    const cursor = Math.min(route.length - 1, this.agentEdgeCursor[slot]);
    const edgeId = route[cursor];
    const freeDur = this.effectiveEdgeFreeDur(modeIdx, edgeId, params.signalsEnabled ?? true);
    const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[slot] / freeDur));

    const startPt = ds.geomOffs[edgeId];
    const endPt = ds.geomOffs[edgeId + 1];
    const srcNode = ds.edgeSrc[edgeId];
    const dstNode = ds.edgeDst[edgeId];
    let lon = ds.nodeLon[srcNode];
    let lat = ds.nodeLat[srcNode];
    let segDx = ds.nodeLon[dstNode] - lon;
    let segDy = ds.nodeLat[dstNode] - lat;
    const elevSrc = ds.nodeElev[srcNode];
    const elevDst = ds.nodeElev[dstNode];
    const tEnabled = params.terrainEnabled;
    const tExag = params.terrainExaggeration;
    let ground = this.groundAt(-1, elevSrc + (elevDst - elevSrc) * u, tEnabled, tExag);

    let segIdx = -1;
    let localT = 0;
    if (endPt - startPt >= 2) {
      segIdx = binarySearchCumFrac(ds.ptCumFrac, startPt, endPt, u);
      const f0 = ds.ptCumFrac[segIdx];
      const f1 = ds.ptCumFrac[segIdx + 1];
      const span = f1 - f0;
      localT = span > 1e-9 ? Math.max(0, Math.min(1, (u - f0) / span)) : 0;

      const x0 = ds.geomCoords[segIdx * 2];
      const y0 = ds.geomCoords[segIdx * 2 + 1];
      const x1 = ds.geomCoords[(segIdx + 1) * 2];
      const y1 = ds.geomCoords[(segIdx + 1) * 2 + 1];
      lon = x0 + (x1 - x0) * localT;
      lat = y0 + (y1 - y0) * localT;
      segDx = x1 - x0;
      segDy = y1 - y0;
      // Ground follows the road's own vertices (sampled from the drawn terrain), not just its end nodes.
      const g0 = this.groundAt(segIdx, elevSrc + (elevDst - elevSrc) * f0, tEnabled, tExag);
      const g1 = this.groundAt(segIdx + 1, elevSrc + (elevDst - elevSrc) * f1, tEnabled, tExag);
      ground = g0 + (g1 - g0) * localT;
    } else if (endPt - startPt === 1) {
      lon = ds.geomCoords[startPt * 2];
      lat = ds.geomCoords[startPt * 2 + 1];
      ground = this.groundAt(startPt, elevSrc, tEnabled, tExag);
    }

    // Smooth vertex-averaged tangent along curved polylines so lateral offsets & headings
    // never hop sideways when crossing an interior road vertex.
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    const mPerDegLon = 111320 * cosLat;
    const mPerDegLat = 110540;
    const dxM = segDx * mPerDegLon;
    const dyM = segDy * mPerDegLat;
    const segLenM = Math.hypot(dxM, dyM);
    let ux = segLenM > 0.25 ? dxM / segLenM : 0;
    let uy = segLenM > 0.25 ? dyM / segLenM : 1;

    if (segIdx >= 0 && endPt - startPt >= 3 && segLenM > 0.25) {
      // Vertex tangent at segIdx: average of incoming segment (segIdx-1 -> segIdx) and current.
      let t0x = ux;
      let t0y = uy;
      if (segIdx > startPt) {
        const pdx = (ds.geomCoords[segIdx * 2] - ds.geomCoords[(segIdx - 1) * 2]) * mPerDegLon;
        const pdy = (ds.geomCoords[segIdx * 2 + 1] - ds.geomCoords[(segIdx - 1) * 2 + 1]) * mPerDegLat;
        const plen = Math.hypot(pdx, pdy);
        if (plen > 0.25) {
          const sx = ux + pdx / plen;
          const sy = uy + pdy / plen;
          const slen = Math.hypot(sx, sy);
          if (slen > 0.1) {
            t0x = sx / slen;
            t0y = sy / slen;
          }
        }
      }
      // Vertex tangent at segIdx + 1: average of current segment and outgoing (segIdx+1 -> segIdx+2).
      let t1x = ux;
      let t1y = uy;
      if (segIdx + 2 < endPt) {
        const ndx = (ds.geomCoords[(segIdx + 2) * 2] - ds.geomCoords[(segIdx + 1) * 2]) * mPerDegLon;
        const ndy = (ds.geomCoords[(segIdx + 2) * 2 + 1] - ds.geomCoords[(segIdx + 1) * 2 + 1]) * mPerDegLat;
        const nlen = Math.hypot(ndx, ndy);
        if (nlen > 0.25) {
          const sx = ux + ndx / nlen;
          const sy = uy + ndy / nlen;
          const slen = Math.hypot(sx, sy);
          if (slen > 0.1) {
            t1x = sx / slen;
            t1y = sy / slen;
          }
        }
      }
      const bx = t0x + (t1x - t0x) * localT;
      const by = t0y + (t1y - t0y) * localT;
      const blen = Math.hypot(bx, by);
      if (blen > 0.1) {
        ux = bx / blen;
        uy = by / blen;
      }
    }

    const inLane = this.laneRan && modeIdx !== 0 && this.lane !== null && this.lane.active[slot] === 1;
    const lateralOffsetM = modeIdx === 0 ? SIDEWALK_OFFSET_M : inLane ? this.lane!.offsetFromLine(slot) : CARRIAGEWAY_OFFSET_M;
    const edgeLenM = edgeId < ds.edgeLenKm.length ? ds.edgeLenKm[edgeId] * 1000 : 0;

    let offEastM = segLenM > 0.25 ? uy * lateralOffsetM : 0;
    let offNorthM = segLenM > 0.25 ? -ux * lateralOffsetM : 0;

    if (edgeLenM > 1) {
      const cornerZoneM = Math.min(edgeLenM * 0.45, modeIdx === 0 ? 9.0 : 5.0);
      const distFromStartM = u * edgeLenM;
      const distToEndM = (1 - u) * edgeLenM;

      if (distToEndM < cornerZoneM && cursor + 1 < route.length) {
        const nextEid = route[cursor + 1];
        if (nextEid < ds.nEdges) {
          this.computeEdgeEndRightOffsetM(nextEid, false, lateralOffsetM, mPerDegLon, mPerDegLat);
          const midEast = 0.5 * (offEastM + this.cornerOffScratch[0]);
          const midNorth = 0.5 * (offNorthM + this.cornerOffScratch[1]);
          const t = smoothstep(1 - distToEndM / cornerZoneM);
          offEastM = offEastM + (midEast - offEastM) * t;
          offNorthM = offNorthM + (midNorth - offNorthM) * t;
        }
      } else if (distFromStartM < cornerZoneM && cursor > 0) {
        const prevEid = route[cursor - 1];
        if (prevEid < ds.nEdges) {
          this.computeEdgeEndRightOffsetM(prevEid, true, lateralOffsetM, mPerDegLon, mPerDegLat);
          const midEast = 0.5 * (this.cornerOffScratch[0] + offEastM);
          const midNorth = 0.5 * (this.cornerOffScratch[1] + offNorthM);
          const t = smoothstep(distFromStartM / cornerZoneM);
          offEastM = midEast + (offEastM - midEast) * t;
          offNorthM = midNorth + (offNorthM - midNorth) * t;
        }
      }
    }

    lon += offEastM / mPerDegLon;
    lat += offNorthM / mPerDegLat;

    // Framerate-independent steered heading EMA so capsules turn smoothly without wiggling.
    const serial = this.agentTripSerial[slot];
    let visUx = ux;
    let visUy = uy;
    if (this.agentVisSerial[slot] === serial) {
      const steerAlpha = 1 - Math.exp(-this.lastDtRealSec / 0.14);
      const bx = this.agentVisUx[slot] + (ux - this.agentVisUx[slot]) * steerAlpha;
      const by = this.agentVisUy[slot] + (uy - this.agentVisUy[slot]) * steerAlpha;
      const blen = Math.hypot(bx, by);
      if (blen > 0.1) {
        visUx = bx / blen;
        visUy = by / blen;
      }
    } else {
      this.agentVisSerial[slot] = serial;
    }
    this.agentVisUx[slot] = visUx;
    this.agentVisUy[slot] = visUy;

    const z = ground + PARTICLE_LIFT_M;
    const effMult = this.getEffectiveEdgeMult(
      modeIdx,
      edgeId,
      params.congestionEnabled ?? true
    );
    const speedRatio = this.agentWaitingAtSignal[slot] ? 0 : inLane ? this.agentSpeedRatio(slot, modeIdx, edgeId, true) : 1.0 / Math.max(1.0, effMult);
    const vehLenM = MODE_LENGTH_M[modeIdx] ?? 4.0;
    const tailLon = lon - (visUx * vehLenM) / mPerDegLon;
    const tailLat = lat - (visUy * vehLenM) / mPerDegLat;

    const pOff = slot * 3;
    this.positions[pOff] = lon;
    this.positions[pOff + 1] = lat;
    this.positions[pOff + 2] = z;
    this.tailPositions[pOff] = tailLon;
    this.tailPositions[pOff + 1] = tailLat;
    this.tailPositions[pOff + 2] = z;

    const modeId = MOBILITY_MODES_ORDER[modeIdx];
    const cOff = slot * 4;

    if (!params.enabledModes[modeId]) {
      this.colors[cOff + 3] = 0;
      this.radii[slot] = 0;
      this.widths[slot] = 0;
      return;
    }

    this.widths[slot] = MODE_WIDTH_M[modeIdx] ?? 1.8;
    if (
      modeIdx >= 1 &&
      (this.agentWaitingAtSignal[slot] || speedRatio < 0.35) &&
      this.brakeCount < MAX_AGENTS
    ) {
      const bOff = this.brakeCount * 3;
      this.brakePositions[bOff] = tailLon;
      this.brakePositions[bOff + 1] = tailLat;
      this.brakePositions[bOff + 2] = z + 0.25;
      this.brakeCount += 1;
    }

    if (params.colorMode === 'speed') {
      if (modeIdx === 0) {
        this.colors[cOff] = 226;
        this.colors[cOff + 1] = 232;
        this.colors[cOff + 2] = 240;
      } else if (this.agentWaitingAtSignal[slot]) {
        this.colors[cOff] = 239;
        this.colors[cOff + 1] = 68;
        this.colors[cOff + 2] = 68;
      } else {
        const effMult = this.getEffectiveEdgeMult(
          modeIdx,
          edgeId,
          params.congestionEnabled ?? true
        );
        const speedRatio = inLane ? this.agentSpeedRatio(slot, modeIdx, edgeId, true) : 1.0 / Math.max(1.0, effMult);
        if (speedRatio >= 0.8) {
          this.colors[cOff] = 16;
          this.colors[cOff + 1] = 185;
          this.colors[cOff + 2] = 129;
        } else if (speedRatio >= 0.5) {
          const t = (speedRatio - 0.5) / 0.3;
          this.colors[cOff] = Math.round(245 + (16 - 245) * t);
          this.colors[cOff + 1] = Math.round(158 + (185 - 158) * t);
          this.colors[cOff + 2] = Math.round(11 + (129 - 11) * t);
        } else {
          const t = Math.max(0, Math.min(1, (speedRatio - 0.2) / 0.3));
          this.colors[cOff] = Math.round(239 + (245 - 239) * t);
          this.colors[cOff + 1] = Math.round(68 + (158 - 68) * t);
          this.colors[cOff + 2] = Math.round(68 + (11 - 68) * t);
        }
      }
    } else {
      const modeColor =
        ds.meta.modes[modeIdx]?.color ?? MOBILITY_MODE_COLORS[modeId];
      this.colors[cOff] = modeColor[0];
      this.colors[cOff + 1] = modeColor[1];
      this.colors[cOff + 2] = modeColor[2];
    }

    const opacity = Math.max(0, Math.min(1, params.opacity));
    const baseRadius = MODE_BASE_RADIUS[modeIdx] ?? 2.8;

    if (selectedZoneIdx >= 0 && params.barangayFilter !== 'all') {
      const isOut = this.agentOrigZone[slot] === selectedZoneIdx;
      const isIn = this.agentDestZone[slot] === selectedZoneIdx;
      const matches =
        params.barangayFilter === 'from'
          ? isOut
          : params.barangayFilter === 'to'
            ? isIn
            : isOut || isIn;

      if (matches) {
        // Outbound trips glow orange, inbound cyan, so From / To / Both look different on the map.
        const hue = isOut && !isIn ? [249, 115, 22] : isIn && !isOut ? [34, 211, 238] : [250, 204, 21];
        this.colors[cOff] = hue[0];
        this.colors[cOff + 1] = hue[1];
        this.colors[cOff + 2] = hue[2];
        this.colors[cOff + 3] = 255;
        this.radii[slot] = baseRadius * 2.2;
      } else {
        this.colors[cOff + 3] = Math.round(10 * opacity);
        this.radii[slot] = 1;
      }
    } else {
      this.colors[cOff + 3] = Math.round(230 * opacity);
      this.radii[slot] = baseRadius;
    }
  }

  /** Advance motorised vehicles with the lane engine; respawn finished trips in place. */
  private runLaneEngine(
    dtSimSec: number,
    diurnal: MobilityDiurnalState,
    params: MobilitySimParams,
    signalsEnabled: boolean,
    signalControlMode: MobilitySimParams['signalControlMode'],
    congestionEnabled: boolean
  ): void {
    const eng = this.ensureLaneEngine();
    const n = this.activeDrawCount;
    eng.scale = this.laneVehicleScale(n);
    for (let i = 0; i < n; i += 1) {
      if (!this.laneValid[i]) this.placeInLane(i, signalsEnabled);
      this.laneCursor0[i] = this.agentEdgeCursor[i];
      this.laneElapsed0[i] = this.agentEdgeElapsedSec[i];
    }
    for (let i = n; i < eng.capacity && i < n + 512; i += 1) if (eng.active[i]) eng.remove(i);
    const sig = this.laneSig!;
    sig.enabled = signalsEnabled;
    const mode = signalControlMode ?? 'adaptive';
    // In-thread the engine advances the signal clocks every substep; with a worker, once per frame here,
    // from the queues in the worker's last snapshot.
    if (!eng.stepsSignals) this.signals.step(dtSimSec, mode, eng.edgeQueuePcu, signalsEnabled);
    const finished = eng.advance(dtSimSec, n, signalsEnabled ? sig : null, (h, q) => this.signals.step(h, mode, q, signalsEnabled));
    for (let i = 0; i < n; i += 1) {
      if (this.agentActive[i] && this.agentMode[i] !== 0) this.syncFromLane(i, signalsEnabled);
    }
    let finishedRoad = 0;
    for (const slot of finished) {
      if (slot >= n) continue;
      finishedRoad += 1;
      this.agentWaitingAtSignal[slot] = 0;
      this.agentBlockedSec[slot] = 0;
      this.spawnAgent(slot, diurnal, params.betaScale, false, congestionEnabled);
      this.agentEdgeCursor[slot] = 0;
      this.agentEdgeElapsedSec[slot] = 0;
      this.placeInLane(slot, signalsEnabled);
    }
    this.edgeQueuePcu.set(eng.edgeQueuePcu);
    // Simulated road-vehicle trips completed per hour (smoothed over about five simulated minutes)
    const rate = (finishedRoad / dtSimSec) * 3600;
    const a = 1 - Math.exp(-dtSimSec / 300);
    this.laneCompletionsPerHour = this.laneCompletionsPerHour > 0 ? this.laneCompletionsPerHour + a * (rate - this.laneCompletionsPerHour) : 0;
  }

  /**
   * Real road vehicles each simulated one stands for: the travel model's vehicle trips per hour divided by the
   * simulation's own trip completions per hour. Flow-based, so slower trips (congestion) keep the same flow and
   * the queues build as they would in reality. Starts from the free-flow trip times.
   */
  private laneVehicleScale(n: number): number {
    const sampler = this.getOdSampler();
    if (!sampler) return 1;
    const real = sampler.roadVehiclesPerHour(this.simHours);
    if (!(this.laneCompletionsPerHour > 0)) {
      let road = 0;
      let durSec = 0;
      for (let i = 0; i < n; i += 1) {
        if (!this.agentActive[i] || this.agentMode[i] === 0) continue;
        road += 1;
        durSec += this.agentTotalDurSec[i];
      }
      if (road === 0 || durSec <= 0) return 1;
      this.laneCompletionsPerHour = road / (((durSec / road) * 1.15) / 3600);
    }
    return Math.max(0.5, Math.min(25, real / Math.max(1, this.laneCompletionsPerHour)));
  }

  private resolveZoneIndex(name: string | null): number {
    if (!name) return -1;
    const idx = this.zoneNameToIdx.get(name.trim().toLowerCase());
    return idx !== undefined ? idx : -1;
  }

  /**
   * Advance all active agents by `dtRealSec * simSpeed` simulated seconds
   * without any per-frame heap allocations in steady state.
   */
  step(
    dtRealSec: number,
    simSpeed: number,
    timeHours: number,
    params: MobilitySimParams
  ): MobilitySimStats {
    const perfStart = performance.now();
    const spawnsStart = this.spawnCounter;
    const diurnal = this.diurnalFor(timeHours);
    this.lastDiurnal = diurnal;
    this.simHours = timeHours;
    const congestionEnabled = params.congestionEnabled ?? true;

    const auto = this.live && autoAgentCount && this.getOdSampler() !== null;
    const targetAgents = auto
      ? this.autoTargetAgents(timeHours)
      : Math.max(0, Math.min(MAX_AGENTS, Math.round(params.targetAgents)));
    const desiredActive = auto
      ? targetAgents
      : Math.max(0, Math.min(MAX_AGENTS, Math.round(targetAgents * diurnal.intensity)));

    if (desiredActive > this.activeDrawCount) {
      for (let i = this.activeDrawCount; i < desiredActive; i += 1) {
        this.spawnAgent(i, diurnal, params.betaScale, true, congestionEnabled);
      }
    }
    this.activeDrawCount = desiredActive;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (!this.agentActive[i]) {
        this.spawnAgent(i, diurnal, params.betaScale, true, congestionEnabled);
      }
    }

    const dtSimSec = Math.max(0, dtRealSec) * Math.max(0, simSpeed);
    this.lastDtRealSec = Math.max(1 / 120, Math.min(0.1, dtRealSec > 0 ? dtRealSec : 1 / 60));
    const signalsEnabled = params.signalsEnabled ?? true;
    const signalControlMode = params.signalControlMode ?? 'adaptive';
    const highSpeedBlend = dtSimSec > 8 ? Math.min(1, (dtSimSec - 8) / 16) : 0;
    this.lastHighSpeedBlend = highSpeedBlend;

    const useLane =
      this.movementModel === 'lane' && dtSimSec > 0 && dtSimSec <= LANE_MAX_DT_SEC && congestionEnabled && this.dataset.nEdges > 0;
    if (!useLane) this.laneValid.fill(0);
    // In lane mode the engine advances the signal clocks every substep (see runLaneEngine).
    if (!useLane) {
      // Advance junction signal clocks using queues observed in the previous step, then clear
      // per-edge queue accumulators so this step measures fresh waiting queues.
      this.signals.step(dtSimSec, signalControlMode, this.edgeQueuePcu, signalsEnabled);
    }
    this.edgeQueuePcu.fill(0);
    this.edgeDischargedFirst.fill(0);
    this.brakeCount = 0;

    this.tallySimSec += dtSimSec;
    // The all-edge BPR/EMA pass is the costly part: run it every few steps with the
    // accumulated simulated time so the smoothing stays correct.
    this.congAccumDtSec += dtSimSec;
    this.congStepCounter += 1;
    if (
      this.congStepCounter % CONGESTION_EVERY_N_STEPS === 1 ||
      !this.hasCongestionInit ||
      !(params.congestionEnabled ?? true)
    ) {
      this.lastCongestion = this.updateCongestionField(
        this.congAccumDtSec,
        diurnal.intensity,
        params
      );
      this.congAccumDtSec = 0;
    }
    if (
      (params.congestionEnabled ?? true) &&
      this.congStepCounter % REROUTE_EVERY_N_STEPS === 0
    ) {
      this.refreshRoutingTree();
    }
    const { congestedEdgeCount, peakVcRatio } = this.lastCongestion;

    const nEdges = this.dataset.nEdges;
    const selectedZoneIdx = this.resolveZoneIndex(params.selectedBarangayName);

    // Monotonic 1D per-edge car-following, signal stop-line, and unsignalized intersection
    // right-of-way pre-pass (zero-alloc).
    if (useLane) this.runLaneEngine(dtSimSec, diurnal, params, signalsEnabled, signalControlMode, congestionEnabled);
    this.laneRan = useLane;
    const useCarFollowing = dtSimSec > 0 && highSpeedBlend < 0.99 && !useLane;
    if (useCarFollowing) {
      const nNodes = this.dataset.nNodes;
      for (let n = 0; n < nNodes; n += 1) {
        if (this.nodeBoxCooldownSec[n] > 0) {
          this.nodeBoxCooldownSec[n] = Math.max(0, this.nodeBoxCooldownSec[n] - dtSimSec);
        }
      }
      this.nodeMajorApproaching.fill(0);
      this.edgeEntryBlockedNext.fill(0);

      let occupiedCount = 0;
      const edgeLenKm = this.dataset.edgeLenKm;
      const edgeDst = this.dataset.edgeDst;
      for (let i = 0; i < this.activeDrawCount; i += 1) {
        this.agentMaxDistM[i] = Infinity;
        this.agentBlockedBySig[i] = 0;
        if (!this.agentActive[i]) continue;
        const m = this.agentMode[i];
        if (!this.modeCongests[m]) continue;
        const route = this.agentRoutes[i];
        if (!route || route.length === 0) continue;
        const cursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
        const eid = route[cursor];
        if (eid >= nEdges) continue;
        if (this.edgeHead[eid] === -1) {
          this.occupiedEdges[occupiedCount] = eid;
          occupiedCount += 1;
        }
        this.agentNextOnEdge[i] = this.edgeHead[eid];
        this.edgeHead[eid] = i;

        // Track moving major-road vehicles approaching an unsignalized junction for yield checks.
        if (
          this.edgeIsMajorApproach[eid] === 1 &&
          this.agentWaitingAtSignal[i] === 0 &&
          cursor + 1 < route.length
        ) {
          const dst = edgeDst[eid];
          if (dst < nNodes && this.nodeInDegree[dst] >= 2) {
            const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
            const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[i] / freeDur));
            const remM = (1 - u) * Math.max(1, edgeLenKm[eid] * 1000);
            if (remM <= MAJOR_APPROACH_ZONE_M) {
              this.nodeMajorApproaching[dst] = 1;
            }
          }
        }
      }

      for (let o = 0; o < occupiedCount; o += 1) {
        const eid = this.occupiedEdges[o];
        const edgeLenM = Math.max(1, edgeLenKm[eid] * 1000);
        const dstNode = edgeDst[eid];
        let k = 0;
        let cur = this.edgeHead[eid];
        this.edgeHead[eid] = -1;
        while (cur !== -1) {
          const m = this.agentMode[cur];
          const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
          const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[cur] / freeDur));
          this.agentPosMScratch[cur] = u * edgeLenM;
          this.edgeAgentsScratch[k] = cur;
          k += 1;
          cur = this.agentNextOnEdge[cur];
        }

        // Insertion sort descending by position along edge (leader first, followers behind).
        for (let a = 1; a < k; a += 1) {
          const keyAgent = this.edgeAgentsScratch[a];
          const keyPos = this.agentPosMScratch[keyAgent];
          let b = a - 1;
          while (
            b >= 0 &&
            (this.agentPosMScratch[this.edgeAgentsScratch[b]] < keyPos ||
              (this.agentPosMScratch[this.edgeAgentsScratch[b]] === keyPos &&
                this.edgeAgentsScratch[b] > keyAgent))
          ) {
            this.edgeAgentsScratch[b + 1] = this.edgeAgentsScratch[b];
            b -= 1;
          }
          this.edgeAgentsScratch[b + 1] = keyAgent;
        }

        const isSignalControlled = signalsEnabled && this.signals.edgeJunctionIdx[eid] >= 0;
        const isSignalRed =
          isSignalControlled && this.signals.edgeSignalState[eid] !== SIGNAL_GREEN;
        const isUnsignalizedJunction =
          !isSignalControlled && dstNode < nNodes && this.nodeInDegree[dstNode] >= 2;
        const stopLineM = Math.max(0.5, edgeLenM - STOP_LINE_SETBACK_M);

        let prevFinalM = Infinity;
        let prevMode = 3;
        let prevStoppedAtSig = false;

        for (let idx = 0; idx < k; idx += 1) {
          const a = this.edgeAgentsScratch[idx];
          const m = this.agentMode[a];
          const curM = this.agentPosMScratch[a];
          const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
          const mult = this.getEffectiveEdgeMult(m, eid, congestionEnabled);
          const desiredM = curM + ((dtSimSec / mult) / freeDur) * edgeLenM;
          const route = this.agentRoutes[a]!;
          const cursor = this.agentEdgeCursor[a];
          const hasNext = cursor + 1 < route.length;
          const waitSec = this.agentBlockedSec[a];

          let capM = Infinity;
          let stoppedAtSig = false;

          if (idx === 0) {
            if (isSignalRed && hasNext) {
              capM = stopLineM;
              if (desiredM >= stopLineM - 0.5) {
                stoppedAtSig = true;
              }
            } else if (
              hasNext &&
              route[cursor + 1] < nEdges &&
              this.edgeEntryBlocked[route[cursor + 1]] === 1 &&
              waitSec < DEADLOCK_RELEASE_SEC
            ) {
              capM = stopLineM;
              if (desiredM >= stopLineM - 0.5) {
                stoppedAtSig = true;
              }
            } else if (isUnsignalizedJunction && hasNext) {
              const mustYieldToMajor =
                this.edgeIsMajorApproach[eid] === 0 &&
                this.nodeMajorApproaching[dstNode] === 1 &&
                waitSec < MINOR_YIELD_PATIENCE_SEC;
              const boxBusy =
                this.nodeBoxCooldownSec[dstNode] > 0 &&
                waitSec < MINOR_YIELD_PATIENCE_SEC;
              if (mustYieldToMajor || boxBusy) {
                capM = stopLineM;
                if (desiredM >= stopLineM - 0.5) {
                  stoppedAtSig = true;
                }
              }
            }
          } else {
            const minGapM =
              0.5 * ((MODE_LENGTH_M[prevMode] ?? 4.5) + (MODE_LENGTH_M[m] ?? 4.5)) +
              MIN_BUMPER_GAP_M;
            capM = prevFinalM - minGapM;
            if (desiredM >= capM - 0.5 && prevStoppedAtSig) {
              stoppedAtSig = true;
            }
          }

          // Strictly monotonic: never push a vehicle backward; if already past capM, hold steady.
          const clampedCapM = capM < curM ? curM : capM;
          const finalM = Math.min(desiredM, clampedCapM);

          this.agentMaxDistM[a] = clampedCapM;
          this.agentBlockedBySig[a] = stoppedAtSig ? 1 : 0;

          prevFinalM = finalM;
          prevMode = m;
          prevStoppedAtSig = stoppedAtSig;
        }

        // Spillback / entry-clearance flag written to double buffer so empty edges always unblock.
        this.edgeEntryBlockedNext[eid] = prevFinalM < 6.0 ? 1 : 0;
      }

      this.edgeEntryBlocked.set(this.edgeEntryBlockedNext);
    } else {
      this.edgeEntryBlocked.fill(0);
      this.nodeBoxCooldownSec.fill(0);
    }

    let activeCount = 0;
    let totalTravellers = 0;
    let tripMinSum = 0;
    let tripKmSum = 0;
    let intraCount = 0;
    let motoMultSum = 0;
    let motoAgentCount = 0;
    let queuedAgentsAtSignals = 0;
    let outCount = 0;
    let selHbw = 0;
    let selHbe = 0;
    let selHbo = 0;
    let inCount = 0;
    let cWalk = 0;
    let cMoto = 0;
    let cTrike = 0;
    let cCar = 0;
    let cPuv = 0;
    let tWalk = 0;
    let tMoto = 0;
    let tTrike = 0;
    let tCar = 0;
    let tPuv = 0;
    let pHbw = 0;
    let pHbe = 0;
    let pHbo = 0;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      let route = this.agentRoutes[i];
      if (!this.agentActive[i] || !route || route.length === 0) {
        this.colors[i * 4 + 3] = 0;
        this.radii[i] = 0;
        continue;
      }

      if (useLane && this.agentMode[i] !== 0) {
        if (this.agentWaitingAtSignal[i]) queuedAgentsAtSignals += 1;
      } else if (dtSimSec > 0) {
        const modeIdx = this.agentMode[i];
        let cursor = this.agentEdgeCursor[i];
        let edgeElapsed = this.agentEdgeElapsedSec[i];
        let remRealDt = dtSimSec;
        let finished = false;
        let freeConsumed = 0;
        let waitingAtSig = 0;
        const canGateSignal =
          signalsEnabled &&
          highSpeedBlend < 0.99 &&
          this.modeCongests[modeIdx] === 1;
        const agentPcu = this.modePcu[modeIdx] * this.lastSampleScale;

        while (cursor < route.length && remRealDt > 0) {
          const eid = route[cursor];
          const freeDur = this.effectiveEdgeFreeDur(modeIdx, eid, signalsEnabled);
          const mult = this.getEffectiveEdgeMult(modeIdx, eid, congestionEnabled);
          const edgeLenM = eid < nEdges ? Math.max(1, this.dataset.edgeLenKm[eid] * 1000) : 50;

          // Apply per-edge car-following & signal stop-line ceiling on the starting edge.
          if (useCarFollowing && cursor === this.agentEdgeCursor[i] && this.modeCongests[modeIdx] === 1) {
            const maxDistM = this.agentMaxDistM[i];
            if (maxDistM < edgeLenM) {
              const curM = Math.max(0, Math.min(edgeLenM, (edgeElapsed / freeDur) * edgeLenM));
              const freeAdvance = remRealDt / mult;
              const desiredM = curM + (freeAdvance / freeDur) * edgeLenM;
              const nextM = Math.max(curM, Math.min(desiredM, maxDistM));
              const nextElapsed = (nextM / edgeLenM) * freeDur;
              freeConsumed += Math.max(0, nextElapsed - edgeElapsed);
              edgeElapsed = nextElapsed;
              if (this.agentBlockedBySig[i] === 1) {
                waitingAtSig = 1;
                this.edgeQueuePcu[eid] += agentPcu;
                this.agentBlockedSec[i] += dtSimSec;
              } else if (nextM - curM < 0.05) {
                this.agentBlockedSec[i] += dtSimSec;
              } else {
                this.agentBlockedSec[i] = 0;
              }
              remRealDt = 0;
              break;
            }
          }

          const remFreeNeeded = Math.max(0, freeDur - edgeElapsed);
          const freeAdvance = remRealDt / mult;

          if (freeAdvance < remFreeNeeded) {
            edgeElapsed += freeAdvance;
            freeConsumed += freeAdvance;
            this.agentBlockedSec[i] = 0;
            remRealDt = 0;
            break;
          }

          // Stop-line gating when crossing a signalized junction (e.g. green saturation cap
          // or entering a second edge in the same step).
          if (
            canGateSignal &&
            cursor + 1 < route.length &&
            eid < nEdges &&
            this.signals.edgeJunctionIdx[eid] >= 0
          ) {
            const aspect = this.signals.edgeSignalState[eid];
            const stopU = Math.max(0.05, 1 - STOP_LINE_SETBACK_M / edgeLenM);
            if (aspect !== SIGNAL_GREEN) {
              const targetElapsed = Math.max(edgeElapsed, freeDur * stopU);
              freeConsumed += Math.max(0, targetElapsed - edgeElapsed);
              edgeElapsed = targetElapsed;
              waitingAtSig = 1;
              this.edgeQueuePcu[eid] += agentPcu;
              this.agentBlockedSec[i] += dtSimSec;
              remRealDt = 0;
              break;
            }
            const budget = this.signals.edgeDischargeBudget[eid];
            if (budget < agentPcu && this.edgeDischargedFirst[eid] !== 0) {
              const targetElapsed = Math.max(edgeElapsed, freeDur * stopU);
              freeConsumed += Math.max(0, targetElapsed - edgeElapsed);
              edgeElapsed = targetElapsed;
              waitingAtSig = 1;
              this.edgeQueuePcu[eid] += agentPcu;
              this.agentBlockedSec[i] += dtSimSec;
              remRealDt = 0;
              break;
            }
            this.signals.edgeDischargeBudget[eid] = Math.max(0, budget - agentPcu);
            this.edgeDischargedFirst[eid] = 1;
          } else if (
            useCarFollowing &&
            this.modeCongests[modeIdx] === 1 &&
            cursor + 1 < route.length &&
            eid < nEdges
          ) {
            const dst = this.dataset.edgeDst[eid];
            if (dst < this.dataset.nNodes && this.nodeInDegree[dst] >= 2) {
              this.nodeBoxCooldownSec[dst] = UNSIGNALIZED_BOX_HEADWAY_SEC;
              this.nodeLastServedEdge[dst] = eid;
            }
          }

          this.agentBlockedSec[i] = 0;
          remRealDt -= remFreeNeeded * mult;
          freeConsumed += remFreeNeeded;
          edgeElapsed = 0;
          cursor += 1;
          if (cursor >= route.length) {
            finished = true;
            break;
          }
        }

        if (finished) {
          this.agentWaitingAtSignal[i] = 0;
          this.agentBlockedSec[i] = 0;
          this.spawnAgent(i, diurnal, params.betaScale, false, congestionEnabled);
          route = this.agentRoutes[i];
          if (!this.agentActive[i] || !route || route.length === 0) {
            this.colors[i * 4 + 3] = 0;
            this.radii[i] = 0;
            continue;
          }
        } else {
          this.agentWaitingAtSignal[i] = waitingAtSig;
          if (waitingAtSig) queuedAgentsAtSignals += 1;
          this.agentEdgeCursor[i] = cursor;
          this.agentEdgeElapsedSec[i] = edgeElapsed;
          this.agentTotalElapsedSec[i] = Math.min(
            this.agentTotalDurSec[i],
            this.agentTotalElapsedSec[i] + freeConsumed
          );
        }
      } else if (this.agentWaitingAtSignal[i]) {
        queuedAgentsAtSignals += 1;
      }

      this.writeAgentPositionAndVisuals(i, params, selectedZoneIdx);

      const m = this.agentMode[i];
      const pax = Math.max(1, this.agentPassengers[i] || 1);
      const activeCursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      const effMult = this.getEffectiveEdgeMult(
        m,
        route[activeCursor],
        congestionEnabled
      );

      activeCount += 1;
      totalTravellers += pax;
      tripMinSum += (this.agentTotalDurSec[i] * effMult) / 60;
      tripKmSum += this.agentTotalDistKm[i];
      if (this.agentOrigZone[i] === this.agentDestZone[i]) intraCount += 1;

      if (this.modeCongests[m]) {
        motoMultSum += effMult;
        motoAgentCount += 1;
      }

      if (m === 0) {
        cWalk += 1;
        tWalk += pax;
      } else if (m === 1) {
        cMoto += 1;
        tMoto += pax;
      } else if (m === 2) {
        cTrike += 1;
        tTrike += pax;
      } else if (m === 3) {
        cCar += 1;
        tCar += pax;
      } else {
        cPuv += 1;
        tPuv += pax;
      }

      const p = this.agentPurpose[i];
      if (p === 0) pHbw += 1;
      else if (p === 1) pHbe += 1;
      else pHbo += 1;

      if (selectedZoneIdx >= 0) {
        if (this.agentOrigZone[i] === selectedZoneIdx) outCount += 1;
        // Purpose mix by where the traveller lives: the home end of the trip, outbound or return.
        const homeZone =
          this.agentOrigRole[i] === ROLE_INDEX.home ? this.agentOrigZone[i] : this.agentDestZone[i];
        if (homeZone === selectedZoneIdx) {
          const pp = this.agentPurpose[i];
          if (pp === 0) selHbw += 1;
          else if (pp === 1) selHbe += 1;
          else selHbo += 1;
        }
        if (this.agentDestZone[i] === selectedZoneIdx) inCount += 1;
      }
    }

    this.prevTotalTravellers = totalTravellers;
    const travelTimeIndex = motoAgentCount > 0 ? motoMultSum / motoAgentCount : 1.0;
    const avgSignalDelaySec = signalsEnabled ? this.computeAvgSignalDelaySec() : 0;

    this.lastStats = {
      activeAgents: activeCount,
      targetAgents,
      totalTravellers,
      phaseLabel: diurnal.phaseLabel,
      modeCounts: {
        walk: cWalk,
        motorcycle: cMoto,
        tricycle: cTrike,
        car: cCar,
        puv: cPuv,
      },
      modeTravellers: {
        walk: tWalk,
        motorcycle: tMoto,
        tricycle: tTrike,
        car: tCar,
        puv: tPuv,
      },
      purposeCounts: {
        hbw: pHbw,
        hbe: pHbe,
        hbo: pHbo,
      },
      avgTripMin: activeCount > 0 ? tripMinSum / activeCount : 0,
      avgTripKm: activeCount > 0 ? tripKmSum / activeCount : 0,
      stepMs: 0,
      spawnsPerStep: 0,
      intraZoneShare: activeCount > 0 ? intraCount / activeCount : 0,
      avgSpeedRatio: 1.0 / Math.max(1.0, travelTimeIndex),
      travelTimeIndex,
      congestedEdgeCount,
      peakVcRatio,
      signalizedJunctionCount: signalsEnabled ? this.signals.getEnabledCount() : 0,
      queuedAgentsAtSignals: signalsEnabled ? queuedAgentsAtSignals : 0,
      avgSignalDelaySec,
      selectedBarangayOutbound: outCount,
      selectedBarangayPurposes: { hbw: selHbw, hbe: selHbe, hbo: selHbo },
      selectedBarangayInbound: inCount,
      loaded: true,
    };

    this.lastStats.stepMs = performance.now() - perfStart;
    this.lastStats.spawnsPerStep = this.spawnCounter - spawnsStart;
    return this.lastStats;
  }

  /**
   * Re-evaluate colors, radii, elevations, and stats without advancing simulation time.
   */
  refreshVisuals(
    params: MobilitySimParams,
    timeHours?: number
  ): MobilitySimStats {
    if (timeHours !== undefined) {
      this.lastDiurnal = this.diurnalFor(timeHours);
    }
    const congestionEnabled = params.congestionEnabled ?? true;
    const targetAgents = Math.max(0, Math.min(MAX_AGENTS, Math.round(params.targetAgents)));
    const desiredActive = Math.max(
      0,
      Math.min(MAX_AGENTS, Math.round(targetAgents * this.lastDiurnal.intensity))
    );

    if (desiredActive > this.activeDrawCount) {
      for (let i = this.activeDrawCount; i < desiredActive; i += 1) {
        this.spawnAgent(i, this.lastDiurnal, params.betaScale, true, congestionEnabled);
      }
    }
    this.activeDrawCount = desiredActive;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (!this.agentActive[i]) {
        this.spawnAgent(i, this.lastDiurnal, params.betaScale, true, congestionEnabled);
      }
    }

    const signalsEnabled = params.signalsEnabled ?? true;
    const signalControlMode = params.signalControlMode ?? 'adaptive';
    this.signals.step(0, signalControlMode, this.edgeQueuePcu, signalsEnabled);
    if (!signalsEnabled) {
      this.agentWaitingAtSignal.fill(0);
      this.edgeQueuePcu.fill(0);
    }
    this.brakeCount = 0;

    const { congestedEdgeCount, peakVcRatio } = this.updateCongestionField(
      0,
      this.lastDiurnal.intensity,
      params
    );

    const selectedZoneIdx = this.resolveZoneIndex(params.selectedBarangayName);

    let activeCount = 0;
    let totalTravellers = 0;
    let tripMinSum = 0;
    let tripKmSum = 0;
    let intraCount = 0;
    let motoMultSum = 0;
    let motoAgentCount = 0;
    let outCount = 0;
    let selHbw = 0;
    let selHbe = 0;
    let selHbo = 0;
    let inCount = 0;
    let cWalk = 0;
    let cMoto = 0;
    let cTrike = 0;
    let cCar = 0;
    let cPuv = 0;
    let tWalk = 0;
    let tMoto = 0;
    let tTrike = 0;
    let tCar = 0;
    let tPuv = 0;
    let pHbw = 0;
    let pHbe = 0;
    let pHbo = 0;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      const route = this.agentRoutes[i];
      if (!this.agentActive[i] || !route || route.length === 0) {
        this.colors[i * 4 + 3] = 0;
        this.radii[i] = 0;
        continue;
      }
      this.writeAgentPositionAndVisuals(i, params, selectedZoneIdx);

      const m = this.agentMode[i];
      const pax = Math.max(1, this.agentPassengers[i] || 1);
      const activeCursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      const effMult = this.getEffectiveEdgeMult(
        m,
        route[activeCursor],
        congestionEnabled
      );

      activeCount += 1;
      totalTravellers += pax;
      tripMinSum += (this.agentTotalDurSec[i] * effMult) / 60;
      tripKmSum += this.agentTotalDistKm[i];
      if (this.agentOrigZone[i] === this.agentDestZone[i]) intraCount += 1;

      if (this.modeCongests[m]) {
        motoMultSum += effMult;
        motoAgentCount += 1;
      }

      if (m === 0) {
        cWalk += 1;
        tWalk += pax;
      } else if (m === 1) {
        cMoto += 1;
        tMoto += pax;
      } else if (m === 2) {
        cTrike += 1;
        tTrike += pax;
      } else if (m === 3) {
        cCar += 1;
        tCar += pax;
      } else {
        cPuv += 1;
        tPuv += pax;
      }

      const p = this.agentPurpose[i];
      if (p === 0) pHbw += 1;
      else if (p === 1) pHbe += 1;
      else pHbo += 1;

      if (selectedZoneIdx >= 0) {
        if (this.agentOrigZone[i] === selectedZoneIdx) outCount += 1;
        // Purpose mix by where the traveller lives: the home end of the trip, outbound or return.
        const homeZone =
          this.agentOrigRole[i] === ROLE_INDEX.home ? this.agentOrigZone[i] : this.agentDestZone[i];
        if (homeZone === selectedZoneIdx) {
          const pp = this.agentPurpose[i];
          if (pp === 0) selHbw += 1;
          else if (pp === 1) selHbe += 1;
          else selHbo += 1;
        }
        if (this.agentDestZone[i] === selectedZoneIdx) inCount += 1;
      }
    }

    this.prevTotalTravellers = totalTravellers;
    const travelTimeIndex = motoAgentCount > 0 ? motoMultSum / motoAgentCount : 1.0;

    this.lastStats = {
      activeAgents: activeCount,
      targetAgents,
      totalTravellers,
      phaseLabel: this.lastDiurnal.phaseLabel,
      modeCounts: {
        walk: cWalk,
        motorcycle: cMoto,
        tricycle: cTrike,
        car: cCar,
        puv: cPuv,
      },
      modeTravellers: {
        walk: tWalk,
        motorcycle: tMoto,
        tricycle: tTrike,
        car: tCar,
        puv: tPuv,
      },
      purposeCounts: {
        hbw: pHbw,
        hbe: pHbe,
        hbo: pHbo,
      },
      avgTripMin: activeCount > 0 ? tripMinSum / activeCount : 0,
      avgTripKm: activeCount > 0 ? tripKmSum / activeCount : 0,
      stepMs: 0,
      spawnsPerStep: 0,
      intraZoneShare: activeCount > 0 ? intraCount / activeCount : 0,
      avgSpeedRatio: 1.0 / Math.max(1.0, travelTimeIndex),
      travelTimeIndex,
      congestedEdgeCount,
      peakVcRatio,
      signalizedJunctionCount: signalsEnabled ? this.signals.getEnabledCount() : 0,
      queuedAgentsAtSignals: signalsEnabled ? this.countQueuedAgents() : 0,
      avgSignalDelaySec: signalsEnabled ? this.computeAvgSignalDelaySec() : 0,
      selectedBarangayOutbound: outCount,
      selectedBarangayPurposes: { hbw: selHbw, hbe: selHbe, hbo: selHbo },
      selectedBarangayInbound: inCount,
      loaded: true,
    };

    return this.lastStats;
  }

  /** Mean Webster uniform signal delay (seconds) across enabled junction approaches. */
  private computeAvgSignalDelaySec(): number {
    let sum = 0;
    let count = 0;
    for (let jIdx = 0; jIdx < this.signals.junctions.length; jIdx += 1) {
      const j = this.signals.junctions[jIdx];
      if (!j.enabled) continue;
      for (let a = 0; a < j.approaches.length; a += 1) {
        const eid = j.approaches[a].edgeId;
        const vc = eid < this.edgeVcRatio.length ? this.edgeVcRatio[eid] : 0;
        sum += this.signals.getAnalyticalDelaySec(eid, vc);
        count += 1;
      }
    }
    return count > 0 ? sum / count : 0;
  }

  private countQueuedAgents(): number {
    let q = 0;
    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (this.agentActive[i] && this.agentWaitingAtSignal[i]) q += 1;
    }
    return q;
  }

  getSignalRenderItems(
    terrainEnabled: boolean,
    terrainExaggeration: number
  ): {
    heads: SignalHeadRenderItem[];
    stopBars: SignalStopBarRenderItem[];
    countdownArcs: SignalCountdownArcRenderItem[];
    junctions: SignalJunctionRenderItem[];
  } {
    return this.signals.getRenderItems(terrainEnabled, terrainExaggeration);
  }

  getSelectedJunctionApproaches(
    junctionId: number,
    terrainEnabled: boolean,
    terrainExaggeration: number
  ): SignalApproachHighlightItem[] {
    return this.signals.getSelectedJunctionApproaches(
      junctionId,
      terrainEnabled,
      terrainExaggeration
    );
  }

  getJunctionSnapshot(junctionId: number): JunctionSnapshot | null {
    return this.signals.getSnapshot(junctionId, this.edgeQueuePcu);
  }

  /** Junction id of the signalised junction at a network node, or null. */
  junctionIdAtNode(node: number): number | null {
    const j = this.signals.junctions.find((x) => x.nodeId === node);
    return j ? j.id : null;
  }

  setJunctionOverride(junctionId: number, patch: JunctionOverride): boolean {
    return this.signals.setOverride(junctionId, patch);
  }

  resetJunctionOverride(junctionId: number): boolean {
    return this.signals.resetOverride(junctionId);
  }

  /**
   * Extract directional right-offset carriageway road links above `minVc` for PathLayer overlay,
   * tagged with smoothed PCU volume, speed ratio, and HCM Level of Service (A-F).
   */
  getCongestedEdges(
    terrainEnabled: boolean,
    terrainExaggeration: number,
    minVc = 0.35,
    maxSegments = 1000
  ): CongestedEdgeSegment[] {
    if (!this.hasCongestionInit) return [];

    const ds = this.dataset;
    const candidates: Array<{ edgeId: number; vc: number }> = [];
    for (let e = 0; e < ds.nEdges; e += 1) {
      const vc = this.edgeVcRatio[e];
      if (vc >= minVc) {
        candidates.push({ edgeId: e, vc });
      }
    }
    if (candidates.length === 0) return [];

    candidates.sort((a, b) => b.vc - a.vc);
    const limit = Math.min(maxSegments, candidates.length);
    const out: CongestedEdgeSegment[] = [];

    for (let k = 0; k < limit; k += 1) {
      const { edgeId, vc } = candidates[k];
      const startPt = ds.geomOffs[edgeId];
      const endPt = ds.geomOffs[edgeId + 1];
      const elevSrc = ds.nodeElev[ds.edgeSrc[edgeId]];
      const elevDst = ds.nodeElev[ds.edgeDst[edgeId]];
      const rawPath: [number, number, number][] = [];

      if (endPt - startPt >= 2) {
        for (let pt = startPt; pt < endPt; pt += 1) {
          const frac = ds.ptCumFrac[pt];
          const z = this.groundAt(pt, elevSrc + (elevDst - elevSrc) * frac, terrainEnabled, terrainExaggeration) + PATH_LIFT_M;
          rawPath.push([ds.geomCoords[pt * 2], ds.geomCoords[pt * 2 + 1], z]);
        }
      } else {
        const z0 = (terrainEnabled ? elevSrc * terrainExaggeration : 0) + PATH_LIFT_M;
        const z1 = (terrainEnabled ? elevDst * terrainExaggeration : 0) + PATH_LIFT_M;
        rawPath.push([ds.nodeLon[ds.edgeSrc[edgeId]], ds.nodeLat[ds.edgeSrc[edgeId]], z0]);
        rawPath.push([ds.nodeLon[ds.edgeDst[edgeId]], ds.nodeLat[ds.edgeDst[edgeId]], z1]);
      }

      if (rawPath.length >= 2) {
        // Offset polyline right by CARRIAGEWAY_OFFSET_M so opposing two-way links don't overlap.
        const path: [number, number, number][] = new Array(rawPath.length);
        const lat0 = rawPath[0][1];
        const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat0 * Math.PI) / 180));
        const mPerDegLat = 110540;
        for (let i = 0; i < rawPath.length; i += 1) {
          const prev = rawPath[Math.max(0, i - 1)];
          const next = rawPath[Math.min(rawPath.length - 1, i + 1)];
          const dxM = (next[0] - prev[0]) * mPerDegLon;
          const dyM = (next[1] - prev[1]) * mPerDegLat;
          const lenM = Math.hypot(dxM, dyM);
          if (lenM > 0.2) {
            const ox = ((dyM / lenM) * CARRIAGEWAY_OFFSET_M) / mPerDegLon;
            const oy = ((-dxM / lenM) * CARRIAGEWAY_OFFSET_M) / mPerDegLat;
            path[i] = [rawPath[i][0] + ox, rawPath[i][1] + oy, rawPath[i][2]];
          } else {
            path[i] = rawPath[i];
          }
        }
        const speedRatio = 1.0 / Math.max(1.0, this.edgeBprMult[edgeId]);
        const los =
          speedRatio >= 0.85
            ? 'A'
            : speedRatio >= 0.7
              ? 'B'
              : speedRatio >= 0.55
                ? 'C'
                : speedRatio >= 0.4
                  ? 'D'
                  : speedRatio >= 0.3
                    ? 'E'
                    : 'F';
        out.push({
          path,
          vc,
          pcu: this.edgePcuSmooth[edgeId],
          speedRatio,
          los,
        });
      }
    }

    return out;
  }

  /**
   * Build detailed traveller telemetry and full 3D route polyline for inspection.
   */
  getAgentInfo(
    agentIndex: number,
    terrainEnabled: boolean,
    terrainExaggeration: number,
    congestionEnabled = true,
    expectedSerial?: number
  ): SelectedAgentInfo | null {
    if (
      agentIndex < 0 ||
      agentIndex >= this.activeDrawCount ||
      !this.agentActive[agentIndex]
    ) {
      return null;
    }
    if (
      expectedSerial !== undefined &&
      this.agentTripSerial[agentIndex] !== expectedSerial
    ) {
      return null;
    }

    const ds = this.dataset;
    const route = this.agentRoutes[agentIndex];
    if (!route || route.length === 0) return null;

    const origZone =
      ds.meta.zones[this.agentOrigZone[agentIndex]]?.name ?? 'Unknown';
    const destZone =
      ds.meta.zones[this.agentDestZone[agentIndex]]?.name ?? 'Unknown';
    const purposeIdx = this.agentPurpose[agentIndex];
    const purpose: MobilityPurposeId = PURPOSE_IDS[purposeIdx] ?? 'hbw';
    const modeIdx = this.agentMode[agentIndex];
    const mode: MobilityModeId = MOBILITY_MODES_ORDER[modeIdx] ?? 'car';

    const distanceKm = this.agentTotalDistKm[agentIndex];
    const totalFreeDurSec = this.agentTotalDurSec[agentIndex];
    const totalElapsedFreeSec = this.agentTotalElapsedSec[agentIndex];

    const activeCursor = Math.min(route.length - 1, this.agentEdgeCursor[agentIndex]);
    const currentEdgeId = route[activeCursor];
    const curMult = this.getEffectiveEdgeMult(
      modeIdx,
      currentEdgeId,
      congestionEnabled
    );

    const freeDurationMin = totalFreeDurSec / 60;
    const freeFlowSpeedKmh =
      freeDurationMin > 0 ? distanceKm / (freeDurationMin / 60) : 0;
    const inLane = this.laneRan && modeIdx !== 0 && this.lane !== null && this.lane.active[agentIndex] === 1;
    const speedKmh = inLane ? this.lane!.v[agentIndex] * 3.6 : freeFlowSpeedKmh / Math.max(1.0, curMult);

    let estRemainingSec = 0;
    const t0Base = modeIdx * ds.nEdges;
    for (let k = activeCursor; k < route.length; k += 1) {
      const eid = route[k];
      const freeEdge = Math.max(0.05, ds.edgeT0Sec[t0Base + eid]);
      const remFree =
        k === activeCursor
          ? Math.max(0, freeEdge - this.agentEdgeElapsedSec[agentIndex])
          : freeEdge;
      estRemainingSec +=
        remFree * this.getEffectiveEdgeMult(modeIdx, eid, congestionEnabled);
    }

    const durationMin = Math.max(freeDurationMin, (totalElapsedFreeSec + estRemainingSec) / 60);
    const progressPct =
      totalFreeDurSec > 0
        ? Math.max(0, Math.min(100, (totalElapsedFreeSec / totalFreeDurSec) * 100))
        : 0;
    const etaMin = Math.max(0, estRemainingSec / 60);

    const passengers = Math.max(1, this.agentPassengers[agentIndex] || 1);
    const pcu = this.modePcu[modeIdx] ?? 0;
    const currentLinkVc = this.modeCongests[modeIdx]
      ? this.edgeVcRatio[currentEdgeId] ?? 0
      : 0;
    const channel: 'carriageway' | 'sidewalk' =
      mode === 'walk' ? 'sidewalk' : 'carriageway';

    const origRefForPath = this.describeBuilding(
      this.agentOrigBldg[agentIndex],
      ROLES[this.agentOrigRole[agentIndex]] ?? 'home'
    );
    const destRefForPath = this.describeBuilding(
      this.agentDestBldg[agentIndex],
      ROLES[this.agentDestRole[agentIndex]] ?? 'other'
    );
    const routePath: [number, number, number][] = [];
    for (let i = 0; i < route.length; i += 1) {
      const edgeId = route[i];
      const startPt = ds.geomOffs[edgeId];
      const endPt = ds.geomOffs[edgeId + 1];
      const elevSrc = ds.nodeElev[ds.edgeSrc[edgeId]];
      const elevDst = ds.nodeElev[ds.edgeDst[edgeId]];

      if (endPt - startPt >= 1) {
        for (let pt = startPt; pt < endPt; pt += 1) {
          const frac = ds.ptCumFrac[pt];
          const z = this.groundAt(pt, elevSrc + (elevDst - elevSrc) * frac, terrainEnabled, terrainExaggeration) + PATH_LIFT_M;
          const lon = ds.geomCoords[pt * 2];
          const lat = ds.geomCoords[pt * 2 + 1];

          const prev = routePath[routePath.length - 1];
          if (
            !prev ||
            Math.abs(prev[0] - lon) > 1e-7 ||
            Math.abs(prev[1] - lat) > 1e-7
          ) {
            routePath.push([lon, lat, z]);
          }
        }
      } else {
        const z = (terrainEnabled ? elevSrc * terrainExaggeration : 0) + PATH_LIFT_M;
        routePath.push([
          ds.nodeLon[ds.edgeSrc[edgeId]],
          ds.nodeLat[ds.edgeSrc[edgeId]],
          z,
        ]);
      }
    }

    if (origRefForPath && routePath.length > 0) {
      routePath.unshift([origRefForPath.lon, origRefForPath.lat, routePath[0][2]]);
    }
    if (destRefForPath && routePath.length > 0) {
      routePath.push([destRefForPath.lon, destRefForPath.lat, routePath[routePath.length - 1][2]]);
    }

    const sampleScale = this.lastSampleScale;
    const elapsedFreeMin = totalElapsedFreeSec / 60;
    const elapsedHours =
      (((this.simHours - this.agentDepartHours[agentIndex]) % 24) + 24) % 24;
    const elapsedMin = Math.max(elapsedFreeMin, elapsedHours * 60);
    const delayMin = Math.max(0, elapsedMin - elapsedFreeMin);
    const distanceTravelledKm = distanceKm * (progressPct / 100);
    const firstEdge = route[0];
    const lastEdge = route[route.length - 1];
    const originNode = ds.edgeSrc[firstEdge];
    const destNode = ds.edgeDst[lastEdge];
    const origRef = origRefForPath;
    const destRef = destRefForPath;

    const pOff = agentIndex * 3;
    return {
      tripSerial: this.agentTripSerial[agentIndex],
      sampleScale,
      representedTravellers: passengers * sampleScale,
      departHours: this.agentDepartHours[agentIndex],
      elapsedMin,
      delayMin,
      distanceTravelledKm,
      distanceRemainingKm: Math.max(0, distanceKm - distanceTravelledKm),
      linkIndex: activeCursor + 1,
      linkCount: route.length,
      originCoords: origRef ? [origRef.lon, origRef.lat] : [ds.nodeLon[originNode], ds.nodeLat[originNode]],
      destCoords: destRef ? [destRef.lon, destRef.lat] : [ds.nodeLon[destNode], ds.nodeLat[destNode]],
      originBuilding: origRef,
      destBuilding: destRef,
      agentId: agentIndex,
      originZone: origZone,
      destZone: destZone,
      purpose,
      purposeLabel: MOBILITY_PURPOSE_LABELS[purpose],
      mode,
      modeLabel: ds.meta.modes[modeIdx]?.name ?? MOBILITY_MODE_LABELS[mode],
      passengers,
      pcu,
      freeFlowSpeedKmh,
      speedKmh,
      currentLinkVc,
      channel,
      distanceKm,
      durationMin,
      progressPct,
      etaMin,
      coordinates: [this.positions[pOff], this.positions[pOff + 1]],
      routePath,
    };
  }

  /** Live 3D position of an agent slot (for follow camera / highlight ring). */
  getAgentPosition(
    agentIndex: number,
    expectedSerial?: number
  ): [number, number, number] | null {
    if (
      agentIndex < 0 ||
      agentIndex >= this.activeDrawCount ||
      !this.agentActive[agentIndex]
    ) {
      return null;
    }
    if (
      expectedSerial !== undefined &&
      this.agentTripSerial[agentIndex] !== expectedSerial
    ) {
      return null;
    }
    const o = agentIndex * 3;
    return [this.positions[o], this.positions[o + 1], this.positions[o + 2]];
  }
}
