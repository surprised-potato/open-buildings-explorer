import { describe, expect, it } from 'vitest';
import { designDamFromAxis } from '../watershed/damDesigner';
import { delineateUpstream } from '../watershed/delineate';
import { optimizeHydroLayout, selectTurbine, sizePenstock } from '../watershed/hydroLayout';
import {
  estimateBulkWaterEconomics,
  estimateDamEconomics,
  estimateHydroEconomics,
} from '../watershed/economics';
import type { ReachGraph, WatershedGrids } from '../watershed/types';

function makeSyntheticGraph(): ReachGraph {
  const rainMean = [120, 90, 70, 80, 180, 260, 310, 320, 290, 250, 200, 160];
  const rainDry = rainMean.map((v) => v * 0.65);
  const rainWet = rainMean.map((v) => v * 1.35);
  return {
    meta: {
      region: 'test',
      primary_dem: 'FABDEM',
      crosscheck_dem: 'GEDTM-30',
      rainfall: 'ERA5',
      landcover: 'WorldCover',
      threshold_km2: 2.5,
      reach_count: 2,
    },
    reaches: [
      {
        id: 1,
        dn: 2,
        basin: 10,
        ord: 1,
        name: 'Upper Creek',
        lgu: 'murcia',
        len_m: 1000,
        z0: 300,
        z1: 220,
        gz0: 301,
        gz1: 221,
        head_m: 80,
        head_diff_m: 0,
        slope_pct: 8,
        loc_km2: 12,
        tot_km2: 12,
        lc: [0.7, 0.2, 0.02],
        p_mean: rainMean,
        p_dry: rainDry,
        p_wet: rainWet,
        q_mon: rainMean.map(() => 0.8),
        q_mean: 0.8,
        q30: 1.1,
        q50: 0.8,
        q80: 0.4,
        q95: 0.25,
        start: [123.1, 10.6],
        end: [123.09, 10.6],
        mid: [123.095, 10.6],
      },
      {
        id: 2,
        dn: null,
        basin: 10,
        ord: 2,
        name: 'Main River',
        lgu: 'bago',
        len_m: 1500,
        z0: 220,
        z1: 140,
        gz0: 221,
        gz1: 142,
        head_m: 80,
        head_diff_m: 1,
        slope_pct: 5.3,
        loc_km2: 18,
        tot_km2: 30,
        lc: [0.3, 0.5, 0.1],
        p_mean: rainMean,
        p_dry: rainDry,
        p_wet: rainWet,
        q_mon: rainMean.map(() => 2.0),
        q_mean: 2.0,
        q30: 2.8,
        q50: 2.0,
        q80: 1.0,
        q95: 0.6,
        start: [123.09, 10.6],
        end: [123.07, 10.6],
        mid: [123.08, 10.6],
      },
    ],
  };
}

function makeSyntheticValleyGrids(): WatershedGrids {
  // 40x40 grid (~90m cells): N-S valley sloping upward toward the north (row 0 = high, row 39 = low)
  // with valley walls rising sharply to the west (col 0) and east (col 39)
  const w = 40;
  const h = 40;
  const fabdem = new Int16Array(w * h);
  const gedtm30 = new Int16Array(w * h);
  for (let r = 0; r < h; r += 1) {
    for (let c = 0; c < w; c += 1) {
      const distFromChannel = Math.abs(c - 20);
      const valleySlope = (h - 1 - r) * 0.6; // rises toward north (upstream)
      const wallHeight = distFromChannel * 6.5; // steep V-valley walls
      const z = 50 + valleySlope + wallHeight;
      fabdem[r * w + c] = Math.round(z * 10);
      gedtm30[r * w + c] = Math.round((z + 1.5) * 10);
    }
  }
  return {
    meta: {
      width: w,
      height: h,
      bbox: [123.0, 10.5, 123.036, 10.536],
      scale: 0.1,
      nodata: -32768,
      cell_m: 90,
      fabdem_file: 'fab.bin',
      gedtm30_file: 'ged.bin',
    },
    fabdem,
    gedtm30,
  };
}

describe('watershed delineation & what-if scenarios', () => {
  it('accumulates upstream drainage area and responds to El Niño and reforestation', () => {
    const graph = makeSyntheticGraph();
    const normal = delineateUpstream(graph, 2, { climate: 'normal', eflowPct: 20, forestDeltaPct: 0 })!;
    const dry = delineateUpstream(graph, 2, { climate: 'elnino', eflowPct: 20, forestDeltaPct: 0 })!;
    const reforest = delineateUpstream(graph, 2, { climate: 'normal', eflowPct: 20, forestDeltaPct: 25 })!;

    expect(normal.upstreamIds).toEqual([2, 1]);
    expect(normal.totalAreaKm2).toBeCloseTo(30, 1);
    expect(normal.q50).toBeGreaterThan(normal.q80);
    expect(normal.q80).toBeGreaterThan(normal.q95);
    expect(dry.qMean).toBeLessThan(normal.qMean);
    expect(dry.bulkWater.dependableMld).toBeLessThan(normal.bulkWater.dependableMld);
    expect(reforest.landCover.tree).toBeGreaterThan(normal.landCover.tree);
    expect(normal.hydro.designKw).toBeGreaterThan(0);
    expect(normal.hydro.lcoePhp).toBeGreaterThan(0);
  });
});

describe('interactive dam-axis polyline designer', () => {
  it('samples a valley cross-section, suggests crest & fill, and flood-fills upstream storage', () => {
    const grids = makeSyntheticValleyGrids();
    // Draw dam axis E-W across the valley at lat=10.518 (row ~20)
    const axis: [number, number][] = [
      [123.008, 10.518],
      [123.028, 10.518],
    ];
    const design = designDamFromAxis(grids, axis)!;
    expect(design).not.toBeNull();
    expect(design.profile.length).toBeGreaterThan(10);
    expect(design.leftAbutmentM).toBeGreaterThan(design.thalwegElevM + 20);
    expect(design.rightAbutmentM).toBeGreaterThan(design.thalwegElevM + 20);
    expect(design.fillVolumeM3).toBeGreaterThan(0);
    expect(design.storageMcm).toBeGreaterThan(0);
    expect(design.storageFillRatio).toBeGreaterThan(0);
    expect(design.crossDemDeltaM).toBeCloseTo(1.5, 1);
    expect(design.reservoirGeoJson.features.length).toBe(1);

    // Raising dam height increases storage volume
    const taller = designDamFromAxis(grids, axis, { overrideHeightM: design.damHeightM + 8 })!;
    expect(taller.storageMcm).toBeGreaterThan(design.storageMcm);
  });
});

describe('water project screening economics', () => {
  it('handles zero inputs safely and produces realistic PHP ranges', () => {
    expect(estimateHydroEconomics(0, 0)).toEqual({ capexMPhp: 0, lcoePhp: 0 });
    expect(estimateBulkWaterEconomics(0)).toEqual({ capexMPhp: 0, unitCostPhp: 0 });
    expect(estimateDamEconomics(0, 0, 'earthfill')).toEqual({ capexMPhp: 0, costPerM3Php: 0 });

    const h = estimateHydroEconomics(500, 2.4, 2.5);
    expect(h.capexMPhp).toBeGreaterThan(50);
    expect(h.lcoePhp).toBeGreaterThan(2);

    const grav = estimateBulkWaterEconomics(15, 4, true);
    const pump = estimateBulkWaterEconomics(15, 4, false);
    expect(pump.unitCostPhp).toBeGreaterThan(grav.unitCostPhp);
  });
});

describe('run-of-river hydro layout optimizer', () => {
  it('selects appropriate turbine class and sizes penstock hydraulics', () => {
    expect(selectTurbine(213.7, 0.67)).toBe('Pelton');
    expect(selectTurbine(80, 3.0)).toBe('Francis');
    expect(selectTurbine(20, 4.0)).toBe('Kaplan');
    expect(selectTurbine(25, 0.5)).toBe('Crossflow');

    const pen = sizePenstock(0.67, 225, 650);
    expect(pen.diameterM).toBeGreaterThanOrEqual(0.5);
    expect(pen.frictionLossM).toBeGreaterThan(0);
    expect(pen.frictionLossM).toBeLessThan(30);
    expect(pen.thicknessMm).toBeGreaterThanOrEqual(6);
    expect(pen.steelTons).toBeGreaterThan(10);
  });

  it('routes a contour-following headrace, forebay, penstock, and powerhouse on a valley grid', () => {
    // 50x50 sloped valley: north (row 0) is high (~350m), south (row 49) is low (~50m)
    const w = 50;
    const h = 50;
    const fabdem = new Int16Array(w * h);
    const gedtm30 = new Int16Array(w * h);
    for (let r = 0; r < h; r += 1) {
      for (let c = 0; c < w; c += 1) {
        const valleySlope = (h - 1 - r) * 6.0;
        const wall = Math.abs(c - 25) * 4.5;
        const z = 50 + valleySlope + wall;
        fabdem[r * w + c] = Math.round(z * 10);
        gedtm30[r * w + c] = Math.round((z + 2.0) * 10);
      }
    }
    const grids: WatershedGrids = {
      meta: {
        width: w,
        height: h,
        bbox: [123.0, 10.45, 123.045, 10.495],
        scale: 0.1,
        nodata: -32768,
        cell_m: 90,
        fabdem_file: 'fab.bin',
        gedtm30_file: 'ged.bin',
      },
      fabdem,
      gedtm30,
    };
    const weir: [number, number] = [123.0225, 10.488];
    const ph: [number, number] = [123.0225, 10.460];
    const layout = optimizeHydroLayout(grids, weir, ph, 0.67, 0.28, { gridKm: 0.6 })!;
    expect(layout).not.toBeNull();
    expect(layout.grossHeadM).toBeGreaterThan(100);
    expect(layout.netHeadM).toBeLessThan(layout.grossHeadM);
    expect(layout.headracePath.length).toBeGreaterThanOrEqual(2);
    expect(layout.penstockPath.length).toBe(2);
    expect(layout.turbineType).toBe('Pelton');
    expect(layout.designKw).toBeGreaterThan(500);
    expect(layout.lcoePhp).toBeGreaterThan(1);
    expect(layout.profile.length).toBeGreaterThan(8);
  });
});
