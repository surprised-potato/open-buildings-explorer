import type { MobilityDataset, SignalControlMode } from './mobilityTypes';

/** Encoded signal aspect in hot-loop typed arrays: 0 = green/unsignalized, 1 = amber, 2 = red. */
export const SIGNAL_GREEN = 0;
export const SIGNAL_AMBER = 1;
export const SIGNAL_RED = 2;

export type SignalAspect = 'green' | 'amber' | 'red';
export type JunctionSource = 'osm' | 'inferred';

/** Static delay (seconds) baked into OSM signal approaches by export_trafficsim_network.py. */
export const BAKED_OSM_SIGNAL_DELAY_SEC = 20.0;
const OSM_SNAP_RADIUS_M = 25.0;
const INFERRED_MIN_SPACING_M = 120.0;
const INFERRED_MIN_TOTAL_CAP = 2600;
const INFERRED_MIN_LEG_CAP = 800;
const INFERRED_MAX_JUNCTIONS = 60;
const APPROACH_CLUSTER_DEG = 20.0;
const OPPOSING_PAIR_TOL_DEG = 30.0;
const DEFAULT_CYCLE_SEC = 90;
const DEFAULT_AMBER_SEC = 3;
const DEFAULT_ALL_RED_SEC = 2;
const MIN_GREEN_SEC = 10;
const STOP_LINE_OFFSET_M = 10.0;
const BANNED_EDGE_SEC = 1e6;

export interface JunctionApproach {
  edgeId: number;
  bearingDeg: number;
  capacity: number;
  phaseIdx: number;
  stopLon: number;
  stopLat: number;
  stopElev: number;
}

export interface JunctionPhase {
  index: number;
  approachIndices: number[];
  edgeIds: number[];
  minGreenSec: number;
  maxGreenSec: number;
  fixedGreenSec: number;
  compassLabel: string;
}

export interface JunctionConfig {
  id: number;
  nodeId: number;
  lon: number;
  lat: number;
  elev: number;
  legCount: number;
  source: JunctionSource;
  enabled: boolean;
  cycleSec: number;
  amberSec: number;
  allRedSec: number;
  phases: JunctionPhase[];
  approaches: JunctionApproach[];
}

export interface JunctionOverride {
  enabled?: boolean;
  cycleSec?: number;
  greenSplitsSec?: number[];
}

export interface JunctionPhaseSnapshot {
  index: number;
  compassLabel: string;
  aspect: SignalAspect;
  fixedGreenSec: number;
  minGreenSec: number;
  maxGreenSec: number;
  queuePcu: number;
  edgeCount: number;
}

export interface JunctionSnapshot {
  id: number;
  nodeId: number;
  lon: number;
  lat: number;
  legCount: number;
  source: JunctionSource;
  enabled: boolean;
  hasOverride: boolean;
  controlMode: SignalControlMode;
  cycleSec: number;
  amberSec: number;
  allRedSec: number;
  activePhaseIdx: number;
  activeAspect: SignalAspect;
  phaseRemainingSec: number;
  totalQueuePcu: number;
  phases: JunctionPhaseSnapshot[];
}

export interface SignalHeadRenderItem {
  junctionId: number;
  aspect: SignalAspect;
  position: [number, number, number];
  color: [number, number, number, number];
}

export interface SignalStopBarRenderItem {
  junctionId: number;
  path: [number, number, number][];
  color: [number, number, number, number];
}

export interface SignalCountdownArcRenderItem {
  junctionId: number;
  path: [number, number, number][];
  color: [number, number, number, number];
}

export interface SignalApproachHighlightItem {
  edgeId: number;
  phaseIdx: number;
  path: [number, number, number][];
  color: [number, number, number, number];
}

export interface SignalJunctionRenderItem {
  junctionId: number;
  nodeId: number;
  legCount: number;
  source: JunctionSource;
  enabled: boolean;
  position: [number, number, number];
  queuePcu: number;
}

/** Normalize angle to [0, 360). */
export function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/** Smallest angular difference between two bearings in [0, 180]. */
export function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
  return d > 180 ? 360 - d : d;
}

/** Convert arrival bearing (direction of travel into junction) to compass direction of the leg. */
export function bearingToCompass(arrivalBearingDeg: number): string {
  // Incoming approach from South travels North (0 deg) -> leg is on the South side ("S").
  const legFrom = normalizeDeg(arrivalBearingDeg + 180);
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(legFrom / 45) % 8];
}

/** Compute arrival bearing (0=N, 90=E) and stop-line coordinate ~10 m upstream of dstNode. */
function computeEdgeArrival(
  ds: MobilityDataset,
  edgeId: number
): { bearingDeg: number; stopLon: number; stopLat: number; stopElev: number } {
  const src = ds.edgeSrc[edgeId];
  const dst = ds.edgeDst[edgeId];
  const dstLon = ds.nodeLon[dst];
  const dstLat = ds.nodeLat[dst];
  const dstElev = ds.nodeElev[dst];
  const srcElev = ds.nodeElev[src];
  const cosLat = Math.max(0.2, Math.cos((dstLat * Math.PI) / 180));
  const kx = 111320 * cosLat;
  const ky = 110540;

  let prevLon = ds.nodeLon[src];
  let prevLat = ds.nodeLat[src];
  const startPt = ds.geomOffs[edgeId];
  const endPt = ds.geomOffs[edgeId + 1];
  if (endPt - startPt >= 2) {
    // Walk backward from the end vertex until we have at least 3 m of segment for a clean bearing.
    for (let pt = endPt - 2; pt >= startPt; pt -= 1) {
      const px = ds.geomCoords[pt * 2];
      const py = ds.geomCoords[pt * 2 + 1];
      if (Math.hypot((dstLon - px) * kx, (dstLat - py) * ky) >= 3.0 || pt === startPt) {
        prevLon = px;
        prevLat = py;
        break;
      }
    }
  }

  const dxM = (dstLon - prevLon) * kx;
  const dyM = (dstLat - prevLat) * ky;
  const segLenM = Math.hypot(dxM, dyM);
  const bearingDeg = segLenM > 1e-3 ? normalizeDeg((Math.atan2(dxM, dyM) * 180) / Math.PI) : 0;

  const backM = Math.min(STOP_LINE_OFFSET_M, segLenM * 0.35);
  const ux = segLenM > 1e-3 ? dxM / segLenM : 0;
  const uy = segLenM > 1e-3 ? dyM / segLenM : 0;
  // Offset slightly right-of-center (~1.8 m) so bidirectional stop-lines don't overlap on the map.
  const rightM = 1.8;
  const stopLon = dstLon + (-ux * backM + uy * rightM) / kx;
  const stopLat = dstLat + (-uy * backM - ux * rightM) / ky;
  const stopElev = dstElev + (srcElev - dstElev) * (segLenM > 1e-3 ? Math.min(0.35, backM / segLenM) : 0);

  return { bearingDeg, stopLon, stopLat, stopElev };
}

interface ApproachCluster {
  meanBearingDeg: number;
  maxCapacity: number;
  approachIndices: number[];
}

/** Cluster incoming edges into directional legs (within ±20 deg). */
function clusterIncomingApproaches(approaches: JunctionApproach[]): ApproachCluster[] {
  const sortedIdx = approaches
    .map((_, idx) => idx)
    .sort((a, b) => approaches[b].capacity - approaches[a].capacity);

  const clusters: ApproachCluster[] = [];
  for (const idx of sortedIdx) {
    const app = approaches[idx];
    let matched: ApproachCluster | null = null;
    let bestDiff = APPROACH_CLUSTER_DEG;
    for (const c of clusters) {
      const diff = angleDiffDeg(app.bearingDeg, c.meanBearingDeg);
      if (diff <= bestDiff) {
        bestDiff = diff;
        matched = c;
      }
    }
    if (matched) {
      matched.approachIndices.push(idx);
      if (app.capacity > matched.maxCapacity) matched.maxCapacity = app.capacity;
    } else {
      clusters.push({
        meanBearingDeg: app.bearingDeg,
        maxCapacity: app.capacity,
        approachIndices: [idx],
      });
    }
  }
  return clusters;
}

/**
 * General N-way bearing-paired phasing:
 *  - Pairs opposing directional legs whose bearings differ by 180° ± 30° into shared 2-way phases
 *    (highest combined capacity first).
 *  - Unpaired legs (e.g., T-junction stem, 3-way symmetric Y, 5th+ leg) each get a protected phase.
 *  - Allocates fixed green splits proportionally to phase demand capacity.
 */
export function buildNWayPhases(
  approaches: JunctionApproach[],
  cycleSec = DEFAULT_CYCLE_SEC,
  amberSec = DEFAULT_AMBER_SEC,
  allRedSec = DEFAULT_ALL_RED_SEC
): { phases: JunctionPhase[]; legCount: number } {
  const clusters = clusterIncomingApproaches(approaches);
  const legCount = clusters.length;
  if (legCount === 0) return { phases: [], legCount: 0 };

  // Build candidate opposing pairs (|angleDiff - 180| <= 30 deg).
  const pairCandidates: Array<{ i: number; j: number; score: number }> = [];
  for (let i = 0; i < clusters.length; i += 1) {
    for (let j = i + 1; j < clusters.length; j += 1) {
      const diff = angleDiffDeg(clusters[i].meanBearingDeg, clusters[j].meanBearingDeg);
      const oppErr = Math.abs(180 - diff);
      if (oppErr <= OPPOSING_PAIR_TOL_DEG) {
        // Favor higher capacity and cleaner 180-deg alignment.
        const capScore = clusters[i].maxCapacity + clusters[j].maxCapacity;
        pairCandidates.push({ i, j, score: capScore - oppErr * 10 });
      }
    }
  }
  pairCandidates.sort((a, b) => b.score - a.score);

  const used = new Uint8Array(clusters.length);
  const rawPhases: Array<{ clusterIndices: number[]; capWeight: number }> = [];

  for (const cand of pairCandidates) {
    if (used[cand.i] || used[cand.j]) continue;
    used[cand.i] = 1;
    used[cand.j] = 1;
    rawPhases.push({
      clusterIndices: [cand.i, cand.j],
      capWeight: Math.max(clusters[cand.i].maxCapacity, clusters[cand.j].maxCapacity),
    });
  }

  for (let i = 0; i < clusters.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    rawPhases.push({
      clusterIndices: [i],
      capWeight: clusters[i].maxCapacity,
    });
  }

  const nPhases = rawPhases.length;
  const clearanceTotal = nPhases * (amberSec + allRedSec);
  const effCycle = Math.max(nPhases * MIN_GREEN_SEC, cycleSec - clearanceTotal);
  const totalWeight = rawPhases.reduce((s, p) => s + Math.max(200, p.capWeight), 0);

  const phases: JunctionPhase[] = [];
  let allocated = 0;

  for (let p = 0; p < nPhases; p += 1) {
    const rp = rawPhases[p];
    const appIndices: number[] = [];
    const edgeIds: number[] = [];
    const labels: string[] = [];

    for (const ci of rp.clusterIndices) {
      const cl = clusters[ci];
      labels.push(bearingToCompass(cl.meanBearingDeg));
      for (const ai of cl.approachIndices) {
        appIndices.push(ai);
        edgeIds.push(approaches[ai].edgeId);
        approaches[ai].phaseIdx = p;
      }
    }

    const share = Math.max(200, rp.capWeight) / Math.max(1, totalWeight);
    const rawGreen =
      p === nPhases - 1
        ? Math.max(MIN_GREEN_SEC, Math.round(effCycle - allocated))
        : Math.max(MIN_GREEN_SEC, Math.round(effCycle * share));
    allocated += rawGreen;

    const maxGreenSec = Math.max(MIN_GREEN_SEC + 10, Math.min(75, Math.round(rawGreen * 1.45)));
    phases.push({
      index: p,
      approachIndices: appIndices,
      edgeIds,
      minGreenSec: MIN_GREEN_SEC,
      maxGreenSec,
      fixedGreenSec: rawGreen,
      compassLabel: labels.join(' / '),
    });
  }

  return { phases, legCount };
}

/**
 * Discover hybrid signalized junctions:
 *  1) All OSM highway=traffic_signals snapped within 25 m (with >= 2 incoming approaches).
 *  2) High-capacity N-way (legCount >= 3) arterial intersections with >= 120 m spacing.
 */
export function buildJunctionConfigs(ds: MobilityDataset): {
  junctions: JunctionConfig[];
  osmSignalNodes: Uint8Array;
} {
  const nNodes = ds.nNodes;
  const nEdges = ds.nEdges;
  const osmSignalNodes = new Uint8Array(nNodes);
  if (nNodes === 0 || nEdges === 0) {
    return { junctions: [], osmSignalNodes };
  }

  // Group motorized incoming edges by destination node.
  const carBase = 3 * nEdges;
  const incomingByNode: number[][] = Array.from({ length: nNodes }, () => []);
  for (let e = 0; e < nEdges; e += 1) {
    const carT0 = ds.edgeT0Sec[carBase + e];
    if (!Number.isFinite(carT0) || carT0 >= BANNED_EDGE_SEC) continue;
    const dst = ds.edgeDst[e];
    if (dst < nNodes) incomingByNode[dst].push(e);
  }

  const lat0 = ds.nodeLat.length > 0 ? ds.nodeLat[0] : 10.67;
  const kx = 111320 * Math.max(0.2, Math.cos((lat0 * Math.PI) / 180));
  const ky = 110540;

  const excluded = new Set(ds.signalExclusions ?? []);

  // 1. Snap OSM signals to nearest graph node within 25 m.
  const osmSignals = ds.osmSignals ?? [];
  const osmNodeSet = new Set<number>();
  for (let s = 0; s < osmSignals.length; s += 1) {
    const [sLon, sLat] = osmSignals[s];
    let bestNode = -1;
    let bestDist = OSM_SNAP_RADIUS_M;
    for (let n = 0; n < nNodes; n += 1) {
      const d = Math.hypot((ds.nodeLon[n] - sLon) * kx, (ds.nodeLat[n] - sLat) * ky);
      if (d <= bestDist) {
        bestDist = d;
        bestNode = n;
      }
    }
    if (bestNode >= 0 && !excluded.has(bestNode)) {
      osmSignalNodes[bestNode] = 1;
      osmNodeSet.add(bestNode);
    }
  }

  const junctions: JunctionConfig[] = [];
  const selectedNodes: number[] = [];

  const createConfig = (nodeId: number, source: JunctionSource): JunctionConfig | null => {
    const inEdges = incomingByNode[nodeId];
    if (inEdges.length < 2) return null;
    const approaches: JunctionApproach[] = inEdges.map((edgeId) => {
      const arr = computeEdgeArrival(ds, edgeId);
      const cap =
        ds.edgeCapacity && edgeId < ds.edgeCapacity.length && ds.edgeCapacity[edgeId] > 0
          ? ds.edgeCapacity[edgeId]
          : 1200;
      return {
        edgeId,
        bearingDeg: arr.bearingDeg,
        capacity: cap,
        phaseIdx: 0,
        stopLon: arr.stopLon,
        stopLat: arr.stopLat,
        stopElev: arr.stopElev,
      };
    });
    const { phases, legCount } = buildNWayPhases(
      approaches,
      DEFAULT_CYCLE_SEC,
      DEFAULT_AMBER_SEC,
      DEFAULT_ALL_RED_SEC
    );
    if (phases.length < 2) return null;
    const actualCycle = phases.reduce(
      (sum, ph) => sum + ph.fixedGreenSec + DEFAULT_AMBER_SEC + DEFAULT_ALL_RED_SEC,
      0
    );
    return {
      id: junctions.length,
      nodeId,
      lon: ds.nodeLon[nodeId],
      lat: ds.nodeLat[nodeId],
      elev: ds.nodeElev[nodeId],
      legCount,
      source,
      enabled: true,
      cycleSec: actualCycle,
      amberSec: DEFAULT_AMBER_SEC,
      allRedSec: DEFAULT_ALL_RED_SEC,
      phases,
      approaches,
    };
  };

  // Accept OSM signal nodes first.
  const sortedOsmNodes = Array.from(osmNodeSet).sort((a, b) => a - b);
  for (const nodeId of sortedOsmNodes) {
    const cfg = createConfig(nodeId, 'osm');
    if (cfg) {
      junctions.push(cfg);
      selectedNodes.push(nodeId);
    }
  }

  // 2. Auto-detect high-capacity N-way (legCount >= 3) arterial intersections.
  const candidates: Array<{ nodeId: number; totalCap: number }> = [];
  for (let n = 0; n < nNodes; n += 1) {
    if (osmNodeSet.has(n) || excluded.has(n)) continue;
    const inEdges = incomingByNode[n];
    if (inEdges.length < 3) continue;
    let totalCap = 0;
    let majorLegs = 0;
    for (let k = 0; k < inEdges.length; k += 1) {
      const e = inEdges[k];
      const cap =
        ds.edgeCapacity && e < ds.edgeCapacity.length && ds.edgeCapacity[e] > 0
          ? ds.edgeCapacity[e]
          : 1200;
      totalCap += cap;
      if (cap >= INFERRED_MIN_LEG_CAP) majorLegs += 1;
    }
    if (totalCap >= INFERRED_MIN_TOTAL_CAP && majorLegs >= 2) {
      candidates.push({ nodeId: n, totalCap });
    }
  }
  candidates.sort((a, b) => b.totalCap - a.totalCap || a.nodeId - b.nodeId);

  let inferredCount = 0;
  for (const cand of candidates) {
    if (inferredCount >= INFERRED_MAX_JUNCTIONS) break;
    const n = cand.nodeId;
    const lon = ds.nodeLon[n];
    const lat = ds.nodeLat[n];

    let tooClose = false;
    for (let k = 0; k < selectedNodes.length; k += 1) {
      const other = selectedNodes[k];
      const d = Math.hypot((ds.nodeLon[other] - lon) * kx, (ds.nodeLat[other] - lat) * ky);
      if (d < INFERRED_MIN_SPACING_M) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const cfg = createConfig(n, 'inferred');
    if (cfg && cfg.legCount >= 3) {
      junctions.push(cfg);
      selectedNodes.push(n);
      inferredCount += 1;
    }
  }

  return { junctions, osmSignalNodes };
}

/**
 * Runtime N-way junction signal controller with Fixed-time and Queue-actuated Adaptive timing.
 * Uses preallocated typed arrays for zero-allocation hot-loop queries in MobilitySimulation.
 */
export class JunctionSignalController {
  readonly junctions: JunctionConfig[];
  readonly osmSignalNodes: Uint8Array;

  /** Per-edge signal aspect: 0=green/unsignalized, 1=amber, 2=red. */
  readonly edgeSignalState: Uint8Array;
  /** Per-edge controlling junction index, or -1 if unsignalized. */
  readonly edgeJunctionIdx: Int32Array;
  /** Per-edge green ratio g/C in [0.15, 1.0]. */
  readonly edgeGreenRatio: Float32Array;
  /** Per-edge saturation discharge budget (PCU) remaining in the current step. */
  readonly edgeDischargeBudget: Float32Array;
  /** Per-edge flag: 1 if this edge ends at an OSM signal node (has baked 20 s delay). */
  readonly edgeOsmBaked: Uint8Array;

  // Per-junction live clock state
  private readonly activePhase: Uint8Array;
  private readonly activeAspect: Uint8Array; // 0=green, 1=amber, 2=all-red
  private readonly stateElapsedSec: Float32Array;
  private readonly currentGreenTargetSec: Float32Array;
  private readonly junctionQueuePcu: Float32Array;
  private readonly defaultConfigs: Array<{ enabled: boolean; cycleSec: number; fixedGreens: number[] }>;
  private readonly overrides = new Map<number, JunctionOverride>();
  private lastControlMode: SignalControlMode = 'adaptive';
  private enabledCount = 0;

  private readonly edgeCapacity: Float32Array;
  private readonly dataset: MobilityDataset;

  constructor(dataset: MobilityDataset) {
    this.dataset = dataset;
    const { junctions, osmSignalNodes } = buildJunctionConfigs(dataset);
    this.junctions = junctions;
    this.osmSignalNodes = osmSignalNodes;
    this.edgeCapacity = dataset.edgeCapacity;

    const nEdges = Math.max(1, dataset.nEdges);
    const nJ = junctions.length;

    this.edgeSignalState = new Uint8Array(nEdges); // 0 = green/unsignalized
    this.edgeJunctionIdx = new Int32Array(nEdges).fill(-1);
    this.edgeGreenRatio = new Float32Array(nEdges).fill(1.0);
    this.edgeDischargeBudget = new Float32Array(nEdges).fill(1e9);
    this.edgeOsmBaked = new Uint8Array(nEdges);

    for (let e = 0; e < dataset.nEdges; e += 1) {
      const dst = dataset.edgeDst[e];
      if (dst < osmSignalNodes.length && osmSignalNodes[dst]) {
        this.edgeOsmBaked[e] = 1;
      }
    }

    this.activePhase = new Uint8Array(nJ);
    this.activeAspect = new Uint8Array(nJ);
    this.stateElapsedSec = new Float32Array(nJ);
    this.currentGreenTargetSec = new Float32Array(nJ);
    this.junctionQueuePcu = new Float32Array(nJ);
    this.defaultConfigs = junctions.map((j) => ({
      enabled: j.enabled,
      cycleSec: j.cycleSec,
      fixedGreens: j.phases.map((p) => p.fixedGreenSec),
    }));

    // Initialize deterministic staggered offsets so junctions don't flip in lockstep.
    for (let jIdx = 0; jIdx < nJ; jIdx += 1) {
      const j = junctions[jIdx];
      for (let a = 0; a < j.approaches.length; a += 1) {
        const eid = j.approaches[a].edgeId;
        if (eid < nEdges) {
          this.edgeJunctionIdx[eid] = jIdx;
        }
      }
      const offsetSec = ((j.nodeId * 2654435761) >>> 0) % Math.max(1, Math.round(j.cycleSec));
      this.seekJunctionToOffset(jIdx, offsetSec);
    }

    this.syncAllEdgeStates(1.0);
  }

  /**
   * Carry the running clocks over from the controller of the network before an edit: junctions at the same node
   * with the same number of phases keep their phase, aspect and time in it; the rest start at their offset.
   * Timing overrides are not copied: the caller re-applies the scenario's timings.
   */
  copyClockFrom(other: JunctionSignalController): number {
    const byNode = new Map<number, number>();
    other.junctions.forEach((j, k) => byNode.set(j.nodeId, k));
    let kept = 0;
    this.junctions.forEach((j, jIdx) => {
      const k = byNode.get(j.nodeId);
      if (k === undefined || other.junctions[k].phases.length !== j.phases.length) return;
      this.activePhase[jIdx] = other.activePhase[k];
      this.activeAspect[jIdx] = other.activeAspect[k];
      this.stateElapsedSec[jIdx] = other.stateElapsedSec[k];
      this.currentGreenTargetSec[jIdx] = other.currentGreenTargetSec[k];
      this.junctionQueuePcu[jIdx] = other.junctionQueuePcu[k];
      kept += 1;
    });
    this.lastControlMode = other.lastControlMode;
    this.syncAllEdgeStates(1.0);
    return kept;
  }

  private seekJunctionToOffset(jIdx: number, offsetSec: number): void {
    const j = this.junctions[jIdx];
    let rem = offsetSec;
    for (let p = 0; p < j.phases.length; p += 1) {
      const ph = j.phases[p];
      const g = ph.fixedGreenSec;
      const a = j.amberSec;
      const r = j.allRedSec;
      if (rem < g) {
        this.activePhase[jIdx] = p;
        this.activeAspect[jIdx] = SIGNAL_GREEN;
        this.stateElapsedSec[jIdx] = rem;
        this.currentGreenTargetSec[jIdx] = g;
        return;
      }
      rem -= g;
      if (rem < a) {
        this.activePhase[jIdx] = p;
        this.activeAspect[jIdx] = SIGNAL_AMBER;
        this.stateElapsedSec[jIdx] = rem;
        this.currentGreenTargetSec[jIdx] = g;
        return;
      }
      rem -= a;
      if (rem < r) {
        this.activePhase[jIdx] = p;
        this.activeAspect[jIdx] = SIGNAL_RED;
        this.stateElapsedSec[jIdx] = rem;
        this.currentGreenTargetSec[jIdx] = g;
        return;
      }
      rem -= r;
    }
    this.activePhase[jIdx] = 0;
    this.activeAspect[jIdx] = SIGNAL_GREEN;
    this.stateElapsedSec[jIdx] = 0;
    this.currentGreenTargetSec[jIdx] = j.phases[0]?.fixedGreenSec ?? MIN_GREEN_SEC;
  }

  getEnabledCount(): number {
    return this.enabledCount;
  }

  /** Advance all enabled junction signal clocks by `dtSimSec` and refresh per-edge states/budgets. */
  step(
    dtSimSec: number,
    controlMode: SignalControlMode,
    edgeQueuePcu: Float32Array,
    signalsEnabled: boolean
  ): void {
    this.lastControlMode = controlMode;
    const nJ = this.junctions.length;

    if (!signalsEnabled || nJ === 0) {
      this.edgeSignalState.fill(SIGNAL_GREEN);
      this.edgeGreenRatio.fill(1.0);
      this.edgeDischargeBudget.fill(1e9);
      this.enabledCount = 0;
      return;
    }

    let enabledCount = 0;

    for (let jIdx = 0; jIdx < nJ; jIdx += 1) {
      const j = this.junctions[jIdx];
      if (!j.enabled || j.phases.length < 2) {
        this.junctionQueuePcu[jIdx] = 0;
        continue;
      }
      enabledCount += 1;

      // Sum queued PCU per phase for adaptive control and telemetry.
      let totalQ = 0;
      for (let a = 0; a < j.approaches.length; a += 1) {
        const eid = j.approaches[a].edgeId;
        totalQ += eid < edgeQueuePcu.length ? edgeQueuePcu[eid] : 0;
      }
      this.junctionQueuePcu[jIdx] = totalQ;

      if (dtSimSec > 0) {
        this.advanceJunctionClock(jIdx, dtSimSec, controlMode, edgeQueuePcu);
      }
    }

    this.enabledCount = enabledCount;
    this.syncAllEdgeStates(dtSimSec);
  }

  private phaseQueuePcu(j: JunctionConfig, phaseIdx: number, edgeQueuePcu: Float32Array): number {
    const ph = j.phases[phaseIdx];
    let q = 0;
    for (let i = 0; i < ph.edgeIds.length; i += 1) {
      const eid = ph.edgeIds[i];
      if (eid < edgeQueuePcu.length) q += edgeQueuePcu[eid];
    }
    return q;
  }

  private pickNextPhase(
    j: JunctionConfig,
    curPhase: number,
    controlMode: SignalControlMode,
    edgeQueuePcu: Float32Array
  ): number {
    const nPhases = j.phases.length;
    if (controlMode !== 'adaptive' || nPhases <= 2) {
      return (curPhase + 1) % nPhases;
    }
    // For 3+ phase adaptive junctions, serve the next phase in order that has demand,
    // or fall back to standard round-robin if all approaches are empty.
    for (let offset = 1; offset < nPhases; offset += 1) {
      const cand = (curPhase + offset) % nPhases;
      if (this.phaseQueuePcu(j, cand, edgeQueuePcu) > 0.05) {
        return cand;
      }
    }
    return (curPhase + 1) % nPhases;
  }

  private advanceJunctionClock(
    jIdx: number,
    dtSimSec: number,
    controlMode: SignalControlMode,
    edgeQueuePcu: Float32Array
  ): void {
    const j = this.junctions[jIdx];
    let rem = dtSimSec;
    let guard = 0;

    while (rem > 1e-6 && guard < 16) {
      guard += 1;
      const pIdx = this.activePhase[jIdx];
      const ph = j.phases[pIdx];
      const aspect = this.activeAspect[jIdx];
      const elapsed = this.stateElapsedSec[jIdx];

      if (aspect === SIGNAL_GREEN) {
        let targetGreen = ph.fixedGreenSec;
        if (controlMode === 'adaptive') {
          const curQ = this.phaseQueuePcu(j, pIdx, edgeQueuePcu);
          const otherQ = Math.max(0, this.junctionQueuePcu[jIdx] - curQ);
          if (elapsed >= ph.minGreenSec && curQ <= 0.05 && otherQ > 0.05) {
            // Early gap-out: active queue cleared while another phase is waiting.
            this.activeAspect[jIdx] = SIGNAL_AMBER;
            this.stateElapsedSec[jIdx] = 0;
            continue;
          }
          targetGreen = curQ > 0.05 ? ph.maxGreenSec : ph.fixedGreenSec;
        }
        this.currentGreenTargetSec[jIdx] = targetGreen;

        const left = targetGreen - elapsed;
        if (rem < left) {
          this.stateElapsedSec[jIdx] = elapsed + rem;
          rem = 0;
        } else {
          rem -= Math.max(0, left);
          this.activeAspect[jIdx] = SIGNAL_AMBER;
          this.stateElapsedSec[jIdx] = 0;
        }
      } else if (aspect === SIGNAL_AMBER) {
        const left = j.amberSec - elapsed;
        if (rem < left) {
          this.stateElapsedSec[jIdx] = elapsed + rem;
          rem = 0;
        } else {
          rem -= Math.max(0, left);
          this.activeAspect[jIdx] = SIGNAL_RED;
          this.stateElapsedSec[jIdx] = 0;
        }
      } else {
        // All-red clearance interval
        const left = j.allRedSec - elapsed;
        if (rem < left) {
          this.stateElapsedSec[jIdx] = elapsed + rem;
          rem = 0;
        } else {
          rem -= Math.max(0, left);
          const nextP = this.pickNextPhase(j, pIdx, controlMode, edgeQueuePcu);
          this.activePhase[jIdx] = nextP;
          this.activeAspect[jIdx] = SIGNAL_GREEN;
          this.stateElapsedSec[jIdx] = 0;
          this.currentGreenTargetSec[jIdx] = j.phases[nextP].fixedGreenSec;
        }
      }
    }
  }

  private syncAllEdgeStates(dtSimSec: number): void {
    const dt = Math.max(0.05, dtSimSec);
    const nEdges = this.edgeSignalState.length;

    for (let jIdx = 0; jIdx < this.junctions.length; jIdx += 1) {
      const j = this.junctions[jIdx];
      const activeP = this.activePhase[jIdx];
      const aspect = this.activeAspect[jIdx];
      const cycle = Math.max(10, j.cycleSec);

      for (let a = 0; a < j.approaches.length; a += 1) {
        const app = j.approaches[a];
        const eid = app.edgeId;
        if (eid >= nEdges) continue;

        if (!j.enabled || j.phases.length < 2) {
          this.edgeSignalState[eid] = SIGNAL_GREEN;
          this.edgeGreenRatio[eid] = 1.0;
          this.edgeDischargeBudget[eid] = 1e9;
          continue;
        }

        const ph = j.phases[app.phaseIdx];
        const gRatio = Math.max(0.15, Math.min(0.85, ph.fixedGreenSec / cycle));
        this.edgeGreenRatio[eid] = gRatio;

        if (app.phaseIdx === activeP) {
          this.edgeSignalState[eid] = aspect;
          if (aspect === SIGNAL_GREEN) {
            const capHr =
              this.edgeCapacity && eid < this.edgeCapacity.length && this.edgeCapacity[eid] > 0
                ? this.edgeCapacity[eid]
                : 1200;
            // Saturation flow during green is roughly capacity / gRatio (capped at 2.5x).
            const satFlowHr = capHr * Math.min(2.5, 1 / Math.max(0.35, gRatio));
            this.edgeDischargeBudget[eid] = (satFlowHr / 3600) * dt;
          } else {
            this.edgeDischargeBudget[eid] = 0;
          }
        } else {
          this.edgeSignalState[eid] = SIGNAL_RED;
          this.edgeDischargeBudget[eid] = 0;
        }
      }
    }
  }

  /** Webster uniform delay (seconds) for an approach edge at a given V/C ratio. */
  getAnalyticalDelaySec(edgeId: number, vc: number): number {
    const jIdx = edgeId < this.edgeJunctionIdx.length ? this.edgeJunctionIdx[edgeId] : -1;
    if (jIdx < 0) return 0;
    const j = this.junctions[jIdx];
    if (!j.enabled) return 0;
    const gRatio = this.edgeGreenRatio[edgeId];
    const C = j.cycleSec;
    const x = Math.min(0.95, Math.max(0, vc));
    const num = 0.5 * C * (1 - gRatio) * (1 - gRatio);
    const den = Math.max(0.15, 1 - x * gRatio);
    return Math.min(C, num / den);
  }

  /** Apply live timing or enable/disable override to a specific junction. */
  setOverride(junctionId: number, patch: JunctionOverride): boolean {
    const j = this.junctions[junctionId];
    if (!j) return false;
    const prev = this.overrides.get(junctionId) ?? {};
    const next: JunctionOverride = { ...prev, ...patch };
    this.overrides.set(junctionId, next);

    if (typeof next.enabled === 'boolean') {
      j.enabled = next.enabled;
    }

    const clearanceTotal = j.phases.length * (j.amberSec + j.allRedSec);
    if (next.greenSplitsSec && next.greenSplitsSec.length === j.phases.length) {
      let sumG = 0;
      for (let p = 0; p < j.phases.length; p += 1) {
        const g = Math.max(MIN_GREEN_SEC, Math.min(120, Math.round(next.greenSplitsSec[p])));
        j.phases[p].fixedGreenSec = g;
        j.phases[p].maxGreenSec = Math.max(MIN_GREEN_SEC + 10, Math.min(90, Math.round(g * 1.45)));
        sumG += g;
      }
      j.cycleSec = sumG + clearanceTotal;
    } else if (typeof next.cycleSec === 'number' && Number.isFinite(next.cycleSec)) {
      const targetCycle = Math.max(40, Math.min(180, Math.round(next.cycleSec)));
      const effCycle = Math.max(j.phases.length * MIN_GREEN_SEC, targetCycle - clearanceTotal);
      const oldSum = j.phases.reduce((s, p) => s + p.fixedGreenSec, 0) || 1;
      let acc = 0;
      for (let p = 0; p < j.phases.length; p += 1) {
        const g =
          p === j.phases.length - 1
            ? Math.max(MIN_GREEN_SEC, Math.round(effCycle - acc))
            : Math.max(MIN_GREEN_SEC, Math.round((j.phases[p].fixedGreenSec / oldSum) * effCycle));
        acc += g;
        j.phases[p].fixedGreenSec = g;
        j.phases[p].maxGreenSec = Math.max(MIN_GREEN_SEC + 10, Math.min(90, Math.round(g * 1.45)));
      }
      j.cycleSec = acc + clearanceTotal;
    }

    this.syncAllEdgeStates(1.0);
    return true;
  }

  /** Revert a junction back to its auto-computed default timing & enabled state. */
  resetOverride(junctionId: number): boolean {
    const j = this.junctions[junctionId];
    const def = this.defaultConfigs[junctionId];
    if (!j || !def) return false;
    this.overrides.delete(junctionId);
    j.enabled = def.enabled;
    j.cycleSec = def.cycleSec;
    for (let p = 0; p < j.phases.length; p += 1) {
      const g = def.fixedGreens[p] ?? MIN_GREEN_SEC;
      j.phases[p].fixedGreenSec = g;
      j.phases[p].maxGreenSec = Math.max(MIN_GREEN_SEC + 10, Math.min(75, Math.round(g * 1.45)));
    }
    this.syncAllEdgeStates(1.0);
    return true;
  }

  getSnapshot(junctionId: number, edgeQueuePcu: Float32Array): JunctionSnapshot | null {
    const j = this.junctions[junctionId];
    if (!j) return null;
    const pIdx = this.activePhase[junctionId];
    const aspectCode = this.activeAspect[junctionId];
    const aspectName: SignalAspect =
      aspectCode === SIGNAL_GREEN ? 'green' : aspectCode === SIGNAL_AMBER ? 'amber' : 'red';
    const elapsed = this.stateElapsedSec[junctionId];
    const targetDur =
      aspectCode === SIGNAL_GREEN
        ? this.currentGreenTargetSec[junctionId] || j.phases[pIdx]?.fixedGreenSec || MIN_GREEN_SEC
        : aspectCode === SIGNAL_AMBER
          ? j.amberSec
          : j.allRedSec;

    const phases: JunctionPhaseSnapshot[] = j.phases.map((ph, idx) => {
      let q = 0;
      for (let i = 0; i < ph.edgeIds.length; i += 1) {
        const eid = ph.edgeIds[i];
        if (eid < edgeQueuePcu.length) q += edgeQueuePcu[eid];
      }
      const phAspect: SignalAspect = !j.enabled
        ? 'green'
        : idx === pIdx
          ? aspectName
          : 'red';
      return {
        index: idx,
        compassLabel: ph.compassLabel,
        aspect: phAspect,
        fixedGreenSec: ph.fixedGreenSec,
        minGreenSec: ph.minGreenSec,
        maxGreenSec: ph.maxGreenSec,
        queuePcu: Math.round(q * 10) / 10,
        edgeCount: ph.edgeIds.length,
      };
    });

    return {
      id: j.id,
      nodeId: j.nodeId,
      lon: j.lon,
      lat: j.lat,
      legCount: j.legCount,
      source: j.source,
      enabled: j.enabled,
      hasOverride: this.overrides.has(junctionId),
      controlMode: this.lastControlMode,
      cycleSec: j.cycleSec,
      amberSec: j.amberSec,
      allRedSec: j.allRedSec,
      activePhaseIdx: pIdx,
      activeAspect: j.enabled ? aspectName : 'green',
      phaseRemainingSec: Math.max(0, Math.round((targetDur - elapsed) * 10) / 10),
      totalQueuePcu: Math.round(this.junctionQueuePcu[junctionId] * 10) / 10,
      phases,
    };
  }

  /** Extract live signal heads, oriented stop-bars, countdown arcs & pickable junction centers. */
  getRenderItems(
    terrainEnabled: boolean,
    terrainExaggeration: number,
    liftM = 2.2
  ): {
    heads: SignalHeadRenderItem[];
    stopBars: SignalStopBarRenderItem[];
    countdownArcs: SignalCountdownArcRenderItem[];
    junctions: SignalJunctionRenderItem[];
  } {
    const heads: SignalHeadRenderItem[] = [];
    const stopBars: SignalStopBarRenderItem[] = [];
    const countdownArcs: SignalCountdownArcRenderItem[] = [];
    const junctions: SignalJunctionRenderItem[] = [];

    for (let jIdx = 0; jIdx < this.junctions.length; jIdx += 1) {
      const j = this.junctions[jIdx];
      const zCenter = (terrainEnabled ? j.elev * terrainExaggeration : 0) + liftM;
      junctions.push({
        junctionId: j.id,
        nodeId: j.nodeId,
        legCount: j.legCount,
        source: j.source,
        enabled: j.enabled,
        position: [j.lon, j.lat, zCenter],
        queuePcu: this.junctionQueuePcu[jIdx],
      });

      if (!j.enabled) continue;

      const cosLat = Math.max(0.2, Math.cos((j.lat * Math.PI) / 180));
      const kx = 111320 * cosLat;
      const ky = 110540;

      // Radial phase-countdown arc around the junction center (radius ~9 m).
      const aspectCode = this.activeAspect[jIdx];
      const pIdx = this.activePhase[jIdx];
      const elapsed = this.stateElapsedSec[jIdx];
      const targetDur =
        aspectCode === SIGNAL_GREEN
          ? this.currentGreenTargetSec[jIdx] || j.phases[pIdx]?.fixedGreenSec || MIN_GREEN_SEC
          : aspectCode === SIGNAL_AMBER
            ? j.amberSec
            : j.allRedSec;
      const remFrac = Math.max(0.05, Math.min(1, (targetDur - elapsed) / Math.max(0.5, targetDur)));
      const arcColor: [number, number, number, number] =
        aspectCode === SIGNAL_GREEN
          ? [16, 185, 129, 235]
          : aspectCode === SIGNAL_AMBER
            ? [245, 158, 11, 245]
            : [239, 68, 68, 235];
      const segs = 12;
      const arcRadiusM = 9.0;
      const arcPath: [number, number, number][] = [];
      const sweepRad = remFrac * Math.PI * 2;
      for (let s = 0; s <= segs; s += 1) {
        const theta = (s / segs) * sweepRad;
        arcPath.push([
          j.lon + (Math.sin(theta) * arcRadiusM) / kx,
          j.lat + (Math.cos(theta) * arcRadiusM) / ky,
          zCenter + 0.3,
        ]);
      }
      countdownArcs.push({ junctionId: j.id, path: arcPath, color: arcColor });

      for (let a = 0; a < j.approaches.length; a += 1) {
        const app = j.approaches[a];
        const state = this.edgeSignalState[app.edgeId];
        const color: [number, number, number, number] =
          state === SIGNAL_GREEN
            ? [16, 185, 129, 240]
            : state === SIGNAL_AMBER
              ? [245, 158, 11, 245]
              : [239, 68, 68, 240];
        const zStop = (terrainEnabled ? app.stopElev * terrainExaggeration : 0) + liftM;
        const headAspect: SignalAspect =
          state === SIGNAL_GREEN ? 'green' : state === SIGNAL_AMBER ? 'amber' : 'red';
        heads.push({
          junctionId: j.id,
          aspect: headAspect,
          position: [app.stopLon, app.stopLat, zStop],
          color,
        });

        // Oriented 3.8 m stop-bar perpendicular to the approach bearing.
        const bRad = (app.bearingDeg * Math.PI) / 180;
        const perpX = Math.cos(bRad);
        const perpY = -Math.sin(bRad);
        const halfBarM = 1.9;
        stopBars.push({
          junctionId: j.id,
          path: [
            [
              app.stopLon - (perpX * halfBarM) / kx,
              app.stopLat - (perpY * halfBarM) / ky,
              zStop,
            ],
            [
              app.stopLon + (perpX * halfBarM) / kx,
              app.stopLat + (perpY * halfBarM) / ky,
              zStop,
            ],
          ],
          color,
        });
      }
    }

    return { heads, stopBars, countdownArcs, junctions };
  }

  /** Extract full incoming approach polylines for a selected junction, colored by live phase aspect. */
  getSelectedJunctionApproaches(
    junctionId: number,
    terrainEnabled: boolean,
    terrainExaggeration: number,
    liftM = 1.8
  ): SignalApproachHighlightItem[] {
    const j = this.junctions[junctionId];
    if (!j) return [];
    const ds = this.dataset;
    const out: SignalApproachHighlightItem[] = [];

    for (let a = 0; a < j.approaches.length; a += 1) {
      const app = j.approaches[a];
      const eid = app.edgeId;
      const startPt = ds.geomOffs[eid];
      const endPt = ds.geomOffs[eid + 1];
      const elevSrc = ds.nodeElev[ds.edgeSrc[eid]];
      const elevDst = ds.nodeElev[ds.edgeDst[eid]];
      const path: [number, number, number][] = [];

      if (endPt - startPt >= 2) {
        for (let pt = startPt; pt < endPt; pt += 1) {
          const frac = ds.ptCumFrac[pt];
          const z = (terrainEnabled ? (elevSrc + (elevDst - elevSrc) * frac) * terrainExaggeration : 0) + liftM;
          path.push([ds.geomCoords[pt * 2], ds.geomCoords[pt * 2 + 1], z]);
        }
      } else {
        const z0 = (terrainEnabled ? elevSrc * terrainExaggeration : 0) + liftM;
        const z1 = (terrainEnabled ? elevDst * terrainExaggeration : 0) + liftM;
        path.push([ds.nodeLon[ds.edgeSrc[eid]], ds.nodeLat[ds.edgeSrc[eid]], z0]);
        path.push([ds.nodeLon[ds.edgeDst[eid]], ds.nodeLat[ds.edgeDst[eid]], z1]);
      }

      const state = j.enabled ? this.edgeSignalState[eid] : SIGNAL_GREEN;
      const color: [number, number, number, number] = !j.enabled
        ? [148, 163, 184, 180]
        : state === SIGNAL_GREEN
          ? [16, 185, 129, 230]
          : state === SIGNAL_AMBER
            ? [245, 158, 11, 235]
            : [239, 68, 68, 215];

      if (path.length >= 2) {
        out.push({ edgeId: eid, phaseIdx: app.phaseIdx, path, color });
      }
    }
    return out;
  }
}
