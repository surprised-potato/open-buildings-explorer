import type { TwinLayerDefinition } from '../types';

export const UNELECTRIFIED_SOURCE_ID = 'unelectrified-clusters';
export const UNELECTRIFIED_FILL_ID = 'unelectrified-clusters-fill';
export const UNELECTRIFIED_LINE_ID = 'unelectrified-clusters-line';

/**
 * Province-wide 250 m cells holding buildings that look dark at night in HREA 2020 (VIIRS-based
 * electrification estimate): public/data/_region/unelectrified_clusters.geojson, written by
 * scripts/estimate_building_electrification.py per LGU and merged by scripts/build_region_unelectrified.py.
 * Fill = people in those buildings (census-matched or WorldPop, following the population estimate switch);
 * red outline = mostly over 1 km from any lit settlement.
 */
export const unelectrifiedLayer: TwinLayerDefinition = {
  id: 'unelectrified-clusters',
  name: 'Likely Unelectrified Areas',
  description:
    'Buildings that look dark at night in HREA 2020 (night-time satellite light), grouped in 250 m cells across the province. Fill = people living there; red outline = over 1 km from any lit settlement. Candidates for field checks: homes with a few bulbs or solar can look dark, and buildings from after 2020 are left out.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.75,
  legend: [
    { label: 'Under 10 people', color: '#93c5fd', shape: 'swatch' },
    { label: '10–49', color: '#3b82f6', shape: 'swatch' },
    { label: '50–199', color: '#8b5cf6', shape: 'swatch' },
    { label: '200+', color: '#db2777', shape: 'swatch' },
    { label: 'Remote (1 km+ from light)', color: '#ef4444', shape: 'line' },
  ],
  maplibre(ctx) {
    const { map, visible, opacity, populationSource } = ctx;
    const base = import.meta.env?.BASE_URL ?? '/';
    if (!map.getSource(UNELECTRIFIED_SOURCE_ID)) {
      map.addSource(UNELECTRIFIED_SOURCE_ID, {
        type: 'geojson',
        data: `${base}data/_region/unelectrified_clusters.geojson`,
      });
    }
    const visibility = visible ? 'visible' : 'none';
    const people = ['coalesce', ['get', populationSource === 'worldpop' ? 'people_wp' : 'people_psa'], 0];
    const fill = ['step', people, '#93c5fd', 10, '#3b82f6', 50, '#8b5cf6', 200, '#db2777'];
    const line = ['case', ['==', ['get', 'remote'], true], '#ef4444', 'rgba(148,163,184,0.6)'];
    const belowBuildings = map.getLayer('buildings-3d') ? 'buildings-3d' : undefined;
    if (!map.getLayer(UNELECTRIFIED_FILL_ID)) {
      map.addLayer(
        {
          id: UNELECTRIFIED_FILL_ID,
          type: 'fill',
          source: UNELECTRIFIED_SOURCE_ID,
          layout: { visibility },
          paint: { 'fill-color': fill as never, 'fill-opacity': opacity * 0.6 },
        },
        belowBuildings
      );
      map.addLayer(
        {
          id: UNELECTRIFIED_LINE_ID,
          type: 'line',
          source: UNELECTRIFIED_SOURCE_ID,
          layout: { visibility },
          paint: {
            'line-color': line as never,
            // Thin at province zoom so the people colours stay readable; full width when zoomed in.
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              9,
              ['case', ['==', ['get', 'remote'], true], 0.3, 0],
              13,
              ['case', ['==', ['get', 'remote'], true], 1.8, 0.6],
            ] as never,
            'line-opacity': opacity,
          },
        },
        belowBuildings
      );
    } else {
      map.setLayoutProperty(UNELECTRIFIED_FILL_ID, 'visibility', visibility);
      map.setLayoutProperty(UNELECTRIFIED_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(UNELECTRIFIED_FILL_ID, 'fill-color', fill);
      map.setPaintProperty(UNELECTRIFIED_FILL_ID, 'fill-opacity', opacity * 0.6);
      map.setPaintProperty(UNELECTRIFIED_LINE_ID, 'line-opacity', opacity);
    }
    return [UNELECTRIFIED_FILL_ID];
  },
};
