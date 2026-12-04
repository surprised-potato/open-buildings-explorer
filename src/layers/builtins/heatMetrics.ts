import type { ExpressionSpecification } from 'maplibre-gl';
import type { LegendItem, SocioHeatmapMetric } from '../types';
import { NEUTRAL, seqSteps, SEQ_ORANGE, type Theme } from '../../theme/palette';

/**
 * The per-building metrics behind the heatmap layer. Each one is drawn twice: as a kernel-density field
 * (summed per grid cell by scripts/build_region_tiles.py) and, while the heatmap is on, as the colour of
 * every building (the same value baked into the building tile under the metric's own property name).
 */

export interface SocioHeatmapMetricInfo {
  value: SocioHeatmapMetric;
  label: string;
  /** What one unit of the field counts, for the legend. */
  unit: string;
  /** Cell sum that saturates the weight (about the 95th percentile of non-zero cells), per grid. */
  scale: { hi: number; lo: number };
  /** Per-building value where each of the 4 higher colours starts (the first colour is any value above 0). */
  buildingStops: number[];
  /** Short label for a building value, for the legend. */
  format: (v: number) => string;
}

const dec = (v: number) => String(v);
const grouped = (v: number) => v.toLocaleString('en-US');

// Figures published only per LGU, utility or province (poverty, vehicles, water, sanitation, enrolment, kWh) are not
// spread onto buildings, so they have no heatmap: see the Lens map for them at their own unit.
// The scales are the cell sums' 95th percentile on the rebuilt tiles; the stops are the building quantiles.
export const SOCIO_HEATMAP_METRICS: SocioHeatmapMetricInfo[] = [
  { value: 'res', label: 'Residents', unit: 'residents (barangay census placed by WorldPop)', scale: { hi: 120, lo: 900 }, buildingStops: [3, 6, 12, 30], format: dec },
  { value: 'dark', label: 'People in dark buildings', unit: 'residents of buildings without night light (HREA 2020)', scale: { hi: 40, lo: 250 }, buildingStops: [3, 6, 12, 30], format: dec },
  { value: 'bed', label: 'Hospital beds', unit: 'hospital beds', scale: { hi: 100, lo: 150 }, buildingStops: [25, 50, 100, 200], format: grouped },
];

export function socioHeatmapMetricInfo(metric: SocioHeatmapMetric | undefined): SocioHeatmapMetricInfo {
  return SOCIO_HEATMAP_METRICS.find((m) => m.value === metric) ?? SOCIO_HEATMAP_METRICS[0];
}

/** Ramp of n steps per metric: blue for people and beds, orange for people without night light. */
export function heatRamp(metric: SocioHeatmapMetric, theme: Theme, n: number): string[] {
  const orange = metric === 'dark';
  return orange ? seqSteps(n, theme, SEQ_ORANGE) : seqSteps(n, theme);
}

/** Colour of a building from its baked value of the metric (property named after the metric); grey where it has none. */
export function buildSocioBuildingColor(metric: SocioHeatmapMetric | undefined, theme: Theme): ExpressionSpecification {
  const info = socioHeatmapMetricInfo(metric);
  const colors = heatRamp(info.value, theme, 5);
  return [
    'step',
    ['coalesce', ['get', info.value], 0],
    NEUTRAL.none(theme),
    0.05,
    colors[0],
    ...info.buildingStops.flatMap((s, i) => [s, colors[i + 1]]),
  ] as unknown as ExpressionSpecification;
}

export function getSocioBuildingLegend(metric: SocioHeatmapMetric | undefined, theme: Theme): LegendItem[] {
  const info = socioHeatmapMetricInfo(metric);
  const colors = heatRamp(info.value, theme, 5);
  const s = info.buildingStops;
  const f = info.format;
  return [
    { label: `${info.label}: none`, color: NEUTRAL.none(theme), shape: 'swatch' },
    { label: `Under ${f(s[0])}`, color: colors[0], shape: 'swatch' },
    { label: `${f(s[0])} to ${f(s[1])}`, color: colors[1], shape: 'swatch' },
    { label: `${f(s[1])} to ${f(s[2])}`, color: colors[2], shape: 'swatch' },
    { label: `${f(s[2])} to ${f(s[3])}`, color: colors[3], shape: 'swatch' },
    { label: `${f(s[3])} or more per building`, color: colors[4], shape: 'swatch' },
  ];
}
