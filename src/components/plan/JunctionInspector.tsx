/**
 * The junction inspector's scenario section (Plan view): control type, priority and allowed turns per
 * approach, signal timing and head mode, and the lane reachability view. Every change goes into the scenario
 * at once (one edit per junction) and the map redraws while the network re-routes in the background.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, CornerUpLeft, RotateCcw } from 'lucide-react';
import { buildJunctionConfigs } from '../../utils/junctionSignals';
import { compassName, junctionInfo, scenarioControlAt, scenarioRulesAt, type JunctionLeg } from '../../scenario/junctionInfo';
import { setJunctionEdit, setReachTarget, type PlanState } from '../../scenario/store';
import { JUNCTION_CONTROLS, type ApproachRule, type JunctionControl, type JunctionEdit, type TurnKind } from '../../scenario/types';
import { artContext, bearingOf, isOpen, pointOn } from '../../layers/roadArt/geometry';
import { STATUS } from '../../theme/palette';
import { CONTROL_HELP, CONTROL_NAMES, TURN_NAMES, edgeStreet, junctionName } from './describeEdit';

const TURN_ICON: Record<TurnKind, typeof ArrowUp> = { left: ArrowLeft, straight: ArrowUp, right: ArrowRight, u: CornerUpLeft };
const TURN_ORDER: TurnKind[] = ['left', 'straight', 'right', 'u'];

type Patch = Partial<Pick<JunctionEdit, 'control' | 'approaches' | 'cycleSec' | 'greenSplitsSec' | 'signalMode'>>;

export function JunctionInspector({ st, node: nodeProp }: { st: PlanState; node?: number | null }) {
  const node = nodeProp ?? st.pickedNode;
  const ds = (st.pending ? st.preview?.dataset : null) ?? st.applied?.dataset ?? st.base;
  const info = useMemo(() => (st.base && node !== null && node !== undefined ? junctionInfo(st.base, node) : null), [st.base, node]);
  const config = useMemo(() => (ds && node !== null && node !== undefined ? buildJunctionConfigs(ds).junctions.find((j) => j.nodeId === node) ?? null : null), [ds, node]);
  const exits = useMemo(() => {
    if (!ds || node === null || node === undefined || node >= ds.nNodes) return [];
    const c = artContext(ds);
    const out: Array<{ edge: number; compass: string }> = [];
    for (let k = c.outOffs[node]; k < c.outOffs[node + 1]; k += 1) {
      const x = c.outEdges[k];
      if (isOpen(c, x)) out.push({ edge: x, compass: compassName(bearingOf(pointOn(c, x, 5, false))) });
    }
    return out;
  }, [ds, node]);
  const edit = [...(st.scenario?.edits ?? [])].reverse().find((e): e is JunctionEdit => e.kind === 'junction' && e.node === node && e.enabled !== false);
  // timing inputs keep their own text while typing; valid values are committed as they are typed
  const [cycleText, setCycleText] = useState(edit?.cycleSec ? String(edit.cycleSec) : '');
  useEffect(() => setCycleText(edit?.cycleSec ? String(edit.cycleSec) : ''), [edit?.cycleSec]);
  const [greens, setGreens] = useState<number[] | null>(edit?.greenSplitsSec ?? null);
  useEffect(() => setGreens(edit?.greenSplitsSec ?? null), [edit?.greenSplitsSec]);
  const [greenTimer, setGreenTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  if (node === null || node === undefined || !info || !st.scenario) {
    return <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>No junction picked. Click a junction on the map (zoom in until its road ends meet).</p>;
  }

  const control = scenarioControlAt(st.scenario, node);
  const effective: JunctionControl = control ?? info.todayControl;
  const rules = scenarioRulesAt(st.scenario, node);
  const ruleOf = (edge: number) => rules.get(edge) ?? { banTurns: [] as TurnKind[], priority: undefined };

  /** Write the junction's one edit: what it has now with `patch` on top. */
  const commit = (patch: Patch) => {
    const approaches: ApproachRule[] = [];
    for (const [edge, r] of rules) if (r.banTurns.length || r.priority) approaches.push({ edge, ...(r.banTurns.length ? { banTurns: r.banTurns } : {}), ...(r.priority ? { priority: r.priority } : {}) });
    const base: Patch = {
      ...(control && control !== info.todayControl ? { control } : {}),
      ...(approaches.length ? { approaches } : {}),
      ...(edit?.cycleSec ? { cycleSec: edit.cycleSec } : {}),
      ...(edit?.greenSplitsSec ? { greenSplitsSec: edit.greenSplitsSec } : {}),
      ...(edit?.signalMode ? { signalMode: edit.signalMode } : {}),
    };
    const next: Patch = { ...base, ...patch };
    if (next.control === info.todayControl) delete next.control;
    if (next.approaches && !next.approaches.length) delete next.approaches;
    for (const k of Object.keys(next) as Array<keyof Patch>) if (next[k] === undefined) delete next[k];
    setJunctionEdit({ node, ...next }, true);
  };
  const patchLeg = (edge: number, p: { banTurns?: TurnKind[]; priority?: 'major' | 'minor' }) => {
    const approaches: ApproachRule[] = [];
    for (const e of new Set([...rules.keys(), edge])) {
      const r = e === edge ? { ...ruleOf(e), ...p } : ruleOf(e);
      if (r.banTurns.length || r.priority) approaches.push({ edge: e, ...(r.banTurns.length ? { banTurns: r.banTurns } : {}), ...(r.priority ? { priority: r.priority } : {}) });
    }
    commit({ approaches });
  };
  const toggleTurn = (leg: JunctionLeg, t: TurnKind) => {
    const r = ruleOf(leg.edge);
    patchLeg(leg.edge, { banTurns: r.banTurns.includes(t) ? r.banTurns.filter((x) => x !== t) : TURN_ORDER.filter((k) => k === t || r.banTurns.includes(k)) });
  };

  const stuck = info.legs.filter((l) => l.turns.length > 0 && l.turns.every((t) => ruleOf(l.edge).banTurns.includes(t)));
  const phases = config?.phases ?? [];
  const cycleSec = edit?.cycleSec ?? config?.cycleSec ?? 90;
  const greenOf = (i: number) => greens?.[i] ?? phases[i]?.fixedGreenSec ?? 0;
  const greenTotal = phases.reduce((a, _, i) => a + greenOf(i), 0);
  const lost = phases.length * ((config?.amberSec ?? 3) + (config?.allRedSec ?? 2));
  const greenBudget = Math.max(0, cycleSec - lost);

  return (
    <section className="layer-card" aria-label="Scenario: junction" style={{ display: 'grid', gap: 8, fontSize: 11, marginTop: 8 }}>
      <div>
        <h3 className="section-label" style={{ margin: 0 }}>
          Scenario · {junctionName(st, node)}
        </h3>
        <div style={{ color: 'var(--text-secondary)' }}>
          {info.legs.length} approaches · today: {CONTROL_NAMES[info.todayControl].toLowerCase()}
          {info.todaySource === 'osm' ? ' (from OSM)' : info.todaySource === 'inferred' ? ' (inferred)' : ''}. Changes apply at once.
        </div>
      </div>

      <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 3 }}>
        <legend style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 2 }}>Control</legend>
        {JUNCTION_CONTROLS.map((c) => (
          <label key={c} title={CONTROL_HELP[c]} style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
            <input type="radio" name={`junction-control-${node}`} checked={effective === c} onChange={() => commit({ control: c })} />
            <span>
              <strong style={{ fontWeight: 600 }}>{CONTROL_NAMES[c]}</strong>
              {c === info.todayControl && <span style={{ color: 'var(--text-muted)' }}> (today)</span>}
              <span style={{ display: 'block', color: 'var(--text-muted)', fontSize: 10.5 }}>{CONTROL_HELP[c]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div style={{ display: 'grid', gap: 4 }}>
        <div style={{ color: 'var(--text-secondary)' }}>Approaches and allowed turns</div>
        {info.legs.map((leg) => {
          const r = ruleOf(leg.edge);
          return (
            <div key={leg.edge} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 4, alignItems: 'center', padding: '4px 0', borderTop: '1px solid var(--border-subtle)' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {leg.compass} · {edgeStreet(st, leg.edge)}
                </div>
                <div style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                  {leg.lanes} lane{leg.lanes > 1 ? 's' : ''} ·{' '}
                  <select
                    aria-label={`${leg.compass} approach priority`}
                    value={r.priority ?? ''}
                    onChange={(e) => patchLeg(leg.edge, { priority: (e.target.value || undefined) as 'major' | 'minor' | undefined })}
                    style={{ fontSize: 10.5 }}
                  >
                    <option value="">{leg.autoMajor ? 'priority (automatic)' : 'gives way (automatic)'}</option>
                    <option value="major">has priority</option>
                    <option value="minor">gives way</option>
                  </select>
                </div>
              </div>
              <div role="group" aria-label={`${leg.compass} approach turns`} style={{ display: 'flex', gap: 2 }}>
                {TURN_ORDER.map((t) => {
                  const Icon = TURN_ICON[t];
                  const exists = leg.turns.includes(t);
                  const banned = r.banTurns.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      className="btn btn-icon btn-ghost"
                      disabled={!exists}
                      aria-pressed={!banned && exists}
                      aria-label={`${leg.compass} approach, ${TURN_NAMES[t]}: ${!exists ? 'no road' : banned ? 'banned' : 'allowed'}`}
                      title={!exists ? `No road to turn ${TURN_NAMES[t]} into` : banned ? `${TURN_NAMES[t]} banned (click to allow)` : `${TURN_NAMES[t]} allowed (click to ban)`}
                      onClick={() => toggleTurn(leg, t)}
                      style={{
                        width: 24,
                        height: 24,
                        opacity: exists ? 1 : 0.25,
                        color: banned ? STATUS.critical : undefined,
                        outline: banned ? `1px solid ${STATUS.critical}` : undefined,
                      }}
                    >
                      <Icon size={13} />
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {stuck.length > 0 && (
        <div style={{ color: STATUS.serious }}>
          Every turn is banned from {stuck.map((l) => `${l.compass} (${edgeStreet(st, l.edge)})`).join(', ')}: traffic there has no way through.
        </div>
      )}

      {effective === 'signal' && (
        <div style={{ display: 'grid', gap: 4 }}>
          <label style={{ display: 'grid', gap: 2 }}>
            Cycle length (s)
            <input
              className="text-input"
              type="number"
              min={30}
              max={240}
              value={cycleText}
              placeholder={String(config?.cycleSec ?? 90)}
              onChange={(e) => {
                setCycleText(e.target.value);
                const v = Number(e.target.value);
                if (e.target.value === '') commit({ cycleSec: undefined });
                else if (v >= 30 && v <= 240) commit({ cycleSec: v });
              }}
            />
          </label>
          {phases.length > 0 ? (
            <>
              <div style={{ color: 'var(--text-secondary)' }}>Green time per phase (of {greenBudget} s after amber and all-red)</div>
              {phases.map((p, i) => (
                <label key={p.index} style={{ display: 'grid', gridTemplateColumns: '70px 1fr 46px', gap: 6, alignItems: 'center' }}>
                  <span>{p.compassLabel}</span>
                  <input
                    type="range"
                    min={p.minGreenSec}
                    max={Math.max(p.maxGreenSec, p.minGreenSec + 1)}
                    value={greenOf(i)}
                    aria-label={`Phase ${p.compassLabel} green seconds`}
                    onChange={(e) => {
                      const next = phases.map((_, k) => greenOf(k));
                      next[i] = Number(e.target.value);
                      setGreens(next);
                      if (greenTimer) clearTimeout(greenTimer);
                      setGreenTimer(setTimeout(() => commit({ greenSplitsSec: next }), 180));
                    }}
                  />
                  <span>{Math.round(greenOf(i))} s</span>
                </label>
              ))}
              <div style={{ display: 'flex', height: 8, borderRadius: 3, overflow: 'hidden', background: 'var(--border-subtle)' }} aria-hidden>
                {phases.map((p, i) => (
                  <div key={p.index} style={{ width: `${(100 * greenOf(i)) / Math.max(1, cycleSec)}%`, background: i % 2 ? 'var(--accent-secondary, #8b5cf6)' : 'var(--accent)' }} />
                ))}
              </div>
              {greenTotal > greenBudget + 0.5 && <div style={{ color: STATUS.serious }}>The phases add up to {Math.round(greenTotal)} s, more than the cycle allows ({greenBudget} s).</div>}
            </>
          ) : (
            <div style={{ color: 'var(--text-muted)' }}>Phases are worked out from the approaches once the signal exists; set the cycle now.</div>
          )}
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }} title="Draw one arrow head per turn group instead of one head per approach (display only: phases are per approach)">
            <input type="checkbox" checked={edit?.signalMode === 'split'} onChange={(e) => commit({ signalMode: e.target.checked ? 'split' : undefined })} />
            Arrow heads per turn group
          </label>
        </div>
      )}

      {exits.length > 0 && (
        <label style={{ display: 'grid', gap: 2 }}>
          <span style={{ color: 'var(--text-secondary)' }}>Lane reachability to an exit (drawn on the map)</span>
          <select
            aria-label="Lane reachability exit"
            value={st.reachTarget !== null && exits.some((x) => x.edge === st.reachTarget) ? String(st.reachTarget) : ''}
            onChange={(e) => setReachTarget(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">Off</option>
            {exits.map((x) => (
              <option key={x.edge} value={x.edge}>
                {x.compass} · {edgeStreet(st, x.edge)}
              </option>
            ))}
          </select>
          <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
            Green lanes reach the exit without changing lanes, red lanes must change lanes first. Hover a painted arrow to see where its lanes go.
          </span>
        </label>
      )}

      {edit && (
        <div>
          <button type="button" className="btn" onClick={() => setJunctionEdit({ node }, true)} title="Remove this junction's edit from the scenario">
            <RotateCcw size={13} /> Back to today
          </button>
        </div>
      )}
    </section>
  );
}
