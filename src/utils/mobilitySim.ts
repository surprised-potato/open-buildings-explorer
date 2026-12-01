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
}
