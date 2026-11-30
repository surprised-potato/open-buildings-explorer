/**
 * Reactive core for user-encoded CRUD records (useSyncExternalStore): the single state object, its
 * listeners, the storage adapter, and small helpers every mutation shares. Record operations live in
 * crud.ts, the 3D draw tool in drawTool.ts, and file exports in exporters.ts.
 */
import { useSyncExternalStore } from 'react';
import { PLACE_SLUG } from '../utils/place';
import type { LngLat } from './buildingGeometry';
import { createDefaultRepository, type RecordRepository } from './repository';
import {
  DEFAULT_RPT_CONFIG,
  type AuditEntry,
  type BuildingAssessmentPayload,
  type EntityType,
  type RecordEnvelope,
  type RecordTrack,
  type RptRateConfig,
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

export const EMPTY_DRAW: BuildingDrawState = {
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

// ── Persisted per-browser preferences ───────────────────────────────────────

export const ACTOR_KEY = 'twin.records.actor';
export const RPT_CONFIG_KEY = 'twin.records.rptConfig';
export const DEFAULT_ACTOR = 'Field Assessor';

function loadSavedActor(): string {
  try {
    return window.localStorage.getItem(ACTOR_KEY) || DEFAULT_ACTOR;
  } catch {
    return DEFAULT_ACTOR;
  }
}

/** Merge a partial config over a base, keeping numeric rates only when they are numbers. */
export function mergeRptConfig(base: RptRateConfig, patch: Partial<RptRateConfig>): RptRateConfig {
  return {
    basicRate: typeof patch.basicRate === 'number' ? patch.basicRate : base.basicRate,
    sefRate: typeof patch.sefRate === 'number' ? patch.sefRate : base.sefRate,
    assessmentLevels: { ...base.assessmentLevels, ...(patch.assessmentLevels ?? {}) },
  };
}

function loadSavedRptConfig(): RptRateConfig {
  try {
    const raw = window.localStorage.getItem(RPT_CONFIG_KEY);
    if (!raw) return DEFAULT_RPT_CONFIG;
    return mergeRptConfig(DEFAULT_RPT_CONFIG, JSON.parse(raw) as Partial<RptRateConfig>);
  } catch {
    return DEFAULT_RPT_CONFIG;
  }
}

export function savePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // private window / blocked storage: the preference just isn't remembered
  }
}

// ── Store ───────────────────────────────────────────────────────────────────

let repo: RecordRepository = createDefaultRepository();

/** The active storage adapter (IndexedDB by default). */
export function getRepo(): RecordRepository {
  return repo;
}

/** Swap storage adapter (used by tests or future cloud sync). */
export function setRecordRepository(nextRepo: RecordRepository): void {
  repo = nextRepo;
}

export function indexRecords(records: RecordEnvelope[]): {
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

export function emit(patch: Partial<RecordsState>, bumpOverlay = false): void {
  state = {
    ...state,
    ...patch,
    overlayVersion: bumpOverlay ? state.overlayVersion + 1 : state.overlayVersion,
  };
  for (const fn of listeners) fn();
}

/** Replace the record list (re-indexing it) and bump the overlay, with any extra UI state in the same render. */
export function setRecords(records: RecordEnvelope[], extra: Partial<RecordsState> = {}): void {
  emit({ ...extra, records, ...indexRecords(records) }, true);
}

/** Put `changed` at the front of the list, replacing any records with the same ids. */
export function withUpserted(records: RecordEnvelope[], ...changed: RecordEnvelope[]): RecordEnvelope[] {
  const ids = new Set(changed.map((r) => r.id));
  return [...changed, ...records.filter((r) => !ids.has(r.id))];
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

// ── Envelope helpers ─────────────────────────────────────────────────────────

export function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Who to stamp on an edit: an explicit actor, else the payload's inspector, else the saved default. */
export function resolveActor(actor: string | undefined, payload?: BuildingAssessmentPayload): string {
  return actor?.trim() || payload?.inspectorName?.trim() || state.defaultActorName;
}

/** The payload with inspector + timestamp filled in. */
export function stampPayload(payload: BuildingAssessmentPayload, actor: string, now: string): BuildingAssessmentPayload {
  return { ...payload, inspectorName: actor, inspectedAt: now };
}

/** A brand-new record (version 1, one audit entry). */
export function newRecord(
  fields: Omit<RecordEnvelope, 'id' | 'audit' | 'createdAt' | 'updatedAt' | 'version'>,
  audit: AuditEntry
): RecordEnvelope {
  return { id: makeUuid(), ...fields, audit: [audit], createdAt: audit.at, updatedAt: audit.at, version: 1 };
}

/** `existing` with `patch` applied, one more audit entry, and the version bumped. */
export function reviseRecord(existing: RecordEnvelope, patch: Partial<RecordEnvelope>, audit: AuditEntry): RecordEnvelope {
  return {
    ...existing,
    ...patch,
    audit: [...existing.audit, audit],
    updatedAt: audit.at,
    version: existing.version + 1,
  };
}
