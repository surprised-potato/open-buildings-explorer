import type { StyleSpecification } from 'maplibre-gl';

/** Settlement lights overlay written by scripts/build_night_lights_overlay.py (HREA 2020, in parts). */
export interface NightLightsMeta {
  source: string;
  year: number;
  parts: Array<{ file: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] }>;
}

/** NASA Black Marble 2016 (VIIRS night lights, public domain), served by NASA GIBS without a key. Native to zoom 8. */
export const BLACK_MARBLE_TILES =
  'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png';

const GLYPHS = 'https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf';

/**
 * "Night" basemap: Black Marble city lights everywhere (about 500 m), with the region's HREA 2020 settlement
 * lights (30 m) on top when available, so towns stay sharp when zoomed in. `dataBase` is the URL prefix of
 * public/data/_region/.
 */
export function buildNightStyle(meta: NightLightsMeta | null, dataBase: string): StyleSpecification {
  const style: StyleSpecification = {
    version: 8,
    projection: { type: 'mercator' },
    glyphs: GLYPHS,
    sources: {
      'black-marble': {
        type: 'raster',
        tiles: [BLACK_MARBLE_TILES],
        tileSize: 256,
        maxzoom: 8,
        attribution: meta?.parts.length
          ? 'Night lights: NASA Black Marble 2016 (GIBS); settlements: HREA 2020 (CC BY 4.0)'
          : 'Night lights: NASA Black Marble 2016 (GIBS)',
      },
    },
    layers: [
      { id: 'night-background', type: 'background', paint: { 'background-color': '#02040b' } },
      {
        id: 'black-marble-layer',
        type: 'raster',
        source: 'black-marble',
        // Soften the 500 m pixels once the sharper settlement lights take over.
        paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9, 1, 13, 0.55] as never },
      },
    ],
  };
  for (const [i, part] of (meta?.parts ?? []).entries()) {
    const id = `night-settlements-${i}`;
    style.sources[id] = {
      type: 'image',
      url: `${dataBase}${part.file}`,
      coordinates: part.coordinates,
    } as never;
    style.layers.push({
      id: `${id}-layer`,
      type: 'raster',
      source: id,
      paint: {
        'raster-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0.35, 10, 0.9] as never,
        'raster-resampling': 'nearest',
        'raster-fade-duration': 0,
      },
    });
  }
  return style;
}

let cachedMeta: Promise<NightLightsMeta | null> | null = null;

/** Fetch once; null when the overlay has not been built. */
export function loadNightLightsMeta(dataBase: string): Promise<NightLightsMeta | null> {
  if (!cachedMeta) {
    cachedMeta = fetch(`${dataBase}night_lights_2020.json`)
      .then((r) => (r.ok ? (r.json() as Promise<NightLightsMeta>) : null))
      .catch(() => null);
  }
  return cachedMeta;
}
