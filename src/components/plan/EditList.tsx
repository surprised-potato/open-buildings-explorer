/** The scenario's edits: click one to go to it on the map and open its inspector; switch it on or off; delete it. */
import { LocateFixed, Trash2 } from 'lucide-react';
import { useTwinStore } from '../../layers/registry';
import { focusMap, removeEdit, selectJunction, selectRoads, toggleEdit, type PlanState } from '../../scenario/store';
import type { ScenarioEdit } from '../../scenario/types';
import { decodeSegment } from '../../utils/roadInventory';
import { describeEdit } from './describeEdit';

/** Where an edit is, and what to select for it. */
function target(st: PlanState, e: ScenarioEdit): { lon: number; lat: number; segs?: number[]; node?: number } | null {
  if ((e.kind === 'junction' || e.kind === 'signal') && st.base && e.node < st.base.nNodes) {
    return { lon: st.base.nodeLon[e.node], lat: st.base.nodeLat[e.node], node: e.node };
  }
  if ('segments' in e && e.segments?.length && st.inventory) {
    const s = decodeSegment(st.inventory, e.segments[0]) as unknown as { lon?: number; lat?: number } | null;
    if (s && typeof s.lon === 'number' && typeof s.lat === 'number') return { lon: s.lon, lat: s.lat, segs: e.segments };
  }
  if (e.kind === 'addRoad' && e.points.length) {
    const p = e.points[Math.floor(e.points.length / 2)];
    return { lon: p[0], lat: p[1] };
  }
  return null;
}

export function EditList({ st }: { st: PlanState }) {
  const { setSelectedFeature } = useTwinStore();
  const edits = st.scenario?.edits ?? [];

  const goTo = (e: ScenarioEdit) => {
    const t = target(st, e);
    if (!t) return;
    focusMap(t.lon, t.lat, t.node !== undefined ? 18.6 : 17.5);
    if (t.node !== undefined) {
      selectJunction(t.node);
      setSelectedFeature({ layerId: 'road-inventory', layerName: 'Road Inventory', id: `junction-${t.node}`, coordinates: [t.lon, t.lat], properties: { control: 'none', sim_node: t.node } });
    } else if (t.segs && st.inventory) {
      selectRoads(t.segs);
      const props = decodeSegment(st.inventory, t.segs[0]) as unknown as Record<string, unknown>;
      setSelectedFeature({ layerId: 'road-inventory', layerName: 'Road Inventory', id: t.segs[0], coordinates: [t.lon, t.lat], properties: props });
    }
  };

  return (
    <>
      <h3 className="section-label" style={{ margin: 0 }}>
        Edits ({edits.length})
      </h3>
      {edits.length === 0 ? (
        <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 0' }}>
          No edits yet: this scenario is today’s network. Click a road or junction on the map to change it in the inspector.
        </p>
      ) : (
        <ol style={{ margin: '4px 0 0', paddingLeft: 0, listStyle: 'none', fontSize: 11.5, display: 'grid', gap: 4 }}>
          {edits.map((e) => {
            const off = e.enabled === false;
            const where = target(st, e);
            return (
              <li key={e.id} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', justifyContent: 'space-between', opacity: off ? 0.5 : 1 }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                  <input type="checkbox" checked={!off} onChange={() => toggleEdit(e.id)} aria-label={`Apply: ${e.label ?? describeEdit(st, e)}`} title={off ? 'Switched off: click to apply this edit' : 'Click to switch this edit off without deleting it'} />
                  <span style={{ textDecoration: off ? 'line-through' : undefined }}>{e.label ?? describeEdit(st, e)}</span>
                </label>
                {where && (
                  <button type="button" className="btn btn-icon btn-ghost" style={{ width: 22, height: 22 }} aria-label="Show on the map" title="Show on the map and open it" onClick={() => goTo(e)}>
                    <LocateFixed size={12} />
                  </button>
                )}
                <button type="button" className="btn btn-icon btn-ghost" style={{ width: 22, height: 22 }} aria-label="Delete edit" title="Delete" onClick={() => removeEdit(e.id)}>
                  <Trash2 size={12} />
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
