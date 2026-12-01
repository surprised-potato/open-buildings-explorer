/** Scenarios saved in this browser: save, save as, open, rename, delete, plus file import / export. */
import { useRef, useState } from 'react';
import { Download, FilePlus2, FolderOpen, Pencil, Redo2, Save, Trash2, Undo2, Upload } from 'lucide-react';
import { downloadText } from '../../reports/export';
import {
  deleteSavedScenario,
  hasUnsavedChanges,
  loadSavedScenario,
  loadScenario,
  newScenario,
  redo,
  renameSavedScenario,
  saveScenario,
  scenarioJson,
  undo,
  type PlanState,
} from '../../scenario/store';

export function SavedScenarios({ st, examples }: { st: PlanState; examples: Array<{ path: string; name: string; json: unknown }> }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const scenario = st.scenario!;
  const unsaved = hasUnsavedChanges(st);
  const confirmDiscard = () => !unsaved || window.confirm('The working scenario has unsaved changes. Discard them?');

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const problems = loadScenario(JSON.parse(await f.text()));
      setMessage(problems.length ? problems.join(' ') : `Imported “${f.name}”.`);
    } catch (e) {
      setMessage(`Could not read ${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <section className="layer-card" aria-label="Saved scenarios" style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn btn-primary" onClick={() => setMessage(saveScenario() ? `Saved “${scenario.name}” in this browser.` : 'This browser refused to store it (private window or storage full).')} title="Save in this browser">
          <Save size={13} /> Save
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            const name = window.prompt('Save a copy as', `${scenario.name} (copy)`);
            if (name !== null) setMessage(saveScenario(name) ? `Saved a copy as “${name}”.` : 'This browser refused to store it.');
          }}
          title="Save a copy under a new name"
        >
          Save as…
        </button>
        <button type="button" className="btn" onClick={() => confirmDiscard() && newScenario()} title="Start an empty scenario">
          <FilePlus2 size={13} /> New
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-icon btn-ghost" disabled={!st.canUndo} onClick={undo} aria-label="Undo" title="Undo (Ctrl+Z)">
          <Undo2 size={13} />
        </button>
        <button type="button" className="btn btn-icon btn-ghost" disabled={!st.canRedo} onClick={redo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={13} />
        </button>
      </div>
      <div style={{ fontSize: 10.5, color: unsaved ? 'var(--accent)' : 'var(--text-muted)' }}>
        {unsaved ? '● Unsaved changes (kept in this browser as a draft until you save)' : st.savedKey ? 'Saved' : 'No changes yet'}
        {st.pending && <span style={{ marginLeft: 8, color: 'var(--text-secondary)' }}>· updating the network…</span>}
      </div>

      {st.saved.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 2, fontSize: 11.5, maxHeight: 150, overflowY: 'auto' }} aria-label="Saved in this browser">
          {st.saved.map((x) => (
            <li key={x.id} style={{ display: 'flex', gap: 4, alignItems: 'center', fontWeight: x.id === scenario.id ? 600 : 400 }}>
              {renaming === x.id ? (
                <input
                  className="text-input"
                  autoFocus
                  value={renameText}
                  aria-label="New name"
                  onChange={(e) => setRenameText(e.target.value)}
                  onBlur={() => {
                    if (renameText.trim()) renameSavedScenario(x.id, renameText.trim());
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                  style={{ flex: 1, fontSize: 11.5 }}
                />
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ flex: 1, justifyContent: 'flex-start', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  onClick={() => confirmDiscard() && loadSavedScenario(x.id) && setMessage(`Opened “${x.name}”.`)}
                  title={`Open (saved ${new Date(x.savedAt).toLocaleString()}, ${x.edits} edit${x.edits === 1 ? '' : 's'})`}
                >
                  <FolderOpen size={12} /> {x.name} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· {x.edits}</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 22, height: 22 }}
                aria-label={`Rename ${x.name}`}
                onClick={() => {
                  setRenaming(x.id);
                  setRenameText(x.name);
                }}
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 22, height: 22 }}
                aria-label={`Delete ${x.name}`}
                onClick={() => window.confirm(`Delete the saved scenario “${x.name}” from this browser?`) && deleteSavedScenario(x.id)}
              >
                <Trash2 size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-ghost" onClick={() => confirmDiscard() && fileRef.current?.click()} title="Open a scenario JSON file">
          <Upload size={13} /> Import
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => downloadText(`${scenario.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'scenario'}.json`, 'application/json', scenarioJson())}
          title="Download the scenario as a JSON file"
        >
          <Download size={13} /> Export
        </button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
        {examples.length > 0 && (
          <select
            className="select-input"
            aria-label="Load an example"
            value=""
            onChange={(e) => {
              const ex = examples.find((x) => x.path === e.target.value);
              if (ex && confirmDiscard()) setMessage(loadScenario(structuredClone(ex.json)).join(' ') || `Loaded “${ex.name}”.`);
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
        )}
      </div>
      {message && <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: 0 }}>{message}</p>}
      <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: 0 }}>Saved scenarios stay in this browser on this device; export a file to share one.</p>
    </section>
  );
}
