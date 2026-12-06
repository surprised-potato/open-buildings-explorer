import {
  Activity,
  Briefcase,
  Building2,
  ClipboardCopy,
  Download,
  Droplets,
  FileText,
  Landmark,
  ListOrdered,
  LayoutDashboard,
  MapPin,
  Printer,
  Route,
  ShieldCheck,
  Store,
  Users,
  Waves,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { downloadText, openPrintable, reportToCsv, reportToHtml } from '../reports/export';
import { takeReportRequest } from '../reports/request';
import type { ReportOutput, UnelectrifiedCluster } from '../reports/types';
import type { BuildingPoiRecord } from '../layers/types';
import {
  BACKGROUND_LABEL,
  getBackgroundStats,
  getReportSimulation,
  isBackgroundRunning,
  runBackgroundSimulation,
} from '../reports/headlessSim';
import { aggregateTripGeneration, type TripGenSnapshot } from '../reports/tripGeneration';
import { aggregateCorridors, findStreet, loadEdgeStreets, type CorridorSnapshot, type EdgeStreets } from '../reports/corridors';
import { TOPICS, findTopic, lguContext } from '../reports/topics';
import { loadRoadInventory, loadRoadInventoryIndex, type RoadInventoryFile, type RoadInventoryIndex, type RoadSegment } from '../utils/roadInventory';
import { loadWaterCandidates } from '../watershed/loader';
import type { WatershedCandidates } from '../watershed/types';
import { RoadSegmentTable, type Bbox } from './reports/RoadSegmentTable';
import { RankingsView } from './reports/RankingsView';
import { useLensViewActions } from './useLensViews';
import {
  loadProvince,
  parseScopeKey,
  resolveScope,
  scopeKey,
  scopeOfUnitId,
  type ProvinceData,
  type ReportScope,
} from '../reports/units';
import { PLACE_SLUG, placeFile, setActivePlace } from '../utils/place';
import { ReportView } from './reports/ReportView';
import { DATA_BASE } from '../utils/appBase';
import { loadPowerPoints, type PowerPoints } from '../reports/energy';


const TOPIC_ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  people: Users,
  buildings: Building2,
  jobs: Briefcase,
  property: Landmark,
  electricity: Zap,
  hazards: Waves,
  water: Droplets,
  business: Store,
  mobility: Activity,
  roads: Route,
  quality: ShieldCheck,
};

const TOPIC_KEY = 'twin.reportTopic';
/** Pseudo-topic: the LGU rankings table instead of a report. */
const RANKINGS = 'rankings';
const HASH_KEY = 'reports';

/** "electricity:main@lgu/talisay" ⇄ topic, view and scope, for the shareable hash. */
function parseHash(): { topic: string; view: string | null; scope: ReportScope } | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.hash.replace(/^#/, '')).get(HASH_KEY);
  if (!raw) return null;
  const [tv, sk] = raw.split('@');
  const [topic, view] = tv.split(':');
  const scope = parseScopeKey(sk);
  return scope && topic ? { topic, view: view || null, scope } : null;
}

function writeHash(value: string | null) {
  if (typeof window === 'undefined') return;
  const cur = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  if (value) cur.set(HASH_KEY, value);
  else cur.delete(HASH_KEY);
  const next = cur.toString();
  window.history.replaceState(null, '', next ? `#${next}` : window.location.pathname + window.location.search);
}

function storedTopic(): string | null {
  try {
    return window.localStorage.getItem(TOPIC_KEY);
  } catch {
    return null;
  }
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function ReportsPanel({ onClose, onFitBounds }: { onClose: () => void; onFitBounds?: (bbox: [number, number, number, number]) => void }) {
  const { buildingPois, mobilityStats, selectedBarangayName, setSelectedBarangayName, setActiveView, placeVersion, toggleLayer, setSelectedFeature } = useTwinStore();
  const { enterLens } = useLensViewActions();

  // ------------------------------------------------------------ what to show
  const [initial] = useState(() => {
    const asked = takeReportRequest();
    if (asked) return { topic: asked.topic, view: null as string | null, scope: asked.scope };
    const hashed = parseHash();
    if (hashed) return hashed;
    const scope: ReportScope = selectedBarangayName
      ? { level: 'barangay', lgu: PLACE_SLUG, barangay: selectedBarangayName }
      : { level: 'lgu', lgu: PLACE_SLUG };
    return { topic: storedTopic() ?? 'overview', view: null as string | null, scope };
  });
  const [scope, setScope] = useState<ReportScope>(initial.scope);
  const [topicId, setTopicId] = useState(initial.topic === RANKINGS ? RANKINGS : findTopic(initial.topic).id);
  const rankings = topicId === RANKINGS;
  const [viewId, setViewId] = useState<string | null>(initial.view);

  // ------------------------------------------------------------ province data (all LGUs, loaded once)
  const [province, setProvince] = useState<ProvinceData | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoadError(null);
    loadProvince(DATA_BASE, (done, total) => live && setProgress({ done, total }))
      .then((p) => live && setProvince(p))
      .catch((e: unknown) => live && setLoadError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [attempt]);

  const data = useMemo(() => (province ? resolveScope(province, scope) : null), [province, scope]);
  const level = data?.scope.level ?? scope.level;
  const lgu = data?.scope.lgu ?? scope.lgu ?? null;
  const topic = findTopic(topicId);
  const views = topic.views?.(level) ?? [];
  const view = views.find((v) => v.id === viewId) ?? views[0] ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const isActivePlace = useMemo(() => Boolean(lgu && lgu === PLACE_SLUG), [lgu, placeVersion]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TOPIC_KEY, rankings ? RANKINGS : topic.id);
    } catch {
      /* storage blocked */
    }
    if (rankings) writeHash(`${RANKINGS}@province`);
    else if (data) writeHash(`${topic.id}${view && views.length > 1 ? `:${view.id}` : ''}@${scopeKey(data.scope)}`);
  }, [rankings, topic.id, view, views.length, data]);
  useEffect(() => () => writeHash(null), []);

  // ------------------------------------------------------------ per-LGU extras: POI pins, dark clusters
  const [pois, setPois] = useState<Record<string, BuildingPoiRecord> | null>(null);
  const [clusters, setClusters] = useState<UnelectrifiedCluster[] | null>(null);
  const wantsPois = Boolean(topic.needs?.pois && level === 'lgu' && lgu);
  const wantsClusters = Boolean(topic.needs?.clusters && level === 'lgu' && lgu);
  useEffect(() => {
    setPois(null);
    if (!wantsPois || !lgu) return;
    if (lgu === PLACE_SLUG && Object.keys(buildingPois).length) {
      setPois(buildingPois);
      return;
    }
    let live = true;
    fetch(`${DATA_BASE}${placeFile('building_pois.json', lgu)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, BuildingPoiRecord>>) : null))
      .then((p) => live && setPois(p ?? {}))
      .catch(() => live && setPois({}));
    return () => {
      live = false;
    };
  }, [wantsPois, lgu, buildingPois]);
  useEffect(() => {
    setClusters(null);
    if (!wantsClusters || !lgu) return;
    let live = true;
    // The province file (what the map layer reads), filtered to this LGU: the per-LGU copies are not published.
    fetch(`${DATA_BASE}data/_region/unelectrified_clusters.geojson`)
      .then((r) => (r.ok ? r.json() : null))
      .then((fc: { features?: Array<{ geometry: { coordinates: number[][][] }; properties: Omit<UnelectrifiedCluster, 'center'> & { place?: string } }> } | null) => {
        if (!live) return;
        setClusters(
          (fc?.features ?? []).filter((f) => f.properties.place === lgu).map((f) => {
            const ring = f.geometry.coordinates[0];
            return { ...f.properties, center: [(ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2] as [number, number] };
          })
        );
      })
      .catch(() => live && setClusters([]));
    return () => {
      live = false;
    };
  }, [wantsClusters, lgu]);

  const [roadInventory, setRoadInventory] = useState<RoadInventoryFile | null | undefined>(undefined);
  const wantsRoads = Boolean(topic.needs?.roads && level !== 'province' && lgu);
  useEffect(() => {
    setRoadInventory(undefined);
    if (!wantsRoads || !lgu) return;
    let live = true;
    void loadRoadInventory(lgu).then((r) => live && setRoadInventory(r));
    return () => {
      live = false;
    };
  }, [wantsRoads, lgu]);
  const [roadIndex, setRoadIndex] = useState<RoadInventoryIndex | null | undefined>(undefined);
  const [waterCandidates, setWaterCandidates] = useState<WatershedCandidates | null | undefined>(undefined);
  const [powerPoints, setPowerPoints] = useState<PowerPoints | null | undefined>(undefined);
  const wantsRoadIndex = Boolean(topic.needs?.roads && level === 'province');
  useEffect(() => {
    if (!wantsRoadIndex) return;
    let live = true;
    void loadRoadInventoryIndex().then((r) => live && setRoadIndex(r));
    return () => {
      live = false;
    };
  }, [wantsRoadIndex]);

  // ------------------------------------------------------------ simulation (LGU open on the map only)
  const wantsSim = Boolean(!rankings && view?.needsSim && isActivePlace);
  const wantsCorridors = Boolean(view?.needsCorridors && isActivePlace);
  const wantsTally = Boolean(view?.needsTripTally && isActivePlace);
  const [bg, setBg] = useState<{ running: boolean; progress: number; error: string | null }>({ running: false, progress: 0, error: null });
  const [simVersion, setSimVersion] = useState(0);
  const [edgeStreets, setEdgeStreets] = useState<EdgeStreets | null>(null);
  const [corridors, setCorridors] = useState<CorridorSnapshot | null>(null);
  const [tripGen, setTripGen] = useState<TripGenSnapshot | null>(null);
  const [corridorA, setCorridorA] = useState<string | null>(null);
  const [corridorB, setCorridorB] = useState<string | null>(null);
  const simSource = getReportSimulation()?.source ?? null;

  const startBackground = useCallback((force = false) => {
    if (isBackgroundRunning()) return;
    if (!force && (getReportSimulation() || getBackgroundStats())) return;
    setBg({ running: true, progress: 0, error: null });
    runBackgroundSimulation(DATA_BASE, (f) => setBg((s) => ({ ...s, progress: f })))
      .then(() => {
        setBg({ running: false, progress: 1, error: null });
        setSimVersion((v) => v + 1);
      })
      .catch((e: unknown) => setBg({ running: false, progress: 0, error: e instanceof Error ? e.message : String(e) }));
  }, []);
  useEffect(() => {
    if (wantsSim) startBackground();
  }, [wantsSim, startBackground]);

  useEffect(() => {
    if (!wantsCorridors) return;
    let live = true;
    void loadEdgeStreets(DATA_BASE).then((s) => live && setEdgeStreets(s));
    return () => {
      live = false;
    };
  }, [wantsCorridors, placeVersion]);
  useEffect(() => {
    if (!wantsCorridors || !edgeStreets) return;
    const take = () => {
      const sim = getReportSimulation()?.sim;
      setCorridors(sim ? { rows: aggregateCorridors(edgeStreets, sim.getEdgeLengthsKm(), sim.getEdgeLoad()), takenAt: Date.now() } : null);
    };
    take();
    const id = window.setInterval(take, 2000);
    return () => window.clearInterval(id);
  }, [wantsCorridors, edgeStreets, simVersion]);
  useEffect(() => {
    if (!wantsTally) return;
    const take = () => {
      const sim = getReportSimulation()?.sim;
      const bt = sim?.dataset.buildings;
      setTripGen(sim && bt ? aggregateTripGeneration(bt, sim.dataset.meta.zones.map((z) => z.name), sim.getTripTally()) : null);
    };
    take();
    const id = window.setInterval(take, 2000);
    return () => window.clearInterval(id);
  }, [wantsTally, simVersion]);
  // Default comparison: the Burgos vs C.L. Montelibano question that started this (Bacolod).
  useEffect(() => {
    if (!corridors) return;
    setCorridorA((cur) => cur ?? findStreet(corridors.rows, 'Burgos Street')?.key ?? findStreet(corridors.rows, 'Burgos')?.key ?? null);
    setCorridorB((cur) => cur ?? findStreet(corridors.rows, 'Montelibano Avenue')?.key ?? findStreet(corridors.rows, 'Montelibano')?.key ?? null);
  }, [corridors]);
  const streetOptions = useMemo(
    () => (corridors?.rows ?? []).filter((r) => r.lengthKm >= 0.3).sort((x, y) => x.name.localeCompare(y.name)),
    [corridors]
  );

  // ------------------------------------------------------------ the report
  useEffect(() => {
    if (topic.id !== 'water' || waterCandidates !== undefined) return;
    let live = true;
    void loadWaterCandidates(DATA_BASE).then((w) => {
      if (live) setWaterCandidates(w);
    });
    return () => {
      live = false;
    };
  }, [topic.id, waterCandidates]);

  useEffect(() => {
    if (topic.id !== 'energy' || powerPoints !== undefined) return;
    let live = true;
    void loadPowerPoints(DATA_BASE).then((p) => {
      if (live) setPowerPoints(p);
    });
    return () => {
      live = false;
    };
  }, [topic.id, powerPoints]);

  const report = useMemo<ReportOutput | null>(() => {
    if (!data) return null;
    const ctx = data.bundle
      ? lguContext(data.bundle, data.scope.level === 'barangay' ? data.subject.name : null, {
          pois,
          clusters,
          mobilityStats: isActivePlace ? (mobilityStats.loaded ? mobilityStats : getBackgroundStats()) : null,
          tripGen: isActivePlace ? tripGen : null,
          corridors: isActivePlace ? corridors : null,
          corridorA,
          corridorB,
        })
      : null;
    try {
      return topic.build({ data, ctx, view: view?.id ?? null, isActivePlace, roads: roadInventory, roadIndex, water: waterCandidates, power: powerPoints });
    } catch (e) {
      console.error('Report failed', e);
      return { title: topic.title, subtitle: 'This report could not be built for this place.', sections: [], caveats: [] };
    }
    // simVersion: background run finished, stats object changed in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, topic, view, isActivePlace, pois, clusters, roadInventory, roadIndex, waterCandidates, powerPoints, mobilityStats, tripGen, corridors, corridorA, corridorB, simVersion]);

  // ------------------------------------------------------------ actions
  const go = useCallback((next: ReportScope) => {
    setScope(next);
    if (next.level === 'barangay' && next.lgu === PLACE_SLUG) setSelectedBarangayName(next.barangay ?? null);
  }, [setSelectedBarangayName]);

  const showOnMap = useCallback(async () => {
    if (!data) return;
    const s = data.scope;
    const bbox = data.subject.bbox;
    if (s.lgu && s.lgu !== PLACE_SLUG) {
      try {
        await setActivePlace(DATA_BASE, s.lgu);
      } catch {
        /* stay on the current place */
      }
    }
    setSelectedBarangayName(s.level === 'barangay' ? s.barangay ?? null : null);
    setActiveView('explore');
    onClose();
    if (bbox && onFitBounds) window.setTimeout(() => onFitBounds(bbox), 60);
  }, [data, onClose, onFitBounds, setActiveView, setSelectedBarangayName]);

  /** Road table row: open that road on the map, selected in the inspector. */
  const showRoad = useCallback(
    async (seg: RoadSegment, bbox: Bbox) => {
      const lgu = data?.scope.lgu;
      if (lgu && lgu !== PLACE_SLUG) {
        try {
          await setActivePlace(DATA_BASE, lgu);
        } catch {
          return;
        }
      }
      toggleLayer('road-inventory', true);
      setActiveView('explore');
      onClose();
      const { lon, lat, x0, y0, x1, y1, ...rest } = seg;
      setSelectedFeature({ layerId: 'road-inventory', layerName: 'Road Inventory', id: seg.seg, coordinates: [lon, lat], properties: rest });
      // pad very short segments so the map does not zoom in all the way
      const pad = 0.0015;
      const box: Bbox = [Math.min(bbox[0], x0) - pad, Math.min(bbox[1], y0) - pad, Math.max(bbox[2], x1) + pad, Math.max(bbox[3], y1) + pad];
      if (onFitBounds) window.setTimeout(() => onFitBounds(box), 60);
    },
    [data, onClose, onFitBounds, setActiveView, setSelectedFeature, toggleLayer]
  );

  const fileSlug = data
    ? [topic.id, view && views.length > 1 ? view.id : null, data.scope.level === 'province' ? 'negros-occidental' : data.scope.lgu, data.scope.barangay ? slugify(data.scope.barangay) : null]
        .filter(Boolean)
        .join('-')
    : topic.id;
  const [copied, setCopied] = useState(false);

  // A new place or topic starts at the top of the page.
  const mainRef = useRef<HTMLDivElement>(null);
  const pageKey = `${topic.id}:${view?.id ?? ''}:${data ? scopeKey(data.scope) : ''}`;
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [pageKey]);

  const lguUnit = data && lgu ? province?.lgus.find((u) => u.lgu === lgu) ?? null : null;
  const pct = progress.total ? Math.round((100 * progress.done) / progress.total) : 0;

  return (
    <aside className="hud-reports glass-panel" aria-label="Reports">
      <header className="hud-inspector-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <FileText size={15} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Reports</h2>
        </div>
        <nav className="report-scope" aria-label="Report scope">
          <button type="button" className={`report-crumb ${level === 'province' ? 'active' : ''}`} onClick={() => go({ level: 'province' })} disabled={!province}>
            {province?.name ?? 'Negros Occidental'}
          </button>
          <span aria-hidden="true">›</span>
          <select
            className="text-input report-crumb-select"
            aria-label="LGU"
            value={level === 'province' ? '' : lgu ?? ''}
            disabled={!province}
            onChange={(e) => go(e.target.value ? { level: 'lgu', lgu: e.target.value } : { level: 'province' })}
          >
            <option value="">All 32 LGUs</option>
            {province?.lgus.map((u) => (
              <option key={u.id} value={u.lgu!}>{u.name}</option>
            ))}
          </select>
          {level !== 'province' && lguUnit && (
            <>
              <span aria-hidden="true">›</span>
              <select
                className="text-input report-crumb-select"
                aria-label="Barangay"
                value={level === 'barangay' ? data?.scope.barangay ?? '' : ''}
                onChange={(e) => go(e.target.value ? { level: 'barangay', lgu: lguUnit.lgu!, barangay: e.target.value } : { level: 'lgu', lgu: lguUnit.lgu! })}
              >
                <option value="">All {lguUnit.children.length} barangays</option>
                {[...lguUnit.children]
                  .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
                  .map((u) => (
                    <option key={u.id} value={u.name}>{u.name}</option>
                  ))}
              </select>
            </>
          )}
          <button type="button" className="btn report-map-btn" onClick={() => void showOnMap()} disabled={!data} title="Close reports and show this place on the map">
            <MapPin size={13} aria-hidden="true" /> Show on map
          </button>
        </nav>
        <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close reports" title="Close">
          <X size={15} />
        </button>
      </header>

      <div className="reports-layout">
        <nav className="reports-side scrollable-panel" aria-label="Report topics">
          <div className="report-list" role="listbox" aria-label="Topics">
            <button
              type="button"
              role="option"
              aria-selected={rankings}
              className={`report-item ${rankings ? 'active' : ''}`}
              onClick={() => setTopicId(RANKINGS)}
              title="Rank LGUs, barangays, congressional districts or utility areas by any indicator of a lens"
            >
              <span className="report-item-icon" aria-hidden="true"><ListOrdered size={16} /></span>
              <span className="report-item-text">
                <span className="report-item-title">Rankings</span>
                <span className="report-item-desc">LGUs, barangays, districts or utility areas side by side, by lens, with a map.</span>
              </span>
            </button>
            {TOPICS.map((t) => {
              const Icon = TOPIC_ICONS[t.id] ?? FileText;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="option"
                  aria-selected={!rankings && t.id === topic.id}
                  className={`report-item ${!rankings && t.id === topic.id ? 'active' : ''}`}
                  onClick={() => {
                    setTopicId(t.id);
                    setViewId(null);
                  }}
                  title={t.description}
                >
                  <span className="report-item-icon" aria-hidden="true"><Icon size={16} /></span>
                  <span className="report-item-text">
                    <span className="report-item-title">{t.title}</span>
                    <span className="report-item-desc">{t.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="reports-main scrollable-panel" ref={mainRef}>
          {rankings && province && (
            <section className="report-preview rankings-preview">
              <RankingsView
                province={province}
                onOpenLgu={(slug) => {
                  setTopicId('overview');
                  setViewId(null);
                  go({ level: 'lgu', lgu: slug });
                }}
                onShowOnMap={(lens, tier, choice) => {
                  void enterLens(lens, tier, choice);
                  setActiveView('explore');
                  onClose();
                }}
              />
            </section>
          )}
          {!rankings && (
          <div className="report-toolbar">
            {views.length > 1 && (
              <div className="segmented-control report-views" role="tablist" aria-label={`${topic.title} views`}>
                {views.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    role="tab"
                    aria-selected={v.id === view?.id}
                    className={`segmented-btn ${v.id === view?.id ? 'active' : ''}`}
                    onClick={() => setViewId(v.id)}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            )}

            {wantsCorridors && (
              <section className="report-streets">
                {([['Street A', corridorA, setCorridorA], ['Street B', corridorB, setCorridorB]] as const).map(([label, value, set]) => (
                  <label key={label} className="report-street">
                    <span className="section-label">{label}</span>
                    <select className="text-input" value={value ?? ''} onChange={(e) => set(e.target.value || null)} disabled={streetOptions.length === 0}>
                      <option value="">Select a street…</option>
                      {streetOptions.map((r) => (
                        <option key={r.key} value={r.key}>{r.name}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </section>
            )}

            {wantsSim && (
              <section className="report-source" aria-live="polite">
                {bg.running ? (
                  <>
                    <span>Running a background simulation (06:30 to 08:30)… {Math.round(bg.progress * 100)}%</span>
                    <progress value={bg.progress} max={1} aria-label="Background simulation progress" />
                  </>
                ) : bg.error ? (
                  <>
                    <span>Could not run the simulation: {bg.error}</span>
                    <button type="button" className="btn" onClick={() => startBackground(true)}>Retry</button>
                  </>
                ) : simSource === 'live' ? (
                  <span>Source: live simulation (Simulate view)</span>
                ) : simSource === 'background' ? (
                  <>
                    <span>Source: {BACKGROUND_LABEL}</span>
                    <button type="button" className="btn" onClick={() => startBackground(true)} title="Run the scenario again">Re-run</button>
                  </>
                ) : null}
              </section>
            )}

            {wantsTally && simSource === 'live' && (
              <section>
                <button type="button" className="btn" onClick={() => getReportSimulation()?.sim.resetTripTally()} title="Start counting trips from zero">
                  Reset counts
                </button>
              </section>
            )}

            <section className="report-actions">
              <button type="button" className="btn" disabled={!report} onClick={() => report && downloadText(`${fileSlug}.csv`, 'text/csv', reportToCsv(report))}>
                <Download size={13} /> CSV
              </button>
              <button
                type="button"
                className="btn"
                disabled={!report}
                onClick={() =>
                  report &&
                  void navigator.clipboard.writeText(reportToCsv(report)).then(
                    () => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    },
                    () => undefined
                  )
                }
                title="Copy every table as CSV, to paste into a spreadsheet"
              >
                <ClipboardCopy size={13} /> {copied ? 'Copied' : 'Copy'}
              </button>
              <button type="button" className="btn" disabled={!report} onClick={() => report && openPrintable(reportToHtml(report))} title="Opens a printable page; use Print > Save as PDF">
                <Printer size={13} /> Print / PDF
              </button>
            </section>
          </div>
          )}

          <section className="report-preview" aria-live="polite">
            {!province && !loadError && (
              <div className="report-loading">
                <p className="report-note">Loading the province: {progress.done} of {progress.total || 32} LGUs…</p>
                <progress value={pct} max={100} aria-label="Loading LGU data" />
              </div>
            )}
            {loadError && (
              <p className="report-note">
                Could not load the report data: {loadError}{' '}
                <button type="button" className="btn" onClick={() => setAttempt((a) => a + 1)}>Retry</button>
              </p>
            )}
            {!rankings && wantsSim && bg.running && (
              <p className="report-note">Preparing this report: simulating the morning peak in the background. The map and other reports stay usable.</p>
            )}
            {!rankings && report && !(wantsSim && bg.running) && <ReportView report={report} onOpenRow={(id) => go(scopeOfUnitId(id))} />}
            {!rankings && report && topic.id === 'roads' && view?.id === 'segments' && roadInventory && (
              <RoadSegmentTable
                file={roadInventory}
                barangay={data?.scope.level === 'barangay' ? data.subject.name : null}
                fileSlug={fileSlug}
                onZoom={(seg, bbox) => void showRoad(seg, bbox)}
              />
            )}
          </section>
        </div>
      </div>
    </aside>
  );
}
