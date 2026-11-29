import { estimateBulkWaterEconomics, estimateHydroEconomics } from './economics';
import type { DelineationResult, ReachGraph, ReachRecord, WhatIfParams } from './types';

const DAYS_IN_MONTH = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const G = 9.81;
const ETA_HYDRO = 0.76; // Matches Maragandang 2 FS overall turbine-generator efficiency
const LPCD = 150;
const REF_ALPHA_BF = 0.576; // Forested volcanic upland reference (Maragandang / Imbang DPWH gauge)

export interface ReachGraphIndex {
  byId: Map<number, ReachRecord>;
  upstream: Map<number, number[]>;
}

const indexCache = new WeakMap<ReachGraph, ReachGraphIndex>();

export function getGraphIndex(graph: ReachGraph): ReachGraphIndex {
  let idx = indexCache.get(graph);
  if (idx) return idx;
  const byId = new Map<number, ReachRecord>();
  const upstream = new Map<number, number[]>();
  for (const r of graph.reaches) {
    byId.set(r.id, r);
  }
  for (const r of graph.reaches) {
    if (r.dn !== null && byId.has(r.dn)) {
      const list = upstream.get(r.dn);
      if (list) list.push(r.id);
      else upstream.set(r.dn, [r.id]);
    }
  }
  idx = { byId, upstream };
  indexCache.set(graph, idx);
  return idx;
}

function runoffAndBaseflow(tree: number, crop: number, built: number): [number, number] {
  const other = Math.max(0, 1 - tree - crop - built);
  const c = Math.max(0.28, Math.min(0.72, 0.414 * tree + 0.38 * crop + 0.62 * built + 0.395 * other));
  const alpha = Math.max(0.12, Math.min(0.58, 0.22 + 0.36 * tree - 0.14 * built));
  return [c, alpha];
}

export function delineateUpstream(
  graph: ReachGraph,
  reachId: number,
  params: WhatIfParams = { climate: 'normal', eflowPct: 20, forestDeltaPct: 0 }
): DelineationResult | null {
  const { byId, upstream } = getGraphIndex(graph);
  const root = byId.get(reachId);
  if (!root) return null;

  // Traverse upstream reaches via BFS
  const visited = new Set<number>([reachId]);
  const queue: number[] = [reachId];
  const upstreamIds: number[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    upstreamIds.push(cur);
    const ups = upstream.get(cur);
    if (!ups) continue;
    for (const u of ups) {
      if (!visited.has(u)) {
        visited.add(u);
        queue.push(u);
      }
    }
  }

  let totalAreaKm2 = 0;
  let treeSum = 0;
  let cropSum = 0;
  let builtSum = 0;
  const rainSum = new Array<number>(12).fill(0);
  const qMon = new Array<number>(12).fill(0);
  const deltaTree = params.forestDeltaPct / 100;

  for (const id of upstreamIds) {
    const rec = byId.get(id);
    if (!rec) continue;
    const area = Math.max(0.05, rec.loc_km2);
    totalAreaKm2 += area;

    // Apply forest cover delta (trades off against cropland/other)
    const rawTree = rec.lc[0];
    const adjTree = Math.max(0, Math.min(0.98, rawTree + deltaTree));
    const shift = adjTree - rawTree;
    const adjCrop = Math.max(0, Math.min(1 - adjTree, rec.lc[1] - shift * 0.7));
    const adjBuilt = Math.max(0, Math.min(1 - adjTree - adjCrop, rec.lc[2]));

    treeSum += adjTree * area;
    cropSum += adjCrop * area;
    builtSum += adjBuilt * area;

    const rainArr =
      params.climate === 'elnino'
        ? rec.p_dry
        : params.climate === 'wet'
          ? rec.p_wet
          : rec.p_mean;
    const [cRun, alphaBf] = runoffAndBaseflow(adjTree, adjCrop, adjBuilt);
    const rawQ = new Array<number>(12);
    for (let m = 0; m < 12; m += 1) {
      const p = rainArr[m] ?? 0;
      rainSum[m] += p * area;
      rawQ[m] = (p * cRun * area * 1000) / (DAYS_IN_MONTH[m] * 86400);
    }
    for (let m = 0; m < 12; m += 1) {
      const prev = rawQ[(m + 11) % 12];
      qMon[m] += (1 - alphaBf) * rawQ[m] + alphaBf * prev;
    }
  }

  const safeArea = Math.max(0.05, totalAreaKm2);
  const tree = treeSum / safeArea;
  const crop = cropSum / safeArea;
  const built = builtSum / safeArea;
  const other = Math.max(0, 1 - tree - crop - built);
  const monthlyRainMm = rainSum.map((v) => Math.round((v / safeArea) * 10) / 10);
  const monthlyQ = qMon.map((v) => Math.round(v * 1000) / 1000);

  const qMean = monthlyQ.reduce((s, v) => s + v, 0) / 12;
  const [, basinAlpha] = runoffAndBaseflow(tree, crop, built);
  const variance =
    monthlyQ.reduce((s, v) => s + (v - qMean) * (v - qMean), 0) / 12;
  const cvMon = qMean > 0 ? Math.sqrt(variance) / qMean : 0;
  const flash = Math.max(-0.15, Math.min(0.45, REF_ALPHA_BF - basinAlpha));
  const seasAdj = Math.max(-0.12, Math.min(0.15, (cvMon - 0.42) * 0.25));

  const q30 = qMean * (1.156 + 0.42 * flash + 0.35 * seasAdj);
  const q50 = Math.min(q30 * 0.95, qMean * (0.872 - 0.14 * flash - 0.1 * seasAdj));
  const q80 = Math.min(q50 * 0.9, qMean * Math.max(0.2, 0.568 - 0.48 * flash - 0.22 * seasAdj));
  const q95 = Math.min(q80 * 0.85, qMean * Math.max(0.08, 0.345 - 0.44 * flash - 0.2 * seasAdj));

  const availFrac = Math.max(0.1, 1 - params.eflowPct / 100);
  const headM = params.penstockHeadM ?? Math.max(10, root.head_m);
  const netHead = 0.92 * headM;
  const firmKw = ETA_HYDRO * G * (q80 * availFrac) * netHead;
  const designKw = ETA_HYDRO * G * (q50 * availFrac) * netHead;
  const gwhYr = (designKw * 0.55 * 8760) / 1e6;
  const hydroEcon = estimateHydroEconomics(designKw, gwhYr, 3.0);

  const dependableMld = q95 * availFrac * 86.4;
  const meanMld = qMean * availFrac * 86.4;
  const popServed = Math.round((dependableMld * 1e6) / LPCD);
  const bulkEcon = estimateBulkWaterEconomics(dependableMld, 5.0, root.z1 >= 25);

  return {
    reach: root,
    upstreamIds,
    totalAreaKm2: Math.round(totalAreaKm2 * 100) / 100,
    landCover: {
      tree: Math.round(tree * 1000) / 10,
      crop: Math.round(crop * 1000) / 10,
      built: Math.round(built * 1000) / 10,
      other: Math.round(other * 1000) / 10,
    },
    monthlyRainMm,
    monthlyQ,
    qMean: Math.round(qMean * 1000) / 1000,
    q30: Math.round(q30 * 1000) / 1000,
    q50: Math.round(q50 * 1000) / 1000,
    q80: Math.round(q80 * 1000) / 1000,
    q95: Math.round(q95 * 1000) / 1000,
    hydro: {
      headM: Math.round(headM * 10) / 10,
      firmKw: Math.round(firmKw),
      designKw: Math.round(designKw),
      gwhYr: Math.round(gwhYr * 100) / 100,
      ...hydroEcon,
    },
    bulkWater: {
      dependableMld: Math.round(dependableMld * 10) / 10,
      meanMld: Math.round(meanMld * 10) / 10,
      popServed,
      ...bulkEcon,
    },
  };
}
