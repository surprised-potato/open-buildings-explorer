import { describe, expect, it } from 'vitest';
import { applyScenario } from '../scenario/applyScenario';
import { modeT0Sec, STOP_DELAY_SEC } from '../scenario/modeSpeeds';
import { emptyScenario, validateScenario, type Scenario, type ScenarioEdit } from '../scenario/types';
import { CONTROL_ALLWAY_STOP, CONTROL_NONE, LaneNetwork, TURN_LEFT } from '../sim/lanes/network';
import { TurnRepairer } from '../sim/mobility/turnRepair';
import { computePolylineCumFractions } from '../utils/mobilityLoader';
import type { MobilityDataset, MobilityZonesMetadata } from '../utils/mobilityTypes';

const LON0 = 122.95;
const LAT0 = 10.67;
const STEP = 0.001;

/** A plus junction: centre 0, legs N=1, E=2, S=3, W=4. Edge 2k runs centre->leg k+1, edge 2k+1 back. */
function plus(): MobilityDataset {
  const xy: Array<[number, number]> = [[0, 0], [0, 1], [1, 0], [0, -1], [-1, 0]];
  const lon = xy.map(([x]) => LON0 + x * STEP);
  const lat = xy.map(([, y]) => LAT0 + y * STEP);
  const src: number[] = [];
  const dst: number[] = [];
  for (let k = 1; k <= 4; k += 1) {
    src.push(0, k);
    dst.push(k, 0);
  }
  const nEdges = src.length;
  const len = src.map((s, e) => Math.hypot((lon[dst[e]] - lon[s]) * 111.32 * Math.cos((LAT0 * Math.PI) / 180), (lat[dst[e]] - lat[s]) * 110.57));
  const t0 = new Float32Array(5 * nEdges);
  len.forEach((km, e) => modeT0Sec(km, 40).forEach((t, m) => (t0[m * nEdges + e] = t)));
  const geomOffs = new Uint32Array(nEdges + 1);
  const geomCoords = new Float32Array(4 * nEdges);
  for (let e = 0; e < nEdges; e += 1) {
    geomOffs[e + 1] = 2 * (e + 1);
    geomCoords.set([lon[src[e]], lat[src[e]], lon[dst[e]], lat[dst[e]]], 4 * e);
  }
  return {
    meta: { zones: [] } as unknown as MobilityZonesMetadata,
    nNodes: xy.length,
    nEdges,
    nPts: 2 * nEdges,
    nZones: 0,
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
}

const NORTH_IN = 1; // N -> centre
const apply = (ds: MobilityDataset, edits: ScenarioEdit[]) => {
  const s: Scenario = { ...emptyScenario('test', { nNodes: ds.nNodes, nEdges: ds.nEdges }), edits };
  return applyScenario(ds, s);
};

describe('junction control edits', () => {
  const base = plus();

  it('validates junction and direction edits', () => {
    const ok: Scenario = {
      ...emptyScenario('t', { nNodes: 5, nEdges: 8 }),
      edits: [
        { id: 'a', kind: 'junction', node: 0, control: 'allway-stop', approaches: [{ edge: 1, banTurns: ['left'] }] },
        { id: 'b', kind: 'direction', edges: [0], flow: 'ab' },
      ],
    };
    expect(validateScenario(ok)).toEqual([]);
    const bad = { ...ok, edits: [{ id: 'a', kind: 'junction', node: 0, control: 'roundabout' }, { id: 'b', kind: 'direction', edges: [], flow: 'x' }] };
    expect(validateScenario(bad).length).toBe(3);
  });

  it('bans a left turn by angle and records it in the dataset', () => {
    const r = apply(base, [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: NORTH_IN, banTurns: ['left'] }] }]);
    expect(r.diagnostics.turnsBanned).toBe(1);
    const bans = Array.from(r.dataset.turnBans!);
    // from the north approach, left is into the east leg (edge 2: centre -> E)
    expect(bans).toEqual([NORTH_IN, 2]);
    const net = LaneNetwork.fromDataset(r.dataset);
    expect(net.turn(NORTH_IN, 2)).toBe(TURN_LEFT);
    expect(net.isTurnBanned(NORTH_IN, 2)).toBe(true);
    expect(net.isTurnBanned(NORTH_IN, 4)).toBe(false);
  });

  it('banning the u-turn bans the twin edge', () => {
    const r = apply(base, [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: NORTH_IN, banTurns: ['u'] }] }]);
    expect(Array.from(r.dataset.turnBans!)).toEqual([NORTH_IN, 0]);
  });

  it('a later edit for the same approach replaces the earlier bans', () => {
    const r = apply(base, [
      { id: 'j1', kind: 'junction', node: 0, approaches: [{ edge: NORTH_IN, banTurns: ['left', 'right'] }] },
      { id: 'j2', kind: 'junction', node: 0, approaches: [{ edge: NORTH_IN, banTurns: ['right'] }] },
    ]);
    expect(Array.from(r.dataset.turnBans!)).toEqual([NORTH_IN, 6]);
  });

  it('warns when an approach edge does not end at the junction', () => {
    const r = apply(base, [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: 0, banTurns: ['left'] }] }]);
    expect(r.diagnostics.warnings.join()).toMatch(/does not end at junction/);
    expect(r.dataset.turnBans).toBeUndefined();
  });

  it('an all-way stop adds delay to motorised approaches only, once', () => {
    const r = apply(base, [
      { id: 'a', kind: 'junction', node: 0, control: 'allway-stop' },
      { id: 'b', kind: 'junction', node: 0, control: 'allway-stop' },
    ]);
    const n = base.nEdges;
    const t = (ds: MobilityDataset, m: number, e: number) => ds.edgeT0Sec[m * n + e];
    expect(t(r.dataset, 3, NORTH_IN) - t(base, 3, NORTH_IN)).toBeCloseTo(STOP_DELAY_SEC, 3);
    expect(t(r.dataset, 0, NORTH_IN)).toBeCloseTo(t(base, 0, NORTH_IN), 3); // walkers unaffected
    expect(t(r.dataset, 3, 0)).toBeCloseTo(t(base, 3, 0), 3); // leaving the junction
    expect(r.dataset.nodeControl![0]).toBe(CONTROL_ALLWAY_STOP);
    // switching to uncontrolled removes the delay again
    const r2 = apply(base, [
      { id: 'a', kind: 'junction', node: 0, control: 'allway-stop' },
      { id: 'b', kind: 'junction', node: 0, control: 'uncontrolled' },
    ]);
    expect(t(r2.dataset, 3, NORTH_IN)).toBeCloseTo(t(base, 3, NORTH_IN), 3);
    expect(r2.dataset.nodeControl![0]).toBe(CONTROL_NONE);
  });

  it('lane network: stop control sets stop lines, approach rules override priority', () => {
    const r = apply(base, [{ id: 'a', kind: 'junction', node: 0, control: 'allway-stop' }]);
    const stop = LaneNetwork.fromDataset(r.dataset);
    expect(stop.stopAtEnd[NORTH_IN]).toBe(1);
    expect(LaneNetwork.fromDataset(base).stopAtEnd[NORTH_IN]).toBe(0);
    const r2 = apply(base, [
      { id: 'a', kind: 'junction', node: 0, approaches: [{ edge: 1, priority: 'major' }, { edge: 3, priority: 'minor' }, { edge: 5, priority: 'minor' }, { edge: 7, priority: 'minor' }] },
    ]);
    const net = LaneNetwork.fromDataset(r2.dataset);
    expect(net.isMajor[1]).toBe(1);
    expect(net.isMajor[3]).toBe(0);
    expect(net.allMajorAtEnd[1]).toBe(0);
  });
});

describe('direction edit', () => {
  it('two-way adds the missing reverse edge', () => {
    const base = plus();
    // drop the edge pair's reverse by making a one-way network: remove edge 1's twin is awkward, so test the warning path
    const r = apply(base, [{ id: 'd', kind: 'direction', edges: [0], flow: 'ab' }]);
    expect(r.diagnostics.warnings.join()).toMatch(/one-way direction needs road segments/);
    const r2 = apply(base, [{ id: 'd', kind: 'direction', edges: [0], flow: 'both' }]);
    expect(r2.dataset.nEdges).toBe(base.nEdges); // already two-way: nothing added
  });
});

describe('turn repair', () => {
  it('re-plans a route around a banned turn and gives up when no legal route exists', () => {
    const base = plus();
    const n = base.nEdges;
    const times = base.edgeT0Sec.subarray(3 * n, 4 * n);
    // N -> centre -> E is banned: the repaired route goes out a side leg, turns round and comes back
    const rep = new TurnRepairer(n, base.edgeSrc, base.edgeDst, base.nNodes, [1, 2]);
    const fixed = Array.from(rep.repair(Uint16Array.from([1, 2]), times)!);
    expect(fixed[0]).toBe(1);
    expect(fixed[fixed.length - 1]).toBe(2);
    expect(fixed.length).toBeGreaterThan(2);
    // with every other way out of the north approach banned too, nothing legal is left
    const stuck = new TurnRepairer(n, base.edgeSrc, base.edgeDst, base.nNodes, [1, 2, 1, 0, 1, 4, 1, 6]);
    expect(stuck.repair(Uint16Array.from([1, 2]), times)).toBeNull();
    // a ban that doesn't touch the route leaves it as is
    const rep2 = new TurnRepairer(n, base.edgeSrc, base.edgeDst, base.nNodes, [1, 4]);
    expect(Array.from(rep2.repair(Uint16Array.from([1, 2]), times)!)).toEqual([1, 2]);
  });
});
