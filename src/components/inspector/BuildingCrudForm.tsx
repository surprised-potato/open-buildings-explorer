/**
 * Contextual inline CRUD form rendered inside FeatureInspector for both
 * baseline buildings (non-destructive overlay) and user-created buildings.
 */
import { AlertTriangle, CheckCircle2, Edit3, Flag, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  resolveBuildingAssessment,
  type BaselineBuildingInput,
} from '../../records/rptCalculator';
import {
  createCustomBuilding,
  revertRecord,
  updateCustomBuilding,
  upsertBuildingOverlay,
  useRecordsState,
} from '../../records/store';
import type {
  BuildingAssessmentPayload,
  OccupancyStatus,
  PermitStatus,
  RecordEnvelope,
  RptPaymentStatus,
  VerificationStatus,
} from '../../records/types';

export interface BuildingCrudFormProps {
  /** 'overlay' = editing a baseline GERS building; 'create' = new custom building; 'custom' = editing an existing custom building. */
  mode: 'overlay' | 'create' | 'custom';
  place: string;
  barangay?: string;
  targetId?: string | null;
  coords?: [number, number] | null;
  baseline?: BaselineBuildingInput;
  existingRecord?: RecordEnvelope | null;
  defaultExpanded?: boolean;
  onSaved?: (record: RecordEnvelope) => void;
  onReverted?: () => void;
}

const BUILDING_CLASSES = [
  'residential',
  'commercial',
  'mixed_use',
  'industrial',
  'institutional',
  'educational',
  'healthcare',
  'religious',
  'agricultural',
  'government',
  'other',
];

function fmtPhp(n: number): string {
  return `₱${Math.round(n).toLocaleString()}`;
}

export function BuildingCrudForm({
  mode,
  place,
  barangay,
  targetId,
  coords,
  baseline,
  existingRecord,
  defaultExpanded = false,
  onSaved,
  onReverted,
}: BuildingCrudFormProps) {
  const { defaultActorName, rptConfig } = useRecordsState();
  const [expanded, setExpanded] = useState(defaultExpanded || mode === 'create');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [actualClass, setActualClass] = useState('');
  const [actualFloors, setActualFloors] = useState('');
  const [actualHeightM, setActualHeightM] = useState('');
  const [footprintM2, setFootprintM2] = useState('');
  const [lotAreaM2, setLotAreaM2] = useState('');
  const [occupancyStatus, setOccupancyStatus] = useState<OccupancyStatus>('occupied');
  const [tdn, setTdn] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [smvPerM2, setSmvPerM2] = useState('');
  const [assessedValuePhp, setAssessedValuePhp] = useState('');
  const [rptStatus, setRptStatus] = useState<RptPaymentStatus>('unregistered');
  const [delinquentYears, setDelinquentYears] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [permitNo, setPermitNo] = useState('');
  const [permitStatus, setPermitStatus] = useState<PermitStatus>('not_applicable');
  const [inspectorName, setInspectorName] = useState(defaultActorName);
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const p = existingRecord?.payload;
    setLabel(p?.label ?? '');
    setActualClass(p?.actualClass ?? '');
    setActualFloors(p?.actualFloors != null ? String(p.actualFloors) : '');
    setActualHeightM(p?.actualHeightM != null ? String(Number(p.actualHeightM.toFixed(1))) : '');
    setFootprintM2(p?.footprintM2 != null ? String(Math.round(p.footprintM2)) : '');
    setLotAreaM2(p?.lotAreaM2 != null ? String(Math.round(p.lotAreaM2)) : '');
    setOccupancyStatus(p?.occupancyStatus ?? (existingRecord?.op === 'delete' ? 'demolished' : 'occupied'));
    setTdn(p?.tdn ?? '');
    setOwnerName(p?.ownerName ?? '');
    setSmvPerM2(p?.smvPerM2 != null ? String(Math.round(p.smvPerM2)) : '');
    setAssessedValuePhp(p?.assessedValuePhp != null ? String(Math.round(p.assessedValuePhp)) : '');
    setRptStatus(p?.rptStatus ?? 'unregistered');
    setDelinquentYears(p?.delinquentYears != null ? String(p.delinquentYears) : '');
    setBusinessName(p?.businessName ?? '');
    setPermitNo(p?.permitNo ?? '');
    setPermitStatus(p?.permitStatus ?? 'not_applicable');
    setInspectorName(p?.inspectorName ?? defaultActorName);
    setNotes(p?.notes ?? '');
    setFeedback(null);
    setExpanded(defaultExpanded || mode === 'create');
  }, [existingRecord?.id, targetId, mode, defaultExpanded, defaultActorName]);

  const draftPayload = useMemo<BuildingAssessmentPayload>(() => {
    const num = (s: string) => {
      const n = Number(s);
      return s.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : undefined;
    };
    return {
      label: label.trim() || undefined,
      actualClass: actualClass || undefined,
      actualFloors: num(actualFloors),
      actualHeightM: num(actualHeightM),
      footprintM2: num(footprintM2),
      lotAreaM2: num(lotAreaM2),
      occupancyStatus,
      tdn: tdn.trim() || undefined,
      ownerName: ownerName.trim() || undefined,
      smvPerM2: num(smvPerM2),
      assessedValuePhp: num(assessedValuePhp),
      rptStatus,
      delinquentYears: rptStatus === 'delinquent' ? Math.max(1, num(delinquentYears) ?? 1) : undefined,
      businessName: businessName.trim() || undefined,
      permitNo: permitNo.trim() || undefined,
      permitStatus,
      inspectorName: inspectorName.trim() || defaultActorName,
      notes: notes.trim() || undefined,
    };
  }, [
    label,
    actualClass,
    actualFloors,
    actualHeightM,
    footprintM2,
    lotAreaM2,
    occupancyStatus,
    tdn,
    ownerName,
    smvPerM2,
    assessedValuePhp,
    rptStatus,
    delinquentYears,
    businessName,
    permitNo,
    permitStatus,
    inspectorName,
    notes,
    defaultActorName,
  ]);

  // Live preview of RPT & Baseline-vs-Encoded diff
  const preview = useMemo(() => {
    const synthetic: RecordEnvelope = {
      id: existingRecord?.id ?? 'preview',
      place,
      barangay,
      track: 'governance',
      entityType: mode === 'overlay' ? 'building_assessment' : 'custom_building',
      targetId: targetId ?? null,
      op: occupancyStatus === 'demolished' ? 'delete' : mode === 'create' ? 'create' : 'update',
      status: existingRecord?.status ?? 'verified',
      payload: draftPayload,
      audit: [],
      createdAt: '',
      updatedAt: '',
      version: 1,
    };
    return resolveBuildingAssessment(baseline ?? {}, synthetic, rptConfig);
  }, [baseline, existingRecord, place, barangay, mode, targetId, occupancyStatus, draftPayload, rptConfig]);

  const savedStatus = useMemo(() => {
    if (!existingRecord) return 'Modelled';
    return resolveBuildingAssessment(baseline ?? {}, existingRecord, rptConfig).badge;
  }, [baseline, existingRecord, rptConfig]);

  const handleSave = async (status: VerificationStatus) => {
    setBusy(true);
    setFeedback(null);
    try {
      let saved: RecordEnvelope | null = null;
      if (mode === 'create') {
        if (!coords) throw new Error('Missing map coordinates');
        saved = await createCustomBuilding({
          place,
          barangay,
          coords,
          payload: {
            ...draftPayload,
            footprintM2: draftPayload.footprintM2 ?? 80,
            actualClass: draftPayload.actualClass ?? 'residential',
          },
          status,
          actor: inspectorName,
        });
      } else if (mode === 'custom' && existingRecord) {
        saved = await updateCustomBuilding(existingRecord.id, draftPayload, status, inspectorName);
      } else if (targetId) {
        saved = await upsertBuildingOverlay({
          targetId,
          place,
          barangay,
          coords: coords ?? undefined,
          payload: draftPayload,
          baselineSnapshot: {
            actualClass: baseline?.bclass ?? undefined,
            actualFloors: baseline?.floors ?? undefined,
            actualHeightM: baseline?.heightM ?? undefined,
            footprintM2: baseline?.footprintM2 ?? undefined,
            smvPerM2: baseline?.zonalPerM2 ?? undefined,
          },
          status,
          actor: inspectorName,
        });
      }
      if (saved) {
        setFeedback(
          status === 'verified'
            ? 'Saved as Verified'
            : status === 'flagged'
              ? 'Flagged for field review'
              : 'Saved draft'
        );
        onSaved?.(saved);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async () => {
    if (!existingRecord) return;
    setBusy(true);
    try {
      await revertRecord(existingRecord.id);
      setFeedback(mode === 'custom' ? 'Deleted building' : 'Reverted to baseline');
      setExpanded(false);
      onReverted?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="crud-card">
      <div className="crud-card-header">
        <div className="crud-badge-group">
          <span className={`rec-badge tone-${savedStatus.toLowerCase()}`}>{savedStatus}</span>
          {existingRecord?.payload.tdn && (
            <span className="crud-tdn-pill">TDN {existingRecord.payload.tdn}</span>
          )}
        </div>
        {mode !== 'create' && (
          <button
            type="button"
            className={`q-btn-xs ${expanded ? 'active' : ''}`}
            onClick={() => setExpanded((v) => !v)}
          >
            <Edit3 size={12} />
            {expanded ? 'Hide Form' : existingRecord ? 'Edit Record' : 'Verify & Edit'}
          </button>
        )}
      </div>

      {/* Compact summary when collapsed & an overlay exists */}
      {!expanded && existingRecord && (
        <div className="crud-collapsed-summary">
          <div>
            <strong>{existingRecord.payload.ownerName || 'Unnamed Owner'}</strong>
            {existingRecord.payload.rptStatus && (
              <span className={`rec-chip rpt-${existingRecord.payload.rptStatus}`} style={{ marginLeft: 6 }}>
                {existingRecord.payload.rptStatus}
              </span>
            )}
          </div>
          <div className="crud-collapsed-meta">
            Est. RPT: <strong>{fmtPhp(preview.encodedRpt.annualRptPhp)}/yr</strong>
            {Math.abs(preview.annualRptDeltaPhp) >= 1 && (
              <span className={`rec-delta ${preview.annualRptDeltaPhp > 0 ? 'pos' : 'neg'}`}>
                {' '}
                ({preview.annualRptDeltaPhp > 0 ? '+' : ''}
                {fmtPhp(preview.annualRptDeltaPhp)})
              </span>
            )}
          </div>
        </div>
      )}

      {expanded && (
        <div className="crud-form">
          <label className="q-field">
            <span>Building / Structure Name</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={baseline?.name ?? 'e.g. New Commercial Arcade'}
            />
          </label>

          {/* Section 1: Physical Verification */}
          <div className="crud-sec-title">1. Physical Verification</div>
          <div className="q-field-row">
            <label className="q-field">
              <span>Actual Class</span>
              <select value={actualClass} onChange={(e) => setActualClass(e.target.value)}>
                <option value="">
                  Baseline ({baseline?.bclass ?? 'unknown'})
                </option>
                {BUILDING_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {c.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            <label className="q-field">
              <span>Floors</span>
              <input
                type="number"
                min={1}
                max={60}
                value={actualFloors}
                onChange={(e) => setActualFloors(e.target.value)}
                placeholder={String(baseline?.floors ?? 1)}
              />
            </label>
            <label className="q-field">
              <span>Height (m)</span>
              <input
                type="number"
                min={2.5}
                max={250}
                step={0.5}
                value={actualHeightM}
                onChange={(e) => setActualHeightM(e.target.value)}
                placeholder={baseline?.heightM ? baseline.heightM.toFixed(1) : '3.2 per floor'}
              />
            </label>
          </div>
          <div className="q-field-row">
            <label className="q-field">
              <span>Occupancy / State</span>
              <select
                value={occupancyStatus}
                onChange={(e) => setOccupancyStatus(e.target.value as OccupancyStatus)}
              >
                <option value="occupied">Occupied</option>
                <option value="vacant">Vacant</option>
                <option value="under_construction">Under Construction</option>
                <option value="demolished">Demolished (Soft Delete)</option>
              </select>
            </label>
            <label className="q-field">
              <span>Lot Area (m²)</span>
              <input
                type="number"
                min={0}
                value={lotAreaM2}
                onChange={(e) => setLotAreaM2(e.target.value)}
                placeholder={
                  baseline?.footprintM2 ? String(Math.round(baseline.footprintM2 / 0.5)) : '160'
                }
              />
            </label>
          </div>
          <label className="q-field">
            <span>Footprint (m²)</span>
            <input
              type="number"
              min={5}
              value={footprintM2}
              onChange={(e) => setFootprintM2(e.target.value)}
              placeholder={baseline?.footprintM2 ? String(Math.round(baseline.footprintM2)) : '80'}
            />
          </label>

          {/* Section 2: RPT & Tax Roll */}
          <div className="crud-sec-title">2. Real Property Tax (RPT) Roll</div>
          <div className="q-field-row">
            <label className="q-field">
              <span>Tax Dec. No. (TDN)</span>
              <input
                type="text"
                value={tdn}
                onChange={(e) => setTdn(e.target.value)}
                placeholder="e.g. 09-0014-02819"
              />
            </label>
            <label className="q-field">
              <span>Declared Owner</span>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="Owner / Corp."
              />
            </label>
          </div>
          <div className="q-field-row">
            <label className="q-field">
              <span>SMV / Zonal (₱/m²)</span>
              <input
                type="number"
                min={0}
                value={smvPerM2}
                onChange={(e) => setSmvPerM2(e.target.value)}
                placeholder={baseline?.zonalPerM2 ? String(Math.round(baseline.zonalPerM2)) : '0'}
              />
            </label>
            <label className="q-field">
              <span>Official Assessed Val. (₱)</span>
              <input
                type="number"
                min={0}
                value={assessedValuePhp}
                onChange={(e) => setAssessedValuePhp(e.target.value)}
                placeholder="Auto RA 7160"
              />
            </label>
          </div>
          <div className="q-field-row">
            <label className="q-field">
              <span>RPT Payment Status</span>
              <select
                value={rptStatus}
                onChange={(e) => setRptStatus(e.target.value as RptPaymentStatus)}
              >
                <option value="unregistered">Unregistered</option>
                <option value="current">Current / Paid</option>
                <option value="delinquent">Delinquent</option>
                <option value="exempt">Tax Exempt</option>
              </select>
            </label>
            {rptStatus === 'delinquent' && (
              <label className="q-field">
                <span>Years Delinquent</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={delinquentYears}
                  onChange={(e) => setDelinquentYears(e.target.value)}
                  placeholder="1"
                />
              </label>
            )}
          </div>

          {/* Section 3: Business Permit (BPLO) */}
          <div className="crud-sec-title">3. Business Permit (BPLO) &amp; Notes</div>
          <div className="q-field-row">
            <label className="q-field">
              <span>Business Name</span>
              <input
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="If commercial / mixed"
              />
            </label>
            <label className="q-field">
              <span>Permit Status</span>
              <select
                value={permitStatus}
                onChange={(e) => setPermitStatus(e.target.value as PermitStatus)}
              >
                <option value="not_applicable">N/A (Residential)</option>
                <option value="active">Active Permit</option>
                <option value="expired">Expired</option>
                <option value="unpermitted">Unpermitted</option>
                <option value="exempt">Exempt</option>
              </select>
            </label>
          </div>
          <div className="q-field-row">
            <label className="q-field">
              <span>Permit No.</span>
              <input
                type="text"
                value={permitNo}
                onChange={(e) => setPermitNo(e.target.value)}
                placeholder="BPLO-2026-…"
              />
            </label>
            <label className="q-field">
              <span>Inspector</span>
              <input
                type="text"
                value={inspectorName}
                onChange={(e) => setInspectorName(e.target.value)}
              />
            </label>
          </div>
          <label className="q-field">
            <span>Field Notes</span>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Observations, parcel remarks, follow-up actions…"
            />
          </label>

          {/* Live RPT & Diff Preview */}
          <div className="crud-preview-box">
            <div className="crud-preview-row">
              <span>Est. Assessed Value ({Math.round(preview.encodedRpt.assessmentLevel * 100)}% AL)</span>
              <strong>{fmtPhp(preview.encodedRpt.assessedValuePhp)}</strong>
            </div>
            <div className="crud-preview-row">
              <span>Est. Annual RPT + SEF</span>
              <strong>
                {fmtPhp(preview.encodedRpt.annualRptPhp)}/yr
                {Math.abs(preview.annualRptDeltaPhp) >= 1 && (
                  <span className={`rec-delta ${preview.annualRptDeltaPhp > 0 ? 'pos' : 'neg'}`}>
                    {' '}
                    ({preview.annualRptDeltaPhp > 0 ? '+' : ''}
                    {fmtPhp(preview.annualRptDeltaPhp)})
                  </span>
                )}
              </strong>
            </div>
            {preview.diffs.length > 0 && (
              <div className="crud-diff-list">
                {preview.diffs.map((d) => (
                  <span key={d.field} className="crud-diff-pill">
                    {d.label}: <s>{d.before}</s> → <b>{d.after}</b>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="crud-btn-row">
            <button
              type="button"
              className="crud-btn verify"
              disabled={busy}
              onClick={() => handleSave('verified')}
            >
              <CheckCircle2 size={13} /> Save Verified
            </button>
            <button
              type="button"
              className="crud-btn"
              disabled={busy}
              onClick={() => handleSave('draft')}
            >
              <Save size={13} /> Draft
            </button>
            <button
              type="button"
              className="crud-btn warn"
              disabled={busy}
              onClick={() => handleSave('flagged')}
            >
              <Flag size={13} /> Flag
            </button>
            {existingRecord && (
              <button
                type="button"
                className="crud-btn danger"
                disabled={busy}
                onClick={handleRevert}
                title={mode === 'custom' ? 'Delete custom building' : 'Revert to baseline'}
              >
                {mode === 'custom' ? <Trash2 size={13} /> : <RotateCcw size={13} />}
              </button>
            )}
          </div>

          {feedback && (
            <div className="crud-feedback">
              <AlertTriangle size={12} />
              <span>{feedback}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
