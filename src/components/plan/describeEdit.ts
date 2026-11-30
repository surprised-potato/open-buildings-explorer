import { decodeSegment, roadClassLabel } from '../../utils/roadInventory';
import type { PlanState } from '../../scenario/store';
import type { JunctionControl, ScenarioEdit, TurnKind } from '../../scenario/types';

export const CONTROL_NAMES: Record<JunctionControl, string> = {
  signal: 'Traffic signal',
  priority: 'Priority road',
  'allway-stop': 'All-way stop',
  yield: 'Give way',
  uncontrolled: 'No control',
};

export const CONTROL_HELP: Record<JunctionControl, string> = {
  signal: 'Cycles through phases; every approach waits for its green.',
  priority: 'The busiest road keeps going; side roads give way.',
  'allway-stop': 'Every approach stops at the line, then goes in order of arrival.',
  yield: 'Every approach slows and gives way to the busiest road.',
  uncontrolled: 'No signs or signals: first come, first served.',
};

export const TURN_NAMES: Record<TurnKind, string> = { left: 'left', straight: 'straight on', right: 'right', u: 'U-turn' };

export function segmentName(st: PlanState, seg: number): string {
  const s = st.inventory ? decodeSegment(st.inventory, seg) : null;
  return s?.name || (s ? `Unnamed ${roadClassLabel(s.hw).toLowerCase()}` : `Segment ${seg}`);
}

/** The street an edge belongs to, from the road inventory link (or "road"). */
export function edgeStreet(st: PlanState, edge: number): string {
  const seg = st.link && edge < st.link.edgeSegment.length ? st.link.edgeSegment[edge] : -1;
  return seg >= 0 ? segmentName(st, seg) : 'road';
}

export function describeEdit(st: PlanState, e: ScenarioEdit): string {
  const roads = (segs?: number[], edges?: number[]) => {
    const names = new Set((segs ?? []).map((s) => (st.inventory ? decodeSegment(st.inventory, s)?.name : '') || 'unnamed road'));
    const list = [...names].slice(0, 3).join(', ');
    const more = names.size > 3 ? ` +${names.size - 3}` : '';
    const n = (segs?.length ?? 0) + (edges?.length ?? 0);
    return `${list}${more} (${n} piece${n === 1 ? '' : 's'})`;
  };
  switch (e.kind) {
    case 'close':
      return `Close ${roads(e.segments, e.edges)}${e.modes?.length ? ` to ${e.modes.join(', ')}` : ''}`;
    case 'modify': {
      const parts = [
        e.lanesPerDir ? `${e.lanesPerDir} lane${e.lanesPerDir > 1 ? 's' : ''}/dir` : '',
        e.speedKmh ? `${e.speedKmh} km/h` : '',
        e.oneway ? (e.oneway === 'both' ? 'two-way' : `one-way ${e.oneway === 'forward' ? 'as drawn' : 'against drawing'}`) : '',
        e.capacityFactor && e.capacityFactor !== 1 ? `${Math.round(e.capacityFactor * 100)}% capacity` : '',
      ].filter(Boolean);
      return `Change ${roads(e.segments, e.edges)}: ${parts.join(', ')}`;
    }
    case 'direction':
      return `${roads(e.segments, e.edges)}: ${e.flow === 'both' ? 'two-way' : e.flow === 'ab' ? 'one-way, as drawn in OSM' : 'one-way, against the OSM drawing'}`;
    case 'addRoad':
      return `New ${e.structure === 'bridge' ? 'bridge' : e.structure === 'tunnel' ? 'tunnel' : 'road'}${e.name ? ` “${e.name}”` : ''}: ${roadClassLabel(e.roadClass).toLowerCase()}, ${e.lanesPerDir} lane${e.lanesPerDir > 1 ? 's' : ''}/dir, ${e.speedKmh} km/h${e.twoWay ? '' : ', one-way'}`;
    case 'signal':
      return e.action === 'add'
        ? `Add signal at junction ${e.node}${e.cycleSec ? ` (${e.cycleSec} s cycle)` : ''}`
        : e.action === 'remove'
          ? `Remove signal at junction ${e.node}`
          : `Retime signal at junction ${e.node} to ${e.cycleSec ?? '?'} s`;
    case 'junction': {
      const where = junctionName(st, e.node);
      const parts: string[] = [];
      if (e.control) parts.push(CONTROL_NAMES[e.control].toLowerCase());
      for (const a of e.approaches ?? []) {
        if (a.banTurns?.length) parts.push(`no ${a.banTurns.map((t) => TURN_NAMES[t]).join('/')} from ${edgeStreet(st, a.edge)}`);
        if (a.priority) parts.push(`${edgeStreet(st, a.edge)} ${a.priority === 'major' ? 'has priority' : 'gives way'}`);
      }
      if (e.cycleSec) parts.push(`${e.cycleSec} s cycle`);
      return `${where}: ${parts.join('; ') || 'no change'}`;
    }
    default:
      return 'Edit';
  }
}

/** "Lacson St × 10th St" style name for a junction, from its approach streets. */
export function junctionName(st: PlanState, node: number): string {
  if (!st.base) return `Junction ${node}`;
  const names = new Set<string>();
  for (let e = 0; e < st.base.nEdges; e += 1) {
    if (st.base.edgeDst[e] !== node) continue;
    const n = edgeStreet(st, e);
    if (n !== 'road' && !n.startsWith('Unnamed')) names.add(n);
  }
  const list = [...names].slice(0, 3);
  return list.length ? list.join(' × ') : `Junction ${node}`;
}
