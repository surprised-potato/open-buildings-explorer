/**
 * Mobility simulation, layer 4 of 6: Placing travellers on the road: positions, headings, lane offsets, render buffers, signal queues.
 * Layers stack by inheritance (state -> network -> demand -> kinematics -> stepping -> MobilitySimulation);
 * shared state is `protected` so every layer sees it while outside code only sees the public API.
 */
import {
  MOBILITY_MODES_ORDER,
  MOBILITY_MODE_COLORS,
  type MobilitySimParams,
} from '../../utils/mobilityTypes';
import { smoothstep } from '../../utils/mobilityDiurnal';
import { binarySearchCumFrac } from '../../utils/sortedSearch';
import {
  CARRIAGEWAY_OFFSET_M,
  MAX_AGENTS,
  MODE_BASE_RADIUS,
  MODE_LENGTH_M,
  MODE_WIDTH_M,
  PARTICLE_LIFT_M,
  SIDEWALK_MARGIN_M,
  SIDEWALK_MIN_OFFSET_M,
  SIDEWALK_OFFSET_M,
} from './constants';
import { MobilitySimDemand } from './demand';

export abstract class MobilitySimKinematics extends MobilitySimDemand {
  /**
   * How far right of an edge's drawn line walkers keep: just outside the kerb. A two-way road's line is its
   * centre and the carriageway of this direction is `widthM` wide to the right of it; a one-way road's line is
   * the middle of its carriageway, so the kerb is half a width out. Wide roads push the footway out and
   * narrow ones pull it in.
   */
  protected sidewalkOffsetM(edgeId: number): number {
    const net = this.junctionGeometry();
    if (edgeId < 0 || edgeId >= net.widthM.length) return SIDEWALK_OFFSET_M;
    const w = net.widthM[edgeId];
    const kerb = net.oneWay[edgeId] ? 0.5 * w : w;
    return Math.max(SIDEWALK_MIN_OFFSET_M, kerb + SIDEWALK_MARGIN_M);
  }

  /** Put slot i's current trip into the lane engine at its present cursor and progress. */
  protected placeInLane(i: number, signalsEnabled: boolean): void {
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
    // a new trip queues for room at the start of its first edge; a vehicle already under way is put back as it was
    eng.place(i, m, route, c, u * eng.net.lenM[e], vStart, atStart);
    this.laneValid[i] = 1;
  }

  /** Copy the engine's position of slot i back into the cursor / elapsed arrays the rest of the sim reads. */
  protected syncFromLane(i: number, signalsEnabled: boolean): void {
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

  protected computeEdgeEndRightOffsetM(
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

  protected writeAgentPositionAndVisuals(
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
    const lateralOffsetM = modeIdx === 0 ? this.sidewalkOffsetM(edgeId) : inLane ? this.lane!.offsetFromLine(slot) : CARRIAGEWAY_OFFSET_M;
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
          this.computeEdgeEndRightOffsetM(nextEid, false, modeIdx === 0 ? this.sidewalkOffsetM(nextEid) : lateralOffsetM, mPerDegLon, mPerDegLat);
          const midEast = 0.5 * (offEastM + this.cornerOffScratch[0]);
          const midNorth = 0.5 * (offNorthM + this.cornerOffScratch[1]);
          const t = smoothstep(1 - distToEndM / cornerZoneM);
          offEastM = offEastM + (midEast - offEastM) * t;
          offNorthM = offNorthM + (midNorth - offNorthM) * t;
        }
      } else if (distFromStartM < cornerZoneM && cursor > 0) {
        const prevEid = route[cursor - 1];
        if (prevEid < ds.nEdges) {
          this.computeEdgeEndRightOffsetM(prevEid, true, modeIdx === 0 ? this.sidewalkOffsetM(prevEid) : lateralOffsetM, mPerDegLon, mPerDegLat);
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

  /** Mean Webster uniform signal delay (seconds) across enabled junction approaches. */
  protected computeAvgSignalDelaySec(): number {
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

  protected countQueuedAgents(): number {
    let q = 0;
    for (let i = 0; i < this.activeDrawCount; i += 1) {
      if (this.agentActive[i] && this.agentWaitingAtSignal[i]) q += 1;
    }
    return q;
  }
}
