/** Junction tool: control type, priority and allowed turns per approach, and signal timing. */
import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, CornerUpLeft, RotateCcw } from 'lucide-react';
import { buildJunctionConfigs } from '../../utils/junctionSignals';
import { junctionInfo, scenarioControlAt, scenarioRulesAt, type JunctionLeg } from '../../scenario/junctionInfo';
import { setJunctionEdit, setReachTarget, type PlanState } from '../../scenario/store';
import { artContext, bearingOf, isOpen, pointOn } from '../../layers/roadArt/geometry';
import { compassName } from '../../scenario/junctionInfo';
import { JUNCTION_CONTROLS, type ApproachRule, type JunctionControl, type TurnKind } from '../../scenario/types';
import { STATUS } from '../../theme/palette';
import { CONTROL_HELP, CONTROL_NAMES, TURN_NAMES, edgeStreet, junctionName } from './describeEdit';

const TURN_ICON: Record<TurnKind, typeof ArrowUp> = { left: ArrowLeft, straight: ArrowUp, right: ArrowRight, u: CornerUpLeft };
const TURN_ORDER: TurnKind[] = ['left', 'straight', 'right', 'u'];

interface LegRule {
  ban: TurnKind[];
  priority: '' | 'major' | 'minor';
}

/** The legs and rules the junction currently has, as editable state. */
function initialRules(st: PlanState, node: number): Map<number, LegRule> {
  const out = new Map<number, LegRule>();
  if (!st.scenario) return out;
  for (const [edge, r] of scenarioRulesAt(st.scenario, node)) out.set(edge, { ban: [...r.banTurns], priority: r.priority ?? '' });
  return out;
}

export function JunctionInspector({ st }: { st: PlanState }) {
  const node = st.pickedNode;
  const ds = st.applied?.dataset ?? st.base;
  const info = useMemo(() => (ds && node !== null ? junctionInfo(st.base ?? ds, node) : null), [ds, st.base, node]);
  const config = useMemo(() => (ds && node !== null ? buildJunctionConfigs(ds).junctions.find((j) => j.nodeId === node) ?? null : null), [ds, node]);
  const edit = st.scenario?.edits.find((e) => e.kind === 'junction' && e.node === node);
  // exits of the junction, for the lane reachability view
  const exits = useMemo(() => {
    if (!ds || node === null || node >= ds.nNodes) return [];
    const c = artContext(ds);
    const out: Array<{ edge: number; compass: string }> = [];
    for (let k = c.outOffs[node]; k < c.outOffs[node + 1]; k += 1) {
      const x = c.outEdges[k];
      if (isOpen(c, x)) out.push({ edge: x, compass: compassName(bearingOf(pointOn(c, x, 5, false))) });
    }
    return out;
  }, [ds, node]);
  const [split, setSplit] = useState<boolean>(() => Boolean(edit && edit.kind === 'junction' && edit.signalMode === 'split'));
  const [control, setControl] = useState<JunctionControl | ''>(() => (st.scenario && node !== null ? scenarioControlAt(st.scenario, node) ?? '' : ''));
  const [rules, setRules] = useState<Map<number, LegRule>>(() => (node !== null ? initialRules(st, node) : new Map()));
  const [cycle, setCycle] = useState<string>(() => String(edit && edit.kind === 'junction' && edit.cycleSec ? edit.cycleSec : ''));
  const [greens, setGreens] = useState<number[] | null>(() => (edit && edit.kind === 'junction' && edit.greenSplitsSec ? edit.greenSplitsSec : null));

  if (node === null || !info) {
    return <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>No junction picked. Click a junction on the map (zoom in until its road ends meet).</p>;
  }

  const effective: JunctionControl = control || info.todayControl;
  const ruleOf = (edge: number): LegRule => rules.get(edge) ?? { ban: [], priority: '' };
  const patch = (edge: number, p: Partial<LegRule>) =>
    setRules((cur) => {
      const next = new Map(cur);
      next.set(edge, { ...ruleOf(edge), ...p });
      return next;
    });
  const toggleTurn = (leg: JunctionLeg, t: TurnKind) => {
    const r = ruleOf(leg.edge);
    patch(leg.edge, { ban: r.ban.includes(t) ? r.ban.filter((x) => x !== t) : [...r.ban, t] });
  };

  const stuck = info.legs.filter((l) => l.turns.length > 0 && l.turns.every((t) => ruleOf(l.edge).ban.includes(t)));
  const phases = config?.phases ?? [];
  const cycleSec = Number(cycle) || config?.cycleSec || 90;
  const greenOf = (i: number) => greens?.[i] ?? phases[i]?.fixedGreenSec ?? 0;
  const greenTotal = phases.reduce((a, _, i) => a + greenOf(i), 0);
  const lost = phases.length * ((config?.amberSec ?? 3) + (config?.allRedSec ?? 2));
  const greenBudget = Math.max(0, cycleSec - lost);

  const apply = () => {
    const approaches: ApproachRule[] = [];
    for (const l of info.legs) {
      const r = ruleOf(l.edge);
      if (r.ban.length || r.priority) approaches.push({ edge: l.edge, ...(r.ban.length ? { banTurns: r.ban } : {}), ...(r.priority ? { priority: r.priority } : {}) });
    }
    setJunctionEdit({
      node,
      ...(control && control !== info.todayControl ? { control } : {}),
      ...(approaches.length ? { approaches } : {}),
      ...(effective === 'signal' && cycle ? { cycleSec: Number(cycle) } : {}),
      ...(effective === 'signal' && greens ? { greenSplitsSec: greens } : {}),
      ...(effective === 'signal' && split ? { signalMode: 'split' as const } : {}),
    });
  };
  const revert = () => {
    setJunctionEdit({ node });
    setControl('');
    setRules(new Map());
    setCycle('');
    setGreens(null);
    setSplit(false);
  };

  return (
    <div style={{ display: 'grid', gap: 8, fontSize: 11 }}>
      <div>
        <div style={{ fontWeight: 600, fontSize: 12 }}>{junctionName(st, node)}</div>
        <div style={{ color: 'var(--text-secondary)' }}>
          {info.legs.length} approaches · today: {CONTROL_NAMES[info.todayControl].toLowerCase()}
          {info.todaySource === 'osm' ? ' (from OSM)' : info.todaySource === 'inferred' ? ' (inferred)' : ''}
        </div>
      </div>

      <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 3 }}>
        <legend style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 2 }}>Control</legend>
        {JUNCTION_CONTROLS.map((c) => (
          <label key={c} title={CONTROL_HELP[c]} style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
            <input type="radio" name="junction-control" checked={effective === c} onChange={() => setControl(c)} />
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
                    value={r.priority}
                    onChange={(e) => patch(leg.edge, { priority: e.target.value as LegRule['priority'] })}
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
                  const banned = r.ban.includes(t);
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
                        textDecoration: banned ? 'line-through' : undefined,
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
            <input className="text-input" type="number" min={30} max={240} value={cycle} placeholder={String(config?.cycleSec ?? 90)} onChange={(e) => setCycle(e.target.value)} />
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
        </div>
      )}

      {effective === 'signal' && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }} title="Draw one arrow head per turn group instead of one head per approach (display only: phases are per approach)">
          <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          Arrow heads per turn group
        </label>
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

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" onClick={apply}>
          Apply to scenario
        </button>
        <button type="button" className="btn" onClick={revert} title="Remove this junction's edit from the scenario">
          <RotateCcw size={13} /> Back to today
        </button>
      </div>
    </div>
  );
}
