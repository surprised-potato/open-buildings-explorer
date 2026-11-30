/** Direction tool: make the picked roads one-way along or against the OSM drawing, or two-way. */
import { useState } from 'react';
import { ArrowLeftRight, ArrowRight, ArrowLeft } from 'lucide-react';
import { addEdit, clearPicked, type PlanState } from '../../scenario/store';
import type { DirectionEdit } from '../../scenario/types';
import { segmentName } from './describeEdit';

const OPTIONS: Array<{ flow: DirectionEdit['flow']; label: string; hint: string; icon: typeof ArrowRight }> = [
  { flow: 'both', label: 'Two-way', hint: 'Traffic both ways; adds the missing reverse lanes', icon: ArrowLeftRight },
  { flow: 'ab', label: 'One-way, as drawn', hint: 'Along the direction OSM draws the road (shown by the arrows after you apply)', icon: ArrowRight },
  { flow: 'ba', label: 'One-way, reversed', hint: 'Against the direction OSM draws the road', icon: ArrowLeft },
];

export function DirectionInspector({ st }: { st: PlanState }) {
  const [flow, setFlow] = useState<DirectionEdit['flow']>('ab');
  const n = st.picked.length;
  const names = [...new Set(st.picked.map((s) => segmentName(st, s)))];
  return (
    <div style={{ display: 'grid', gap: 6, fontSize: 11 }}>
      {n === 0 ? (
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>No roads picked yet. Click a road, or several, then choose the direction. Click it again to unpick.</p>
      ) : (
        <div>
          <div style={{ fontWeight: 600 }}>
            {names.slice(0, 3).join(', ')}
            {names.length > 3 ? ` +${names.length - 3}` : ''} ({n} piece{n === 1 ? '' : 's'})
          </div>
        </div>
      )}
      <div role="radiogroup" aria-label="Direction of travel" style={{ display: 'grid', gap: 4 }}>
        {OPTIONS.map(({ flow: f, label, hint, icon: Icon }) => (
          <label key={f} title={hint} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="radio" name="road-direction" checked={flow === f} onChange={() => setFlow(f)} />
            <Icon size={13} /> {label}
          </label>
        ))}
      </div>
      <div style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{OPTIONS.find((o) => o.flow === flow)?.hint}. Arrows show the result on the map once applied; if they point the wrong way, pick the other one-way option.</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn btn-primary" disabled={n === 0} onClick={() => addEdit({ kind: 'direction', segments: st.picked, flow })}>
          Apply direction
        </button>
        {n > 0 && (
          <button type="button" className="btn btn-ghost" onClick={clearPicked}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
