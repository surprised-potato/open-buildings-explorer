import type { TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import { overlaySource } from '../../utils/regionTiles';
import { DATA_BASE } from '../../utils/appBase';

export const CAMPUSES_SOURCE_ID = 'campuses';
export const CAMPUSES_FILL_ID = 'campuses-fill';
export const CAMPUSES_LINE_ID = 'campuses-line';
export const CAMPUSES_LABEL_ID = 'campuses-label';
export const CAMPUSES_SELECTED_FILL_ID = 'campuses-selected-fill';
export const CAMPUSES_SELECTED_GLOW_ID = 'campuses-selected-glow';
export const CAMPUSES_SELECTED_LINE_ID = 'campuses-selected-line';

const CATEGORY_COLORS: [string, string, string][] = [
  ['school', '#f59e0b', 'School'],
  ['higher_ed', '#8b5cf6', 'College / university'],
  ['mall', '#ec4899', 'Mall / department store'],
  ['sugar_mill', '#10b981', 'Sugar mill / mill site'],
  ['hospital', '#ef4444', 'Hospital'],
];
const COLOR_MATCH = ['match', ['get', 'category'], ...CATEGORY_COLORS.flatMap(([k, c]) => [k, c]), '#94a3b8'];

/**
 * Campuses: schools, colleges, malls, sugar mills and hospitals (campuses.geojson, scripts/build_campuses.py).
 * Outlines come from OpenStreetMap; every building inside an outline is assigned to that campus.
 */
export const campusesLayer: TwinLayerDefinition = {
  id: 'campuses',
  name: 'Campuses',
  description:
    'Schools, colleges, malls, sugar mills and hospitals. Outlines are mapped in OpenStreetMap; the buildings inside each are assigned to it.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.7,
  legend: [
    ...CATEGORY_COLORS.map(([, color, label]) => ({ label, color, shape: 'swatch' as const })),
  ],
  pickableLayerIds: [CAMPUSES_FILL_ID],
  maplibre(ctx) {
    const { map, visible, opacity, theme, selectedFeature } = ctx;
    const overlay = overlaySource('campuses', placeFile('campuses.geojson'), DATA_BASE);
    if (!visible && !map.getSource(CAMPUSES_SOURCE_ID)) return [];
    if (!map.getSource(CAMPUSES_SOURCE_ID)) map.addSource(CAMPUSES_SOURCE_ID, overlay.source);
    const visibility = visible ? 'visible' : 'none';
    if (!map.getLayer(CAMPUSES_FILL_ID)) {
      map.addLayer({
        id: CAMPUSES_FILL_ID,
        type: 'fill',
        source: CAMPUSES_SOURCE_ID,
        ...overlay.sourceLayer,
        layout: { visibility },
        paint: {
          'fill-color': COLOR_MATCH as never,
          'fill-opacity': 0.22,
        },
      });
      map.addLayer({
        id: CAMPUSES_LINE_ID,
        type: 'line',
        source: CAMPUSES_SOURCE_ID,
        ...overlay.sourceLayer,
        layout: { visibility },
        paint: { 'line-color': COLOR_MATCH as never, 'line-width': 2, 'line-opacity': opacity },
      });
      map.addLayer({
        id: CAMPUSES_LABEL_ID,
        type: 'symbol',
        source: CAMPUSES_SOURCE_ID,
        ...overlay.sourceLayer,
        minzoom: 14,
        layout: {
          visibility,
          'text-field': ['get', 'name'] as never,
          'text-size': 11,
          'text-font': ['Noto Sans Regular'],
          'symbol-placement': 'point',
        },
        paint: { 'text-color': '#f8fafc', 'text-halo-color': '#0f172a', 'text-halo-width': 1.5, 'text-opacity': opacity },
      });
      const none = ['==', ['get', 'id'], ''];
      map.addLayer({ id: CAMPUSES_SELECTED_FILL_ID, type: 'fill', source: CAMPUSES_SOURCE_ID, ...overlay.sourceLayer,
        filter: none as never, layout: { visibility: 'none' }, paint: { 'fill-color': '#fde047', 'fill-opacity': 0.28 } });
      map.addLayer({ id: CAMPUSES_SELECTED_GLOW_ID, type: 'line', source: CAMPUSES_SOURCE_ID, ...overlay.sourceLayer,
        filter: none as never, layout: { visibility: 'none', 'line-join': 'round' },
        paint: { 'line-color': '#fde047', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7, 15, 12], 'line-blur': 6, 'line-opacity': 0.5 } });
      map.addLayer({ id: CAMPUSES_SELECTED_LINE_ID, type: 'line', source: CAMPUSES_SOURCE_ID, ...overlay.sourceLayer,
        filter: none as never, layout: { visibility: 'none', 'line-join': 'round' },
        paint: { 'line-color': '#fde047', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.8, 15, 4.5], 'line-opacity': 0.98 } });
    } else {
      for (const id of [CAMPUSES_FILL_ID, CAMPUSES_LINE_ID, CAMPUSES_LABEL_ID]) {
        map.setLayoutProperty(id, 'visibility', visibility);
      }
      map.setPaintProperty(CAMPUSES_LINE_ID, 'line-opacity', opacity);
      map.setPaintProperty(CAMPUSES_LABEL_ID, 'text-opacity', opacity);
    }
    // Highlight the campus picked in the inspector (same look as a selected barangay).
    const selectedId = selectedFeature?.layerId === 'campuses' ? String(selectedFeature.properties?.id ?? '') : '';
    const selVis = visible && selectedId ? 'visible' : 'none';
    const selFilter = ['==', ['get', 'id'], selectedId] as never;
    const glow = theme === 'light' ? '#f59e0b' : '#fde047';
    const stroke = theme === 'light' ? '#d97706' : '#fde047';
    for (const id of [CAMPUSES_SELECTED_FILL_ID, CAMPUSES_SELECTED_GLOW_ID, CAMPUSES_SELECTED_LINE_ID]) {
      map.setFilter(id, selFilter);
      map.setLayoutProperty(id, 'visibility', selVis);
    }
    map.setPaintProperty(CAMPUSES_SELECTED_FILL_ID, 'fill-color', glow);
    map.setPaintProperty(CAMPUSES_SELECTED_GLOW_ID, 'line-color', glow);
    map.setPaintProperty(CAMPUSES_SELECTED_LINE_ID, 'line-color', stroke);
    return [CAMPUSES_FILL_ID];
  },
};
