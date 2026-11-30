/**
 * Core data model for the local-first, non-destructive CRUD overlay layer.
 *
 * Supports all 4 Question Tracks:
 *  - governance:     LGU RPT / Tax Mapping & BPLO Permits
 *  - business:       Site Shortlists, Commercial Tenants & Listings
 *  - drrm:           Ground-Truthed Hazards, Evacuation Centers & Incidents
 *  - infrastructure: Water/Hydro Pipeline, Stream Gauges, Electrification & Roads
 */

export type RecordTrack = 'governance' | 'business' | 'drrm' | 'infrastructure';

export type EntityType =
  // Phase 1: Governance & RPT
  | 'building_assessment'
  | 'custom_building'
  | 'street_smv_override'
  // Phase 2: Business & Site Intelligence
  | 'site_shortlist'
  | 'business_tenant'
  | 'commercial_listing'
  // Phase 3: DRRM & Hazard Validation
  | 'hazard_observation'
  | 'evacuation_center'
  | 'vulnerability_flag'
  | 'incident_report'
  // Phase 4: Water, Hydro, Energy & Infrastructure
  | 'water_project_record'
  | 'stream_gauge_reading'
  | 'electrification_site'
  | 'infra_project';

export type RecordOp = 'create' | 'update' | 'delete';
export type VerificationStatus = 'draft' | 'verified' | 'flagged';
export type RptPaymentStatus = 'unregistered' | 'current' | 'delinquent' | 'exempt';
export type PermitStatus = 'not_applicable' | 'active' | 'expired' | 'unpermitted' | 'exempt';
export type OccupancyStatus = 'occupied' | 'vacant' | 'under_construction' | 'demolished';

export interface BuildingAssessmentPayload {
  /** Human-readable name (building name, site title, shelter name, project title). */
  label?: string;

  // ── Phase 1: Governance & RPT ─────────────────────────────────────────────
  actualClass?: string;
  actualFloors?: number;
  actualHeightM?: number;
  footprintM2?: number;
  lotAreaM2?: number;
  occupancyStatus?: OccupancyStatus;
  tdn?: string;
  ownerName?: string;
  /** LGU Schedule of Market Values override (PHP/m² of land). */
  smvPerM2?: number;
  /** Direct official Assessed Value override (PHP). */
  assessedValuePhp?: number;
  rptStatus?: RptPaymentStatus;
  delinquentYears?: number;
  businessName?: string;
  permitNo?: string;
  permitStatus?: PermitStatus;

  // ── Phase 2: Business & Site Intelligence ─────────────────────────────────
  businessCategory?: string;
  targetMonthlyRentPhp?: number;
  askingRentPerM2Php?: number;
  capexPhp?: number;
  fieldScore?: number; // 1..5
  tenantState?: 'open' | 'vacant' | 'closed';
  brokerContact?: string;

  // ── Phase 3: DRRM & Hazard Validation ─────────────────────────────────────
  eventName?: string;
  floodDepthCm?: number;
  floodDurationHrs?: number;
  drainageCause?: string;
  shelterCapacityPersons?: number;
  hasGenerator?: boolean;
  hasCleanWater?: boolean;
  hasPwdRamp?: boolean;
  hazardPriority?: 1 | 2 | 3;
  incidentType?: 'flood' | 'landslide' | 'fallen_pole' | 'bridge_out' | 'other';
  incidentStatus?: 'open' | 'responding' | 'cleared';

  // ── Phase 4: Water, Hydro, Energy & Infrastructure ────────────────────────
  reachId?: number;
  waterProjectType?: 'mini_hydro' | 'bulk_water' | 'impounding';
  projectStage?: 'screening' | 'pre_fs' | 'fs' | 'permitting' | 'construction' | 'operating';
  rowStatus?: 'clear' | 'negotiating' | 'blocked';
  estimatedMw?: number;
  estimatedMld?: number;
  projectBudgetPhp?: number;
  completionPct?: number;
  contractor?: string;
  fundingSource?: string;
  gaugeDate?: string;
  gaugeStageM?: number;
  measuredFlowM3s?: number;
  electrificationTech?: 'grid_ext' | 'micro_hydro' | 'solar_microgrid';
  verifiedHouseholds?: number;

  // ── Shared Field Audit Metadata ───────────────────────────────────────────
  inspectorName?: string;
  inspectedAt?: string;
  notes?: string;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: 'create' | 'update' | 'verify' | 'flag' | 'delete' | 'revert' | 'import';
  summary: string;
}

export interface RecordEnvelope<T = BuildingAssessmentPayload> {
  id: string;
  place: string;
  barangay?: string;
  track: RecordTrack;
  entityType: EntityType;
  /** GERS building ID when overlaying a baseline building; null for standalone pins. */
  targetId?: string | null;
  op: RecordOp;
  status: VerificationStatus;
  /** [lng, lat] for map marker rendering & fly-to. */
  coords?: [number, number];
  /** Optional closed [lng, lat] polygon ring for 3D fill-extrusion rendering. */
  footprint?: [number, number][];
  payload: T;
  /** Baseline snapshot captured at edit time so diffs & revert always work. */
  baselineSnapshot?: Partial<T>;
  audit: AuditEntry[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface RptRateConfig {
  basicRate: number;
  sefRate: number;
  assessmentLevels: {
    residential: number;
    commercial: number;
    industrial: number;
    agricultural: number;
  };
}

export const DEFAULT_RPT_CONFIG: RptRateConfig = {
  basicRate: 0.02,
  sefRate: 0.01,
  assessmentLevels: {
    residential: 0.2,
    commercial: 0.5,
    industrial: 0.5,
    agricultural: 0.4,
  },
};

export interface FieldDiff {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface RecordExportBundle {
  schema: 'open-buildings-records/v1';
  exportedAt: string;
  place: string;
  records: RecordEnvelope[];
}
