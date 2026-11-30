/**
 * Viewport-adaptive Voronoi Land Value surface (PHP/m²).
 *
 * Uses buildings as seed points (with exact BIR zonal price/m² from
 * building_zonal.bin, falling back to barangay medians when zoomed out) and
 * computes a fast Jump-Flooding Voronoi tessellation onto an offscreen canvas
 * rendered as a MapLibre ImageSource underneath the 3D buildings.
 */
import type maplibregl from 'maplibre-gl';
import { ringCentroid, extractPrimaryRing } from '../../records/buildingGeometry';
import type { BarangayAnalyticsItem } from '../types';
import { loadBuildingZonal, lookupBuildingZonal } from '../../utils/buildingZonal';
import { PLACE_SLUG } from '../../utils/place';
import { BUILDINGS_LAYER_ID, buildingLayerIds } from './buildingsLayer';

export const LAND_VALUE_VORONOI_SOURCE_ID = 'land-value-voronoi-source';
export const LAND_VALUE_VORONOI_LAYER_ID = 'land-value-voronoi-layer';

/** Shared Price-per-m² (PHP/m²) color ramp used by both Voronoi land & 3D buildings. */
export const LAND_VALUE_M2_RAMP: Array<{ minPhp: number; hex: string; rgba: [number, number, number] }> = [
  { minPhp: 0, hex: '#1e3a5f', rgba: [30, 58, 95] },
  { minPhp: 500, hex: '#0d9488', rgba: [13, 148, 136] },
  { minPhp: 1500, hex: '#10b981', rgba: [16, 185, 129] },
  { minPhp: 4000, hex: '#eab308', rgba: [234, 179, 8] },
  { minPhp: 10000, hex: '#f97316', rgba: [249, 115, 22] },
  { minPhp: 25000, hex: '#ef4444', rgba: [239, 68, 68] },
];

export function pricePerM2Rgb(phpPerM2: number): [number, number, number] {
  let rgb = LAND_VALUE_M2_RAMP[0].rgba;
  for (const stop of LAND_VALUE_M2_RAMP) {
    if (phpPerM2 >= stop.minPhp) rgb = stop.rgba;
  }
  return rgb;
}

export interface VoronoiSeed {
  x: number; // pixel x in [0, width)
  y: number; // pixel y in [0, height)
  value: number; // PHP/m²
}

/**
 * Pure Jump-Flooding Algorithm (JFA) Voronoi solver on a W×H grid.
 * Returns { nearestIdx, distSq } for every pixel.
 */
export function computeVoronoiGrid(
  width: number,
  height: number,
  seeds: VoronoiSeed[]
): { nearestIdx: Int32Array; distSq: Float32Array } {
  const n = width * height;
  const nearestIdx = new Int32Array(n).fill(-1);
  const distSq = new Float32Array(n).fill(Infinity);
  if (seeds.length === 0) return { nearestIdx, distSq };

  for (let i = 0; i < seeds.length; i += 1) {
    const sx = Math.max(0, Math.min(width - 1, Math.round(seeds[i].x)));
    const sy = Math.max(0, Math.min(height - 1, Math.round(seeds[i].y)));
    const p = sy * width + sx;
    nearestIdx[p] = i;
    distSq[p] = 0;
  }

  let step = 1;
  while (step < Math.max(width, height)) step <<= 1;
  step >>= 1;

  for (; step >= 1; step >>= 1) {
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const p = row + x;
        let bestIdx = nearestIdx[p];
        let bestD2 = distSq[p];

        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = y + dy * step;
          if (ny < 0 || ny >= height) continue;
          const nRow = ny * width;
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx * step;
            if (nx < 0 || nx >= width) continue;
            const candIdx = nearestIdx[nRow + nx];
            if (candIdx < 0) continue;
            const s = seeds[candIdx];
            const ddx = x - s.x;
            const ddy = y - s.y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestIdx = candIdx;
            }
          }
        }

        nearestIdx[p] = bestIdx;
        distSq[p] = bestD2;
      }
    }
  }

  return { nearestIdx, distSq };
}

export function clearLandValueVoronoi(map: maplibregl.Map): void {
  if (map.getLayer(LAND_VALUE_VORONOI_LAYER_ID)) {
    map.removeLayer(LAND_VALUE_VORONOI_LAYER_ID);
  }
  if (map.getSource(LAND_VALUE_VORONOI_SOURCE_ID)) {
    map.removeSource(LAND_VALUE_VORONOI_SOURCE_ID);
  }
}

/**
 * Recompute and render the Voronoi Land Value (PHP/m²) raster onto the map
 * underneath the 3D buildings layer.
 */
export async function updateLandValueVoronoi(
  map: maplibregl.Map,
  barangays: BarangayAnalyticsItem[],
  baseUrl: string = '/'
): Promise<void> {
  const bounds = map.getBounds();
  if (!bounds) return;

  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const lonSpan = east - west;
  const latSpan = north - south;
  if (!(lonSpan > 0) || !(latSpan > 0)) return;

  const W = 280;
  const H = 280;
  const toGrid = (lng: number, lat: number): [number, number] => [
    ((lng - west) / lonSpan) * (W - 1),
    ((north - lat) / latSpan) * (H - 1),
  ];

  const seeds: VoronoiSeed[] = [];
  const bLayers = buildingLayerIds().filter((id) => Boolean(map.getLayer(id)));
  const zoom = map.getZoom();

  // At z >= 13.5, seed directly from rendered buildings + building_zonal.bin (PHP/m²)
  if (zoom >= 13.5 && bLayers.length > 0) {
    const rendered = map.queryRenderedFeatures(undefined, { layers: bLayers });
    const zonalTable = await loadBuildingZonal(baseUrl, PLACE_SLUG);
    const seen = new Set<string>();

    // Cap at ~2,000 evenly sampled building seeds so JFA finishes in < 15 ms.
    const stride = rendered.length > 2000 ? Math.ceil(rendered.length / 2000) : 1;
    for (let i = 0; i < rendered.length; i += stride) {
      const f = rendered[i];
      const id =
        f.properties?.id !== undefined && f.properties?.id !== null
          ? String(f.properties.id)
          : f.id !== undefined
            ? String(f.id)
            : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const ring = extractPrimaryRing(f.geometry);
      if (!ring) continue;
      const [lng, lat] = ringCentroid(ring);
      if (lng < west || lng > east || lat < south || lat > north) continue;

      let zv = 0;
      if (zonalTable) {
        const hit = lookupBuildingZonal(zonalTable, id);
        if (hit && hit.value > 0) zv = hit.value;
      }
      if (zv <= 0) continue;

      const [gx, gy] = toGrid(lng, lat);
      seeds.push({ x: gx, y: gy, value: zv });
    }
  }

  // Fallback when zoomed out (z < 13.5) or when active LGU has no rendered zonal hits yet:
  // seed from barangay centroids using their BIR zonal median (PHP/m²).
  let maxRadiusPx = 42;
  if (seeds.length < 3) {
    maxRadiusPx = 180;
    for (const b of barangays) {
      if (!b.centroid) continue;
      const zv = b.zonal_res_median ?? b.zonal_com_median ?? 0;
      if (!(zv > 0)) continue;
      const [gx, gy] = toGrid(b.centroid[0], b.centroid[1]);
      seeds.push({ x: gx, y: gy, value: zv });
    }
  } else {
    // Convert ~220 m ground buffer into grid pixels so Voronoi hugs built-up land and doesn't bleed into the sea.
    const metersPerLon = 111_320 * Math.cos(((north + south) / 2) * (Math.PI / 180));
    const metersWidth = Math.max(100, lonSpan * metersPerLon);
    maxRadiusPx = Math.max(14, Math.min(90, (220 / metersWidth) * W));
  }

  if (seeds.length === 0) {
    clearLandValueVoronoi(map);
    return;
  }

  const { nearestIdx, distSq } = computeVoronoiGrid(W, H, seeds);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = ctx.createImageData(W, H);
  const data = img.data;
  const maxD2 = maxRadiusPx * maxRadiusPx;
  const fadeStartD2 = (maxRadiusPx * 0.65) ** 2;

  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    for (let x = 0; x < W; x += 1) {
      const p = row + x;
      const idx = nearestIdx[p];
      if (idx < 0) continue;
      const d2 = distSq[p];
      if (d2 > maxD2) continue;

      const val = seeds[idx].value;
      const [r, g, b] = pricePerM2Rgb(val);

      // Subtle Voronoi cell border highlight where adjacent pixels belong to different seeds
      let isBorder = false;
      if (x + 1 < W && nearestIdx[p + 1] !== idx) isBorder = true;
      else if (y + 1 < H && nearestIdx[p + W] !== idx) isBorder = true;

      let alpha = 168;
      if (d2 > fadeStartD2) {
        const t = (Math.sqrt(d2) - maxRadiusPx * 0.65) / (maxRadiusPx * 0.35);
        alpha = Math.round(168 * Math.max(0, 1 - t));
      }

      const o = p * 4;
      data[o] = isBorder ? Math.min(255, r + 28) : r;
      data[o + 1] = isBorder ? Math.min(255, g + 28) : g;
      data[o + 2] = isBorder ? Math.min(255, b + 28) : b;
      data[o + 3] = alpha;
    }
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];

  // Re-add cleanly so MapLibre always picks up updated bounds + image dimensions
  clearLandValueVoronoi(map);
  map.addSource(LAND_VALUE_VORONOI_SOURCE_ID, {
    type: 'image',
    url,
    coordinates,
  });

  const beforeId = map.getLayer(BUILDINGS_LAYER_ID) ? BUILDINGS_LAYER_ID : undefined;
  map.addLayer(
    {
      id: LAND_VALUE_VORONOI_LAYER_ID,
      type: 'raster',
      source: LAND_VALUE_VORONOI_SOURCE_ID,
      paint: {
        'raster-opacity': 0.78,
        'raster-fade-duration': 0,
      },
    },
    beforeId
  );
}
