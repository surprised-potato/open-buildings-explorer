/**
 * Reactive store for user-encoded CRUD records (useSyncExternalStore).
 *
 * Syncs with the active LGU (PLACE_SLUG), persists to RecordRepository
 * (IndexedDB by default), and exposes JSON / GeoJSON / CSV import & export.
 */
import { useSyncExternalStore } from 'react';
import { PLACE_SLUG, onPlaceChange } from '../utils/place';
import { createDefaultRepository, type RecordRepository } from './repository';
import {
  closeRing,
  openRing,
  ringAreaM2,
  ringCentroid,
  splitPolygonByLine,
  type LngLat,
} from './buildingGeometry';
import { resolveBuildingAssessment } from './rptCalculator';
import {
  DEFAULT_RPT_CONFIG,
  type AuditEntry,
  type BuildingAssessmentPayload,
  type EntityType,
  type RecordEnvelope,
  type RecordExportBundle,
  type RecordOp,
  type RecordTrack,
  type RptRateConfig,
  type VerificationStatus,
} from './types';

export interface PlacePinSpec {
  track: RecordTrack;
  entityType: EntityType;
  label: string;
}

export type BuildingDrawTool = 'none' | 'draw' | 'edit' | 'split' | 'delete';

export interface BuildingDrawState {
  tool: BuildingDrawTool;
  /** Open ring of vertices for draw / edit / split target. */
  draftVertices: LngLat[];
  /** Cutting line endpoints (0, 1, or 2 points) in split mode. */
  splitLine: LngLat[];
  /** Live preview of the two split halves when splitLine has 2 valid points. */
  splitPreview: [LngLat[], LngLat[]] | null;
  targetRecordId: string | null;
  targetBaselineId: string | null;
  targetBarangay?: string;
  draftClass: string;
  draftFloors: number;
  draftHeightM: number;
  draftLabel: string;
}

const EMPTY_DRAW: BuildingDrawState = {
  tool: 'none',
  draftVertices: [],
  splitLine: [],
  splitPreview: null,
  targetRecordId: null,
  targetBaselineId: null,
  targetBarangay: undefined,
  draftClass: 'residential',
  draftFloors: 2,
  draftHeightM: 6.4,
  draftLabel: '',
};

const ACTOR_KEY = 'twin.records.actor';
const RPT_CONFIG_KEY = 'twin.records.rptConfig';

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function loadSavedActor(): string {
  try {
    return window.localStorage.getItem(ACTOR_KEY) || 'Field Assessor';
  } catch {
    return 'Field Assessor';
  }
}

function loadSavedRptConfig(): RptRateConfig {
  try {
    const raw = window.localStorage.getItem(RPT_CONFIG_KEY);
    if (!raw) return DEFAULT_RPT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<RptRateConfig>;
    return {
      basicRate: typeof parsed.basicRate === 'number' ? parsed.basicRate : DEFAULT_RPT_CONFIG.basicRate,
      sefRate: typeof parsed.sefRate === 'number' ? parsed.sefRate : DEFAULT_RPT_CONFIG.sefRate,
      assessmentLevels: {
        ...DEFAULT_RPT_CONFIG.assessmentLevels,
        ...(parsed.assessmentLevels ?? {}),
      },
    };
  } catch {
    return DEFAULT_RPT_CONFIG;
  }
}

export interface RecordsState {
  place: string;
  loading: boolean;
  error: string | null;
  records: RecordEnvelope[];
  /** Fast lookup by GERS targetId for the active place. */
  byTargetId: Record<string, RecordEnvelope>;
  /** Fast lookup by record id. */
  byId: Record<string, RecordEnvelope>;
  /** Active question ID in the Questions Hub. */
  activeQuestionId: string;
  /** Map click-to-place mode for adding missing buildings or track pins. */
  placeBuildingMode: boolean;
  /** Generalized pin placement target for any track (Business, DRRM, Infra, Governance). */
  placePinSpec: PlacePinSpec | null;
  /** Interactive 3D building graphical drawing / editing / splitting / deleting state. */
  buildingDraw: BuildingDrawState;
  /** Whether the bottom/floating CRUD Records Drawer is open. */
  recordsDrawerOpen: boolean;
  /** Default inspector / actor name stamped on audit entries. */
  defaultActorName: string;
  /** Editable RA 7160 RPT rate configuration. */
  rptConfig: RptRateConfig;
  /** Increments on every mutation so map layers re-render cleanly. */
  overlayVersion: number;
}

let repo: RecordRepository = createDefaultRepository();

function indexRecords(records: RecordEnvelope[]): {
  byTargetId: Record<string, RecordEnvelope>;
  byId: Record<string, RecordEnvelope>;
} {
  const byTargetId: Record<string, RecordEnvelope> = {};
  const byId: Record<string, RecordEnvelope> = {};
  for (const r of records) {
    byId[r.id] = r;
    if (r.targetId) byTargetId[r.targetId] = r;
  }
  return { byTargetId, byId };
}

let state: RecordsState = {
  place: PLACE_SLUG,
  loading: false,
  error: null,
  records: [],
  byTargetId: {},
  byId: {},
  activeQuestionId: 'rpt-gap',
  placeBuildingMode: false,
  placePinSpec: null,
  buildingDraw: EMPTY_DRAW,
  recordsDrawerOpen: false,
  defaultActorName: loadSavedActor(),
  rptConfig: loadSavedRptConfig(),
  overlayVersion: 0,
};

const listeners = new Set<() => void>();

function emit(patch: Partial<RecordsState>, bumpOverlay = false): void {
  state = {
    ...state,
    ...patch,
    overlayVersion: bumpOverlay ? state.overlayVersion + 1 : state.overlayVersion,
  };
  for (const fn of listeners) fn();
}

export function getRecordsState(): RecordsState {
  return state;
}

export function subscribeRecords(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useRecordsState(): RecordsState {
  return useSyncExternalStore(subscribeRecords, getRecordsState, getRecordsState);
}

/** Swap storage adapter (used by tests or future cloud sync). */
export function setRecordRepository(nextRepo: RecordRepository): void {
  repo = nextRepo;
}

export async function loadRecordsForPlace(place: string = PLACE_SLUG): Promise<void> {
  emit({ place, loading: true, error: null });
  try {
    const records = await repo.listByPlace(place);
    const { byTargetId, byId } = indexRecords(records);
    emit({ place, loading: false, records, byTargetId, byId }, true);
  } catch (err) {
    emit({
      loading: false,
      error: err instanceof Error ? err.message : 'Failed to load local records',
    });
  }
}

onPlaceChange((nextMeta) => {
  void loadRecordsForPlace(nextMeta.slug);
});

export function setActiveQuestionId(id: string): void {
  emit({ activeQuestionId: id });
}

export function setPlaceBuildingMode(on: boolean): void {
  emit({
    placeBuildingMode: on,
    placePinSpec: on ? { track: 'governance', entityType: 'custom_building', label: 'New Missing Building' } : null,
  });
}

export function setPlacePinSpec(spec: PlacePinSpec | null): void {
  emit({
    placePinSpec: spec,
    placeBuildingMode: Boolean(spec && spec.entityType === 'custom_building'),
  });
}

export function setRecordsDrawerOpen(open: boolean): void {
  emit({ recordsDrawerOpen: open });
}

export function setDefaultActorName(name: string): void {
  const clean = name.trim() || 'Field Assessor';
  try {
    window.localStorage.setItem(ACTOR_KEY, clean);
  } catch {
    // ignore storage errors
  }
  emit({ defaultActorName: clean });
}

export function setRptRateConfig(patch: Partial<RptRateConfig>): void {
  const next: RptRateConfig = {
    basicRate: patch.basicRate ?? state.rptConfig.basicRate,
    sefRate: patch.sefRate ?? state.rptConfig.sefRate,
    assessmentLevels: {
      ...state.rptConfig.assessmentLevels,
      ...(patch.assessmentLevels ?? {}),
    },
  };
  try {
    window.localStorage.setItem(RPT_CONFIG_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  emit({ rptConfig: next });
}

export interface UpsertBuildingInput {
  targetId: string;
  place?: string;
  barangay?: string;
  coords?: [number, number];
  payload: BuildingAssessmentPayload;
  baselineSnapshot?: Partial<BuildingAssessmentPayload>;
  status?: VerificationStatus;
  op?: RecordOp;
  actor?: string;
  summary?: string;
}

export async function upsertBuildingOverlay(input: UpsertBuildingInput): Promise<RecordEnvelope> {
  const place = input.place || state.place || PLACE_SLUG;
  const existing = (await repo.getByTargetId(place, input.targetId)) ?? state.byTargetId[input.targetId];
  const now = new Date().toISOString();
  const actor = input.actor?.trim() || input.payload.inspectorName?.trim() || state.defaultActorName;
  const op: RecordOp = input.op ?? (input.payload.occupancyStatus === 'demolished' ? 'delete' : 'update');
  const status: VerificationStatus = input.status ?? 'verified';

  const action: AuditEntry['action'] =
    op === 'delete'
      ? 'delete'
      : status === 'verified'
        ? 'verify'
        : status === 'flagged'
          ? 'flag'
          : existing
            ? 'update'
            : 'create';

  const auditEntry: AuditEntry = {
    at: now,
    actor,
    action,
    summary:
      input.summary ??
      (op === 'delete'
        ? 'Marked building as demolished'
        : status === 'verified'
          ? 'Verified building assessment & tax fields'
          : status === 'flagged'
            ? 'Flagged building for field review'
            : 'Saved draft assessment'),
  };

  const record: RecordEnvelope = existing
    ? {
        ...existing,
        barangay: input.barangay ?? existing.barangay,
        coords: input.coords ?? existing.coords,
        op,
        status,
        payload: {
          ...input.payload,
          inspectorName: actor,
          inspectedAt: now,
        },
        baselineSnapshot: existing.baselineSnapshot ?? input.baselineSnapshot,
        audit: [...existing.audit, auditEntry],
        updatedAt: now,
        version: existing.version + 1,
      }
    : {
        id: makeUuid(),
        place,
        barangay: input.barangay,
        track: 'governance',
        entityType: 'building_assessment',
        targetId: input.targetId,
        op,
        status,
        coords: input.coords,
        payload: {
          ...input.payload,
          inspectorName: actor,
          inspectedAt: now,
        },
        baselineSnapshot: input.baselineSnapshot,
        audit: [auditEntry],
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

  await repo.put(record);
  if (place === state.place) {
    const nextRecords = [record, ...state.records.filter((r) => r.id !== record.id)];
    const { byTargetId, byId } = indexRecords(nextRecords);
    emit({ records: nextRecords, byTargetId, byId }, true);
  }
  return record;
}

export interface CreateCustomBuildingInput {
  place?: string;
  barangay?: string;
  coords: [number, number];
  payload: BuildingAssessmentPayload;
  status?: VerificationStatus;
  actor?: string;
}

export async function createCustomBuilding(input: CreateCustomBuildingInput): Promise<RecordEnvelope> {
  const place = input.place || state.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = input.actor?.trim() || input.payload.inspectorName?.trim() || state.defaultActorName;
  const status: VerificationStatus = input.status ?? 'verified';

  const record: RecordEnvelope = {
    id: makeUuid(),
    place,
    barangay: input.barangay,
    track: 'governance',
    entityType: 'custom_building',
    op: 'create',
    status,
    coords: input.coords,
    payload: {
      ...input.payload,
      inspectorName: actor,
      inspectedAt: now,
    },
    audit: [
      {
        at: now,
        actor,
        action: 'create',
        summary: `Added missing building${input.payload.label ? ` (${input.payload.label})` : ''}`,
      },
    ],
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  await repo.put(record);
  if (place === state.place) {
    const nextRecords = [record, ...state.records];
    const { byTargetId, byId } = indexRecords(nextRecords);
    emit({ records: nextRecords, byTargetId, byId, placeBuildingMode: false, placePinSpec: null }, true);
  }
  return record;
}

export interface CreateTrackRecordInput {
  place?: string;
  barangay?: string;
  track: RecordTrack;
  entityType: EntityType;
  targetId?: string | null;
  coords: [number, number];
  payload: BuildingAssessmentPayload;
  status?: VerificationStatus;
  actor?: string;
}

export async function createTrackRecord(input: CreateTrackRecordInput): Promise<RecordEnvelope> {
  const place = input.place || state.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = input.actor?.trim() || input.payload.inspectorName?.trim() || state.defaultActorName;
  const status: VerificationStatus = input.status ?? 'verified';

  const record: RecordEnvelope = {
    id: makeUuid(),
    place,
    barangay: input.barangay,
    track: input.track,
    entityType: input.entityType,
    ...(input.targetId ? { targetId: input.targetId } : {}),
    op: 'create',
    status,
    coords: input.coords,
    payload: {
      ...input.payload,
      inspectorName: actor,
      inspectedAt: now,
    },
    audit: [
      {
        at: now,
        actor,
        action: 'create',
        summary: `Added ${input.entityType.replace(/_/g, ' ')}${input.payload.label ? ` (${input.payload.label})` : ''}`,
      },
    ],
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  await repo.put(record);
  if (place === state.place) {
    const nextRecords = [record, ...state.records];
    const { byTargetId, byId } = indexRecords(nextRecords);
    emit({ records: nextRecords, byTargetId, byId, placeBuildingMode: false, placePinSpec: null }, true);
  }
  return record;
}

export async function updateCustomBuilding(
  id: string,
  payload: BuildingAssessmentPayload,
  status?: VerificationStatus,
  actor?: string
): Promise<RecordEnvelope | null> {
  const existing = (await repo.get(id)) ?? state.byId[id];
  if (!existing) return null;
  const now = new Date().toISOString();
  const who = actor?.trim() || payload.inspectorName?.trim() || state.defaultActorName;
  const nextStatus = status ?? existing.status;
  const op: RecordOp = payload.occupancyStatus === 'demolished' ? 'delete' : existing.op;

  const updated: RecordEnvelope = {
    ...existing,
    op,
    status: nextStatus,
    payload: {
      ...payload,
      inspectorName: who,
      inspectedAt: now,
    },
    audit: [
      ...existing.audit,
      {
        at: now,
        actor: who,
        action: nextStatus === 'verified' ? 'verify' : nextStatus === 'flagged' ? 'flag' : 'update',
        summary: 'Updated custom building record',
      },
    ],
    updatedAt: now,
    version: existing.version + 1,
  };

  await repo.put(updated);
  const nextRecords = [updated, ...state.records.filter((r) => r.id !== updated.id)];
  const { byTargetId, byId } = indexRecords(nextRecords);
  emit({ records: nextRecords, byTargetId, byId }, true);
  return updated;
}

export async function revertRecord(id: string): Promise<void> {
  await repo.remove(id);
  const nextRecords = state.records.filter((r) => r.id !== id);
  const { byTargetId, byId } = indexRecords(nextRecords);
  emit({ records: nextRecords, byTargetId, byId }, true);
}

export function exportRecordsAsJson(records: RecordEnvelope[] = state.records, place: string = state.place): string {
  const bundle: RecordExportBundle = {
    schema: 'open-buildings-records/v1',
    exportedAt: new Date().toISOString(),
    place,
    records,
  };
  return JSON.stringify(bundle, null, 2);
}

export function exportRecordsAsGeoJson(records: RecordEnvelope[] = state.records): string {
  const features = records
    .filter((r) => Array.isArray(r.coords) && r.coords.length === 2)
    .map((r) => {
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
        state.rptConfig
      );
      return {
        type: 'Feature',
        id: r.id,
        geometry: {
          type: 'Point',
          coordinates: r.coords,
        },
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

export function exportRecordsAsCsv(records: RecordEnvelope[] = state.records): string {
  const headers = [
    'id',
    'place',
    'barangay',
    'entity_type',
    'target_gers_id',
    'op',
    'status',
    'lng',
    'lat',
    'tdn',
    'owner_name',
    'actual_class',
    'actual_floors',
    'footprint_m2',
    'lot_area_m2',
    'smv_php_m2',
    'assessed_value_php',
    'annual_rpt_php',
    'annual_rpt_delta_php',
    'rpt_status',
    'delinquent_years',
    'business_name',
    'permit_no',
    'permit_status',
    'inspector',
    'updated_at',
    'notes',
  ];
  const rows = [headers.join(',')];
  for (const r of records) {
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
      state.rptConfig
    );
    rows.push(
      [
        r.id,
        r.place,
        r.barangay ?? '',
        r.entityType,
        r.targetId ?? '',
        r.op,
        r.status,
        r.coords?.[0] ?? '',
        r.coords?.[1] ?? '',
        r.payload.tdn ?? '',
        r.payload.ownerName ?? '',
        res.effective.bclass,
        res.effective.floors,
        Math.round(res.effective.footprintM2),
        Math.round(res.effective.lotAreaM2),
        Math.round(res.effective.smvPerM2),
        Math.round(res.encodedRpt.assessedValuePhp),
        Math.round(res.encodedRpt.annualRptPhp),
        Math.round(res.annualRptDeltaPhp),
        r.payload.rptStatus ?? '',
        r.payload.delinquentYears ?? '',
        r.payload.businessName ?? '',
        r.payload.permitNo ?? '',
        r.payload.permitStatus ?? '',
        r.payload.inspectorName ?? '',
        r.updatedAt,
        r.payload.notes ?? '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return rows.join('\n');
}

export async function bulkImportRecords(jsonText: string): Promise<{ imported: number; skipped: number }> {
  const parsed = JSON.parse(jsonText) as Partial<RecordExportBundle> | RecordEnvelope[];
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.records)
      ? parsed.records
      : [];

  const now = new Date().toISOString();
  const valid: RecordEnvelope[] = [];
  let skipped = 0;

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || !item.id || !item.place || !item.payload) {
      skipped += 1;
      continue;
    }
    valid.push({
      ...item,
      audit: [
        ...(Array.isArray(item.audit) ? item.audit : []),
        { at: now, actor: state.defaultActorName, action: 'import', summary: 'Imported from JSON bundle' },
      ],
      updatedAt: item.updatedAt || now,
      createdAt: item.createdAt || now,
      version: typeof item.version === 'number' ? item.version : 1,
    });
  }

  await repo.bulkPut(valid);
  await loadRecordsForPlace(state.place);
  return { imported: valid.length, skipped };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3D Building Graphical Drawing, Editing, Splitting & Deleting Actions
// ═══════════════════════════════════════════════════════════════════════════

export function setBuildingDrawTool(tool: BuildingDrawTool): void {
  emit(
    {
      placePinSpec: null,
      placeBuildingMode: false,
      buildingDraw: {
        ...EMPTY_DRAW,
        tool,
        draftClass: state.buildingDraw.draftClass,
        draftFloors: state.buildingDraw.draftFloors,
        draftHeightM: state.buildingDraw.draftHeightM,
      },
    },
    true
  );
}

export function cancelBuildingDraw(): void {
  emit({ buildingDraw: EMPTY_DRAW }, true);
}

export function setDraftBuildingStyle(patch: {
  draftClass?: string;
  draftFloors?: number;
  draftHeightM?: number;
  draftLabel?: string;
}): void {
  const prev = state.buildingDraw;
  let nextFloors = patch.draftFloors ?? prev.draftFloors;
  let nextHeight = patch.draftHeightM ?? prev.draftHeightM;
  if (patch.draftFloors !== undefined && patch.draftHeightM === undefined) {
    nextFloors = Math.max(1, Math.min(60, Math.round(patch.draftFloors)));
    nextHeight = Number((nextFloors * 3.2).toFixed(1));
  } else if (patch.draftHeightM !== undefined) {
    nextHeight = Math.max(2.5, Math.min(250, patch.draftHeightM));
  }
  emit(
    {
      buildingDraw: {
        ...prev,
        draftClass: patch.draftClass ?? prev.draftClass,
        draftFloors: nextFloors,
        draftHeightM: nextHeight,
        draftLabel: patch.draftLabel ?? prev.draftLabel,
      },
    },
    true
  );
}

export function addDrawVertex(coord: LngLat): void {
  const prev = state.buildingDraw;
  emit(
    {
      buildingDraw: {
        ...prev,
        draftVertices: [...prev.draftVertices, coord],
      },
    },
    true
  );
}

export function moveDrawVertex(idx: number, coord: LngLat): void {
  const prev = state.buildingDraw;
  if (idx < 0 || idx >= prev.draftVertices.length) return;
  const next = prev.draftVertices.slice();
  next[idx] = coord;
  emit({ buildingDraw: { ...prev, draftVertices: next } }, true);
}

export function insertDrawVertex(afterIdx: number, coord: LngLat): void {
  const prev = state.buildingDraw;
  if (afterIdx < 0 || afterIdx >= prev.draftVertices.length) return;
  const next = prev.draftVertices.slice();
  next.splice(afterIdx + 1, 0, coord);
  emit({ buildingDraw: { ...prev, draftVertices: next } }, true);
}

export function removeDrawVertex(idx: number): void {
  const prev = state.buildingDraw;
  if (prev.draftVertices.length <= 3 && prev.tool === 'edit') return;
  const next = prev.draftVertices.filter((_, i) => i !== idx);
  emit({ buildingDraw: { ...prev, draftVertices: next } }, true);
}

export function undoDrawVertex(): void {
  const prev = state.buildingDraw;
  if (prev.tool === 'split' && prev.splitLine.length > 0) {
    emit(
      {
        buildingDraw: {
          ...prev,
          splitLine: prev.splitLine.slice(0, -1),
          splitPreview: null,
        },
      },
      true
    );
    return;
  }
  if (prev.draftVertices.length === 0) return;
  emit(
    {
      buildingDraw: {
        ...prev,
        draftVertices: prev.draftVertices.slice(0, -1),
      },
    },
    true
  );
}

export function beginEditBuilding(input: {
  recordId?: string | null;
  baselineId?: string | null;
  ring: LngLat[];
  bclass?: string;
  floors?: number;
  heightM?: number;
  barangay?: string;
  label?: string;
}): void {
  const floors = Math.max(1, Math.round(input.floors ?? (input.heightM ? input.heightM / 3.2 : 2)));
  const heightM = input.heightM && input.heightM > 0 ? Number(input.heightM.toFixed(1)) : Number((floors * 3.2).toFixed(1));
  emit(
    {
      buildingDraw: {
        tool: 'edit',
        draftVertices: openRing(input.ring),
        splitLine: [],
        splitPreview: null,
        targetRecordId: input.recordId ?? null,
        targetBaselineId: input.baselineId ?? null,
        targetBarangay: input.barangay,
        draftClass: (input.bclass || 'residential').toLowerCase(),
        draftFloors: floors,
        draftHeightM: heightM,
        draftLabel: input.label ?? '',
      },
    },
    true
  );
}

export function beginSplitBuilding(input: {
  recordId?: string | null;
  baselineId?: string | null;
  ring: LngLat[];
  bclass?: string;
  floors?: number;
  heightM?: number;
  barangay?: string;
  label?: string;
}): void {
  const floors = Math.max(1, Math.round(input.floors ?? (input.heightM ? input.heightM / 3.2 : 2)));
  const heightM = input.heightM && input.heightM > 0 ? Number(input.heightM.toFixed(1)) : Number((floors * 3.2).toFixed(1));
  emit(
    {
      buildingDraw: {
        tool: 'split',
        draftVertices: openRing(input.ring),
        splitLine: [],
        splitPreview: null,
        targetRecordId: input.recordId ?? null,
        targetBaselineId: input.baselineId ?? null,
        targetBarangay: input.barangay,
        draftClass: (input.bclass || 'residential').toLowerCase(),
        draftFloors: floors,
        draftHeightM: heightM,
        draftLabel: input.label ?? '',
      },
    },
    true
  );
}

export function addSplitPoint(coord: LngLat): boolean {
  const prev = state.buildingDraw;
  if (prev.tool !== 'split' || prev.draftVertices.length < 3) return false;
  const nextLine: LngLat[] = prev.splitLine.length >= 2 ? [coord] : [...prev.splitLine, coord];
  const preview =
    nextLine.length === 2 ? splitPolygonByLine(prev.draftVertices, nextLine[0], nextLine[1]) : null;
  emit(
    {
      buildingDraw: {
        ...prev,
        splitLine: nextLine,
        splitPreview: preview,
      },
    },
    true
  );
  return Boolean(preview);
}

export async function commitDrawnBuilding(detectedBarangay?: string): Promise<RecordEnvelope | null> {
  const d = state.buildingDraw;
  if (d.draftVertices.length < 3) return null;
  const closed = closeRing(d.draftVertices);
  const area = ringAreaM2(closed);
  if (area < 4) return null;
  const centroid = ringCentroid(closed);
  const place = state.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = state.defaultActorName;

  const record: RecordEnvelope = {
    id: makeUuid(),
    place,
    barangay: detectedBarangay || d.targetBarangay,
    track: 'governance',
    entityType: 'custom_building',
    op: 'create',
    status: 'verified',
    coords: centroid,
    footprint: closed,
    payload: {
      label: d.draftLabel.trim() || `New ${d.draftClass} building`,
      actualClass: d.draftClass,
      actualFloors: d.draftFloors,
      actualHeightM: d.draftHeightM,
      footprintM2: Math.round(area),
      occupancyStatus: 'occupied',
      inspectorName: actor,
      inspectedAt: now,
    },
    audit: [
      {
        at: now,
        actor,
        action: 'create',
        summary: `Drew 3D building (${Math.round(area)} m², ${d.draftFloors}F, ${d.draftClass})`,
      },
    ],
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  await repo.put(record);
  const nextRecords = [record, ...state.records];
  const { byTargetId, byId } = indexRecords(nextRecords);
  emit({ records: nextRecords, byTargetId, byId, buildingDraw: EMPTY_DRAW }, true);
  return record;
}

export async function commitEditedBuilding(): Promise<RecordEnvelope | null> {
  const d = state.buildingDraw;
  if (d.draftVertices.length < 3) return null;
  const closed = closeRing(d.draftVertices);
  const area = ringAreaM2(closed);
  if (area < 4) return null;
  const centroid = ringCentroid(closed);
  const place = state.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = state.defaultActorName;

  const existing = d.targetRecordId
    ? state.byId[d.targetRecordId]
    : d.targetBaselineId
      ? state.byTargetId[d.targetBaselineId]
      : undefined;

  const record: RecordEnvelope = existing
    ? {
        ...existing,
        coords: centroid,
        footprint: closed,
        op: existing.op === 'create' ? 'create' : 'update',
        status: 'verified',
        payload: {
          ...existing.payload,
          label: d.draftLabel.trim() || existing.payload.label,
          actualClass: d.draftClass,
          actualFloors: d.draftFloors,
          actualHeightM: d.draftHeightM,
          footprintM2: Math.round(area),
          inspectorName: actor,
          inspectedAt: now,
        },
        audit: [
          ...existing.audit,
          {
            at: now,
            actor,
            action: 'update',
            summary: `Edited 3D geometry (${Math.round(area)} m², ${d.draftFloors}F, ${d.draftHeightM} m)`,
          },
        ],
        updatedAt: now,
        version: existing.version + 1,
      }
    : {
        id: makeUuid(),
        place,
        barangay: d.targetBarangay,
        track: 'governance',
        entityType: 'building_assessment',
        ...(d.targetBaselineId ? { targetId: d.targetBaselineId } : {}),
        op: 'update',
        status: 'verified',
        coords: centroid,
        footprint: closed,
        payload: {
          label: d.draftLabel.trim() || undefined,
          actualClass: d.draftClass,
          actualFloors: d.draftFloors,
          actualHeightM: d.draftHeightM,
          footprintM2: Math.round(area),
          occupancyStatus: 'occupied',
          inspectorName: actor,
          inspectedAt: now,
        },
        audit: [
          {
            at: now,
            actor,
            action: 'update',
            summary: `Reshaped baseline 3D building (${Math.round(area)} m², ${d.draftFloors}F)`,
          },
        ],
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

  await repo.put(record);
  const nextRecords = [record, ...state.records.filter((r) => r.id !== record.id)];
  const { byTargetId, byId } = indexRecords(nextRecords);
  emit({ records: nextRecords, byTargetId, byId, buildingDraw: EMPTY_DRAW }, true);
  return record;
}

export async function commitSplitBuilding(): Promise<[RecordEnvelope, RecordEnvelope] | null> {
  const d = state.buildingDraw;
  if (d.tool !== 'split' || !d.splitPreview) return null;
  const [ringA, ringB] = d.splitPreview;
  const place = state.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = state.defaultActorName;

  let nextRecords = [...state.records];

  // If splitting a baseline building, hide it via a soft-delete tombstone.
  if (d.targetBaselineId) {
    const existing = state.byTargetId[d.targetBaselineId];
    const tombstone: RecordEnvelope = existing
      ? {
          ...existing,
          op: 'delete',
          status: 'verified',
          footprint: undefined,
          payload: {
            ...existing.payload,
            occupancyStatus: 'demolished',
            notes: `${existing.payload.notes ? `${existing.payload.notes} · ` : ''}Split into 2 buildings`,
          },
          audit: [...existing.audit, { at: now, actor, action: 'delete', summary: 'Split baseline building into 2 units' }],
          updatedAt: now,
          version: existing.version + 1,
        }
      : {
          id: makeUuid(),
          place,
          barangay: d.targetBarangay,
          track: 'governance',
          entityType: 'building_assessment',
          targetId: d.targetBaselineId,
          op: 'delete',
          status: 'verified',
          coords: ringCentroid(d.draftVertices),
          payload: {
            actualClass: d.draftClass,
            actualFloors: d.draftFloors,
            actualHeightM: d.draftHeightM,
            occupancyStatus: 'demolished',
            notes: 'Split into 2 buildings',
            inspectorName: actor,
            inspectedAt: now,
          },
          audit: [{ at: now, actor, action: 'delete', summary: 'Split baseline building into 2 units' }],
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
    await repo.put(tombstone);
    nextRecords = [tombstone, ...nextRecords.filter((r) => r.id !== tombstone.id)];
  } else if (d.targetRecordId) {
    await repo.remove(d.targetRecordId);
    nextRecords = nextRecords.filter((r) => r.id !== d.targetRecordId);
  }

  const makePart = (ring: LngLat[], suffix: string): RecordEnvelope => {
    const area = ringAreaM2(ring);
    return {
      id: makeUuid(),
      place,
      barangay: d.targetBarangay,
      track: 'governance',
      entityType: 'custom_building',
      op: 'create',
      status: 'verified',
      coords: ringCentroid(ring),
      footprint: ring,
      payload: {
        label: d.draftLabel.trim() ? `${d.draftLabel.trim()} (${suffix})` : `Split Unit ${suffix}`,
        actualClass: d.draftClass,
        actualFloors: d.draftFloors,
        actualHeightM: d.draftHeightM,
        footprintM2: Math.round(area),
        occupancyStatus: 'occupied',
        inspectorName: actor,
        inspectedAt: now,
      },
      audit: [
        {
          at: now,
          actor,
          action: 'create',
          summary: `Created via 3D split (${suffix}, ${Math.round(area)} m²)`,
        },
      ],
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
  };

  const partA = makePart(ringA, 'A');
  const partB = makePart(ringB, 'B');
  await repo.bulkPut([partA, partB]);
  nextRecords = [partA, partB, ...nextRecords];

  const { byTargetId, byId } = indexRecords(nextRecords);
  emit({ records: nextRecords, byTargetId, byId, buildingDraw: EMPTY_DRAW }, true);
  return [partA, partB];
}

export async function quickDeleteBuilding(input: {
  recordId?: string | null;
  baselineId?: string | null;
  coords: LngLat;
  barangay?: string;
  bclass?: string;
  floors?: number;
  heightM?: number;
  footprintM2?: number;
}): Promise<void> {
  if (input.recordId && !input.baselineId) {
    await revertRecord(input.recordId);
    return;
  }
  if (input.baselineId) {
    await upsertBuildingOverlay({
      targetId: input.baselineId,
      barangay: input.barangay,
      coords: input.coords,
      op: 'delete',
      status: 'verified',
      summary: 'Deleted / demolished 3D building on map',
      baselineSnapshot: {
        actualClass: input.bclass,
        actualFloors: input.floors,
        actualHeightM: input.heightM,
        footprintM2: input.footprintM2,
      },
      payload: {
        actualClass: input.bclass,
        actualFloors: input.floors,
        actualHeightM: input.heightM,
        footprintM2: input.footprintM2,
        occupancyStatus: 'demolished',
      },
    });
  }
}

/** Baseline GERS IDs that should be hidden in buildingsLayer (deleted, split, or reshaped with custom 3D footprint). */
export function getHiddenBaselineBuildingIds(): string[] {
  const ids: string[] = [];
  for (const r of state.records) {
    if (!r.targetId) continue;
    if (r.op === 'delete' || r.payload.occupancyStatus === 'demolished' || (r.footprint && r.footprint.length >= 4)) {
      ids.push(r.targetId);
    }
  }
  return ids;
}
