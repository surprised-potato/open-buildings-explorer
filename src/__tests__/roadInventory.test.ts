import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeSegment, parseEdgeInventoryLink, roadClassLabel, type RoadInventoryFile } from '../utils/roadInventory';
import { roadInventoryColorExpr, getRoadInventoryLegend, ROAD_INVENTORY_COLOR_OPTIONS } from '../layers/builtins/roadInventoryLayer';

describe('road inventory', () => {
  it('decodes dictionary-encoded columns', () => {
    const file = {
      columns: {
        way: [10, 20],
        hw: { values: ['primary', 'residential'], index: [1, 0] },
        lanes: [2, 4],
      },
    } as unknown as RoadInventoryFile;
    expect(decodeSegment(file, 1)).toEqual({ seg: 1, way: 20, hw: 'primary', lanes: 4 });
    expect(decodeSegment(file, 2)).toBeNull();
  });

  it('maps segments to their simulation edges', () => {
    const link = parseEdgeInventoryLink({ segments: 3, edge_segment: [0, 0, 2, -1], edge_dir: [1, -1, 1, 0] });
    expect(link.segmentEdges(0)).toEqual([0, 1]);
    expect(link.segmentEdges(1)).toEqual([]);
    expect(link.segmentEdges(2)).toEqual([2]);
    expect(link.edgeDir[1]).toBe(-1);
  });

  it('labels classes and builds a colour expression and legend for every option', () => {
    expect(roadClassLabel('primary_link')).toBe('Primary link');
    expect(roadClassLabel('living_street')).toBe('Living street');
    for (const o of ROAD_INVENTORY_COLOR_OPTIONS) {
      expect(roadInventoryColorExpr(o.value, 'dark').length).toBeGreaterThan(2);
      expect(getRoadInventoryLegend(o.value, 'light').length).toBeGreaterThan(1);
    }
  });

  const path = 'public/data/bacolod/road_inventory.json';
  it.skipIf(!existsSync(path))("Bacolod's built inventory is consistent", () => {
    const file = JSON.parse(readFileSync(path, 'utf8')) as RoadInventoryFile;
    const n = (file.columns.way as number[]).length;
    expect(n).toBe(file.summary.segments);
    const km = (file.columns.length_m as number[]).reduce((a, b) => a + b, 0) / 1000;
    expect(km).toBeCloseTo(file.summary.km, 0);
    const seg = decodeSegment(file, 0)!;
    expect(['osm', 'derived', 'default']).toContain(seg.lanes_src);
    expect(file.edge_link?.rate ?? 0).toBeGreaterThan(0.98);
  });
});
