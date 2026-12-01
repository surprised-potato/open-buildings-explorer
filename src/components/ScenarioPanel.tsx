/** Plan view: build a traffic scenario on the map and compare it with today's network. */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Ban,
  Download,
  FilePlus2,
  Gauge,
  MousePointer2,
  Pencil,
  Play,
  Route,
  Square,
  TrafficCone,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { downloadText } from '../reports/export';
import {
  CLOSURE_MODE_OPTIONS,
  addEdit,
  cancelCompare,
  clearPicked,
  ensurePlanData,
  getPlanState,
  loadScenario,
  newScenario,
  renameScenario,
  runCompare,
  scenarioJson,
  setLive,
  setShowVolumeDelta,
  setTool,
  undoDraftPoint,
  usePlanState,
  type PlanState,
  type PlanTool,
} from '../scenario/store';
import { DirectionInspector } from './plan/DirectionInspector';
import { EditList } from './plan/EditList';
import { JunctionInspector } from './plan/JunctionInspector';
import { ScoreCard } from './plan/ScoreCard';
import { segmentName } from './plan/describeEdit';
import { DEFAULT_SPEED } from '../scenario/modeSpeeds';
import { SCENARIO_COLORS } from '../layers/builtins/scenarioLayer';
import type { MobilityModeId } from '../utils/mobilityTypes';
import { decodeSegment, roadClassLabel } from '../utils/roadInventory';
import { STATUS } from '../theme/palette';
import { APP_BASE } from '../utils/appBase';


/** Example scenarios shipped in scenarios/<place>/*.json. */
const EXAMPLES = import.meta.glob('../../scenarios/*/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const TOOLS: Array<{ id: PlanTool; label: string; icon: typeof Ban; key: string; help: string }> = [
  { id: 'select', label: 'Select', icon: MousePointer2, key: 'V', help: 'Click a junction or road to look at it. Nothing changes until you apply an edit.' },
  { id: 'close', label: 'Close', icon: Ban, key: 'C', help: 'Click roads on the map to pick them, then close them to all traffic or some modes.' },
  { id: 'direction', label: 'Direction', icon: ArrowLeftRight, key: 'D', help: 'Click roads to pick them, then make them one-way (either way) or two-way.' },
  { id: 'junction', label: 'Junction', icon: TrafficCone, key: 'J', help: 'Click a junction to set how it is controlled, which turns are allowed, who has priority and its signal timing.' },
  { id: 'road', label: 'New road', icon: Route, key: 'R', help: 'Click on an existing road to start, add bend points, and finish on another road. Ends snap to the network.' },
  { id: 'modify', label: 'Lanes', icon: Pencil, key: 'L', help: 'Click roads to pick them, then change lanes, speed limit or capacity.' },
];

const ROAD_CLASSES = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];

function segLabel(st: PlanState, seg: number): string {
  const s = st.inventory ? decodeSegment(st.inventory, seg) : null;
  if (!s) return `Segment ${seg}`;
  return `${segmentName(st, seg)}${s.bridge ? ' (bridge)' : ''} · ${Math.round(s.length_m)} m`;
}

const fmt = (v: number, unit: string) =>
  `${unit === '' && Math.abs(v) < 2 ? v.toFixed(2) : v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1)}${unit ? ` ${unit}` : ''}`;

export function ScenarioPanel({ onClose, onGoSimulate }: { onClose: () => void; onGoSimulate: () => void }) {
  const st = usePlanState();
  const fileRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void ensurePlanData(APP_BASE);
  }, [st.place]);

  // tool shortcuts (V C D J R L), Esc to leave the tool; ignored while typing
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || el?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (ev.key === 'Escape') return setTool('none');
      const t = TOOLS.find((x) => x.key.toLowerCase() === ev.key.toLowerCase());
      if (t) setTool(getPlanState().tool === t.id ? 'none' : t.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // tool forms
  const [closeModes, setCloseModes] = useState<MobilityModeId[]>([]);
  const [lanes, setLanes] = useState('');
  const [speed, setSpeed] = useState('');
  const [capPct, setCapPct] = useState('');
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

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const problems = loadScenario(JSON.parse(await f.text()));
      setMessage(problems.length ? problems.join(' ') : `Loaded “${f.name}”.`);
    } catch (e) {
      setMessage(`Could not read ${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const toolHelp = TOOLS.find((t) => t.id === st.tool)?.help;

  return (
    <aside className="hud-analytics glass-panel" aria-label="Traffic scenario">
      {header}
      <div className="hud-inspector-body scrollable-panel">
        <section className="layer-card">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => newScenario()} title="Start an empty scenario">
              <FilePlus2 size={13} /> New
            </button>
            <button type="button" className="btn" onClick={() => fileRef.current?.click()} title="Open a scenario JSON file">
              <Upload size={13} /> Open
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => downloadText(`${scenario.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'scenario'}.json`, 'application/json', scenarioJson())}
              title="Save the scenario as a JSON file"
            >
              <Download size={13} /> Save
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
          </div>
          {examples.length > 0 && (
            <div className="control-row" style={{ marginTop: 8 }}>
              <label htmlFor="scenario-example" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                Example
              </label>
              <select
                id="scenario-example"
                className="select-input"
                value=""
                onChange={(e) => {
                  const ex = examples.find((x) => x.path === e.target.value);
                  if (ex) setMessage(loadScenario(structuredClone(ex.json)).join(' ') || `Loaded “${ex.name}”.`);
                }}
                style={{ flex: 1, minWidth: 0, fontSize: 11 }}
              >
                <option value="">Load an example…</option>
                {examples.map((x) => (
                  <option key={x.path} value={x.path}>
                    {x.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {message && <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0 0' }}>{message}</p>}
        </section>

        <section className="layer-card">
          <h3 className="section-label" style={{ marginTop: 0 }}>
            Add an edit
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
                onClick={() => setTool(st.tool === id ? 'none' : id)}
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </div>
          {toolHelp && <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0' }}>{toolHelp}</p>}

          {(st.tool === 'close' || st.tool === 'modify') && (
            <div style={{ display: 'grid', gap: 6 }}>
              {st.picked.length === 0 ? (
                <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>No roads picked yet. Turn on Road Inventory in Layers if roads are hard to hit.</p>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, maxHeight: 110, overflowY: 'auto' }}>
                  {st.picked.map((s) => (
                    <li key={s}>{segLabel(st, s)}</li>
                  ))}
                </ul>
              )}
              {st.tool === 'close' ? (
                <>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Closed to (none ticked = all traffic):</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', fontSize: 11 }}>
                    {CLOSURE_MODE_OPTIONS.map((m) => (
                      <label key={m.id} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                        <input
                          type="checkbox"
                          checked={closeModes.includes(m.id)}
                          onChange={(e) => setCloseModes((cur) => (e.target.checked ? [...cur, m.id] : cur.filter((x) => x !== m.id)))}
                        />
                        {m.label}
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={st.picked.length === 0}
                    onClick={() => addEdit({ kind: 'close', segments: st.picked, ...(closeModes.length ? { modes: closeModes } : {}) })}
                  >
                    <Ban size={13} /> Close {st.picked.length || ''} road piece{st.picked.length === 1 ? '' : 's'}
                  </button>
                </>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
                    <label>
                      Lanes per direction
                      <input className="text-input" type="number" min={1} max={6} value={lanes} placeholder="unchanged" onChange={(e) => setLanes(e.target.value)} />
                    </label>
                    <label>
                      Speed limit (km/h)
                      <input className="text-input" type="number" min={5} max={120} value={speed} placeholder="unchanged" onChange={(e) => setSpeed(e.target.value)} />
                    </label>
                    <label>
                      Capacity (%)
                      <input className="text-input" type="number" min={5} max={300} value={capPct} placeholder="100" onChange={(e) => setCapPct(e.target.value)} />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={st.picked.length === 0 || (!lanes && !speed && !capPct)}
                    onClick={() => {
                      addEdit({
                        kind: 'modify',
                        segments: st.picked,
                        ...(lanes ? { lanesPerDir: Number(lanes) } : {}),
                        ...(speed ? { speedKmh: Number(speed) } : {}),
                        ...(capPct ? { capacityFactor: Number(capPct) / 100 } : {}),
                      });
                    }}
                  >
                    <Pencil size={13} /> Apply change
                  </button>
                </>
              )}
              {st.picked.length > 0 && (
                <button type="button" className="btn btn-ghost" onClick={clearPicked}>
                  Clear picked roads
                </button>
              )}
            </div>
          )}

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

          {(st.tool === 'junction' || (st.tool === 'select' && st.pickedNode !== null)) && <JunctionInspector key={`${st.pickedNode ?? -1}:${JSON.stringify(st.scenario?.edits.filter((e) => (e.kind === 'junction' || e.kind === 'signal') && e.node === st.pickedNode) ?? [])}`} st={st} />}
          {st.tool === 'select' && st.pickedNode === null && st.picked.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5 }}>
              {st.picked.map((sg) => (
                <li key={sg}>{segLabel(st, sg)}</li>
              ))}
            </ul>
          )}
          {st.tool === 'direction' && <DirectionInspector st={st} />}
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
