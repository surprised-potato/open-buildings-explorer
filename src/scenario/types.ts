/**
 * Traffic scenarios: an ordered list of edits to the simulation network (road closures, changed lanes or
 * speed, one-way changes, new roads and bridges, signals). A scenario is plain JSON so it can be saved,
 * shared and read by the pipeline (scripts/run_scenario.py) as well as the browser (applyScenario.ts).
 *
 * Roads are referenced by road-inventory segment (road_inventory.json, stable for one OSM snapshot) or by
 * simulation edge index; junctions by simulation node index.
 */
import type { MobilityModeId } from '../utils/mobilityTypes';

export const SCENARIO_VERSION = 1;

/** A new road's end: an existing node, or a point part-way along an existing edge (0 < t < 1). */
export type SnapTarget = { node: number } | { edge: number; t: number };

interface EditBase {
  /** Unique within the scenario. */
  id: string;
  label?: string;
  /** false = kept in the scenario but not applied (an edit can be switched off to test without it). */
  enabled?: boolean;
}

/** Close roads to all modes, or only to the listed ones. */
export interface CloseEdit extends EditBase {
  kind: 'close';
  segments?: number[];
  edges?: number[];
  modes?: MobilityModeId[];
}

/** Change lanes (per direction), speed limit, direction of travel, or capacity of roads. */
export interface ModifyEdit extends EditBase {
  kind: 'modify';
  segments?: number[];
  edges?: number[];
  lanesPerDir?: number;
  /**
   * Lanes along the OSM way's drawing direction (segments only; overrides lanesPerDir for those edges). 0 takes
   * the direction away: the road becomes one-way the other way.
   */
  lanesFwd?: number;
  /** Lanes against the OSM way's drawing direction (segments only; 0 as for lanesFwd). */
  lanesBwd?: number;
  speedKmh?: number;
  /** Relative to the OSM way's drawing direction (segments only). 'both' adds missing reverse lanes. */
  oneway?: 'forward' | 'backward' | 'both';
  /** Multiplies capacity after any lane change (e.g. 0.5 for one lane lost to roadworks). */
  capacityFactor?: number;
}

/** A new road, bridge or tunnel between two snapped ends; `points` is the full line, ends included. */
export interface AddRoadEdit extends EditBase {
  kind: 'addRoad';
  points: Array<[number, number]>;
  start: SnapTarget;
  end: SnapTarget;
  speedKmh: number;
  lanesPerDir: number;
  /** OSM highway class, for capacity per lane and display. */
  roadClass: string;
  twoWay: boolean;
  structure?: 'road' | 'bridge' | 'tunnel';
  name?: string;
}

/** Add or remove a traffic signal at a junction, or set its timing. */
export interface SignalEdit extends EditBase {
  kind: 'signal';
  node: number;
  action: 'add' | 'remove' | 'retime';
  cycleSec?: number;
  greenSplitsSec?: number[];
}

/** How a junction is controlled. 'signal' uses the signal controller; the others are sign or priority rules. */
export type JunctionControl = 'signal' | 'priority' | 'allway-stop' | 'yield' | 'uncontrolled';

export const JUNCTION_CONTROLS: JunctionControl[] = ['signal', 'priority', 'allway-stop', 'yield', 'uncontrolled'];

/** Turns by angle, as LaneNetwork.turn classifies them. */
export type TurnKind = 'left' | 'straight' | 'right' | 'u';

export const TURN_KINDS: TurnKind[] = ['left', 'straight', 'right', 'u'];

/** Approach-level override at a junction: the leg is the edge that ends at the junction. */
export interface ApproachRule {
  /** Simulation edge that ends at the junction node. */
  edge: number;
  /** Turns that are not allowed from this approach. */
  banTurns?: TurnKind[];
  /** Force this approach to be a major (priority) or minor (give-way) one; omit for the automatic rule. */
  priority?: 'major' | 'minor';
}

/**
 * Set how a junction is controlled, which turns are allowed from each approach, which approaches have
 * priority and (for signals) the timing. Replaces and extends the older `signal` edit.
 */
export interface JunctionEdit extends EditBase {
  kind: 'junction';
  node: number;
  control?: JunctionControl;
  approaches?: ApproachRule[];
  cycleSec?: number;
  greenSplitsSec?: number[];
  /** How the signal heads are drawn: one head per approach, or one arrow head per turn group. Display only:
   *  phases are per approach, so every head of an approach shows the same aspect. */
  signalMode?: 'single' | 'split';
}

/** Make roads one-way in a stated direction (or two-way), given as the node the traffic flows towards. */
export interface DirectionEdit extends EditBase {
  kind: 'direction';
  segments?: number[];
  edges?: number[];
  /** 'ab' = along the OSM drawing direction, 'ba' = against it, 'both' = two-way (adds missing reverse lanes). */
  flow: 'ab' | 'ba' | 'both';
}

export type ScenarioEdit = CloseEdit | ModifyEdit | AddRoadEdit | SignalEdit | JunctionEdit | DirectionEdit;

/**
 * The scoring function for comparing a scenario with today's network: U = -sum(weight x relative change),
 * so a higher score is better. Weights are non-negative; a term's change is relative to the baseline value.
 */
export interface UtilityWeights {
  tripTime: number;
  signalDelay: number;
  congestedLinks: number;
  speed: number;
  tripLength: number;
  unreachable: number;
}

export const DEFAULT_UTILITY: UtilityWeights = {
  tripTime: 5,
  signalDelay: 3,
  congestedLinks: 4,
  speed: 2,
  tripLength: 1,
  unreachable: 8,
};

export interface UtilitySpec {
  weights: UtilityWeights;
}

export interface Scenario {
  version: number;
  id: string;
  name: string;
  /** Place slug the scenario was drawn on. */
  place: string;
  notes?: string;
  /** How this scenario is scored against today's network (see scenario/utility.ts). */
  utility?: UtilitySpec;
  createdAt: string;
  updatedAt?: string;
  /** The network it was drawn on; edits reference its node, edge and segment indices. */
  base: { nNodes: number; nEdges: number; segments?: number };
  edits: ScenarioEdit[];
}

export function emptyScenario(place: string, base: Scenario['base'], name = 'New scenario'): Scenario {
  const now = new Date().toISOString();
  return {
    version: SCENARIO_VERSION,
    id: `scn-${now.replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.floor(Math.random() * 1e4)}`,
    name,
    place,
    createdAt: now,
    base,
    edits: [],
  };
}

/** Validate a parsed scenario file; returns the problems found (empty when usable). */
export function validateScenario(raw: unknown): string[] {
  const errs: string[] = [];
  if (!raw || typeof raw !== 'object') return ['Not a JSON object'];
  const s = raw as Partial<Scenario>;
  if (s.version !== SCENARIO_VERSION) errs.push(`Unsupported version ${String(s.version)}`);
  if (typeof s.name !== 'string') errs.push('Missing name');
  if (typeof s.place !== 'string') errs.push('Missing place');
  if (!s.base || typeof s.base.nNodes !== 'number' || typeof s.base.nEdges !== 'number') errs.push('Missing base network size');
  if (!Array.isArray(s.edits)) return [...errs, 'Missing edits'];
  const ids = new Set<string>();
  s.edits.forEach((e, i) => {
    const where = `edit ${i + 1}`;
    if (!e || typeof e !== 'object') return errs.push(`${where}: not an object`);
    if (typeof e.id !== 'string' || ids.has(e.id)) errs.push(`${where}: missing or duplicate id`);
    ids.add(e.id);
    switch (e.kind) {
      case 'close':
      case 'modify':
        if (!(e.segments?.length || e.edges?.length)) errs.push(`${where}: no segments or edges`);
        break;
      case 'addRoad':
        if (!Array.isArray(e.points) || e.points.length < 2) errs.push(`${where}: a road needs at least 2 points`);
        if (!(e.speedKmh > 0) || !(e.lanesPerDir >= 1)) errs.push(`${where}: speed and lanes must be positive`);
        if (!e.start || !e.end) errs.push(`${where}: both ends must be snapped to the network`);
        break;
      case 'signal':
        if (typeof e.node !== 'number') errs.push(`${where}: missing node`);
        break;
      case 'junction':
        if (typeof e.node !== 'number') errs.push(`${where}: missing node`);
        if (e.control !== undefined && !JUNCTION_CONTROLS.includes(e.control)) errs.push(`${where}: unknown control ${String(e.control)}`);
        if (e.signalMode !== undefined && e.signalMode !== 'single' && e.signalMode !== 'split') errs.push(`${where}: signalMode must be single or split`);
        for (const a of e.approaches ?? []) {
          if (typeof a.edge !== 'number') errs.push(`${where}: an approach has no edge`);
          for (const t of a.banTurns ?? []) if (!TURN_KINDS.includes(t)) errs.push(`${where}: unknown turn ${String(t)}`);
        }
        break;
      case 'direction':
        if (!(e.segments?.length || e.edges?.length)) errs.push(`${where}: no segments or edges`);
        if (e.flow !== 'ab' && e.flow !== 'ba' && e.flow !== 'both') errs.push(`${where}: flow must be ab, ba or both`);
        break;
      default:
        errs.push(`${where}: unknown kind ${String((e as { kind?: unknown }).kind)}`);
    }
    return undefined;
  });
  return errs;
}
