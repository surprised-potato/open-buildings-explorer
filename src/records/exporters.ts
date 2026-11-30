/** File exports for CRUD records: a re-importable JSON bundle, GeoJSON points, and a flat CSV for LGU offices. */
import { resolveBuildingAssessment } from './rptCalculator';
import { getRecordsState } from './state';
import type { RecordEnvelope, RecordExportBundle, RptRateConfig } from './types';

export const RECORDS_SCHEMA = 'open-buildings-records/v1';

export function exportRecordsAsJson(
  records: RecordEnvelope[] = getRecordsState().records,
  place: string = getRecordsState().place
): string {
  const bundle: RecordExportBundle = {
    schema: RECORDS_SCHEMA,
    exportedAt: new Date().toISOString(),
    place,
    records,
  };
  return JSON.stringify(bundle, null, 2);
}

/** The RPT assessment for a record, against its own baseline snapshot. */
function assess(r: RecordEnvelope, config: RptRateConfig) {
  const base = r.baselineSnapshot ?? {};
  return resolveBuildingAssessment(
    {
      bclass: base.actualClass,
      floors: base.actualFloors,
      heightM: base.actualHeightM,
      footprintM2: base.footprintM2,
      zonalPerM2: base.smvPerM2,
    },
    r,
    config
  );
}

export function exportRecordsAsGeoJson(records: RecordEnvelope[] = getRecordsState().records): string {
  const config = getRecordsState().rptConfig;
  const features = records
    .filter((r) => Array.isArray(r.coords) && r.coords.length === 2)
    .map((r) => {
      const res = assess(r, config);
      return {
        type: 'Feature',
        id: r.id,
        geometry: { type: 'Point', coordinates: r.coords },
        properties: {
          id: r.id,
          place: r.place,
          barangay: r.barangay ?? null,
          entityType: r.entityType,
          targetId: r.targetId ?? null,
          op: r.op,
          status: r.status,
          badge: res.badge,
          tdn: r.payload.tdn ?? null,
          ownerName: r.payload.ownerName ?? null,
          actualClass: res.effective.bclass,
          actualFloors: res.effective.floors,
          lotAreaM2: Math.round(res.effective.lotAreaM2),
          smvPerM2: Math.round(res.effective.smvPerM2),
          assessedValuePhp: Math.round(res.encodedRpt.assessedValuePhp),
          annualRptPhp: Math.round(res.encodedRpt.annualRptPhp),
          annualRptDeltaPhp: Math.round(res.annualRptDeltaPhp),
          rptStatus: r.payload.rptStatus ?? null,
          businessName: r.payload.businessName ?? null,
          permitNo: r.payload.permitNo ?? null,
          permitStatus: r.payload.permitStatus ?? null,
          inspectorName: r.payload.inspectorName ?? null,
          updatedAt: r.updatedAt,
        },
      };
    });
  return JSON.stringify({ type: 'FeatureCollection', features }, null, 2);
}

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

type Assessment = ReturnType<typeof assess>;

/** CSV columns, header + how to read each cell; one table keeps header and row order in step. */
const CSV_COLUMNS: ReadonlyArray<[string, (r: RecordEnvelope, a: Assessment) => unknown]> = [
  ['id', (r) => r.id],
  ['place', (r) => r.place],
  ['barangay', (r) => r.barangay],
  ['entity_type', (r) => r.entityType],
  ['target_gers_id', (r) => r.targetId],
  ['op', (r) => r.op],
  ['status', (r) => r.status],
  ['lng', (r) => r.coords?.[0]],
  ['lat', (r) => r.coords?.[1]],
  ['tdn', (r) => r.payload.tdn],
  ['owner_name', (r) => r.payload.ownerName],
  ['actual_class', (_, a) => a.effective.bclass],
  ['actual_floors', (_, a) => a.effective.floors],
  ['footprint_m2', (_, a) => Math.round(a.effective.footprintM2)],
  ['lot_area_m2', (_, a) => Math.round(a.effective.lotAreaM2)],
  ['smv_php_m2', (_, a) => Math.round(a.effective.smvPerM2)],
  ['assessed_value_php', (_, a) => Math.round(a.encodedRpt.assessedValuePhp)],
  ['annual_rpt_php', (_, a) => Math.round(a.encodedRpt.annualRptPhp)],
  ['annual_rpt_delta_php', (_, a) => Math.round(a.annualRptDeltaPhp)],
  ['rpt_status', (r) => r.payload.rptStatus],
  ['delinquent_years', (r) => r.payload.delinquentYears],
  ['business_name', (r) => r.payload.businessName],
  ['permit_no', (r) => r.payload.permitNo],
  ['permit_status', (r) => r.payload.permitStatus],
  ['inspector', (r) => r.payload.inspectorName],
  ['updated_at', (r) => r.updatedAt],
  ['notes', (r) => r.payload.notes],
];

export function exportRecordsAsCsv(records: RecordEnvelope[] = getRecordsState().records): string {
  const config = getRecordsState().rptConfig;
  const rows = [CSV_COLUMNS.map(([h]) => h).join(',')];
  for (const r of records) {
    const a = assess(r, config);
    rows.push(CSV_COLUMNS.map(([, get]) => csvCell(get(r, a))).join(','));
  }
  return rows.join('\n');
}
