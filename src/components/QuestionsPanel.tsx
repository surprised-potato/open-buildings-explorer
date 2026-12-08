/**
 * Question-Driven Workspace Hub (left-docked glass panel for the 'questions' view).
 *
 * Hosts all 4 live Question Tracks:
 *  1. LGU Governance & RPT / Tax Mapping
 *  2. Business & Site Intelligence
 *  3. DRRM & Hazard Field Validation
 *  4. Water Resources, Mini-Hydro, Energy & Infrastructure Pipeline
 */
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Database,
  MapPinPlus,
  Settings2,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import {
  QUESTION_TRACKS,
  getQuestionsByTrack,
  type GovernanceQuestion,
} from '../questions/catalog';
import { summarizeGovernanceRecords } from '../records/rptCalculator';
import {
  summarizeBusinessRecords,
  summarizeDrrmRecords,
  summarizeInfraRecords,
} from '../records/trackCalculators';
import {
  loadRecordsForPlace,
  setActiveQuestionId,
  setDefaultActorName,
  setPlacePinSpec,
  setRecordsDrawerOpen,
  setRptRateConfig,
  useRecordsState,
} from '../records/store';
import type { RecordTrack } from '../records/types';
import { getPlaceMeta } from '../utils/place';

interface QuestionsPanelProps {
  open: boolean;
  embedded?: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

function fmtPeso(n: number): string {
  if (!Number.isFinite(n)) return '₱0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}₱${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}₱${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}₱${(abs / 1_000).toFixed(1)}K`;
  return `${sign}₱${Math.round(abs).toLocaleString()}`;
}

export function QuestionsPanel({ open, embedded = false, onClose, onNotify }: QuestionsPanelProps) {
  const {
    barangayAnalytics,
    setBuildingColorMode,
    setBarangayChoropleth,
    setLensMapIndicator,
    toggleLayer,
    placeVersion,
  } = useTwinStore();

  const {
    place,
    records,
    activeQuestionId,
    placePinSpec,
    recordsDrawerOpen,
    defaultActorName,
    rptConfig,
  } = useRecordsState();

  const [selectedTrack, setSelectedTrack] = useState<RecordTrack>('governance');
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    void loadRecordsForPlace();
  }, [placeVersion]);

  const placeMeta = useMemo(() => getPlaceMeta(), [place, placeVersion]);
  const govSummary = useMemo(() => summarizeGovernanceRecords(records, rptConfig), [records, rptConfig]);
  const bizSummary = useMemo(() => summarizeBusinessRecords(records), [records]);
  const drrmSummary = useMemo(() => summarizeDrrmRecords(records), [records]);
  const infraSummary = useMemo(() => summarizeInfraRecords(records), [records]);

  const baselineBuildings = useMemo(
    () => (barangayAnalytics?.barangays ?? []).reduce((sum, b) => sum + (b.building_count ?? 0), 0),
    [barangayAnalytics]
  );
  const totalBarangays = barangayAnalytics?.barangays?.length ?? 0;
  const verifiedPct = baselineBuildings > 0 ? (govSummary.verifiedCount / baselineBuildings) * 100 : 0;

  const trackQuestions = useMemo(() => getQuestionsByTrack(selectedTrack), [selectedTrack]);
  const activeTrackMeta = useMemo(
    () => QUESTION_TRACKS.find((t) => t.id === selectedTrack) ?? QUESTION_TRACKS[0],
    [selectedTrack]
  );
  const activeQuestion = useMemo(
    () => trackQuestions.find((q) => q.id === activeQuestionId) ?? trackQuestions[0],
    [trackQuestions, activeQuestionId]
  );

  const quickAdd = activeQuestion?.quickAdd ?? activeTrackMeta.defaultQuickAdd;
  const isPlacing = Boolean(placePinSpec);

  const applyQuestion = (q: GovernanceQuestion) => {
    setActiveQuestionId(q.id);
    if (q.preset.buildingColorMode) setBuildingColorMode(q.preset.buildingColorMode);
    if (q.preset.lensMapIndicator) {
      // A lens-map preset replaces the older choropleth (it would paint under the lens map).
      setLensMapIndicator(q.preset.lensMapIndicator);
      setBarangayChoropleth('off');
      toggleLayer('lens-map', true);
    } else if (q.preset.choropleth) setBarangayChoropleth(q.preset.choropleth);
    for (const id of q.preset.enableLayers ?? []) toggleLayer(id, true);
    for (const id of q.preset.disableLayers ?? []) toggleLayer(id, false);
    onNotify(`Applied lens: ${q.title}`);
  };

  if (!open) return null;

  return (
    <div
      className={embedded ? 'questions-panel questions-panel-embedded' : 'floating-panel questions-panel glass-panel'}
      aria-label="Business & Governance Questions"
    >
      <div className="panel-header">
        <div className="panel-title-group">
          <ClipboardCheck size={15} className="panel-title-icon" />
          <div>
            <h2>Questions &amp; CRUD</h2>
            <p className="panel-subtitle">
              {placeMeta.name} · {records.length} encoded
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className={`icon-btn ${settingsOpen ? 'active' : ''}`}
            title="Assessor & RA 7160 Tax Rate Settings"
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <Settings2 size={14} />
          </button>
          {!embedded && (
            <button type="button" className="icon-btn" onClick={onClose} title="Close panel">
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Track selector */}
      <div className="q-track-bar" role="tablist" aria-label="Question tracks">
        {QUESTION_TRACKS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={selectedTrack === t.id}
            className={`q-track-pill ${selectedTrack === t.id ? 'active' : ''}`}
            onClick={() => {
              setSelectedTrack(t.id);
              setPlacePinSpec(null);
              const first = getQuestionsByTrack(t.id)[0];
              if (first) applyQuestion(first);
            }}
          >
            {t.shortLabel}
          </button>
        ))}
      </div>

      <div className="panel-body q-panel-body">
        {settingsOpen && (
          <div className="q-settings-box">
            <div className="q-settings-title">RA 7160 Tax &amp; Field Defaults</div>
            <label className="q-field">
              <span>Inspector / Actor Name</span>
              <input
                type="text"
                value={defaultActorName}
                onChange={(e) => setDefaultActorName(e.target.value)}
                placeholder="e.g. Engr. Santos"
              />
            </label>
            <div className="q-field-row">
              <label className="q-field">
                <span>Basic RPT Rate</span>
                <select
                  value={String(rptConfig.basicRate)}
                  onChange={(e) => setRptRateConfig({ basicRate: Number(e.target.value) })}
                >
                  <option value="0.02">2.0% (City)</option>
                  <option value="0.01">1.0% (Municipality / Prov.)</option>
                </select>
              </label>
              <label className="q-field">
                <span>SEF Rate</span>
                <select
                  value={String(rptConfig.sefRate)}
                  onChange={(e) => setRptRateConfig({ sefRate: Number(e.target.value) })}
                >
                  <option value="0.01">1.0% (Standard RA 7160)</option>
                  <option value="0">0.0% (Exclude SEF)</option>
                </select>
              </label>
            </div>
            <p className="q-settings-note">
              Assessment levels: Res 20% · Com/Ind 50% · Agri 40%. Stored locally in IndexedDB; baseline data is untouched.
            </p>
          </div>
        )}

        {/* Track-Specific Live KPI Strip */}
        {selectedTrack === 'governance' && (
          <div className="q-kpi-grid">
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Verified Roll</span>
              <strong className="q-kpi-val">
                {govSummary.verifiedCount.toLocaleString()}
                <span className="q-kpi-sub">
                  {' '}
                  / {baselineBuildings ? baselineBuildings.toLocaleString() : '—'}
                </span>
              </strong>
              <span className="q-kpi-foot">
                {verifiedPct > 0 ? `${verifiedPct.toFixed(2)}% coverage` : 'Click any building to start'}
              </span>
            </div>
            <div className="q-kpi-tile accent">
              <span className="q-kpi-label">Identified RPT Uplift</span>
              <strong className="q-kpi-val">
                {govSummary.identifiedRptUpliftPhp >= 0 ? '+' : ''}
                {fmtPeso(govSummary.identifiedRptUpliftPhp)}/yr
              </strong>
              <span className="q-kpi-foot">
                Encoded roll: {fmtPeso(govSummary.encodedAnnualRptPhp)}/yr
              </span>
            </div>
            <div className="q-kpi-tile warn">
              <span className="q-kpi-label">Delinquent Arrears</span>
              <strong className="q-kpi-val">{fmtPeso(govSummary.delinquentArrearsPhp)}</strong>
              <span className="q-kpi-foot">
                {govSummary.delinquentCount} delinquent · {govSummary.unregisteredCount} unreg.
              </span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">BPLO &amp; Field Flags</span>
              <strong className="q-kpi-val">
                {govSummary.unpermittedCommercialCount + govSummary.flaggedCount}
              </strong>
              <span className="q-kpi-foot">
                {govSummary.unpermittedCommercialCount} unpermitted · {govSummary.createdCount} new
              </span>
            </div>
          </div>
        )}

        {selectedTrack === 'business' && (
          <div className="q-kpi-grid">
            <div className="q-kpi-tile accent">
              <span className="q-kpi-label">Shortlisted Sites</span>
              <strong className="q-kpi-val">{bizSummary.shortlistCount}</strong>
              <span className="q-kpi-foot">
                {bizSummary.avgFieldScore ? `Avg score ${bizSummary.avgFieldScore.toFixed(1)} / 5` : 'Pin sites to compare'}
              </span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Verified Tenants</span>
              <strong className="q-kpi-val">{bizSummary.tenantCount}</strong>
              <span className="q-kpi-foot">{bizSummary.openTenants} operating</span>
            </div>
            <div className="q-kpi-tile warn">
              <span className="q-kpi-label">Vacant Listings</span>
              <strong className="q-kpi-val">{bizSummary.vacantListings}</strong>
              <span className="q-kpi-foot">
                {bizSummary.avgAskingRentPerM2 ? `Avg ₱${Math.round(bizSummary.avgAskingRentPerM2)}/m²/mo` : 'No rent encoded'}
              </span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Planned CAPEX</span>
              <strong className="q-kpi-val">{fmtPeso(bizSummary.totalPlannedCapexPhp)}</strong>
              <span className="q-kpi-foot">{bizSummary.totalRecords} business records</span>
            </div>
          </div>
        )}

        {selectedTrack === 'drrm' && (
          <div className="q-kpi-grid">
            <div className="q-kpi-tile warn">
              <span className="q-kpi-label">Flood Logs</span>
              <strong className="q-kpi-val">{drrmSummary.hazardObservations}</strong>
              <span className="q-kpi-foot">
                {drrmSummary.maxFloodDepthCm > 0 ? `Max depth ${drrmSummary.maxFloodDepthCm} cm` : 'Log ground-truth depth'}
              </span>
            </div>
            <div className="q-kpi-tile accent">
              <span className="q-kpi-label">Shelter Capacity</span>
              <strong className="q-kpi-val">{drrmSummary.totalShelterCapacity.toLocaleString()}</strong>
              <span className="q-kpi-foot">
                {drrmSummary.evacuationCenters} centers ({drrmSummary.sheltersWithBackupPower} w/ genset)
              </span>
            </div>
            <div className="q-kpi-tile warn">
              <span className="q-kpi-label">Open Incidents</span>
              <strong className="q-kpi-val">{drrmSummary.openIncidents}</strong>
              <span className="q-kpi-foot">Active EOC response</span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Priority 1 Sites</span>
              <strong className="q-kpi-val">{drrmSummary.highPriorityVulnerable}</strong>
              <span className="q-kpi-foot">{drrmSummary.totalRecords} DRRM records</span>
            </div>
          </div>
        )}

        {selectedTrack === 'infrastructure' && (
          <div className="q-kpi-grid">
            <div className="q-kpi-tile accent">
              <span className="q-kpi-label">Water / Hydro Pipeline</span>
              <strong className="q-kpi-val">
                {infraSummary.pipelineMw.toFixed(1)} MW
                <span className="q-kpi-sub"> · {infraSummary.pipelineMld.toFixed(0)} MLD</span>
              </strong>
              <span className="q-kpi-foot">
                {infraSummary.waterProjects} projects · {infraSummary.blockedRowCount} ROW blocked
              </span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Stream Gauges</span>
              <strong className="q-kpi-val">{infraSummary.gaugeReadings}</strong>
              <span className="q-kpi-foot">Field flow observations</span>
            </div>
            <div className="q-kpi-tile">
              <span className="q-kpi-label">Electrification</span>
              <strong className="q-kpi-val">{infraSummary.verifiedHouseholds.toLocaleString()} HH</strong>
              <span className="q-kpi-foot">{infraSummary.electrificationSites} verified clusters</span>
            </div>
            <div className="q-kpi-tile warn">
              <span className="q-kpi-label">Infra Budget</span>
              <strong className="q-kpi-val">{fmtPeso(infraSummary.totalBudgetPhp)}</strong>
              <span className="q-kpi-foot">
                {infraSummary.avgCompletionPct !== null
                  ? `Avg ${Math.round(infraSummary.avgCompletionPct)}% complete`
                  : `${infraSummary.infraProjects} road/civic projects`}
              </span>
            </div>
          </div>
        )}

        {/* Active placement banner */}
        {placePinSpec && (
          <div className="q-placement-banner">
            <MapPinPlus size={15} />
            <div>
              <strong>Click anywhere on the map</strong> to place <em>{placePinSpec.label}</em>.
            </div>
            <button type="button" className="q-btn-xs" onClick={() => setPlacePinSpec(null)}>
              Cancel
            </button>
          </div>
        )}

        {/* Quick CRUD Action Bar */}
        <div className="q-action-row">
          <button
            type="button"
            className={`q-action-btn primary ${isPlacing ? 'active' : ''}`}
            onClick={() => {
              if (isPlacing) {
                setPlacePinSpec(null);
              } else {
                setPlacePinSpec({
                  track: selectedTrack,
                  entityType: quickAdd.entityType,
                  label: quickAdd.pinLabel,
                });
                toggleLayer('records-overlay', true);
                onNotify(`Click on the map to place: ${quickAdd.pinLabel}`);
              }
            }}
          >
            <MapPinPlus size={14} />
            {isPlacing ? 'Click Map…' : quickAdd.buttonLabel}
          </button>
          <button
            type="button"
            className={`q-action-btn ${recordsDrawerOpen ? 'active' : ''}`}
            onClick={() => setRecordsDrawerOpen(!recordsDrawerOpen)}
          >
            <Table2 size={14} />
            Records ({records.length})
          </button>
        </div>

        {/* Guided Question Cards */}
        <div className="q-section-label">{activeTrackMeta.label} Questions</div>
        <div className="q-card-list">
          {trackQuestions.map((q) => {
            const isActive = activeQuestion?.id === q.id;
            return (
              <div
                key={q.id}
                className={`q-card ${isActive ? 'active' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => applyQuestion(q)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    applyQuestion(q);
                  }
                }}
              >
                <div className="q-card-head">
                  <span className="q-persona">{q.persona}</span>
                  <ChevronRight size={14} className="q-chevron" />
                </div>
                <h3 className="q-card-title">{q.title}</h3>
                <p className="q-card-sub">{q.subtitle}</p>
                {isActive && (
                  <div className="q-card-active-foot">
                    <div className="q-hint">
                      <Building2 size={13} />
                      <span>{q.actionHint}</span>
                    </div>

                    {q.id === 'field-audit' && govSummary.byBarangay.length > 0 && (
                      <div className="q-brgy-mini">
                        <div className="q-brgy-mini-head">
                          Barangay Audit Progress ({govSummary.byBarangay.length}
                          {totalBarangays ? ` / ${totalBarangays}` : ''} active)
                        </div>
                        {govSummary.byBarangay.slice(0, 5).map((b) => (
                          <div key={b.barangay} className="q-brgy-row">
                            <span>{b.barangay}</span>
                            <span>
                              <CheckCircle2 size={11} style={{ verticalAlign: -1 }} /> {b.verified}/{b.total}
                              {b.delinquent > 0 && (
                                <span className="q-mini-warn"> · {b.delinquent} delinq.</span>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.id === 'business-permits' &&
                      (govSummary.unpermittedCommercialCount > 0 || govSummary.expiredPermitCount > 0) && (
                        <div className="q-inline-alert">
                          <AlertTriangle size={13} />
                          <span>
                            {govSummary.unpermittedCommercialCount} unpermitted &amp; {govSummary.expiredPermitCount}{' '}
                            expired permits flagged in {placeMeta.name}.
                          </span>
                        </div>
                      )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="q-storage-foot">
          <Database size={12} />
          <span>Non-destructive overlay · IndexedDB ({place}) · 4 Tracks Active</span>
        </div>
      </div>
    </div>
  );
}
