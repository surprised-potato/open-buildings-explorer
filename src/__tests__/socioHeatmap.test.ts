import { describe, expect, it } from 'vitest';
import { buildSocioBuildingColor, getSocioBuildingLegend } from '../layers/builtins/heatMetrics';
import {
  SOCIO_HEATMAP_METRICS,
  buildSocioHeatmapPaint,
  getSocioHeatmapLegend,
  socioHeatmapLayer,
} from '../layers/builtins/socioHeatmapLayer';

describe('socio heatmap layer', () => {
  it('covers the seven NOSEPT metrics and modelled electricity use', () => {
    expect(SOCIO_HEATMAP_METRICS.map((m) => m.value)).toEqual(['poor', 'car', 'moto', 'nopipe', 'nosan', 'pup', 'bed', 'kwh']);
    expect(socioHeatmapLayer.defaultVisible).toBe(false);
    expect(socioHeatmapLayer.category).toBe('civic');
  });

  for (const m of SOCIO_HEATMAP_METRICS) {
    it(`builds the paint for ${m.value} on both grids`, () => {
      for (const grid of ['hi', 'lo'] as const) {
        const paint = buildSocioHeatmapPaint(m.value, grid, 'dark', 0.7);
        expect(paint['heatmap-weight']).toEqual(['min', 1, ['/', ['coalesce', ['get', m.value], 0], m.scale[grid]]]);
        expect(m.scale[grid]).toBeGreaterThan(0);
        const color = paint['heatmap-color'] as unknown[];
        expect(color.slice(0, 3)).toEqual(['interpolate', ['linear'], ['heatmap-density']]);
        expect(color).toHaveLength(13);
        expect((paint['heatmap-radius'] as unknown[])[0]).toBe('interpolate');
        expect(paint['heatmap-opacity']).toBe(0.7);
      }
      const legend = getSocioHeatmapLegend(m.value, 'light');
      expect(legend).toHaveLength(3);
      expect(legend[0].label).toContain(m.label);
    });
  }

  it('falls back to poor households for an unknown metric', () => {
    const paint = buildSocioHeatmapPaint(undefined, 'hi', 'dark', 1);
    expect(JSON.stringify(paint['heatmap-weight'])).toContain('"poor"');
  });

  for (const m of SOCIO_HEATMAP_METRICS) {
    it(`colours buildings by their own ${m.value} value`, () => {
      const e = buildSocioBuildingColor(m.value, 'dark') as unknown as unknown[];
      expect(e[0]).toBe('step');
      expect(e[1]).toEqual(['coalesce', ['get', m.value], 0]);
      // grey base + 5 colours, one threshold each
      expect(e).toHaveLength(2 + 1 + 2 * 5);
      expect(m.buildingStops).toHaveLength(4);
      expect([...m.buildingStops].sort((a, b) => a - b)).toEqual(m.buildingStops);
      expect(getSocioBuildingLegend(m.value, 'light')).toHaveLength(6);
    });
  }
});
