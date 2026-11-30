/**
 * What the Plan view's junction inspector shows about a node: its approaches (legs) with compass position,
 * street, lanes, which turns exist, and the control and priority the network gives it today. Pure, so it can
 * be tested without the map.
 */
import { LaneNetwork, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_U } from '../sim/lanes/network';
import { BANNED_EDGE_SEC } from './modeSpeeds';
import type { JunctionControl, Scenario, TurnKind } from './types';
import { buildJunctionConfigs } from '../utils/junctionSignals';
import type { MobilityDataset } from '../utils/mobilityTypes';

export interface JunctionLeg {
  /** Simulation edge that ends at the junction. */
  edge: number;
  /** Compass bearing from the junction out along the leg, degrees clockwise from north. */
  compassDeg: number;
  compass: string;
  lanes: number;
  capacity: number;
  /** Major (has priority) by the automatic capacity rule. */
  autoMajor: boolean;
  /** Turns that exist from this leg (there is an outgoing road for them). */
  turns: TurnKind[];
}

export interface JunctionInfo {
  node: number;
  lon: number;
  lat: number;
  legs: JunctionLeg[];
  /** Control the junction has before any scenario: signal where OSM or the inference puts one, else by priority. */
  todayControl: JunctionControl;
  todaySource: 'osm' | 'inferred' | 'none';
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compassName = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

const nets = new WeakMap<MobilityDataset, LaneNetwork>();
const signalNodes = new WeakMap<MobilityDataset, Map<number, 'osm' | 'inferred'>>();

function laneNet(ds: MobilityDataset): LaneNetwork {
  let n = nets.get(ds);
  if (!n) {
    n = LaneNetwork.fromDataset(ds);
    nets.set(ds, n);
  }
  return n;
}

function signalMap(ds: MobilityDataset): Map<number, 'osm' | 'inferred'> {
  let m = signalNodes.get(ds);
  if (!m) {
    m = new Map();
    for (const j of buildJunctionConfigs(ds).junctions) if (j.enabled) m.set(j.nodeId, j.source);
    signalNodes.set(ds, m);
  }
  return m;
}

const TURN_OF: Record<number, TurnKind> = { [TURN_LEFT]: 'left', [TURN_RIGHT]: 'right', [TURN_STRAIGHT]: 'straight', [TURN_U]: 'u' };

export function junctionInfo(ds: MobilityDataset, node: number): JunctionInfo | null {
  if (node < 0 || node >= ds.nNodes) return null;
  const net = laneNet(ds);
  const car = 3 * ds.nEdges;
  const open = (e: number) => ds.edgeT0Sec[car + e] < BANNED_EDGE_SEC;
  const into: number[] = [];
  const outOf: number[] = [];
  for (let e = 0; e < ds.nEdges; e += 1) {
    if (ds.edgeDst[e] === node && open(e)) into.push(e);
    if (ds.edgeSrc[e] === node && open(e)) outOf.push(e);
  }
  const maxCap = Math.max(0, ...into.map((e) => ds.edgeCapacity[e]));
  const legs: JunctionLeg[] = into
    .map((e) => {
      const out = (Math.PI + net.headEnd[e]) % (2 * Math.PI); // direction from the junction out along the leg
      const compassDeg = (((90 - (out * 180) / Math.PI) % 360) + 360) % 360;
      const turns = new Set<TurnKind>();
      for (const c of outOf) turns.add(TURN_OF[net.turn(e, c)]);
      return {
        edge: e,
        compassDeg,
        compass: compassName(compassDeg),
        lanes: net.lanes[e],
        capacity: ds.edgeCapacity[e],
        autoMajor: ds.edgeCapacity[e] >= 0.85 * maxCap,
        turns: (['left', 'straight', 'right', 'u'] as TurnKind[]).filter((t) => turns.has(t)),
      };
    })
    .sort((a, b) => a.compassDeg - b.compassDeg);
  const sig = signalMap(ds).get(node);
  const allMajor = legs.length > 0 && legs.every((l) => l.autoMajor);
  return {
    node,
    lon: ds.nodeLon[node],
    lat: ds.nodeLat[node],
    legs,
    todayControl: sig ? 'signal' : allMajor ? 'uncontrolled' : 'priority',
    todaySource: sig ?? 'none',
  };
}

/** The control the scenario gives a node (last junction or signal edit that sets one), or null for "as today". */
export function scenarioControlAt(scenario: Scenario, node: number): JunctionControl | null {
  let out: JunctionControl | null = null;
  for (const e of scenario.edits) {
    if (e.enabled === false || !('node' in e) || e.node !== node) continue;
    if (e.kind === 'junction' && e.control) out = e.control;
    if (e.kind === 'signal') out = e.action === 'remove' ? 'priority' : e.action === 'add' ? 'signal' : out;
  }
  return out;
}

/** Turns the scenario bans per approach edge at a node, and approach priority overrides. */
export function scenarioRulesAt(scenario: Scenario, node: number): Map<number, { banTurns: TurnKind[]; priority?: 'major' | 'minor' }> {
  const out = new Map<number, { banTurns: TurnKind[]; priority?: 'major' | 'minor' }>();
  for (const e of scenario.edits) {
    if (e.enabled === false || e.kind !== 'junction' || e.node !== node) continue;
    for (const a of e.approaches ?? []) out.set(a.edge, { banTurns: a.banTurns ?? [], priority: a.priority });
  }
  return out;
}
