/** Traffic view: the live simulation, the scenario being edited on the map, and the comparison with today. */
import { useEffect, useMemo, useState } from 'react';
import {
  Gauge,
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
  renameScenario,
  runCompare,
  setLive,
  setShowVolumeDelta,
  undoDraftPoint,
  usePlanState,
} from '../scenario/store';
import { EditList } from './plan/EditList';
import { LiveChart } from './plan/LiveChart';
import { MobilityTabPanel } from './MobilityTabPanel';
import { SavedScenarios } from './plan/SavedScenarios';
import { ScoreCard } from './plan/ScoreCard';
import { DEFAULT_SPEED } from '../scenario/modeSpeeds';
import { SCENARIO_COLORS } from '../layers/builtins/scenarioLayer';
import { roadClassLabel } from '../utils/roadInventory';
import { STATUS } from '../theme/palette';
import { DATA_BASE } from '../utils/appBase';


/** Example scenarios shipped in scenarios/<place>/*.json. */
const EXAMPLES = import.meta.glob('../../scenarios/*/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const ROAD_CLASSES = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential'];


const fmt = (v: number, unit: string) =>
  `${unit === '' && Math.abs(v) < 2 ? v.toFixed(2) : v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1)}${unit ? ` ${unit}` : ''}`;

export function ScenarioPanel({ onClose, onFitBounds }: { onClose: () => void; onFitBounds?: (bbox: [number, number, number, number]) => void }) {
  const st = usePlanState();

  useEffect(() => {
    void ensurePlanData(DATA_BASE);
  }, [st.place]);

  const [tabPicked, setTab] = useState<'live' | 'scenario' | 'compare'>('live');
  // drawing a new road needs its form, which is on the Scenario tab
  const tab = st.tool === 'road' ? 'scenario' : tabPicked;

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
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Traffic</h2>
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


  return (
    <aside className="hud-analytics glass-panel" aria-label="Traffic scenario">
      {header}
      <div className="insp-tabs segmented-control" role="tablist" aria-label="Traffic panel" style={{ margin: '0 12px 6px' }}>
        {(['live', 'scenario', 'compare'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`segmented-btn ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
            {t === 'live' ? 'Live' : t === 'scenario' ? `Scenario${scenario.edits.length ? ` · ${scenario.edits.length}` : ''}` : 'Compare'}
          </button>
        ))}
      </div>
      <div className="hud-inspector-body scrollable-panel">
        {tab === 'live' && (
          <>
            <section className="layer-card" aria-label="Network being simulated" style={{ display: 'grid', gap: 6 }}>
              <div className="segmented-control" role="radiogroup" aria-label="Network being simulated">
                <button type="button" role="radio" aria-checked={!st.live} className={`segmented-btn ${!st.live ? 'active' : ''}`} onClick={() => setLive(false)}>
                  Today
                </button>
                <button type="button" role="radio" aria-checked={st.live} className={`segmented-btn ${st.live ? 'active' : ''}`} onClick={() => setLive(true)}>
                  Scenario{scenario.edits.length ? ` (${scenario.edits.filter((e) => e.enabled !== false).length})` : ''}
                </button>
              </div>
              <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: 0 }}>
                {st.live
                  ? 'Edits made on the map go into the running simulation as you make them: travellers keep their trips, those whose way was closed are re-planned, and a share of the rest look for quicker ways each minute.'
                  : 'The simulation runs today’s network. Switch to Scenario to run your edits; the travellers carry over either way.'}
              </p>
            </section>
            <section className="layer-card" aria-label="Live figures">
              <h3 className="section-label" style={{ marginTop: 0 }}>
                Last 45 minutes
              </h3>
              <LiveChart />
            </section>
            <MobilityTabPanel onFitBounds={onFitBounds} />
          </>
        )}
        {tab === 'scenario' && (
          <>
        <SavedScenarios st={st} examples={examples} />

        <section className="layer-card">
          <h3 className="section-label" style={{ marginTop: 0 }}>
            On the map
          </h3>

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
          </>
        )}
        {tab === 'compare' && (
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
        )}
      </div>
    </aside>
  );
}
