/** Plan view: build a traffic scenario on the map and compare it with today's network. */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Download,
  FilePlus2,
  Gauge,
  Pencil,
  Play,
  Route,
  Square,
  TrafficCone,
  Trash2,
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
  loadScenario,
  newScenario,
  removeEdit,
  renameScenario,
  runCompare,
  scenarioJson,
  setLive,
  setShowVolumeDelta,
  setTool,
  undoDraftPoint,
  undoLastEdit,
  usePlanState,
  type PlanState,
  type PlanTool,
} from '../scenario/store';
import { DEFAULT_SPEED } from '../scenario/modeSpeeds';
import type { ScenarioEdit } from '../scenario/types';
import { SCENARIO_COLORS } from '../layers/builtins/scenarioLayer';
import type { MobilityModeId } from '../utils/mobilityTypes';
import { decodeSegment, roadClassLabel } from '../utils/roadInventory';
import { STATUS } from '../theme/palette';
import { APP_BASE } from '../utils/appBase';


/** Example scenarios shipped in scenarios/<place>/*.json. */
const EXAMPLES = import.meta.glob('../../scenarios/*/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const TOOLS: Array<{ id: PlanTool; label: string; icon: typeof Ban; help: string }> = [
  { id: 'close', label: 'Close', icon: Ban, help: 'Click roads on the map to pick them, then close them to all traffic or some modes.' },
  { id: 'modify', label: 'Change', icon: Pencil, help: 'Click roads to pick them, then change lanes, speed limit or direction.' },
  { id: 'road', label: 'New road', icon: Route, help: 'Click on an existing road to start, add bend points, and finish on another road. Ends snap to the network.' },
  { id: 'signal', label: 'Signal', icon: TrafficCone, help: 'Click a junction to add, remove or retime its traffic signal.' },
];

const ROAD_CLASSES = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];

function segLabel(st: PlanState, seg: number): string {
  const s = st.inventory ? decodeSegment(st.inventory, seg) : null;
  if (!s) return `Segment ${seg}`;
  return `${s.name || `Unnamed ${roadClassLabel(s.hw).toLowerCase()}`}${s.bridge ? ' (bridge)' : ''} · ${Math.round(s.length_m)} m`;
}

function describeEdit(st: PlanState, e: ScenarioEdit): string {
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
        e.oneway ? (e.oneway === 'both' ? 'two-way' : `one-way ${e.oneway}`) : '',
        e.capacityFactor && e.capacityFactor !== 1 ? `${Math.round(e.capacityFactor * 100)}% capacity` : '',
      ].filter(Boolean);
      return `Change ${roads(e.segments, e.edges)}: ${parts.join(', ')}`;
    }
    case 'addRoad':
      return `New ${e.structure === 'bridge' ? 'bridge' : e.structure === 'tunnel' ? 'tunnel' : 'road'}${e.name ? ` “${e.name}”` : ''}: ${roadClassLabel(e.roadClass).toLowerCase()}, ${e.lanesPerDir} lane${e.lanesPerDir > 1 ? 's' : ''}/dir, ${e.speedKmh} km/h${e.twoWay ? '' : ', one-way'}`;
    case 'signal':
      return e.action === 'add'
        ? `Add signal at junction ${e.node}${e.cycleSec ? ` (${e.cycleSec} s cycle)` : ''}`
        : e.action === 'remove'
          ? `Remove signal at junction ${e.node}`
          : `Retime signal at junction ${e.node} to ${e.cycleSec ?? '?'} s`;
    default:
      return 'Edit';
  }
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

  // tool forms
  const [closeModes, setCloseModes] = useState<MobilityModeId[]>([]);
  const [lanes, setLanes] = useState('');
  const [speed, setSpeed] = useState('');
  const [oneway, setOneway] = useState<'' | 'forward' | 'backward' | 'both'>('');
  const [capPct, setCapPct] = useState('');
  const [road, setRoad] = useState({ name: '', roadClass: 'secondary', lanes: 1, speed: 50, twoWay: true, structure: 'road' as 'road' | 'bridge' | 'tunnel' });
  const [cycle, setCycle] = useState('90');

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
            {TOOLS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={st.tool === id}
                className={`segmented-btn ${st.tool === id ? 'active' : ''}`}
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
                      Direction
                      <select className="select-input" value={oneway} onChange={(e) => setOneway(e.target.value as typeof oneway)}>
                        <option value="">unchanged</option>
                        <option value="forward">One-way, as drawn in OSM</option>
                        <option value="backward">One-way, against OSM drawing</option>
                        <option value="both">Two-way</option>
                      </select>
                    </label>
                    <label>
                      Capacity (%)
                      <input className="text-input" type="number" min={5} max={300} value={capPct} placeholder="100" onChange={(e) => setCapPct(e.target.value)} />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={st.picked.length === 0 || (!lanes && !speed && !oneway && !capPct)}
                    onClick={() => {
                      addEdit({
                        kind: 'modify',
                        segments: st.picked,
                        ...(lanes ? { lanesPerDir: Number(lanes) } : {}),
                        ...(speed ? { speedKmh: Number(speed) } : {}),
                        ...(oneway ? { oneway } : {}),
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

          {st.tool === 'signal' && (
            <div style={{ display: 'grid', gap: 6, fontSize: 11 }}>
              {st.pickedNode === null ? (
                <div style={{ color: 'var(--text-muted)' }}>No junction picked.</div>
              ) : (
                <>
                  <div>Junction {st.pickedNode}</div>
                  <label>
                    Cycle length (s)
                    <input className="text-input" type="number" min={30} max={240} value={cycle} onChange={(e) => setCycle(e.target.value)} />
                  </label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-primary" onClick={() => addEdit({ kind: 'signal', node: st.pickedNode!, action: 'add', cycleSec: Number(cycle) || undefined })}>
                      Add signal
                    </button>
                    <button type="button" className="btn" onClick={() => addEdit({ kind: 'signal', node: st.pickedNode!, action: 'retime', cycleSec: Number(cycle) || 90 })}>
                      Retime
                    </button>
                    <button type="button" className="btn" onClick={() => addEdit({ kind: 'signal', node: st.pickedNode!, action: 'remove' })}>
                      Remove signal
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        <section className="layer-card">
          <div className="control-row">
            <h3 className="section-label" style={{ margin: 0 }}>
              Edits ({scenario.edits.length})
            </h3>
            {scenario.edits.length > 0 && (
              <button type="button" className="btn btn-ghost" onClick={undoLastEdit} title="Undo the last edit">
                <Undo2 size={13} /> Undo
              </button>
            )}
          </div>
          {scenario.edits.length === 0 ? (
            <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 0' }}>No edits yet: this scenario is today’s network.</p>
          ) : (
            <ol style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 11.5, display: 'grid', gap: 4 }}>
              {scenario.edits.map((e) => (
                <li key={e.id}>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'flex-start', justifyContent: 'space-between' }}>
                    <span>{e.label ?? describeEdit(st, e)}</span>
                    <button type="button" className="btn btn-icon btn-ghost" style={{ width: 22, height: 22 }} aria-label="Delete edit" title="Delete" onClick={() => removeEdit(e.id)}>
                      <Trash2 size={12} />
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {diag && scenario.edits.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6, display: 'grid', gap: 3 }}>
              <div>
                Network: {diag.closedEdges} closed, {diag.modifiedEdges} changed, {diag.addedEdges} new links
                {diag.signalsAdded ? `, ${diag.signalsAdded} signal${diag.signalsAdded > 1 ? 's' : ''} added` : ''}
                {diag.signalsRemoved ? `, ${diag.signalsRemoved} removed` : ''} · re-routed in {diag.ms} ms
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
