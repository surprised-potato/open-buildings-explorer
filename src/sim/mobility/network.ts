/**
 * Mobility simulation, layer 2 of 6: Edge costs: congestion field (BPR), live rerouting, loop-trimmed route assembly.
 * Layers stack by inheritance (state -> network -> demand -> kinematics -> stepping -> MobilitySimulation);
 * shared state is `protected` so every layer sees it while outside code only sees the public API.
 */
import { TreeSolver, buildOutAdjacency } from '../../utils/routeTrees';
import { TurnRepairer } from './turnRepair';
import {
  BAKED_OSM_SIGNAL_DELAY_SEC,
} from '../../utils/junctionSignals';
import {
  type MobilitySimParams,
} from '../../utils/mobilityTypes';
import { mulberry32 } from '../../utils/rng';
import {
  BANNED_EDGE_SEC,
  BPR_ALPHA,
  CONGESTION_SMOOTH_TAU_SEC,
  INVALID_EDGE,
  MAX_BPR_MULT,
  ROUTE_NOISE_SIGMA,
  ROUTE_VARIANTS,
} from './constants';
import { MobilitySimState } from './state';

export abstract class MobilitySimNetwork extends MobilitySimState {
  /** Speed as a share of the desired speed: the vehicle's own in lane mode, else the edge's congestion. */
  protected agentSpeedRatio(slot: number, modeIdx: number, edgeId: number, congestionEnabled: boolean): number {
    if (this.laneRan && modeIdx !== 0 && this.lane && this.lane.active[slot]) {
      const v0 = this.lane.v0[modeIdx * this.dataset.nEdges + edgeId];
      return Math.max(0, Math.min(1, this.lane.v[slot] / Math.max(0.5, v0)));
    }
    return 1.0 / Math.max(1.0, this.getEffectiveEdgeMult(modeIdx, edgeId, congestionEnabled));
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
    return this.avoidBannedTurns(out, profileIdx);
  }

  private turnRepairer: TurnRepairer | null | undefined;

  /** A route with scenario-banned turns re-planned around (walkers ignore turn bans); empty when impossible. */
  private avoidBannedTurns(route: Uint16Array, profileIdx: number): Uint16Array {
    const ds = this.dataset;
    if (!ds.turnBans?.length || profileIdx >= 2) return route;
    if (this.turnRepairer === undefined) {
      this.turnRepairer = new TurnRepairer(ds.nEdges, ds.edgeSrc, ds.edgeDst, ds.nNodes, ds.turnBans);
    }
    const rep = this.turnRepairer;
    if (!rep || !rep.active) return route;
    const block = profileIdx === 0 ? 3 : 2; // car, tricycle (routing profiles)
    const times = ds.edgeT0Sec.subarray(block * ds.nEdges, (block + 1) * ds.nEdges);
    return rep.repair(route, times) ?? new Uint16Array(0);
  }

  /**
   * Effective free-flow travel time for an edge. When dynamic junction signals are enabled,
   * strips the static 20 s delay baked into OSM signal edges by export_trafficsim_network.py
   * so signalized approaches are not double-penalized.
   */
  protected effectiveEdgeFreeDur(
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

  protected getEffectiveEdgeMult(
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

  protected updateCongestionField(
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
   * route around jams. Round-robin over zones and variants: a full cycle takes ROUTE_TREE_CYCLE_SEC simulated seconds.
   */
  protected refreshRoutingTree(): void {
    const ds = this.dataset;
    const { nNodes, nEdges, nZones } = ds;
    if (nZones === 0 || nEdges === 0) return;
    if (!this.dynPrev) {
      this.dynPrev = [];
      for (let v = 0; v < ROUTE_VARIANTS; v += 1) {
        this.dynPrev.push(ds.fromHubPrevEdge.slice(0, nZones * nNodes));
        const noiseRng = mulberry32(0x9e3779b1 ^ (v * 7919 + 1));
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

  getEdgeLengthsKm(): Float32Array {
    return this.dataset.edgeLenKm;
  }

  getRerouteCount(): number {
    return this.reroutedTrees;
  }
}
