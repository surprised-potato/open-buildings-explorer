import type { HeatmapLayerSpecification } from 'maplibre-gl';
import type { LegendItem, SocioHeatmapMetric, TwinLayerDefinition } from '../types';
import { seqSteps, SEQ_ORANGE, type Theme } from '../../theme/palette';
import { regionFile } from '../../utils/regionTiles';
import { BUILDINGS_MASS_SOURCE_ID } from './buildingsLayer';
import { APP_BASE } from '../../utils/appBase';

/**
 * Kernel-density heatmap of the NOSEPT 2022 per-building estimates, summed per grid cell by
 * scripts/build_region_tiles.py into the region mass tiles: `heat_lo` (400 m cell centres, z8-11) and
 * `heat` (100 m cell centres, z12-14, overzoomed beyond).
 */

export interface SocioHeatmapMetricInfo {
  value: SocioHeatmapMetric;
  label: string;
  /** What one unit of the field counts, for the legend. */
  unit: string;
  /** Cell sum that saturates the weight (about the 95th percentile of non-zero cells), per grid. */
  scale: { hi: number; lo: number };
}

export const SOCIO_HEATMAP_METRICS: SocioHeatmapMetricInfo[] = [
  { value: 'poor', label: 'Poor households', unit: 'households below the poverty line', scale: { hi: 6, lo: 20 } },
  { value: 'car', label: 'Cars', unit: 'private cars', scale: { hi: 8, lo: 27 } },
  { value: 'moto', label: 'Motorcycles', unit: 'private motorcycles', scale: { hi: 6, lo: 22 } },
  { value: 'nopipe', label: 'No piped water', unit: 'households without a level-3 connection', scale: { hi: 13, lo: 51 } },
  { value: 'nosan', label: 'No basic sanitation', unit: 'households without basic sanitation', scale: { hi: 7, lo: 24 } },
  { value: 'pup', label: 'School pupils', unit: 'enrolled pupils', scale: { hi: 1300, lo: 1700 } },
  { value: 'bed', label: 'Hospital beds', unit: 'hospital beds', scale: { hi: 100, lo: 150 } },
];

function getOriginAndBase(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:5173';
  return `${origin}${APP_BASE}`;
}

export const SOCIO_HEATMAP_LAYER_ID = 'socio-heatmap';
export const SOCIO_HEATMAP_LO_LAYER_ID = 'socio-heatmap-lo';

/** Ramp per metric: blue for people and vehicles, orange for deprivation (poverty, unserved households). */
function ramp(metric: SocioHeatmapMetric, theme: Theme): string[] {
  const deprivation = metric === 'poor' || metric === 'nopipe' || metric === 'nosan';
  return deprivation ? seqSteps(4, theme, SEQ_ORANGE) : seqSteps(4, theme);
}

const withAlpha = (hex: string, a: number) =>
  `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;

export function socioHeatmapMetricInfo(metric: SocioHeatmapMetric | undefined): SocioHeatmapMetricInfo {
  return SOCIO_HEATMAP_METRICS.find((m) => m.value === metric) ?? SOCIO_HEATMAP_METRICS[0];
}

/** Paint for one of the two heatmap layers (grid 'hi' = 100 m cells, 'lo' = 400 m cells). */
export function buildSocioHeatmapPaint(
  metric: SocioHeatmapMetric | undefined,
  grid: 'hi' | 'lo',
  theme: Theme,
  opacity: number
): Record<string, unknown> {
  const info = socioHeatmapMetricInfo(metric);
  const colors = ramp(info.value, theme);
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
  const colors = ramp(info.value, theme);
  return [
    { label: `${info.label}: few`, color: colors[0], shape: 'circle' },
    { label: 'Some', color: colors[1], shape: 'circle' },
    { label: `Many ${info.unit} (NOSEPT 2022 estimate)`, color: colors[3], shape: 'circle' },
  ];
}

export const socioHeatmapLayer: TwinLayerDefinition = {
  id: 'socio-heatmap',
  name: 'Household & Facility Heatmap',
  description:
    'Kernel density of NOSEPT 2022 estimates: poor households, cars, motorcycles, households without piped water ' +
    'or basic sanitation, school pupils and hospital beds. Needs the province-wide region tiles; shows nothing ' +
    'where they are not deployed.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.85,
  legend: getSocioHeatmapLegend('poor', 'dark'),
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
