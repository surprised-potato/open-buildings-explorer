/**
 * Lane detail (TM:PE-style): roads drawn with their lanes from SVG textures, junction plates, stop lines,
 * give-way teeth, zebra crossings and painted lane arrows; in the Plan view clickable junction sign clusters,
 * signal panels, lane reachability towards an exit and lane connections on hover; in Simulate live signal
 * panels and the followed vehicle's lane path. The drawing uses the network the simulation runs (the scenario
 * network in Plan), so lane counts, one-way changes, bans and controls show as soon as they are edited.
 */
import type maplibregl from 'maplibre-gl';
import type { LegendItem, TwinLayerDefinition } from '../types';
import { ensurePlanData, getPlanState, subscribePlan } from '../../scenario/store';
import { DATA_BASE } from '../../utils/appBase';
import { decodeSegment } from '../../utils/roadInventory';
import { getActiveSimulation, type MobilitySimulation } from '../../utils/mobilitySim';
import type { MobilityDataset } from '../../utils/mobilityTypes';
import {
  approachMarkings,
  artContext,
  bridgeDecks,
  carriagewayOutlines,
  congestionTint,
  exitsOf,
  junctionHighlight,
  junctionPaving,
  widthClass,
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
import { ARROW_PX_PER_M, ASPHALT, DECK, RAIL, type ArtTheme } from '../roadArt/svg';

const SRC_BODY = 'la-bodies';
const SRC_PLATE = 'la-plates';
const SRC_PAVE = 'la-paving';
const SRC_MARK = 'la-marks';
const SRC_DYN = 'la-dynamic';
const SRC_BRIDGE = 'la-bridges';
const ALL_SOURCES = [SRC_BODY, SRC_PLATE, SRC_PAVE, SRC_MARK, SRC_DYN, SRC_BRIDGE];

export const LANE_SIGN_LAYER = 'la-signs';
export const LANE_PANEL_LAYER = 'la-panels';
export const LANE_ARROW_LAYER = 'la-arrows';
export const LANE_PLATE_LAYER = 'la-plate';

const LAYERS = [
  'la-plate',
  'la-rail-under',
  'la-rail',
  'la-fillet',
  'la-zebra',
  'la-guide',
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
  { label: 'Bridge deck and railings', color: DECK.dark, shape: 'line' },
];

const EMPTY: FC = { type: 'FeatureCollection', features: [] };
const MIN_ZOOM = 15.5;
const ARROW_ZOOM = 17;
const SIGN_ZOOM = 16;
const GUIDE_ZOOM = 17.5;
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

/** Neighbouring LGUs whose simulation runs in view: their roads and signal panels are drawn too. */
let liveExtras: Array<{ ds: MobilityDataset; sim: MobilitySimulation | null }> = [];

/** Set the LGUs drawn beside the active one (the other simulations in view); redraws when the set changed. */
export function setLaneDetailExtras(map: maplibregl.Map, list: Array<{ ds: MobilityDataset; sim: MobilitySimulation | null }>): void {
  const same = list.length === liveExtras.length && list.every((x, i) => x.ds === liveExtras[i].ds);
  liveExtras = list;
  if (!same && map.getZoom() >= MIN_ZOOM - 0.5) refreshLaneDetail(map);
}

const staticCache = new WeakMap<MobilityDataset, { bodies: FC; plates: FC; paving: FC; marks: FC }>();
function staticOf(c: ArtContext) {
  let s = staticCache.get(c.ds);
  if (!s) {
    s = { bodies: roadBodies(c), plates: junctionPlates(c), paving: junctionPaving(c), marks: approachMarkings(c) };
    staticCache.set(c.ds, s);
  }
  return s;
}

// ------------------------------------------------------------------ bridges

const NO_BRIDGES: FC = EMPTY;
const bridgeCache = new WeakMap<MobilityDataset, { key: unknown[]; flags: Uint8Array | null; fc: FC }>();

/**
 * Which edges of `ds` are bridges: inventory segments flagged `bridge` (through the edge link; an inferred
 * bridge only on edges no longer than twice its span), edges a
 * scenario split off such an edge, and the new edges of a Plan "new road" drawn as a bridge. Null when the
 * network is not the active place's (no inventory to ask).
 */
export function bridgeFlags(ds: MobilityDataset): Uint8Array | null {
  const st = getPlanState();
  const { base, link, inventory } = st;
  if (!base || !link || !inventory || link.edgeSegment.length !== base.nEdges || ds.nEdges < base.nEdges) return null;
  const col = inventory.columns.bridge;
  if (!Array.isArray(col)) return null;
  const result = [st.applied, st.preview].find((r) => r?.dataset === ds) ?? null;
  // an inferred bridge is a short span on a possibly long segment: deck only edges it covers at least half of
  const inferredSpan = new Map<number, number>();
  for (const b of inventory.bridges ?? []) if (b.src === 'inferred') for (const sg of b.segments) inferredSpan.set(sg, Math.max(inferredSpan.get(sg) ?? 0, b.length_m));
  const flags = new Uint8Array(ds.nEdges);
  for (let e = 0; e < base.nEdges; e += 1) {
    const seg = link.edgeSegment[e];
    if (seg < 0 || col[seg] !== 1) continue;
    const span = inferredSpan.get(seg);
    if (span === undefined || base.edgeLenKm[e] * 1000 <= 2 * span) flags[e] = 1;
  }
  if (result) {
    const from = result.diagnostics.appendedFrom;
    for (let k = 0; k < from.length && base.nEdges + k < ds.nEdges; k += 1) if (from[k] >= 0) flags[base.nEdges + k] = flags[from[k]];
    for (const edit of st.scenario?.edits ?? []) {
      if (edit.kind !== 'addRoad' || edit.structure !== 'bridge' || edit.enabled === false) continue;
      for (const e of result.diagnostics.editEdges[edit.id] ?? []) if (e >= base.nEdges && e < ds.nEdges) flags[e] = 1;
    }
  }
  return flags;
}

/** The bridge drawing of one network, rebuilt only when the inputs the flags come from change. */
function bridgesOf(c: ArtContext): FC {
  const st = getPlanState();
  const key = [st.base, st.link, st.inventory, st.applied, st.preview, st.scenario];
  const hit = bridgeCache.get(c.ds);
  if (hit && hit.key.every((k, i) => k === key[i])) return hit.fc;
  const flags = bridgeFlags(c.ds);
  const same = hit && hit.flags && flags && hit.flags.length === flags.length && hit.flags.every((v, i) => v === flags[i]);
  const fc = same ? hit.fc : flags ? bridgeDecks(c, (e) => flags[e] === 1) : NO_BRIDGES;
  bridgeCache.set(c.ds, { key, flags, fc });
  return fc;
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
  if (zoom >= SIGN_ZOOM) {
    for (const x of liveExtras) {
      if (x.ds === c.ds) continue;
      const c2 = artContext(x.ds);
      const nodes = [...c2.signals.keys()].filter((n) => {
        const lon = c2.ds.nodeLon[n];
        const lat = c2.ds.nodeLat[n];
        return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
      });
      const sim = x.sim;
      features.push(
        ...signalPanels(c2, nodes, bearing, {
          split: () => false,
          live: sim && sim.dataset === c2.ds ? (n, e) => liveSignal(c2, sim, n, e) : undefined,
          greenSec: () => null,
        }).features
      );
    }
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
  /** The other LGUs drawn beside the active one (see setLaneDetailExtras). */
  extraDs: MobilityDataset[];
  /** The bridge drawing last sent to the map. */
  bridges: FC | null;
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
  if (!ds) {
    // Explore with no simulation running has no network yet: load the place's base network (the same one
    // the Plan view uses); its arrival notifies the plan store, which refreshes this drawing. Until then
    // (or after a place change) draw nothing rather than the previous place's roads.
    clearLaneDetail(map, ms);
    if (!getPlanState().loadError) void ensurePlanData(DATA_BASE);
    return;
  }
  const c = artContext(ds);
  const extras = liveExtras.filter((x) => x.ds !== ds).map((x) => x.ds);
  if (ms.ds !== ds || extras.length !== ms.extraDs.length || extras.some((x, i) => x !== ms.extraDs[i])) {
    ms.ds = ds;
    ms.extraDs = extras;
    const parts = [ds, ...extras].map((d) => {
      const ctx = artContext(d);
      return { ctx, s: staticOf(ctx) };
    });
    const cat = (pick: (s: ReturnType<typeof staticOf>) => FC): FC => ({ type: 'FeatureCollection', features: parts.flatMap((p) => pick(p.s).features) });
    setData(map, SRC_BODY, cat((s) => s.bodies));
    setData(map, SRC_PLATE, cat((s) => s.plates));
    setData(map, SRC_PAVE, cat((s) => s.paving));
    setData(map, SRC_MARK, cat((s) => s.marks));
    applyScale(map, c.lat0);
    ms.bridges = null;
  }
  const bridges = bridgesOf(c);
  if (ms.bridges !== bridges) {
    ms.bridges = bridges;
    setData(map, SRC_BRIDGE, bridges);
    const parts = [ds, ...ms.extraDs].map((d) => {
      const ctx = artContext(d);
      return { ctx, s: staticOf(ctx) };
    });
    addWidthLayers(map, ms.theme, c.lat0, [...new Set([...parts.flatMap((p) => widthClassesOf(p.ctx, p.s)), ...bridges.features.map((f) => f.properties.wc as number).filter((w) => w !== undefined)])].sort((a, b) => a - b));
  }
  if (map.getZoom() >= MIN_ZOOM - 0.5) setData(map, SRC_DYN, dynamicFeatures(map, c));
}

/** Empty every lane-detail source, so nothing of a previous network stays drawn. */
function clearLaneDetail(map: maplibregl.Map, ms: MapState): void {
  if (ms.ds === null && ms.extraDs.length === 0) return;
  ms.ds = null;
  ms.extraDs = [];
  ms.bridges = null;
  for (const id of ALL_SOURCES) setData(map, id, EMPTY);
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
  if (!map.getLayer('la-zebra')) return;
  map.setPaintProperty('la-zebra', 'line-width', metresPx(lat, 3));
  map.setPaintProperty('la-stop', 'line-width', metresPx(lat, 0.5));
  map.setPaintProperty('la-teeth', 'line-width', metresPx(lat, 0.7));
  map.setPaintProperty('la-rail', 'line-width', metresPx(lat, 0.35, 0.5));
  map.setPaintProperty('la-rail-under', 'line-width', metresPx(lat, 0.6, 1));
  map.setLayoutProperty(LANE_ARROW_LAYER, 'icon-size', metresPx(lat, 1 / ARROW_PX_PER_M));
}

// ------------------------------------------------------------------ width classes

const W_PREFIX = 'la-w-';
const WIDTH_PARTS = ['shadow', 'casing', 'deck', 'core', 'stub', 'body', 'tint'] as const;
type WidthPart = (typeof WIDTH_PARTS)[number];
const classesOfMap = new WeakMap<maplibregl.Map, string>();

/** A width in metres as a screen width that follows the zoom, with no per-feature input. */
function metresPxConst(lat: number, metres: number, extraPx = 0): maplibregl.ExpressionSpecification {
  const c = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / 512;
  const at = (z: number) => (metres * 2 ** z) / c + extraPx;
  return ['interpolate', ['exponential', 2], ['zoom'], 10, at(10), 24, at(24)] as unknown as maplibregl.ExpressionSpecification;
}

/** The width classes (metres) the dataset's roads, paving and tints use. */
function widthClassesOf(c: ArtContext, s: { bodies: FC; paving: FC }): number[] {
  const set = new Set<number>();
  for (const f of s.bodies.features) set.add(f.properties.wc as number);
  for (const f of s.paving.features) if (typeof f.properties.wc === 'number') set.add(f.properties.wc);
  for (let e = 0; e < c.ds.nEdges; e += 1) set.add(widthClass(c.net.widthM[e]));
  return [...set].sort((a, b) => a - b);
}

function widthLayerIds(map: maplibregl.Map, part?: WidthPart): string[] {
  const out: string[] = [];
  for (const l of map.getStyle().layers) if (l.id.startsWith(part ? `${W_PREFIX}${part}-` : W_PREFIX)) out.push(l.id);
  return out;
}

/** Layers in drawing order: casings under the plate, then paving, bodies, tints, then the markings. */
function orderedLayerIds(map: maplibregl.Map): string[] {
  return [
    ...widthLayerIds(map, 'shadow'),
    ...widthLayerIds(map, 'casing'),
    'la-plate',
    ...widthLayerIds(map, 'deck'),
    'la-rail-under',
    'la-rail',
    'la-fillet',
    ...widthLayerIds(map, 'core'),
    ...widthLayerIds(map, 'stub'),
    ...widthLayerIds(map, 'body'),
    ...widthLayerIds(map, 'tint'),
    ...LAYERS.filter((id) => id !== 'la-plate' && id !== 'la-rail-under' && id !== 'la-rail' && id !== 'la-fillet'),
  ];
}

/**
 * The inventory segment of the drawn road under a screen point. The inventory line is only a few pixels wide,
 * while the lane drawing makes roads far wider on screen, so picking by that line alone missed most clicks.
 */
export function laneRoadSegmentAt(map: maplibregl.Map, point: maplibregl.PointLike): number | undefined {
  const link = getPlanState().link;
  if (!link) return undefined;
  const ids = widthLayerIds(map, 'body');
  if (ids.length === 0) return undefined;
  for (const f of map.queryRenderedFeatures(point, { layers: ids })) {
    const e = Number(f.properties?.edge);
    if (!Number.isFinite(e) || e < 0 || e >= link.edgeSegment.length) continue;
    const seg = link.edgeSegment[e];
    if (seg >= 0) return seg;
  }
  return undefined;
}

/**
 * The inventory road drawn under `point` while Lane Detail is on: its segment's attributes (as the road inventory
 * tiles carry them), so a click on the lanes opens the road inspector even with the road layers off.
 */
export function laneRoadAt(map: maplibregl.Map, point: maplibregl.PointLike): Record<string, unknown> | null {
  if (!laneDetailVisible(map)) return null;
  const seg = laneRoadSegmentAt(map, point);
  const inv = getPlanState().inventory;
  if (seg === undefined || !inv) return null;
  return (decodeSegment(inv, seg) as unknown as Record<string, unknown> | null) ?? null;
}

function addWidthLayers(map: maplibregl.Map, theme: ArtTheme, lat: number, classes: number[]) {
  const key = `${theme}|${lat}|${classes.join(',')}`;
  if (classesOfMap.get(map) === key && widthLayerIds(map).length > 0) return;
  for (const id of widthLayerIds(map)) map.removeLayer(id);
  classesOfMap.set(map, key);
  const wc = ['get', 'wc'] as unknown as maplibregl.ExpressionSpecification;
  const of = (k: string, w: number) => ['all', ['==', kind, k], ['==', wc, w]] as unknown as maplibregl.FilterSpecification;
  for (const w of classes) {
    const tag = String(w).replace('.', '_');
    map.addLayer({
      id: `${W_PREFIX}shadow-${tag}`,
      type: 'line',
      source: SRC_BRIDGE,
      minzoom: MIN_ZOOM,
      filter: of('shadow', w),
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': '#000000', 'line-opacity': 0.28, 'line-blur': metresPxConst(lat, 1), 'line-width': metresPxConst(lat, w) },
    });
    map.addLayer({
      id: `${W_PREFIX}deck-${tag}`,
      type: 'line',
      source: SRC_BRIDGE,
      minzoom: MIN_ZOOM,
      filter: of('deck', w),
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': DECK[theme], 'line-width': metresPxConst(lat, w) },
    });
    map.addLayer({
      id: `${W_PREFIX}casing-${tag}`,
      type: 'line',
      source: SRC_DYN,
      filter: ['all', ['in', kind, ['literal', ['out-edited', 'out-hover', 'out-selected']]], ['==', wc, w]] as unknown as maplibregl.FilterSpecification,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      // the body plus a rim that stays visible when zoomed out (at least 3 px each side)
      paint: {
        'line-color': ['match', kind, 'out-selected', '#38bdf8', 'out-hover', '#e2e8f0', '#a78bfa'],
        'line-opacity': ['match', kind, 'out-hover', 0.55, 1],
        'line-width': metresPxConst(lat, w, 7),
      },
    });
    map.addLayer({ id: `${W_PREFIX}core-${tag}`, type: 'line', source: SRC_PAVE, minzoom: MIN_ZOOM, filter: of('core', w), layout: { 'line-cap': 'round' }, paint: { 'line-color': ASPHALT[theme], 'line-width': metresPxConst(lat, w) } });
    map.addLayer({ id: `${W_PREFIX}stub-${tag}`, type: 'line', source: SRC_PAVE, minzoom: MIN_ZOOM, filter: of('stub', w), layout: { 'line-cap': 'butt' }, paint: { 'line-color': ASPHALT[theme], 'line-width': metresPxConst(lat, w) } });
    map.addLayer({
      id: `${W_PREFIX}body-${tag}`,
      type: 'line',
      source: SRC_BODY,
      minzoom: MIN_ZOOM,
      filter: ['==', wc, w] as unknown as maplibregl.FilterSpecification,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-pattern': stripExpr(theme), 'line-width': metresPxConst(lat, w), 'line-opacity': ['case', ['==', ['get', 'open'], 1], 1, 0.45] },
    });
    map.addLayer({
      id: `${W_PREFIX}tint-${tag}`,
      type: 'line',
      source: SRC_DYN,
      minzoom: MIN_ZOOM,
      filter: of('tint', w),
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': ['interpolate', ['linear'], ['get', 'vc'], 0.35, '#22c55e', 0.7, '#eab308', 0.95, '#f97316', 1.2, '#dc2626'],
        'line-opacity': ['interpolate', ['linear'], ['get', 'vc'], 0.35, 0.18, 1, 0.42],
        'line-width': metresPxConst(lat, w),
      },
    });
  }
  for (const id of orderedLayerIds(map)) if (map.getLayer(id)) map.moveLayer(id);
  if (map.getLayer('la-rail')) map.setPaintProperty('la-rail', 'line-color', RAIL[theme]);
  if (map.getLayer('la-fillet')) map.setPaintProperty('la-fillet', 'fill-color', ASPHALT[theme]);
  map.setLayoutProperty('la-plate', 'visibility', mapStates.get(map)?.visible ? 'visible' : 'none');
  for (const id of widthLayerIds(map)) map.setLayoutProperty(id, 'visibility', mapStates.get(map)?.visible ? 'visible' : 'none');
  // new layers start unfiltered and visible: re-apply the terrain rules
  hiddenKey.delete(map);
  setVisible(map, Boolean(mapStates.get(map)?.visible));
  applyTerrainBridges(map, mapStates.get(map)?.ds ?? null);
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

/**
 * The road bodies, junction plates and markings come from separate sources. geojson-vt simplifies each of them
 * differently at every zoom below its max zoom (up to ~0.5 m at zoom 16), so the roads drifted off the junction
 * plates at some zoom levels. `tolerance: 0` keeps every vertex, and the wider buffer keeps offset lines joined
 * across tile seams.
 */
function addLayers(map: maplibregl.Map) {
  for (const id of ALL_SOURCES) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY as never, tolerance: 0, buffer: 256 });
  // invisible: kept so a click on a junction still finds its node
  map.addLayer({ id: 'la-plate', type: 'fill', source: SRC_PLATE, minzoom: MIN_ZOOM, paint: { 'fill-color': '#000000', 'fill-opacity': 0 } });
  map.addLayer({
    id: 'la-rail-under',
    type: 'line',
    source: SRC_BRIDGE,
    minzoom: MIN_ZOOM,
    filter: ['==', kind, 'rail'],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#1f2937', 'line-opacity': 0.7, 'line-width': 2 },
  });
  map.addLayer({
    id: 'la-rail',
    type: 'line',
    source: SRC_BRIDGE,
    minzoom: MIN_ZOOM,
    filter: ['==', kind, 'rail'],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': RAIL.dark, 'line-width': 1 },
  });
  map.addLayer({ id: 'la-fillet', type: 'fill', source: SRC_PAVE, minzoom: MIN_ZOOM, filter: ['==', kind, 'fillet'], paint: { 'fill-color': ASPHALT.dark, 'fill-antialias': false } });
  map.addLayer({ id: 'la-zebra', type: 'line', source: SRC_MARK, minzoom: ARROW_ZOOM - 0.5, filter: ['==', kind, 'zebra'], paint: { 'line-pattern': 'la-zebra', 'line-width': 4 } });
  map.addLayer({
    id: 'la-guide',
    type: 'line',
    source: SRC_MARK,
    minzoom: GUIDE_ZOOM,
    filter: ['==', kind, 'guide'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#f8fafc', 'line-opacity': 0.55, 'line-width': 1.2, 'line-dasharray': [2, 3] },
  });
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
  const decked = terrainOn.has(map);
  for (const id of orderedLayerIds(map)) {
    if (!map.getLayer(id)) continue;
    // over 3D terrain the raised deck.gl decks replace the flat bridge drawing
    const flatBridge = id === 'la-rail' || id === 'la-rail-under' || id.startsWith(`${W_PREFIX}deck-`) || id.startsWith(`${W_PREFIX}shadow-`);
    map.setLayoutProperty(id, 'visibility', visible && !(decked && flatBridge) ? 'visible' : 'none');
  }
}

/** Maps with 3D terrain on: bridge edges leave the lane drawing (the deck.gl deck stands over the valley). */
const terrainOn = new WeakSet<maplibregl.Map>();
const hiddenKey = new WeakMap<maplibregl.Map, string>();

/** Leave bridge edges out of the road bodies, paving stubs and tints while terrain is on; put them back after. */
function applyTerrainBridges(map: maplibregl.Map, ds: MobilityDataset | null) {
  const flags = terrainOn.has(map) && ds ? bridgeFlags(ds) : null;
  const edges: number[] = [];
  if (flags) for (let e = 0; e < flags.length; e += 1) if (flags[e]) edges.push(e);
  const key = `${edges.length}:${edges.slice(0, 50).join(',')}|${widthLayerIds(map).length}`;
  if (hiddenKey.get(map) === key) return;
  hiddenKey.set(map, key);
  const notBridge = ['!', ['in', ['get', 'edge'], ['literal', edges]]];
  for (const part of ['body', 'tint'] as const) {
    for (const id of widthLayerIds(map, part)) {
      const w = Number(id.slice(`${W_PREFIX}${part}-`.length).replace('_', '.'));
      const base = part === 'body' ? ['==', ['get', 'wc'], w] : ['all', ['==', ['get', 'kind'], 'tint'], ['==', ['get', 'wc'], w]];
      map.setFilter(id, (edges.length ? ['all', base, notBridge] : base) as never);
    }
  }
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
    if (ctx.terrainEnabled) terrainOn.add(map);
    else terrainOn.delete(map);
    const artTheme: ArtTheme = theme === 'light' ? 'light' : 'dark';
    let ms = mapStates.get(map);
    if (!ms) {
      if (!visible) return [];
      ms = { ready: false, theme: artTheme, ds: null, extraDs: [], bridges: null, visible, loading: false };
      mapStates.set(map, ms);
    }
    ms.visible = visible;
    const state = ms;
    if (!map.getLayer('la-plate') && state.ready) state.ready = false; // style reloaded
    if (!state.ready) {
      if (state.loading) return [];
      state.loading = true;
      void ensureSprites(map, artTheme)
        .then(() => {
          if (!map.getLayer('la-plate')) addLayers(map);
          state.ready = true;
          state.theme = artTheme;
          state.ds = null;
          wire(map);
          setVisible(map, state.visible);
          for (const id of orderedLayerIds(map)) if (map.getLayer(id)) map.moveLayer(id);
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
        if (!map.getLayer('la-plate') || state.theme !== artTheme) return;
        for (const id of widthLayerIds(map, 'body')) map.setPaintProperty(id, 'line-pattern', stripExpr(artTheme));
        for (const part of ['core', 'stub'] as const) for (const id of widthLayerIds(map, part)) map.setPaintProperty(id, 'line-color', ASPHALT[artTheme]);
        for (const id of widthLayerIds(map, 'deck')) map.setPaintProperty(id, 'line-color', DECK[artTheme]);
        map.setPaintProperty('la-rail', 'line-color', RAIL[artTheme]);
        map.setPaintProperty('la-fillet', 'fill-color', ASPHALT[artTheme]);
      });
    }
    setVisible(map, visible);
    for (const id of orderedLayerIds(map)) if (map.getLayer(id)) map.moveLayer(id);
    if (visible) refreshLaneDetail(map);
    if (visible) applyTerrainBridges(map, state.ds);
    return [];
  },
};
