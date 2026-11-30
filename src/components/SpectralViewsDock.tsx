/**
 * Cities: Skylines-inspired Spectral Vision (Info Views) 2-column Icon Grid
 * and floating Spectral HUD Legend + Live Health KPI Card.
 */
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Car,
  Droplets,
  Eye,
  HeartPulse,
  Landmark,
  Mountain,
  RotateCcw,
  TrendingUp,
  Users,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useTwinStore } from '../layers/registry';
import { summarizeGovernanceRecords } from '../records/rptCalculator';
import { setActiveQuestionId, useRecordsState } from '../records/store';
import {
  summarizeBusinessRecords,
  summarizeDrrmRecords,
  summarizeInfraRecords,
} from '../records/trackCalculators';
import {
  SPECTRAL_LENSES,
  getSpectralLens,
  type SpectralLensDefinition,
  type SpectralLensId,
} from '../spectral/catalog';
import {
  activateSpectralLens,
  exitSpectralView,
  setSpectralDockOpen,
  useSpectralState,
} from '../spectral/store';

interface SpectralViewsDockProps {
  /** 'panel' renders the 2-column icon grid inside the Left Rail; 'hud' renders the bottom-row legend strip. */
  variant?: 'panel' | 'hud' | 'both';
  onNotify: (msg: string) => void;
}

const LENS_ICONS: Record<SpectralLensId, LucideIcon> = {
  electricity: Zap,
  water: Droplets,
  'land-value': Landmark,
  population: Users,
  traffic: Car,
  hazards: AlertTriangle,
  zoning: Building2,
  growth: TrendingUp,
  services: HeartPulse,
  terrain: Mountain,
};

function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString();
}

function fmtPeso(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '₱0';
  if (Math.abs(n) >= 1_000_000) return `₱${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `₱${(n / 1_000).toFixed(1)}K`;
  return `₱${Math.round(n).toLocaleString()}`;
}

export function SpectralViewsDock({ variant = 'both', onNotify }: SpectralViewsDockProps) {
  const {
    layerState,
    toggleLayer,
    buildingColorMode,
    setBuildingColorMode,
    barangayChoropleth,
    setBarangayChoropleth,
    roadInventoryColorBy,
    setRoadInventoryColorBy,
    barangayAnalytics,
    setActiveView,
  } = useTwinStore();

  const { activeLensId, dockOpen } = useSpectralState();
  const { records, rptConfig } = useRecordsState();

  const activeLens = useMemo(() => getSpectralLens(activeLensId), [activeLensId]);

  const applyLens = useCallback(
    (lens: SpectralLensDefinition) => {
      // Snapshot current user state before entering Spectral mode (store preserves initial snapshot).
      const layerVisibility: Record<string, boolean> = {};
      for (const [id, entry] of Object.entries(layerState)) {
        layerVisibility[id] = Boolean(entry?.visible);
      }
      activateSpectralLens(lens.id, {
        layerVisibility,
        buildingColorMode,
        barangayChoropleth,
        roadInventoryColorBy,
      });

      setBuildingColorMode(lens.preset.buildingColorMode);
      setBarangayChoropleth(lens.preset.choropleth);
      if (lens.preset.roadColorBy) setRoadInventoryColorBy(lens.preset.roadColorBy);
      for (const id of lens.preset.enableLayers) toggleLayer(id, true);
      for (const id of lens.preset.disableLayers) toggleLayer(id, false);
      onNotify(`Spectral View: ${lens.label}`);
    },
    [
      layerState,
      buildingColorMode,
      barangayChoropleth,
      roadInventoryColorBy,
      setBuildingColorMode,
      setBarangayChoropleth,
      setRoadInventoryColorBy,
      toggleLayer,
      onNotify,
    ]
  );

  const handleExit = useCallback(() => {
    const snap = exitSpectralView();
    if (snap) {
      setBuildingColorMode(snap.buildingColorMode);
      setBarangayChoropleth(snap.barangayChoropleth);
      setRoadInventoryColorBy(snap.roadInventoryColorBy);
      for (const [id, vis] of Object.entries(snap.layerVisibility)) {
        toggleLayer(id, vis);
      }
    }
    onNotify('Returned to Normal View');
  }, [setBuildingColorMode, setBarangayChoropleth, setRoadInventoryColorBy, toggleLayer, onNotify]);

  // Live LGU metrics for the active Spectral HUD Card
  const hudMetrics = useMemo<Array<{ label: string; value: string; pct?: number }>>(() => {
    if (!activeLens) return [];
    const brgys = barangayAnalytics?.barangays ?? [];
    const totalBldgs = brgys.reduce((s, b) => s + (b.building_count ?? 0), 0);
    const totalPop = brgys.reduce((s, b) => s + (b.population ?? 0), 0);
    const totalArea = brgys.reduce((s, b) => s + (b.area_km2 ?? 0), 0);
    const totalPois = brgys.reduce((s, b) => s + (b.poi_count ?? 0), 0);
    const totalCivic = brgys.reduce((s, b) => s + (b.civic_edu_health_count ?? 0), 0);
    const meanVal = (vals: Array<number | null | undefined>) => {
      const nums = vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    };

    const gov = summarizeGovernanceRecords(records, rptConfig);
    const biz = summarizeBusinessRecords(records);
    const drrm = summarizeDrrmRecords(records);
    const infra = summarizeInfraRecords(records);

    switch (activeLens.id) {
      case 'electricity':
        return [
          { label: 'Buildings', value: fmtCompact(totalBldgs) },
          { label: 'Verified Clusters', value: `${infra.electrificationSites}` },
          { label: 'Households Logged', value: fmtCompact(infra.verifiedHouseholds) },
        ];
      case 'water':
        return [
          { label: 'Hydro Pipeline', value: `${infra.pipelineMw.toFixed(1)} MW` },
          { label: 'Bulk Water', value: `${infra.pipelineMld.toFixed(0)} MLD` },
          { label: 'Gauge Logs', value: `${infra.gaugeReadings}` },
        ];
      case 'land-value': {
        const resMed = meanVal(brgys.map((b) => b.zonal_res_median));
        const comMed = meanVal(brgys.map((b) => b.zonal_com_median));
        return [
          { label: 'Res. Zonal Avg', value: resMed ? `₱${Math.round(resMed).toLocaleString()}/m²` : '—' },
          { label: 'Com. Zonal Avg', value: comMed ? `₱${Math.round(comMed).toLocaleString()}/m²` : '—' },
          { label: 'RPT Uplift', value: `${gov.identifiedRptUpliftPhp >= 0 ? '+' : ''}${fmtPeso(gov.identifiedRptUpliftPhp)}/yr` },
        ];
      }
      case 'population': {
        const density = totalArea > 0 ? totalPop / totalArea : 0;
        const seniors = meanVal(brgys.map((b) => b.seniors_pct));
        return [
          { label: 'Total Pop.', value: fmtCompact(totalPop) },
          { label: 'Density', value: `${fmtCompact(density)}/km²` },
          { label: 'Seniors (60+)', value: seniors !== null ? `${seniors.toFixed(1)}%` : '—', pct: seniors ?? undefined },
        ];
      }
      case 'traffic':
        return [
          { label: 'Infra Projects', value: `${infra.infraProjects}` },
          { label: 'Active Budget', value: fmtPeso(infra.totalBudgetPhp) },
          {
            label: 'Avg Completion',
            value: infra.avgCompletionPct !== null ? `${Math.round(infra.avgCompletionPct)}%` : '—',
            pct: infra.avgCompletionPct ?? undefined,
          },
        ];
      case 'hazards': {
        const lowLying = meanVal(brgys.map((b) => b.low_lying_pct));
        return [
          { label: 'Low-Lying Avg', value: lowLying !== null ? `${lowLying.toFixed(1)}%` : '—', pct: lowLying ?? undefined },
          { label: 'Shelter Cap.', value: fmtCompact(drrm.totalShelterCapacity) },
          { label: 'Open Incidents', value: `${drrm.openIncidents}` },
        ];
      }
      case 'zoning': {
        const comShare = meanVal(brgys.map((b) => b.commercial_share_pct));
        return [
          { label: 'Commercial %', value: comShare !== null ? `${comShare.toFixed(1)}%` : '—', pct: comShare ?? undefined },
          { label: 'Mapped POIs', value: fmtCompact(totalPois) },
          { label: 'Verified Tenants', value: `${biz.tenantCount}` },
        ];
      }
      case 'growth': {
        const built = meanVal(brgys.map((b) => b.built_coverage_pct));
        return [
          { label: 'Total Stock', value: fmtCompact(totalBldgs) },
          { label: 'Built Cover', value: built !== null ? `${built.toFixed(1)}%` : '—', pct: built ?? undefined },
          { label: 'User Added', value: `${gov.createdCount}` },
        ];
      }
      case 'services': {
        const perFac = totalCivic > 0 ? totalPop / totalCivic : 0;
        return [
          { label: 'Civic/Edu/Health', value: fmtCompact(totalCivic) },
          { label: 'Res. / Facility', value: perFac > 0 ? fmtCompact(perFac) : '—' },
          { label: 'Verified Shelters', value: `${drrm.evacuationCenters}` },
        ];
      }
      case 'terrain': {
        const elev = meanVal(brgys.map((b) => b.mean_elev_m));
        const tree = meanVal(brgys.map((b) => b.tree_cover_pct));
        const green = meanVal(brgys.map((b) => b.green_space_pct));
        return [
          { label: 'Mean Elev.', value: elev !== null ? `${Math.round(elev)} m` : '—' },
          { label: 'Tree Cover', value: tree !== null ? `${tree.toFixed(1)}%` : '—', pct: tree ?? undefined },
          { label: 'Green Space', value: green !== null ? `${green.toFixed(1)}%` : '—', pct: green ?? undefined },
        ];
      }
    }
  }, [activeLens, barangayAnalytics, records, rptConfig]);

  const showPanel = variant === 'panel' || (variant === 'both' && dockOpen);
  const showHud = (variant === 'hud' || variant === 'both') && Boolean(activeLens);

  return (
    <>
      {/* Cities: Skylines-style 2-column Info Views Icon Grid (Left Rail embedded when variant='panel') */}
      {showPanel && (
        <div
          className={variant === 'panel' ? 'spectral-panel-embedded' : 'spectral-dock glass-panel'}
          aria-label="Spectral Vision Info Views"
        >
          <div className="spectral-dock-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Eye size={14} style={{ color: 'var(--accent, #38bdf8)' }} />
              <strong>Spectral Views</strong>
              <span className="spectral-kbd">I</span>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              {activeLens && (
                <button
                  type="button"
                  className="q-btn-xs"
                  onClick={handleExit}
                  title="Exit Spectral Vision and restore normal map"
                >
                  <RotateCcw size={11} /> Normal
                </button>
              )}
              {variant !== 'panel' && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setSpectralDockOpen(false)}
                  title="Close Spectral Views"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <p className="spectral-panel-hint">
            Pick a diagnostic lens to highlight one urban system across the 3D map. Your previous layers restore on exit.
          </p>

          <div className="spectral-grid">
            {SPECTRAL_LENSES.map((lens) => {
              const Icon = LENS_ICONS[lens.id];
              const isActive = activeLensId === lens.id;
              return (
                <button
                  key={lens.id}
                  type="button"
                  className={`spectral-tile ${isActive ? 'active' : ''}`}
                  style={{ '--lens-accent': lens.accent } as React.CSSProperties}
                  title={lens.description}
                  onClick={() => (isActive ? handleExit() : applyLens(lens))}
                >
                  <span className="spectral-tile-icon">
                    <Icon size={16} />
                  </span>
                  <span className="spectral-tile-label">{lens.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom-Row Spectral Legend & Health Strip (never overlaps Right Rail Inspectors!) */}
      {showHud && activeLens && (
        <section
          className="spectral-hud-strip glass-panel"
          style={{ '--lens-accent': activeLens.accent } as React.CSSProperties}
          aria-label={`Active Spectral View: ${activeLens.label}`}
        >
          <div className="spectral-strip-left">
            <span className="spectral-hud-dot" />
            <strong className="spectral-hud-title">{activeLens.label}</strong>
          </div>

          {activeLens.legend.kind === 'gradient' ? (
            <div className="spectral-strip-gradient">
              <span>{activeLens.legend.lowLabel}</span>
              <div
                className="spectral-gradient-bar"
                style={{ background: activeLens.legend.gradientCss }}
              />
              <span>{activeLens.legend.highLabel}</span>
            </div>
          ) : (
            <div className="spectral-swatches">
              {(activeLens.legend.swatches ?? []).map((sw) => (
                <span key={sw.label} className="spectral-swatch">
                  <i style={{ background: sw.color }} />
                  {sw.label}
                </span>
              ))}
            </div>
          )}

          <div className="spectral-strip-kpis">
            {hudMetrics.map((m) => (
              <span key={m.label} className="spectral-strip-kpi">
                <span className="spectral-kpi-label">{m.label}:</span> <b>{m.value}</b>
              </span>
            ))}
          </div>

          <div className="spectral-strip-actions">
            <button
              type="button"
              className="spectral-cta-btn"
              onClick={() => {
                setActiveView('questions');
                setActiveQuestionId(activeLens.linkedQuestion.questionId);
              }}
            >
              <span>{activeLens.linkedQuestion.ctaLabel}</span>
              <ArrowRight size={12} />
            </button>
            <button
              type="button"
              className="q-btn-xs"
              onClick={handleExit}
              title="Exit Spectral View"
            >
              <X size={12} /> Exit
            </button>
          </div>
        </section>
      )}
    </>
  );
}
