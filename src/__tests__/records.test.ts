import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../records/repository';
import {
  computeAnnualRpt,
  resolveBuildingAssessment,
  summarizeGovernanceRecords,
} from '../records/rptCalculator';
import { ringAreaM2, splitPolygonByLine, type LngLat } from '../records/buildingGeometry';
import {
  addDrawVertex,
  addSplitPoint,
  beginEditBuilding,
  beginSplitBuilding,
  bulkImportRecords,
  commitDrawnBuilding,
  commitEditedBuilding,
  commitSplitBuilding,
  createCustomBuilding,
  createTrackRecord,
  exportRecordsAsCsv,
  exportRecordsAsGeoJson,
  exportRecordsAsJson,
  getHiddenBaselineBuildingIds,
  getRecordsState,
  loadRecordsForPlace,
  moveDrawVertex,
  quickDeleteBuilding,
  revertRecord,
  setBuildingDrawTool,
  setDraftBuildingStyle,
  setRecordRepository,
  updateCustomBuilding,
  upsertBuildingOverlay,
} from '../records/store';
import {
  summarizeBusinessRecords,
  summarizeDrrmRecords,
  summarizeInfraRecords,
} from '../records/trackCalculators';
import { DEFAULT_RPT_CONFIG } from '../records/types';

describe('Governance CRUD & RA 7160 RPT Engine', () => {
  beforeEach(async () => {
    setRecordRepository(new MemoryRepository());
    await loadRecordsForPlace('bacolod');
  });

  it('computes Philippine RA 7160 RPT correctly for residential vs commercial', () => {
    const res = computeAnnualRpt(
      { bclass: 'residential', floors: 1, footprintM2: 100, lotAreaM2: 200, smvPerM2: 5000 },
      DEFAULT_RPT_CONFIG
    );
    // Land FMV = 200 * 5000 = 1,000,000; Structure = 100 * 1 * 22,000 = 2,200,000; Total = 3,200,000
    // Residential AL = 20% => AV = 640,000; RPT (2% + 1% SEF = 3%) => 19,200/yr
    expect(res.totalFmvPhp).toBe(3_200_000);
    expect(res.assessedValuePhp).toBe(640_000);
    expect(res.annualRptPhp).toBeCloseTo(19_200, 2);

    const com = computeAnnualRpt(
      { bclass: 'commercial', floors: 2, footprintM2: 100, lotAreaM2: 200, smvPerM2: 5000 },
      DEFAULT_RPT_CONFIG
    );
    // Land = 1,000,000; Structure = 100 * 2 * 34,000 = 6,800,000; Total = 7,800,000
    // Commercial AL = 50% => AV = 3,900,000; RPT 3% => 117,000/yr
    expect(com.assessedValuePhp).toBe(3_900_000);
    expect(com.annualRptPhp).toBeCloseTo(117_000, 2);

    const exempt = computeAnnualRpt(
      { bclass: 'commercial', floors: 1, footprintM2: 100, smvPerM2: 5000, exempt: true },
      DEFAULT_RPT_CONFIG
    );
    expect(exempt.annualRptPhp).toBe(0);
  });

  it('creates, updates, diffs, and reverts a non-destructive building overlay', async () => {
    const rec = await upsertBuildingOverlay({
      place: 'bacolod',
      targetId: 'gers-001',
      barangay: 'Mandalagan',
      coords: [122.95, 10.69],
      baselineSnapshot: {
        actualClass: 'residential',
        actualFloors: 1,
        footprintM2: 100,
        smvPerM2: 4000,
      },
      payload: {
        actualClass: 'commercial',
        actualFloors: 2,
        tdn: '09-0014-0001',
        ownerName: 'Negros Trading Corp',
        rptStatus: 'delinquent',
        delinquentYears: 3,
        businessName: 'Negros Hardware',
        permitStatus: 'unpermitted',
      },
      status: 'verified',
      actor: 'Assessor Cruz',
    });

    expect(rec.version).toBe(1);
    expect(rec.audit).toHaveLength(1);
    expect(getRecordsState().byTargetId['gers-001']?.id).toBe(rec.id);

    const resolved = resolveBuildingAssessment(
      { bclass: 'residential', floors: 1, footprintM2: 100, zonalPerM2: 4000 },
      rec
    );
    expect(resolved.badge).toBe('Verified');
    expect(resolved.annualRptDeltaPhp).toBeGreaterThan(50_000);
    expect(resolved.diffs.some((d) => d.field === 'actualClass')).toBe(true);
    expect(resolved.diffs.some((d) => d.field === 'actualFloors')).toBe(true);

    // Update same overlay => version increments, baselineSnapshot preserved
    const updated = await upsertBuildingOverlay({
      place: 'bacolod',
      targetId: 'gers-001',
      payload: { ...rec.payload, rptStatus: 'current', delinquentYears: undefined },
      status: 'verified',
    });
    expect(updated.version).toBe(2);
    expect(updated.audit).toHaveLength(2);
    expect(updated.baselineSnapshot?.actualClass).toBe('residential');

    // Revert restores baseline
    await revertRecord(updated.id);
    expect(getRecordsState().byTargetId['gers-001']).toBeUndefined();
    expect(getRecordsState().records).toHaveLength(0);
  });

  it('creates custom buildings, summarizes KPIs, and round-trips JSON/GeoJSON/CSV exports', async () => {
    const created = await createCustomBuilding({
      place: 'bacolod',
      barangay: 'Villamonte',
      coords: [122.96, 10.67],
      payload: {
        label: 'New Arcade',
        actualClass: 'commercial',
        actualFloors: 2,
        footprintM2: 150,
        smvPerM2: 8000,
        tdn: '09-0022-9999',
        ownerName: 'Villamonte Realty',
        rptStatus: 'delinquent',
        delinquentYears: 2,
        permitStatus: 'unpermitted',
      },
      status: 'verified',
    });

    expect(created.entityType).toBe('custom_building');
    await updateCustomBuilding(created.id, { ...created.payload, notes: 'Inspected on site' }, 'verified');

    const summary = summarizeGovernanceRecords(getRecordsState().records);
    expect(summary.totalRecords).toBe(1);
    expect(summary.verifiedCount).toBe(1);
    expect(summary.createdCount).toBe(1);
    expect(summary.delinquentCount).toBe(1);
    expect(summary.unpermittedCommercialCount).toBe(1);
    expect(summary.delinquentArrearsPhp).toBeGreaterThan(0);
    expect(summary.byBarangay[0]?.barangay).toBe('Villamonte');

    // Export formats
    const jsonText = exportRecordsAsJson();
    const geoJson = JSON.parse(exportRecordsAsGeoJson());
    const csvText = exportRecordsAsCsv();
    expect(geoJson.type).toBe('FeatureCollection');
    expect(geoJson.features).toHaveLength(1);
    expect(csvText).toContain('09-0022-9999');
    expect(csvText).toContain('Villamonte Realty');

    // Clear repository and re-import JSON backup
    setRecordRepository(new MemoryRepository());
    await loadRecordsForPlace('bacolod');
    expect(getRecordsState().records).toHaveLength(0);

    const res = await bulkImportRecords(jsonText);
    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(0);
    expect(getRecordsState().records).toHaveLength(1);
    expect(getRecordsState().records[0]?.payload.tdn).toBe('09-0022-9999');
  });

  it('tracks Business, DRRM, and Water/Infra CRUD records and isolates KPI summaries per track', async () => {
    await createTrackRecord({
      place: 'bacolod',
      barangay: 'Lacson',
      track: 'business',
      entityType: 'site_shortlist',
      coords: [122.955, 10.68],
      payload: {
        label: 'Lacson Corner Lot',
        businessCategory: 'Clinic',
        fieldScore: 5,
        askingRentPerM2Php: 750,
        capexPhp: 3_000_000,
      },
    });
    await createTrackRecord({
      place: 'bacolod',
      barangay: 'Banago',
      track: 'drrm',
      entityType: 'evacuation_center',
      coords: [122.948, 10.7],
      payload: {
        label: 'Banago Elem School',
        shelterCapacityPersons: 450,
        hasGenerator: true,
        hasCleanWater: true,
      },
    });
    await createTrackRecord({
      place: 'bacolod',
      barangay: 'Banago',
      track: 'drrm',
      entityType: 'hazard_observation',
      coords: [122.947, 10.699],
      payload: {
        label: 'Purok 3 Flooding',
        eventName: 'Habagat 2025',
        floodDepthCm: 85,
      },
    });
    await createTrackRecord({
      place: 'bacolod',
      barangay: 'Alangilan',
      track: 'infrastructure',
      entityType: 'water_project_record',
      coords: [123.02, 10.65],
      payload: {
        label: 'Upper Alangilan Mini-Hydro',
        waterProjectType: 'mini_hydro',
        projectStage: 'fs',
        rowStatus: 'clear',
        estimatedMw: 1.6,
        estimatedMld: 10,
        projectBudgetPhp: 180_000_000,
      },
    });
    await createTrackRecord({
      place: 'bacolod',
      track: 'infrastructure',
      entityType: 'stream_gauge_reading',
      coords: [123.03, 10.64],
      payload: {
        label: 'Maragandang Weir Spot Gauge',
        reachId: 670,
        gaugeStageM: 1.15,
        measuredFlowM3s: 0.493,
      },
    });

    const all = getRecordsState().records;
    expect(all).toHaveLength(5);
    expect(summarizeGovernanceRecords(all).totalRecords).toBe(0);

    const biz = summarizeBusinessRecords(all);
    expect(biz.shortlistCount).toBe(1);
    expect(biz.avgFieldScore).toBe(5);
    expect(biz.totalPlannedCapexPhp).toBe(3_000_000);

    const drrm = summarizeDrrmRecords(all);
    expect(drrm.evacuationCenters).toBe(1);
    expect(drrm.totalShelterCapacity).toBe(450);
    expect(drrm.maxFloodDepthCm).toBe(85);

    const infra = summarizeInfraRecords(all);
    expect(infra.waterProjects).toBe(1);
    expect(infra.pipelineMw).toBeCloseTo(1.6, 2);
    expect(infra.gaugeReadings).toBe(1);
    expect(infra.totalBudgetPhp).toBe(180_000_000);
  });

  it('draws, edits, splits, and deletes 3D building footprints accurately', async () => {
    // 1. Polygon split area conservation (~20 m x 10 m rectangle)
    const rect: LngLat[] = [
      [122.9500, 10.6700],
      [122.9502, 10.6700],
      [122.9502, 10.6701],
      [122.9500, 10.6701],
    ];
    const totalArea = ringAreaM2(rect);
    expect(totalArea).toBeGreaterThan(200);

    const split = splitPolygonByLine(rect, [122.9501, 10.6699], [122.9501, 10.6702]);
    expect(split).not.toBeNull();
    const [partA, partB] = split!;
    expect(ringAreaM2(partA) + ringAreaM2(partB)).toBeCloseTo(totalArea, 0);

    // 2. Draw a new 3D building
    setBuildingDrawTool('draw');
    setDraftBuildingStyle({ draftClass: 'commercial', draftFloors: 3 });
    for (const pt of rect) addDrawVertex(pt);
    const drawn = await commitDrawnBuilding('Mandalagan');
    expect(drawn).not.toBeNull();
    expect(drawn!.footprint?.length).toBe(5); // closed ring
    expect(drawn!.payload.actualFloors).toBe(3);
    expect(drawn!.payload.actualHeightM).toBeCloseTo(9.6, 1);

    // 3. Edit its shape by moving a corner
    beginEditBuilding({
      recordId: drawn!.id,
      ring: drawn!.footprint!,
      bclass: 'commercial',
      floors: 3,
      heightM: 9.6,
    });
    moveDrawVertex(1, [122.9503, 10.6700]);
    const edited = await commitEditedBuilding();
    expect(edited).not.toBeNull();
    expect(edited!.payload.footprintM2!).toBeGreaterThan(drawn!.payload.footprintM2!);

    // 4. Split a baseline 3D building => hides baseline & creates 2 new extruded units
    beginSplitBuilding({
      baselineId: 'gers-split-1',
      ring: rect,
      bclass: 'residential',
      floors: 2,
      barangay: 'Villamonte',
    });
    addSplitPoint([122.9501, 10.6699]);
    const valid = addSplitPoint([122.9501, 10.6702]);
    expect(valid).toBe(true);
    const parts = await commitSplitBuilding();
    expect(parts).not.toBeNull();
    expect(parts![0].footprint?.length).toBeGreaterThanOrEqual(4);
    expect(parts![1].footprint?.length).toBeGreaterThanOrEqual(4);
    expect(getHiddenBaselineBuildingIds()).toContain('gers-split-1');

    // 5. Quick-delete another baseline building => adds to hidden baseline IDs
    await quickDeleteBuilding({
      baselineId: 'gers-del-1',
      coords: [122.951, 10.671],
      barangay: 'Villamonte',
    });
    expect(getHiddenBaselineBuildingIds()).toContain('gers-del-1');
  });
});
