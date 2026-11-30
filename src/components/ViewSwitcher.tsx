import { BarChart3, ClipboardCheck, Compass, Droplets, FileText, Play, TrafficCone } from 'lucide-react';
import { useEffect } from 'react';
import { useTwinStore } from '../layers/registry';
import { APP_VIEWS, type AppView } from '../layers/types';
import { Tooltip } from './Tooltip';

const VIEW_META: Record<AppView, { label: string; hint: string; icon: typeof Compass }> = {
  questions: { label: 'Questions', hint: 'Business & governance questions, live RPT gap KPIs, and field CRUD', icon: ClipboardCheck },
  explore: { label: 'Explore', hint: 'Layers, search and building details', icon: Compass },
  analyze: { label: 'Analyze', hint: 'Compare barangays and pick sites', icon: BarChart3 },
  simulate: { label: 'Simulate', hint: 'Run the traffic and mobility simulation', icon: Play },
  reports: { label: 'Reports', hint: 'Preview and export city and barangay reports', icon: FileText },
  plan: { label: 'Plan', hint: 'Road closures, new roads and bridges, signals: compare a scenario with today', icon: TrafficCone },
  water: { label: 'Water', hint: 'Watersheds, mini-hydro, bulk water and interactive dam designer', icon: Droplets },
};

function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

export function ViewSwitcher() {
  const { activeView, setActiveView } = useTwinStore();

  // Keys 1-5 switch views (ignored while typing or with modifiers).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const i = Number(e.key) - 1;
      if (Number.isInteger(i) && i >= 0 && i < APP_VIEWS.length) setActiveView(APP_VIEWS[i]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setActiveView]);

  return (
    <div className="segmented-control view-switcher" role="tablist" aria-label="Workspace view">
      {APP_VIEWS.map((v, i) => {
        const { label, hint, icon: Icon } = VIEW_META[v];
        return (
          <Tooltip
            key={v}
            side="bottom"
            content={
              <>
                <strong>{label}</strong>
                {hint}. Shortcut: {i + 1}
              </>
            }
            style={{ display: 'flex' }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === v}
              aria-label={label}
              className={`segmented-btn view-btn ${activeView === v ? 'active' : ''}`}
              onClick={() => setActiveView(v)}
            >
              <Icon size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
