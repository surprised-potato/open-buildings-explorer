/**
 * Pure KPI calculators for Phases 2, 3, and 4 Question Tracks:
 *  - Business & Site Intelligence
 *  - DRRM & Hazard Field Validation
 *  - Water Resources, Mini-Hydro, Energy & Infrastructure Pipeline
 */
import type { RecordEnvelope } from './types';

export interface BusinessSummary {
  totalRecords: number;
  shortlistCount: number;
  tenantCount: number;
  openTenants: number;
  vacantListings: number;
  avgFieldScore: number | null;
  avgAskingRentPerM2: number | null;
  totalPlannedCapexPhp: number;
}

export function summarizeBusinessRecords(records: RecordEnvelope[]): BusinessSummary {
  const biz = records.filter((r) => r.track === 'business');
  let shortlistCount = 0;
  let tenantCount = 0;
  let openTenants = 0;
  let vacantListings = 0;
  let scoreSum = 0;
  let scoreN = 0;
  let rentSum = 0;
  let rentN = 0;
  let totalPlannedCapexPhp = 0;

  for (const r of biz) {
    const p = r.payload;
    if (r.entityType === 'site_shortlist') shortlistCount += 1;
    if (r.entityType === 'business_tenant') {
      tenantCount += 1;
      if (p.tenantState === 'open' || !p.tenantState) openTenants += 1;
    }
    if (r.entityType === 'commercial_listing' || p.tenantState === 'vacant') {
      vacantListings += 1;
    }
    if (typeof p.fieldScore === 'number' && p.fieldScore > 0) {
      scoreSum += p.fieldScore;
      scoreN += 1;
    }
    if (typeof p.askingRentPerM2Php === 'number' && p.askingRentPerM2Php > 0) {
      rentSum += p.askingRentPerM2Php;
      rentN += 1;
    }
    if (typeof p.capexPhp === 'number' && p.capexPhp > 0) {
      totalPlannedCapexPhp += p.capexPhp;
    }
  }

  return {
    totalRecords: biz.length,
    shortlistCount,
    tenantCount,
    openTenants,
    vacantListings,
    avgFieldScore: scoreN > 0 ? scoreSum / scoreN : null,
    avgAskingRentPerM2: rentN > 0 ? rentSum / rentN : null,
    totalPlannedCapexPhp,
  };
}

export interface DrrmSummary {
  totalRecords: number;
  hazardObservations: number;
  maxFloodDepthCm: number;
  evacuationCenters: number;
  totalShelterCapacity: number;
  sheltersWithBackupPower: number;
  openIncidents: number;
  highPriorityVulnerable: number;
}

export function summarizeDrrmRecords(records: RecordEnvelope[]): DrrmSummary {
  const drrm = records.filter((r) => r.track === 'drrm');
  let hazardObservations = 0;
  let maxFloodDepthCm = 0;
  let evacuationCenters = 0;
  let totalShelterCapacity = 0;
  let sheltersWithBackupPower = 0;
  let openIncidents = 0;
  let highPriorityVulnerable = 0;

  for (const r of drrm) {
    const p = r.payload;
    if (r.entityType === 'hazard_observation') {
      hazardObservations += 1;
      if (typeof p.floodDepthCm === 'number' && p.floodDepthCm > maxFloodDepthCm) {
        maxFloodDepthCm = p.floodDepthCm;
      }
    }
    if (r.entityType === 'evacuation_center') {
      evacuationCenters += 1;
      totalShelterCapacity += Math.max(0, p.shelterCapacityPersons ?? 0);
      if (p.hasGenerator) sheltersWithBackupPower += 1;
    }
    if (r.entityType === 'incident_report' && p.incidentStatus !== 'cleared') {
      openIncidents += 1;
    }
    if (r.entityType === 'vulnerability_flag' && p.hazardPriority === 1) {
      highPriorityVulnerable += 1;
    }
  }

  return {
    totalRecords: drrm.length,
    hazardObservations,
    maxFloodDepthCm,
    evacuationCenters,
    totalShelterCapacity,
    sheltersWithBackupPower,
    openIncidents,
    highPriorityVulnerable,
  };
}

export interface InfraSummary {
  totalRecords: number;
  waterProjects: number;
  pipelineMw: number;
  pipelineMld: number;
  gaugeReadings: number;
  electrificationSites: number;
  verifiedHouseholds: number;
  infraProjects: number;
  totalBudgetPhp: number;
  avgCompletionPct: number | null;
  blockedRowCount: number;
}

export function summarizeInfraRecords(records: RecordEnvelope[]): InfraSummary {
  const infra = records.filter((r) => r.track === 'infrastructure');
  let waterProjects = 0;
  let pipelineMw = 0;
  let pipelineMld = 0;
  let gaugeReadings = 0;
  let electrificationSites = 0;
  let verifiedHouseholds = 0;
  let infraProjects = 0;
  let totalBudgetPhp = 0;
  let compSum = 0;
  let compN = 0;
  let blockedRowCount = 0;

  for (const r of infra) {
    const p = r.payload;
    if (r.entityType === 'water_project_record') {
      waterProjects += 1;
      pipelineMw += Math.max(0, p.estimatedMw ?? 0);
      pipelineMld += Math.max(0, p.estimatedMld ?? 0);
      if (p.rowStatus === 'blocked') blockedRowCount += 1;
    }
    if (r.entityType === 'stream_gauge_reading') gaugeReadings += 1;
    if (r.entityType === 'electrification_site') {
      electrificationSites += 1;
      verifiedHouseholds += Math.max(0, p.verifiedHouseholds ?? 0);
    }
    if (r.entityType === 'infra_project') {
      infraProjects += 1;
      if (typeof p.completionPct === 'number') {
        compSum += p.completionPct;
        compN += 1;
      }
    }
    if (typeof p.projectBudgetPhp === 'number' && p.projectBudgetPhp > 0) {
      totalBudgetPhp += p.projectBudgetPhp;
    }
  }

  return {
    totalRecords: infra.length,
    waterProjects,
    pipelineMw,
    pipelineMld,
    gaugeReadings,
    electrificationSites,
    verifiedHouseholds,
    infraProjects,
    totalBudgetPhp,
    avgCompletionPct: compN > 0 ? compSum / compN : null,
    blockedRowCount,
  };
}
