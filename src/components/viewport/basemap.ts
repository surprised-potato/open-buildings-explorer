/** Basemap styles (Carto, Esri / Google satellite, night lights), the pmtiles protocol, and sun / sky lighting. */
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import type { BasemapTheme } from '../../layers/types';
import { buildGoogleSatelliteTileUrl } from '../../utils/googleTiles';
import { buildNightStyle } from '../../utils/nightBasemap';

const ESRI_SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  projection: { type: 'mercator' },
  sources: {
    'esri-world-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 18,
      attribution: 'Tiles © Esri',
    },
  },
  layers: [
    {
      id: 'esri-world-imagery-layer',
      type: 'raster',
      source: 'esri-world-imagery',
    },
  ],
};

export function buildGoogleSatelliteStyle(
  session: string,
  apiKey: string
): StyleSpecification {
  return {
    version: 8,
    projection: { type: 'mercator' },
    sources: {
      'google-satellite': {
        type: 'raster',
        tiles: [buildGoogleSatelliteTileUrl(session, apiKey)],
        tileSize: 256,
        maxzoom: 20,
        attribution: 'Imagery © Google',
      },
    },
    layers: [
      {
        id: 'google-satellite-layer',
        type: 'raster',
        source: 'google-satellite',
      },
    ],
  };
}

let pmtilesProtocolRegistered = false;

export function ensurePmtilesProtocol(): void {
  if (pmtilesProtocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  pmtilesProtocolRegistered = true;
}

export function getBasemapStyle(theme: BasemapTheme): string | StyleSpecification {
  if (theme === 'light') {
    return 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
  }
  if (theme === 'satellite') {
    return ESRI_SATELLITE_STYLE;
  }
  if (theme === 'night') {
    return buildNightStyle(null, '');
  }
  return 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
}

export function computeSunLightAndSky(sunHour: number, theme: BasemapTheme) {
  const clamped = Math.max(6, Math.min(19, sunHour));
  const t = (clamped - 6) / 13; // 0 at 06:00, 1 at 19:00
  const azimuth = 85 + t * 190; // East -> South -> West
  const noonDist = Math.abs(clamped - 12.5) / 6.5;
  const polar = 22 + noonDist * 56; // 22 deg near solar noon, 78 deg low sun
  const isGolden = clamped < 8 || clamped > 16.5;

  const lightColor = isGolden
    ? '#ffd9a8'
    : theme === 'light'
      ? '#fffcf5'
      : '#f8fafc';
  const intensity = isGolden ? 0.52 : 0.42;

  const skyColor =
    theme === 'light'
      ? isGolden
        ? '#f59e0b'
        : '#38bdf8'
      : isGolden
        ? '#1e1b4b'
        : '#0f172a';
  const horizonColor =
    theme === 'light'
      ? isGolden
        ? '#fde68a'
        : '#e0f2fe'
      : isGolden
        ? '#7c2d12'
        : '#1e293b';

  return {
    light: {
      anchor: 'viewport' as const,
      color: lightColor,
      intensity,
      position: [1.35, azimuth, polar] as [number, number, number],
    },
    sky: {
      'sky-color': skyColor,
      'horizon-color': horizonColor,
      'sky-horizon-blend': 0.5,
      'atmosphere-blend': theme === 'light' ? 0.7 : 0.45,
    },
  };
}
