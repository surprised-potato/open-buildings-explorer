/**
 * The 3D building draw / edit / split / delete tool. Drafting state lives in RecordsState.buildingDraw;
 * committing turns the draft into custom_building or building_assessment records.
 */
import { PLACE_SLUG } from '../utils/place';
import { closeRing, openRing, ringAreaM2, ringCentroid, splitPolygonByLine, type LngLat } from './buildingGeometry';
import { revertRecord, upsertBuildingOverlay } from './crud';
import {
  EMPTY_DRAW,
  emit,
  getRecordsState,
  getRepo,
  newRecord,
  reviseRecord,
  setRecords,
  withUpserted,
  type BuildingDrawState,
  type BuildingDrawTool,
} from './state';
import type { BuildingAssessmentPayload, RecordEnvelope } from './types';

const STOREY_M = 3.2;
/** Footprints smaller than this are treated as stray clicks, not buildings. */
const MIN_FOOTPRINT_M2 = 4;

function patchDraw(patch: Partial<BuildingDrawState>): void {
  emit({ buildingDraw: { ...getRecordsState().buildingDraw, ...patch } }, true);
}

export function setBuildingDrawTool(tool: BuildingDrawTool): void {
  const prev = getRecordsState().buildingDraw;
  emit(
    {
      placePinSpec: null,
      placeBuildingMode: false,
      buildingDraw: {
        ...EMPTY_DRAW,
        tool,
        draftClass: prev.draftClass,
        draftFloors: prev.draftFloors,
        draftHeightM: prev.draftHeightM,
      },
    },
    true
  );
}

export function cancelBuildingDraw(): void {
  emit({ buildingDraw: EMPTY_DRAW }, true);
}

/** Class / floors / height / label of the draft. Setting floors alone re-derives the height at 3.2 m a storey. */
export function setDraftBuildingStyle(patch: {
  draftClass?: string;
  draftFloors?: number;
  draftHeightM?: number;
  draftLabel?: string;
}): void {
  const prev = getRecordsState().buildingDraw;
  let nextFloors = patch.draftFloors ?? prev.draftFloors;
  let nextHeight = patch.draftHeightM ?? prev.draftHeightM;
  if (patch.draftFloors !== undefined && patch.draftHeightM === undefined) {
    nextFloors = Math.max(1, Math.min(60, Math.round(patch.draftFloors)));
    nextHeight = Number((nextFloors * STOREY_M).toFixed(1));
  } else if (patch.draftHeightM !== undefined) {
    nextHeight = Math.max(2.5, Math.min(250, patch.draftHeightM));
  }
  patchDraw({
    draftClass: patch.draftClass ?? prev.draftClass,
    draftFloors: nextFloors,
    draftHeightM: nextHeight,
    draftLabel: patch.draftLabel ?? prev.draftLabel,
  });
}

// ── Vertex editing ───────────────────────────────────────────────────────────

export function addDrawVertex(coord: LngLat): void {
  patchDraw({ draftVertices: [...getRecordsState().buildingDraw.draftVertices, coord] });
}

export function moveDrawVertex(idx: number, coord: LngLat): void {
  const verts = getRecordsState().buildingDraw.draftVertices;
  if (idx < 0 || idx >= verts.length) return;
  const next = verts.slice();
  next[idx] = coord;
  patchDraw({ draftVertices: next });
}

export function insertDrawVertex(afterIdx: number, coord: LngLat): void {
  const verts = getRecordsState().buildingDraw.draftVertices;
  if (afterIdx < 0 || afterIdx >= verts.length) return;
  const next = verts.slice();
  next.splice(afterIdx + 1, 0, coord);
  patchDraw({ draftVertices: next });
}

export function removeDrawVertex(idx: number): void {
  const prev = getRecordsState().buildingDraw;
  if (prev.draftVertices.length <= 3 && prev.tool === 'edit') return;
  patchDraw({ draftVertices: prev.draftVertices.filter((_, i) => i !== idx) });
}

export function undoDrawVertex(): void {
  const prev = getRecordsState().buildingDraw;
  if (prev.tool === 'split' && prev.splitLine.length > 0) {
    patchDraw({ splitLine: prev.splitLine.slice(0, -1), splitPreview: null });
    return;
  }
  if (prev.draftVertices.length === 0) return;
  patchDraw({ draftVertices: prev.draftVertices.slice(0, -1) });
}

// ── Starting from an existing building ──────────────────────────────────────

export interface DraftFromBuildingInput {
  recordId?: string | null;
  baselineId?: string | null;
  ring: LngLat[];
  bclass?: string;
  floors?: number;
  heightM?: number;
  barangay?: string;
  label?: string;
}

function beginFromBuilding(tool: 'edit' | 'split', input: DraftFromBuildingInput): void {
  const floors = Math.max(1, Math.round(input.floors ?? (input.heightM ? input.heightM / STOREY_M : 2)));
  const heightM =
    input.heightM && input.heightM > 0 ? Number(input.heightM.toFixed(1)) : Number((floors * STOREY_M).toFixed(1));
  emit(
    {
      buildingDraw: {
        tool,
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

export function beginEditBuilding(input: DraftFromBuildingInput): void {
  beginFromBuilding('edit', input);
}

export function beginSplitBuilding(input: DraftFromBuildingInput): void {
  beginFromBuilding('split', input);
}

/** Add a cut-line point; returns true once the line cuts the footprint into two valid halves. */
export function addSplitPoint(coord: LngLat): boolean {
  const prev = getRecordsState().buildingDraw;
  if (prev.tool !== 'split' || prev.draftVertices.length < 3) return false;
  const nextLine: LngLat[] = prev.splitLine.length >= 2 ? [coord] : [...prev.splitLine, coord];
  const preview = nextLine.length === 2 ? splitPolygonByLine(prev.draftVertices, nextLine[0], nextLine[1]) : null;
  patchDraw({ splitLine: nextLine, splitPreview: preview });
  return Boolean(preview);
}

// ── Commits ──────────────────────────────────────────────────────────────────

/** The draft's geometry fields for a record payload. */
function draftGeometryPayload(d: BuildingDrawState, area: number): BuildingAssessmentPayload {
  return {
    actualClass: d.draftClass,
    actualFloors: d.draftFloors,
    actualHeightM: d.draftHeightM,
    footprintM2: Math.round(area),
  };
}

/** The closed draft ring, its area and centroid, or null when too few points or too small. */
function closedDraft(d: BuildingDrawState): { closed: LngLat[]; area: number; centroid: LngLat } | null {
  if (d.draftVertices.length < 3) return null;
  const closed = closeRing(d.draftVertices);
  const area = ringAreaM2(closed);
  if (area < MIN_FOOTPRINT_M2) return null;
  return { closed, area, centroid: ringCentroid(closed) };
}

export async function commitDrawnBuilding(detectedBarangay?: string): Promise<RecordEnvelope | null> {
  const s = getRecordsState();
  const d = s.buildingDraw;
  const g = closedDraft(d);
  if (!g) return null;
  const now = new Date().toISOString();
  const actor = s.defaultActorName;

  const record = newRecord(
    {
      place: s.place || PLACE_SLUG,
      barangay: detectedBarangay || d.targetBarangay,
      track: 'governance',
      entityType: 'custom_building',
      op: 'create',
      status: 'verified',
      coords: g.centroid,
      footprint: g.closed,
      payload: {
        label: d.draftLabel.trim() || `New ${d.draftClass} building`,
        ...draftGeometryPayload(d, g.area),
        occupancyStatus: 'occupied',
        inspectorName: actor,
        inspectedAt: now,
      },
    },
    {
      at: now,
      actor,
      action: 'create',
      summary: `Drew 3D building (${Math.round(g.area)} m², ${d.draftFloors}F, ${d.draftClass})`,
    }
  );

  await getRepo().put(record);
  setRecords([record, ...s.records], { buildingDraw: EMPTY_DRAW });
  return record;
}

export async function commitEditedBuilding(): Promise<RecordEnvelope | null> {
  const s = getRecordsState();
  const d = s.buildingDraw;
  const g = closedDraft(d);
  if (!g) return null;
  const now = new Date().toISOString();
  const actor = s.defaultActorName;

  const existing = d.targetRecordId
    ? s.byId[d.targetRecordId]
    : d.targetBaselineId
      ? s.byTargetId[d.targetBaselineId]
      : undefined;

  const record = existing
    ? reviseRecord(
        existing,
        {
          coords: g.centroid,
          footprint: g.closed,
          op: existing.op === 'create' ? 'create' : 'update',
          status: 'verified',
          payload: {
            ...existing.payload,
            label: d.draftLabel.trim() || existing.payload.label,
            ...draftGeometryPayload(d, g.area),
            inspectorName: actor,
            inspectedAt: now,
          },
        },
        {
          at: now,
          actor,
          action: 'update',
          summary: `Edited 3D geometry (${Math.round(g.area)} m², ${d.draftFloors}F, ${d.draftHeightM} m)`,
        }
      )
    : newRecord(
        {
          place: s.place || PLACE_SLUG,
          barangay: d.targetBarangay,
          track: 'governance',
          entityType: 'building_assessment',
          ...(d.targetBaselineId ? { targetId: d.targetBaselineId } : {}),
          op: 'update',
          status: 'verified',
          coords: g.centroid,
          footprint: g.closed,
          payload: {
            label: d.draftLabel.trim() || undefined,
            ...draftGeometryPayload(d, g.area),
            occupancyStatus: 'occupied',
            inspectorName: actor,
            inspectedAt: now,
          },
        },
        {
          at: now,
          actor,
          action: 'update',
          summary: `Reshaped baseline 3D building (${Math.round(g.area)} m², ${d.draftFloors}F)`,
        }
      );

  await getRepo().put(record);
  setRecords(withUpserted(s.records, record), { buildingDraw: EMPTY_DRAW });
  return record;
}

export async function commitSplitBuilding(): Promise<[RecordEnvelope, RecordEnvelope] | null> {
  const s = getRecordsState();
  const d = s.buildingDraw;
  if (d.tool !== 'split' || !d.splitPreview) return null;
  const [ringA, ringB] = d.splitPreview;
  const place = s.place || PLACE_SLUG;
  const now = new Date().toISOString();
  const actor = s.defaultActorName;
  const repo = getRepo();

  let nextRecords = [...s.records];

  if (d.targetBaselineId) {
    // Splitting a baseline building hides it via a soft-delete tombstone.
    const existing = s.byTargetId[d.targetBaselineId];
    const audit = { at: now, actor, action: 'delete' as const, summary: 'Split baseline building into 2 units' };
    const tombstone = existing
      ? reviseRecord(
          existing,
          {
            op: 'delete',
            status: 'verified',
            footprint: undefined,
            payload: {
              ...existing.payload,
              occupancyStatus: 'demolished',
              notes: `${existing.payload.notes ? `${existing.payload.notes} · ` : ''}Split into 2 buildings`,
            },
          },
          audit
        )
      : newRecord(
          {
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
          },
          audit
        );
    await repo.put(tombstone);
    nextRecords = withUpserted(nextRecords, tombstone);
  } else if (d.targetRecordId) {
    await repo.remove(d.targetRecordId);
    nextRecords = nextRecords.filter((r) => r.id !== d.targetRecordId);
  }

  const makePart = (ring: LngLat[], suffix: string): RecordEnvelope => {
    const area = ringAreaM2(ring);
    return newRecord(
      {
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
          ...draftGeometryPayload(d, area),
          occupancyStatus: 'occupied',
          inspectorName: actor,
          inspectedAt: now,
        },
      },
      { at: now, actor, action: 'create', summary: `Created via 3D split (${suffix}, ${Math.round(area)} m²)` }
    );
  };

  const partA = makePart(ringA, 'A');
  const partB = makePart(ringB, 'B');
  await repo.bulkPut([partA, partB]);
  setRecords([partA, partB, ...nextRecords], { buildingDraw: EMPTY_DRAW });
  return [partA, partB];
}

/** Delete from the map: drop a custom record, or tombstone a baseline building. */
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
    const snapshot = {
      actualClass: input.bclass,
      actualFloors: input.floors,
      actualHeightM: input.heightM,
      footprintM2: input.footprintM2,
    };
    await upsertBuildingOverlay({
      targetId: input.baselineId,
      barangay: input.barangay,
      coords: input.coords,
      op: 'delete',
      status: 'verified',
      summary: 'Deleted / demolished 3D building on map',
      baselineSnapshot: snapshot,
      payload: { ...snapshot, occupancyStatus: 'demolished' },
    });
  }
}
