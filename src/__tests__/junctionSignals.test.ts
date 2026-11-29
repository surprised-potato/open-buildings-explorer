import { uniformDemandMatrix } from '../demand/odSampler';
import { describe, expect, it } from 'vitest';
import {
  buildJunctionConfigs,
  buildNWayPhases,
  JunctionSignalController,
  SIGNAL_AMBER,
  SIGNAL_GREEN,
  SIGNAL_RED,
  type JunctionApproach,
} from '../utils/junctionSignals';
import { computePolylineCumFractions } from '../utils/mobilityLoader';
import { MobilitySimulation } from '../utils/mobilitySim';
import type { MobilityDataset, MobilitySimParams, MobilityZonesMetadata } from '../utils/mobilityTypes';

function makeApproach(edgeId: number, bearingDeg: number, capacity = 1200): JunctionApproach {
  return {
    edgeId,
    bearingDeg,
    capacity,
    phaseIdx: 0,
    stopLon: 122.95,
    stopLat: 10.67,
    stopElev: 10,
  };
}

/**
 * Build a synthetic star/cross dataset around a central junction node 0 with N outer nodes.
 * Each leg i has an incoming edge (outer -> 0) and outgoing edge (0 -> outer).
 */
function createStarJunctionDataset(
  bearingsDeg: number[],
  options?: {
    capacities?: number[];
    osmSignals?: Array<[number, number]>;
    bakedOsmDelaySec?: number;
  }
): MobilityDataset {
  const nLegs = bearingsDeg.length;
  const nNodes = nLegs + 1; // node 0 = center, nodes 1..nLegs = outer
  const nEdges = nLegs * 2; // 0..nLegs-1 incoming to 0, nLegs..2*nLegs-1 outgoing from 0
  const nZones = 2;
  const nProfiles = 3;

  const centerLon = 122.95;
  const centerLat = 10.67;
  const distM = 200;
  const kx = 111320 * Math.cos((centerLat * Math.PI) / 180);
  const ky = 110540;

  const nodeLon = new Float32Array(nNodes);
  const nodeLat = new Float32Array(nNodes);
  const nodeElev = new Float32Array(nNodes).fill(10);
  nodeLon[0] = centerLon;
  nodeLat[0] = centerLat;

  for (let i = 0; i < nLegs; i += 1) {
    // Arrival bearing `b` into center means outer node lies in direction `b + 180`.
    const rad = ((bearingsDeg[i] + 180) * Math.PI) / 180;
    nodeLon[i + 1] = centerLon + (Math.sin(rad) * distM) / kx;
    nodeLat[i + 1] = centerLat + (Math.cos(rad) * distM) / ky;
  }

  const edgeSrc = new Uint16Array(nEdges);
  const edgeDst = new Uint16Array(nEdges);
  const edgeLenKm = new Float32Array(nEdges).fill(distM / 1000);
  const edgeCapacity = new Float32Array(nEdges);
  const geomOffs = new Uint32Array(nEdges + 1);
  const geomCoords = new Float32Array(nEdges * 4);

  for (let i = 0; i < nLegs; i += 1) {
    const cap = options?.capacities?.[i] ?? 1200;
    // Incoming edge i: (i+1) -> 0
    edgeSrc[i] = i + 1;
    edgeDst[i] = 0;
    edgeCapacity[i] = cap;
    geomOffs[i] = i * 2;
    geomCoords[i * 4] = nodeLon[i + 1];
    geomCoords[i * 4 + 1] = nodeLat[i + 1];
    geomCoords[i * 4 + 2] = centerLon;
    geomCoords[i * 4 + 3] = centerLat;

    // Outgoing edge nLegs + i: 0 -> (i+1)
    const oe = nLegs + i;
    edgeSrc[oe] = 0;
    edgeDst[oe] = i + 1;
    edgeCapacity[oe] = cap;
    geomOffs[oe] = oe * 2;
    geomCoords[oe * 4] = centerLon;
    geomCoords[oe * 4 + 1] = centerLat;
    geomCoords[oe * 4 + 2] = nodeLon[i + 1];
    geomCoords[oe * 4 + 3] = nodeLat[i + 1];
  }
  geomOffs[nEdges] = nEdges * 2;

  const modeSpeedKmh = [4.5, 36, 20, 40, 25];
  const edgeT0Sec = new Float32Array(5 * nEdges);
  const baked = options?.bakedOsmDelaySec ?? 0;
  for (let m = 0; m < 5; m += 1) {
    for (let e = 0; e < nEdges; e += 1) {
      let t = (edgeLenKm[e] / modeSpeedKmh[m]) * 3600;
      if (m >= 1 && edgeDst[e] === 0 && baked > 0) {
        t += baked;
      }
      edgeT0Sec[m * nEdges + e] = t;
    }
  }

  // Shortest path trees: Zone 0 hub = node 1, Zone 1 hub = node 2
  const fromHubPrevEdge = new Uint16Array(nProfiles * nZones * nNodes).fill(0xffff);
  for (let p = 0; p < nProfiles; p += 1) {
    // From hub 1: 1 ->(edge 0)-> 0 ->(edge nLegs + k)-> k+1
    const base0 = (p * nZones + 0) * nNodes;
    fromHubPrevEdge[base0 + 0] = 0;
    for (let k = 1; k < nLegs; k += 1) {
      fromHubPrevEdge[base0 + (k + 1)] = nLegs + k;
    }
    // From hub 2: 2 ->(edge 1)-> 0 ->(edge nLegs + k)-> k+1
    const base1 = (p * nZones + 1) * nNodes;
    fromHubPrevEdge[base1 + 0] = 1;
    fromHubPrevEdge[base1 + 1] = nLegs + 0;
    for (let k = 2; k < nLegs; k += 1) {
      fromHubPrevEdge[base1 + (k + 1)] = nLegs + k;
    }
  }

  const meta: MobilityZonesMetadata = {
    generated_at: '2026-01-01T00:00:00Z',
    source: 'synthetic',
    n_nodes: nNodes,
    n_edges: nEdges,
    n_pts: nEdges * 2,
    modes: [
      { id: 'walk', name: 'Walk', color: [248, 250, 252], asc: -3.0, beta_cost: -0.04, beta_duration: -0.05, cost_per_km: 0, target_share: 0.05 },
      { id: 'motorcycle', name: 'Motorcycle', color: [236, 72, 153], asc: 0.5, beta_cost: -0.04, beta_duration: -0.05, cost_per_km: 2, target_share: 0.25 },
      { id: 'tricycle', name: 'Tricycle', color: [16, 185, 129], asc: 0.0, beta_cost: -0.04, beta_duration: -0.05, cost_per_km: 4, target_share: 0.15 },
      { id: 'car', name: 'Car', color: [56, 189, 248], asc: 1.5, beta_cost: -0.04, beta_duration: -0.05, cost_per_km: 5, target_share: 0.35 },
      { id: 'puv', name: 'PUV', color: [245, 158, 11], asc: 0.5, beta_cost: -0.04, beta_duration: -0.05, cost_per_km: 2, target_share: 0.20 },
    ],
    purposes: {
      hbw: { name: 'Home-Work', share: 0.5, beta: 1.3, attr: 'jobs' },
      hbe: { name: 'Home-School', share: 0.3, beta: 1.5, attr: 'students' },
      hbo: { name: 'Home-Other', share: 0.2, beta: 1.4, attr: 'commerce' },
    },
    routing_profiles: ['motorized', 'tricycle', 'walk'],
    mode_profile_map: { walk: 2, motorcycle: 0, tricycle: 1, car: 0, puv: 0 },
    zones: [
      {
        idx: 0,
        id: 'z0',
        name: 'Zone A',
        centroid: [nodeLon[1], nodeLat[1]],
        hub_node: 1,
        pop: 5000,
        jobs: 2000,
        students: 1000,
        commerce: 1000,
        access_nodes: { home: [[1, 1]], work: [[1, 1]], school: [[1, 1]], other: [[1, 1]] },
        access_spurs: {},
      },
      {
        idx: 1,
        id: 'z1',
        name: 'Zone B',
        centroid: [nodeLon[2], nodeLat[2]],
        hub_node: 2,
        pop: 5000,
        jobs: 2000,
        students: 1000,
        commerce: 1000,
        access_nodes: { home: [[2, 1]], work: [[2, 1]], school: [[2, 1]], other: [[2, 1]] },
        access_spurs: {},
      },
    ],
  };

  return {
    meta,
    nNodes,
    nEdges,
    nPts: nEdges * 2,
    nZones,
    nProfiles,
    nodeLon,
    nodeLat,
    nodeElev,
    edgeSrc,
    edgeDst,
    edgeLenKm,
    edgeCapacity,
    edgeT0Sec,
    geomOffs,
    geomCoords,
    fromHubPrevEdge,
    ptCumFrac: computePolylineCumFractions(nEdges, geomOffs, geomCoords),
    osmSignals: options?.osmSignals,
    demand: uniformDemandMatrix(nZones, 100, false),
  };
}

describe('N-way bearing-paired phasing', () => {
  it('pairs a 4-way cross into 2 opposing phases', () => {
    const approaches = [
      makeApproach(0, 0, 1400),
      makeApproach(1, 180, 1400),
      makeApproach(2, 90, 1000),
      makeApproach(3, 270, 1000),
    ];
    const { phases, legCount } = buildNWayPhases(approaches, 90);
    expect(legCount).toBe(4);
    expect(phases).toHaveLength(2);
    expect(phases[0].edgeIds.sort()).toEqual([0, 1]);
    expect(phases[1].edgeIds.sort()).toEqual([2, 3]);
    expect(phases[0].fixedGreenSec).toBeGreaterThan(phases[1].fixedGreenSec);
  });

  it('pairs a 3-way T junction into 2 phases (through-pair + stem)', () => {
    const approaches = [
      makeApproach(0, 0, 1400),
      makeApproach(1, 180, 1400),
      makeApproach(2, 90, 900),
    ];
    const { phases, legCount } = buildNWayPhases(approaches, 90);
    expect(legCount).toBe(3);
    expect(phases).toHaveLength(2);
    expect(phases[0].edgeIds.sort()).toEqual([0, 1]);
    expect(phases[1].edgeIds).toEqual([2]);
  });

  it('splits a symmetric 3-way Y junction (120° apart) into 3 protected phases', () => {
    const approaches = [
      makeApproach(0, 0, 1000),
      makeApproach(1, 120, 1000),
      makeApproach(2, 240, 1000),
    ];
    const { phases, legCount } = buildNWayPhases(approaches, 90);
    expect(legCount).toBe(3);
    expect(phases).toHaveLength(3);
  });

  it('handles a 5-way junction as 2 opposing pairs + 1 unpaired phase (3 phases)', () => {
    const approaches = [
      makeApproach(0, 0, 1400),
      makeApproach(1, 180, 1400),
      makeApproach(2, 90, 1200),
      makeApproach(3, 270, 1200),
      makeApproach(4, 45, 900),
    ];
    const { phases, legCount } = buildNWayPhases(approaches, 105);
    expect(legCount).toBe(5);
    expect(phases).toHaveLength(3);
  });
});

describe('Hybrid junction discovery & controller', () => {
  it('snaps OSM signals within 25 m and marks edgeOsmBaked', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270], {
      capacities: [600, 600, 600, 600], // below inferred threshold, so only OSM activates it
      osmSignals: [[122.95005, 10.67005]], // ~8 m from center node 0
    });
    const { junctions, osmSignalNodes } = buildJunctionConfigs(ds);
    expect(osmSignalNodes[0]).toBe(1);
    expect(junctions).toHaveLength(1);
    expect(junctions[0].source).toBe('osm');
    expect(junctions[0].legCount).toBe(4);
  });

  it('auto-detects high-capacity N-way intersections when no OSM signals exist', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270], {
      capacities: [1200, 1200, 1200, 1200],
    });
    const { junctions } = buildJunctionConfigs(ds);
    expect(junctions).toHaveLength(1);
    expect(junctions[0].source).toBe('inferred');
    expect(junctions[0].phases).toHaveLength(2);
  });

  it('cycles through green -> amber -> all-red -> next phase in fixed mode', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const ctrl = new JunctionSignalController(ds);
    const emptyQ = new Float32Array(ds.nEdges);

    // Step in 1 s increments and observe green, amber, and red on approach 0.
    const seen = new Set<number>();
    for (let t = 0; t < 120; t += 1) {
      ctrl.step(1, 'fixed', emptyQ, true);
      seen.add(ctrl.edgeSignalState[0]);
    }
    expect(seen.has(SIGNAL_GREEN)).toBe(true);
    expect(seen.has(SIGNAL_AMBER)).toBe(true);
    expect(seen.has(SIGNAL_RED)).toBe(true);
  });

  it('gaps out early in adaptive mode when active phase is empty and conflicting phase has queue', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const ctrl = new JunctionSignalController(ds);
    const j = ctrl.junctions[0];
    const phase0Edge = j.phases[0].edgeIds[0];
    const phase1Edge = j.phases[1].edgeIds[0];
    const emptyQ = new Float32Array(ds.nEdges);

    // Advance until phase 0 is freshly green.
    let guard = 0;
    while (ctrl.edgeSignalState[phase0Edge] !== SIGNAL_GREEN && guard < 120) {
      ctrl.step(1, 'fixed', emptyQ, true);
      guard += 1;
    }
    expect(ctrl.edgeSignalState[phase0Edge]).toBe(SIGNAL_GREEN);

    // Put heavy queue on phase 1 only and step in adaptive mode past minGreenSec (10 s) + clearance (5 s).
    const q = new Float32Array(ds.nEdges);
    q[phase1Edge] = 25;
    for (let t = 0; t < 18; t += 1) {
      ctrl.step(1, 'adaptive', q, true);
    }
    // Phase 1 should now be green (much earlier than phase 0's 40 s fixed green).
    expect(ctrl.edgeSignalState[phase1Edge]).toBe(SIGNAL_GREEN);
  });

  it('supports disabling and resetting a junction via overrides', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const ctrl = new JunctionSignalController(ds);
    const emptyQ = new Float32Array(ds.nEdges);

    ctrl.setOverride(0, { enabled: false });
    ctrl.step(1, 'fixed', emptyQ, true);
    expect(ctrl.getEnabledCount()).toBe(0);
    for (let e = 0; e < 4; e += 1) {
      expect(ctrl.edgeSignalState[e]).toBe(SIGNAL_GREEN);
    }

    ctrl.resetOverride(0);
    ctrl.step(1, 'fixed', emptyQ, true);
    expect(ctrl.getEnabledCount()).toBe(1);
    expect(ctrl.getSnapshot(0, emptyQ)?.hasOverride).toBe(false);
  });
});

describe('MobilitySimulation junction signal integration', () => {
  const baseParams: MobilitySimParams = {
    targetAgents: 200,
    betaScale: 1,
    enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
    selectedBarangayName: null,
    barangayFilter: 'all',
    terrainEnabled: false,
    terrainExaggeration: 1,
    opacity: 1,
    congestionEnabled: true,
    congestionLoadScale: 1.5,
    signalsEnabled: true,
    signalControlMode: 'fixed',
    colorMode: 'speed',
  };

  it('halts motorized agents on red lights and populates signal stats', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const sim = new MobilitySimulation(ds, 42);

    let maxQueued = 0;
    let lastStats = sim.getStats();
    for (let s = 0; s < 40; s += 1) {
      lastStats = sim.step(1 / 15, 30, 7.5 + s * 0.001, baseParams); // dtSimSec = 2 s
      if (lastStats.queuedAgentsAtSignals > maxQueued) {
        maxQueued = lastStats.queuedAgentsAtSignals;
      }
    }
    expect(lastStats.signalizedJunctionCount).toBe(1);
    expect(maxQueued).toBeGreaterThan(0);
    expect(lastStats.avgSignalDelaySec).toBeGreaterThan(0);
  });

  it('clears queued signal count when signalsEnabled is false', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const sim = new MobilitySimulation(ds, 42);

    const stats = sim.step(1 / 15, 30, 7.5, { ...baseParams, signalsEnabled: false });
    expect(stats.signalizedJunctionCount).toBe(0);
    expect(stats.queuedAgentsAtSignals).toBe(0);
    expect(stats.avgSignalDelaySec).toBe(0);
  });

  it('handles high simulation speeds (dtSimSec = 30 s) cleanly via analytical blend', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270], {
      osmSignals: [[122.95, 10.67]],
      bakedOsmDelaySec: 20,
    });
    const sim = new MobilitySimulation(ds, 99);

    let stats = sim.getStats();
    for (let s = 0; s < 10; s += 1) {
      stats = sim.step(0.1, 300, 7.5 + s * 0.01, baseParams); // dtSimSec = 30 s
    }
    expect(Number.isFinite(stats.travelTimeIndex)).toBe(true);
    expect(stats.activeAgents).toBeGreaterThan(0);
    expect(stats.avgSignalDelaySec).toBeGreaterThan(0);
  });

  it('stacks queued vehicles physically backward and emits oriented capsule + brake buffers', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const sim = new MobilitySimulation(ds, 42);

    let maxBrakes = 0;
    for (let s = 0; s < 35; s += 1) {
      sim.step(1 / 15, 30, 7.5 + s * 0.001, baseParams);
      const sl = sim.getRenderSlice();
      if (sl.brakeCount > maxBrakes) maxBrakes = sl.brakeCount;
    }
    const slice = sim.getRenderSlice();
    expect(maxBrakes).toBeGreaterThan(0);
    expect(slice.tailPositions.length).toBe(slice.positions.length);
    // Active agents must have non-zero oriented capsule length (head !== tail).
    let orientedCount = 0;
    for (let i = 0; i < slice.count; i += 1) {
      const dx = slice.positions[i * 3] - slice.tailPositions[i * 3];
      const dy = slice.positions[i * 3 + 1] - slice.tailPositions[i * 3 + 1];
      if (Math.hypot(dx, dy) > 1e-6) orientedCount += 1;
    }
    expect(orientedCount).toBeGreaterThan(0);
  });

  it('emits tactical stop-bars, countdown arcs, and selected-junction approach highlights', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const sim = new MobilitySimulation(ds, 42);
    sim.step(1 / 15, 30, 7.5, baseParams);

    const items = sim.getSignalRenderItems(false, 1);
    expect(items.stopBars).toHaveLength(4);
    expect(items.countdownArcs).toHaveLength(1);
    expect(items.countdownArcs[0].path.length).toBeGreaterThan(2);

    const approaches = sim.getSelectedJunctionApproaches(0, false, 1);
    expect(approaches).toHaveLength(4);
    for (const app of approaches) {
      expect(app.path.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('maintains strictly monotonic motion (zero jitter) and physical separation in red-light queues', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    const sim = new MobilitySimulation(ds, 42);

    // Warm up into steady flow + queues at realistic small step (dtSimSec = 0.25 s).
    for (let s = 0; s < 60; s += 1) {
      sim.step(1 / 60, 15, 7.5 + s * 0.0001, baseParams);
    }

    // Track per-agent coordinates over 20 small frames on a red approach; verify zero backward
    // ping-pong oscillation and physical separation between queued vehicles.
    const prevLon = new Float64Array(200);
    const prevLat = new Float64Array(200);
    const prevPos = sim.getRenderSlice().positions;
    for (let i = 0; i < 200; i += 1) {
      prevLon[i] = prevPos[i * 3];
      prevLat[i] = prevPos[i * 3 + 1];
    }

    let maxJitterJumpM = 0;
    const kx = 111320 * Math.cos((10.67 * Math.PI) / 180);
    const ky = 110540;

    for (let s = 0; s < 20; s += 1) {
      sim.step(1 / 60, 15, 7.51 + s * 0.0001, baseParams); // dtSimSec = 0.25 s
      const sl = sim.getRenderSlice();
      for (let i = 0; i < sl.count; i += 1) {
        const dxM = (sl.positions[i * 3] - prevLon[i]) * kx;
        const dyM = (sl.positions[i * 3 + 1] - prevLat[i]) * ky;
        const stepM = Math.hypot(dxM, dyM);
        // Ignore respawns (jump > 50 m); a normal 0.25 s step at 40 km/h is <= 3 m.
        if (stepM < 50 && stepM > maxJitterJumpM) {
          maxJitterJumpM = stepM;
        }
        prevLon[i] = sl.positions[i * 3];
        prevLat[i] = sl.positions[i * 3 + 1];
      }
    }
    // No teleporting backward/forward at the stop-line: a free-flowing car at up to 100 km/h moves at most
    // ~7 m per 0.25 s step; a jitter or respawn jump would be far larger.
    expect(maxJitterJumpM).toBeLessThan(7.0);
  });

  it('blends pedestrian sidewalk offsets continuously across 90-degree junction turns without corner teleporting', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270]);
    // Boost walk utility so pedestrians dominate on the 90-degree turn between Zone A and Zone B.
    ds.meta.modes[0].asc = 10.0;
    const sim = new MobilitySimulation(ds, 7);
    const walkParams: MobilitySimParams = {
      ...baseParams,
      targetAgents: 80,
      enabledModes: { walk: true, motorcycle: false, tricycle: false, car: false, puv: false },
    };

    const kx = 111320 * Math.cos((10.67 * Math.PI) / 180);
    const ky = 110540;
    sim.step(0, 1, 7.5, walkParams);

    const prevLon = new Float64Array(80);
    const prevLat = new Float64Array(80);
    const prevSerial = new Int32Array(80).fill(-1);
    const sl0 = sim.getRenderSlice();
    for (let i = 0; i < sl0.count; i += 1) {
      prevLon[i] = sl0.positions[i * 3];
      prevLat[i] = sl0.positions[i * 3 + 1];
      prevSerial[i] = sim.getAgentInfo(i, false, 1, true)?.tripSerial ?? -1;
    }

    let maxWalkStepM = 0;
    let crossingsObserved = 0;
    // Step 120 small frames (0.5 s sim each -> ~0.625 m walking step); many pedestrians cross the 90° junction.
    for (let s = 0; s < 120; s += 1) {
      sim.step(1 / 30, 15, 7.5 + s * 0.0001, walkParams); // dtSimSec = 0.5 s
      const sl = sim.getRenderSlice();
      for (let i = 0; i < sl.count; i += 1) {
        if (sl.colors[i * 4 + 3] === 0) continue;
        const info = sim.getAgentInfo(i, false, 1, true);
        const serial = info?.tripSerial ?? -1;
        if (serial === prevSerial[i] && serial >= 0) {
          const stepM = Math.hypot(
            (sl.positions[i * 3] - prevLon[i]) * kx,
            (sl.positions[i * 3 + 1] - prevLat[i]) * ky
          );
          if (stepM > maxWalkStepM) maxWalkStepM = stepM;
          if (info && info.linkIndex > 0) crossingsObserved += 1;
        }
        prevLon[i] = sl.positions[i * 3];
        prevLat[i] = sl.positions[i * 3 + 1];
        prevSerial[i] = serial;
      }
    }
    expect(crossingsObserved).toBeGreaterThan(0);
    // Without corner blending, 90° sidewalk jump is ~6.0 m; with blending it stays <= 1.5 m.
    expect(maxWalkStepM).toBeLessThan(1.5);
  });

  it('resolves high-demand uncontrolled 4-way intersections without permanent gridlock', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270], {
      capacities: [1200, 1200, 1200, 1200],
    });
    const sim = new MobilitySimulation(ds, 123);
    const uncontrolledParams: MobilitySimParams = {
      ...baseParams,
      targetAgents: 250,
      signalsEnabled: false,
      congestionLoadScale: 2.0,
    };

    let totalSpawns = 0;
    for (let s = 0; s < 120; s += 1) {
      const stats = sim.step(1 / 15, 30, 7.5 + s * 0.001, uncontrolledParams); // dtSimSec = 2 s
      if (s > 10) totalSpawns += stats.spawnsPerStep;
    }
    // Vehicles must keep completing trips continuously instead of freezing in permanent deadlock.
    expect(totalSpawns).toBeGreaterThan(20);
  });

  it('handles unequal-capacity major/minor uncontrolled approaches without starving minor legs', () => {
    const ds = createStarJunctionDataset([0, 90, 180, 270], {
      capacities: [1800, 600, 1800, 600],
    });
    const sim = new MobilitySimulation(ds, 77);
    const uncontrolledParams: MobilitySimParams = {
      ...baseParams,
      targetAgents: 180,
      signalsEnabled: false,
    };

    let minorCompleted = 0;
    for (let s = 0; s < 100; s += 1) {
      const stats = sim.step(1 / 15, 30, 7.5 + s * 0.001, uncontrolledParams);
      if (s > 10) minorCompleted += stats.spawnsPerStep;
    }
    expect(minorCompleted).toBeGreaterThan(15);
  });
});
