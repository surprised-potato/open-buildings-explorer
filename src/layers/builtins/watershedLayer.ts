import type maplibregl from 'maplibre-gl';
import type { LegendItem, TwinLayerDefinition } from '../types';
import { getWaterState, waterOverlayGeoJson } from '../../watershed/store';
import { APP_BASE } from '../../utils/appBase';

function getOriginAndBase(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';
  const base = APP_BASE;
  return `${origin}${base}`;
}

export const WATERSHED_STREAMS_SOURCE_ID = 'region-watershed-streams';
export const WATERSHED_SUBCATCH_SOURCE_ID = 'region-watershed-subcatchments';
export const WATERSHED_OVERLAY_SOURCE_ID = 'region-watershed-overlay';

export const WATERSHED_SUBCATCH_FILL_ID = 'watershed-subcatch-fill';
export const WATERSHED_SUBCATCH_LINE_ID = 'watershed-subcatch-line';
export const WATERSHED_UPSTREAM_FILL_ID = 'watershed-upstream-fill';
export const WATERSHED_STREAMS_LINE_ID = 'watershed-streams-line';
export const WATERSHED_RESERVOIR_FILL_ID = 'watershed-reservoir-fill';
export const WATERSHED_RESERVOIR_LINE_ID = 'watershed-reservoir-line';
export const WATERSHED_DAM_AXIS_LINE_ID = 'watershed-dam-axis-line';
export const WATERSHED_DAM_VERTEX_ID = 'watershed-dam-vertex';
export const WATERSHED_HYDRO_HEADRACE_ID = 'watershed-hydro-headrace';
export const WATERSHED_HYDRO_PENSTOCK_ID = 'watershed-hydro-penstock';
export const WATERSHED_CAND_HEADRACE_ID = 'watershed-cand-headrace';
export const WATERSHED_CAND_PENSTOCK_ID = 'watershed-cand-penstock';
export const WATERSHED_HYDRO_NODES_ID = 'watershed-hydro-nodes';
export const WATERSHED_HYDRO_LABELS_ID = 'watershed-hydro-labels';
export const WATERSHED_SURVEY_CORRIDOR_ID = 'watershed-survey-corridor';
export const WATERSHED_SURVEY_POINTS_ID = 'watershed-survey-points';
export const WATERSHED_SURVEY_LANDMARKS_ID = 'watershed-survey-landmarks';
export const WATERSHED_SURVEY_LABELS_ID = 'watershed-survey-labels';
export const WATERSHED_CANDIDATES_ID = 'watershed-candidates';
export const WATERSHED_KNOWN_LINES_ID = 'watershed-known-lines';
export const WATERSHED_KNOWN_NODES_ID = 'watershed-known-nodes';
export const WATERSHED_KNOWN_LABELS_ID = 'watershed-known-labels';
/** Existing, permitted and proposed plants. */
const KNOWN_COLOR = '#a78bfa';

const ALL_LAYER_IDS = [
  WATERSHED_SUBCATCH_FILL_ID,
  WATERSHED_SUBCATCH_LINE_ID,
  WATERSHED_UPSTREAM_FILL_ID,
  WATERSHED_STREAMS_LINE_ID,
  WATERSHED_RESERVOIR_FILL_ID,
  WATERSHED_RESERVOIR_LINE_ID,
  WATERSHED_DAM_AXIS_LINE_ID,
  WATERSHED_DAM_VERTEX_ID,
  WATERSHED_HYDRO_HEADRACE_ID,
  WATERSHED_HYDRO_PENSTOCK_ID,
  WATERSHED_CAND_HEADRACE_ID,
  WATERSHED_CAND_PENSTOCK_ID,
  WATERSHED_HYDRO_NODES_ID,
  WATERSHED_HYDRO_LABELS_ID,
  WATERSHED_SURVEY_CORRIDOR_ID,
  WATERSHED_SURVEY_POINTS_ID,
  WATERSHED_SURVEY_LANDMARKS_ID,
  WATERSHED_SURVEY_LABELS_ID,
  WATERSHED_KNOWN_LINES_ID,
  WATERSHED_KNOWN_NODES_ID,
  WATERSHED_KNOWN_LABELS_ID,
  WATERSHED_CANDIDATES_ID,
];

export const WATERSHED_LEGEND: LegendItem[] = [
  { label: 'River / Stream (width = flow)', color: '#38bdf8', shape: 'line' },
  { label: 'Hydro Candidate', color: '#f59e0b', shape: 'circle' },
  { label: 'Known / Proposed Hydro Plant', color: KNOWN_COLOR, shape: 'circle' },
  { label: 'Bulk Water Candidate', color: '#06b6d4', shape: 'circle' },
  { label: 'Impounding Candidate', color: '#10b981', shape: 'circle' },
  { label: 'Dam Axis / Reservoir', color: '#2563eb', shape: 'swatch' },
];

/** Push live watershed overlay (candidates, upstream catchment filter, dam axis, reservoir) to the map. */
export function updateWatershedOverlay(map: maplibregl.Map): void {
  const src = map.getSource(WATERSHED_OVERLAY_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  src?.setData(waterOverlayGeoJson() as never);

  if (map.getLayer(WATERSHED_UPSTREAM_FILL_ID)) {
    const ids = getWaterState().delineation?.upstreamIds ?? [];
    if (ids.length > 0) {
      map.setFilter(WATERSHED_UPSTREAM_FILL_ID, ['in', ['get', 'id'], ['literal', ids]]);
    } else {
      map.setFilter(WATERSHED_UPSTREAM_FILL_ID, ['==', ['get', 'id'], -1]);
    }
  }
}

export const watershedLayer: TwinLayerDefinition = {
  id: 'watershed',
  name: 'Watersheds & Water Resources',
  description:
    'Synthesized river network (FABDEM + OSM), sub-catchments, mini-hydro / bulk-water / impounding candidates, and live reservoir inundation.',
  category: 'environment',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.9,
  legend: WATERSHED_LEGEND,
  pickableLayerIds: [WATERSHED_STREAMS_LINE_ID, WATERSHED_CANDIDATES_ID, WATERSHED_KNOWN_NODES_ID],
  maplibre(ctx) {
    const { map, visible, opacity } = ctx;
    if (!visible && !map.getSource(WATERSHED_STREAMS_SOURCE_ID)) return [];

    const originBase = getOriginAndBase();
    if (!map.getSource(WATERSHED_STREAMS_SOURCE_ID)) {
      map.addSource(WATERSHED_STREAMS_SOURCE_ID, {
        type: 'vector',
        url: `pmtiles://${originBase}data/_region/watershed/streams.pmtiles`,
      });
    }
    if (!map.getSource(WATERSHED_SUBCATCH_SOURCE_ID)) {
      map.addSource(WATERSHED_SUBCATCH_SOURCE_ID, {
        type: 'vector',
        url: `pmtiles://${originBase}data/_region/watershed/subcatchments.pmtiles`,
      });
    }
    if (!map.getSource(WATERSHED_OVERLAY_SOURCE_ID)) {
      map.addSource(WATERSHED_OVERLAY_SOURCE_ID, {
        type: 'geojson',
        data: waterOverlayGeoJson() as never,
      });
    }

    const visibility = visible ? 'visible' : 'none';
    const beforeBuildings = map.getLayer('buildings-3d') ? 'buildings-3d' : undefined;

    if (!map.getLayer(WATERSHED_SUBCATCH_FILL_ID)) {
      map.addLayer(
        {
          id: WATERSHED_SUBCATCH_FILL_ID,
          type: 'fill',
          source: WATERSHED_SUBCATCH_SOURCE_ID,
          'source-layer': 'subcatchments',
          layout: { visibility },
          paint: {
            'fill-color': '#0ea5e9',
            'fill-opacity': 0.04 * opacity,
          },
        },
        beforeBuildings
      );
      map.addLayer(
        {
          id: WATERSHED_SUBCATCH_LINE_ID,
          type: 'line',
          source: WATERSHED_SUBCATCH_SOURCE_ID,
          'source-layer': 'subcatchments',
          layout: { visibility },
          paint: {
            'line-color': '#38bdf8',
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 13, 1.0],
            'line-opacity': 0.28 * opacity,
          },
        },
        beforeBuildings
      );
      map.addLayer(
        {
          id: WATERSHED_UPSTREAM_FILL_ID,
          type: 'fill',
          source: WATERSHED_SUBCATCH_SOURCE_ID,
          'source-layer': 'subcatchments',
          filter: ['==', ['get', 'id'], -1],
          layout: { visibility },
          paint: {
            'fill-color': '#38bdf8',
            'fill-opacity': 0.28 * opacity,
          },
        },
        beforeBuildings
      );
      map.addLayer(
        {
          id: WATERSHED_STREAMS_LINE_ID,
          type: 'line',
          source: WATERSHED_STREAMS_SOURCE_ID,
          'source-layer': 'streams',
          layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'q50'], 0],
              0,
              '#7dd3fc',
              1,
              '#38bdf8',
              5,
              '#0284c7',
              20,
              '#1d4ed8',
            ],
            'line-width': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'ord'], 1],
              1,
              1.1,
              2,
              1.9,
              3,
              2.8,
              4,
              4.0,
              5,
              5.4,
            ],
            'line-opacity': 0.9 * opacity,
          },
        },
        beforeBuildings
      );
      map.addLayer({
        id: WATERSHED_RESERVOIR_FILL_ID,
        type: 'fill',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'reservoir'],
        layout: { visibility },
        paint: {
          'fill-color': '#2563eb',
          'fill-opacity': 0.52 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_RESERVOIR_LINE_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'reservoir'],
        layout: { visibility },
        paint: {
          'line-color': '#93c5fd',
          'line-width': 1.8,
          'line-opacity': 0.95 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_DAM_AXIS_LINE_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'dam-axis'],
        layout: { visibility, 'line-cap': 'round' },
        paint: {
          'line-color': '#f43f5e',
          'line-width': 4.2,
          'line-opacity': 0.98,
        },
      });
      map.addLayer({
        id: WATERSHED_DAM_VERTEX_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'dam-vertex'],
        layout: { visibility },
        paint: {
          'circle-radius': 5.5,
          'circle-color': '#fff1f2',
          'circle-stroke-color': '#f43f5e',
          'circle-stroke-width': 2.2,
        },
      });
      map.addLayer({
        id: WATERSHED_CAND_HEADRACE_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'cand-headrace'],
        layout: { visibility, 'line-cap': 'round' },
        paint: {
          'line-color': '#14b8a6',
          'line-width': 2.0,
          'line-dasharray': [2, 2],
          'line-opacity': 0.65 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_CAND_PENSTOCK_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'cand-penstock'],
        layout: { visibility, 'line-cap': 'round' },
        paint: {
          'line-color': '#f97316',
          'line-width': 2.6,
          'line-opacity': 0.78 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_HYDRO_HEADRACE_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'hydro-headrace'],
        layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#14b8a6',
          'line-width': 3.4,
          'line-dasharray': [2.2, 1.4],
          'line-opacity': 0.96,
        },
      });
      map.addLayer({
        id: WATERSHED_HYDRO_PENSTOCK_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'hydro-penstock'],
        layout: { visibility, 'line-cap': 'round' },
        paint: {
          'line-color': '#f97316',
          'line-width': 4.6,
          'line-opacity': 0.98,
        },
      });
      map.addLayer({
        id: WATERSHED_HYDRO_NODES_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: [
          'in',
          ['get', 'overlayKind'],
          ['literal', ['hydro-weir', 'hydro-forebay', 'hydro-powerhouse']],
        ],
        layout: { visibility },
        paint: {
          'circle-radius': 7,
          'circle-color': [
            'match',
            ['get', 'overlayKind'],
            'hydro-weir',
            '#06b6d4',
            'hydro-forebay',
            '#a855f7',
            '#22c55e',
          ],
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 2,
        },
      });
      map.addLayer({
        id: WATERSHED_HYDRO_LABELS_ID,
        type: 'symbol',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: [
          'in',
          ['get', 'overlayKind'],
          ['literal', ['hydro-weir', 'hydro-forebay', 'hydro-powerhouse']],
        ],
        layout: {
          visibility,
          'text-field': ['get', 'nodeLabel'],
          'text-size': 11,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
        },
        paint: {
          'text-color': '#f8fafc',
          'text-halo-color': '#090d16',
          'text-halo-width': 1.5,
        },
      });
      map.addLayer({
        id: WATERSHED_SURVEY_POINTS_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'survey-point'],
        layout: { visibility },
        paint: {
          'circle-radius': 2.2,
          'circle-color': '#f0abfc',
          'circle-opacity': 0.55,
        },
      });
      map.addLayer({
        id: WATERSHED_SURVEY_CORRIDOR_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'survey-corridor'],
        layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#e879f9',
          'line-width': 3.2,
          'line-opacity': 0.92,
        },
      });
      map.addLayer({
        id: WATERSHED_SURVEY_LANDMARKS_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'survey-landmark'],
        layout: { visibility },
        paint: {
          'circle-radius': 5.5,
          'circle-color': '#e879f9',
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.6,
        },
      });
      map.addLayer({
        id: WATERSHED_SURVEY_LABELS_ID,
        type: 'symbol',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'survey-landmark'],
        layout: {
          visibility,
          'text-field': ['get', 'nodeLabel'],
          'text-size': 10,
          'text-offset': [0, -1.2],
          'text-anchor': 'bottom',
        },
        paint: {
          'text-color': '#f5d0fe',
          'text-halo-color': '#090d16',
          'text-halo-width': 1.4,
        },
      });
      map.addLayer({
        id: WATERSHED_KNOWN_LINES_ID,
        type: 'line',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['in', ['get', 'overlayKind'], ['literal', ['known-headrace', 'known-penstock']]],
        layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': KNOWN_COLOR,
          'line-width': ['match', ['get', 'overlayKind'], 'known-penstock', 3.2, 2.4],
          'line-opacity': 0.9 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_KNOWN_NODES_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'known-node'],
        layout: { visibility },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4.5, 13, 7],
          'circle-color': KNOWN_COLOR,
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.6,
          'circle-opacity': 0.95 * opacity,
        },
      });
      map.addLayer({
        id: WATERSHED_KNOWN_LABELS_ID,
        type: 'symbol',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: ['==', ['get', 'overlayKind'], 'known-node'],
        minzoom: 11,
        layout: {
          visibility,
          'text-field': ['get', 'nodeLabel'],
          'text-size': 10.5,
          'text-offset': [0, 1.2],
          'text-anchor': 'top',
        },
        paint: {
          'text-color': '#ede9fe',
          'text-halo-color': '#090d16',
          'text-halo-width': 1.4,
        },
      });
      map.addLayer({
        id: WATERSHED_CANDIDATES_ID,
        type: 'circle',
        source: WATERSHED_OVERLAY_SOURCE_ID,
        filter: [
          'in',
          ['get', 'overlayKind'],
          ['literal', ['cand-hydro', 'cand-bulk', 'cand-impound']],
        ],
        layout: { visibility },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4.5, 13, 7.5],
          'circle-color': [
            'match',
            ['get', 'overlayKind'],
            'cand-hydro',
            '#f59e0b',
            'cand-bulk',
            '#06b6d4',
            '#10b981',
          ],
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.6,
          'circle-opacity': 0.95 * opacity,
        },
      });
    } else {
      for (const id of ALL_LAYER_IDS) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', visibility);
        }
      }
    }

    updateWatershedOverlay(map);
    return [WATERSHED_STREAMS_LINE_ID, WATERSHED_CANDIDATES_ID, WATERSHED_KNOWN_NODES_ID];
  },
};
