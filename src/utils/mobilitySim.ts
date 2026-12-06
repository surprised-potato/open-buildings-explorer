import {
  type JunctionOverride,
  type JunctionSnapshot,
  type SignalApproachHighlightItem,
  type SignalCountdownArcRenderItem,
  type SignalHeadRenderItem,
  type SignalJunctionRenderItem,
  type SignalStopBarRenderItem,
} from './junctionSignals';
import {
  MOBILITY_MODES_ORDER,
  MOBILITY_MODE_LABELS,
  MOBILITY_PURPOSE_LABELS,
  type CongestedEdgeSegment,
  type MobilityModeId,
  type MobilityPurposeId,
  type MobilityRenderSlice,
  type MobilitySimStats,
  type SelectedAgentInfo,
} from './mobilityTypes';
import {
  CARRIAGEWAY_OFFSET_M,
  PATH_LIFT_M,
  PURPOSE_IDS,
  ROLES,
} from '../sim/mobility/constants';
import { MobilitySimStepping } from '../sim/mobility/stepping';
import { LiveRouter } from '../sim/mobility/liveReroute';
import { storePreferredMovementModel, type MovementModel } from '../sim/mobility/settings';

export { getDiurnalState } from './mobilityDiurnal';
export { aggregateMobilityStats } from './mobilityStats';
export { CONGESTION_TUNING, MAX_AGENTS, type TripTally } from '../sim/mobility/constants';
export {
  getAutoAgentCount,
  getPreferredMovementModel,
  setAutoAgentCount,
  type MovementModel,
} from '../sim/mobility/settings';

/** Set the movement model for the running simulation and any started later. */
export function setPreferredMovementModel(m: MovementModel): void {
  storePreferredMovementModel(m);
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

/** Minimum wall-clock gap between rebuilds of the signal heads, stop bars and countdown arcs. */
const SIGNAL_ITEMS_REFRESH_MS = 120;

/**
 * Agent-based traffic simulation of one LGU on the exported road network. The implementation is layered in
 * src/sim/mobility (state, network, demand, kinematics, stepping); this class adds the read-only queries the
 * map, inspector and reports use (render slices, stats, signals, congested edges, followed traveller).
 */
export class MobilitySimulation extends MobilitySimStepping {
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

  getSignalRenderItems(
    terrainEnabled: boolean,
    terrainExaggeration: number
  ): {
    heads: SignalHeadRenderItem[];
    stopBars: SignalStopBarRenderItem[];
    countdownArcs: SignalCountdownArcRenderItem[];
    junctions: SignalJunctionRenderItem[];
  } {
    // Signal geometry is rebuilt at most ~8 times a second, not every animation frame: the arrays keep their
    // identity in between, so deck.gl skips re-running every accessor and re-uploading the buffers.
    const now = performance.now();
    const c = this.signalItemsCache;
    if (
      c &&
      c.signals === this.signals &&
      c.terrain === terrainEnabled &&
      c.exaggeration === terrainExaggeration &&
      now - c.atMs < SIGNAL_ITEMS_REFRESH_MS
    ) {
      return c.items;
    }
    const items = this.signals.getRenderItems(terrainEnabled, terrainExaggeration);
    this.signalItemsCache = {
      signals: this.signals,
      terrain: terrainEnabled,
      exaggeration: terrainExaggeration,
      atMs: now,
      items,
    };
    return items;
  }

  private signalItemsCache: {
    signals: unknown;
    terrain: boolean;
    exaggeration: number;
    atMs: number;
    items: ReturnType<MobilitySimulation['getSignalRenderItems']>;
  } | null = null;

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

  /** The route of an agent slot and the index of the edge it is on (lane-detail trace). */
  getAgentRouteCursor(agentIndex: number, expectedSerial?: number): { route: Uint16Array; cursor: number } | null {
    if (agentIndex < 0 || agentIndex >= this.activeDrawCount || !this.agentActive[agentIndex]) return null;
    if (expectedSerial !== undefined && this.agentTripSerial[agentIndex] !== expectedSerial) return null;
    const route = this.agentRoutes[agentIndex];
    if (!route || route.length === 0) return null;
    return { route, cursor: Math.min(route.length - 1, this.agentEdgeCursor[agentIndex]) };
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

  // ------------------------------------------------------------------ live network edits

  /** Travellers re-planned after the last network swap, and those who could not be (sent home). */
  lastSwap = { rerouted: 0, dropped: 0, carried: 0 };

  private liveRouter: LiveRouter | null = null;

  private replanAccumSec = 0;

  /** Travellers moved onto a quicker way round since the start (gradual re-routing). */
  private replanned = 0;

  /** The simulated clock (hours). */
  getSimHours(): number {
    return this.simHours;
  }

  getReplannedCount(): number {
    return this.replanned;
  }

  private router(): LiveRouter {
    this.liveRouter ??= new LiveRouter(this.dataset);
    return this.liveRouter;
  }

  /**
   * Take over a running simulation after the network was edited (this one is built on the edited network):
   * every traveller keeps its trip, route, position along its current road and the clock; road load and
   * queues carry over for roads that still exist; signals keep their phase. Edits only append roads, so the
   * old routes stay valid edge ids; travellers whose remaining route is now closed or crosses a banned turn are
   * re-planned from where they are. The lane engine re-places every vehicle on its next step.
   */
  adoptFrom(old: MobilitySimulation): { rerouted: number; dropped: number; carried: number } {
    const agentArrays = [
      'positions', 'tailPositions', 'colors', 'radii', 'widths', 'brakePositions',
      'agentActive', 'agentOrigZone', 'agentDestZone', 'agentMode', 'agentPurpose', 'agentPassengers',
      'agentEdgeCursor', 'agentEdgeElapsedSec', 'agentTotalElapsedSec', 'agentTotalDurSec', 'agentTotalDistKm',
      'agentTripSerial', 'agentOrigBldg', 'agentDestBldg', 'agentOrigRole', 'agentDestRole', 'agentDepartHours',
      'agentBlockedBySig', 'agentWaitingAtSignal', 'agentBlockedSec', 'agentVisUx', 'agentVisUy', 'agentVisSerial',
      'laneCursor0', 'laneElapsed0',
    ] as const;
    const self = this as unknown as Record<string, ArrayLike<number> & { set(a: ArrayLike<number>): void; length: number }>;
    const prev = old as unknown as typeof self;
    for (const k of agentArrays) if (self[k] && prev[k] && self[k].length === prev[k].length) self[k].set(prev[k]);
    for (let i = 0; i < this.agentRoutes.length; i += 1) this.agentRoutes[i] = old.agentRoutes[i];

    // per-road and per-junction state for the roads that still exist (edits only append)
    const nE = Math.min(old.dataset.nEdges, this.dataset.nEdges);
    for (const k of ['edgePcuInstant', 'edgePcuSmooth', 'edgeVcRatio', 'edgeBprMult', 'edgeQueuePcu'] as const) {
      self[k].set((prev[k] as unknown as Float32Array).subarray(0, nE));
    }
    const nN = Math.min(old.dataset.nNodes, this.dataset.nNodes);
    this.nodeBoxCooldownSec.set(old.nodeBoxCooldownSec.subarray(0, nN));
    this.nodeLastServedEdge.set(old.nodeLastServedEdge.subarray(0, nN));
    this.signals.copyClockFrom(old.signals);

    // clock, counters and smoothed figures
    this.brakeCount = old.brakeCount;
    this.tripSerialCounter = old.tripSerialCounter;
    this.simHours = old.simHours;
    this.lastSampleScale = old.lastSampleScale;
    {
      this.tallyOut = old.tallyOut;
      this.tallyIn = old.tallyIn;
      this.tallyOutScaled = old.tallyOutScaled;
      this.tallyInScaled = old.tallyInScaled;
      this.tallySimSec = old.tallySimSec;
    }
    this.buildingCdfs = old.buildingCdfs;
    this.homeVehicleWeights = old.homeVehicleWeights;
    this.homeVehicleCdfs = old.homeVehicleCdfs;
    this.lastDtRealSec = old.lastDtRealSec;
    this.lastHighSpeedBlend = old.lastHighSpeedBlend;
    this.hasCongestionInit = old.hasCongestionInit;
    this.prevTotalTravellers = old.prevTotalTravellers;
    this.movementModel = old.movementModel;
    this.laneCompletionsPerHour = old.laneCompletionsPerHour;
    this.spawnFreeDurEmaSec = old.spawnFreeDurEmaSec;
    this.lastAutoTarget = old.lastAutoTarget;
    this.drawTarget = old.drawTarget;
    this.spawnCounter = old.spawnCounter;
    this.congAccumDtSec = old.congAccumDtSec;
    this.congStepCounter = old.congStepCounter;
    this.activeDrawCount = old.activeDrawCount;
    this.lastDiurnal = old.lastDiurnal;
    this.lastStats = { ...old.lastStats, signalizedJunctionCount: this.signals.getEnabledCount() };
    this.replanned = old.replanned;

    // travellers whose way on is now closed or banned: re-plan from the road they are on
    const r = this.router();
    let rerouted = 0;
    let dropped = 0;
    let carried = 0;
    for (let i = 0; i < this.activeDrawCount; i += 1) {
      const route = this.agentRoutes[i];
      if (!this.agentActive[i] || !route || route.length === 0) continue;
      carried += 1;
      const m = this.agentMode[i];
      const c = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      if (!r.blocked(route, c, m)) continue;
      const path = r.route(route[c], this.dataset.edgeDst[route[route.length - 1]], m);
      if (!path) {
        // no way to the destination any more: the trip ends here and the slot starts a new one
        this.agentActive[i] = 0;
        this.agentRoutes[i] = null;
        dropped += 1;
        continue;
      }
      this.setRouteFrom(i, c, path);
      rerouted += 1;
    }
    this.laneValid.fill(0);
    this.lastSwap = { rerouted, dropped, carried };
    return this.lastSwap;
  }

  /** Replace slot i's route from cursor c on with `path` (which starts with the edge it is on). */
  private setRouteFrom(i: number, c: number, path: number[]): void {
    const route = this.agentRoutes[i]!;
    const next = new Uint16Array(c + path.length);
    next.set(route.subarray(0, c));
    next.set(path, c);
    const ds = this.dataset;
    const m = this.agentMode[i];
    let dur = 0;
    let km = 0;
    for (let k = 0; k < next.length; k += 1) {
      dur += Math.max(0.05, Math.min(3600, ds.edgeT0Sec[m * ds.nEdges + next[k]]));
      km += ds.edgeLenKm[next[k]];
    }
    this.agentRoutes[i] = next;
    this.agentTotalDurSec[i] = Math.max(this.agentTotalElapsedSec[i] + 1, dur);
    this.agentTotalDistKm[i] = km;
    this.laneValid[i] = 0;
  }

  /**
   * Gradual re-routing: about `sharePerMin` of the road travellers per simulated minute look for a quicker way
   * with the current congestion and take it when it saves at least 10 %. New trips already use the new
   * network's routes; this lets travellers who started before an edit react to it.
   */
  protected replanSome(dtSimSec: number, sharePerMin = 0.02, maxPerCall = 24): number {
    this.replanAccumSec += dtSimSec;
    const n = this.activeDrawCount;
    let budget = Math.min(maxPerCall, Math.floor((this.replanAccumSec / 60) * sharePerMin * n));
    if (budget <= 0) return 0;
    this.replanAccumSec = 0;
    const r = this.router();
    const ds = this.dataset;
    const mult = (e: number) => Math.max(1, this.edgeBprMult[e] || 1);
    let done = 0;
    for (let tries = 0; budget > 0 && tries < budget * 4; tries += 1) {
      const i = Math.floor(this.rng() * n);
      const route = this.agentRoutes[i];
      const m = this.agentMode[i];
      if (!this.agentActive[i] || !route || m === 0) continue;
      const c = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      if (route.length - c < 4) continue;
      budget -= 1;
      let now = 0;
      for (let k = c; k < route.length; k += 1) now += Math.max(0.05, ds.edgeT0Sec[m * ds.nEdges + route[k]]) * mult(route[k]);
      const path = r.route(route[c], ds.edgeDst[route[route.length - 1]], m, mult, 20000);
      if (!path) continue;
      let alt = 0;
      for (const e of path) alt += Math.max(0.05, ds.edgeT0Sec[m * ds.nEdges + e]) * mult(e);
      if (alt < 0.9 * now) {
        this.setRouteFrom(i, c, path);
        done += 1;
      }
    }
    this.replanned += done;
    return done;
  }

  step(dtRealSec: number, simSpeed: number, timeHours: number, params: Parameters<MobilitySimStepping['step']>[3]): MobilitySimStats {
    const stats = super.step(dtRealSec, simSpeed, timeHours, params);
    if (this.live) this.replanSome(Math.max(0, dtRealSec) * Math.max(0, simSpeed));
    return stats;
  }
}
