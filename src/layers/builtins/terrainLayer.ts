import type { TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import { APP_BASE } from '../../utils/appBase';

function getOriginAndBase(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';
  const base = APP_BASE;
  return `${origin}${base}`;
}

export const TERRAIN_SOURCE_ID = 'bacolod-copernicus-dem';
export const TERRAIN_HILLSHADE_LAYER_ID = 'terrain-hillshade';

const activeTerrainSourceByMap = new WeakMap<object, { sourceId: string; tileUrl: string }>();

export const terrainLayer: TwinLayerDefinition = {
  id: 'terrain',
  name: '3D Terrain (30m DEM)',
  description:
    'Local 30m elevation mesh (Copernicus GLO-30, FABDEM, or GEDTM-30) with hillshade relief and vertical exaggeration.',
  category: 'environment',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 0.45,
  maplibre(ctx) {
    const {
      map,
      visible,
      opacity,
      terrainEnabled,
      terrainExaggeration,
      theme,
      demSource,
      demManifest,
    } = ctx;

    // Wait for dem_manifest.json: most LGUs use the shared province tiles it points to, and a source
    // created from a guessed path is never updated (that left their terrain flat).
    if (!demManifest) return [];
    const template = demManifest.terrarium.tiles_template ?? placeFile('dem/terrarium/{z}/{x}/{y}.png');
    const tileUrl = `${getOriginAndBase()}${template}`;
    const sourceId =
      demSource && demSource !== 'copernicus'
        ? `${TERRAIN_SOURCE_ID}-${demSource}`
        : TERRAIN_SOURCE_ID;

    const prev = activeTerrainSourceByMap.get(map);
    const sourceChanged = Boolean(prev && (prev.sourceId !== sourceId || prev.tileUrl !== tileUrl));

    if (sourceChanged) {
      map.setTerrain(null);
      if (map.getLayer(TERRAIN_HILLSHADE_LAYER_ID)) {
        map.removeLayer(TERRAIN_HILLSHADE_LAYER_ID);
      }
      // If the same sourceId had a different tileUrl (e.g. switching places), replace it
      if (prev && prev.sourceId === sourceId && map.getSource(sourceId)) {
        map.removeSource(sourceId);
      }
    }

    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: 'raster-dem',
        tiles: [tileUrl],
        encoding: 'terrarium',
        tileSize: 256,
        minzoom: demManifest.terrarium.minzoom ?? 10,
        maxzoom: demManifest.terrarium.maxzoom ?? 13,
        bounds: demManifest.terrarium.bounds,
      });
    }
    activeTerrainSourceByMap.set(map, { sourceId, tileUrl });

    const active = terrainEnabled || visible;
    const visibility = active ? 'visible' : 'none';
    const beforeId = map.getLayer('dem-relief-raster')
      ? 'dem-relief-raster'
      : map.getLayer('dem-slope-raster')
        ? 'dem-slope-raster'
        : map.getLayer('dem-contours-minor')
          ? 'dem-contours-minor'
          : map.getLayer('base-land-use')
            ? 'base-land-use'
            : map.getLayer('roads-line')
              ? 'roads-line'
              : map.getLayer('buildings-3d')
                ? 'buildings-3d'
                : undefined;

    if (!map.getLayer(TERRAIN_HILLSHADE_LAYER_ID)) {
      map.addLayer(
        {
          id: TERRAIN_HILLSHADE_LAYER_ID,
          type: 'hillshade',
          source: sourceId,
          layout: { visibility },
          paint: {
            'hillshade-exaggeration': Math.min(1, Math.max(0.1, opacity)),
            'hillshade-shadow-color':
              theme === 'light' ? '#334155' : '#020617',
            'hillshade-highlight-color':
              theme === 'light' ? '#ffffff' : '#64748b',
          },
        },
        beforeId
      );
    } else {
      map.setLayoutProperty(TERRAIN_HILLSHADE_LAYER_ID, 'visibility', visibility);
      map.setPaintProperty(
        TERRAIN_HILLSHADE_LAYER_ID,
        'hillshade-exaggeration',
        Math.min(1, Math.max(0.1, opacity))
      );
    }

    if (active && terrainExaggeration > 0) {
      map.setTerrain({
        source: sourceId,
        exaggeration: terrainExaggeration,
      });
    } else {
      map.setTerrain(null);
    }

    if (sourceChanged) {
      map.triggerRepaint();
    }

    return [];
  },
};
