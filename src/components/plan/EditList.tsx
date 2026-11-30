/** The scenario's edits: switch each on or off, delete it, undo the last. */
import { Trash2, Undo2 } from 'lucide-react';
import { removeEdit, toggleEdit, undoLastEdit, type PlanState } from '../../scenario/store';
import { describeEdit } from './describeEdit';

export function EditList({ st }: { st: PlanState }) {
  const edits = st.scenario?.edits ?? [];
  return (
    <>
      <div className="control-row">
        <h3 className="section-label" style={{ margin: 0 }}>
          Edits ({edits.length})
        </h3>
        {edits.length > 0 && (
          <button type="button" className="btn btn-ghost" onClick={undoLastEdit} title="Undo the last edit">
            <Undo2 size={13} /> Undo
          </button>
        )}
      </div>
      {edits.length === 0 ? (
        <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 0' }}>No edits yet: this scenario is today’s network.</p>
      ) : (
        <ol style={{ margin: '4px 0 0', paddingLeft: 0, listStyle: 'none', fontSize: 11.5, display: 'grid', gap: 4 }}>
          {edits.map((e) => {
            const off = e.enabled === false;
            return (
              <li key={e.id} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', justifyContent: 'space-between', opacity: off ? 0.5 : 1 }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                  <input type="checkbox" checked={!off} onChange={() => toggleEdit(e.id)} aria-label={`Apply: ${e.label ?? describeEdit(st, e)}`} title={off ? 'Switched off: click to apply this edit' : 'Click to switch this edit off without deleting it'} />
                  <span style={{ textDecoration: off ? 'line-through' : undefined }}>{e.label ?? describeEdit(st, e)}</span>
                </label>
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
