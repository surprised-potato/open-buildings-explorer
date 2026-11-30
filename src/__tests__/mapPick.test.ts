import { describe, expect, it } from 'vitest';
import { choosePick, pixelDistance, type PickCandidate } from '../utils/mapPick';

const id = (ll: [number, number]) => ({ x: ll[0], y: ll[1] });
const c = (feature: string, kind: PickCandidate<string>['kind'], dist: number, extra: Partial<PickCandidate<string>> = {}) => ({
  feature,
  kind,
  dist,
  underCursor: false,
  background: false,
  ...extra,
});

describe('pixelDistance', () => {
  it('measures to the nearest segment of a line', () => {
    const line: GeoJSON.LineString = { type: 'LineString', coordinates: [[0, 0], [10, 0], [10, 10]] };
    expect(pixelDistance(line, { x: 5, y: 3 }, id)).toBeCloseTo(3);
    expect(pixelDistance(line, { x: 14, y: 5 }, id)).toBeCloseTo(4);
    expect(pixelDistance(line, { x: -3, y: -4 }, id)).toBeCloseTo(5);
  });
  it('measures points and ignores polygons', () => {
    expect(pixelDistance({ type: 'Point', coordinates: [3, 4] }, { x: 0, y: 0 }, id)).toBeCloseTo(5);
    expect(pixelDistance({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, { x: 0, y: 0 }, id)).toBe(Infinity);
  });
});

describe('choosePick', () => {
  it('picks a road a few pixels away instead of the barangay under the cursor', () => {
    expect(choosePick([c('barangay', 'polygon', 0, { underCursor: true, background: true }), c('road', 'line', 5)])).toBe('road');
  });
  it('picks a road within the wider tolerance when only the barangay is under the cursor', () => {
    expect(choosePick([c('barangay', 'polygon', 0, { underCursor: true, background: true }), c('road', 'line', 11)])).toBe('road');
  });
  it('falls back to the barangay when nothing else is near', () => {
    expect(choosePick([c('barangay', 'polygon', 0, { underCursor: true, background: true }), c('road', 'line', 20)])).toBe('barangay');
  });
  it('prefers a junction dot over the road it sits on', () => {
    expect(choosePick([c('road', 'line', 1), c('junction', 'point', 4)])).toBe('junction');
  });
  it('prefers a road clicked squarely over a label several pixels away', () => {
    expect(choosePick([c('road', 'line', 0.5), c('label', 'point', 10)])).toBe('road');
  });
  it('keeps a building under the cursor over a road farther than the near tolerance', () => {
    expect(choosePick([c('road', 'line', 9), c('building', 'polygon', 0, { underCursor: true })])).toBe('building');
  });
  it('picks the nearer of two streams', () => {
    expect(choosePick([c('far', 'line', 5), c('near', 'line', 2)])).toBe('near');
  });
  it('returns null when nothing is in reach', () => {
    expect(choosePick([c('road', 'line', 30)])).toBeNull();
  });
});
