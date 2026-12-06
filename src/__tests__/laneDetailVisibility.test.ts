/**
 * The Lane Detail toggle: on draws the lane roads and junctions (loading the network itself when no view or
 * simulation has), off hides every la-* layer, and a place change leaves nothing of the old network drawn.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type maplibregl from 'maplibre-gl';
import { modeT0Sec } from '../scenario/modeSpeeds';
import { computePolylineCumFractions } from '../utils/mobilityLoader';
import type { MobilityDataset, MobilityZonesMetadata } from '../utils/mobilityTypes';

const plan = vi.hoisted(() => ({
  state: { base: null as unknown, loadError: null as string | null, pending: false, preview: null, applied: null, scenario: null, link: null, edits: [] } as Record<string, unknown>,
  listeners: new Set<() => void>(),
  network: null as unknown,
}));

vi.mock('../scenario/store', () => ({
  getPlanState: () => plan.state,
  subscribePlan: (fn: () => void) => {
    plan.listeners.add(fn);
    return () => plan.listeners.delete(fn);
  },
  ensurePlanData: vi.fn(async () => {
    const ds = plan.network as { nEdges: number } | null;
    // the inventory link: edge e is on segment e >> 1 (both halves of a road share it); segment 0 is a bridge
    const link = ds ? { segments: ds.nEdges / 2, edgeSegment: Int32Array.from({ length: ds.nEdges }, (_, e) => e >> 1), edgeDir: new Int8Array(ds.nEdges), segmentEdges: () => [] } : null;
    plan.state = { ...plan.state, base: plan.network, link, inventory: ds ? { columns: { bridge: [1, 0, 0, 0] } } : null };
  }),
}));
vi.mock('../layers/roadArt/sprites', async (orig) => ({
  ...(await orig<typeof import('../layers/roadArt/sprites')>()),
  ensureSprites: vi.fn(async () => undefined),
}));

import { ensurePlanData } from '../scenario/store';
import { bridgeFlags, laneDetailLayer, laneDetailVisible, laneRoadAt, refreshLaneDetail } from '../layers/builtins/laneDetailLayer';

const LON0 = 122.95;
const LAT0 = 10.67;
const STEP = 0.001;

/** A plus junction with two lanes each way. */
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
    edgeCapacity: new Float32Array(nEdges).fill(600),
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

interface FakeLayer {
  id: string;
  source: string;
  layout: Record<string, unknown>;
  filter?: unknown;
}

/** Just enough of a MapLibre map: layers in order, GeoJSON sources holding their data, the camera. */
function fakeMap() {
  const layers: FakeLayer[] = [];
  const data = new Map<string, { features: unknown[] }>();
  const map = {
    style: {},
    getStyle: () => ({ layers: layers.map((l) => ({ ...l })) }),
    getLayer: (id: string) => layers.find((l) => l.id === id),
    addLayer: (l: { id: string; source: string; layout?: Record<string, unknown>; filter?: unknown }) => layers.push({ id: l.id, source: l.source, layout: { ...(l.layout ?? {}) }, filter: l.filter }),
    setFilter: (id: string, f: unknown) => {
      const l = layers.find((x) => x.id === id);
      if (l) l.filter = f;
    },
    removeLayer: (id: string) => layers.splice(layers.findIndex((l) => l.id === id), 1),
    moveLayer: (id: string) => layers.push(...layers.splice(layers.findIndex((l) => l.id === id), 1)),
    setLayoutProperty: (id: string, k: string, v: unknown) => {
      const l = layers.find((x) => x.id === id);
      if (l) l.layout[k] = v;
    },
    setPaintProperty: () => undefined,
    addSource: (id: string, s: { data: { features: unknown[] } }) => data.set(id, s.data),
    getSource: (id: string) => (data.has(id) ? { setData: (d: { features: unknown[] }) => data.set(id, d) } : undefined),
    getZoom: () => 17,
    getBearing: () => 0,
    getBounds: () => ({ getWest: () => LON0 - 0.01, getSouth: () => LAT0 - 0.01, getEast: () => LON0 + 0.01, getNorth: () => LAT0 + 0.01 }),
    on: () => undefined,
    // every point is over edge 2's lane body (segment 1)
    queryRenderedFeatures: (_p: unknown, o?: { layers?: string[] }) =>
      (o?.layers ?? []).some((id) => id.startsWith('la-w-body-')) ? [{ properties: { edge: 2 } }] : [],
  };
  const laLayers = () => layers.filter((l) => l.id.startsWith('la-'));
  const drawn = () => laLayers().filter((l) => l.layout.visibility !== 'none');
  const features = (src: string) => data.get(src)?.features.length ?? 0;
  return { map: map as unknown as maplibregl.Map, laLayers, drawn, features, layer: (id: string) => layers.find((l) => l.id === id) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const toggle = (map: maplibregl.Map, visible: boolean, terrainEnabled = false) =>
  laneDetailLayer.maplibre!({ map, visible, theme: 'dark', opacity: 1, terrainEnabled } as unknown as Parameters<NonNullable<typeof laneDetailLayer.maplibre>>[0]);

describe('Lane Detail toggle', () => {
  beforeEach(() => {
    plan.network = plus();
    plan.state = { ...plan.state, base: null, link: null, inventory: null, applied: null, preview: null, scenario: null, loadError: null };
    vi.mocked(ensurePlanData).mockClear();
  });

  it('loads the network when switched on in Explore, and shows and hides every lane layer', async () => {
    const f = fakeMap();
    toggle(f.map, true);
    await flush(); // sprites, then the layers are added; no network yet, so it is requested
    expect(ensurePlanData).toHaveBeenCalled();
    await flush();
    toggle(f.map, true); // the store's notification re-applies the scene
    expect(laneDetailVisible(f.map)).toBe(true);
    expect(f.features('la-bodies')).toBeGreaterThan(0);
    expect(f.features('la-paving')).toBeGreaterThan(0);
    expect(f.laLayers().some((l) => l.id.startsWith('la-w-body-'))).toBe(true);
    // the bridge (segment 0) is drawn with its deck and railings, and they toggle with the rest
    expect(f.features('la-bridges')).toBe(4);
    expect(f.laLayers().some((l) => l.id.startsWith('la-w-deck-'))).toBe(true);
    expect(f.laLayers().some((l) => l.id === 'la-rail')).toBe(true);
    expect(f.drawn().length).toBe(f.laLayers().length);

    for (let i = 0; i < 3; i += 1) {
      toggle(f.map, false);
      expect(laneDetailVisible(f.map)).toBe(false);
      expect(f.drawn()).toEqual([]);
      toggle(f.map, true);
      expect(f.drawn().length).toBe(f.laLayers().length);
    }
  });

  it('clears the previous network on a place change instead of leaving it drawn', async () => {
    const f = fakeMap();
    toggle(f.map, true);
    await flush();
    await flush();
    toggle(f.map, true);
    expect(f.features('la-bodies')).toBeGreaterThan(0);

    // place change: the plan store resets; the new place's network has not arrived yet
    plan.network = null;
    plan.state = { ...plan.state, base: null };
    refreshLaneDetail(f.map);
    for (const src of ['la-bodies', 'la-plates', 'la-paving', 'la-marks', 'la-dynamic', 'la-bridges']) expect(f.features(src)).toBe(0);
    expect(ensurePlanData).toHaveBeenCalledTimes(2);
  });

  it('turns a click on the drawn lanes into that road, only while Lane Detail is on', async () => {
    const f = fakeMap();
    toggle(f.map, true);
    await flush();
    await flush();
    toggle(f.map, true);
    plan.state = { ...plan.state, inventory: { columns: { way: [10, 11, 12, 13], name: { values: ['', 'Lacson Street'], index: [0, 1, 0, 0] }, bridge: [1, 0, 0, 0] } } };
    expect(laneRoadAt(f.map, [5, 5])).toMatchObject({ seg: 1, way: 11, name: 'Lacson Street', bridge: 0 });
    toggle(f.map, false);
    expect(laneRoadAt(f.map, [5, 5])).toBeNull();
  });

  it('flags inventory bridges, edges split off them, and new roads drawn as bridges', async () => {
    await ensurePlanData('/');
    const base = plan.network as MobilityDataset;
    expect(Array.from(bridgeFlags(base)!)).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
    // a scenario network with three appended edges: one split off edge 0, two of a new bridge
    const ds = { ...base, nEdges: base.nEdges + 3 } as MobilityDataset;
    plan.state = {
      ...plan.state,
      applied: { dataset: ds, diagnostics: { appendedFrom: [0, -1, -1], editEdges: { b: [base.nEdges + 1, base.nEdges + 2] } } },
      scenario: { edits: [{ id: 'b', kind: 'addRoad', structure: 'bridge' }] },
    };
    expect(Array.from(bridgeFlags(ds)!.slice(base.nEdges))).toEqual([1, 1, 1]);
    plan.state = { ...plan.state, scenario: { edits: [{ id: 'b', kind: 'addRoad', structure: 'road' }] } };
    expect(Array.from(bridgeFlags(ds)!.slice(base.nEdges))).toEqual([1, 0, 0]);
  });

  it('decks an inferred bridge only on edges its span covers at least half of', async () => {
    await ensurePlanData('/');
    const base = plan.network as MobilityDataset; // legs of about 110 m
    plan.state = {
      ...plan.state,
      inventory: { columns: { bridge: [1, 1, 0, 0] }, bridges: [{ src: 'inferred', segments: [1], length_m: 24 }, { src: 'inferred', segments: [0], length_m: 80 }] },
    };
    // segment 0: an 80 m span on a 110 m edge is decked; segment 1: a 24 m span on a 110 m edge is not
    expect(Array.from(bridgeFlags(base)!.slice(0, 4))).toEqual([1, 1, 0, 0]);
  });

  it('over 3D terrain hides the flat bridge drawing and leaves bridge edges out of the lanes, and puts them back', async () => {
    const f = fakeMap();
    toggle(f.map, true);
    await flush();
    await flush();
    toggle(f.map, true);
    const deckIds = f.laLayers().filter((l) => l.id.startsWith('la-w-deck-') || l.id === 'la-rail').map((l) => l.id);
    const bodyIds = f.laLayers().filter((l) => l.id.startsWith('la-w-body-')).map((l) => l.id);
    expect(deckIds.length).toBeGreaterThan(0);
    toggle(f.map, true, true);
    for (const id of deckIds) expect(f.layer(id)!.layout.visibility).toBe('none');
    // segment 0 is a bridge: edges 0 and 1 leave the bodies
    expect(JSON.stringify(f.layer(bodyIds[0])!.filter)).toContain('[0,1]');
    toggle(f.map, true, false);
    for (const id of deckIds) expect(f.layer(id)!.layout.visibility).toBe('visible');
    expect(JSON.stringify(f.layer(bodyIds[0])!.filter)).not.toContain('literal');
  });
});
