/**
 * Choosing which map feature a click (or hover) means, with a pixel tolerance so thin roads, streams and
 * small junction dots are easy to hit, and background area layers (barangay fills) only win when nothing
 * else is near.
 *
 * Order:
 *  1. the nearest point (junctions, POI dots, labels; within POINT_TOL_PX, with a small head start) or line
 *     (roads, streams, power lines; within LINE_NEAR_PX);
 *  2. a polygon under the cursor (buildings, catchments) that is not a background layer;
 *  3. the nearest line within LINE_TOL_PX;
 *  4. a background polygon under the cursor (barangay boundaries).
 */
import type { MapGeoJSONFeature, Map as MaplibreMap, PointLike } from 'maplibre-gl';

export const POINT_TOL_PX = 12;
export const LINE_NEAR_PX = 6;
export const LINE_TOL_PX = 12;
/** Cap on projected vertices per feature (very long lines are rare inside a 24 px box). */
const MAX_VERTICES = 4000;

type XY = { x: number; y: number };

function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a.x + t * dx - p.x;
  const y = a.y + t * dy - p.y;
  return Math.sqrt(x * x + y * y);
}

/** Pixel distance from `p` to a point or line feature's geometry (Infinity for polygons). */
export function pixelDistance(
  geom: GeoJSON.Geometry,
  p: XY,
  project: (lngLat: [number, number]) => XY,
): number {
  let best = Infinity;
  let budget = MAX_VERTICES;
  const line = (coords: GeoJSON.Position[]) => {
    let prev: XY | null = null;
    for (const c of coords) {
      if (budget-- <= 0) return;
      const q = project([c[0], c[1]]);
      if (prev) best = Math.min(best, distToSegment(p, prev, q));
      else if (coords.length === 1) best = Math.min(best, Math.hypot(q.x - p.x, q.y - p.y));
      prev = q;
    }
  };
  switch (geom.type) {
    case 'Point': {
      const q = project([geom.coordinates[0], geom.coordinates[1]]);
      return Math.hypot(q.x - p.x, q.y - p.y);
    }
    case 'MultiPoint':
      for (const c of geom.coordinates) {
        const q = project([c[0], c[1]]);
        best = Math.min(best, Math.hypot(q.x - p.x, q.y - p.y));
      }
      return best;
    case 'LineString':
      line(geom.coordinates);
      return best;
    case 'MultiLineString':
      for (const l of geom.coordinates) line(l);
      return best;
    default:
      return Infinity;
  }
}

export function geometryKind(geom: GeoJSON.Geometry | undefined): 'point' | 'line' | 'polygon' | 'other' {
  switch (geom?.type) {
    case 'Point':
    case 'MultiPoint':
      return 'point';
    case 'LineString':
    case 'MultiLineString':
      return 'line';
    case 'Polygon':
    case 'MultiPolygon':
      return 'polygon';
    default:
      return 'other';
  }
}

export interface PickCandidate<F> {
  feature: F;
  kind: 'point' | 'line' | 'polygon' | 'other';
  /** Pixel distance for points and lines; 0 for anything under the cursor. */
  dist: number;
  /** Under the exact cursor pixel (from the point query). */
  underCursor: boolean;
  background: boolean;
}

/** Points get this many pixels of advantage over lines, so a junction dot on its road wins. */
const POINT_BONUS_PX = 4;

/** The ranking above, on already measured candidates (kept separate from MapLibre so it can be tested). */
export function choosePick<F>(cands: PickCandidate<F>[]): F | null {
  const nearest = (accept: (c: PickCandidate<F>) => boolean) => {
    let best: PickCandidate<F> | null = null;
    let bestScore = Infinity;
    for (const c of cands) {
      if (c.background || !accept(c)) continue;
      const score = c.dist - (c.kind === 'point' ? POINT_BONUS_PX : 0);
      if (score < bestScore) {
        best = c;
        bestScore = score;
      }
    }
    return best?.feature ?? null;
  };
  return (
    nearest((c) => (c.kind === 'point' && c.dist <= POINT_TOL_PX) || (c.kind === 'line' && c.dist <= LINE_NEAR_PX)) ??
    cands.find((c) => c.underCursor && !c.background && (c.kind === 'polygon' || c.kind === 'other'))?.feature ??
    nearest((c) => c.kind === 'line' && c.dist <= LINE_TOL_PX) ??
    cands.find((c) => c.underCursor && c.background)?.feature ??
    null
  );
}

/**
 * The feature a click at `point` means among `layerIds`. Layers in `backgroundLayerIds` (area fills such as
 * barangay boundaries) are chosen only when nothing else is within reach.
 */
export function pickMapFeature(
  map: MaplibreMap,
  point: XY,
  layerIds: string[],
  backgroundLayerIds: ReadonlySet<string>,
): MapGeoJSONFeature | null {
  if (layerIds.length === 0) return null;
  const tol = Math.max(POINT_TOL_PX, LINE_TOL_PX);
  const box: [PointLike, PointLike] = [
    [point.x - tol, point.y - tol],
    [point.x + tol, point.y + tol],
  ];
  const foreground = layerIds.filter((id) => !backgroundLayerIds.has(id));
  const project = (ll: [number, number]) => map.project(ll);
  const cands: PickCandidate<MapGeoJSONFeature>[] = [];

  // Points and lines near the cursor, measured in pixels.
  if (foreground.length) {
    for (const f of map.queryRenderedFeatures(box, { layers: foreground })) {
      const kind = geometryKind(f.geometry);
      if (kind !== 'point' && kind !== 'line') continue;
      cands.push({ feature: f, kind, dist: pixelDistance(f.geometry, point, project), underCursor: false, background: false });
    }
  }
  // Everything under the cursor pixel (polygons, wide symbols, and the background fills).
  for (const f of map.queryRenderedFeatures([point.x, point.y], { layers: layerIds })) {
    cands.push({
      feature: f,
      kind: geometryKind(f.geometry),
      dist: 0,
      underCursor: true,
      background: backgroundLayerIds.has(f.layer?.id ?? ''),
    });
  }
  return choosePick(cands);
}
