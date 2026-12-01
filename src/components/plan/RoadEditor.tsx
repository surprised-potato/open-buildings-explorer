/**
 * The road inspector's scenario section (Plan view): lanes each way, direction, speed limit, capacity and
 * closure of the selected roads. Every change goes into the scenario at once and the map redraws while the
 * network re-routes in the background.
 */
import { useEffect, useMemo, useState } from 'react';
import { Ban, Minus, Plus, RotateCcw } from 'lucide-react';
import { CLOSURE_MODE_OPTIONS, dropRoadDirection, setRoadClosed, setRoadDirection, setRoadField, type PlanState } from '../../scenario/store';
import { roadState, type Flow, type Value } from '../../scenario/roadState';
import type { MobilityModeId } from '../../utils/mobilityTypes';
import { segmentName } from './describeEdit';

const MAX_LANES = 6;

function Changed({ today, now, unit = '' }: { today: string; now: string; unit?: string }) {
  if (today === now) return <span style={{ color: 'var(--text-muted)' }}>today</span>;
  return (
    <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
      {today}
      {unit} → {now}
      {unit}
    </span>
  );
}

const show = (v: Value<number | null>, digits = 0) => (v.mixed ? 'mixed' : v.value === null ? '—' : v.value.toFixed(digits));

function Reset({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className="btn btn-icon btn-ghost" style={{ width: 22, height: 22 }} onClick={onClick} aria-label={`Reset ${label} to today`} title="Back to today">
      <RotateCcw size={12} />
    </button>
  );
}

function Stepper({ label, value, onChange, disabled, min = 1 }: { label: string; value: number; onChange: (n: number) => void; disabled?: boolean; min?: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <button
        type="button"
        className="btn btn-icon"
        style={{ width: 24, height: 24 }}
        disabled={disabled || value <= min}
        onClick={() => onChange(value - 1)}
        aria-label={`Fewer lanes ${label}`}
        title={value === 1 && min === 0 ? 'No lanes this way: the road becomes one-way' : undefined}
      >
        <Minus size={12} />
      </button>
      <strong style={{ minWidth: 14, textAlign: 'center' }} aria-label={`Lanes ${label}`}>
        {value}
      </strong>
      <button type="button" className="btn btn-icon" style={{ width: 24, height: 24 }} disabled={disabled || value >= MAX_LANES} onClick={() => onChange(value + 1)} aria-label={`More lanes ${label}`}>
        <Plus size={12} />
      </button>
    </span>
  );
}

/** A range input that commits shortly after the last move, so dragging does not re-route on every pixel. */
function useCommitted(value: number, commit: (v: number) => void, ms = 180): [number, (v: number) => void] {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  const change = (v: number) => {
    setLocal(v);
    if (timer) clearTimeout(timer);
    setTimer(setTimeout(() => commit(v), ms));
  };
  return [local, change];
}

export function RoadEditor({ st, segs }: { st: PlanState; segs: number[] }) {
  const current = (st.pending ? st.preview : st.applied) ?? null;
  const state = useMemo(() => {
    if (!st.base || !st.link || !segs.length) return null;
    return roadState(
      {
        base: st.base,
        current: current?.dataset ?? st.base,
        appendedFrom: current?.diagnostics.appendedFrom ?? null,
        link: st.link,
        inventory: st.inventory,
        scenario: st.scenario,
      },
      segs
    );
  }, [st.base, st.link, st.inventory, st.scenario, current, segs]);

  const speedToday = state?.today.speedKmh.value ?? 30;
  const [speed, setSpeed] = useCommitted(state?.scenario.speedKmh.value ?? speedToday, (v) => setRoadField(segs, 'speedKmh', v === speedToday ? undefined : v));
  const [cap, setCap] = useCommitted(Math.round((state?.scenario.capacityFactor.value ?? 1) * 100), (v) => setRoadField(segs, 'capacityFactor', v === 100 ? undefined : v / 100));

  if (!state) return null;
  const { today, scenario: now } = state;
  const flow = now.flow.value;
  const along = state.alongCompass ? `towards ${state.alongCompass}` : 'along the way';
  const against = state.againstCompass ? `towards ${state.againstCompass}` : 'against the way';
  const flowLabel: Record<Flow | 'closed', string> = { both: 'Two-way', ab: `One-way ${along}`, ba: `One-way ${against}`, closed: 'Closed' };
  const lanesChanged = (f: 'lanesFwd' | 'lanesBwd') => now[f].value !== today[f].value;
  const setLanes = (f: 'lanesFwd' | 'lanesBwd', n: number) => {
    // 0 lanes one way: one-way the other way, keeping that direction's lanes
    if (n === 0) dropRoadDirection(segs, f, now[f === 'lanesFwd' ? 'lanesBwd' : 'lanesFwd'].value);
    else setRoadField(segs, f, n === today[f].value ? undefined : n);
  };
  // on a two-way road either direction can go down to 0 (which makes it one-way)
  const minLanes = flow === 'both' ? 0 : 1;
  const modes = state.closedModes;
  const setModes = (m: MobilityModeId[]) => setRoadClosed(segs, true, m);
  const title = segs.length === 1 ? segmentName(st, segs[0]) : `${segs.length} road pieces`;

  return (
    <section className="layer-card" aria-label="Scenario: road" style={{ display: 'grid', gap: 8, fontSize: 11.5, marginTop: 8 }}>
      <div>
        <h3 className="section-label" style={{ margin: 0 }}>
          Scenario · {title}
        </h3>
        <div style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>Changes apply at once. Shift-click more roads to edit them together.</div>
      </div>

      <div style={{ display: 'grid', gap: 4 }}>
        <div style={{ color: 'var(--text-secondary)' }}>Direction</div>
        <div className="segmented-control" role="radiogroup" aria-label="Direction">
          {(['both', 'ab', 'ba'] as Flow[]).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={flow === f}
              className={`segmented-btn ${flow === f ? 'active' : ''}`}
              onClick={() => setRoadDirection(segs, f === today.flow.value ? undefined : f)}
              title={f === today.flow.value ? `${flowLabel[f]} (today)` : flowLabel[f]}
            >
              {f === 'both' ? 'Two-way' : f === 'ab' ? `→ ${state.alongCompass || 'along'}` : `→ ${state.againstCompass || 'against'}`}
            </button>
          ))}
        </div>
        <div>
          <Changed today={flowLabel[today.flow.value]} now={now.flow.mixed ? 'mixed' : flowLabel[flow]} />
          {flow !== today.flow.value && <Reset label="direction" onClick={() => setRoadDirection(segs, undefined)} />}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '4px 8px', alignItems: 'center' }}>
        <div style={{ gridColumn: '1 / -1', color: 'var(--text-secondary)' }}>Lanes</div>
        {(flow === 'both' || flow === 'ab' || flow === 'closed') && (
          <>
            <span>
              {along} <Changed today={String(today.lanesFwd.value)} now={show(now.lanesFwd)} />
            </span>
            <Stepper label={along} value={now.lanesFwd.value} min={minLanes} onChange={(n) => setLanes('lanesFwd', n)} />
            {lanesChanged('lanesFwd') ? <Reset label={`lanes ${along}`} onClick={() => setRoadField(segs, 'lanesFwd', undefined)} /> : <span />}
          </>
        )}
        {(flow === 'both' || flow === 'ba' || flow === 'closed') && (
          <>
            <span>
              {against} <Changed today={String(today.lanesBwd.value || '—')} now={show(now.lanesBwd)} />
            </span>
            <Stepper label={against} value={Math.max(1, now.lanesBwd.value)} min={minLanes} onChange={(n) => setLanes('lanesBwd', n)} />
            {lanesChanged('lanesBwd') ? <Reset label={`lanes ${against}`} onClick={() => setRoadField(segs, 'lanesBwd', undefined)} /> : <span />}
          </>
        )}
      </div>

      <label style={{ display: 'grid', gridTemplateColumns: '84px 1fr 52px auto', gap: 6, alignItems: 'center' }}>
        <span style={{ color: 'var(--text-secondary)' }}>Speed limit</span>
        <input type="range" min={10} max={100} step={5} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Speed limit km/h" />
        <span>{speed} km/h</span>
        {now.speedKmh.value !== today.speedKmh.value ? <Reset label="speed limit" onClick={() => setRoadField(segs, 'speedKmh', undefined)} /> : <span />}
      </label>

      <label style={{ display: 'grid', gridTemplateColumns: '84px 1fr 52px auto', gap: 6, alignItems: 'center' }}>
        <span style={{ color: 'var(--text-secondary)' }}>Capacity</span>
        <input type="range" min={25} max={150} step={5} value={cap} onChange={(e) => setCap(Number(e.target.value))} aria-label="Capacity percent" />
        <span>{cap}%</span>
        {now.capacityFactor.value !== 1 ? <Reset label="capacity" onClick={() => setRoadField(segs, 'capacityFactor', undefined)} /> : <span />}
      </label>

      <div style={{ display: 'grid', gap: 4 }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 600 }}>
          <input type="checkbox" checked={state.closed.value} onChange={(e) => setRoadClosed(segs, e.target.checked)} aria-label="Closed" />
          <Ban size={12} /> Closed{state.closed.mixed ? ' (some of them)' : ''}
        </label>
        {state.closed.value && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', fontSize: 11 }}>
            <span style={{ color: 'var(--text-muted)', width: '100%' }}>To (none ticked = all traffic):</span>
            {CLOSURE_MODE_OPTIONS.map((m) => (
              <label key={m.id} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={modes.includes(m.id)} onChange={(e) => setModes(e.target.checked ? [...modes, m.id] : modes.filter((x) => x !== m.id))} />
                {m.label}
              </label>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
