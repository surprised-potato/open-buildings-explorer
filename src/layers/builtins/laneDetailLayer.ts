/**
 * Lane detail (TM:PE-style): roads drawn with their lanes from SVG textures, junction plates, stop lines,
 * give-way teeth, zebra crossings and painted lane arrows; in the Plan view clickable junction sign clusters,
 * signal panels, lane reachability towards an exit and lane connections on hover; in Simulate live signal
 * panels and the followed vehicle's lane path. The drawing uses the network the simulation runs (the scenario
 * network in Plan), so lane counts, one-way changes, bans and controls show as soon as they are edited.
 */
import type maplibregl from 'maplibre-gl';
import type { LegendItem, TwinLayerDefinition } from '../types';
import { getPlanState, subscribePlan } from '../../scenario/store';
import { getActiveSimulation, type MobilitySimulation } from '../../utils/mobilitySim';
import type { MobilityDataset } from '../../utils/mobilityTypes';
import {
  approachMarkings,
  artContext,
  carriagewayOutlines,
  congestionTint,
  exitsOf,
  junctionHighlight,
  junctionPlates,
  junctionsIn,
  laneConnections,
  reachability,
  SIGN_SCALE,
  roadBodies,
  signalPanels,
  signClusters,
  vehicleTrace,
  type ArtContext,
  type FC,
  type SignalLive,
  type TurnName,
} from '../roadArt/geometry';
import { ensureSprites } from '../roadArt/sprites';
import { ARROW_PX_PER_M, ASPHALT, type ArtTheme } from '../roadArt/svg';

const SRC_BODY = 'la-bodies';
const SRC_PLATE = 'la-plates';
const SRC_MARK = 'la-marks';
const SRC_DYN = 'la-dynamic';

export const LANE_SIGN_LAYER = 'la-signs';
export const LANE_PANEL_LAYER = 'la-panels';
export const LANE_ARROW_LAYER = 'la-arrows';
export const LANE_PLATE_LAYER = 'la-plate';

const LAYERS = [
  'la-casing',
  'la-plate',
  'la-body',
  'la-tint',
  'la-zebra',
  'la-stop',
  'la-teeth',
  LANE_ARROW_LAYER,
  'la-hl-fill',
  'la-hl-line',
  'la-reach-target',
  'la-reach',
  'la-reach-heads',
  'la-reach-labels',
  'la-conn',
  'la-conn-bad',
  'la-conn-heads',
  'la-trace',
  'la-trace-boxes',
  LANE_PANEL_LAYER,
  LANE_SIGN_LAYER,
] as const;

export const LANE_DETAIL_LEGEND: LegendItem[] = [
  { label: 'Allowed turn (sign, connection)', color: '#4cc52f', shape: 'circle' },
  { label: 'Banned turn', color: '#d32020', shape: 'circle' },
  { label: 'Lane reaches the exit', color: '#7fe050', shape: 'line' },
  { label: 'Lane needs a lane change', color: '#c0262d', shape: 'line' },
  { label: 'Selected junction', color: '#f97316', shape: 'circle' },
];

const EMPTY: FC = { type: 'FeatureCollection', features: [] };
const MIN_ZOOM = 15.5;
const ARROW_ZOOM = 17;
const SIGN_ZOOM = 16;
const PANEL_TEXT_PX = 12;

/** Map zoom expression: `metres` (an expression or number) in screen pixels at the place's latitude. */
function metresPx(lat: number, metres: unknown, extraPx = 0): maplibregl.ExpressionSpecification {
  const c = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / 512;
  // a constant added at both stops stays exact under base-2 interpolation: A * 2^(z - 10) + extra
  const at = (z: number) => (extraPx ? ['+', ['*', metres, 2 ** z / c], extraPx] : ['*', metres, 2 ** z / c]);
  return ['interpolate', ['exponential', 2], ['zoom'], 10, at(10), 24, at(24)] as unknown as maplibregl.ExpressionSpecification;
}

// ------------------------------------------------------------------ which network

let viewIsPlan = false;
/** Called by the app when the Plan view opens or closes. */
export function setLaneDetailPlanView(on: boolean): void {
  viewIsPlan = on;
}

function currentDataset(): MobilityDataset | null {
  const st = getPlanState();
  // while a live edit waits for re-routing, draw the quick network-only preview
  const plan = (st.pending ? st.preview?.dataset : null) ?? st.applied?.dataset ?? st.base;
  if (viewIsPlan && plan) return plan;
  const sim = getActiveSimulation();
  return sim?.dataset ?? plan ?? null;
}

// ------------------------------------------------------------------ static sources (per dataset)

const staticCache = new WeakMap<MobilityDataset, { bodies: FC; plates: FC; marks: FC }>();
function staticOf(c: ArtContext) {
  let s = staticCache.get(c.ds);
  if (!s) {
    s = { bodies: roadBodies(c), plates: junctionPlates(c), marks: approachMarkings(c) };
    staticCache.set(c.ds, s);
  }
  return s;
}

// ------------------------------------------------------------------ dynamic source

interface LiveInput {
  sim: MobilitySimulation | null;
  trace: FC | null;
  tint: FC['features'];
}
let live: LiveInput = { sim: null, trace: null, tint: [] };

function bannedTurns(c: ArtContext, e: number): TurnName[] {
  const names: TurnName[] = [];
  const NAME: TurnName[] = ['straight', 'right', 'left', 'u'];
  for (const { exit, turn } of exitsOf(c, e)) if (c.net.isTurnBanned(e, exit)) names.push(NAME[turn]);
  return names;
}

/** Signal junction nodes whose split-head mode is on in the scenario. */
function splitNodes(): Set<number> {
  const out = new Set<number>();
  for (const e of getPlanState().scenario?.edits ?? []) if (e.kind === 'junction' && e.enabled !== false && e.signalMode === 'split') out.add(e.node);
  return out;
}

function liveSignal(c: ArtContext, sim: MobilitySimulation, node: number, edge: number): SignalLive | null {
  const jid = sim.junctionIdAtNode(node);
  if (jid === null) return null;
  const snap = sim.getJunctionSnapshot(jid);
  const cfg = c.signals.get(node);
  if (!snap || !cfg) return null;
  const ap = cfg.approaches.find((a) => a.edgeId === edge);
  if (!ap) return null;
  const active = ap.phaseIdx === snap.activePhaseIdx;
  const aspect = active ? snap.activeAspect : 'red';
  return { aspect, counter: active ? `${Math.max(0, Math.round(snap.phaseRemainingSec))}s` : 'WAIT' };
}

function plannedGreen(c: ArtContext, node: number, edge: number): number | null {
  const cfg = c.signals.get(node);
  const ap = cfg?.approaches.find((a) => a.edgeId === edge);
  if (!cfg || !ap) return null;
  const edit = getPlanState().scenario?.edits.find((e) => e.kind === 'junction' && e.node === node && e.enabled !== false);
  const g = edit && edit.kind === 'junction' ? edit.greenSplitsSec?.[ap.phaseIdx] : undefined;
  return g ?? cfg.phases[ap.phaseIdx]?.fixedGreenSec ?? null;
}

function dynamicFeatures(map: maplibregl.Map, c: ArtContext): FC {
  const st = getPlanState();
  const zoom = map.getZoom();
  const bearing = map.getBearing();
  const b = map.getBounds();
  const bbox: [number, number, number, number] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  const features: FC['features'] = [];
  const inPlan = viewIsPlan && st.scenario !== null;

  if (inPlan && st.link) {
    // edited roads (violet), the hovered road and the selection, as outlines under the road bodies
    const result = st.pending ? st.preview : st.applied;
    const edited = new Set<number>();
    for (const e of st.scenario?.edits ?? []) {
      if (e.enabled === false || (e.kind !== 'modify' && e.kind !== 'direction' && e.kind !== 'close')) continue;
      for (const x of result?.diagnostics.editEdges[e.id] ?? []) edited.add(x);
      if ('segments' in e) for (const sg of e.segments ?? []) for (const x of st.link.segmentEdges(sg)) edited.add(x);
    }
    features.push(...carriagewayOutlines(c, edited, 'out-edited'));
    if (st.hoverSegment !== null && !st.picked.includes(st.hoverSegment)) features.push(...carriagewayOutlines(c, st.link.segmentEdges(st.hoverSegment), 'out-hover'));
    const sel: number[] = [];
    for (const sg of st.picked) sel.push(...st.link.segmentEdges(sg));
    features.push(...carriagewayOutlines(c, sel, 'out-selected'));
  }

  if (inPlan) {
    const nodes = new Set<number>();
    if (zoom >= SIGN_ZOOM) {
      for (const e of st.scenario?.edits ?? []) if ((e.kind === 'junction' || e.kind === 'signal') && e.enabled !== false) nodes.add(e.node);
      // with the Junction tool, junctions in view show their signs so they can be clicked
      if (st.tool === 'junction' && zoom >= 18.2) for (const n of junctionsIn(c, bbox, 16)) nodes.add(n);
    }
    if (st.pickedNode !== null) nodes.add(st.pickedNode);
    features.push(...signClusters(c, nodes, { bans: (e) => bannedTurns(c, e) }, bearing).features);
    if (st.pickedNode !== null) features.push(...junctionHighlight(c, st.pickedNode).features);
    if (st.reachTarget !== null && st.reachTarget < c.ds.nEdges) features.push(...reachability(c, st.reachTarget).features);
    if (st.hoverApproach !== null && st.hoverApproach < c.ds.nEdges) features.push(...laneConnections(c, st.hoverApproach).features);
  }

  if (zoom >= SIGN_ZOOM) {
    const sigNodes = [...c.signals.keys()].filter((n) => {
      const lon = c.ds.nodeLon[n];
      const lat = c.ds.nodeLat[n];
      return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
    });
    const split = splitNodes();
    const sim = live.sim;
    features.push(
      ...signalPanels(c, sigNodes, bearing, {
        split: (n) => split.has(n),
        live: sim && sim.dataset === c.ds ? (n, e) => liveSignal(c, sim, n, e) : undefined,
        greenSec: (n, e) => plannedGreen(c, n, e),
      }).features
    );
  }
  if (live.trace) features.push(...live.trace.features);
  features.push(...live.tint);
  return { type: 'FeatureCollection', features };
}

// ------------------------------------------------------------------ map wiring

interface MapState {
  ready: boolean;
  theme: ArtTheme;
  ds: MobilityDataset | null;
  visible: boolean;
  loading: boolean;
}
const mapStates = new WeakMap<maplibregl.Map, MapState>();

/** Whether the lane drawing is on for this map (other layers step aside at close zoom). */
export function laneDetailVisible(map: maplibregl.Map): boolean {
  return Boolean(mapStates.get(map)?.visible);
}

function setData(map: maplibregl.Map, id: string, data: FC) {
  // a map that was removed (place change, React remount) has no style left; nothing to update
  if (!(map as unknown as { style?: unknown }).style) return;
  (map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData(data as never);
}

/** Recompute what changed: the static sources when the network changed, the dynamic source always. */
export function refreshLaneDetail(map: maplibregl.Map): void {
  const ms = mapStates.get(map);
  if (!ms?.ready || !ms.visible || !(map as unknown as { style?: unknown }).style) return;
  const ds = currentDataset();
  if (!ds) return;
  const c = artContext(ds);
  if (ms.ds !== ds) {
    ms.ds = ds;
    const s = staticOf(c);
    setData(map, SRC_BODY, s.bodies);
    setData(map, SRC_PLATE, s.plates);
    setData(map, SRC_MARK, s.marks);
    applyScale(map, c.lat0);
  }
  if (map.getZoom() >= MIN_ZOOM - 0.5) setData(map, SRC_DYN, dynamicFeatures(map, c));
}

let tickAt = 0;
/**
 * Called from the simulation frame loop: refreshes the live signal panels and the followed vehicle's trace
 * about once a second. `followed` is the followed vehicle's slot, if any.
 */
export function laneDetailTick(map: maplibregl.Map, sim: MobilitySimulation | null, followed: { index: number; serial?: number } | null): void {
  const now = performance.now();
  if (now - tickAt < 1000) return;
  tickAt = now;
  live.sim = sim;
  live.trace = null;
  const ms = mapStates.get(map);
  live.tint =
    sim && ms?.ds === sim.dataset && map.getZoom() >= MIN_ZOOM
      ? (() => {
          const b = map.getBounds();
          return congestionTint(artContext(sim.dataset), sim.getEdgeLoad().vc, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        })()
      : [];
  if (sim && followed) {
    const rc = sim.getAgentRouteCursor(followed.index, followed.serial);
    const pos = sim.getAgentPosition(followed.index, followed.serial);
    if (rc && pos) {
      traceSamples = traceSamples.filter((s) => s.serial === followed.serial && s.index === followed.index).slice(-5);
      traceSamples.push({ index: followed.index, serial: followed.serial, lon: pos[0], lat: pos[1], n: (traceSamples[traceSamples.length - 1]?.n ?? 0) + 1 });
      if (sim.dataset === mapStates.get(map)?.ds) {
        live.trace = vehicleTrace(artContext(sim.dataset), rc.route, rc.cursor, traceSamples.map((s) => ({ lon: s.lon, lat: s.lat, n: s.n })));
      }
    }
  } else {
    traceSamples = [];
  }
  if (map.getZoom() >= MIN_ZOOM || live.trace) refreshLaneDetail(map);
}
let traceSamples: Array<{ index: number; serial?: number; lon: number; lat: number; n: number }> = [];

function applyScale(map: maplibregl.Map, lat: number) {
  if (!map.getLayer('la-body')) return;
  map.setPaintProperty('la-body', 'line-width', metresPx(lat, ['get', 'w']));
  map.setPaintProperty('la-body', 'line-offset', metresPx(lat, ['get', 'off']));
  // outlines: the body plus a rim that stays visible when zoomed out (at least 3 px each side)
  map.setPaintProperty('la-casing', 'line-width', metresPx(lat, ['get', 'w'], 7));
  map.setPaintProperty('la-casing', 'line-offset', metresPx(lat, ['get', 'off']));
  map.setPaintProperty('la-zebra', 'line-width', metresPx(lat, 3));
  map.setPaintProperty('la-tint', 'line-width', metresPx(lat, ['get', 'w']));
  map.setPaintProperty('la-tint', 'line-offset', metresPx(lat, ['get', 'off']));
  map.setPaintProperty('la-stop', 'line-width', metresPx(lat, 0.5));
  map.setPaintProperty('la-teeth', 'line-width', metresPx(lat, 0.7));
  map.setLayoutProperty(LANE_ARROW_LAYER, 'icon-size', metresPx(lat, 1 / ARROW_PX_PER_M));
  map.setPaintProperty('la-reach', 'line-offset', metresPx(lat, ['get', 'off']));
  map.setPaintProperty('la-trace', 'line-offset', metresPx(lat, ['get', 'off']));
}

const kind = ['get', 'kind'] as unknown as maplibregl.ExpressionSpecification;

/**
 * A [x, y] offset property. Placement sees the array; queryRenderedFeatures re-evaluates layout on features
 * decoded from the tile, where arrays come back as JSON strings, so those fall back to [0, 0] instead of
 * logging a type error on every hover.
 */
const offsetExpr = (prop: string) =>
  ['case', ['==', ['typeof', ['get', prop]], 'array<number, 2>'], ['get', prop], ['literal', [0, 0]]] as unknown as maplibregl.ExpressionSpecification;

const stripExpr = (theme: ArtTheme) =>
  ['concat', 'la-lanes-', ['to-string', ['get', 'fwd']], '-', ['to-string', ['get', 'bwd']], '-', theme[0]] as unknown as maplibregl.ExpressionSpecification;

function addLayers(map: maplibregl.Map, theme: ArtTheme) {
  for (const id of [SRC_BODY, SRC_PLATE, SRC_MARK, SRC_DYN]) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY as never });
  map.addLayer({
    id: 'la-casing',
    type: 'line',
    source: SRC_DYN,
    filter: ['in', kind, ['literal', ['out-edited', 'out-hover', 'out-selected']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['match', kind, 'out-selected', '#38bdf8', 'out-hover', '#e2e8f0', '#a78bfa'],
      'line-opacity': ['match', kind, 'out-hover', 0.55, 1],
      'line-width': 6,
    },
  });
  map.addLayer({ id: 'la-plate', type: 'fill', source: SRC_PLATE, minzoom: MIN_ZOOM, paint: { 'fill-color': ASPHALT[theme], 'fill-opacity': 0.98 } });
  map.addLayer({
    id: 'la-body',
    type: 'line',
    source: SRC_BODY,
    minzoom: MIN_ZOOM,
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-pattern': stripExpr(theme),
      'line-width': 4,
      'line-opacity': ['case', ['==', ['get', 'open'], 1], 1, 0.45],
    },
  });
  map.addLayer({
    id: 'la-tint',
    type: 'line',
    source: SRC_DYN,
    minzoom: MIN_ZOOM,
    filter: ['==', kind, 'tint'],
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-color': ['interpolate', ['linear'], ['get', 'vc'], 0.35, '#22c55e', 0.7, '#eab308', 0.95, '#f97316', 1.2, '#dc2626'],
      'line-opacity': ['interpolate', ['linear'], ['get', 'vc'], 0.35, 0.18, 1, 0.42],
      'line-width': 4,
    },
  });
  map.addLayer({ id: 'la-zebra', type: 'line', source: SRC_MARK, minzoom: ARROW_ZOOM - 0.5, filter: ['==', kind, 'zebra'], paint: { 'line-pattern': 'la-zebra', 'line-width': 4 } });
  map.addLayer({ id: 'la-stop', type: 'line', source: SRC_MARK, minzoom: MIN_ZOOM + 0.5, filter: ['==', kind, 'stopline'], paint: { 'line-color': '#f8fafc', 'line-width': 2 } });
  map.addLayer({ id: 'la-teeth', type: 'line', source: SRC_MARK, minzoom: ARROW_ZOOM - 0.5, filter: ['==', kind, 'teeth'], paint: { 'line-pattern': 'la-teeth', 'line-width': 2 } });
  map.addLayer({
    id: LANE_ARROW_LAYER,
    type: 'symbol',
    source: SRC_MARK,
    minzoom: ARROW_ZOOM,
    filter: ['==', kind, 'arrow'],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-rotate': ['get', 'rot'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': 1,
    },
  });
  map.addLayer({ id: 'la-hl-fill', type: 'fill', source: SRC_DYN, filter: ['==', kind, 'highlight'], paint: { 'fill-pattern': 'la-boxgrid', 'fill-opacity': 0.9 } });
  map.addLayer({ id: 'la-hl-line', type: 'line', source: SRC_DYN, filter: ['==', kind, 'highlight'], paint: { 'line-color': '#f97316', 'line-width': 4 } });
  map.addLayer({
    id: 'la-reach-target',
    type: 'line',
    source: SRC_DYN,
    filter: ['==', kind, 'reach-target'],
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#7fe050', 'line-width': 6 },
  });
  map.addLayer({
    id: 'la-reach',
    type: 'line',
    source: SRC_DYN,
    filter: ['in', kind, ['literal', ['reach-ok', 'reach-bad']]],
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': ['match', kind, 'reach-bad', '#c0262d', '#7fe050'], 'line-width': 3.5, 'line-dasharray': [0.6, 1.6] },
  });
  map.addLayer({
    id: 'la-reach-heads',
    type: 'symbol',
    source: SRC_DYN,
    filter: ['in', kind, ['literal', ['reach-ok-head', 'reach-bad-head', 'reach-target-head']]],
    layout: {
      'icon-image': ['match', kind, 'reach-bad-head', 'la-head-red', 'la-head-green'],
      'icon-rotate': ['get', 'rot'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['match', kind, 'reach-target-head', 0.9, 0.6],
    },
  });
  map.addLayer({
    id: 'la-reach-labels',
    type: 'symbol',
    source: SRC_DYN,
    filter: ['==', kind, 'reach-label'],
    layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': [0, -1.6], 'text-allow-overlap': true },
    paint: { 'text-color': '#38bdf8', 'text-halo-color': '#0b1220', 'text-halo-width': 1.8 },
  });
  map.addLayer({
    id: 'la-conn',
    type: 'line',
    source: SRC_DYN,
    filter: ['==', kind, 'conn-ok'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#7fe050', 'line-width': 3 },
  });
  map.addLayer({
    id: 'la-conn-bad',
    type: 'line',
    source: SRC_DYN,
    filter: ['==', kind, 'conn-bad'],
    layout: { 'line-join': 'round' },
    paint: { 'line-color': '#c0262d', 'line-width': 3, 'line-dasharray': [1, 1.2] },
  });
  map.addLayer({
    id: 'la-conn-heads',
    type: 'symbol',
    source: SRC_DYN,
    filter: ['in', kind, ['literal', ['conn-ok-head', 'conn-bad-head']]],
    layout: {
      'icon-image': ['match', kind, 'conn-bad-head', 'la-head-red', 'la-head-green'],
      'icon-rotate': ['get', 'rot'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': 0.5,
    },
  });
  map.addLayer({
    id: 'la-trace',
    type: 'line',
    source: SRC_DYN,
    filter: ['==', kind, 'trace'],
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#111827', 'line-width': 3.5, 'line-dasharray': [0.8, 1.4] },
  });
  map.addLayer({
    id: 'la-trace-boxes',
    type: 'symbol',
    source: SRC_DYN,
    filter: ['==', kind, 'trace-box'],
    layout: { 'icon-image': 'la-trace', 'icon-size': 0.8, 'icon-allow-overlap': true, 'text-field': ['get', 'label'], 'text-size': 11, 'text-allow-overlap': true },
    paint: { 'text-color': '#111827' },
  });
  map.addLayer({
    id: LANE_PANEL_LAYER,
    type: 'symbol',
    source: SRC_DYN,
    filter: ['in', kind, ['literal', ['head', 'counter', 'mode']]],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-offset': offsetExpr('off'),
      'icon-size': 1,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['coalesce', ['get', 'label'], ''],
      'text-size': PANEL_TEXT_PX,
      'text-offset': offsetExpr('toff'),
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#e2e8f0' },
  });
  map.addLayer({
    id: LANE_SIGN_LAYER,
    type: 'symbol',
    source: SRC_DYN,
    filter: ['==', kind, 'sign'],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-offset': offsetExpr('off'),
      'icon-size': SIGN_SCALE,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
}

function setVisible(map: maplibregl.Map, visible: boolean) {
  for (const id of LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}

const wired = new WeakSet<maplibregl.Map>();
function wire(map: maplibregl.Map) {
  if (wired.has(map)) return;
  wired.add(map);
  let pending = 0;
  const later = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => refreshLaneDetail(map));
  };
  map.on('moveend', later);
  map.on('rotateend', later);
  subscribePlan(later);
}

/** Roads with their lanes, painted arrows, junction signs and signal panels. */
export const laneDetailLayer: TwinLayerDefinition = {
  id: 'lane-detail',
  name: 'Lane Detail',
  description: 'Roads drawn lane by lane with painted turn arrows, stop lines, junction signs and signal panels (zoom 16 and closer).',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 1,
  legend: LANE_DETAIL_LEGEND,
  maplibre(ctx) {
    const { map, visible, theme } = ctx;
    const artTheme: ArtTheme = theme === 'light' ? 'light' : 'dark';
    let ms = mapStates.get(map);
    if (!ms) {
      if (!visible) return [];
      ms = { ready: false, theme: artTheme, ds: null, visible, loading: false };
      mapStates.set(map, ms);
    }
    ms.visible = visible;
    const state = ms;
    if (!map.getLayer('la-body') && state.ready) state.ready = false; // style reloaded
    if (!state.ready) {
      if (state.loading) return [];
      state.loading = true;
      void ensureSprites(map, artTheme)
        .then(() => {
          if (!map.getLayer('la-body')) addLayers(map, artTheme);
          state.ready = true;
          state.theme = artTheme;
          state.ds = null;
          wire(map);
          setVisible(map, state.visible);
          for (const id of LAYERS) if (map.getLayer(id)) map.moveLayer(id);
          refreshLaneDetail(map);
        })
        .finally(() => {
          state.loading = false;
        });
      return [];
    }
    if (state.theme !== artTheme) {
      state.theme = artTheme;
      void ensureSprites(map, artTheme).then(() => {
        if (!map.getLayer('la-body') || state.theme !== artTheme) return;
        map.setPaintProperty('la-body', 'line-pattern', stripExpr(artTheme));
        map.setPaintProperty('la-plate', 'fill-color', ASPHALT[artTheme]);
      });
    }
    setVisible(map, visible);
    for (const id of LAYERS) if (map.getLayer(id)) map.moveLayer(id);
    if (visible) refreshLaneDetail(map);
    return [];
  },
};
