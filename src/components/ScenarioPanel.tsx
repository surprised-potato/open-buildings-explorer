/** Plan view: build a traffic scenario on the map and compare it with today's network. */
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Ban,
  Gauge,
  Pencil,
  MousePointer2,
  Play,
  Route,
  Square,
  TrafficCone,
  Undo2,
  X,
} from 'lucide-react';
import {
  addEdit,
  cancelCompare,
  ensurePlanData,
  getPlanState,
  renameScenario,
  redo,
  runCompare,
  setLive,
  setShowVolumeDelta,
  setTool,
  undo,
  undoDraftPoint,
  usePlanState,
  type PlanTool,
} from '../scenario/store';
import { EditList } from './plan/EditList';
import { SavedScenarios } from './plan/SavedScenarios';
import { ScoreCard } from './plan/ScoreCard';
import { DEFAULT_SPEED } from '../scenario/modeSpeeds';
import { SCENARIO_COLORS } from '../layers/builtins/scenarioLayer';
import { roadClassLabel } from '../utils/roadInventory';
import { STATUS } from '../theme/palette';
import { APP_BASE } from '../utils/appBase';


/** Example scenarios shipped in scenarios/<place>/*.json. */
const EXAMPLES = import.meta.glob('../../scenarios/*/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const TOOLS: Array<{ id: PlanTool; label: string; icon: typeof Route; key: string; help: string }> = [
  { id: 'select', label: 'Select', icon: MousePointer2, key: 'V', help: 'Click a road or junction to change it in the inspector. Shift-click adds roads to the selection.' },
  { id: 'close', label: 'Close', icon: Ban, key: 'C', help: 'Click a road to close it to all traffic; click again to open it. Pick modes in the inspector.' },
  { id: 'direction', label: 'Direction', icon: ArrowLeftRight, key: 'D', help: 'Click a road to cycle it: two-way, one-way along the way, one-way against it.' },
  { id: 'junction', label: 'Junction', icon: TrafficCone, key: 'J', help: 'Junctions in view show their signs (zoom in): click a sign to change the control or ban a turn. Click a junction for all its settings.' },
  { id: 'modify', label: 'Lanes', icon: Pencil, key: 'L', help: 'Click roads (shift-click several) to set lanes each way, speed and capacity in the inspector.' },
  { id: 'road', label: 'New road', icon: Route, key: 'R', help: 'Click on an existing road to start, add bend points, and finish on another road. Ends snap to the network.' },
];

const ROAD_CLASSES = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];


const fmt = (v: number, unit: string) =>
  `${unit === '' && Math.abs(v) < 2 ? v.toFixed(2) : v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1)}${unit ? ` ${unit}` : ''}`;

export function ScenarioPanel({ onClose, onGoSimulate }: { onClose: () => void; onGoSimulate: () => void }) {
  const st = usePlanState();

  useEffect(() => {
    void ensurePlanData(APP_BASE);
  }, [st.place]);

  // tool shortcuts (V, R), Esc back to Select, Ctrl+Z / Ctrl+Shift+Z undo and redo; ignored while typing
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

  // tool forms
  const [road, setRoad] = useState({ name: '', roadClass: 'secondary', lanes: 1, speed: 50, twoWay: true, structure: 'road' as 'road' | 'bridge' | 'tunnel' });

  const examples = useMemo(
    () =>
      Object.entries(EXAMPLES)
        .filter(([path]) => path.includes(`/scenarios/${st.place}/`))
        .map(([path, json]) => ({ path, name: (json as { name?: string }).name ?? path.split('/').pop()!, json })),
    [st.place]
  );

  const scenario = st.scenario;
  const diag = st.applied?.diagnostics;
  const zoneName = (i: number) => st.base?.meta.zones[i]?.name ?? `zone ${i}`;
  const compareStale = st.compare.status === 'done' && st.compare.key !== st.appliedKey;
  const draft = st.draft;

  const header = (
    <header className="hud-inspector-header">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <TrafficCone size={15} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Traffic scenario</h2>
        </div>
        {scenario && (
          <input
            className="text-input"
            aria-label="Scenario name"
            value={scenario.name}
            onChange={(e) => renameScenario(e.target.value)}
            style={{ fontSize: 12.5 }}
          />
        )}
      </div>
      <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close panel" title="Close">
        <X size={15} />
      </button>
    </header>
  );

  if (!scenario) {
    return (
      <aside className="hud-analytics glass-panel" aria-label="Traffic scenario">
        {header}
        <div className="hud-inspector-body scrollable-panel">
          <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {st.loadError
              ? `The road network for this place could not be loaded: ${st.loadError}`
              : 'Loading the road network, road inventory and routing…'}
          </p>
        </div>
      </aside>
    );
  }


  const toolHelp = TOOLS.find((t) => t.id === st.tool)?.help;

  return (
    <aside className="hud-analytics glass-panel" aria-label="Traffic scenario">
      {header}
      <div className="hud-inspector-body scrollable-panel">
        <SavedScenarios st={st} examples={examples} />

        <section className="layer-card">
          <h3 className="section-label" style={{ marginTop: 0 }}>
            On the map
          </h3>
          <div className="segmented-control" role="tablist" aria-label="Map tool">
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
          {toolHelp && <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0' }}>{toolHelp}</p>}

          {st.tool === 'road' && (
            <div style={{ display: 'grid', gap: 6, fontSize: 11 }}>
              <div style={{ color: 'var(--text-secondary)' }}>
                {draft.points.length === 0
                  ? 'Click on a road to start.'
                  : `${draft.points.length} point${draft.points.length > 1 ? 's' : ''}; ${draft.end ? 'ends on the network, ready to add.' : 'finish by clicking on another road.'}`}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <label style={{ gridColumn: '1 / -1' }}>
                  Name
                  <input className="text-input" value={road.name} placeholder="optional" onChange={(e) => setRoad({ ...road, name: e.target.value })} />
                </label>
                <label>
                  Type
                  <select className="select-input" value={road.structure} onChange={(e) => setRoad({ ...road, structure: e.target.value as typeof road.structure })}>
                    <option value="road">Road</option>
                    <option value="bridge">Bridge</option>
                    <option value="tunnel">Tunnel / underpass</option>
                  </select>
                </label>
                <label>
                  Class
                  <select
                    className="select-input"
                    value={road.roadClass}
                    onChange={(e) => setRoad({ ...road, roadClass: e.target.value, speed: DEFAULT_SPEED[e.target.value] ?? road.speed })}
                  >
                    {ROAD_CLASSES.map((c) => (
                      <option key={c} value={c}>
                        {roadClassLabel(c)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Lanes per direction
                  <input className="text-input" type="number" min={1} max={6} value={road.lanes} onChange={(e) => setRoad({ ...road, lanes: Math.max(1, Number(e.target.value) || 1) })} />
                </label>
                <label>
                  Speed (km/h)
                  <input className="text-input" type="number" min={5} max={120} value={road.speed} onChange={(e) => setRoad({ ...road, speed: Math.max(5, Number(e.target.value) || 30) })} />
                </label>
                <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center', gridColumn: '1 / -1' }}>
                  <input type="checkbox" checked={road.twoWay} onChange={(e) => setRoad({ ...road, twoWay: e.target.checked })} /> Two-way
                </label>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!draft.start || !draft.end || draft.points.length < 2}
                  onClick={() =>
                    addEdit({
                      kind: 'addRoad',
                      points: draft.points,
                      start: draft.start!,
                      end: draft.end!,
                      speedKmh: road.speed,
                      lanesPerDir: road.lanes,
                      roadClass: road.roadClass,
                      twoWay: road.twoWay,
                      structure: road.structure,
                      ...(road.name ? { name: road.name } : {}),
                    })
                  }
                >
                  <Route size={13} /> Add {road.structure}
                </button>
                <button type="button" className="btn" disabled={draft.points.length === 0} onClick={undoDraftPoint}>
                  <Undo2 size={13} /> Point
                </button>
              </div>
            </div>
          )}

          {st.tool === 'select' && (
            <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>
              {st.picked.length > 1
                ? `${st.picked.length} roads selected: their controls are in the inspector.`
                : st.picked.length || st.pickedNode !== null
                  ? 'The controls for what you picked are in the inspector.'
                  : 'Click a road or junction on the map; its controls open in the inspector. Shift-click to select several roads.'}
            </p>
          )}
        </section>

        <section className="layer-card">
          <EditList st={st} />
          {diag && scenario.edits.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6, display: 'grid', gap: 3 }}>
              <div>
                Network: {diag.closedEdges} closed, {diag.modifiedEdges} changed, {diag.addedEdges} new links
                {diag.signalsAdded ? `, ${diag.signalsAdded} signal${diag.signalsAdded > 1 ? 's' : ''} added` : ''}
                {diag.signalsRemoved ? `, ${diag.signalsRemoved} removed` : ''}
                {diag.controlsSet ? `, ${diag.controlsSet} junction${diag.controlsSet > 1 ? 's' : ''} re-controlled` : ''}
                {diag.turnsBanned ? `, ${diag.turnsBanned} turn${diag.turnsBanned > 1 ? 's' : ''} banned` : ''} · re-routed in {diag.ms} ms
              </div>
              {diag.unreachablePairs.length > 0 && (
                <div style={{ color: STATUS.critical }}>
                  {diag.unreachablePairs.length} barangay pairs can no longer reach each other by car, e.g.{' '}
                  {diag.unreachablePairs.slice(0, 2).map(([a, b]) => `${zoneName(a)} → ${zoneName(b)}`).join('; ')}.
                </div>
              )}
              {diag.movedHubs.length > 0 && <div>Moved the routing hub of {diag.movedHubs.map((h) => zoneName(h.zone)).join(', ')} (its roads were closed).</div>}
              {diag.warnings.map((w) => (
                <div key={w} style={{ color: STATUS.serious }}>
                  {w}
                </div>
              ))}
            </div>
          )}
        </section>

        <ScoreCard st={st} />

        <section className="layer-card">
          <h3 className="section-label" style={{ marginTop: 0 }}>
            Compare with today
          </h3>
          <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '0 0 6px' }}>
            Runs the morning peak (06:15–08:30, {(9000).toLocaleString()} agents) on today’s network and on the scenario, same seed.
          </p>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {st.compare.status === 'running' ? (
              <button type="button" className="btn" onClick={cancelCompare}>
                <Square size={13} /> Stop ({st.compare.phase}, {Math.round(st.compare.progress * 100)}%)
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={!st.applied || scenario.edits.length === 0} onClick={() => void runCompare()}>
                <Gauge size={13} /> {st.compare.status === 'done' ? 'Run again' : 'Compare AM peak'}
              </button>
            )}
            <button
              type="button"
              className={`btn ${st.live ? 'btn-primary' : ''}`}
              disabled={scenario.edits.length === 0}
              onClick={() => {
                setLive(!st.live);
                if (!st.live) onGoSimulate();
              }}
              title="Run the live simulation on the scenario network"
            >
              <Play size={13} /> {st.live ? 'Simulating scenario' : 'Run in Simulate'}
            </button>
          </div>
          {st.compare.status === 'running' && (
            <div style={{ height: 4, background: 'var(--border-subtle)', borderRadius: 2, marginTop: 6 }}>
              <div style={{ width: `${Math.round(st.compare.progress * 100)}%`, height: '100%', background: 'var(--accent)', borderRadius: 2 }} />
            </div>
          )}
          {st.compare.status === 'error' && <p style={{ color: STATUS.critical, fontSize: 11 }}>{st.compare.error}</p>}
          {st.compare.status === 'done' && (
            <>
              {compareStale && <p style={{ fontSize: 11, color: STATUS.serious, margin: '6px 0 0' }}>The scenario changed since this run.</p>}
              <table className="kv-table insp-table" style={{ marginTop: 6 }}>
                <thead>
                  <tr>
                    <th scope="col">AM peak</th>
                    <th scope="col">Today</th>
                    <th scope="col">Scenario</th>
                    <th scope="col">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {st.compare.deltas.map((d) => {
                    const worse = d.higherIsWorse ? d.delta > 0 : d.delta < 0;
                    const tiny = Math.abs(d.pct) < 1;
                    return (
                      <tr key={d.key}>
                        <th scope="row">{d.label}</th>
                        <td>{fmt(d.base, d.unit)}</td>
                        <td>{fmt(d.scenario, d.unit)}</td>
                        <td style={{ color: tiny ? undefined : worse ? STATUS.critical : STATUS.good, fontWeight: 600 }}>
                          {d.pct > 0 ? '+' : ''}
                          {d.pct.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, marginTop: 6 }}>
                <input type="checkbox" checked={st.showVolumeDelta} onChange={(e) => setShowVolumeDelta(e.target.checked)} />
                Show traffic change on the map (
                <span style={{ color: SCENARIO_COLORS.more }}>more</span> / <span style={{ color: SCENARIO_COLORS.less }}>less</span>)
              </label>
              <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: '6px 0 0' }}>
                One simulated morning each, so small differences (a few %) can be noise. The simulation’s baseline is not calibrated to traffic counts.
              </p>
            </>
          )}
        </section>
      </div>
    </aside>
  );
}
