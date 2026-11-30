import {
  Activity,
  AlertTriangle,
  Droplets,
  Landmark,
  Filter,
  FlipHorizontal,
  Mountain,
  PenTool,
  RotateCcw,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  clearDamAxis,
  clearHydroLayout,
  ensureWatershedLoaded,
  loadCandidateIntoDamDesigner,
  loadHydroReachLayout,
  loadMaragandangBenchmark,
  selectWaterReach,
  setDamDrawMode,
  setDamHeightOverride,
  setDamTypeOverride,
  setHydroBank,
  setHydroFlowCms,
  setHydroPickMode,
  setWaterTab,
  setWaterWhatIf,
  toggleCaseStudyOverlay,
  toggleDamFlipUpstream,
  undoDamAxisPoint,
  useWaterStore,
  type WaterTab,
} from '../watershed/store';
import type {
  BankSide,
  BulkWaterCandidate,
  ClimateScenario,
  CrossSectionSample,
  DamType,
  HydroCandidate,
  HydroProfileSample,
  ImpoundingCandidate,
  KnownHydroProject,
  WaterProjectKind,
} from '../watershed/types';

interface WaterPanelProps {
  open: boolean;
  onClose: () => void;
  onFlyTo: (camera: {
    center: [number, number];
    zoom?: number;
    pitch?: number;
    bearing?: number;
  }) => void;
}

const MONTH_LABELS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

function HydrographSvg({ monthlyQ }: { monthlyQ: number[] }) {
  const maxQ = Math.max(0.01, ...monthlyQ);
  const w = 280;
  const h = 92;
  const padL = 26;
  const padB = 18;
  const padT = 8;
  const plotW = w - padL - 6;
  const plotH = h - padT - padB;
  const barW = plotW / 12 - 3;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 92, display: 'block' }}>
      <line x1={padL} y1={padT + plotH} x2={w - 4} y2={padT + plotH} stroke="var(--border-subtle)" strokeWidth={1} />
      <text x={padL - 4} y={padT + 8} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {maxQ.toFixed(maxQ >= 10 ? 0 : 1)}
      </text>
      <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        0
      </text>
      {monthlyQ.map((q, i) => {
        const bh = (q / maxQ) * plotH;
        const x = padL + i * (plotW / 12) + 1.5;
        const y = padT + plotH - bh;
        return (
          <g key={i}>
            <rect
              x={x}
              y={y}
              width={Math.max(4, barW)}
              height={Math.max(1, bh)}
              rx={2}
              fill={q <= maxQ * 0.35 ? '#f59e0b' : '#38bdf8'}
              opacity={0.88}
            />
            <text
              x={x + barW / 2}
              y={h - 4}
              textAnchor="middle"
              fontSize={8.5}
              fill="var(--text-muted)"
            >
              {MONTH_LABELS[i]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function ValleyCrossSectionSvg({
  profile,
  crestElevM,
}: {
  profile: CrossSectionSample[];
  crestElevM: number;
}) {
  if (profile.length < 2) return null;
  const w = 290;
  const h = 112;
  const padL = 32;
  const padR = 8;
  const padT = 10;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxDist = Math.max(1, profile[profile.length - 1].distM);
  const allZ = profile.flatMap((p) => [p.zFabdem, p.zGedtm]).concat([crestElevM]);
  const minZ = Math.min(...allZ) - 2;
  const maxZ = Math.max(...allZ) + 4;
  const spanZ = Math.max(5, maxZ - minZ);

  const sx = (d: number) => padL + (d / maxDist) * plotW;
  const sy = (z: number) => padT + plotH - ((z - minZ) / spanZ) * plotH;

  const fabPts = profile.map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zFabdem).toFixed(1)}`).join(' ');
  const gedPts = profile.map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zGedtm).toFixed(1)}`).join(' ');
  const crestY = sy(crestElevM);

  // Shaded water polygon wherever terrain < crestElevM
  const waterPts = profile
    .map((p) => `${sx(p.distM).toFixed(1)},${sy(Math.min(p.zFabdem, crestElevM)).toFixed(1)}`)
    .concat(
      [...profile]
        .reverse()
        .map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zFabdem).toFixed(1)}`)
    )
    .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 112, display: 'block' }}>
      <polygon points={waterPts} fill="#2563eb" opacity={0.35} />
      <line
        x1={padL}
        y1={crestY}
        x2={w - padR}
        y2={crestY}
        stroke="#f43f5e"
        strokeWidth={1.6}
        strokeDasharray="4 2"
      />
      <polyline points={gedPts} fill="none" stroke="#94a3b8" strokeWidth={1.1} strokeDasharray="3 2" />
      <polyline points={fabPts} fill="none" stroke="#38bdf8" strokeWidth={2} />
      <text x={padL - 4} y={padT + 8} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {Math.round(maxZ)}m
      </text>
      <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {Math.round(minZ)}m
      </text>
      <text x={padL} y={h - 4} fontSize={8.5} fill="var(--text-muted)">
        0 m
      </text>
      <text x={w - padR} y={h - 4} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {Math.round(maxDist)} m
      </text>
    </svg>
  );
}

function HydroProfileSvg({ profile }: { profile: HydroProfileSample[] }) {
  if (profile.length < 2) return null;
  const w = 290;
  const h = 112;
  const padL = 34;
  const padR = 8;
  const padT = 10;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxDist = Math.max(1, profile[profile.length - 1].distM);
  const allZ = profile.flatMap((p) => [p.zGround, p.zPipe]);
  const minZ = Math.min(...allZ) - 5;
  const maxZ = Math.max(...allZ) + 8;
  const spanZ = Math.max(10, maxZ - minZ);

  const sx = (d: number) => padL + (d / maxDist) * plotW;
  const sy = (z: number) => padT + plotH - ((z - minZ) / spanZ) * plotH;

  const groundPts = profile.map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zGround).toFixed(1)}`).join(' ');
  const hrSamples = profile.filter((p) => p.segment === 'headrace');
  const penSamples = [
    ...(hrSamples.length > 0 ? [hrSamples[hrSamples.length - 1]] : []),
    ...profile.filter((p) => p.segment === 'penstock'),
  ];
  const hrPts = hrSamples.map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zPipe).toFixed(1)}`).join(' ');
  const penPts = penSamples.map((p) => `${sx(p.distM).toFixed(1)},${sy(p.zPipe).toFixed(1)}`).join(' ');
  const fb = hrSamples[hrSamples.length - 1];

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 112, display: 'block' }}>
      <polyline points={groundPts} fill="none" stroke="#64748b" strokeWidth={1.3} opacity={0.85} />
      {hrPts && (
        <polyline points={hrPts} fill="none" stroke="#14b8a6" strokeWidth={2.2} strokeDasharray="4 2" />
      )}
      {penPts && <polyline points={penPts} fill="none" stroke="#f97316" strokeWidth={2.6} />}
      {fb && (
        <circle cx={sx(fb.distM)} cy={sy(fb.zPipe)} r={3.5} fill="#a855f7" stroke="#0f172a" strokeWidth={1} />
      )}
      <text x={padL - 4} y={padT + 8} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {Math.round(maxZ)}m
      </text>
      <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        {Math.round(minZ)}m
      </text>
      <text x={padL} y={h - 4} fontSize={8.5} fill="var(--text-muted)">
        Weir
      </text>
      <text x={w - padR} y={h - 4} textAnchor="end" fontSize={8.5} fill="var(--text-muted)">
        PH ({(maxDist / 1000).toFixed(2)} km)
      </text>
    </svg>
  );
}

export function WaterPanel({ open, onClose, onFlyTo }: WaterPanelProps) {
  const ws = useWaterStore();
  const [kindFilter, setKindFilter] = useState<'all' | WaterProjectKind>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) void ensureWatershedLoaded();
  }, [open]);

  const filteredHydro = useMemo<HydroCandidate[]>(() => {
    if (!ws.candidates || (kindFilter !== 'all' && kindFilter !== 'hydro')) return [];
    const q = query.trim().toLowerCase();
    return ws.candidates.hydro.filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.lgu.toLowerCase().includes(q)
    );
  }, [ws.candidates, kindFilter, query]);

  const filteredDiversion = useMemo<HydroCandidate[]>(() => {
    if (!ws.candidates || (kindFilter !== 'all' && kindFilter !== 'hydro')) return [];
    const q = query.trim().toLowerCase();
    return (ws.candidates.diversion ?? []).filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.lgu.toLowerCase().includes(q)
    );
  }, [ws.candidates, kindFilter, query]);

  const knownProjects = useMemo<KnownHydroProject[]>(() => {
    if (!ws.candidates || (kindFilter !== 'all' && kindFilter !== 'hydro')) return [];
    const q = query.trim().toLowerCase();
    return (ws.candidates.known_projects ?? []).filter(
      (k) =>
        !q ||
        k.name.toLowerCase().includes(q) ||
        (k.river ?? '').toLowerCase().includes(q) ||
        (k.barangays ?? []).some((b) => b.toLowerCase().includes(q))
    );
  }, [ws.candidates, kindFilter, query]);

  const knownName = (id: string) =>
    ws.candidates?.known_projects?.find((k) => k.id === id)?.short_name ?? id;

  const filteredBulk = useMemo<BulkWaterCandidate[]>(() => {
    if (!ws.candidates || (kindFilter !== 'all' && kindFilter !== 'bulk_water')) return [];
    const q = query.trim().toLowerCase();
    return ws.candidates.bulk_water.filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.lgu.toLowerCase().includes(q) ||
        c.target_name.toLowerCase().includes(q)
    );
  }, [ws.candidates, kindFilter, query]);

  const filteredImpound = useMemo<ImpoundingCandidate[]>(() => {
    if (!ws.candidates || (kindFilter !== 'all' && kindFilter !== 'impounding')) return [];
    const q = query.trim().toLowerCase();
    return ws.candidates.impounding.filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.lgu.toLowerCase().includes(q)
    );
  }, [ws.candidates, kindFilter, query]);

  if (!open) return null;

  const tabs: Array<{ id: WaterTab; label: string }> = [
    { id: 'screener', label: 'Screener' },
    { id: 'catchment', label: 'Catchment' },
    { id: 'hydro', label: 'Hydro' },
    { id: 'dam', label: 'Dam' },
  ];

  return (
    <aside
      className="hud-inspector glass-panel"
      style={{ width: 356, maxWidth: 'calc(100vw - 24px)' }}
      aria-label="Watershed simulation and water resources"
    >
      <div className="hud-dock-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Droplets size={15} style={{ color: '#38bdf8' }} />
          <span style={{ fontWeight: 700, fontSize: 13 }}>Water Resources &amp; Watersheds</span>
        </div>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onClose}
          aria-label="Close water panel"
        >
          <X size={15} />
        </button>
      </div>

      <div style={{ padding: '8px 12px 0' }}>
        <div className="segmented-control" style={{ width: '100%' }} role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={ws.tab === t.id}
              className={`segmented-btn ${ws.tab === t.id ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 11.5 }}
              onClick={() => setWaterTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="hud-dock-body scrollable-panel" style={{ gap: 10 }}>
        {ws.loading && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: 8 }}>
            Loading province watershed network &amp; bare-earth DEM grids…
          </div>
        )}
        {ws.error && (
          <div style={{ fontSize: 12, color: 'var(--danger)', padding: 8 }}>{ws.error}</div>
        )}

        {/* TAB 1: SCREENER */}
        {ws.loaded && ws.tab === 'screener' && (
          <>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <Filter size={13} style={{ color: 'var(--text-muted)' }} />
              <input
                type="search"
                className="text-input"
                placeholder="Filter by river or LGU…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: 1, height: 28, fontSize: 11.5 }}
              />
            </div>

            <div className="segmented-control" style={{ width: '100%' }}>
              {(
                [
                  ['all', 'All'],
                  ['hydro', `Hydro (${(ws.candidates?.hydro.length ?? 0) + (ws.candidates?.diversion?.length ?? 0)})`],
                  ['bulk_water', `Bulk (${ws.candidates?.bulk_water.length ?? 0})`],
                  ['impounding', `Dam (${ws.candidates?.impounding.length ?? 0})`],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`segmented-btn ${kindFilter === k ? 'active' : ''}`}
                  style={{ flex: 1, fontSize: 10.5 }}
                  onClick={() => setKindFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {knownProjects.length > 0 && (
              <section>
                <h4 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Landmark size={12} style={{ color: '#a78bfa' }} /> Known &amp; Proposed Hydro Plants
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {knownProjects.map((k) => (
                    <div key={k.id} className="layer-card" style={{ padding: '8px 10px' }}>
                      <button
                        type="button"
                        style={{ all: 'unset', display: 'block', width: '100%', cursor: 'pointer' }}
                        onClick={() =>
                          onFlyTo({
                            center: [
                              (k.weir_coord[0] + k.powerhouse_coord[0]) / 2,
                              (k.weir_coord[1] + k.powerhouse_coord[1]) / 2,
                            ],
                            zoom: 13,
                            pitch: 50,
                          })
                        }
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                          <span>{k.short_name}</span>
                          <span style={{ color: '#a78bfa' }}>{k.installed_mw} MW</span>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {k.status.charAt(0).toUpperCase() + k.status.slice(1)} · {k.river ?? ''} · {(k.barangays ?? []).join(' / ')}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                          Head {k.gross_head_m ?? '–'} m · HR {k.headrace_m ?? '–'} m · Pen {k.penstock_m ?? '–'} m
                          {k.gwh_yr ? ` · ${k.gwh_yr} GWh/yr` : ''}
                        </div>
                      </button>
                      {k.source?.url && (
                        <a
                          href={k.source.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 10.5, color: '#a78bfa', display: 'inline-block', marginTop: 3 }}
                        >
                          Source: {k.source.title}
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {filteredDiversion.length > 0 && (
              <section>
                <h4 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Zap size={12} style={{ color: '#f59e0b' }} /> Long-Diversion Run-of-River (contour headrace)
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredDiversion.slice(0, 15).map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className="layer-card"
                      style={{ textAlign: 'left', cursor: 'pointer', padding: '8px 10px' }}
                      onClick={() => {
                        const w = h.weir_coord ?? h.coord;
                        const p = h.powerhouse_coord ?? h.coord;
                        onFlyTo({ center: [(w[0] + p[0]) / 2, (w[1] + p[1]) / 2], zoom: 13, pitch: 50 });
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                        <span>{h.name}</span>
                        <span style={{ color: '#f59e0b' }}>{(h.design_kw / 1000).toFixed(1)} MW</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {h.lgu || 'Negros Occ.'} · {h.turbine} · Gross {h.gross_head_m} m · {h.gwh_yr} GWh/yr
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        HR {h.headrace_m} m · Pen {h.penstock_m} m · Q {h.design_q} m³/s · ₱{h.lcoe_php}/kWh
                      </div>
                      <CandidateFlags h={h} knownName={knownName} />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {filteredHydro.length > 0 && (
              <section>
                <h4 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Zap size={12} style={{ color: '#f59e0b' }} /> Run-of-River Mini / Micro-Hydro
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredHydro.slice(0, 15).map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className="layer-card"
                      style={{ textAlign: 'left', cursor: 'pointer', padding: '8px 10px' }}
                      onClick={() => {
                        selectWaterReach(h.reach_id);
                        loadHydroReachLayout(h.reach_id, h.grid_km);
                        onFlyTo({ center: h.coord, zoom: 13.8, pitch: 54 });
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                        <span>{h.name}</span>
                        <span style={{ color: '#f59e0b' }}>
                          {h.design_kw >= 1000
                            ? `${(h.design_kw / 1000).toFixed(2)} MW`
                            : `${Math.round(h.design_kw)} kW`}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {h.lgu || 'Negros Occ.'} · {h.turbine || 'Hydro'} · Net {h.net_head_m ?? h.head_m} m (±{h.head_diff_m} m)
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        HR {h.headrace_m ?? '–'} m · Pen {h.penstock_m} m · Rd {h.road_km ?? '–'} km · Grid {h.grid_km} km · ₱{h.lcoe_php}/kWh
                      </div>
                      <CandidateFlags h={h} knownName={knownName} />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {filteredBulk.length > 0 && (
              <section>
                <h4 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Droplets size={12} style={{ color: '#06b6d4' }} /> Bulk Water Intakes (Dry-Season Q95)
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredBulk.slice(0, 15).map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className="layer-card"
                      style={{ textAlign: 'left', cursor: 'pointer', padding: '8px 10px' }}
                      onClick={() => {
                        selectWaterReach(b.reach_id);
                        setWaterTab('catchment');
                        onFlyTo({ center: b.coord, zoom: 13.5, pitch: 48 });
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                        <span>{b.name}</span>
                        <span style={{ color: '#06b6d4' }}>{b.yield_mld} MLD</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {b.lgu || 'Negros Occ.'} → {b.target_name} ({b.pipe_km} km, {b.gravity ? 'Gravity' : 'Pumped'})
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        ~{b.pop_served.toLocaleString()} people · ₱{b.unit_cost_php}/m³ · CAPEX ₱{b.capex_m_php}M
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {filteredImpound.length > 0 && (
              <section>
                <h4 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Mountain size={12} style={{ color: '#10b981' }} /> Small Impounding / Reservoir Sites
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredImpound.slice(0, 15).map((imp) => (
                    <button
                      key={imp.id}
                      type="button"
                      className="layer-card"
                      style={{ textAlign: 'left', cursor: 'pointer', padding: '8px 10px' }}
                      onClick={() => {
                        loadCandidateIntoDamDesigner(imp.axis, imp.dam_height_m);
                        onFlyTo({ center: imp.coord, zoom: 13.8, pitch: 54 });
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                        <span>{imp.name}</span>
                        <span style={{ color: '#10b981' }}>{imp.storage_mcm} MCM</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {imp.lgu || 'Negros Occ.'} · H {imp.dam_height_m} m · Ratio {imp.storage_fill_ratio}× · {imp.area_ha} ha
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        Est. CAPEX ₱{imp.capex_m_php}M (₱{imp.cost_per_m3_php}/m³) · Click to open in Dam Designer
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* TAB 2: CATCHMENT SIM */}
        {ws.loaded && ws.tab === 'catchment' && (
          <>
            {!ws.delineation ? (
              <div className="layer-card" style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                Click any <strong>blue stream reach</strong> on the map (or choose a candidate from the Screener) to delineate its upstream watershed, monthly hydrograph, and flow duration curve.
              </div>
            ) : (
              <>
                <div className="layer-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 13 }}>
                      {ws.delineation.reach.name || `Reach #${ws.delineation.reach.id}`}
                    </strong>
                    <span className="pill">{ws.delineation.totalAreaKm2} km²</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {ws.delineation.reach.lgu || 'Negros Occidental'} · Order {ws.delineation.reach.ord} · Elev{' '}
                    {ws.delineation.reach.z1} m · Head {ws.delineation.reach.head_m} m (±{ws.delineation.reach.head_diff_m} m vs GEDTM)
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
                    Upstream land cover: Tree {ws.delineation.landCover.tree}% · Crop {ws.delineation.landCover.crop}% · Built {ws.delineation.landCover.built}%
                  </div>
                </div>

                {/* What-if controls */}
                <div className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="control-row">
                    <span style={{ fontSize: 11, fontWeight: 600 }}>Climate Scenario</span>
                    <div className="segmented-control">
                      {(
                        [
                          ['elnino', 'El Niño'],
                          ['normal', 'Normal'],
                          ['wet', 'Wet'],
                        ] as Array<[ClimateScenario, string]>
                      ).map(([c, lbl]) => (
                        <button
                          key={c}
                          type="button"
                          className={`segmented-btn ${ws.whatIf.climate === c ? 'active' : ''}`}
                          style={{ fontSize: 10.5, padding: '2px 7px' }}
                          onClick={() => setWaterWhatIf({ climate: c })}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="control-row">
                      <span style={{ fontSize: 11 }}>Environmental Flow Reserve</span>
                      <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>{ws.whatIf.eflowPct}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={40}
                      step={5}
                      value={ws.whatIf.eflowPct}
                      onChange={(e) => setWaterWhatIf({ eflowPct: Number(e.target.value) })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div>
                    <div className="control-row">
                      <span style={{ fontSize: 11 }}>Upstream Forest Cover Δ</span>
                      <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                        {ws.whatIf.forestDeltaPct >= 0 ? `+${ws.whatIf.forestDeltaPct}%` : `${ws.whatIf.forestDeltaPct}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-30}
                      max={30}
                      step={5}
                      value={ws.whatIf.forestDeltaPct}
                      onChange={(e) => setWaterWhatIf({ forestDeltaPct: Number(e.target.value) })}
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>

                {/* Monthly Hydrograph & FDC */}
                <div className="layer-card">
                  <div className="control-row" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Activity size={12} /> Monthly Discharge (m³/s)
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      Mean {ws.delineation.qMean} m³/s
                    </span>
                  </div>
                  <HydrographSvg monthlyQ={ws.delineation.monthlyQ} />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, marginTop: 6 }}>
                    {[
                      ['Q30', ws.delineation.q30],
                      ['Q50', ws.delineation.q50],
                      ['Q80', ws.delineation.q80],
                      ['Q95', ws.delineation.q95],
                    ].map(([lbl, val]) => (
                      <div key={lbl as string} style={{ background: 'var(--bg-subtle)', borderRadius: 6, padding: '4px 6px', textAlign: 'center' }}>
                        <div style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{lbl}</div>
                        <div style={{ fontSize: 11.5, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>{val}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Sizing cards */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10.5, color: '#f59e0b', fontWeight: 700 }}>MINI-HYDRO</div>
                    <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                      {ws.delineation.hydro.designKw >= 1000
                        ? `${(ws.delineation.hydro.designKw / 1000).toFixed(2)} MW`
                        : `${ws.delineation.hydro.designKw} kW`}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      Firm (Q80): {ws.delineation.hydro.firmKw} kW
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      {ws.delineation.hydro.gwhYr} GWh/yr · ₱{ws.delineation.hydro.lcoePhp}/kWh
                    </div>
                  </div>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10.5, color: '#06b6d4', fontWeight: 700 }}>BULK WATER</div>
                    <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                      {ws.delineation.bulkWater.dependableMld} MLD
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      ~{ws.delineation.bulkWater.popServed.toLocaleString()} people
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      ₱{ws.delineation.bulkWater.unitCostPhp}/m³ · CAPEX ₱{ws.delineation.bulkWater.capexMPhp}M
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {/* TAB 3: HYDRO LAYOUT OPTIMIZER */}
        {ws.loaded && ws.tab === 'hydro' && (
          <>
            <div className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`btn ${ws.hydroPickMode ? 'btn-primary' : ''}`}
                  style={{ flex: 1, fontSize: 11.5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                  onClick={() => setHydroPickMode(!ws.hydroPickMode)}
                >
                  <Zap size={13} />
                  {ws.hydroPickMode
                    ? ws.hydroWeirCoord && !ws.hydroPowerhouseCoord
                      ? 'Click Powerhouse on Map…'
                      : 'Click Weir Intake on Map…'
                    : 'Pick Weir & Powerhouse'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  title="Clear hydro layout"
                  disabled={!ws.hydroWeirCoord && !ws.hydroLayout}
                  onClick={clearHydroLayout}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 11 }}
                onClick={() => {
                  void loadMaragandangBenchmark();
                  onFlyTo({ center: [123.077, 10.459], zoom: 14.0, pitch: 54 });
                }}
              >
                Load Maragandang 2 Case Study (2,190 Survey Pts)
              </button>
              <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                {ws.hydroLayout
                  ? `${ws.hydroLabel || 'Run-of-river layout'} · auto-routed contour headrace, forebay spur, and high-pressure penstock.`
                  : 'Click a Hydro candidate in Screener, load the Maragandang 2 benchmark, or click 2 points on any river (Weir + Powerhouse).'}
              </div>
            </div>

            {ws.hydroLayout && (
              <>
                <div className="layer-card">
                  <div className="control-row" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600 }}>Headrace &amp; Penstock Profile</span>
                    <span className="pill">{ws.hydroLayout.turbineType}</span>
                  </div>
                  <HydroProfileSvg profile={ws.hydroLayout.profile} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                    <span>Weir {ws.hydroLayout.weirElevM} m</span>
                    <span>Forebay {ws.hydroLayout.forebayElevM} m</span>
                    <span>PH {ws.hydroLayout.powerhouseElevM} m</span>
                  </div>
                </div>

                <div className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="control-row">
                    <span style={{ fontSize: 11 }}>Valley Bank ({ws.hydroLayout.chosenBank})</span>
                    <div className="segmented-control">
                      {(['auto', 'left', 'right'] as BankSide[]).map((b) => (
                        <button
                          key={b}
                          type="button"
                          className={`segmented-btn ${ws.hydroBank === b ? 'active' : ''}`}
                          style={{ fontSize: 10.5, padding: '2px 8px', textTransform: 'capitalize' }}
                          onClick={() => setHydroBank(b)}
                        >
                          {b}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="control-row">
                      <span style={{ fontSize: 11 }}>Design Flow (Q)</span>
                      <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                        {ws.hydroFlowCms.toFixed(2)} m³/s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.15}
                      max={8.0}
                      step={0.05}
                      value={ws.hydroFlowCms}
                      onChange={(e) => setHydroFlowCms(Number(e.target.value))}
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10, color: '#f59e0b', fontWeight: 700 }}>CAPACITY &amp; ENERGY</div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>
                      {ws.hydroLayout.designKw >= 1000
                        ? `${(ws.hydroLayout.designKw / 1000).toFixed(2)} MW`
                        : `${ws.hydroLayout.designKw} kW`}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      Firm: {ws.hydroLayout.firmKw} kW · {ws.hydroLayout.gwhYr} GWh/yr
                    </div>
                  </div>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10, color: '#14b8a6', fontWeight: 700 }}>NET HEAD</div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>
                      {ws.hydroLayout.netHeadM} m
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      Gross {ws.hydroLayout.grossHeadM} m (±{ws.hydroLayout.crossDemHeadDeltaM} m)
                    </div>
                  </div>
                </div>

                <div className="layer-card" style={{ padding: 8, fontSize: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div className="control-row">
                    <span style={{ color: 'var(--text-secondary)' }}>Headrace (contour)</span>
                    <strong>{ws.hydroLayout.headraceLengthM.toLocaleString()} m (-{ws.hydroLayout.headraceLossM} m)</strong>
                  </div>
                  <div className="control-row">
                    <span style={{ color: 'var(--text-secondary)' }}>Penstock (steel)</span>
                    <strong>
                      {ws.hydroLayout.penstockLengthM.toLocaleString()} m · Ø{ws.hydroLayout.penstockDiameterM} m ({ws.hydroLayout.penstockThicknessMm} mm)
                    </strong>
                  </div>
                  <div className="control-row">
                    <span style={{ color: 'var(--text-secondary)' }}>Steel / Friction Loss</span>
                    <strong>{ws.hydroLayout.penstockSteelTons} t · -{ws.hydroLayout.frictionLossM} m ({ws.hydroLayout.penstockVelocityMs} m/s)</strong>
                  </div>
                  <div className="control-row" style={{ paddingTop: 4, borderTop: '1px dashed var(--border-subtle)' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Screening CAPEX / LCOE</span>
                    <strong>₱{ws.hydroLayout.capexMPhp}M · ₱{ws.hydroLayout.lcoePhp}/kWh</strong>
                  </div>
                </div>

                {ws.caseStudy && (
                  <div className="layer-card" style={{ padding: 8, fontSize: 10.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="control-row">
                      <strong style={{ color: '#e879f9', fontSize: 11 }}>
                        Field Survey Case Study ({ws.caseStudy.meta.point_count.toLocaleString()} pts)
                      </strong>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: 10, padding: '2px 6px', height: 22 }}
                        onClick={toggleCaseStudyOverlay}
                      >
                        {ws.showCaseStudyOverlay ? 'Hide Survey' : 'Show Survey'}
                      </button>
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      Magenta line = Dec 2016 total-station traverse (Proposed Weir 2 → Weir 3 / Desander 3 / Surge Tank 3 → Powerhouse).
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10 }}>
                      <thead>
                        <tr style={{ color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border-subtle)' }}>
                          <th style={{ padding: '2px 0' }}>Metric</th>
                          <th style={{ textAlign: 'right' }}>Field Study</th>
                          <th style={{ textAlign: 'right' }}>Auto-Model</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td style={{ padding: '2px 0' }}>Gross / Net Head</td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.caseStudy.meta.study_gross_head_m} / {ws.caseStudy.meta.study_net_head_m} m
                          </td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.hydroLayout.grossHeadM} / {ws.hydroLayout.netHeadM} m
                          </td>
                        </tr>
                        <tr>
                          <td style={{ padding: '2px 0' }}>Design Capacity</td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.caseStudy.meta.study_capacity_kw.toLocaleString()} kW
                          </td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.hydroLayout.designKw.toLocaleString()} kW
                          </td>
                        </tr>
                        <tr>
                          <td style={{ padding: '2px 0' }}>Annual Energy</td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.caseStudy.meta.study_gwh_yr} GWh
                          </td>
                          <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            {ws.hydroLayout.gwhYr} GWh
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    <div style={{ paddingTop: 4, borderTop: '1px dashed var(--border-subtle)' }}>
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 3 }}>
                        30 m DEM accuracy vs. 2,190 ground points (de-biased):
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                        {(
                          [
                            ['GEDTM-30', ws.caseStudy.dem_validation.gedtm30],
                            ['FABDEM', ws.caseStudy.dem_validation.fabdem],
                            ['GLO-30', ws.caseStudy.dem_validation.copernicus],
                          ] as const
                        ).map(([lbl, st]) => (
                          <div key={lbl} style={{ background: 'var(--bg-subtle)', borderRadius: 5, padding: '4px 5px', textAlign: 'center' }}>
                            <div style={{ fontSize: 9.5, fontWeight: 600 }}>{lbl}</div>
                            <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)' }}>MAE {st.mae_m}m</div>
                            <div style={{ fontSize: 9, color: 'var(--text-muted)' }}>r={st.corr.toFixed(3)}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* TAB 4: DAM DESIGNER */}
        {ws.loaded && ws.tab === 'dam' && (
          <>
            <div className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`btn ${ws.damDrawMode ? 'btn-primary' : ''}`}
                  style={{ flex: 1, fontSize: 11.5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                  onClick={() => setDamDrawMode(!ws.damDrawMode)}
                >
                  <PenTool size={13} />
                  {ws.damDrawMode ? 'Drawing Axis… (Click Map)' : 'Draw Dam Axis'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  title="Undo last vertex"
                  disabled={ws.damAxis.length === 0}
                  onClick={undoDamAxisPoint}
                >
                  <RotateCcw size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  title="Clear dam axis"
                  disabled={ws.damAxis.length === 0}
                  onClick={clearDamAxis}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                {ws.damDrawMode
                  ? 'Click 2+ points across a valley/gorge on the map. The system will sample the DEM cross-section and suggest crest height, embankment volume, and reservoir storage.'
                  : ws.damAxis.length < 2
                    ? 'Click "Draw Dam Axis" or pick a candidate from Screener → Dam to analyze a valley cross-section.'
                    : `Dam axis placed (${ws.damAxis.length} vertices). Adjust height, dam type, or upstream side below.`}
              </div>
            </div>

            {ws.damDesign && (
              <>
                <div className="layer-card">
                  <div className="control-row" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600 }}>Valley Cross-Section (FABDEM vs GEDTM)</span>
                    <span className="pill">±{ws.damDesign.crossDemDeltaM} m</span>
                  </div>
                  <ValleyCrossSectionSvg
                    profile={ws.damDesign.profile}
                    crestElevM={ws.damDesign.crestElevM}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                    <span>Thalweg {ws.damDesign.thalwegElevM} m</span>
                    <span>Crest {ws.damDesign.crestElevM} m</span>
                    <span>Abutments {ws.damDesign.leftAbutmentM} / {ws.damDesign.rightAbutmentM} m</span>
                  </div>
                </div>

                <div className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div>
                    <div className="control-row">
                      <span style={{ fontSize: 11 }}>
                        Dam Height (suggested: {ws.damDesign.suggestedHeightM} m)
                      </span>
                      <span style={{ fontSize: 11.5, fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                        {ws.damDesign.damHeightM} m
                      </span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={Math.max(15, ws.damDesign.maxSafeHeightM + 5)}
                      step={1}
                      value={ws.damDesign.damHeightM}
                      onChange={(e) => setDamHeightOverride(Number(e.target.value))}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div className="control-row">
                    <span style={{ fontSize: 11 }}>Structure Type</span>
                    <div className="segmented-control">
                      {(['earthfill', 'concrete'] as DamType[]).map((dt) => (
                        <button
                          key={dt}
                          type="button"
                          className={`segmented-btn ${ws.damDesign!.damType === dt ? 'active' : ''}`}
                          style={{ fontSize: 10.5, padding: '2px 8px' }}
                          onClick={() => setDamTypeOverride(dt)}
                        >
                          {dt === 'earthfill' ? 'Earthfill' : 'Concrete'}
                          {ws.damDesign!.suggestedType === dt ? ' ★' : ''}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                    onClick={toggleDamFlipUpstream}
                  >
                    <FlipHorizontal size={13} /> Flip Upstream Reservoir Side
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>STORAGE VOLUME</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: '#38bdf8' }}>
                      {ws.damDesign.storageMcm} MCM
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      Area {ws.damDesign.surfaceAreaHa} ha · Mean depth {ws.damDesign.meanDepthM} m
                    </div>
                  </div>
                  <div className="layer-card" style={{ padding: 8 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>EMBANKMENT FILL</div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>
                      {(ws.damDesign.fillVolumeM3 / 1000).toFixed(0)}k m³
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      Crest {ws.damDesign.crestLengthM} m · Ratio {ws.damDesign.storageFillRatio}×
                    </div>
                  </div>
                </div>

                <div className="layer-card" style={{ padding: 8, fontSize: 11 }}>
                  <div className="control-row">
                    <span style={{ color: 'var(--text-secondary)' }}>Screening CAPEX</span>
                    <strong>₱{ws.damDesign.capexMPhp} M (₱{ws.damDesign.costPerM3Php}/m³)</strong>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>
                    Section: {ws.damDesign.crestWidthM} m crest, 1:{ws.damDesign.upstreamSlope} US / 1:{ws.damDesign.downstreamSlope} DS slopes.
                    {ws.damDesign.cappedSearch ? ' (Note: reservoir reached search cap — lower crest or narrow valley.)' : ''}
                  </div>
                </div>
              </>
            )}
          </>
        )}

        <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.4, paddingTop: 4, borderTop: '1px dashed var(--border-subtle)' }}>
          Pre-feasibility screening using FABDEM v1-2 (CC BY-NC-SA 4.0) + GEDTM-30 cross-check, ERA5-Land rainfall (2005–2024), and WorldCover 10 m, calibrated to the Imbang / Maragandang 2 DPWH-BRS daily FDC (R² = 0.952) &amp; PAGASA La Granja station.
        </div>
      </div>
    </aside>
  );
}

/** Whether a candidate reproduces a known plant, or sits on the river stretch one diverts. */
function CandidateFlags({ h, knownName }: { h: HydroCandidate; knownName: (id: string) => string }) {
  if (h.known_match) {
    return (
      <div style={{ fontSize: 10.5, color: '#a78bfa', marginTop: 3 }}>
        Same layout as {knownName(h.known_match)} (already proposed)
      </div>
    );
  }
  if (!h.conflicts?.length) return null;
  return (
    <div style={{ fontSize: 10.5, color: '#fbbf24', marginTop: 3, display: 'flex', gap: 4, alignItems: 'flex-start' }}>
      <AlertTriangle size={11} style={{ flexShrink: 0, marginTop: 1 }} />
      <span>{h.conflicts.map((c) => `${c.project_name}: ${c.note}`).join('; ')}</span>
    </div>
  );
}
