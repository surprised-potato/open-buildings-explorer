/**
 * Pure TypeScript 2D/3D building footprint geometry utilities:
 *  - Polygon ring normalization, centroid, and geodesic area (m²)
 *  - GeoJSON Polygon / MultiPolygon extraction from MapLibre rendered features
 *  - Half-plane (Sutherland–Hodgman) polygon splitting by a 2-point cut line
 *  - Edge midpoint computation for interactive vertex insertion
 */
import { computePolygonAreaSqMeters } from '../utils/geometry';

export type LngLat = [number, number];

export function samePoint(a: LngLat, b: LngLat, eps = 1e-9): boolean {
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
}

/** Return an open ring (first !== last) with consecutive duplicates removed. */
export function openRing(coords: LngLat[]): LngLat[] {
  const out: LngLat[] = [];
  for (const pt of coords) {
    if (out.length === 0 || !samePoint(out[out.length - 1], pt)) {
      out.push([pt[0], pt[1]]);
    }
  }
  if (out.length > 1 && samePoint(out[0], out[out.length - 1])) {
    out.pop();
  }
  return out;
}

/** Return a closed GeoJSON linear ring (first === last). */
export function closeRing(coords: LngLat[]): LngLat[] {
  const open = openRing(coords);
  if (open.length < 3) return open;
  return [...open, [open[0][0], open[0][1]]];
}

export function ringAreaM2(coords: LngLat[]): number {
  const open = openRing(coords);
  if (open.length < 3) return 0;
  return computePolygonAreaSqMeters(open);
}

export function ringCentroid(coords: LngLat[]): LngLat {
  const open = openRing(coords);
  if (open.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of open) {
    sx += x;
    sy += y;
  }
  return [sx / open.length, sy / open.length];
}

/** Extract the largest outer ring from a Polygon or MultiPolygon geometry. */
export function extractPrimaryRing(geom: GeoJSON.Geometry | null | undefined): LngLat[] | null {
  if (!geom) return null;
  if (geom.type === 'Polygon' && geom.coordinates[0]?.length >= 3) {
    return openRing(geom.coordinates[0].map((c) => [c[0], c[1]] as LngLat));
  }
  if (geom.type === 'MultiPolygon' && geom.coordinates.length > 0) {
    let best: LngLat[] | null = null;
    let bestArea = -1;
    for (const poly of geom.coordinates) {
      if (!poly[0] || poly[0].length < 3) continue;
      const ring = openRing(poly[0].map((c) => [c[0], c[1]] as LngLat));
      const area = ringAreaM2(ring);
      if (area > bestArea) {
        bestArea = area;
        best = ring;
      }
    }
    return best;
  }
  return null;
}

/** Edge midpoints for interactive "click to add corner" handles. */
export function ringMidpoints(coords: LngLat[]): Array<{ afterIdx: number; coord: LngLat }> {
  const open = openRing(coords);
  if (open.length < 3) return [];
  const mids: Array<{ afterIdx: number; coord: LngLat }> = [];
  for (let i = 0; i < open.length; i += 1) {
    const a = open[i];
    const b = open[(i + 1) % open.length];
    mids.push({ afterIdx: i, coord: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
  }
  return mids;
}

/**
 * Signed distance proxy of point P relative to directed line A -> B.
 * Positive = left of A->B, Negative = right of A->B.
 */
function sideOfLine(p: LngLat, a: LngLat, b: LngLat): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

function intersectSegmentWithLine(p1: LngLat, p2: LngLat, a: LngLat, b: LngLat): LngLat {
  const s1 = sideOfLine(p1, a, b);
  const s2 = sideOfLine(p2, a, b);
  const denom = s1 - s2;
  if (Math.abs(denom) < 1e-18) return p1;
  const t = s1 / denom;
  return [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
}

function clipPolygonToHalfPlane(ring: LngLat[], a: LngLat, b: LngLat, keepPositive: boolean): LngLat[] {
  const open = openRing(ring);
  if (open.length < 3) return [];
  const sign = keepPositive ? 1 : -1;
  const eps = 1e-13;
  const out: LngLat[] = [];

  for (let i = 0; i < open.length; i += 1) {
    const curr = open[i];
    const next = open[(i + 1) % open.length];
    const dCurr = sideOfLine(curr, a, b) * sign;
    const dNext = sideOfLine(next, a, b) * sign;
    const inCurr = dCurr >= -eps;
    const inNext = dNext >= -eps;

    if (inCurr && inNext) {
      out.push(next);
    } else if (inCurr && !inNext) {
      out.push(intersectSegmentWithLine(curr, next, a, b));
    } else if (!inCurr && inNext) {
      out.push(intersectSegmentWithLine(curr, next, a, b));
      out.push(next);
    }
  }

  return openRing(out);
}

/**
 * Split a building polygon into two valid polygons along the line through p1 -> p2.
 * Returns [leftPoly, rightPoly] as closed rings, or null if the line does not cleanly split it.
 */
export function splitPolygonByLine(
  ring: LngLat[],
  p1: LngLat,
  p2: LngLat,
  minPartAreaM2 = 4
): [LngLat[], LngLat[]] | null {
  if (samePoint(p1, p2)) return null;
  const open = openRing(ring);
  if (open.length < 3) return null;

  const left = clipPolygonToHalfPlane(open, p1, p2, true);
  const right = clipPolygonToHalfPlane(open, p1, p2, false);

  if (left.length < 3 || right.length < 3) return null;
  if (ringAreaM2(left) < minPartAreaM2 || ringAreaM2(right) < minPartAreaM2) return null;

  return [closeRing(left), closeRing(right)];
}
