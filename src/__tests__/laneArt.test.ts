import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyScenario } from '../scenario/applyScenario';
import { modeT0Sec } from '../scenario/modeSpeeds';
import { emptyScenario, type Scenario, type ScenarioEdit } from '../scenario/types';
import {
  approachMarkings,
  artContext,
  bridgeDecks,
  junctionPaving,
  junctionPlates,
  laneConnections,
  plannedLanes,
  reachability,
  roadBodies,
  signalPanels,
  signClusters,
  vehicleTrace,
  type TurnName,
} from '../layers/roadArt/geometry';
import { arrowId, spriteCatalog } from '../layers/roadArt/sprites';
import { ARROW_LEFT, ARROW_RIGHT, ARROW_STRAIGHT, laneArrow, laneStrip } from '../layers/roadArt/svg';
import { computePolylineCumFractions, parseMobilityDataset } from '../utils/mobilityLoader';
import { parseEdgeInventoryLink } from '../utils/roadInventory';
import { LaneNetwork } from '../sim/lanes/network';
import type { MobilityDataset, MobilityZonesMetadata } from '../utils/mobilityTypes';

const LON0 = 122.95;
const LAT0 = 10.67;
const STEP = 0.001;

/** A plus junction with two lanes each way: centre 0, legs N=1, E=2, S=3, W=4. Edge 2k: centre->leg, 2k+1: back. */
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
    edgeCapacity: new Float32Array(nEdges).fill(600), // below the signal inference thresholds
    edgeT0Sec: t0,
    edgeLanes: new Uint8Array(nEdges).fill(2),
    edgeLaneWidthDm: new Uint8Array(nEdges).fill(30),
    edgeFriction: new Uint8Array(nEdges),
    edgeSatFlow: new Uint16Array(nEdges).fill(1800),
    geomOffs,
    geomCoords,
    fromHubPrevEdge: new Uint16Array(0),
    ptCumFrac: computePolylineCumFractions(nEdges, geomOffs, geomCoords),
  } as MobilityDataset;
}

const N_IN = 1; // north leg -> centre, heading south
const E_OUT = 2; // centre -> east leg: a left turn for N_IN
const S_OUT = 4;
const W_OUT = 6;
const apply = (ds: MobilityDataset, edits: ScenarioEdit[]) => {
  const s: Scenario = { ...emptyScenario('t', { nNodes: ds.nNodes, nEdges: ds.nEdges }), edits };
  return applyScenario(ds, s).dataset;
};

describe('lane-detail SVGs and sprites', () => {
  it('draws a centre line only between opposing lanes', () => {
    expect(laneStrip(2, 2, 'dark').svg).toContain('#facc15');
    expect(laneStrip(2, 0, 'dark').svg).not.toContain('#facc15');
    expect(laneStrip(3, 1, 'light').height).toBe(4 * 32);
  });

  it('builds one arrowhead per turn of a glyph', () => {
    const heads = (svg: string) => (svg.match(/<polygon/g) ?? []).length;
    expect(heads(laneArrow(ARROW_STRAIGHT))).toBe(1);
    expect(heads(laneArrow(ARROW_STRAIGHT | ARROW_LEFT | ARROW_RIGHT))).toBe(3);
  });

  it('lists every sprite once', () => {
    const ids = spriteCatalog('dark').map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('la-lanes-2-1-d');
    expect(ids).toContain(arrowId(ARROW_STRAIGHT | ARROW_RIGHT));
    expect(ids).toContain('la-sign-left-off');
  });
});

describe('lane-detail geometry', () => {
  const base = plus();

  it('finds the junction and trims the road bodies back from it', () => {
    const c = artContext(base);
    expect(c.junction[0]).toBe(1);
    expect(c.junction[1]).toBe(0);
    expect(c.trim[0]).toBeCloseTo(7, 0); // 2 + 2 lanes of 3 m: half 6 m, plus 1 m
    const bodies = roadBodies(c).features;
    expect(bodies).toHaveLength(4);
    expect(bodies.every((f) => f.properties.fwd === 2 && f.properties.bwd === 2 && f.properties.off === 0)).toBe(true);
    expect(junctionPlates(c).features).toHaveLength(1);
    // paving: one stub per road end at the junction (same width and offset as the body) and one disc
    const paving = junctionPaving(c).features;
    expect(paving.filter((f) => f.properties.kind === 'stub')).toHaveLength(4);
    expect(paving.filter((f) => f.properties.kind === 'core')).toHaveLength(1);
    expect(paving.filter((f) => f.properties.kind === 'stub').every((f) => f.properties.w === 12 && f.properties.off === 0)).toBe(true);
  });

  it('draws a deck, a shadow and two railings for a bridge carriageway only', () => {
    const c = artContext(base);
    const fc = bridgeDecks(c, (e) => e === 1); // the north road's inbound half: the whole carriageway is a bridge
    const kinds = fc.features.map((f) => f.properties.kind).sort();
    expect(kinds).toEqual(['deck', 'rail', 'rail', 'shadow']);
    expect(fc.features.every((f) => f.properties.edge === 0)).toBe(true);
    const deck = fc.features.find((f) => f.properties.kind === 'deck')!;
    expect(deck.properties.wc).toBe(14.5); // 12 m of lanes plus 1.2 m kerbs each side, in 0.5 m classes
    // the railings stand either side of the lanes (6 m from the centre plus 1 m)
    const x0 = (deck.geometry.coordinates as number[][])[0][0];
    const xs = fc.features.filter((f) => f.properties.kind === 'rail').map((f) => ((f.geometry.coordinates as number[][])[0][0] - x0) * c.kx);
    expect(Math.min(...xs)).toBeCloseTo(-7, 1);
    expect(Math.max(...xs)).toBeCloseTo(7, 1);
    expect(bridgeDecks(c, () => false).features).toHaveLength(0);
  });

  it('paints lane arrows from the lane rules: right from the kerb lane, left from the inner lane', () => {
    const c = artContext(base);
    const arrows = approachMarkings(c).features.filter((f) => f.properties.kind === 'arrow' && f.properties.edge === N_IN);
    expect(arrows).toHaveLength(2);
    const kerb = arrows.find((f) => f.properties.lane === 0)!;
    const inner = arrows.find((f) => f.properties.lane === 1)!;
    expect(kerb.properties.icon).toBe(arrowId(ARROW_STRAIGHT | ARROW_RIGHT));
    expect(inner.properties.icon).toBe(arrowId(ARROW_STRAIGHT | ARROW_LEFT));
    // heading south, the kerb lane is on the west side and the arrow points south
    expect((kerb.geometry.coordinates as number[])[0]).toBeLessThan(LON0);
    expect(kerb.properties.rot).toBeCloseTo(180, 0);
  });

  it('drops a banned turn from the arrows, flags it on the signs and the connections', () => {
    const ds = apply(base, [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: N_IN, banTurns: ['left'] }] }]);
    const c = artContext(ds);
    const inner = approachMarkings(c).features.find((f) => f.properties.kind === 'arrow' && f.properties.edge === N_IN && f.properties.lane === 1)!;
    expect(inner.properties.icon).toBe(arrowId(ARROW_STRAIGHT));
    const bans = (e: number): TurnName[] => (e === N_IN ? ['left'] : []);
    const signs = signClusters(c, [0], { bans }, 0).features.filter((f) => f.properties.edge === N_IN);
    expect(signs.map((f) => f.properties.icon)).toEqual(
      expect.arrayContaining(['la-sign-left-off', 'la-sign-straight-on', 'la-sign-right-on', 'la-sign-lanechange-na'])
    );
    expect(signs.find((f) => f.properties.sign === 'control')).toBeTruthy();
    const conns = laneConnections(c, N_IN).features.filter((f) => f.geometry.type === 'LineString');
    expect(conns.filter((f) => f.properties.kind === 'conn-bad').map((f) => f.properties.exit)).toEqual([E_OUT]);
    expect(conns.filter((f) => f.properties.kind === 'conn-ok').map((f) => f.properties.exit).sort()).toEqual(expect.arrayContaining([S_OUT, W_OUT]));
  });

  it('marks stop lines for an all-way stop and give-way teeth for minor approaches', () => {
    const stop = artContext(apply(base, [{ id: 'j', kind: 'junction', node: 0, control: 'allway-stop' }]));
    expect(approachMarkings(stop).features.filter((f) => f.properties.kind === 'stopline')).toHaveLength(4);
    const minor = artContext(apply(base, [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: N_IN, priority: 'minor' }] }]));
    const teeth = approachMarkings(minor).features.filter((f) => f.properties.kind === 'teeth');
    expect(teeth).toHaveLength(1);
  });

  it('draws signal panels with planned green at a signalised junction, and split heads per turn group', () => {
    const ds = apply(base, [{ id: 'j', kind: 'junction', node: 0, control: 'signal' }]);
    const c = artContext(ds);
    expect(c.signals.has(0)).toBe(true);
    const single = signalPanels(c, [0], 0, { split: () => false, greenSec: () => 30 }).features;
    expect(single.filter((f) => f.properties.kind === 'head')).toHaveLength(4);
    expect(single.find((f) => f.properties.kind === 'counter')!.properties.label).toBe('G 30s');
    const split = signalPanels(c, [0], 0, { split: () => true }).features.filter((f) => f.properties.kind === 'head' && f.properties.edge === N_IN);
    expect(split.map((f) => f.properties.icon)).toEqual(['la-head-left-green', 'la-head-straight-green', 'la-head-right-green']);
    expect(approachMarkings(c).features.filter((f) => f.properties.kind === 'zebra')).toHaveLength(4);
  });

  it('sets lanes per direction and redraws them', () => {
    const ds = apply(base, [{ id: 'm', kind: 'modify', edges: [N_IN], lanesFwd: 3 }]);
    expect(ds.edgeLanes![N_IN]).toBe(3);
    expect(ds.edgeCapacity[N_IN]).toBeCloseTo((600 / 2) * 3, 3);
    const body = roadBodies(artContext(ds)).features.find((f) => (f.properties.fwd === 3 && f.properties.bwd === 2) || (f.properties.fwd === 2 && f.properties.bwd === 3));
    expect(body).toBeTruthy();
  });

  it('builds the edited network without re-routing for the live preview', () => {
    const s: Scenario = { ...emptyScenario('t', { nNodes: base.nNodes, nEdges: base.nEdges }), edits: [{ id: 'j', kind: 'junction', node: 0, approaches: [{ edge: N_IN, banTurns: ['left'] }] }] };
    const r = applyScenario(base, s, { networkOnly: true });
    expect(r.dataset.fromHubPrevEdge.length).toBe(0);
    expect(Array.from(r.dataset.turnBans!)).toEqual([N_IN, E_OUT]);
  });

  it('shows which lanes reach an exit without a lane change', () => {
    const c = artContext(base);
    const f = reachability(c, E_OUT).features;
    expect(f.some((x) => x.properties.kind === 'reach-target')).toBe(true);
    const north = f.filter((x) => x.geometry.type === 'LineString' && x.properties.kind !== 'reach-target');
    // lane 1 of the north approach turns left into the exit; lane 0 must change lanes
    const n = north.filter((x) => x.properties.off !== undefined);
    expect(n.length).toBeGreaterThanOrEqual(6);
    expect(f.filter((x) => x.properties.kind === 'reach-bad').length).toBeGreaterThan(0);
    expect(f.filter((x) => x.properties.kind === 'reach-ok').length).toBeGreaterThan(0);
  });

  it('plans the lane a vehicle needs for its next turn and draws its trace', () => {
    const c = artContext(base);
    expect(plannedLanes(c, [N_IN, E_OUT])).toEqual([1, 1]);
    expect(plannedLanes(c, [N_IN, W_OUT])).toEqual([0, 0]);
    const t = vehicleTrace(c, [N_IN, E_OUT], 0, [{ lon: LON0, lat: LAT0 + 0.0005, n: 1 }]).features;
    expect(t.filter((x) => x.properties.kind === 'trace')).toHaveLength(2);
    expect(t.find((x) => x.properties.kind === 'trace-box')!.properties.label).toBe('1');
  });
});

const dir = 'public/data/bacolod/';
const haveBacolod = fs.existsSync(`${dir}mobility_network.bin`);
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

describe.skipIf(!haveBacolod)('lane detail on Bacolod', () => {
  it('builds the whole city quickly', () => {
    const ds = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8')));
    const t = Date.now();
    const c = artContext(ds);
    const bodies = roadBodies(c).features.length;
    const marks = approachMarkings(c).features;
    const plates = junctionPlates(c).features.length;
    const ms = Date.now() - t;
    expect(ms).toBeLessThan(8000);
    expect(bodies).toBeGreaterThan(15000);
    expect(plates).toBeGreaterThan(5000);
    expect(marks.filter((f) => f.properties.kind === 'arrow').length).toBeGreaterThan(10000);
    expect(marks.filter((f) => f.properties.kind === 'zebra').length).toBeGreaterThan(20);
    // Lacson St x Lizares Ave: a signal with two lanes on every approach
    const panels = signalPanels(c, [5721], 0, { split: () => false }).features;
    expect(panels.filter((f) => f.properties.kind === 'head').length).toBe(4);
  }, 60000);
});

describe('one-way roads and junction conflicts', () => {
  const base = plus();
  // one inventory segment per leg: edge 2k runs along the way (centre -> leg), 2k + 1 against it
  const link = parseEdgeInventoryLink({
    segments: 4,
    edge_segment: Array.from({ length: base.nEdges }, (_, e) => e >> 1),
    edge_dir: Array.from({ length: base.nEdges }, (_, e) => (e % 2 === 0 ? 1 : -1)),
  });
  const applyL = (edits: ScenarioEdit[]) =>
    applyScenario(base, { ...emptyScenario('t', { nNodes: base.nNodes, nEdges: base.nEdges }), edits }, { link, networkOnly: true }).dataset;
  const N_OUT = 0;

  it('a two-way road made one-way keeps its whole carriageway, centred, with no centre line', () => {
    const ds = applyL([{ id: 'd', kind: 'direction', segments: [0], flow: 'ab' }]);
    expect(ds.edgeLanes![N_OUT]).toBe(4);
    expect(ds.edgeCapacity[N_OUT]).toBeCloseTo(1200, 3);
    const net = LaneNetwork.fromDataset(ds);
    expect(net.oneWay[N_OUT]).toBe(1);
    expect(net.closed[N_IN]).toBe(1);
    const c = artContext(ds);
    const legs = roadBodies(c).features.filter((f) => (f.geometry as GeoJSON.LineString).coordinates.some(([, lat]) => lat > LAT0 + 0.0005));
    expect(legs).toHaveLength(1);
    expect(legs[0].properties).toMatchObject({ fwd: 4, bwd: 0, off: 0 });
  });

  it('no lanes one way makes the road one-way the other way, keeping its lanes', () => {
    const ds = applyL([{ id: 'm', kind: 'modify', segments: [0], lanesBwd: 0 }]);
    expect(ds.edgeLanes![N_OUT]).toBe(2);
    const net = LaneNetwork.fromDataset(ds);
    expect(net.closed[N_IN]).toBe(1);
    expect(net.oneWay[N_OUT]).toBe(1);
    const legs = roadBodies(artContext(ds)).features.filter((f) => (f.geometry as GeoJSON.LineString).coordinates.some(([, lat]) => lat > LAT0 + 0.0005));
    expect(legs.map((f) => [f.properties.fwd, f.properties.bwd])).toEqual([[2, 0]]);
  });

  it('tells crossing movements from ones that keep to their own side', () => {
    const net = LaneNetwork.fromDataset(base);
    const S_IN = 5;
    const W_IN = 7;
    expect(net.conflicts(N_IN, S_OUT, W_IN, E_OUT)).toBe(true); // crossing straight on
    expect(net.conflicts(N_IN, S_OUT, S_IN, N_OUT)).toBe(false); // opposing straight on
    expect(net.conflicts(N_IN, W_OUT, S_IN, N_OUT)).toBe(false); // right turn vs oncoming straight
    expect(net.conflicts(N_IN, E_OUT, S_IN, N_OUT)).toBe(true); // left turn across oncoming traffic
    expect(net.conflicts(N_IN, E_OUT, W_IN, E_OUT)).toBe(true); // both into the same exit
    expect(net.conflicts(N_IN, N_OUT, S_IN, W_OUT)).toBe(true); // a U-turn crosses everything
  });
});
