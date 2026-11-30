/**
 * Map-synced CRUD Records Drawer (bottom/floating data grid).
 *
 * Provides search, multi-facet filtering, inline audit trail & baseline diff
 * inspection, fly-to-map synchronization, one-click revert/delete, and
 * lossless JSON / GeoJSON / CSV import & export.
 */
import {
  Crosshair,
  Download,
  FileSpreadsheet,
  History,
  MapPin,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { resolveBuildingAssessment } from '../records/rptCalculator';
import {
  bulkImportRecords,
  exportRecordsAsCsv,
  exportRecordsAsGeoJson,
  exportRecordsAsJson,
  revertRecord,
  setRecordsDrawerOpen,
  useRecordsState,
} from '../records/store';
import type { RecordEnvelope } from '../records/types';

interface RecordsDrawerProps {
  onFlyTo: (camera: { center: [number, number]; zoom?: number; pitch?: number }) => void;
  onSelectRecord: (record: RecordEnvelope) => void;
  onNotify: (msg: string) => void;
}

function downloadBlob(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function fmtPesoShort(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '₱0';
  if (Math.abs(n) >= 1_000_000) return `₱${(n / 1_000_000).toFixed(2)}M`;
  return `₱${Math.round(n).toLocaleString()}`;
}

export function RecordsDrawer({ onFlyTo, onSelectRecord, onNotify }: RecordsDrawerProps) {
  const { place, records, recordsDrawerOpen, rptConfig } = useRecordsState();
  const [query, setQuery] = useState('');
  const [trackFilter, setTrackFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [rptFilter, setRptFilter] = useState<string>('all');
  const [permitFilter, setPermitFilter] = useState<string>('all');
  const [auditRecord, setAuditRecord] = useState<RecordEnvelope | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((r) => {
      const p = r.payload;
      if (trackFilter !== 'all' && r.track !== trackFilter) return false;
      const isDemolished = r.op === 'delete' || p.occupancyStatus === 'demolished';
      if (statusFilter === 'demolished' && !isDemolished) return false;
      if (statusFilter === 'new' && r.op !== 'create') return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'demolished' &&
        statusFilter !== 'new' &&
        r.status !== statusFilter
      ) {
        return false;
      }
      if (rptFilter !== 'all' && (p.rptStatus ?? 'unregistered') !== rptFilter) return false;
      if (permitFilter !== 'all' && (p.permitStatus ?? 'not_applicable') !== permitFilter) return false;
      if (q) {
        const hay = [
          r.track,
          r.entityType,
          r.targetId,
          r.barangay,
          p.tdn,
          p.ownerName,
          p.businessName,
          p.businessCategory,
          p.eventName,
          p.contractor,
          p.permitNo,
          p.label,
          p.actualClass,
          p.notes,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, query, trackFilter, statusFilter, rptFilter, permitFilter]);

  if (!recordsDrawerOpen) return null;

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { imported, skipped } = await bulkImportRecords(text);
      onNotify(`Imported ${imported} record${imported === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped)` : ''}`);
    } catch (err) {
      onNotify(`Import failed: ${err instanceof Error ? err.message : 'Invalid JSON'}`);
    }
  };

  return (
    <section className="records-drawer glass-panel" aria-label="Encoded Records Table">
      <div className="records-drawer-head">
        <div className="records-drawer-title">
          <strong>Field &amp; Tax Records ({filtered.length} / {records.length})</strong>
          <span className="records-drawer-place">{place}</span>
        </div>

        <div className="records-drawer-actions">
          <button
            type="button"
            className="q-btn-xs"
            title="Export filtered records to CSV (Excel / Assessor)"
            onClick={() => {
              downloadBlob(exportRecordsAsCsv(filtered), `${place}-rpt-records.csv`, 'text/csv;charset=utf-8');
              onNotify(`Exported ${filtered.length} records to CSV`);
            }}
          >
            <FileSpreadsheet size={13} /> CSV
          </button>
          <button
            type="button"
            className="q-btn-xs"
            title="Export to GeoJSON (QGIS / GIS)"
            onClick={() => {
              downloadBlob(
                exportRecordsAsGeoJson(filtered),
                `${place}-rpt-records.geojson`,
                'application/geo+json'
              );
              onNotify(`Exported ${filtered.length} records to GeoJSON`);
            }}
          >
            <MapPin size={13} /> GeoJSON
          </button>
          <button
            type="button"
            className="q-btn-xs"
            title="Export full JSON backup with audit trail"
            onClick={() => {
              downloadBlob(
                exportRecordsAsJson(records, place),
                `${place}-records-backup.json`,
                'application/json'
              );
              onNotify(`Saved JSON backup (${records.length} records)`);
            }}
          >
            <Download size={13} /> Backup JSON
          </button>
          <button
            type="button"
            className="q-btn-xs"
            title="Import JSON backup"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} /> Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={() => setRecordsDrawerOpen(false)}
            title="Close Records Table"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="records-filter-bar">
        <div className="records-search-wrap">
          <Search size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search TDN, owner, site, event, project, barangay…"
          />
        </div>
        <select value={trackFilter} onChange={(e) => setTrackFilter(e.target.value)} aria-label="Filter by track">
          <option value="all">Track: All</option>
          <option value="governance">Governance &amp; RPT</option>
          <option value="business">Business &amp; Site</option>
          <option value="drrm">DRRM &amp; Hazards</option>
          <option value="infrastructure">Water &amp; Infra</option>
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="all">Status: All</option>
          <option value="verified">Verified</option>
          <option value="draft">Draft</option>
          <option value="flagged">Flagged</option>
          <option value="new">New Buildings</option>
          <option value="demolished">Demolished</option>
        </select>
        <select value={rptFilter} onChange={(e) => setRptFilter(e.target.value)} aria-label="Filter by RPT">
          <option value="all">RPT: All</option>
          <option value="delinquent">Delinquent</option>
          <option value="unregistered">Unregistered</option>
          <option value="current">Current</option>
          <option value="exempt">Exempt</option>
        </select>
        <select value={permitFilter} onChange={(e) => setPermitFilter(e.target.value)} aria-label="Filter by Permit">
          <option value="all">Permit: All</option>
          <option value="unpermitted">Unpermitted</option>
          <option value="expired">Expired</option>
          <option value="active">Active</option>
        </select>
      </div>

      {/* Data Table */}
      <div className="records-table-wrap">
        {filtered.length === 0 ? (
          <div className="records-empty">
            {records.length === 0
              ? 'No field or tax records encoded yet. Click any building on the 3D map and choose "Verify & Edit", or use "+ Add Building" to create one.'
              : 'No records match the current filters.'}
          </div>
        ) : (
          <table className="records-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>TDN / Target</th>
                <th>Owner / Business</th>
                <th>Barangay</th>
                <th>Class</th>
                <th>Assessed Val.</th>
                <th>Annual RPT</th>
                <th>RPT / Permit</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const base = r.baselineSnapshot ?? {};
                const res = resolveBuildingAssessment(
                  {
                    bclass: base.actualClass,
                    floors: base.actualFloors,
                    heightM: base.actualHeightM,
                    footprintM2: base.footprintM2,
                    zonalPerM2: base.smvPerM2,
                  },
                  r,
                  rptConfig
                );
                return (
                  <tr key={r.id}>
                    <td>
                      <span className={`rec-badge tone-${res.badge.toLowerCase()}`}>{res.badge}</span>
                    </td>
                    <td>
                      <div className="rec-cell-main">
                        {r.payload.tdn || r.payload.label || (r.targetId ? `${r.targetId.slice(0, 8)}…` : 'New Bldg')}
                      </div>
                      <div className="rec-cell-sub">
                        {r.entityType === 'custom_building' ? 'User Created' : `v${r.version} overlay`}
                      </div>
                    </td>
                    <td>
                      <div className="rec-cell-main">{r.payload.ownerName || '—'}</div>
                      {r.payload.businessName && <div className="rec-cell-sub">{r.payload.businessName}</div>}
                    </td>
                    <td>{r.barangay || '—'}</td>
                    <td style={{ textTransform: 'capitalize' }}>
                      {res.effective.bclass}
                      {res.effective.floors > 1 ? ` · ${res.effective.floors}F` : ''}
                    </td>
                    <td>{fmtPesoShort(res.encodedRpt.assessedValuePhp)}</td>
                    <td>
                      <div>{fmtPesoShort(res.encodedRpt.annualRptPhp)}</div>
                      {Math.abs(res.annualRptDeltaPhp) >= 1 && (
                        <div className={`rec-delta ${res.annualRptDeltaPhp > 0 ? 'pos' : 'neg'}`}>
                          {res.annualRptDeltaPhp > 0 ? '+' : ''}
                          {fmtPesoShort(res.annualRptDeltaPhp)}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="rec-chips">
                        {r.payload.rptStatus && (
                          <span className={`rec-chip rpt-${r.payload.rptStatus}`}>
                            {r.payload.rptStatus}
                          </span>
                        )}
                        {r.payload.permitStatus && r.payload.permitStatus !== 'not_applicable' && (
                          <span className={`rec-chip permit-${r.payload.permitStatus}`}>
                            {r.payload.permitStatus}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="rec-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title="Fly to & Edit"
                          onClick={() => {
                            if (r.coords) onFlyTo({ center: r.coords, zoom: 17.5, pitch: 52 });
                            onSelectRecord(r);
                          }}
                        >
                          <Crosshair size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Audit trail & diff"
                          onClick={() => setAuditRecord(auditRecord?.id === r.id ? null : r)}
                        >
                          <History size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title={r.entityType === 'custom_building' ? 'Delete building' : 'Revert to baseline'}
                          onClick={async () => {
                            await revertRecord(r.id);
                            if (auditRecord?.id === r.id) setAuditRecord(null);
                            onNotify(
                              r.entityType === 'custom_building'
                                ? 'Deleted user-created building'
                                : 'Reverted building to baseline dataset'
                            );
                          }}
                        >
                          {r.entityType === 'custom_building' ? <Trash2 size={13} /> : <RotateCcw size={13} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Inline Audit Trail Strip */}
      {auditRecord && (
        <div className="records-audit-strip">
          <div className="records-audit-head">
            <strong>
              Audit Trail — {auditRecord.payload.tdn || auditRecord.payload.label || auditRecord.id.slice(0, 8)}
            </strong>
            <button type="button" className="icon-btn" onClick={() => setAuditRecord(null)}>
              <X size={13} />
            </button>
          </div>
          <div className="records-audit-list">
            {auditRecord.audit.map((a, idx) => (
              <div key={idx} className="records-audit-item">
                <span className="audit-action">{a.action}</span>
                <span>{a.summary}</span>
                <span className="audit-meta">
                  {a.actor} · {new Date(a.at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
