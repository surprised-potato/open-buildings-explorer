import { describe, expect, it } from 'vitest';
import { BLACK_MARBLE_TILES, buildNightStyle, type NightLightsMeta } from '../utils/nightBasemap';

const meta: NightLightsMeta = {
  source: 'test',
  year: 2020,
  parts: [
    { file: 'a.png', coordinates: [[122, 11], [123, 11], [123, 10], [122, 10]] },
    { file: 'b.png', coordinates: [[123, 11], [124, 11], [124, 10], [123, 10]] },
  ],
};

describe('night basemap style', () => {
  it('has Black Marble plus one image layer per overlay part, and glyphs for labels', () => {
    const s = buildNightStyle(meta, '/base/data/_region/');
    expect((s.sources['black-marble'] as { tiles: string[] }).tiles[0]).toBe(BLACK_MARBLE_TILES);
    expect((s.sources['night-settlements-1'] as { url: string }).url).toBe('/base/data/_region/b.png');
    expect(s.layers.map((l) => l.id)).toEqual([
      'night-background',
      'black-marble-layer',
      'night-settlements-0-layer',
      'night-settlements-1-layer',
    ]);
    expect(s.glyphs).toContain('{fontstack}');
  });

  it('falls back to Black Marble alone without the overlay', () => {
    const s = buildNightStyle(null, '');
    expect(Object.keys(s.sources)).toEqual(['black-marble']);
  });
});
