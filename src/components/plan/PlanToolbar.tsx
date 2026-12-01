/**
 * The Traffic view's floating tool bar over the map: Select, Close, Direction, Junction, Lanes and New road,
 * with their keys (V C D J L R), Esc back to Select, and Ctrl+Z / Ctrl+Shift+Z for undo and redo.
 */
import { useEffect } from 'react';
import { ArrowLeftRight, Ban, MousePointer2, Pencil, Redo2, Route, TrafficCone, Undo2 } from 'lucide-react';
import { getPlanState, redo, setTool, undo, usePlanState, type PlanTool } from '../../scenario/store';

export const TOOLS: Array<{ id: PlanTool; label: string; icon: typeof Route; key: string; help: string }> = [
  { id: 'select', label: 'Select', icon: MousePointer2, key: 'V', help: 'Click a road or junction to change it in the inspector. Shift-click adds roads to the selection.' },
  { id: 'close', label: 'Close', icon: Ban, key: 'C', help: 'Click a road to close it to all traffic; click again to open it. Pick modes in the inspector.' },
  { id: 'direction', label: 'Direction', icon: ArrowLeftRight, key: 'D', help: 'Click a road to cycle it: two-way, one-way along the way, one-way against it.' },
  { id: 'junction', label: 'Junction', icon: TrafficCone, key: 'J', help: 'Junctions in view show their signs (zoom in): click a sign to change the control or ban a turn. Click a junction for all its settings.' },
  { id: 'modify', label: 'Lanes', icon: Pencil, key: 'L', help: 'Click roads (shift-click several) to set lanes each way, speed and capacity in the inspector.' },
  { id: 'road', label: 'New road', icon: Route, key: 'R', help: 'Click on an existing road to start, add bend points, and finish on another road. Ends snap to the network. Name and type it in the panel.' },
];

export function PlanToolbar() {
  const st = usePlanState();

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (typeof el?.closest === 'function' && el.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        return ev.shiftKey ? redo() : undo();
      }
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        return redo();
      }
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === 'Escape') return setTool('select');
      const t = TOOLS.find((x) => x.key.toLowerCase() === ev.key.toLowerCase());
      if (t) setTool(getPlanState().tool === t.id ? 'select' : t.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const help = TOOLS.find((t) => t.id === st.tool)?.help;
  return (
    <div className="plan-toolbar glass-panel" style={{ position: 'absolute', top: 76, left: 84, zIndex: 6, padding: 6, display: 'grid', gap: 4, maxWidth: 'min(560px, calc(100vw - 32px))' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <div className="segmented-control" role="tablist" aria-label="Map tool" style={{ flexWrap: 'wrap' }}>
          {TOOLS.map(({ id, label, icon: Icon, key }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={st.tool === id}
              className={`segmented-btn ${st.tool === id ? 'active' : ''}`}
              title={`${label} (${key})`}
              aria-keyshortcuts={key}
              onClick={() => setTool(st.tool === id && id !== 'select' ? 'select' : id)}
            >
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-icon btn-ghost" disabled={!st.canUndo} onClick={undo} aria-label="Undo" title="Undo (Ctrl+Z)">
          <Undo2 size={13} />
        </button>
        <button type="button" className="btn btn-icon btn-ghost" disabled={!st.canRedo} onClick={redo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={13} />
        </button>
      </div>
      {help && <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', padding: '0 4px' }}>{help}{st.pending ? ' · updating routes…' : ''}</div>}
    </div>
  );
}
