import type maplibregl from 'maplibre-gl';
import type { TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import { DATA_BASE } from '../../utils/appBase';

export const CROPLAND_SOURCE_ID = 'cropland-cells';
export const CROPLAND_FILL_ID = 'cropland-fill';
export const CROPLAND_LINE_ID = 'cropland-line';
export const FISHING_CIRCLE_ID = 'fishing-anchors';

const M_PER_DEG = 111_320;
const HALF_CELL_M = 125;

interface CroplandCells {
  cells: [number, number, number, number][];
  fishing_cells?: [number, number, number, number][];
  barangays: string[];
}
interface PlaceEmployment {
  path: string;
  cropland_cell_jobs: number[];
  fishing_cell_jobs: number[];
  range_ratio: { low: Record<string, number>; high: Record<string, number> } | null;
}

/** Feature collection of 250 m cropland squares and fishing anchor points with their modelled jobs. */
export function croplandFeatures(cells: CroplandCells, emp: PlaceEmployment | null): GeoJSON.FeatureCollection {
  const lo = emp?.range_ratio?.low ?? null;
  const hi = emp?.range_ratio?.high ?? null;
  const features: GeoJSON.Feature[] = [];
  cells.cells.forEach(([lon, lat, ha, b], i) => {
    const dLat = HALF_CELL_M / M_PER_DEG;
    const dLon = HALF_CELL_M / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
    const jobs = emp ? emp.cropland_cell_jobs[i] ?? 0 : null;
    features.push({
      type: 'Feature',
      id: i,
      geometry: {
        type: 'Polygon',
        coordinates: [[[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]]],
      },
      properties: {
        id: `crop-${i}`, kind: 'cropland', ha, barangay: cells.barangays[b] ?? '',
        jobs, jobs_low: jobs !== null && lo ? jobs * lo.agriculture_forestry : null,
        jobs_high: jobs !== null && hi ? jobs * hi.agriculture_forestry : null, path: emp?.path ?? null,
      },
    });
  });
  (cells.fishing_cells ?? []).forEach(([lon, lat, w, b], i) => {
    const jobs = emp ? emp.fishing_cell_jobs[i] ?? 0 : null;
    features.push({
      type: 'Feature',
      id: cells.cells.length + i,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        id: `fish-${i}`, kind: 'fishing', weight: w, barangay: cells.barangays[b] ?? '',
        jobs, jobs_low: jobs !== null && lo ? jobs * lo.fishing : null,
        jobs_high: jobs !== null && hi ? jobs * hi.fishing : null, path: emp?.path ?? null,
      },
    });
  });
  return { type: 'FeatureCollection', features };
}

let loadedFor: string | null = null;

async function loadInto(map: maplibregl.Map, key: string): Promise<void> {
  const get = async <T,>(name: string): Promise<T | null> => {
    try {
      const r = await fetch(`${DATA_BASE}${placeFile(name)}`);
      return r.ok ? ((await r.json()) as T) : null;
    } catch {
      return null;
    }
  };
  const [cells, emp] = await Promise.all([get<CroplandCells>('cropland_cells.json'), get<PlaceEmployment>('employment.json')]);
  if (loadedFor !== key) return;
  const src = map.getSource(CROPLAND_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  if (src && cells) src.setData(croplandFeatures(cells, emp));
}

/**
 * Cropland (ESA WorldCover class 40, 250 m cells) and water-edge fishing anchors, with the agriculture and fishing
 * jobs modelled on them (scripts/build_cropland.py, scripts/build_employment.py; docs/employment-methodology.md).
 */
export const croplandLayer: TwinLayerDefinition = {
  id: 'cropland',
  name: 'Cropland & farm jobs',
  description:
    'Cropland from ESA WorldCover 2021 in 250 m cells, and shore cells used for fishing. Jobs are modelled: PSA Labor Force Survey totals and regional sector shares, spread by cropland area. Not counted on the ground.',
  category: 'environment',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.75,
  legend: [
    { label: 'Cropland, under 2 ha per cell', color: '#d9f99d', shape: 'swatch' },
    { label: 'Cropland, 6 ha (full cell)', color: '#3f6212', shape: 'swatch' },
    { label: 'Fishing anchor (shore cell)', color: '#0ea5e9', shape: 'circle' },
  ],
  pickableLayerIds: [CROPLAND_FILL_ID, FISHING_CIRCLE_ID],
  maplibre(ctx) {
    const { map, visible, opacity } = ctx;
    if (!visible && !map.getSource(CROPLAND_SOURCE_ID)) return [];
    const key = placeFile('cropland_cells.json');
    if (!map.getSource(CROPLAND_SOURCE_ID)) {
      map.addSource(CROPLAND_SOURCE_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    }
    if (loadedFor !== key) {
      loadedFor = key;
      void loadInto(map, key);
    }
    const visibility = visible ? 'visible' : 'none';
    if (!map.getLayer(CROPLAND_FILL_ID)) {
      map.addLayer({
        id: CROPLAND_FILL_ID,
        type: 'fill',
        source: CROPLAND_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'cropland'],
        layout: { visibility },
        paint: {
          'fill-color': ['interpolate', ['linear'], ['get', 'ha'], 0, '#ecfccb', 2, '#bef264', 4, '#65a30d', 6.25, '#3f6212'] as never,
          'fill-opacity': opacity * 0.7,
        },
      });
      map.addLayer({
        id: CROPLAND_LINE_ID,
        type: 'line',
        source: CROPLAND_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'cropland'],
        minzoom: 13,
        layout: { visibility },
        paint: { 'line-color': '#365314', 'line-width': 0.4, 'line-opacity': opacity * 0.5 },
      });
      map.addLayer({
        id: FISHING_CIRCLE_ID,
        type: 'circle',
        source: CROPLAND_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'fishing'],
        layout: { visibility },
        paint: {
          'circle-color': '#0ea5e9',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 5] as never,
          'circle-opacity': opacity,
          'circle-stroke-color': '#0c4a6e',
          'circle-stroke-width': 0.5,
        },
      });
    } else {
      for (const id of [CROPLAND_FILL_ID, CROPLAND_LINE_ID, FISHING_CIRCLE_ID]) map.setLayoutProperty(id, 'visibility', visibility);
      map.setPaintProperty(CROPLAND_FILL_ID, 'fill-opacity', opacity * 0.7);
      map.setPaintProperty(CROPLAND_LINE_ID, 'line-opacity', opacity * 0.5);
      map.setPaintProperty(FISHING_CIRCLE_ID, 'circle-opacity', opacity);
    }
    return [CROPLAND_FILL_ID, FISHING_CIRCLE_ID];
  },
};
