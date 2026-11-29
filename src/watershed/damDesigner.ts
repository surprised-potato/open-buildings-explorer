import { computePathLengthMeters } from '../utils/geometry';
import { estimateDamEconomics } from './economics';
import type {
  CrossSectionSample,
  DamDesignResult,
  DamGridMeta,
  DamType,
  WatershedGrids,
} from './types';

function sampleGridBilinear(
  data: Int16Array,
  meta: DamGridMeta,
  lon: number,
  lat: number
): number | null {
  const [west, south, east, north] = meta.bbox;
  if (lon < west || lon > east || lat < south || lat > north) return null;
  const u = (lon - west) / (east - west);
  const v = (north - lat) / (north - south);
  const fx = Math.max(0, Math.min(meta.width - 1, u * (meta.width - 1)));
  const fy = Math.max(0, Math.min(meta.height - 1, v * (meta.height - 1)));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(meta.width - 1, x0 + 1);
  const y1 = Math.min(meta.height - 1, y0 + 1);
  const dx = fx - x0;
  const dy = fy - y0;

  const corners = [
    { raw: data[y0 * meta.width + x0], w: (1 - dx) * (1 - dy) },
    { raw: data[y0 * meta.width + x1], w: dx * (1 - dy) },
    { raw: data[y1 * meta.width + x0], w: (1 - dx) * dy },
    { raw: data[y1 * meta.width + x1], w: dx * dy },
  ];

  let sum = 0;
  let wSum = 0;
  for (const c of corners) {
    if (c.raw === meta.nodata) continue;
    sum += c.raw * meta.scale * c.w;
    wSum += c.w;
  }
  return wSum > 0 ? sum / wSum : null;
}

function lonLatToRC(meta: DamGridMeta, lon: number, lat: number): [number, number] {
  const [west, south, east, north] = meta.bbox;
  const c = Math.round(((lon - west) / (east - west)) * (meta.width - 1));
  const r = Math.round(((north - lat) / (north - south)) * (meta.height - 1));
  return [
    Math.max(0, Math.min(meta.height - 1, r)),
    Math.max(0, Math.min(meta.width - 1, c)),
  ];
}

function rcToBounds(meta: DamGridMeta, r: number, c0: number, c1: number): [number, number][] {
  const [west, south, east, north] = meta.bbox;
  const dx = (east - west) / (meta.width - 1);
  const dy = (north - south) / (meta.height - 1);
  const lon0 = west + (c0 - 0.5) * dx;
  const lon1 = west + (c1 + 0.5) * dx;
  const latN = north - (r - 0.5) * dy;
  const latS = north - (r + 0.5) * dy;
  return [
    [lon0, latN],
    [lon1, latN],
    [lon1, latS],
    [lon0, latS],
    [lon0, latN],
  ];
}

function rasterizeLineBarrier(meta: DamGridMeta, axis: [number, number][]): Set<number> {
  const barrier = new Set<number>();
  const w = meta.width;
  for (let i = 0; i < axis.length - 1; i += 1) {
    const [r0, c0] = lonLatToRC(meta, axis[i][0], axis[i][1]);
    const [r1, c1] = lonLatToRC(meta, axis[i + 1][0], axis[i + 1][1]);
    const steps = Math.max(1, Math.abs(r1 - r0), Math.abs(c1 - c0)) * 2;
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const r = Math.round(r0 + (r1 - r0) * t);
      const c = Math.round(c0 + (c1 - c0) * t);
      barrier.add(r * w + c);
    }
  }
  return barrier;
}

export interface DamDesignOptions {
  overrideHeightM?: number;
  overrideType?: DamType;
  flipUpstream?: boolean;
}

/**
 * Evaluate a user-drawn dam-axis polyline against the bare-earth DEM grids:
 * extracts valley cross-section, suggests dam type/height/embankment volume,
 * and computes the live upstream reservoir inundation footprint & storage.
 */
export function designDamFromAxis(
  grids: WatershedGrids,
  axis: [number, number][],
  options: DamDesignOptions = {}
): DamDesignResult | null {
  if (axis.length < 2) return null;
  const totalLenM = computePathLengthMeters(axis);
  if (totalLenM < 30) return null;

  const { meta, fabdem, gedtm30 } = grids;
  const stepM = Math.max(20, Math.min(40, totalLenM / 48));
  const profile: CrossSectionSample[] = [];

  let cumDist = 0;
  for (let seg = 0; seg < axis.length - 1; seg += 1) {
    const a = axis[seg];
    const b = axis[seg + 1];
    const segLen = computePathLengthMeters([a, b]);
    const nSteps = Math.max(1, Math.ceil(segLen / stepM));
    const startIdx = seg === 0 ? 0 : 1;
    for (let k = startIdx; k <= nSteps; k += 1) {
      const t = k / nSteps;
      const lon = a[0] + (b[0] - a[0]) * t;
      const lat = a[1] + (b[1] - a[1]) * t;
      const zFab = sampleGridBilinear(fabdem, meta, lon, lat);
      const zGed = sampleGridBilinear(gedtm30, meta, lon, lat);
      if (zFab === null) continue;
      profile.push({
        distM: Math.round(cumDist + segLen * t),
        lon,
        lat,
        zFabdem: Math.round(zFab * 10) / 10,
        zGedtm: Math.round((zGed ?? zFab) * 10) / 10,
      });
    }
    cumDist += segLen;
  }

  if (profile.length < 3) return null;

  // Find thalweg (lowest point along profile)
  let thalwegIdx = 0;
  for (let i = 1; i < profile.length; i += 1) {
    if (profile[i].zFabdem < profile[thalwegIdx].zFabdem) {
      thalwegIdx = i;
    }
  }
  const thalweg = profile[thalwegIdx];
  const thalwegElevM = thalweg.zFabdem;

  // Left and right abutment max elevations on either side of thalweg
  let leftAbutmentM = thalwegElevM;
  for (let i = 0; i <= thalwegIdx; i += 1) {
    leftAbutmentM = Math.max(leftAbutmentM, profile[i].zFabdem);
  }
  let rightAbutmentM = thalwegElevM;
  for (let i = thalwegIdx; i < profile.length; i += 1) {
    rightAbutmentM = Math.max(rightAbutmentM, profile[i].zFabdem);
  }

  const lowerAbut = Math.min(leftAbutmentM, rightAbutmentM);
  const rawMaxH = lowerAbut - thalwegElevM - 2.0; // 2 m freeboard
  const maxSafeHeightM = Math.max(5, Math.round(Math.min(60, Math.max(5, rawMaxH))));
  const suggestedHeightM = Math.max(5, Math.min(35, Math.round(maxSafeHeightM * 0.75)));
  const damHeightM = Math.max(3, Math.min(65, options.overrideHeightM ?? suggestedHeightM));
  const crestElevM = Math.round((thalwegElevM + damHeightM) * 10) / 10;

  // Compute crest length and cross-DEM delta across the wetted dam section
  let crestLengthM = 0;
  let diffSum = 0;
  let diffCount = 0;
  for (let i = 0; i < profile.length - 1; i += 1) {
    const p0 = profile[i];
    const p1 = profile[i + 1];
    const dx = Math.max(0, p1.distM - p0.distM);
    const zMid = 0.5 * (p0.zFabdem + p1.zFabdem);
    if (zMid < crestElevM) {
      crestLengthM += dx;
      diffSum += Math.abs(p0.zFabdem - p0.zGedtm);
      diffCount += 1;
    }
  }
  const crossDemDeltaM = diffCount > 0 ? Math.round((diffSum / diffCount) * 10) / 10 : 0;

  const suggestedType: DamType = crestLengthM / Math.max(1, damHeightM) < 4.5 ? 'concrete' : 'earthfill';
  const damType = options.overrideType ?? suggestedType;
  const crestWidthM = damType === 'concrete' ? 4.0 : 6.0;
  const upstreamSlope = damType === 'concrete' ? 0.1 : 2.5;
  const downstreamSlope = damType === 'concrete' ? 0.75 : 2.0;

  // Integrate trapezoidal embankment/concrete volume along the profile
  let fillVolumeM3 = 0;
  for (let i = 0; i < profile.length - 1; i += 1) {
    const p0 = profile[i];
    const p1 = profile[i + 1];
    const dx = Math.max(0, p1.distM - p0.distM);
    const h = Math.max(0, crestElevM - 0.5 * (p0.zFabdem + p1.zFabdem));
    if (h > 0.1) {
      const areaSec = crestWidthM * h + 0.5 * (upstreamSlope + downstreamSlope) * h * h;
      fillVolumeM3 += areaSec * dx;
    }
  }

  // Determine upstream side by comparing terrain ~350 m perpendicular to overall axis chord
  const pStart = axis[0];
  const pEnd = axis[axis.length - 1];
  const vx = pEnd[0] - pStart[0];
  const vy = pEnd[1] - pStart[1];
  const vNorm = Math.hypot(vx, vy) || 1e-6;
  const nx = -vy / vNorm;
  const ny = vx / vNorm;
  const probeDeg = 350 / 111320;
  const zPlus = sampleGridBilinear(fabdem, meta, thalweg.lon + nx * probeDeg, thalweg.lat + ny * probeDeg) ?? thalwegElevM;
  const zMinus = sampleGridBilinear(fabdem, meta, thalweg.lon - nx * probeDeg, thalweg.lat - ny * probeDeg) ?? thalwegElevM;
  let upSign = zPlus >= zMinus ? 1 : -1;
  if (options.flipUpstream) upSign = -upSign;

  // Bounded BFS reservoir flood-fill on upstream side of dam barrier
  const barrier = rasterizeLineBarrier(meta, axis);
  const [tr, tc] = lonLatToRC(meta, thalweg.lon, thalweg.lat);
  const seedLon = thalweg.lon + upSign * nx * (meta.cell_m * 1.4 / 111320);
  const seedLat = thalweg.lat + upSign * ny * (meta.cell_m * 1.4 / 111320);
  const [sr, sc] = lonLatToRC(meta, seedLon, seedLat);

  const w = meta.width;
  const h = meta.height;
  const cellAreaM2 = meta.cell_m * meta.cell_m;
  const MAX_CELLS = 2200;
  const MAX_RADIUS = 55;

  const visited = new Set<number>();
  const floodedByRow = new Map<number, number[]>();
  const queue: number[] = [];
  const seedKey = sr * w + sc;
  if (!barrier.has(seedKey)) {
    visited.add(seedKey);
    queue.push(seedKey);
  }

  let volM3 = 0;
  let inundatedCells = 0;
  let head = 0;
  let cappedSearch = false;

  while (head < queue.length) {
    if (inundatedCells >= MAX_CELLS) {
      cappedSearch = true;
      break;
    }
    const key = queue[head++];
    const r = Math.floor(key / w);
    const c = key - r * w;
    const raw = fabdem[key];
    if (raw === meta.nodata) continue;
    const z = raw * meta.scale;
    if (z >= crestElevM) continue;

    volM3 += (crestElevM - z) * cellAreaM2;
    inundatedCells += 1;
    const rowCols = floodedByRow.get(r);
    if (rowCols) rowCols.push(c);
    else floodedByRow.set(r, [c]);

    const neighbors = [
      [r - 1, c],
      [r + 1, c],
      [r, c - 1],
      [r, c + 1],
    ];
    for (const [nr, nc] of neighbors) {
      if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
      if (Math.abs(nr - tr) > MAX_RADIUS || Math.abs(nc - tc) > MAX_RADIUS) continue;
      const nKey = nr * w + nc;
      if (visited.has(nKey) || barrier.has(nKey)) continue;
      visited.add(nKey);
      queue.push(nKey);
    }
  }

  // Merge contiguous horizontal flooded cells per row into compact MultiPolygon rings
  const rings: [number, number][][][] = [];
  for (const [r, cols] of floodedByRow.entries()) {
    cols.sort((a, b) => a - b);
    let runStart = cols[0];
    let runEnd = cols[0];
    for (let i = 1; i < cols.length; i += 1) {
      if (cols[i] === runEnd + 1) {
        runEnd = cols[i];
      } else {
        rings.push([rcToBounds(meta, r, runStart, runEnd)]);
        runStart = cols[i];
        runEnd = cols[i];
      }
    }
    rings.push([rcToBounds(meta, r, runStart, runEnd)]);
  }

  const reservoirGeoJson: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features:
      rings.length > 0
        ? [
            {
              type: 'Feature',
              properties: { crest_elev_m: crestElevM, dam_height_m: damHeightM },
              geometry: { type: 'MultiPolygon', coordinates: rings },
            },
          ]
        : [],
  };

  const storageMcm = volM3 / 1e6;
  const surfaceAreaHa = (inundatedCells * cellAreaM2) / 1e4;
  const meanDepthM = inundatedCells > 0 ? volM3 / (inundatedCells * cellAreaM2) : 0;
  const storageFillRatio = fillVolumeM3 > 0 ? volM3 / fillVolumeM3 : 0;
  const econ = estimateDamEconomics(fillVolumeM3, storageMcm, damType);

  return {
    axis,
    profile,
    thalwegElevM,
    thalwegCoord: [thalweg.lon, thalweg.lat],
    leftAbutmentM: Math.round(leftAbutmentM * 10) / 10,
    rightAbutmentM: Math.round(rightAbutmentM * 10) / 10,
    maxSafeHeightM,
    suggestedHeightM,
    suggestedType,
    damType,
    damHeightM: Math.round(damHeightM * 10) / 10,
    crestElevM,
    crestLengthM: Math.round(crestLengthM),
    crestWidthM,
    upstreamSlope,
    downstreamSlope,
    fillVolumeM3: Math.round(fillVolumeM3),
    storageMcm: Math.round(storageMcm * 100) / 100,
    surfaceAreaHa: Math.round(surfaceAreaHa * 10) / 10,
    meanDepthM: Math.round(meanDepthM * 10) / 10,
    storageFillRatio: Math.round(storageFillRatio * 10) / 10,
    crossDemDeltaM,
    ...econ,
    reservoirGeoJson,
    inundatedCells,
    cappedSearch,
  };
}
