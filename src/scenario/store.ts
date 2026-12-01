/**
 * State of the Plan view: the scenario being edited, the active map tool, the applied result, the
 * baseline-vs-scenario comparison and whether the Simulate view runs the scenario network.
 *
 * A small module store (useSyncExternalStore) so the map (TwinViewport), the panel (ScenarioPanel) and the
 * simulation lifecycle can share it without threading it through the main layer store.
 */
import { useSyncExternalStore } from 'react';
import { loadMobilityDataset } from '../utils/mobilityLoader';
import type { MobilityDataset, MobilityModeId } from '../utils/mobilityTypes';
import { PLACE_SLUG, onPlaceChange } from '../utils/place';
import {
  loadEdgeInventoryLink,
  loadRoadInventory,
  type EdgeInventoryLink,
  type RoadInventoryFile,
} from '../utils/roadInventory';
import { applyScenario, baselineDataset, type ScenarioResult } from './applyScenario';
import { AM_PEAK, compareKpis, edgeVolumeDelta, runHeadless, type KpiDelta, type RunResult } from './compare';
import { CLOSED_T0_SEC } from './modeSpeeds';
import { junctionInfo, scenarioControlAt, scenarioRulesAt } from './junctionInfo';
import { emptyScenario, TURN_KINDS, validateScenario, type JunctionControl, type JunctionEdit, type Scenario, type ScenarioEdit, type SnapTarget, type TurnKind, type UtilitySpec } from './types';

export type PlanTool = 'none' | 'select' | 'close' | 'modify' | 'direction' | 'junction' | 'road';

export interface DraftRoad {
  points: Array<[number, number]>;
  start: SnapTarget | null;
  end: SnapTarget | null;
}

export interface CompareState {
  status: 'idle' | 'running' | 'done' | 'error';
  progress: number;
  phase: string;
  deltas: KpiDelta[];
  error?: string;
  /** Per edge of the scenario network: mean PCU change (scenario - baseline). */
  volumeDelta?: Float32Array;
  /** Edits key the comparison was run for (stale when the scenario has changed since). */
  key?: string;
}

export interface PlanState {
  place: string;
  loading: boolean;
  loadError: string | null;
  base: MobilityDataset | null;
  baseline: MobilityDataset | null;
  link: EdgeInventoryLink | null;
  inventory: RoadInventoryFile | null;
  scenario: Scenario | null;
  tool: PlanTool;
  /** Segments picked with the close / modify tools, not yet turned into an edit. */
  picked: number[];
  /** Junction picked with the signal tool (simulation node). */
  pickedNode: number | null;
  draft: DraftRoad;
  applied: ScenarioResult | null;
  appliedKey: string;
  /** The Simulate view runs the scenario network instead of today's. */
  live: boolean;
  liveVersion: number;
  showVolumeDelta: boolean;
  compare: CompareState;
  overlayVersion: number;
  /** Exit edge whose lane reachability the lane-detail layer draws (Plan view), or null. */
  reachTarget: number | null;
  /** Approach edge whose lane connections are drawn (hovered on the map), or null. */
  hoverApproach: number | null;
}

const DRAFT_KEY = (place: string) => `twin.scenario.draft.${place}`;
const SNAP_M = 30;

const initial = (): PlanState => ({
  place: PLACE_SLUG,
  loading: false,
  loadError: null,
  base: null,
  baseline: null,
  link: null,
  inventory: null,
  scenario: null,
  tool: 'none',
  picked: [],
  pickedNode: null,
  draft: { points: [], start: null, end: null },
  applied: null,
  appliedKey: '',
  live: false,
  liveVersion: 0,
  showVolumeDelta: true,
  compare: { status: 'idle', progress: 0, phase: '', deltas: [] },
  overlayVersion: 0,
  reachTarget: null,
  hoverApproach: null,
});

let state: PlanState = initial();
const listeners = new Set<() => void>();
let baselineRun: { place: string; result: RunResult } | null = null;
let compareAbort: AbortController | null = null;

function set(patch: Partial<PlanState>, overlay = false): void {
  state = { ...state, ...patch, overlayVersion: overlay ? state.overlayVersion + 1 : state.overlayVersion };
  for (const l of listeners) l();
}

export function getPlanState(): PlanState {
  return state;
}

export function subscribePlan(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function usePlanState(): PlanState {
  return useSyncExternalStore(subscribePlan, getPlanState, getPlanState);
}

onPlaceChange(() => {
  compareAbort?.abort();
  baselineRun = null;
  state = { ...initial(), place: PLACE_SLUG, overlayVersion: state.overlayVersion + 1, liveVersion: state.live ? state.liveVersion + 1 : state.liveVersion };
  for (const l of listeners) l();
});

// ---------------------------------------------------------------- loading

let loadingPromise: Promise<void> | null = null;

/** Load the base network, inventory and edge link for the active place (once), and restore the draft. */
export function ensurePlanData(baseUrl: string): Promise<void> {
  if (state.base && state.place === PLACE_SLUG) return Promise.resolve();
  if (loadingPromise) return loadingPromise;
  const place = PLACE_SLUG;
  set({ loading: true, loadError: null });
  loadingPromise = (async () => {
    try {
      const [base, link, inventory] = await Promise.all([
        loadMobilityDataset(baseUrl),
        loadEdgeInventoryLink(place),
        loadRoadInventory(place),
      ]);
      if (place !== PLACE_SLUG) return;
      let scenario: Scenario | null = null;
      try {
        const raw = localStorage.getItem(DRAFT_KEY(place));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (validateScenario(parsed).length === 0) scenario = parsed as Scenario;
        }
      } catch {
        /* storage blocked */
      }
      scenario ??= emptyScenario(place, { nNodes: base.nNodes, nEdges: base.nEdges, segments: inventory?.summary.segments });
      set({ base, link, inventory, scenario, loading: false, place }, true);
      reapply();
    } catch (e) {
      set({ loading: false, loadError: e instanceof Error ? e.message : String(e) });
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

function baseline(): MobilityDataset | null {
  if (!state.base) return null;
  if (!state.baseline) state = { ...state, baseline: baselineDataset(state.base) };
  return state.baseline;
}

const editsKey = (s: Scenario | null) => (s ? JSON.stringify(s.edits) : '');

/** Re-apply the scenario to the base network (after any edit). */
function reapply(): void {
  const s = state.scenario;
  if (!s || !state.base) return;
  const key = editsKey(s);
  if (key === state.appliedKey && state.applied) return;
  try {
    const bl = baseline();
    const applied = applyScenario(state.base, s, {
      link: state.link,
      inventory: state.inventory,
      baselineOdKm: bl?.meta.skims?.od_km,
    });
    set({ applied, appliedKey: key, liveVersion: state.live ? state.liveVersion + 1 : state.liveVersion }, true);
  } catch (e) {
    set({ applied: null, appliedKey: '', loadError: e instanceof Error ? e.message : String(e) }, true);
  }
}

function saveDraft(s: Scenario): void {
  try {
    localStorage.setItem(DRAFT_KEY(s.place), JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

function updateScenario(next: Scenario): void {
  const s = { ...next, updatedAt: new Date().toISOString() };
  saveDraft(s);
  set({ scenario: s }, true);
  reapply();
}

// ---------------------------------------------------------------- editing

let editSeq = 0;
const newId = (kind: string) => `${kind}-${Date.now().toString(36)}-${(editSeq++).toString(36)}`;

/** An edit before it gets its id (Omit distributed over the union). */
export type NewEdit = ScenarioEdit extends infer E ? (E extends ScenarioEdit ? Omit<E, 'id'> & { id?: string } : never) : never;

export function addEdit(edit: NewEdit): void {
  const s = state.scenario;
  if (!s) return;
  const e = { ...edit, id: edit.id ?? newId(edit.kind) } as ScenarioEdit;
  updateScenario({ ...s, edits: [...s.edits, e] });
  set({ picked: [], pickedNode: null, draft: { points: [], start: null, end: null } }, true);
}

/** Switch an edit off or on without deleting it. */
export function toggleEdit(id: string): void {
  const s = state.scenario;
  if (!s) return;
  updateScenario({ ...s, edits: s.edits.map((e) => (e.id === id ? { ...e, enabled: e.enabled === false } : e)) });
}

/** Replace the edits that already set a junction's control or turns with one new edit for that node. */
export function setJunctionEdit(edit: Omit<JunctionEdit, 'id' | 'kind'>): void {
  const s = state.scenario;
  if (!s) return;
  const kept = s.edits.filter((e) => !((e.kind === 'junction' || e.kind === 'signal') && e.node === edit.node));
  const id = `e${Date.now().toString(36)}${Math.floor(Math.random() * 1e3)}`;
  const empty =
    !edit.control && !edit.approaches?.some((a) => a.banTurns?.length || a.priority) && !edit.cycleSec && !edit.greenSplitsSec && edit.signalMode !== 'split';
  updateScenario({ ...s, edits: empty ? kept : [...kept, { ...edit, id, kind: 'junction' }] });
}

const CONTROL_CYCLE: JunctionControl[] = ['signal', 'priority', 'allway-stop', 'yield', 'uncontrolled'];

/**
 * A click on a junction sign or signal panel on the map: the control sign cycles the control type, a turn sign
 * bans or allows that turn from its approach, and the panel's mode button switches single and split heads.
 * Returns false for signs of rules the simulation does not model.
 */
export function clickJunctionSign(node: number, edge: number, sign: string): boolean {
  const s = state.scenario;
  const ds = state.applied?.dataset ?? state.base;
  if (!s || !ds || !state.base || node < 0 || node >= ds.nNodes) return false;
  if (sign.startsWith('na-')) return false;
  const prev = [...s.edits].reverse().find((e): e is JunctionEdit => e.kind === 'junction' && e.node === node && e.enabled !== false);
  const today = junctionInfo(state.base, node)?.todayControl ?? 'priority';
  const current = scenarioControlAt(s, node) ?? today;
  const next: Omit<JunctionEdit, 'id' | 'kind'> = {
    node,
    ...(prev?.control ? { control: prev.control } : current !== today ? { control: current } : {}),
    ...(prev?.approaches ? { approaches: prev.approaches.map((a) => ({ ...a, ...(a.banTurns ? { banTurns: [...a.banTurns] } : {}) })) } : {}),
    ...(prev?.cycleSec ? { cycleSec: prev.cycleSec } : {}),
    ...(prev?.greenSplitsSec ? { greenSplitsSec: prev.greenSplitsSec } : {}),
    ...(prev?.signalMode ? { signalMode: prev.signalMode } : {}),
  };
  if (sign === 'control') {
    const c = CONTROL_CYCLE[(CONTROL_CYCLE.indexOf(current) + 1) % CONTROL_CYCLE.length];
    if (c === today) delete next.control;
    else next.control = c;
  } else if (sign === 'mode') {
    next.signalMode = next.signalMode === 'split' ? 'single' : 'split';
    if (next.signalMode === 'single') delete next.signalMode;
  } else if ((TURN_KINDS as string[]).includes(sign)) {
    const t = sign as TurnKind;
    const approaches = next.approaches ?? [];
    let a = approaches.find((x) => x.edge === edge);
    if (!a) {
      a = { edge };
      approaches.push(a);
    }
    const bans = new Set(a.banTurns ?? []);
    if (bans.has(t)) bans.delete(t);
    else bans.add(t);
    a.banTurns = TURN_KINDS.filter((k) => bans.has(k));
    if (!a.banTurns.length) delete a.banTurns;
    next.approaches = approaches.filter((x) => x.banTurns?.length || x.priority);
    if (!next.approaches.length) delete next.approaches;
  } else {
    return false;
  }
  setJunctionEdit(next);
  if (state.pickedNode !== node) set({ pickedNode: node, picked: [], reachTarget: null }, true);
  return true;
}

/** Exit edge to draw lane reachability for (null to clear). */
export function setReachTarget(edge: number | null): void {
  if (state.reachTarget !== edge) set({ reachTarget: edge });
}

/** Approach whose lane connections to draw (null to clear). */
export function setHoverApproach(edge: number | null): void {
  if (state.hoverApproach !== edge) set({ hoverApproach: edge });
}

/** Set the scoring weights saved with the scenario. */
export function setUtility(utility: UtilitySpec | undefined): void {
  const s = state.scenario;
  if (!s) return;
  const next = { ...s, utility, updatedAt: new Date().toISOString() };
  saveDraft(next);
  set({ scenario: next });
}

export function removeEdit(id: string): void {
  const s = state.scenario;
  if (!s) return;
  updateScenario({ ...s, edits: s.edits.filter((e) => e.id !== id) });
}

export function undoLastEdit(): void {
  const s = state.scenario;
  if (!s || s.edits.length === 0) return;
  updateScenario({ ...s, edits: s.edits.slice(0, -1) });
}

export function renameScenario(name: string): void {
  if (state.scenario) updateScenario({ ...state.scenario, name });
}

export function setScenarioNotes(notes: string): void {
  if (state.scenario) updateScenario({ ...state.scenario, notes });
}

export function newScenario(): void {
  if (!state.base) return;
  updateScenario(
    emptyScenario(state.place, { nNodes: state.base.nNodes, nEdges: state.base.nEdges, segments: state.inventory?.summary.segments })
  );
  set({ compare: { status: 'idle', progress: 0, phase: '', deltas: [] } }, true);
}

/** Load a scenario file; returns the problems (empty when loaded). */
export function loadScenario(raw: unknown): string[] {
  const errs = validateScenario(raw);
  if (errs.length) return errs;
  const s = raw as Scenario;
  const warn: string[] = [];
  if (s.place !== state.place) warn.push(`Drawn for ${s.place}; the open place is ${state.place}.`);
  updateScenario({ ...s, place: state.place });
  set({ compare: { status: 'idle', progress: 0, phase: '', deltas: [] } }, true);
  return warn;
}

export function scenarioJson(): string {
  return JSON.stringify(state.scenario, null, 2);
}

export function setTool(tool: PlanTool): void {
  set({ tool, picked: [], pickedNode: null, draft: { points: [], start: null, end: null } }, true);
}

export function clearPicked(): void {
  set({ picked: [], pickedNode: null }, true);
}

export function undoDraftPoint(): void {
  const d = state.draft;
  if (d.points.length === 0) return;
  const points = d.points.slice(0, -1);
  set({ draft: { points, start: points.length ? d.start : null, end: null } }, true);
}

export function setShowVolumeDelta(on: boolean): void {
  set({ showVolumeDelta: on }, true);
}

/** Run the scenario network in the Simulate view (true) or today's network (false). */
export function setLive(on: boolean): void {
  if (on === state.live) return;
  set({ live: on, liveVersion: state.liveVersion + 1 });
}

/** The dataset and signal timings the Simulate view should run, or null for today's network. */
export function liveScenario(): ScenarioResult | null {
  return state.live && state.applied && state.scenario?.edits.length ? state.applied : null;
}

// ---------------------------------------------------------------- map interaction

const kx = (lat: number) => 111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
const KY = 110_540;

/** Nearest simulation node within `maxM`, or -1. */
export function nearestNode(ds: MobilityDataset, lon: number, lat: number, maxM = SNAP_M): number {
  const k = kx(lat);
  let best = -1;
  let bestD = maxM;
  for (let n = 0; n < ds.nNodes; n += 1) {
    const d = Math.hypot((ds.nodeLon[n] - lon) * k, (ds.nodeLat[n] - lat) * KY);
    if (d <= bestD) {
      bestD = d;
      best = n;
    }
  }
  return best;
}

/** Nearest open motorised edge to a point within `maxM`: edge and fraction along it. */
export function nearestEdge(ds: MobilityDataset, lon: number, lat: number, maxM = SNAP_M): { edge: number; t: number } | null {
  const k = kx(lat);
  const px = lon * k;
  const py = lat * KY;
  let best: { edge: number; t: number } | null = null;
  let bestD = maxM;
  const car = 3 * ds.nEdges;
  for (let e = 0; e < ds.nEdges; e += 1) {
    if (ds.edgeT0Sec[car + e] >= CLOSED_T0_SEC) continue;
    const a = ds.geomOffs[e];
    const b = ds.geomOffs[e + 1];
    let along = 0;
    const segLens: number[] = [];
    for (let i = a + 1; i < b; i += 1) {
      segLens.push(Math.hypot((ds.geomCoords[2 * i] - ds.geomCoords[2 * i - 2]) * k, (ds.geomCoords[2 * i + 1] - ds.geomCoords[2 * i - 1]) * KY));
    }
    const total = segLens.reduce((s, v) => s + v, 0) || 1;
    for (let i = a + 1; i < b; i += 1) {
      const x1 = ds.geomCoords[2 * i - 2] * k;
      const y1 = ds.geomCoords[2 * i - 1] * KY;
      const x2 = ds.geomCoords[2 * i] * k;
      const y2 = ds.geomCoords[2 * i + 1] * KY;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const l2 = dx * dx + dy * dy;
      const u = l2 > 0 ? Math.min(1, Math.max(0, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
      const d = Math.hypot(px - (x1 + u * dx), py - (y1 + u * dy));
      const len = segLens[i - a - 1];
      if (d < bestD) {
        bestD = d;
        best = { edge: e, t: (along + u * len) / total };
      }
      along += len;
    }
  }
  return best;
}

function snapAt(lon: number, lat: number): { target: SnapTarget; at: [number, number] } | null {
  const ds = state.base;
  if (!ds) return null;
  const n = nearestNode(ds, lon, lat, 18);
  if (n >= 0) return { target: { node: n }, at: [ds.nodeLon[n], ds.nodeLat[n]] };
  const e = nearestEdge(ds, lon, lat);
  if (!e) return null;
  if (e.t < 0.03) return { target: { node: ds.edgeSrc[e.edge] }, at: [ds.nodeLon[ds.edgeSrc[e.edge]], ds.nodeLat[ds.edgeSrc[e.edge]]] };
  if (e.t > 0.97) return { target: { node: ds.edgeDst[e.edge] }, at: [ds.nodeLon[ds.edgeDst[e.edge]], ds.nodeLat[ds.edgeDst[e.edge]]] };
  return { target: { edge: e.edge, t: Math.round(e.t * 1000) / 1000 }, at: [lon, lat] };
}

export interface PlanClick {
  lngLat: [number, number];
  /** Inventory segment under the cursor, if any. */
  segment: number | null;
  /** Simulation node of a junction under the cursor, if any. */
  junctionNode: number | null;
}

/** Handle a map click in the Plan view. Returns true when the click was used by a tool. */
export function handlePlanClick(c: PlanClick): boolean {
  const { tool } = state;
  if (tool === 'none' || !state.base) return false;
  if (tool === 'select') {
    // inspect: a junction if one is under the cursor, else the road
    const node = c.junctionNode ?? nearestNode(state.base, c.lngLat[0], c.lngLat[1], 25);
    if (node >= 0 && c.segment === null) set({ pickedNode: node, picked: [], reachTarget: node === state.pickedNode ? state.reachTarget : null }, true);
    else if (c.segment !== null) set({ picked: [c.segment], pickedNode: null }, true);
    return true;
  }
  if (tool === 'close' || tool === 'modify' || tool === 'direction') {
    if (c.segment === null) return true;
    const picked = state.picked.includes(c.segment) ? state.picked.filter((s) => s !== c.segment) : [...state.picked, c.segment];
    set({ picked }, true);
    return true;
  }
  if (tool === 'junction') {
    const node = c.junctionNode ?? nearestNode(state.base, c.lngLat[0], c.lngLat[1], 25);
    set({ pickedNode: node >= 0 ? node : null, reachTarget: node === state.pickedNode ? state.reachTarget : null }, true);
    return true;
  }
  // road: first and last clicks snap to the network; clicks in between are free shape points
  const d = state.draft;
  const snap = snapAt(c.lngLat[0], c.lngLat[1]);
  if (d.points.length === 0) {
    if (!snap) return true; // must start on a road
    set({ draft: { points: [snap.at], start: snap.target, end: null } }, true);
    return true;
  }
  if (snap) {
    set({ draft: { points: [...d.points, snap.at], start: d.start, end: snap.target } }, true);
  } else {
    set({ draft: { points: [...d.points, c.lngLat], start: d.start, end: null } }, true);
  }
  return true;
}

// ---------------------------------------------------------------- comparison

export function cancelCompare(): void {
  compareAbort?.abort();
}

/** Run today's network and the scenario through the AM-peak simulation and compare. */
export async function runCompare(onDone?: () => void): Promise<void> {
  const applied = state.applied;
  const bl = baseline();
  if (!applied || !bl || state.compare.status === 'running') return;
  compareAbort?.abort();
  const ctrl = new AbortController();
  compareAbort = ctrl;
  const key = state.appliedKey;
  const place = state.place;
  const progress = (phase: string, f: number) => set({ compare: { ...state.compare, status: 'running', phase, progress: f } });
  try {
    progress('Today’s network', 0);
    let base = baselineRun?.place === place ? baselineRun.result : null;
    if (!base) {
      base = await runHeadless(bl, AM_PEAK, { signal: ctrl.signal, onProgress: (f) => progress('Today’s network', f / 2) });
      baselineRun = { place, result: base };
    }
    const scen = await runHeadless(applied.dataset, AM_PEAK, {
      signal: ctrl.signal,
      signalTimings: applied.signalTimings,
      onProgress: (f) => progress('Scenario', 0.5 + f / 2),
    });
    if (place !== state.place) return;
    set(
      {
        compare: {
          status: 'done',
          progress: 1,
          phase: '',
          deltas: compareKpis(base.kpis, scen.kpis),
          volumeDelta: edgeVolumeDelta(base, scen, bl.nEdges, applied.diagnostics.appendedFrom),
          key,
        },
      },
      true
    );
    onDone?.();
  } catch (e) {
    const aborted = (e as { name?: string })?.name === 'AbortError';
    set({ compare: { status: aborted ? 'idle' : 'error', progress: 0, phase: '', deltas: [], error: aborted ? undefined : String(e) } }, true);
  }
}

// ---------------------------------------------------------------- overlay for the map

type Feature = { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> };

function edgeLine(ds: MobilityDataset, e: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = ds.geomOffs[e]; i < ds.geomOffs[e + 1]; i += 1) out.push([ds.geomCoords[2 * i], ds.geomCoords[2 * i + 1]]);
  return out;
}

const CONTROL_LABEL: Record<string, string> = { signal: 'SIGNAL', priority: 'PRIORITY', 'allway-stop': 'STOP', yield: 'YIELD', uncontrolled: 'FREE', turns: 'TURNS', timing: 'TIMING' };

const M_PER_DEG_LAT = 110_540;

/** Point `m` metres from `from` towards `to` (small distances; local flat-earth). */
function towards(from: [number, number], to: [number, number], m: number): [number, number] {
  const kx = 111_320 * Math.cos((from[1] * Math.PI) / 180);
  const dx = (to[0] - from[0]) * kx;
  const dy = (to[1] - from[1]) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy) || 1;
  return [from[0] + ((dx / len) * m) / kx, from[1] + ((dy / len) * m) / M_PER_DEG_LAT];
}

/** Map features for one banned turn: an approach-to-exit path and a cross on the approach. */
function turnBanFeatures(ds: MobilityDataset, from: number, to: number): Feature[] {
  const a = edgeLine(ds, from);
  const b = edgeLine(ds, to);
  if (a.length < 2 || b.length < 2) return [];
  const node = a[a.length - 1];
  const inPt = towards(node, a[a.length - 2], 18);
  const outPt = towards(node, b[1], 18);
  const cross = towards(node, a[a.length - 2], 9);
  return [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [inPt, node, outPt] }, properties: { kind: 'turn-ban', from, to } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: cross }, properties: { kind: 'turn-ban-x', label: 'X', from, to } },
  ];
}

/** Everything the scenario overlay draws: edits, the current pick / draft, and the volume change. */
export function planOverlay(): { type: 'FeatureCollection'; features: Feature[] } {
  const features: Feature[] = [];
  const applied = state.applied;
  const ds = applied?.dataset ?? state.base;
  if (!ds || !state.scenario) return { type: 'FeatureCollection', features };
  const baseEdges = state.base?.nEdges ?? ds.nEdges;
  const line = (e: number, kind: string, extra: Record<string, unknown> = {}) =>
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: edgeLine(ds, e) }, properties: { kind, edge: e, ...extra } });

  const carOpen = (e: number) => ds.edgeT0Sec[3 * ds.nEdges + e] < 1e6;

  // volume change from the last comparison (drawn first, under the edits)
  const cmp = state.compare;
  if (state.showVolumeDelta && cmp.status === 'done' && cmp.volumeDelta && cmp.key === state.appliedKey) {
    const dv = cmp.volumeDelta;
    let max = 0;
    for (let e = 0; e < dv.length; e += 1) max = Math.max(max, Math.abs(dv[e]));
    const min = Math.max(5, max * 0.04);
    for (let e = 0; e < dv.length && e < ds.nEdges; e += 1) {
      if (Math.abs(dv[e]) < min) continue;
      line(e, dv[e] > 0 ? 'more' : 'less', { dv: Math.round(dv[e]), w: Math.min(1, Math.abs(dv[e]) / max) });
    }
  }

  for (const edit of state.scenario.edits) {
    const edges = applied?.diagnostics.editEdges[edit.id] ?? [];
    if (edit.kind === 'close') {
      for (const e of edges) line(e, edit.modes?.length ? 'restricted' : 'closed', { edit: edit.id });
    } else if (edit.kind === 'modify') {
      for (const e of edges) line(e, 'modified', { edit: edit.id });
      if (edit.oneway && edit.oneway !== 'both') for (const e of edges) if (carOpen(e)) line(e, 'oneway', { edit: edit.id });
    } else if (edit.kind === 'addRoad') {
      for (const e of edges) if (e >= baseEdges && applied?.diagnostics.appendedFrom[e - baseEdges] === -1) line(e, edit.structure === 'bridge' ? 'new-bridge' : 'new-road', { edit: edit.id });
    } else if (edit.kind === 'direction') {
      for (const e of edges) if (carOpen(e)) line(e, 'oneway', { edit: edit.id });
    } else if (edit.kind === 'junction' && edit.node < ds.nNodes) {
      const ctl = edit.control ?? (edit.approaches?.some((a) => a.banTurns?.length || a.priority) ? 'turns' : 'timing');
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [ds.nodeLon[edit.node], ds.nodeLat[edit.node]] },
        properties: { kind: `ctl-${ctl}`, label: CONTROL_LABEL[ctl] ?? '', edit: edit.id },
      });
    } else if (edit.kind === 'signal' && edit.node < ds.nNodes) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [ds.nodeLon[edit.node], ds.nodeLat[edit.node]] },
        properties: { kind: `signal-${edit.action}`, edit: edit.id },
      });
    }
  }

  // current pick
  if (state.link && state.base && state.picked.length) {
    for (const s of state.picked) for (const e of state.link.segmentEdges(s)) line(e, 'picked');
  }
  if (state.pickedNode !== null && state.base) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [state.base.nodeLon[state.pickedNode], state.base.nodeLat[state.pickedNode]] },
      properties: { kind: 'picked-node' },
    });
  }
  // turn bans of the scenario: a bent line from the approach to the banned exit, with a cross on the approach
  const bans = applied?.dataset.turnBans;
  if (bans) for (let i = 0; i + 1 < bans.length; i += 2) features.push(...turnBanFeatures(ds, bans[i], bans[i + 1]));

  // the selected junction: its legs (major = thick) and the turns that exist
  if (state.pickedNode !== null && state.base && state.tool !== 'none') {
    const info = junctionInfo(applied?.dataset ?? state.base, state.pickedNode);
    const rules = state.scenario ? scenarioRulesAt(state.scenario, state.pickedNode) : new Map();
    for (const leg of info?.legs ?? []) {
      const major = rules.get(leg.edge)?.priority ? rules.get(leg.edge)!.priority === 'major' : leg.autoMajor;
      const pts = edgeLine(ds, leg.edge);
      const tail = pts.slice(-2);
      if (tail.length === 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: tail }, properties: { kind: major ? 'leg-major' : 'leg-minor', label: leg.compass } });
    }
  }
  const d = state.draft;
  if (d.points.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: d.points }, properties: { kind: 'draft' } });
  d.points.forEach((p, i) =>
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: p },
      properties: { kind: (i === 0 && d.start) || (i === d.points.length - 1 && i > 0 && d.end) ? 'draft-snap' : 'draft-point' },
    })
  );
  return { type: 'FeatureCollection', features };
}

/** Modes a closure can be limited to, for the panel. */
export const CLOSURE_MODE_OPTIONS: Array<{ id: MobilityModeId; label: string }> = [
  { id: 'car', label: 'Cars' },
  { id: 'puv', label: 'Jeepneys / buses' },
  { id: 'motorcycle', label: 'Motorcycles' },
  { id: 'tricycle', label: 'Tricycles' },
  { id: 'walk', label: 'Walking' },
];
