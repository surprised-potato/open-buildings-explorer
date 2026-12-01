import type { TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import { overlaySource } from '../../utils/regionTiles';
import { yearColors } from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';

export const NEW_SITES_SOURCE_ID = 'new-building-sites';
export const NEW_SITES_EXTRUDE_ID = 'new-building-sites-3d';
export const NEW_SITES_LINE_ID = 'new-building-sites-line';

/** Same year colours as the buildings' "Year built" mode (codes 2..8 = 2017..2023). */
const YEARS = [2017, 2018, 2019, 2020, 2021, 2022, 2023];
const YEAR_HEX = yearColors('dark').slice(2);
const YEAR_COLORS = YEARS.flatMap((y, i) => [y, YEAR_HEX[i]]);

/**
 * Building sites that appear in Google Open Buildings 2.5D Temporal (Sentinel-2, 2016-2023) after 2016
 * where no mapped footprint exists (new_building_sites.geojson, scripts/estimate_building_first_seen.py).
 * Drawn as translucent blocks at the model's 2023 height, coloured by the year first seen. To see when the
 * mapped buildings themselves appeared, use the buildings' "Year built" colour mode.
 */
export const newBuildingsLayer: TwinLayerDefinition = {
  id: 'new-building-sites',
  name: 'New Building Sites',
  description:
    'Built-up patches first seen 2017-2023 in Google Open Buildings 2.5D Temporal (10 m Sentinel-2) with no mapped footprint yet. Estimate: 4 m pixels, not exact outlines. Buildings colour mode "Year built" shows when mapped buildings appeared.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.8,
  legend: [
    ...YEARS.map((y, i) => ({ label: i === 0 ? `First seen ${y}` : String(y), color: YEAR_HEX[i], shape: 'swatch' as const })),
  ],
  maplibre(ctx) {
    const { map, visible, opacity } = ctx;
    const base = DATA_BASE;
    const overlay = overlaySource('new_sites', placeFile('new_building_sites.geojson'), base);
    // Hidden by default: add the source only once the layer is first switched on.
    if (!visible && !map.getSource(NEW_SITES_SOURCE_ID)) return [];
    if (!map.getSource(NEW_SITES_SOURCE_ID)) {
      map.addSource(NEW_SITES_SOURCE_ID, overlay.source);
    }
    const visibility = visible ? 'visible' : 'none';
    const color = ['match', ['get', 'first_year'], ...YEAR_COLORS, YEAR_HEX[YEAR_HEX.length - 1]];
    if (!map.getLayer(NEW_SITES_EXTRUDE_ID)) {
      map.addLayer({
        id: NEW_SITES_EXTRUDE_ID,
        type: 'fill-extrusion',
        source: NEW_SITES_SOURCE_ID,
          ...overlay.sourceLayer,
        layout: { visibility },
        paint: {
          'fill-extrusion-color': color as never,
          'fill-extrusion-height': ['max', 3, ['coalesce', ['get', 'height_m'], 4]] as never,
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': opacity * 0.7,
        },
      });
      map.addLayer({
        id: NEW_SITES_LINE_ID,
        type: 'line',
        source: NEW_SITES_SOURCE_ID,
          ...overlay.sourceLayer,
        layout: { visibility },
        paint: { 'line-color': color as never, 'line-width': 1.5, 'line-opacity': opacity },
      });
    } else {
      map.setLayoutProperty(NEW_SITES_EXTRUDE_ID, 'visibility', visibility);
      map.setLayoutProperty(NEW_SITES_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(NEW_SITES_EXTRUDE_ID, 'fill-extrusion-opacity', opacity * 0.7);
      map.setPaintProperty(NEW_SITES_LINE_ID, 'line-opacity', opacity);
    }
    return [];
  },
};
