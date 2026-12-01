/**
 * What the road inspector shows for the selected road segments: lanes each way, direction, speed limit,
 * capacity and closure, today and in the scenario. Lanes and direction are read from the networks themselves
 * (today's and the edited one), so they show what the simulation runs; speed, capacity and closure come from
 * the edits. Several segments can disagree: a value is then `mixed`.
 */
import type { MobilityDataset, MobilityModeId } from '../utils/mobilityTypes';
import type { EdgeInventoryLink, RoadInventoryFile } from '../utils/roadInventory';
import { compassName } from './junctionInfo';
import type { Scenario } from './types';

export type Flow = 'ab' | 'ba' | 'both';

export interface Value<T> {
  value: T;
  /** The selected segments do not all agree (value is the first one's). */
  mixed: boolean;
}

export interface RoadSideState {
  lanesFwd: Value<number>;
  lanesBwd: Value<number>;
  flow: Value<Flow | 'closed'>;
  speedKmh: Value<number | null>;
  capacityFactor: Value<number>;
}

export interface RoadState {
  today: RoadSideState;
  scenario: RoadSideState;
  closed: Value<boolean>;
  closedModes: MobilityModeId[];
  /** Compass of travel along the OSM drawing direction (e.g. "NE"), for labelling the two directions. */
  alongCompass: string;
  againstCompass: string;
}

const CAR = 3;
const CLOSED = 1e6;

function agg<T>(vals: T[], fallback: T): Value<T> {
  if (!vals.length) return { value: fallback, mixed: false };
  const first = vals[0];
  return { value: first, mixed: vals.some((v) => JSON.stringify(v) !== JSON.stringify(first)) };
}

function col(inv: RoadInventoryFile | null, name: string, seg: number): number | null {
  const c = inv?.columns[name as keyof RoadInventoryFile['columns']] as unknown;
  return Array.isArray(c) && seg >= 0 && seg < c.length && typeof c[seg] === 'number' ? (c[seg] as number) : null;
}

/** Edges of a segment in `ds` with their direction along the way (+1) or against it (-1). */
function segEdges(ds: MobilityDataset, link: EdgeInventoryLink, seg: number, appendedFrom: number[] | null, baseEdges: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const own = link.segmentEdges(seg);
  for (const e of own) if (e < ds.nEdges) out.push([e, link.edgeDir[e] === -1 ? -1 : 1]);
  if (appendedFrom) {
    const mine = new Map(own.map((e) => [e, link.edgeDir[e] === -1 ? -1 : 1]));
    appendedFrom.forEach((src, k) => {
      const d = mine.get(src);
      if (d !== undefined && baseEdges + k < ds.nEdges) out.push([baseEdges + k, -d]);
    });
  }
  return out;
}

function side(ds: MobilityDataset, edges: Array<[number, number]>) {
  let fwd = 0;
  let bwd = 0;
  let fwdOpen = false;
  let bwdOpen = false;
  for (const [e, d] of edges) {
    const open = ds.edgeT0Sec[CAR * ds.nEdges + e] < CLOSED;
    const lanes = ds.edgeLanes?.[e] || 1;
    if (d === 1) {
      fwd = Math.max(fwd, lanes);
      fwdOpen ||= open;
    } else {
      bwd = Math.max(bwd, lanes);
      bwdOpen ||= open;
    }
  }
  const flow: Flow | 'closed' = fwdOpen && bwdOpen ? 'both' : fwdOpen ? 'ab' : bwdOpen ? 'ba' : 'closed';
  return { fwd, bwd, flow };
}

/** The last enabled edit covering `seg` that sets `pick` (in scenario order), or undefined. */
function lastFromEdits<T>(scenario: Scenario | null, seg: number, pick: (e: Scenario['edits'][number]) => T | undefined): T | undefined {
  let out: T | undefined;
  for (const e of scenario?.edits ?? []) {
    if (e.enabled === false || !('segments' in e) || !e.segments?.includes(seg)) continue;
    const v = pick(e);
    if (v !== undefined) out = v;
  }
  return out;
}

export interface RoadStateInput {
  base: MobilityDataset;
  /** The edited network (preview while a live edit is pending, else the applied one). */
  current: MobilityDataset;
  appendedFrom: number[] | null;
  link: EdgeInventoryLink;
  inventory: RoadInventoryFile | null;
  scenario: Scenario | null;
}

export function roadState(inp: RoadStateInput, segs: number[]): RoadState {
  const t = { fwd: [] as number[], bwd: [] as number[], flow: [] as Array<Flow | 'closed'>, speed: [] as Array<number | null> };
  const s = { fwd: [] as number[], bwd: [] as number[], flow: [] as Array<Flow | 'closed'>, speed: [] as Array<number | null>, cap: [] as number[] };
  const closed: boolean[] = [];
  let modes: MobilityModeId[] = [];
  for (const seg of segs) {
    const bt = side(inp.base, segEdges(inp.base, inp.link, seg, null, inp.base.nEdges));
    t.fwd.push(bt.fwd);
    t.bwd.push(bt.bwd);
    t.flow.push(bt.flow);
    const todaySpeed = col(inp.inventory, 'speed_kmh', seg);
    t.speed.push(todaySpeed);

    const cur = side(inp.current, segEdges(inp.current, inp.link, seg, inp.appendedFrom, inp.base.nEdges));
    const close = lastFromEdits(inp.scenario, seg, (e) => (e.kind === 'close' ? e : undefined));
    closed.push(Boolean(close));
    if (close && close.kind === 'close') modes = close.modes ?? [];
    // a closed road keeps its lanes; its direction is what the edits say (or today's)
    const flowEdit = lastFromEdits<Flow>(inp.scenario, seg, (e) =>
      e.kind === 'direction' ? e.flow : e.kind === 'modify' && e.oneway ? (e.oneway === 'forward' ? 'ab' : e.oneway === 'backward' ? 'ba' : 'both') : undefined
    );
    s.fwd.push(cur.fwd || bt.fwd);
    s.bwd.push(cur.bwd || (flowEdit === 'both' ? Math.max(1, bt.fwd) : bt.bwd));
    s.flow.push(close ? flowEdit ?? bt.flow : cur.flow === 'closed' ? flowEdit ?? bt.flow : cur.flow);
    s.speed.push(lastFromEdits(inp.scenario, seg, (e) => (e.kind === 'modify' ? e.speedKmh : undefined)) ?? todaySpeed);
    s.cap.push(lastFromEdits(inp.scenario, seg, (e) => (e.kind === 'modify' ? e.capacityFactor : undefined)) ?? 1);
  }
  // compass of travel along the way: the first along-the-way edge's ends
  let along = '';
  let against = '';
  const first = segs.length ? inp.link.segmentEdges(segs[0]) : [];
  const e = first.find((x) => inp.link.edgeDir[x] !== -1) ?? first[0];
  if (e !== undefined && e < inp.base.nEdges) {
    const g = inp.base.geomCoords;
    const a = inp.base.geomOffs[e];
    const b = inp.base.geomOffs[e + 1] - 1;
    let dx = (g[2 * b] - g[2 * a]) * Math.cos((g[2 * a + 1] * Math.PI) / 180);
    let dy = g[2 * b + 1] - g[2 * a + 1];
    if (inp.link.edgeDir[e] === -1) {
      dx = -dx;
      dy = -dy;
    }
    const deg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    along = compassName(deg);
    against = compassName(deg + 180);
  }
  return {
    today: { lanesFwd: agg(t.fwd, 1), lanesBwd: agg(t.bwd, 0), flow: agg(t.flow, 'both'), speedKmh: agg(t.speed, null), capacityFactor: { value: 1, mixed: false } },
    scenario: { lanesFwd: agg(s.fwd, 1), lanesBwd: agg(s.bwd, 0), flow: agg(s.flow, 'both'), speedKmh: agg(s.speed, null), capacityFactor: agg(s.cap, 1) },
    closed: agg(closed, false),
    closedModes: modes,
    alongCompass: along,
    againstCompass: against,
  };
}
