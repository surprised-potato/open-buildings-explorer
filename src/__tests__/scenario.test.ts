import { demandFromDisk } from './helpers/demand';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyScenario, baselineDataset, splitPolyline } from '../scenario/applyScenario';
import { BANNED_EDGE_SEC, CLOSED_T0_SEC, SIGNAL_DELAY_SEC, modeT0Sec } from '../scenario/modeSpeeds';
import { rebuildRouting } from '../scenario/routing';
import { emptyScenario, validateScenario, type Scenario, type ScenarioEdit } from '../scenario/types';
import { buildJunctionConfigs } from '../utils/junctionSignals';
import { computePolylineCumFractions, parseMobilityBuildings, parseMobilityDataset } from '../utils/mobilityLoader';
import type { MobilityDataset, MobilityZoneMeta, MobilityZonesMetadata } from '../utils/mobilityTypes';
import { parseEdgeInventoryLink, type RoadInventoryFile } from '../utils/roadInventory';

const LON0 = 122.95;
const LAT0 = 10.67;
const STEP = 0.001; // ~110 m

/**
 * Two blocks separated by a river:
 *   left  0 1 / 2 3      right 4 5 / 6 7
 * joined by a short bridge 1-4 and a long detour 3-8-6. Every road is two-way at 40 km/h.
 * Zone 0 has its hub at node 0, zone 1 at node 6.
 */
function riverNetwork(): MobilityDataset {
  const xy: Array<[number, number]> = [
    [0, 0], [1, 0], [0, 1], [1, 1],
    [3, 0], [4, 0], [3, 1], [4, 1],
    [2, 4],
  ];
  const pairs: Array<[number, number]> = [
    [0, 1], [0, 2], [1, 3], [2, 3],
    [4, 5], [4, 6], [5, 7], [6, 7],
    [1, 4], // bridge: edges 16, 17
    [3, 8], [8, 6], // detour
  ];
  const lon = xy.map(([x]) => LON0 + x * STEP);
  const lat = xy.map(([, y]) => LAT0 + y * STEP);
  const src: number[] = [];
  const dst: number[] = [];
  for (const [a, b] of pairs) {
    src.push(a, b);
    dst.push(b, a);
  }
  const nEdges = src.length;
  const len = src.map((s, e) => {
    const dx = (lon[dst[e]] - lon[s]) * 111.32 * Math.cos((LAT0 * Math.PI) / 180);
    const dy = (lat[dst[e]] - lat[s]) * 110.57;
    return Math.hypot(dx, dy);
  });
  const t0 = new Float32Array(5 * nEdges);
  len.forEach((km, e) => modeT0Sec(km, 40).forEach((t, m) => (t0[m * nEdges + e] = t)));
  const geomOffs = new Uint32Array(nEdges + 1);
  const geomCoords = new Float32Array(4 * nEdges);
  for (let e = 0; e < nEdges; e += 1) {
    geomOffs[e + 1] = 2 * (e + 1);
    geomCoords.set([lon[src[e]], lat[src[e]], lon[dst[e]], lat[dst[e]]], 4 * e);
  }
  const zone = (idx: number, hub: number, nodes: number[]): MobilityZoneMeta => ({
    idx,
    id: `z${idx}`,
    name: `Zone ${idx}`,
    centroid: [lon[hub], lat[hub]],
    hub_node: hub,
    pop: 1000,
    jobs: 100,
    students: 100,
    commerce: 10,
    access_nodes: { home: nodes.map((n) => [n, 1 / nodes.length]), work: [[hub, 1]], school: [[hub, 1]], other: [[hub, 1]] },
    access_spurs: {},
  });
  const ds: MobilityDataset = {
    meta: { zones: [zone(0, 0, [0, 3]), zone(1, 6, [6, 5])] } as unknown as MobilityZonesMetadata,
    nNodes: xy.length,
    nEdges,
    nPts: 2 * nEdges,
    nZones: 2,
    nProfiles: 3,
    nodeLon: Float32Array.from(lon),
    nodeLat: Float32Array.from(lat),
    nodeElev: new Float32Array(xy.length),
    edgeSrc: Uint16Array.from(src),
    edgeDst: Uint16Array.from(dst),
    edgeLenKm: Float32Array.from(len),
    edgeCapacity: new Float32Array(nEdges).fill(800),
    edgeT0Sec: t0,
    geomOffs,
    geomCoords,
    fromHubPrevEdge: new Uint16Array(0),
    ptCumFrac: computePolylineCumFractions(nEdges, geomOffs, geomCoords),
  };
  const r = rebuildRouting(ds);
  ds.fromHubPrevEdge = r.fromHubPrevEdge;
  ds.meta = { ...ds.meta, zones: r.zones, skims: r.skims };
  return ds;
}

const BRIDGE = [16, 17];
const DETOUR = [18, 19, 20, 21];
const scenario = (edits: ScenarioEdit[], ds: MobilityDataset): Scenario => ({
  ...emptyScenario('test', { nNodes: ds.nNodes, nEdges: ds.nEdges }),
  edits,
});

describe('scenario engine on a small network', () => {
  const base = riverNetwork();
  const baseKm = base.meta.skims!.od_km[0][1];

  it('routes across the bridge in the baseline', () => {
    expect(baseKm).toBeGreaterThan(0);
    expect(baseKm).toBeLessThan(0.6); // 0 -> 1 -> 4 -> 6 is about 0.44 km
    expect(base.meta.zones[0].access_spurs['3'][0].length).toBeGreaterThan(0);
  });

  it('closing the bridge sends traffic over the detour; closing both cuts the zones apart', () => {
    const r1 = applyScenario(base, scenario([{ id: 'c1', kind: 'close', edges: BRIDGE }], base));
    expect(r1.dataset.meta.skims!.od_km[0][1]).toBeGreaterThan(baseKm + 0.2);
    expect(r1.diagnostics.unreachablePairs).toEqual([]);
    expect(r1.dataset.edgeT0Sec[3 * base.nEdges + 16]).toBe(CLOSED_T0_SEC);

    const r2 = applyScenario(base, scenario([{ id: 'c1', kind: 'close', edges: [...BRIDGE, ...DETOUR] }], base));
    expect(r2.dataset.meta.skims!.od_km[0][1]).toBe(-1);
    expect(r2.diagnostics.unreachablePairs).toEqual(expect.arrayContaining([[0, 1], [1, 0]]));
  });

  it('closes for some modes only', () => {
    const r = applyScenario(base, scenario([{ id: 'c', kind: 'close', edges: BRIDGE, modes: ['car', 'puv'] }], base));
    const n = base.nEdges;
    expect(r.dataset.edgeT0Sec[3 * n + 16]).toBe(CLOSED_T0_SEC); // car
    expect(r.dataset.edgeT0Sec[1 * n + 16]).toBeLessThan(BANNED_EDGE_SEC); // motorcycle
    expect(r.dataset.meta.skims!.od_walk_km[0][1]).toBeCloseTo(base.meta.skims!.od_walk_km[0][1], 3);
  });

  it('a new bridge from mid-edge reconnects the halves and keeps base indices', () => {
    const cut = applyScenario(base, scenario([{ id: 'c', kind: 'close', edges: [...BRIDGE, ...DETOUR] }], base));
    expect(cut.dataset.meta.skims!.od_km[0][1]).toBe(-1);
    // From the middle of 2->3 (edge 6) straight across to node 6.
    const edits: ScenarioEdit[] = [
      { id: 'c', kind: 'close', edges: [...BRIDGE, ...DETOUR] },
      {
        id: 'b',
        kind: 'addRoad',
        points: [[LON0 + 0.5 * STEP, LAT0 + STEP], [LON0 + 3 * STEP, LAT0 + STEP]],
        start: { edge: 6, t: 0.5 },
        end: { node: 6 },
        speedKmh: 40,
        lanesPerDir: 1,
        roadClass: 'tertiary',
        twoWay: true,
        structure: 'bridge',
      },
    ];
    const r = applyScenario(base, scenario(edits, base));
    const d = r.diagnostics;
    expect(d.addedNodes).toBe(1);
    expect(d.addedEdges).toBe(6); // 2 + 2 halves of edge 6 and its twin, plus the bridge both ways
    expect(r.dataset.meta.skims!.od_km[0][1]).toBeGreaterThan(0);
    expect(d.unreachablePairs).toEqual([]);
    // base edges keep their endpoints; the split edge and its twin are closed
    expect(Array.from(r.dataset.edgeSrc.subarray(0, base.nEdges))).toEqual(Array.from(base.edgeSrc));
    expect(r.dataset.edgeT0Sec[3 * r.dataset.nEdges + 6]).toBe(CLOSED_T0_SEC);
    expect(r.dataset.edgeT0Sec[3 * r.dataset.nEdges + 7]).toBe(CLOSED_T0_SEC);
    expect(d.appendedFrom.slice(0, 4)).toEqual([6, 6, 7, 7]);
    // the halves add up to the original length
    const halves = r.dataset.edgeLenKm[base.nEdges] + r.dataset.edgeLenKm[base.nEdges + 1];
    expect(halves).toBeCloseTo(base.edgeLenKm[6], 3);
    expect(r.dataset.geomOffs[r.dataset.nEdges]).toBe(r.dataset.nPts);
    expect(r.dataset.buildings).toBeUndefined();
  });

  it('modifies speed and capacity', () => {
    const r = applyScenario(base, scenario([{ id: 'm', kind: 'modify', edges: [16], speedKmh: 20, capacityFactor: 0.5 }], base));
    const n = base.nEdges;
    expect(r.dataset.edgeT0Sec[3 * n + 16]).toBeCloseTo(base.edgeT0Sec[3 * n + 16] * 2, 1);
    expect(r.dataset.edgeCapacity[16]).toBe(400);
    expect(r.diagnostics.modifiedEdges).toBe(1);
    // fast roads ban tricycles, as in the exported network
    const fast = applyScenario(base, scenario([{ id: 'm', kind: 'modify', edges: [16], speedKmh: 70 }], base));
    expect(fast.dataset.edgeT0Sec[2 * n + 16]).toBe(CLOSED_T0_SEC);
  });

  it('adds and removes signals', () => {
    const n = base.nEdges;
    const add = applyScenario(base, scenario([{ id: 's', kind: 'signal', node: 1, action: 'add', cycleSec: 80 }], base));
    // edges into node 1: 0->1 (edge 0), 3->1 (edge 5), 4->1 (edge 17)
    for (const e of [0, 5, 17]) {
      expect(add.dataset.edgeT0Sec[3 * n + e] - base.edgeT0Sec[3 * n + e]).toBeCloseTo(SIGNAL_DELAY_SEC, 3);
      expect(add.dataset.edgeT0Sec[e]).toBe(base.edgeT0Sec[e]); // walking unaffected
    }
    expect(add.signalTimings).toEqual([{ node: 1, cycleSec: 80, greenSplitsSec: undefined }]);
    expect(buildJunctionConfigs(add.dataset).junctions.some((j) => j.nodeId === 1)).toBe(true);

    const both = applyScenario(base, scenario([
      { id: 's', kind: 'signal', node: 1, action: 'add' },
      { id: 'r', kind: 'signal', node: 1, action: 'remove' },
    ], base));
    expect(both.dataset.edgeT0Sec[3 * n + 0]).toBeCloseTo(base.edgeT0Sec[3 * n + 0], 3);
    expect(both.dataset.signalExclusions).toContain(1);
    expect(buildJunctionConfigs(both.dataset).junctions.some((j) => j.nodeId === 1)).toBe(false);
  });

  it('uses inventory segments through the edge link', () => {
    const link = parseEdgeInventoryLink({
      segments: 1,
      edge_segment: base.edgeSrc.length ? Array.from({ length: base.nEdges }, (_, e) => (BRIDGE.includes(e) ? 0 : -1)) : [],
      edge_dir: Array.from({ length: base.nEdges }, (_, e) => (e === 16 ? 1 : e === 17 ? -1 : 0)),
    });
    const oneway = applyScenario(base, scenario([{ id: 'o', kind: 'modify', segments: [0], oneway: 'forward' }], base), { link });
    const n = base.nEdges;
    expect(oneway.dataset.edgeT0Sec[3 * n + 16]).toBeLessThan(BANNED_EDGE_SEC);
    expect(oneway.dataset.edgeT0Sec[3 * n + 17]).toBe(CLOSED_T0_SEC);
    const noLink = applyScenario(base, scenario([{ id: 'x', kind: 'close', segments: [0] }], base));
    expect(noLink.diagnostics.warnings[0]).toMatch(/segments need/);
  });

  it('round-trips through JSON and validates', () => {
    const s = scenario([{ id: 'c', kind: 'close', edges: BRIDGE }, { id: 's', kind: 'signal', node: 3, action: 'add' }], base);
    const back = JSON.parse(JSON.stringify(s));
    expect(validateScenario(back)).toEqual([]);
    expect(back).toEqual(s);
    expect(validateScenario({ ...back, edits: [{ id: 'c', kind: 'close' }] })[0]).toMatch(/no segments/);
    expect(validateScenario({ version: 9 })).toContain('Unsupported version 9');
  });

  it('splits polylines by length', () => {
    const [a, b, p] = splitPolyline([[0, 0], [0.002, 0], [0.004, 0]], 0.25);
    expect(p[0]).toBeCloseTo(0.001, 6);
    expect(a.length).toBe(2);
    expect(b.length).toBe(3);
  });
});

const dir = 'public/data/bacolod/';
const haveBacolod = fs.existsSync(`${dir}mobility_network.bin`) && fs.existsSync(`${dir}mobility_edge_inventory.json`);
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

describe.skipIf(!haveBacolod)('scenario engine on Bacolod', () => {
  const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
  const raw = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
  raw.demand = demandFromDisk(dir) ?? undefined;
  raw.buildings = parseMobilityBuildings(
    ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
    JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
    raw.nZones,
    raw.nNodes
  );
  const link = parseEdgeInventoryLink(JSON.parse(fs.readFileSync(`${dir}mobility_edge_inventory.json`, 'utf-8')));
  const inventory = JSON.parse(fs.readFileSync(`${dir}road_inventory.json`, 'utf-8')) as RoadInventoryFile;

  it('rebuilds the baseline like the exporter', () => {
    const t = Date.now();
    const base = baselineDataset(raw);
    const ms = Date.now() - t;
    expect(ms).toBeLessThan(20000);
    const a = raw.meta.skims!.od_km;
    const b = base.meta.skims!.od_km;
    let diff = 0;
    let n = 0;
    for (let i = 0; i < a.length; i += 1) for (let j = 0; j < a.length; j += 1) if (i !== j && a[i][j] > 0) {
      diff += Math.abs(a[i][j] - b[i][j]) / a[i][j];
      n += 1;
    }
    // same graph, same Dijkstra, only tie-breaking differs
    expect(diff / n).toBeLessThan(0.01);
    expect(base.buildings!.toHubNextEdge.length).toBe(raw.buildings!.toHubNextEdge.length);
  }, 60000);

  it('closing a river bridge lengthens trips across it without cutting the city', () => {
    // Carlos Hilado Highway's bridge carries many hub-to-hub paths (the longest "bridge", on Lacson, is a
    // flyover with the street below it, so closing it changes no route).
    const bridge = inventory.bridges.find((b) => b.road === 'Carlos Hilado Highway') ?? inventory.bridges[1];
    const base = baselineDataset(raw);
    const r = applyScenario(raw, scenario([{ id: 'c', kind: 'close', segments: bridge.segments }], raw), {
      link,
      inventory,
      baselineOdKm: base.meta.skims!.od_km,
    });
    expect(r.diagnostics.closedEdges).toBeGreaterThan(0);
    expect(r.diagnostics.unreachablePairs).toEqual([]);
    // Paths follow free-flow time, so a closure can make a trip shorter in km but never faster.
    const a = base.meta.skims!.od_min;
    const b = r.dataset.meta.skims!.od_min;
    let longer = 0;
    let shorter = 0;
    for (let i = 0; i < a.length; i += 1) for (let j = 0; j < a.length; j += 1) {
      if (b[i][j] > a[i][j] + 0.05) longer += 1;
      if (b[i][j] < a[i][j] - 0.05) shorter += 1;
    }
    expect(longer).toBeGreaterThan(0);
    expect(shorter).toBe(0);
  }, 60000);
});

describe.skipIf(!haveBacolod)('scenario simulation on Bacolod', () => {
  it('closing a busy bridge adds delay in the AM peak', async () => {
    const { runHeadless, compareKpis, edgeVolumeDelta } = await import('../scenario/compare');
    const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
    const raw = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
    raw.demand = demandFromDisk(dir) ?? undefined;
    raw.buildings = parseMobilityBuildings(
      ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
      JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
      raw.nZones,
      raw.nNodes
    );
    const link = parseEdgeInventoryLink(JSON.parse(fs.readFileSync(`${dir}mobility_edge_inventory.json`, 'utf-8')));
    const inventory = JSON.parse(fs.readFileSync(`${dir}road_inventory.json`, 'utf-8')) as RoadInventoryFile;
    const base = baselineDataset(raw);
    // Close every bridge on Carlos Hilado Highway and Araneta Avenue (the two busiest river crossings).
    const segs = inventory.bridges.filter((b) => b.road === 'Carlos Hilado Highway' || b.road === 'Araneta Avenue').flatMap((b) => b.segments);
    const r = applyScenario(raw, scenario([{ id: 'c', kind: 'close', segments: segs }], raw), { link, inventory, baselineOdKm: base.meta.skims!.od_km });
    const opts = { startHour: 6.75, warmupHours: 0.4, endHour: 7.75, agents: 5000, stepSimSec: 4, seed: 7, sampleEvery: 15 };
    const a = await runHeadless(base, opts, { chunkMs: Infinity });
    const b = await runHeadless(r.dataset, opts, { chunkMs: Infinity });
    const deltas = compareKpis(a.kpis, b.kpis);
    const tripMin = deltas.find((x) => x.key === 'avgTripMin')!;
    console.log(deltas.map((x) => `${x.label}: ${x.base.toFixed(2)} -> ${x.scenario.toFixed(2)} (${x.pct.toFixed(1)}%)`).join('\n'));
    expect(tripMin.delta).toBeGreaterThan(0);
    const closed = r.diagnostics.editEdges.c;
    const dv = edgeVolumeDelta(a, b, raw.nEdges, r.diagnostics.appendedFrom);
    for (const e of closed) expect(b.edgePcu[e]).toBe(0);
    expect(closed.some((e) => dv[e] < 0)).toBe(true);
  }, 300000);
});

describe('scenario files', () => {
  for (const f of fs.existsSync('scenarios') ? fs.readdirSync('scenarios', { recursive: true }) as string[] : []) {
    if (!String(f).endsWith('.json')) continue;
    it(`${f} is a valid scenario`, () => {
      expect(validateScenario(JSON.parse(fs.readFileSync(`scenarios/${f}`, 'utf-8')))).toEqual([]);
    });
  }
});
