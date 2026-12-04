import type { HeatmapLayerSpecification } from 'maplibre-gl';
import type { LegendItem, SocioHeatmapMetric, TwinLayerDefinition } from '../types';
import type { Theme } from '../../theme/palette';
import { SOCIO_HEATMAP_METRICS, heatRamp, socioHeatmapMetricInfo, type SocioHeatmapMetricInfo } from './heatMetrics';
import { regionFile } from '../../utils/regionTiles';
import { BUILDINGS_MASS_SOURCE_ID } from './buildingsLayer';
import { dataOriginAndBase } from '../../utils/appBase';

export { SOCIO_HEATMAP_METRICS, socioHeatmapMetricInfo, type SocioHeatmapMetricInfo };

/**
 * Kernel-density heatmap of the NOSEPT 2022 per-building estimates, summed per grid cell by
 * scripts/build_region_tiles.py into the region mass tiles: `heat_lo` (400 m cell centres, z8-11) and
 * `heat` (100 m cell centres, z12-14, overzoomed beyond).
 */

const getOriginAndBase = dataOriginAndBase;

export const SOCIO_HEATMAP_LAYER_ID = 'socio-heatmap';
export const SOCIO_HEATMAP_LO_LAYER_ID = 'socio-heatmap-lo';

const withAlpha = (hex: string, a: number) =>
  `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;

/** Paint for one of the two heatmap layers (grid 'hi' = 100 m cells, 'lo' = 400 m cells). */
export function buildSocioHeatmapPaint(
  metric: SocioHeatmapMetric | undefined,
  grid: 'hi' | 'lo',
  theme: Theme,
  opacity: number
): Record<string, unknown> {
  const info = socioHeatmapMetricInfo(metric);
  const colors = heatRamp(info.value, theme, 4);
  return {
    // Cell sum normalised by the metric's scale, capped at 1.
    'heatmap-weight': ['min', 1, ['/', ['coalesce', ['get', info.value], 0], info.scale[grid]]],
    'heatmap-intensity':
      grid === 'lo'
        ? ['interpolate', ['linear'], ['zoom'], 8, 0.8, 12, 1.4]
        : ['interpolate', ['linear'], ['zoom'], 12, 1, 15, 1.6, 18, 2.2],
    'heatmap-radius':
      grid === 'lo'
        ? ['interpolate', ['exponential', 2], ['zoom'], 7, 6, 12, 40]
        : ['interpolate', ['exponential', 2], ['zoom'], 12, 14, 15, 60, 18, 240],
    'heatmap-color': [
      'interpolate',
      ['linear'],
      ['heatmap-density'],
      0,
      'rgba(0, 0, 0, 0)',
      0.15,
      withAlpha(colors[0], 0.5),
      0.4,
      withAlpha(colors[1], 0.7),
      0.7,
      withAlpha(colors[2], 0.85),
      1,
      withAlpha(colors[3], 0.95),
    ],
    'heatmap-opacity': opacity,
  };
}

export function getSocioHeatmapLegend(metric: SocioHeatmapMetric | undefined, theme: Theme): LegendItem[] {
  const info = socioHeatmapMetricInfo(metric);
  const colors = heatRamp(info.value, theme, 4);
  return [
    { label: `${info.label}: few`, color: colors[0], shape: 'circle' },
    { label: 'Some', color: colors[1], shape: 'circle' },
    { label: `Many ${info.unit} (estimate)`, color: colors[3], shape: 'circle' },
  ];
}

export const socioHeatmapLayer: TwinLayerDefinition = {
  id: 'socio-heatmap',
  name: 'Household & Facility Heatmap',
  description:
    'Kernel density of figures observed on buildings: residents, people in buildings without night light, and hospital ' +
    'beds. Figures published only per LGU, utility or province are in the Lens map instead. Needs the province-wide ' +
    'region tiles; shows nothing where they are not deployed.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.85,
  legend: getSocioHeatmapLegend('res', 'dark'),
  maplibre(ctx) {
    const { map, visible, opacity, theme, socioHeatmapMetric } = ctx;
    const massUrl = regionFile('mass');
    if (!massUrl) return [];
    if (!map.getSource(BUILDINGS_MASS_SOURCE_ID)) {
      map.addSource(BUILDINGS_MASS_SOURCE_ID, { type: 'vector', url: `pmtiles://${getOriginAndBase()}${massUrl}` });
    }
    const visibility = visible ? 'visible' : 'none';
    for (const [id, sourceLayer, grid, minzoom, maxzoom] of [
      [SOCIO_HEATMAP_LO_LAYER_ID, 'heat_lo', 'lo', 7, 12],
      [SOCIO_HEATMAP_LAYER_ID, 'heat', 'hi', 12, 24],
    ] as const) {
      const paint = buildSocioHeatmapPaint(socioHeatmapMetric, grid, theme, opacity);
      if (!map.getLayer(id)) {
        map.addLayer({
          id,
          type: 'heatmap',
          source: BUILDINGS_MASS_SOURCE_ID,
          'source-layer': sourceLayer,
          minzoom,
          maxzoom,
          layout: { visibility },
          paint: paint as HeatmapLayerSpecification['paint'],
        });
      } else {
        map.setLayoutProperty(id, 'visibility', visibility);
        for (const [k, v] of Object.entries(paint)) map.setPaintProperty(id, k, v);
      }
    }
    return [];
  },
};
