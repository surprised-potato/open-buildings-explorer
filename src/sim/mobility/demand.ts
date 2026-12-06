/**
 * Mobility simulation, layer 3 of 6: Trip demand: building / access-node sampling, spawning travellers, the per-building trip tally.
 * Layers stack by inheritance (state -> network -> demand -> kinematics -> stepping -> MobilitySimulation);
 * shared state is `protected` so every layer sees it while outside code only sees the public API.
 */
import { buildingGersId } from '../../utils/mobilityLoader';
import {
  BUILDING_WEIGHT_SCALE,
  MOBILITY_MODES_ORDER,
  type MobilityBuildingRef,
  type MobilityDiurnalState,
  type MobilityRole,
  type MobilityZoneMeta,
} from '../../utils/mobilityTypes';
import { binarySearchCdf } from '../../utils/sortedSearch';
import {
  AUTO_DELAY_ALLOWANCE,
  AUTO_MIN_AGENTS,
  AUTO_TARGET_TAU_SEC,
  INTRAZONAL_DECAY_KM,
  K_ALTERNATIVES,
  MAX_AGENTS,
  MODEL_PURPOSE_TO_SIM,
  ROLE_INDEX,
  type TripTally,
} from './constants';
import { MobilitySimNetwork } from './network';

export abstract class MobilitySimDemand extends MobilitySimNetwork {
  /**
   * Agents the travel model implies right now: trips starting per hour (every mode, as vehicles; walkers as
   * people) times the mean trip time (free-flow route time of the trips as drawn, times a fixed delay
   * allowance), so each agent is about one real vehicle or walker (Little's law). Bounded by MAX_AGENTS (then
   * each agent stands for more). Congestion beyond the allowance shows up as each agent standing for more
   * vehicles (the lane engine's flow-based scale), not as more agents.
   */
  protected autoTargetAgents(timeHours: number, dtSimSec: number): number {
    const sampler = this.getOdSampler();
    if (!sampler) return 0;
    const free = this.spawnFreeDurEmaSec > 0 ? this.spawnFreeDurEmaSec : 15 * 60;
    // A fixed peak delay allowance, not the live slowdown: sizing the swarm from the simulation's own jams
    // would feed back (slower -> more agents -> slower) until the city locks up.
    const slow = AUTO_DELAY_ALLOWANCE;
    const target = sampler.hourTotals(timeHours).vehicles * ((free * slow) / 3600);
    // Glide toward the new target over simulated time (not per frame): the trip-length average is noisy from
    // frame to frame, and a count that jumped each frame made travellers near the top slots blink on and off.
    const prev = this.lastAutoTarget > 0 ? this.lastAutoTarget : target;
    const next = prev + (target - prev) * (1 - Math.exp(-Math.max(0, dtSimSec) / AUTO_TARGET_TAU_SEC));
    this.lastAutoTarget = next;
    return Math.max(AUTO_MIN_AGENTS, Math.min(MAX_AGENTS, Math.round(next)));
  }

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

  protected sampleHomeBuilding(zoneIdx: number, mode: number): number {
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
  protected getBuildingCdf(zoneIdx: number, roleIdx: number): Float64Array | null {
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
  protected sampleBuilding(zoneIdx: number, role: MobilityRole): number {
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

  protected describeBuilding(index: number, role: MobilityRole): MobilityBuildingRef | null {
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

  protected sampleAccessNode(zone: MobilityZoneMeta, role: MobilityRole): number {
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

  protected tallyTrip(orig: number, dest: number): void {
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

  /** A destination building in the same zone, near the origin building (trips inside one barangay). */
  protected nearbyBuilding(zoneIdx: number, role: MobilityRole, fromBldg: number): number {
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
  protected spawnAgent(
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

  protected seekAgentToTime(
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
   * Real road vehicles each simulated one stands for: the travel model's vehicle trips per hour divided by the
   * simulation's own trip completions per hour. Flow-based, so slower trips (congestion) keep the same flow and
   * the queues build as they would in reality. Starts from the free-flow trip times.
   */
  protected laneVehicleScale(n: number): number {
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
}
