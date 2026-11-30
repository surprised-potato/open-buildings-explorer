/**
 * Philippine Real Property Tax (RA 7160) & non-destructive overlay resolver.
 *
 * Computes Fair Market Value (FMV), Assessed Value (AV), Annual Basic RPT +
 * SEF, and Baseline-vs-Encoded diffs so assessors immediately see the revenue
 * impact of field verifications, reclassifications, and SMV overrides.
 */
import { landUseGroup } from '../utils/buildingZonal';
import {
  DEFAULT_RPT_CONFIG,
  type BuildingAssessmentPayload,
  type FieldDiff,
  type RecordEnvelope,
  type RptRateConfig,
} from './types';

export interface BaselineBuildingInput {
  /** The building's name before any edit (only used as a hint in forms). */
  name?: string | null;
  bclass?: string | null;
  floors?: number | null;
  heightM?: number | null;
  footprintM2?: number | null;
  zonalPerM2?: number | null;
  /** Replacement cost per m² of floor area (PHP/m²). */
  costPerM2?: number | null;
  /** Lot coverage ratio (footprint / lot area). */
  coverage?: number | null;
}

export interface RptEstimate {
  landUse: 'residential' | 'commercial' | 'industrial' | 'agricultural';
  lotAreaM2: number;
  landFmvPhp: number;
  structureFmvPhp: number;
  totalFmvPhp: number;
  assessmentLevel: number;
  assessedValuePhp: number;
  basicRptPhp: number;
  sefPhp: number;
  annualRptPhp: number;
}

const DEFAULT_COVERAGE = { residential: 0.5, commercial: 0.7, industrial: 0.6, agricultural: 0.2 } as const;
const DEFAULT_COST_M2 = { residential: 22_000, commercial: 34_000, industrial: 24_000, agricultural: 12_000 } as const;

export function classifyRptLandUse(
  bclass: string | null | undefined
): 'residential' | 'commercial' | 'industrial' | 'agricultural' {
  const c = (bclass ?? '').toLowerCase();
  if (c === 'agricultural' || c === 'farm' || c === 'barn' || c === 'greenhouse') {
    return 'agricultural';
  }
  return landUseGroup(c);
}

export function computeAnnualRpt(
  params: {
    bclass?: string | null;
    floors?: number | null;
    footprintM2?: number | null;
    lotAreaM2?: number | null;
    smvPerM2?: number | null;
    assessedValueOverridePhp?: number | null;
    exempt?: boolean;
    demolished?: boolean;
  },
  config: RptRateConfig = DEFAULT_RPT_CONFIG
): RptEstimate {
  const landUse = classifyRptLandUse(params.bclass);
  const assessmentLevel = config.assessmentLevels[landUse];

  if (params.demolished) {
    // Demolished structure still has land value if lot/SMV known, zero structure value.
    const lotAreaM2 = Math.max(0, params.lotAreaM2 ?? 0);
    const landFmvPhp = lotAreaM2 * Math.max(0, params.smvPerM2 ?? 0);
    const assessedValuePhp =
      params.assessedValueOverridePhp != null && params.assessedValueOverridePhp >= 0
        ? params.assessedValueOverridePhp
        : landFmvPhp * assessmentLevel;
    const basicRptPhp = params.exempt ? 0 : assessedValuePhp * config.basicRate;
    const sefPhp = params.exempt ? 0 : assessedValuePhp * config.sefRate;
    return {
      landUse,
      lotAreaM2,
      landFmvPhp,
      structureFmvPhp: 0,
      totalFmvPhp: landFmvPhp,
      assessmentLevel,
      assessedValuePhp,
      basicRptPhp,
      sefPhp,
      annualRptPhp: basicRptPhp + sefPhp,
    };
  }

  const footprint = Math.max(0, params.footprintM2 ?? 0);
  const floors = Math.max(1, Math.round(params.floors ?? 1));
  const lotAreaM2 =
    params.lotAreaM2 != null && params.lotAreaM2 > 0
      ? params.lotAreaM2
      : footprint > 0
        ? footprint / DEFAULT_COVERAGE[landUse]
        : 0;
  const smv = Math.max(0, params.smvPerM2 ?? 0);
  const landFmvPhp = lotAreaM2 * smv;
  const structureFmvPhp = footprint * floors * DEFAULT_COST_M2[landUse];
  const totalFmvPhp = landFmvPhp + structureFmvPhp;

  const assessedValuePhp =
    params.assessedValueOverridePhp != null && params.assessedValueOverridePhp >= 0
      ? params.assessedValueOverridePhp
      : totalFmvPhp * assessmentLevel;

  const basicRptPhp = params.exempt ? 0 : assessedValuePhp * config.basicRate;
  const sefPhp = params.exempt ? 0 : assessedValuePhp * config.sefRate;

  return {
    landUse,
    lotAreaM2,
    landFmvPhp,
    structureFmvPhp,
    totalFmvPhp,
    assessmentLevel,
    assessedValuePhp,
    basicRptPhp,
    sefPhp,
    annualRptPhp: basicRptPhp + sefPhp,
  };
}

export type OverlayBadge = 'Modelled' | 'Verified' | 'Draft' | 'Flagged' | 'Demolished' | 'New';

export interface ResolvedBuildingAssessment {
  badge: OverlayBadge;
  effective: {
    bclass: string;
    floors: number;
    heightM: number;
    footprintM2: number;
    lotAreaM2: number;
    smvPerM2: number;
  };
  baselineRpt: RptEstimate;
  encodedRpt: RptEstimate;
  annualRptDeltaPhp: number;
  diffs: FieldDiff[];
}

export function resolveBuildingAssessment(
  baseline: BaselineBuildingInput,
  overlay: RecordEnvelope | null | undefined,
  config: RptRateConfig = DEFAULT_RPT_CONFIG
): ResolvedBuildingAssessment {
  const baseClass = (baseline.bclass ?? 'unknown').toLowerCase();
  const baseFloors = Math.max(1, Math.round(baseline.floors ?? (baseline.heightM ? baseline.heightM / 3.2 : 1)));
  const baseHeight = baseline.heightM ?? baseFloors * 3.2;
  const baseFootprint = baseline.footprintM2 ?? 0;
  const baseSmv = baseline.zonalPerM2 ?? 0;
  const baseLandUse = classifyRptLandUse(baseClass);
  const baseLot = baseFootprint > 0 ? baseFootprint / DEFAULT_COVERAGE[baseLandUse] : 0;

  const baselineRpt = computeAnnualRpt(
    {
      bclass: baseClass,
      floors: baseFloors,
      footprintM2: baseFootprint,
      lotAreaM2: baseLot,
      smvPerM2: baseSmv,
    },
    config
  );

  if (!overlay) {
    return {
      badge: 'Modelled',
      effective: {
        bclass: baseClass,
        floors: baseFloors,
        heightM: baseHeight,
        footprintM2: baseFootprint,
        lotAreaM2: baseLot,
        smvPerM2: baseSmv,
      },
      baselineRpt,
      encodedRpt: baselineRpt,
      annualRptDeltaPhp: 0,
      diffs: [],
    };
  }

  const p = overlay.payload;
  const demolished = overlay.op === 'delete' || p.occupancyStatus === 'demolished';
  const effClass = (p.actualClass ?? baseClass).toLowerCase();
  const effFloors = p.actualFloors ?? baseFloors;
  const effHeight = p.actualHeightM ?? (p.actualFloors ? p.actualFloors * 3.2 : baseHeight);
  const effFootprint = p.footprintM2 ?? baseFootprint;
  const effSmv = p.smvPerM2 ?? baseSmv;
  const effLot = p.lotAreaM2 ?? (effFootprint > 0 ? effFootprint / DEFAULT_COVERAGE[classifyRptLandUse(effClass)] : baseLot);

  const encodedRpt = computeAnnualRpt(
    {
      bclass: effClass,
      floors: effFloors,
      footprintM2: effFootprint,
      lotAreaM2: effLot,
      smvPerM2: effSmv,
      assessedValueOverridePhp: p.assessedValuePhp,
      exempt: p.rptStatus === 'exempt',
      demolished,
    },
    config
  );

  const diffs: FieldDiff[] = [];
  if (p.actualClass && p.actualClass.toLowerCase() !== baseClass) {
    diffs.push({ field: 'actualClass', label: 'Class', before: baseClass, after: p.actualClass.toLowerCase() });
  }
  if (p.actualFloors != null && p.actualFloors !== baseFloors) {
    diffs.push({ field: 'actualFloors', label: 'Floors', before: String(baseFloors), after: String(p.actualFloors) });
  }
  if (p.smvPerM2 != null && Math.round(p.smvPerM2) !== Math.round(baseSmv)) {
    diffs.push({
      field: 'smvPerM2',
      label: 'SMV / Zonal',
      before: `₱${Math.round(baseSmv).toLocaleString()}/m²`,
      after: `₱${Math.round(p.smvPerM2).toLocaleString()}/m²`,
    });
  }
  if (p.lotAreaM2 != null && Math.round(p.lotAreaM2) !== Math.round(baseLot)) {
    diffs.push({
      field: 'lotAreaM2',
      label: 'Lot area',
      before: `${Math.round(baseLot).toLocaleString()} m²`,
      after: `${Math.round(p.lotAreaM2).toLocaleString()} m²`,
    });
  }
  if (p.assessedValuePhp != null) {
    diffs.push({
      field: 'assessedValuePhp',
      label: 'Assessed value',
      before: `₱${Math.round(baselineRpt.assessedValuePhp).toLocaleString()}`,
      after: `₱${Math.round(p.assessedValuePhp).toLocaleString()}`,
    });
  }
  if (demolished) {
    diffs.push({ field: 'occupancyStatus', label: 'Structure', before: 'Active', after: 'Demolished' });
  }

  let badge: OverlayBadge = 'Draft';
  if (demolished) badge = 'Demolished';
  else if (overlay.op === 'create' && overlay.status !== 'verified') badge = 'New';
  else if (overlay.status === 'verified') badge = 'Verified';
  else if (overlay.status === 'flagged') badge = 'Flagged';

  return {
    badge,
    effective: {
      bclass: effClass,
      floors: effFloors,
      heightM: effHeight,
      footprintM2: effFootprint,
      lotAreaM2: effLot,
      smvPerM2: effSmv,
    },
    baselineRpt,
    encodedRpt,
    annualRptDeltaPhp: encodedRpt.annualRptPhp - baselineRpt.annualRptPhp,
    diffs,
  };
}

export interface GovernanceSummary {
  totalRecords: number;
  verifiedCount: number;
  draftCount: number;
  flaggedCount: number;
  createdCount: number;
  demolishedCount: number;
  delinquentCount: number;
  unregisteredCount: number;
  unpermittedCommercialCount: number;
  expiredPermitCount: number;
  encodedAssessedValuePhp: number;
  encodedAnnualRptPhp: number;
  identifiedRptUpliftPhp: number;
  delinquentArrearsPhp: number;
  byBarangay: Array<{
    barangay: string;
    total: number;
    verified: number;
    delinquent: number;
    unpermitted: number;
    rptUpliftPhp: number;
  }>;
}

export function summarizeGovernanceRecords(
  records: RecordEnvelope[],
  config: RptRateConfig = DEFAULT_RPT_CONFIG
): GovernanceSummary {
  let verifiedCount = 0;
  let draftCount = 0;
  let flaggedCount = 0;
  let createdCount = 0;
  let demolishedCount = 0;
  let delinquentCount = 0;
  let unregisteredCount = 0;
  let unpermittedCommercialCount = 0;
  let expiredPermitCount = 0;
  let encodedAssessedValuePhp = 0;
  let encodedAnnualRptPhp = 0;
  let identifiedRptUpliftPhp = 0;
  let delinquentArrearsPhp = 0;

  const brgyMap = new Map<
    string,
    { barangay: string; total: number; verified: number; delinquent: number; unpermitted: number; rptUpliftPhp: number }
  >();

  const govRecords = records.filter((r) => r.track === 'governance');
  for (const r of govRecords) {
    const p: BuildingAssessmentPayload = r.payload;
    const base = r.baselineSnapshot ?? {};
    const resolved = resolveBuildingAssessment(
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

    if (r.status === 'verified') verifiedCount += 1;
    else if (r.status === 'flagged') flaggedCount += 1;
    else draftCount += 1;

    if (r.op === 'create') createdCount += 1;
    if (r.op === 'delete' || p.occupancyStatus === 'demolished') demolishedCount += 1;
    if (p.rptStatus === 'delinquent') {
      delinquentCount += 1;
      delinquentArrearsPhp += resolved.encodedRpt.annualRptPhp * Math.max(1, p.delinquentYears ?? 1);
    }
    if (p.rptStatus === 'unregistered') unregisteredCount += 1;
    if (p.permitStatus === 'unpermitted') unpermittedCommercialCount += 1;
    if (p.permitStatus === 'expired') expiredPermitCount += 1;

    encodedAssessedValuePhp += resolved.encodedRpt.assessedValuePhp;
    encodedAnnualRptPhp += resolved.encodedRpt.annualRptPhp;
    const uplift = r.op === 'create' ? resolved.encodedRpt.annualRptPhp : resolved.annualRptDeltaPhp;
    identifiedRptUpliftPhp += uplift;

    const brgy = r.barangay?.trim() || 'Unassigned';
    const b = brgyMap.get(brgy) ?? {
      barangay: brgy,
      total: 0,
      verified: 0,
      delinquent: 0,
      unpermitted: 0,
      rptUpliftPhp: 0,
    };
    b.total += 1;
    if (r.status === 'verified') b.verified += 1;
    if (p.rptStatus === 'delinquent') b.delinquent += 1;
    if (p.permitStatus === 'unpermitted') b.unpermitted += 1;
    b.rptUpliftPhp += uplift;
    brgyMap.set(brgy, b);
  }

  return {
    totalRecords: govRecords.length,
    verifiedCount,
    draftCount,
    flaggedCount,
    createdCount,
    demolishedCount,
    delinquentCount,
    unregisteredCount,
    unpermittedCommercialCount,
    expiredPermitCount,
    encodedAssessedValuePhp,
    encodedAnnualRptPhp,
    identifiedRptUpliftPhp,
    delinquentArrearsPhp,
    byBarangay: [...brgyMap.values()].sort((a, b) => b.total - a.total),
  };
}
