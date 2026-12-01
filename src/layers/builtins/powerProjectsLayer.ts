import type { TwinLayerDefinition } from '../types';
import { DATA_BASE } from '../../utils/appBase';
import { POWER_FUEL_COLORS } from '../../theme/palette';

export const POWER_PROJECTS_SOURCE_ID = 'power-projects';
export const POWER_PROJECTS_POINT_ID = 'power-projects-point';
export const POWER_PROJECTS_LABEL_ID = 'power-projects-label';

const STATUS_RING: Array<[string, string, string]> = [
  ['testing', '#16a34a', 'Testing and commissioning'],
  ['construction', '#f59e0b', 'Under construction'],
  ['proposed', '#94a3b8', 'Committed or proposed'],
];

/**
 * Planned and under-construction power projects (DOE "committed power projects", Visayas, Aug 2024):
 * public/data/_region/power_projects.geojson from scripts/build_power_plants.py. Only projects with a known
 * site are drawn (the build report lists the rest). Fill colour is the fuel; the ring shows the status.
 */
export const powerProjectsLayer: TwinLayerDefinition = {
  id: 'power-projects',
  name: 'Power Projects',
  description:
    'Planned and under-construction power projects (solar, wind, biomass, geothermal, battery) from the DOE committed-projects list, Aug 2024. Fill = fuel, ring = status. Only projects with a known site are shown.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.9,
  legend: [
    ...STATUS_RING.map(([, color, label]) => ({ label, color, shape: 'circle' as const })),
    { label: 'Fill colour = fuel (see Power Grid legend)', color: POWER_FUEL_COLORS.solar, shape: 'swatch' as const },
  ],
  pickableLayerIds: [POWER_PROJECTS_POINT_ID],
  maplibre(ctx) {
    const { map, visible, opacity } = ctx;
    if (!visible && !map.getSource(POWER_PROJECTS_SOURCE_ID)) return [];
    if (!map.getSource(POWER_PROJECTS_SOURCE_ID)) {
      map.addSource(POWER_PROJECTS_SOURCE_ID, { type: 'geojson', data: `${DATA_BASE}data/_region/power_projects.geojson` });
    }
    const visibility = visible ? 'visible' : 'none';
    if (!map.getLayer(POWER_PROJECTS_POINT_ID)) {
      map.addLayer({
        id: POWER_PROJECTS_POINT_ID,
        type: 'circle',
        source: POWER_PROJECTS_SOURCE_ID,
        layout: { visibility },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['coalesce', ['to-number', ['get', 'capacity_mw']], 10], 0, 6, 50, 9, 200, 15] as never,
          'circle-color': ['match', ['get', 'fuel'], ...Object.entries(POWER_FUEL_COLORS).flat(), '#94a3b8'] as never,
          'circle-stroke-color': ['match', ['get', 'status'], ...STATUS_RING.flatMap(([k, c]) => [k, c]), '#94a3b8'] as never,
          'circle-stroke-width': 3,
          'circle-opacity': opacity,
          'circle-stroke-opacity': opacity,
        },
      });
      map.addLayer({
        id: POWER_PROJECTS_LABEL_ID,
        type: 'symbol',
        source: POWER_PROJECTS_SOURCE_ID,
        minzoom: 10,
        layout: {
          visibility,
          'text-field': ['concat', ['get', 'name'], ' · ', ['to-string', ['get', 'capacity_mw']], ' MW'] as never,
          'text-size': 11,
          'text-font': ['Noto Sans Regular'],
          'text-offset': [0, 1.6],
          'text-anchor': 'top',
        },
        paint: { 'text-color': '#f8fafc', 'text-halo-color': '#0f172a', 'text-halo-width': 1.5, 'text-opacity': opacity },
      });
    } else {
      for (const id of [POWER_PROJECTS_POINT_ID, POWER_PROJECTS_LABEL_ID]) map.setLayoutProperty(id, 'visibility', visibility);
      map.setPaintProperty(POWER_PROJECTS_POINT_ID, 'circle-opacity', opacity);
      map.setPaintProperty(POWER_PROJECTS_POINT_ID, 'circle-stroke-opacity', opacity);
      map.setPaintProperty(POWER_PROJECTS_LABEL_ID, 'text-opacity', opacity);
    }
    return [POWER_PROJECTS_POINT_ID];
  },
};
