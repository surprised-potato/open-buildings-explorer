import { describe, expect, it } from 'vitest';
import { lguAt, lgusInBounds, parseOutlines } from '../utils/activePlace';
import { cachedByPlace, PLACE_CACHE_LIMIT } from '../utils/placeCache';

const square = (x0: number, y0: number, s: number) => [
  [x0, y0],
  [x0 + s, y0],
  [x0 + s, y0 + s],
  [x0, y0 + s],
  [x0, y0],
];

const fc: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    // "a": a square with a hole in the middle
    {
      type: 'Feature',
      properties: { level: 'city', lgu: 'a' },
      geometry: { type: 'Polygon', coordinates: [square(0, 0, 10), square(4, 4, 2)] },
    },
    // "b": two separate squares (an island)
    {
      type: 'Feature',
      properties: { level: 'city', lgu: 'b' },
      geometry: { type: 'MultiPolygon', coordinates: [[square(10, 0, 10)], [square(30, 30, 1)]] },
    },
    { type: 'Feature', properties: { level: 'barangay', lgu: 'a' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 1)] } },
  ],
};

describe('LGU at the view centre', () => {
  const list = parseOutlines(fc);

  it('keeps only LGU outlines', () => {
    expect(list.map((o) => o.slug)).toEqual(['a', 'b']);
  });

  it('finds the LGU, respecting holes and islands', () => {
    expect(lguAt(list, 1, 1)).toBe('a');
    expect(lguAt(list, 5, 5)).toBeNull(); // in the hole
    expect(lguAt(list, 15, 5)).toBe('b');
    expect(lguAt(list, 30.5, 30.5)).toBe('b');
    expect(lguAt(list, 50, 50)).toBeNull();
  });

  it('returns all LGUs intersecting the viewport bounds sorted by centre proximity', () => {
    // Viewport spans both "a" ([0..10]) and "b" ([10..31]); centre at (15, 5) is inside "b"
    expect(lgusInBounds(list, [8, 2, 18, 8], [15, 5])).toEqual(['b', 'a']);
    // Centre at (2, 2) is inside "a"
    expect(lgusInBounds(list, [0, 0, 12, 8], [2, 2])).toEqual(['a', 'b']);
    // Respects limit
    expect(lgusInBounds(list, [0, 0, 12, 8], [2, 2], 1)).toEqual(['a']);
    // Outside all LGUs
    expect(lgusInBounds(list, [40, 40, 50, 50])).toEqual([]);
  });
});

describe('per-LGU cache', () => {
  it('reuses entries and drops the least recently used', async () => {
    const cache = new Map<string, Promise<number>>();
    let made = 0;
    const get = (k: string) => cachedByPlace(cache, k, async () => ++made);
    await get('x');
    await get('x');
    expect(made).toBe(1);
    for (let i = 0; i < PLACE_CACHE_LIMIT; i += 1) await get(`p${i}`);
    expect(cache.size).toBe(PLACE_CACHE_LIMIT);
    expect(cache.has('x')).toBe(false); // oldest went first
    await get('p1'); // touch: moves to the back
    await get('new');
    expect(cache.has('p1')).toBe(true);
    expect(cache.has('p0')).toBe(false);
  });
});
