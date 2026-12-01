import type { TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import { overlaySource } from '../../utils/regionTiles';
import { SURGE_COLORS } from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';

export const HAZARD_SURGE_SOURCE_ID = 'bacolod-hazard-surge';
export const HAZARD_SURGE_FILL_ID = 'hazard-surge-fill';
export const HAZARD_SURGE_LINE_ID = 'hazard-surge-line';

/**
 * Project NOAH storm surge advisories (ODbL, UP Resilience Institute). Each advisory polygon is the area
 * reached at that surge height and they are nested, so translucent fills stack: the status colours run from
 * red (reached by a smaller, more likely surge) to amber (only by the largest).
 */
export const hazardSurgeLayer: TwinLayerDefinition = {
  id: 'hazard-surge',
  name: 'Storm Surge Hazard',
  description:
    'Areas reached by modelled storm surge of 2-3 m up to over 5 m (Project NOAH, ODbL). Modelled hazard, not a forecast.',
  category: 'environment',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.55,
  legend: [
    { label: 'Reached by 2-3 m surge', color: SURGE_COLORS[1], shape: 'swatch' },
    { label: 'Reached by 3-4 m', color: SURGE_COLORS[2], shape: 'swatch' },
    { label: 'Reached by 4-5 m', color: SURGE_COLORS[3], shape: 'swatch' },
    { label: 'Reached by over 5 m', color: SURGE_COLORS[4], shape: 'swatch' },
  ],
  maplibre(ctx) {
    const { map, visible, opacity } = ctx;
    const base = DATA_BASE;
    const overlay = overlaySource('hazards', placeFile('hazards.geojson'), base);
    // Hidden by default: add the source only once the layer is first switched on.
    if (!visible && !map.getSource(HAZARD_SURGE_SOURCE_ID)) return [];
    if (!map.getSource(HAZARD_SURGE_SOURCE_ID)) {
      map.addSource(HAZARD_SURGE_SOURCE_ID, overlay.source);
    }
    const visibility = visible ? 'visible' : 'none';
    const beforeId = map.getLayer('roads-line')
      ? 'roads-line'
      : map.getLayer('buildings-3d')
        ? 'buildings-3d'
        : undefined;

    if (!map.getLayer(HAZARD_SURGE_FILL_ID)) {
      map.addLayer(
        {
          id: HAZARD_SURGE_FILL_ID,
          type: 'fill',
          source: HAZARD_SURGE_SOURCE_ID,
          ...overlay.sourceLayer,
          filter: ['in', ['get', 'hazard'], ['literal', ['surge_ssa1', 'surge_ssa2', 'surge_ssa3', 'surge_ssa4']]],
          layout: { visibility },
          paint: {
            'fill-color': [
              'match',
              ['get', 'hazard'],
              'surge_ssa1', SURGE_COLORS[1],
              'surge_ssa2', SURGE_COLORS[2],
              'surge_ssa3', SURGE_COLORS[3],
              SURGE_COLORS[4],
            ],
            'fill-opacity': opacity * 0.45,
          },
        },
        beforeId
      );
      map.addLayer(
        {
          id: HAZARD_SURGE_LINE_ID,
          type: 'line',
          source: HAZARD_SURGE_SOURCE_ID,
          ...overlay.sourceLayer,
          filter: ['==', ['get', 'hazard'], 'surge_ssa4'],
          layout: { visibility },
          paint: { 'line-color': SURGE_COLORS[4], 'line-width': 1, 'line-opacity': opacity },
        },
        beforeId
      );
    } else {
      map.setLayoutProperty(HAZARD_SURGE_FILL_ID, 'visibility', visibility);
      map.setLayoutProperty(HAZARD_SURGE_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(HAZARD_SURGE_FILL_ID, 'fill-opacity', opacity * 0.45);
      map.setPaintProperty(HAZARD_SURGE_LINE_ID, 'line-opacity', opacity);
    }
    return [];
  },
};
