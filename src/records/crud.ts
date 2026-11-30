/**
 * Record operations: load per LGU, create / update / revert, bulk import, and UI mode toggles that
 * belong to the records workflow. All writes go to the repository first, then into the store.
 */
import { PLACE_SLUG, onPlaceChange } from '../utils/place';
import {
  ACTOR_KEY,
  DEFAULT_ACTOR,
  RPT_CONFIG_KEY,
  emit,
  getRecordsState,
  getRepo,
  mergeRptConfig,
  newRecord,
  resolveActor,
  reviseRecord,
  savePreference,
  setRecords,
  stampPayload,
  withUpserted,
  type PlacePinSpec,
} from './state';
import { ENTITY_TRACK } from './types';
import type {
  AuditEntry,
  BuildingAssessmentPayload,
  EntityType,
  RecordEnvelope,
  RecordExportBundle,
  RecordOp,
  RecordTrack,
  RptRateConfig,
  VerificationStatus,
} from './types';

export async function loadRecordsForPlace(place: string = PLACE_SLUG): Promise<void> {
  emit({ place, loading: true, error: null });
  try {
    const records = await getRepo().listByPlace(place);
    setRecords(records, { place, loading: false });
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

// ── UI mode toggles & preferences ───────────────────────────────────────────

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
  const clean = name.trim() || DEFAULT_ACTOR;
  savePreference(ACTOR_KEY, clean);
  emit({ defaultActorName: clean });
}

export function setRptRateConfig(patch: Partial<RptRateConfig>): void {
  const next = mergeRptConfig(getRecordsState().rptConfig, patch);
  savePreference(RPT_CONFIG_KEY, JSON.stringify(next));
  emit({ rptConfig: next });
}

// ── Writes ──────────────────────────────────────────────────────────────────

/** Persist and, when it belongs to the LGU on screen, show it (with any extra UI state). */
async function commit(record: RecordEnvelope, extra: Parameters<typeof setRecords>[1] = {}): Promise<RecordEnvelope> {
  await getRepo().put(record);
  const s = getRecordsState();
  if (record.place === s.place) setRecords(withUpserted(s.records, record), extra);
  return record;
}

function auditAction(op: RecordOp, status: VerificationStatus, isNew: boolean): AuditEntry['action'] {
  if (op === 'delete') return 'delete';
  if (status === 'verified') return 'verify';
  if (status === 'flagged') return 'flag';
  return isNew ? 'create' : 'update';
}

function defaultSummary(op: RecordOp, status: VerificationStatus): string {
  if (op === 'delete') return 'Marked building as demolished';
  if (status === 'verified') return 'Verified building assessment & tax fields';
  if (status === 'flagged') return 'Flagged building for field review';
  return 'Saved draft assessment';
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

/** Create or update the assessment overlay on a baseline (GERS) building. */
export async function upsertBuildingOverlay(input: UpsertBuildingInput): Promise<RecordEnvelope> {
  const s = getRecordsState();
  const place = input.place || s.place || PLACE_SLUG;
  const existing = (await getRepo().getByTargetId(place, input.targetId)) ?? s.byTargetId[input.targetId];
  const now = new Date().toISOString();
  const actor = resolveActor(input.actor, input.payload);
  const op: RecordOp = input.op ?? (input.payload.occupancyStatus === 'demolished' ? 'delete' : 'update');
  const status: VerificationStatus = input.status ?? 'verified';
  const audit: AuditEntry = {
    at: now,
    actor,
    action: auditAction(op, status, !existing),
    summary: input.summary ?? defaultSummary(op, status),
  };
  const payload = stampPayload(input.payload, actor, now);

  const record = existing
    ? reviseRecord(
        existing,
        {
          barangay: input.barangay ?? existing.barangay,
          coords: input.coords ?? existing.coords,
          op,
          status,
          payload,
          baselineSnapshot: existing.baselineSnapshot ?? input.baselineSnapshot,
        },
        audit
      )
    : newRecord(
        {
          place,
          barangay: input.barangay,
          track: 'governance',
          entityType: 'building_assessment',
          targetId: input.targetId,
          op,
          status,
          coords: input.coords,
          payload,
          baselineSnapshot: input.baselineSnapshot,
        },
        audit
      );
  return commit(record);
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

/** A new pinned record on any track (business tenant, hazard observation, stream gauge, …). */
export async function createTrackRecord(input: CreateTrackRecordInput): Promise<RecordEnvelope> {
  const s = getRecordsState();
  const now = new Date().toISOString();
  const actor = resolveActor(input.actor, input.payload);
  const what = input.entityType === 'custom_building' ? 'missing building' : input.entityType.replace(/_/g, ' ');
  const record = newRecord(
    {
      place: input.place || s.place || PLACE_SLUG,
      barangay: input.barangay,
      track: input.track,
      entityType: input.entityType,
      ...(input.targetId ? { targetId: input.targetId } : {}),
      op: 'create',
      status: input.status ?? 'verified',
      coords: input.coords,
      payload: stampPayload(input.payload, actor, now),
    },
    {
      at: now,
      actor,
      action: 'create',
      summary: `Added ${what}${input.payload.label ? ` (${input.payload.label})` : ''}`,
    }
  );
  return commit(record, { placeBuildingMode: false, placePinSpec: null });
}

export type CreateCustomBuildingInput = Omit<CreateTrackRecordInput, 'track' | 'entityType' | 'targetId'>;

/** A missing building pinned on the map (governance track). */
export function createCustomBuilding(input: CreateCustomBuildingInput): Promise<RecordEnvelope> {
  return createTrackRecord({ ...input, track: 'governance', entityType: 'custom_building' });
}

export async function updateCustomBuilding(
  id: string,
  payload: BuildingAssessmentPayload,
  status?: VerificationStatus,
  actor?: string
): Promise<RecordEnvelope | null> {
  const existing = (await getRepo().get(id)) ?? getRecordsState().byId[id];
  if (!existing) return null;
  const now = new Date().toISOString();
  const who = resolveActor(actor, payload);
  const nextStatus = status ?? existing.status;
  const updated = reviseRecord(
    existing,
    {
      op: payload.occupancyStatus === 'demolished' ? 'delete' : existing.op,
      status: nextStatus,
      payload: stampPayload(payload, who, now),
    },
    {
      at: now,
      actor: who,
      action: nextStatus === 'verified' ? 'verify' : nextStatus === 'flagged' ? 'flag' : 'update',
      summary: 'Updated custom building record',
    }
  );
  await getRepo().put(updated);
  setRecords(withUpserted(getRecordsState().records, updated));
  return updated;
}

/** Drop a record entirely (the baseline building, if any, shows again). */
export async function revertRecord(id: string): Promise<void> {
  await getRepo().remove(id);
  setRecords(getRecordsState().records.filter((r) => r.id !== id));
}

/** Import a JSON bundle (or bare array) from exportRecordsAsJson; malformed entries are skipped. */
export async function bulkImportRecords(jsonText: string): Promise<{ imported: number; skipped: number }> {
  const parsed = JSON.parse(jsonText) as Partial<RecordExportBundle> | RecordEnvelope[];
  const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed.records) ? parsed.records : [];
  const s = getRecordsState();
  const now = new Date().toISOString();
  const valid: RecordEnvelope[] = [];
  let skipped = 0;

  for (const item of rawList) {
    if (
      !item ||
      typeof item !== 'object' ||
      !item.id ||
      !item.place ||
      !item.payload ||
      !Object.hasOwn(ENTITY_TRACK, item.entityType)
    ) {
      skipped += 1;
      continue;
    }
    valid.push({
      ...item,
      audit: [
        ...(Array.isArray(item.audit) ? item.audit : []),
        { at: now, actor: s.defaultActorName, action: 'import', summary: 'Imported from JSON bundle' },
      ],
      updatedAt: item.updatedAt || now,
      createdAt: item.createdAt || now,
      version: typeof item.version === 'number' ? item.version : 1,
    });
  }

  await getRepo().bulkPut(valid);
  await loadRecordsForPlace(s.place);
  return { imported: valid.length, skipped };
}

/** Baseline GERS IDs that should be hidden in buildingsLayer (deleted, split, or reshaped with custom 3D footprint). */
export function getHiddenBaselineBuildingIds(): string[] {
  const ids: string[] = [];
  for (const r of getRecordsState().records) {
    if (!r.targetId) continue;
    if (r.op === 'delete' || r.payload.occupancyStatus === 'demolished' || (r.footprint && r.footprint.length >= 4)) {
      ids.push(r.targetId);
    }
  }
  return ids;
}
