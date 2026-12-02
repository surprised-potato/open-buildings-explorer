import { describe, expect, it } from 'vitest';
import { croplandFeatures } from '../layers/builtins/croplandLayer';

const cells = {
  barangays: ['A', 'B'],
  cells: [[123.0, 10.5, 6.25, 0], [123.01, 10.5, 1.0, 1]] as [number, number, number, number][],
  fishing_cells: [[123.02, 10.51, 200, 1]] as [number, number, number, number][],
};
const emp = {
  path: 'lfs-regional',
  cropland_cell_jobs: [10, 2],
  fishing_cell_jobs: [3],
  range_ratio: { low: { agriculture_forestry: 0.7, fishing: 0.5 }, high: { agriculture_forestry: 1.4, fishing: 1.6 } },
};

describe('croplandFeatures', () => {
  it('builds one 250 m square per cropland cell and one point per fishing anchor', () => {
    const fc = croplandFeatures(cells, emp);
    expect(fc.features).toHaveLength(3);
    const sq = fc.features[0].geometry as GeoJSON.Polygon;
    const ring = sq.coordinates[0];
    expect(ring).toHaveLength(5);
    const heightM = (ring[2][1] - ring[0][1]) * 111_320;
    expect(heightM).toBeCloseTo(250, 0);
    expect(fc.features[2].geometry.type).toBe('Point');
  });

  it('carries jobs, range and barangay names', () => {
    const fc = croplandFeatures(cells, emp);
    expect(fc.features[0].properties).toMatchObject({ kind: 'cropland', jobs: 10, barangay: 'A', jobs_low: 7, jobs_high: 14 });
    expect(fc.features[2].properties).toMatchObject({ kind: 'fishing', jobs: 3, barangay: 'B' });
    expect(fc.features[2].properties?.jobs_low).toBeCloseTo(1.5);
  });

  it('works without an employment file (cells only, no jobs)', () => {
    const fc = croplandFeatures(cells, null);
    expect(fc.features[0].properties?.jobs).toBeNull();
    expect(fc.features[0].properties?.jobs_low).toBeNull();
  });
});
