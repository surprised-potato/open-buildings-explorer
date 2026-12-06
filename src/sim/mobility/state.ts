/**
 * Mobility simulation, layer 1 of 6: Agent buffers, per-edge state, the constructor, terrain heights and lane-engine plumbing.
 * Layers stack by inheritance (state -> network -> demand -> kinematics -> stepping -> MobilitySimulation);
 * shared state is `protected` so every layer sees it while outside code only sees the public API.
 */
import { TreeSolver } from '../../utils/routeTrees';
import { OdSampler } from '../../demand/odSampler';
import { LaneEngine, type SignalView } from '../lanes/engine';
import { LaneNetwork } from '../lanes/network';
import type { LaneRunner } from '../lanes/runner';
import { spawnLaneWorker } from '../lanes/spawnWorker';
import { WorkerLaneRunner } from '../lanes/workerRunner';
import {
  BAKED_OSM_SIGNAL_DELAY_SEC,
  JunctionSignalController,
} from '../../utils/junctionSignals';
import {
  MOBILITY_MODES_ORDER,
  type MobilityDataset,
  type MobilityDiurnalState,
  type MobilitySimStats,
} from '../../utils/mobilityTypes';
import { getDiurnalState } from '../../utils/mobilityDiurnal';
import { mulberry32 } from '../../utils/rng';
import {
  BANNED_EDGE_SEC,
  CONCURRENT_CITY_PEOPLE_PEAK,
  CONGESTION_TUNING,
  DEFAULT_MODE_PHYSICS,
  MAX_AGENTS,
} from './constants';
import { getPreferredMovementModel, type MovementModel } from './settings';

export abstract class MobilitySimState {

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

  protected brakeCount = 0;

  // Per-agent simulation state
  protected readonly agentActive = new Uint8Array(MAX_AGENTS);

  protected readonly agentOrigZone = new Uint16Array(MAX_AGENTS);

  protected readonly agentDestZone = new Uint16Array(MAX_AGENTS);

  protected readonly agentMode = new Uint8Array(MAX_AGENTS);

  protected readonly agentPurpose = new Uint8Array(MAX_AGENTS);

  protected readonly agentPassengers = new Uint8Array(MAX_AGENTS);

  protected readonly agentEdgeCursor = new Uint16Array(MAX_AGENTS);

  protected readonly agentEdgeElapsedSec = new Float32Array(MAX_AGENTS);

  protected readonly agentTotalElapsedSec = new Float32Array(MAX_AGENTS);

  protected readonly agentTotalDurSec = new Float32Array(MAX_AGENTS);

  protected readonly agentTotalDistKm = new Float32Array(MAX_AGENTS);

  protected readonly agentTripSerial = new Uint32Array(MAX_AGENTS);

  protected readonly agentOrigBldg = new Int32Array(MAX_AGENTS).fill(-1);

  protected readonly agentDestBldg = new Int32Array(MAX_AGENTS).fill(-1);

  /** Role (0 home, 1 work, 2 school, 3 other) the origin / destination building plays on this trip. */
  protected readonly agentOrigRole = new Uint8Array(MAX_AGENTS);

  protected readonly agentDestRole = new Uint8Array(MAX_AGENTS);

  protected readonly spurScratch: Uint16Array;

  protected buildingCdfs: Array<Float64Array | null> | null = null;

  protected readonly agentDepartHours = new Float32Array(MAX_AGENTS);

  protected tripSerialCounter = 0;

  protected simHours = 7.75;

  protected lastSampleScale = 1;

  // Per-building trip tally since the sim started (or resetTripTally): simulated spawns, and the
  // same weighted by how many real trips each sampled agent stands for at spawn time.
  protected tallyOut = new Uint32Array(0);

  protected tallyIn = new Uint32Array(0);

  protected tallyOutScaled = new Float32Array(0);

  protected tallyInScaled = new Float32Array(0);

  protected tallySimSec = 0;

  protected readonly agentRoutes: Array<Uint16Array | null> = new Array(
    MAX_AGENTS
  ).fill(null);

  // Preallocated per-edge congestion & signal queue buffers (zero per-frame allocations)
  protected readonly edgeCritPcu: Float32Array;

  protected readonly edgePcuInstant: Float32Array;

  protected readonly edgePcuSmooth: Float32Array;

  protected readonly edgeVcRatio: Float32Array;

  protected readonly edgeBprMult: Float32Array;

  protected readonly edgeQueuePcu: Float32Array;

  protected readonly edgeDischargedFirst: Uint8Array;

  protected readonly edgeHead: Int32Array;

  protected readonly occupiedEdges: Int32Array;

  protected readonly edgeEntryBlocked: Uint8Array;

  protected readonly edgeEntryBlockedNext: Uint8Array;

  protected readonly nodeInDegree: Uint8Array;

  protected readonly edgeIsMajorApproach: Uint8Array;

  /** Major-road vehicles about to reach each node this step: 0-2 recorded below, 3 = more (treated as a conflict). */
  protected readonly nodeMajorApproaching: Uint8Array;

  /** Up to two approaching major-road movements per node: approach edge and next edge (node * 2 + k). */
  protected readonly nodeMajorEdge: Int32Array;
  protected readonly nodeMajorNext: Int32Array;

  protected readonly nodeBoxCooldownSec: Float32Array;

  protected readonly nodeLastServedEdge: Int32Array;

  /** The exit the last vehicle through each node took (-1 unknown). */
  protected readonly nodeLastServedNext: Int32Array;

  private conflictNet: LaneNetwork | null = null;

  /** Junction geometry for testing whether two movements cross (built on first use). */
  protected junctionGeometry(): LaneNetwork {
    this.conflictNet ??= LaneNetwork.fromDataset(this.dataset);
    return this.conflictNet;
  }

  protected readonly agentNextOnEdge = new Int32Array(MAX_AGENTS).fill(-1);

  protected readonly edgeAgentsScratch = new Int32Array(MAX_AGENTS);

  protected readonly agentPosMScratch = new Float32Array(MAX_AGENTS);

  protected readonly agentMaxDistM = new Float32Array(MAX_AGENTS);

  protected readonly agentBlockedBySig = new Uint8Array(MAX_AGENTS);

  protected readonly agentWaitingAtSignal = new Uint8Array(MAX_AGENTS);

  protected readonly agentBlockedSec = new Float32Array(MAX_AGENTS);

  /** Smoothly steered visual heading per agent (eliminates vertex-crossing wiggle). */
  protected readonly agentVisUx = new Float32Array(MAX_AGENTS);

  protected readonly agentVisUy = new Float32Array(MAX_AGENTS);

  protected readonly agentVisSerial = new Uint32Array(MAX_AGENTS);

  protected lastDtRealSec = 1 / 60;

  protected lastHighSpeedBlend = 0;

  protected hasCongestionInit = false;

  protected prevTotalTravellers = 0;

  // Mode physics tables
  protected readonly modeOccMin = new Uint8Array(5);

  protected readonly modeOccMax = new Uint8Array(5);

  protected readonly modeAvgOcc = new Float32Array(5);

  protected readonly modePcu = new Float32Array(5);

  protected readonly modeCongests = new Uint8Array(5);

  protected readonly modeLaneFilter = new Float32Array(5);

  // Reusable scratch buffers for zero-alloc route assembly & loop trimming
  protected readonly visitedNodePos: Int32Array;

  protected readonly stackNodes: Int32Array;

  protected readonly stackEdges: Int32Array;

  protected readonly trunkScratch: Uint16Array;

  // Lane-level movement (built on first use)
  protected movementModel: MovementModel = getPreferredMovementModel();

  protected lane: LaneRunner | null = null;

  protected laneWorkerWanted = false;

  /** 1 when the lane engine holds this slot's current trip in sync with the cursor arrays. */
  protected readonly laneValid = new Uint8Array(MAX_AGENTS);

  protected laneRan = false;

  protected readonly laneCursor0 = new Int32Array(MAX_AGENTS);

  protected readonly laneElapsed0 = new Float32Array(MAX_AGENTS);

  protected laneSig: SignalView | null = null;

  protected laneCompletionsPerHour = 0;

  /** Mean free-flow duration of trips as they start (s), and actual / free-flow time of completed trips. */
  protected spawnFreeDurEmaSec = 0;

  protected lastAutoTarget = 0;

  /**
   * Slots the swarm is heading for. While the swarm shrinks, travellers in slots at or above it finish their
   * trips and then retire (instead of vanishing mid-trip); activeDrawCount follows down as the top slots empty.
   */
  protected drawTarget = Number.MAX_SAFE_INTEGER;

  // Trips come from the province travel model (src/demand/odSampler.ts)
  protected odSampler: OdSampler | null = null;

  protected gatewayZone = new Int32Array(0);

  protected spawnCounter = 0;

  protected congAccumDtSec = 0;

  protected congStepCounter = 0;

  /** Live motorized hub trees (profile 0), refreshed round-robin on congested times. */
  protected dynPrev: Uint16Array[] | null = null;

  protected routeNoise: Float32Array[] = [];

  protected treeSolver: TreeSolver | null = null;

  protected rerouteWeights: Float32Array | null = null;

  protected nextRerouteZone = 0;

  protected reroutedTrees = 0;
  /** Route trees owed to the refresh cycle (fractional; see ROUTE_TREE_CYCLE_SEC). */
  protected treeRefreshAccum = 0;

  protected lastCongestion = { congestedEdgeCount: 0, peakVcRatio: 0 };

  // Precomputed mode profile lookup & zone name lookup
  protected readonly modeProfileIdx = new Uint8Array(5);

  protected readonly zoneNameToIdx = new Map<string, number>();

  protected activeDrawCount = 0;

  protected lastDiurnal: MobilityDiurnalState = getDiurnalState(7.75);

  protected lastStats: MobilitySimStats;

  /**
   * Ground height (terrain-exaggerated metres) at every road-geometry vertex, taken from the terrain the
   * map actually draws (see updateGroundHeights). NaN = not sampled yet; node elevations are the fallback.
   */
  protected vertZ: Float32Array = new Float32Array(0);

  protected vertZExag = Number.NaN;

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
  protected groundAt(pt: number, fallbackElev: number, terrainEnabled: boolean, exaggeration: number): number {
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
    this.rng = mulberry32(seed);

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
    this.nodeLastServedNext = new Int32Array(nNodes).fill(-1);
    this.nodeMajorEdge = new Int32Array(2 * nNodes);
    this.nodeMajorNext = new Int32Array(2 * nNodes);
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

  protected live = false;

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

  protected ensureLaneEngine(): LaneRunner {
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
  protected homeVehicleWeights: { car: Float32Array; moto: Float32Array } | null = null;

  protected homeVehicleCdfs: Array<Float64Array | null> | null = null;

  /** Travel-model sampler for this dataset (null when demand_od.bin is missing). */
  protected getOdSampler(): OdSampler | null {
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
  protected diurnalFor(timeHours: number): MobilityDiurnalState {
    const d = getDiurnalState(timeHours);
    const s = this.getOdSampler();
    return s ? { ...d, intensity: Math.max(0.02, s.intensity(timeHours)) } : d;
  }

  /**
   * Compute right-hand lateral offset (in metres: east, north) at the start or end of `edgeId`,
   * written into a zero-alloc reusable scratch tuple.
   */
  protected readonly cornerOffScratch = [0, 0];

  protected resolveZoneIndex(name: string | null): number {
    if (!name) return -1;
    const idx = this.zoneNameToIdx.get(name.trim().toLowerCase());
    return idx !== undefined ? idx : -1;
  }
}
