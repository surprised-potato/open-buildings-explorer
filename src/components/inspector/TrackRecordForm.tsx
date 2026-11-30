/**
 * Contextual CRUD form for Business & Site, DRRM & Hazards, and
 * Water / Hydro / Energy / Infrastructure records.
 */
import { CheckCircle2, Flag, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  createTrackRecord,
  revertRecord,
  updateCustomBuilding,
  useRecordsState,
} from '../../records/store';
import type {
  BuildingAssessmentPayload,
  EntityType,
  RecordEnvelope,
  RecordTrack,
  VerificationStatus,
} from '../../records/types';

export interface TrackRecordFormProps {
  mode: 'create' | 'edit';
  track: RecordTrack;
  entityType: EntityType;
  place: string;
  defaultBarangay?: string;
  barangayApprox?: boolean;
  coords?: [number, number] | null;
  existingRecord?: RecordEnvelope | null;
  onSaved?: (record: RecordEnvelope) => void;
  onDeleted?: () => void;
}

const ENTITY_LABELS: Record<EntityType, string> = {
  building_assessment: 'Building Assessment',
  custom_building: 'Missing Building',
  street_smv_override: 'SMV Override',
  site_shortlist: 'Site Shortlist',
  business_tenant: 'Commercial Tenant',
  commercial_listing: 'Vacant Listing',
  hazard_observation: 'Flood / Hazard Log',
  evacuation_center: 'Evacuation Center',
  vulnerability_flag: 'Vulnerability Flag',
  incident_report: 'DRRM Incident',
  water_project_record: 'Water / Hydro Project',
  stream_gauge_reading: 'Stream Gauge Reading',
  electrification_site: 'Electrification Cluster',
  infra_project: 'Infrastructure Project',
};

export function TrackRecordForm({
  mode,
  track,
  entityType,
  place,
  defaultBarangay,
  barangayApprox,
  coords,
  existingRecord,
  onSaved,
  onDeleted,
}: TrackRecordFormProps) {
  const { defaultActorName } = useRecordsState();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [barangay, setBarangay] = useState('');
  const [inspectorName, setInspectorName] = useState(defaultActorName);
  const [notes, setNotes] = useState('');

  // Business fields
  const [businessCategory, setBusinessCategory] = useState('');
  const [tenantState, setTenantState] = useState<'open' | 'vacant' | 'closed'>('open');
  const [askingRentPerM2Php, setAskingRentPerM2Php] = useState('');
  const [targetMonthlyRentPhp, setTargetMonthlyRentPhp] = useState('');
  const [capexPhp, setCapexPhp] = useState('');
  const [fieldScore, setFieldScore] = useState('4');
  const [brokerContact, setBrokerContact] = useState('');

  // DRRM fields
  const [eventName, setEventName] = useState('');
  const [floodDepthCm, setFloodDepthCm] = useState('');
  const [floodDurationHrs, setFloodDurationHrs] = useState('');
  const [drainageCause, setDrainageCause] = useState('');
  const [shelterCapacityPersons, setShelterCapacityPersons] = useState('');
  const [hasGenerator, setHasGenerator] = useState(false);
  const [hasCleanWater, setHasCleanWater] = useState(true);
  const [hasPwdRamp, setHasPwdRamp] = useState(false);
  const [hazardPriority, setHazardPriority] = useState<'1' | '2' | '3'>('1');
  const [incidentType, setIncidentType] = useState<'flood' | 'landslide' | 'fallen_pole' | 'bridge_out' | 'other'>('flood');
  const [incidentStatus, setIncidentStatus] = useState<'open' | 'responding' | 'cleared'>('open');

  // Infra & Water fields
  const [reachId, setReachId] = useState('');
  const [waterProjectType, setWaterProjectType] = useState<'mini_hydro' | 'bulk_water' | 'impounding'>('mini_hydro');
  const [projectStage, setProjectStage] = useState<'screening' | 'pre_fs' | 'fs' | 'permitting' | 'construction' | 'operating'>('screening');
  const [rowStatus, setRowStatus] = useState<'clear' | 'negotiating' | 'blocked'>('negotiating');
  const [estimatedMw, setEstimatedMw] = useState('');
  const [estimatedMld, setEstimatedMld] = useState('');
  const [projectBudgetPhp, setProjectBudgetPhp] = useState('');
  const [completionPct, setCompletionPct] = useState('');
  const [contractor, setContractor] = useState('');
  const [fundingSource, setFundingSource] = useState('');
  const [gaugeDate, setGaugeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [gaugeStageM, setGaugeStageM] = useState('');
  const [measuredFlowM3s, setMeasuredFlowM3s] = useState('');
  const [electrificationTech, setElectrificationTech] = useState<'grid_ext' | 'micro_hydro' | 'solar_microgrid'>('micro_hydro');
  const [verifiedHouseholds, setVerifiedHouseholds] = useState('');

  useEffect(() => {
    const p = existingRecord?.payload;
    setLabel(p?.label ?? '');
    setBarangay(existingRecord?.barangay ?? defaultBarangay ?? '');
    setInspectorName(p?.inspectorName ?? defaultActorName);
    setNotes(p?.notes ?? '');

    setBusinessCategory(p?.businessCategory ?? '');
    setTenantState(p?.tenantState ?? 'open');
    setAskingRentPerM2Php(p?.askingRentPerM2Php != null ? String(p.askingRentPerM2Php) : '');
    setTargetMonthlyRentPhp(p?.targetMonthlyRentPhp != null ? String(p.targetMonthlyRentPhp) : '');
    setCapexPhp(p?.capexPhp != null ? String(p.capexPhp) : '');
    setFieldScore(p?.fieldScore != null ? String(p.fieldScore) : '4');
    setBrokerContact(p?.brokerContact ?? '');

    setEventName(p?.eventName ?? '');
    setFloodDepthCm(p?.floodDepthCm != null ? String(p.floodDepthCm) : '');
    setFloodDurationHrs(p?.floodDurationHrs != null ? String(p.floodDurationHrs) : '');
    setDrainageCause(p?.drainageCause ?? '');
    setShelterCapacityPersons(p?.shelterCapacityPersons != null ? String(p.shelterCapacityPersons) : '');
    setHasGenerator(Boolean(p?.hasGenerator));
    setHasCleanWater(p?.hasCleanWater ?? true);
    setHasPwdRamp(Boolean(p?.hasPwdRamp));
    setHazardPriority(String(p?.hazardPriority ?? 1) as '1' | '2' | '3');
    setIncidentType(p?.incidentType ?? 'flood');
    setIncidentStatus(p?.incidentStatus ?? 'open');

    setReachId(p?.reachId != null ? String(p.reachId) : '');
    setWaterProjectType(p?.waterProjectType ?? 'mini_hydro');
    setProjectStage(p?.projectStage ?? 'screening');
    setRowStatus(p?.rowStatus ?? 'negotiating');
    setEstimatedMw(p?.estimatedMw != null ? String(p.estimatedMw) : '');
    setEstimatedMld(p?.estimatedMld != null ? String(p.estimatedMld) : '');
    setProjectBudgetPhp(p?.projectBudgetPhp != null ? String(p.projectBudgetPhp) : '');
    setCompletionPct(p?.completionPct != null ? String(p.completionPct) : '');
    setContractor(p?.contractor ?? '');
    setFundingSource(p?.fundingSource ?? '');
    setGaugeDate(p?.gaugeDate ?? new Date().toISOString().slice(0, 10));
    setGaugeStageM(p?.gaugeStageM != null ? String(p.gaugeStageM) : '');
    setMeasuredFlowM3s(p?.measuredFlowM3s != null ? String(p.measuredFlowM3s) : '');
    setElectrificationTech(p?.electrificationTech ?? 'micro_hydro');
    setVerifiedHouseholds(p?.verifiedHouseholds != null ? String(p.verifiedHouseholds) : '');
    setFeedback(null);
  }, [existingRecord?.id, entityType, defaultBarangay, defaultActorName]);

  const num = (s: string): number | undefined => {
    const n = Number(s);
    return s.trim() !== '' && Number.isFinite(n) ? n : undefined;
  };

  const buildPayload = (): BuildingAssessmentPayload => ({
    label: label.trim() || ENTITY_LABELS[entityType],
    inspectorName: inspectorName.trim() || defaultActorName,
    notes: notes.trim() || undefined,
    ...(track === 'business'
      ? {
          businessCategory: businessCategory.trim() || undefined,
          tenantState: entityType === 'business_tenant' ? tenantState : undefined,
          askingRentPerM2Php: num(askingRentPerM2Php),
          targetMonthlyRentPhp: num(targetMonthlyRentPhp),
          capexPhp: num(capexPhp),
          fieldScore: entityType === 'site_shortlist' ? num(fieldScore) : undefined,
          brokerContact: brokerContact.trim() || undefined,
        }
      : {}),
    ...(track === 'drrm'
      ? {
          eventName: eventName.trim() || undefined,
          floodDepthCm: num(floodDepthCm),
          floodDurationHrs: num(floodDurationHrs),
          drainageCause: drainageCause.trim() || undefined,
          shelterCapacityPersons: num(shelterCapacityPersons),
          hasGenerator: entityType === 'evacuation_center' ? hasGenerator : undefined,
          hasCleanWater: entityType === 'evacuation_center' ? hasCleanWater : undefined,
          hasPwdRamp: entityType === 'evacuation_center' ? hasPwdRamp : undefined,
          hazardPriority: entityType === 'vulnerability_flag' ? (Number(hazardPriority) as 1 | 2 | 3) : undefined,
          incidentType: entityType === 'incident_report' ? incidentType : undefined,
          incidentStatus: entityType === 'incident_report' ? incidentStatus : undefined,
        }
      : {}),
    ...(track === 'infrastructure'
      ? {
          reachId: num(reachId),
          waterProjectType: entityType === 'water_project_record' ? waterProjectType : undefined,
          projectStage: entityType === 'water_project_record' ? projectStage : undefined,
          rowStatus: entityType === 'water_project_record' ? rowStatus : undefined,
          estimatedMw: num(estimatedMw),
          estimatedMld: num(estimatedMld),
          projectBudgetPhp: num(projectBudgetPhp),
          completionPct: num(completionPct),
          contractor: contractor.trim() || undefined,
          fundingSource: fundingSource.trim() || undefined,
          gaugeDate: entityType === 'stream_gauge_reading' ? gaugeDate : undefined,
          gaugeStageM: num(gaugeStageM),
          measuredFlowM3s: num(measuredFlowM3s),
          electrificationTech: entityType === 'electrification_site' ? electrificationTech : undefined,
          verifiedHouseholds: num(verifiedHouseholds),
        }
      : {}),
  });

  const handleSave = async (status: VerificationStatus) => {
    setBusy(true);
    setFeedback(null);
    try {
      const payload = buildPayload();
      let saved: RecordEnvelope | null = null;
      if (mode === 'create') {
        if (!coords) throw new Error('Missing map coordinates');
        saved = await createTrackRecord({
          place,
          barangay: barangay.trim() || undefined,
          track,
          entityType,
          coords,
          payload,
          status,
          actor: inspectorName,
        });
      } else if (existingRecord) {
        saved = await updateCustomBuilding(existingRecord.id, payload, status, inspectorName);
      }
      if (saved) {
        setFeedback(`Saved (${status})`);
        onSaved?.(saved);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="crud-card">
      <div className="crud-card-header">
        <div className="crud-badge-group">
          <span className={`rec-badge tone-${(existingRecord?.status ?? 'new').toLowerCase()}`}>
            {ENTITY_LABELS[entityType]}
          </span>
          <span className="crud-tdn-pill">{track}</span>
        </div>
      </div>

      <div className="crud-form">
        <div className="q-field-row">
          <label className="q-field">
            <span>Title / Name</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={ENTITY_LABELS[entityType]}
            />
          </label>
          <label className="q-field">
            <span>
              Barangay{barangayApprox && !existingRecord ? ' (est. border)' : ''}
            </span>
            <input
              type="text"
              value={barangay}
              onChange={(e) => setBarangay(e.target.value)}
              placeholder="e.g. Mandalagan"
            />
          </label>
        </div>

        {/* ── Business & Site Fields ── */}
        {track === 'business' && (
          <>
            <div className="q-field-row">
              <label className="q-field">
                <span>Business Category</span>
                <input
                  type="text"
                  value={businessCategory}
                  onChange={(e) => setBusinessCategory(e.target.value)}
                  placeholder="Retail, Clinic, Café, Warehouse…"
                />
              </label>
              {entityType === 'site_shortlist' ? (
                <label className="q-field">
                  <span>Field Score (1–5)</span>
                  <select value={fieldScore} onChange={(e) => setFieldScore(e.target.value)}>
                    <option value="5">5 — Prime</option>
                    <option value="4">4 — Strong</option>
                    <option value="3">3 — Viable</option>
                    <option value="2">2 — Marginal</option>
                    <option value="1">1 — Reject</option>
                  </select>
                </label>
              ) : (
                <label className="q-field">
                  <span>Occupancy State</span>
                  <select
                    value={tenantState}
                    onChange={(e) => setTenantState(e.target.value as 'open' | 'vacant' | 'closed')}
                  >
                    <option value="open">Open / Operating</option>
                    <option value="vacant">Vacant / For Lease</option>
                    <option value="closed">Permanently Closed</option>
                  </select>
                </label>
              )}
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Asking Rent (₱/m²/mo)</span>
                <input
                  type="number"
                  min={0}
                  value={askingRentPerM2Php}
                  onChange={(e) => setAskingRentPerM2Php(e.target.value)}
                  placeholder="650"
                />
              </label>
              <label className="q-field">
                <span>Est. CAPEX / Fit-out (₱)</span>
                <input
                  type="number"
                  min={0}
                  value={capexPhp}
                  onChange={(e) => setCapexPhp(e.target.value)}
                  placeholder="2500000"
                />
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Monthly Rent Budget (₱)</span>
                <input
                  type="number"
                  min={0}
                  value={targetMonthlyRentPhp}
                  onChange={(e) => setTargetMonthlyRentPhp(e.target.value)}
                  placeholder="85000"
                />
              </label>
              <label className="q-field">
                <span>Broker / Contact</span>
                <input
                  type="text"
                  value={brokerContact}
                  onChange={(e) => setBrokerContact(e.target.value)}
                  placeholder="Name / phone"
                />
              </label>
            </div>
          </>
        )}

        {/* ── DRRM & Hazard Fields ── */}
        {track === 'drrm' && entityType === 'hazard_observation' && (
          <>
            <div className="q-field-row">
              <label className="q-field">
                <span>Typhoon / Event</span>
                <input
                  type="text"
                  value={eventName}
                  onChange={(e) => setEventName(e.target.value)}
                  placeholder="e.g. STS Paeng / Habagat"
                />
              </label>
              <label className="q-field">
                <span>Observed Depth (cm)</span>
                <input
                  type="number"
                  min={0}
                  value={floodDepthCm}
                  onChange={(e) => setFloodDepthCm(e.target.value)}
                  placeholder="60"
                />
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Duration (hours)</span>
                <input
                  type="number"
                  min={0}
                  value={floodDurationHrs}
                  onChange={(e) => setFloodDurationHrs(e.target.value)}
                  placeholder="6"
                />
              </label>
              <label className="q-field">
                <span>Drainage / Cause</span>
                <input
                  type="text"
                  value={drainageCause}
                  onChange={(e) => setDrainageCause(e.target.value)}
                  placeholder="Clogged culvert / river overflow"
                />
              </label>
            </div>
          </>
        )}

        {track === 'drrm' && entityType === 'evacuation_center' && (
          <>
            <label className="q-field">
              <span>Verified Capacity (persons)</span>
              <input
                type="number"
                min={0}
                value={shelterCapacityPersons}
                onChange={(e) => setShelterCapacityPersons(e.target.value)}
                placeholder="350"
              />
            </label>
            <div className="crud-check-row">
              <label>
                <input type="checkbox" checked={hasGenerator} onChange={(e) => setHasGenerator(e.target.checked)} />
                Backup Generator
              </label>
              <label>
                <input type="checkbox" checked={hasCleanWater} onChange={(e) => setHasCleanWater(e.target.checked)} />
                Clean Water
              </label>
              <label>
                <input type="checkbox" checked={hasPwdRamp} onChange={(e) => setHasPwdRamp(e.target.checked)} />
                PWD Ramp
              </label>
            </div>
          </>
        )}

        {track === 'drrm' && entityType === 'vulnerability_flag' && (
          <label className="q-field">
            <span>Rescue / Evacuation Priority</span>
            <select value={hazardPriority} onChange={(e) => setHazardPriority(e.target.value as '1' | '2' | '3')}>
              <option value="1">Priority 1 — Critical (Immediate Evacuation)</option>
              <option value="2">Priority 2 — High Risk</option>
              <option value="3">Priority 3 — Monitor</option>
            </select>
          </label>
        )}

        {track === 'drrm' && entityType === 'incident_report' && (
          <div className="q-field-row">
            <label className="q-field">
              <span>Incident Type</span>
              <select
                value={incidentType}
                onChange={(e) => setIncidentType(e.target.value as typeof incidentType)}
              >
                <option value="flood">Flash Flood</option>
                <option value="landslide">Landslide</option>
                <option value="fallen_pole">Fallen Power Pole</option>
                <option value="bridge_out">Bridge / Road Out</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="q-field">
              <span>Response Status</span>
              <select
                value={incidentStatus}
                onChange={(e) => setIncidentStatus(e.target.value as typeof incidentStatus)}
              >
                <option value="open">Open</option>
                <option value="responding">Responding</option>
                <option value="cleared">Cleared</option>
              </select>
            </label>
          </div>
        )}

        {/* ── Water, Hydro, Energy & Infrastructure Fields ── */}
        {track === 'infrastructure' && entityType === 'water_project_record' && (
          <>
            <div className="q-field-row">
              <label className="q-field">
                <span>Project Type</span>
                <select
                  value={waterProjectType}
                  onChange={(e) => setWaterProjectType(e.target.value as typeof waterProjectType)}
                >
                  <option value="mini_hydro">Run-of-River Mini-Hydro</option>
                  <option value="bulk_water">Bulk Water Intake</option>
                  <option value="impounding">Impounding Dam</option>
                </select>
              </label>
              <label className="q-field">
                <span>Pipeline Stage</span>
                <select
                  value={projectStage}
                  onChange={(e) => setProjectStage(e.target.value as typeof projectStage)}
                >
                  <option value="screening">Screening</option>
                  <option value="pre_fs">Pre-Feasibility</option>
                  <option value="fs">Feasibility Study</option>
                  <option value="permitting">Permitting / DOE / NWRB</option>
                  <option value="construction">Construction</option>
                  <option value="operating">Operating</option>
                </select>
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Est. Power (MW)</span>
                <input type="number" step="0.01" min={0} value={estimatedMw} onChange={(e) => setEstimatedMw(e.target.value)} placeholder="1.8" />
              </label>
              <label className="q-field">
                <span>Bulk Yield (MLD)</span>
                <input type="number" step="0.1" min={0} value={estimatedMld} onChange={(e) => setEstimatedMld(e.target.value)} placeholder="12.5" />
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>ROW / Land Status</span>
                <select value={rowStatus} onChange={(e) => setRowStatus(e.target.value as typeof rowStatus)}>
                  <option value="clear">Clear</option>
                  <option value="negotiating">Negotiating</option>
                  <option value="blocked">Blocked</option>
                </select>
              </label>
              <label className="q-field">
                <span>Reach ID (optional)</span>
                <input type="number" value={reachId} onChange={(e) => setReachId(e.target.value)} placeholder="e.g. 670" />
              </label>
            </div>
          </>
        )}

        {track === 'infrastructure' && entityType === 'stream_gauge_reading' && (
          <>
            <div className="q-field-row">
              <label className="q-field">
                <span>Measurement Date</span>
                <input type="date" value={gaugeDate} onChange={(e) => setGaugeDate(e.target.value)} />
              </label>
              <label className="q-field">
                <span>Reach ID</span>
                <input type="number" value={reachId} onChange={(e) => setReachId(e.target.value)} placeholder="e.g. 670" />
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Water Stage (m)</span>
                <input type="number" step="0.01" min={0} value={gaugeStageM} onChange={(e) => setGaugeStageM(e.target.value)} placeholder="1.25" />
              </label>
              <label className="q-field">
                <span>Measured Flow (m³/s)</span>
                <input type="number" step="0.001" min={0} value={measuredFlowM3s} onChange={(e) => setMeasuredFlowM3s(e.target.value)} placeholder="0.493" />
              </label>
            </div>
          </>
        )}

        {track === 'infrastructure' && entityType === 'electrification_site' && (
          <div className="q-field-row">
            <label className="q-field">
              <span>Recommended Tech</span>
              <select
                value={electrificationTech}
                onChange={(e) => setElectrificationTech(e.target.value as typeof electrificationTech)}
              >
                <option value="grid_ext">Grid Extension (13.2 kV)</option>
                <option value="micro_hydro">Local Micro-Hydro</option>
                <option value="solar_microgrid">Solar + Battery Microgrid</option>
              </select>
            </label>
            <label className="q-field">
              <span>Verified Households</span>
              <input type="number" min={0} value={verifiedHouseholds} onChange={(e) => setVerifiedHouseholds(e.target.value)} placeholder="85" />
            </label>
          </div>
        )}

        {track === 'infrastructure' && entityType === 'infra_project' && (
          <>
            <div className="q-field-row">
              <label className="q-field">
                <span>Budget (₱)</span>
                <input type="number" min={0} value={projectBudgetPhp} onChange={(e) => setProjectBudgetPhp(e.target.value)} placeholder="25000000" />
              </label>
              <label className="q-field">
                <span>Completion (%)</span>
                <input type="number" min={0} max={100} value={completionPct} onChange={(e) => setCompletionPct(e.target.value)} placeholder="45" />
              </label>
            </div>
            <div className="q-field-row">
              <label className="q-field">
                <span>Funding Source</span>
                <input type="text" value={fundingSource} onChange={(e) => setFundingSource(e.target.value)} placeholder="LGU 20% DF / DPWH" />
              </label>
              <label className="q-field">
                <span>Contractor</span>
                <input type="text" value={contractor} onChange={(e) => setContractor(e.target.value)} placeholder="Contractor name" />
              </label>
            </div>
          </>
        )}

        {/* Shared metadata */}
        <label className="q-field">
          <span>Recorded By</span>
          <input type="text" value={inspectorName} onChange={(e) => setInspectorName(e.target.value)} />
        </label>
        <label className="q-field">
          <span>Field Notes</span>
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Site observations, next steps…" />
        </label>

        <div className="crud-btn-row">
          <button type="button" className="crud-btn verify" disabled={busy} onClick={() => handleSave('verified')}>
            <CheckCircle2 size={13} /> Save Verified
          </button>
          <button type="button" className="crud-btn" disabled={busy} onClick={() => handleSave('draft')}>
            <Save size={13} /> Draft
          </button>
          <button type="button" className="crud-btn warn" disabled={busy} onClick={() => handleSave('flagged')}>
            <Flag size={13} /> Flag
          </button>
          {existingRecord && (
            <button
              type="button"
              className="crud-btn danger"
              disabled={busy}
              title="Delete record"
              onClick={async () => {
                await revertRecord(existingRecord.id);
                onDeleted?.();
              }}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        {feedback && <div className="crud-feedback">{feedback}</div>}
      </div>
    </div>
  );
}
