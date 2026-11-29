/**
 * Which LGU is at a point, from the province-wide LGU outlines (public/data/_region/boundaries.geojson, level
 * "city"). Used to make the LGU at the centre of the view the active one while panning.
 */
import { regionFile } from './regionTiles';

type Ring = Array<[number, number]>;
interface Outline {
  slug: string;
  bbox: [number, number, number, number];
  polygons: Ring[][]; // polygon -> rings (outer first, then holes)
}

/** Do not change the active LGU when zoomed out further than this (the view spans many LGUs). */
export const FOLLOW_MIN_ZOOM = 11;
/** Wait this long after the map stops moving before switching. */
export const FOLLOW_DEBOUNCE_MS = 800;

let outlines: Outline[] | null = null;
let loading: Promise<Outline[]> | null = null;

function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function parseOutlines(fc: GeoJSON.FeatureCollection): Outline[] {
  const out: Outline[] = [];
  for (const f of fc.features) {
    const p = f.properties ?? {};
    if (p.level !== 'city' || typeof p.lgu !== 'string' || !f.geometry) continue;
    const g = f.geometry;
    const polygons: Ring[][] =
      g.type === 'Polygon'
        ? [g.coordinates as Ring[]]
        : g.type === 'MultiPolygon'
          ? (g.coordinates as Ring[][])
          : [];
    if (!polygons.length) continue;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const poly of polygons)
      for (const [x, y] of poly[0]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    out.push({ slug: p.lgu, bbox: [x0, y0, x1, y1], polygons });
  }
  return out;
}

/** Slug of the LGU containing (lon, lat), or null. */
export function lguAt(list: Outline[], lon: number, lat: number): string | null {
  for (const o of list) {
    const [x0, y0, x1, y1] = o.bbox;
    if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
    for (const poly of o.polygons) {
      if (inRing(lon, lat, poly[0]) && !poly.slice(1).some((hole) => inRing(lon, lat, hole))) return o.slug;
    }
  }
  return null;
}

/** Load the outlines once (null without province-wide files). */
export function loadLguOutlines(base: string): Promise<Outline[]> | null {
  const file = regionFile('boundaries');
  if (!file) return null;
  if (outlines) return Promise.resolve(outlines);
  if (!loading) {
    loading = fetch(`${base}${file}`)
      .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : { type: 'FeatureCollection' as const, features: [] }))
      .then((fc) => (outlines = parseOutlines(fc)))
      .catch(() => (outlines = []));
  }
  return loading;
}
