/** Swaps the basemap style when the theme or the Google satellite key changes, re-adding the app's own sources and layers. */
import { type StyleSpecification } from 'maplibre-gl';
import { useEffect } from 'react';
import {
  createGoogleSatelliteSession,
} from '../../utils/googleTiles';
import { buildGoogleKeylessStyle } from '../../utils/satelliteSource';
import { buildNightStyle, loadNightLightsMeta } from '../../utils/nightBasemap';
import { DATA_BASE } from '../../utils/appBase';
import {
  buildGoogleSatelliteStyle,
  getBasemapStyle,
} from './basemap';
import type { ViewportContext } from './context';

export type BasemapThemeContext = Pick<
  ViewportContext,
  | 'googleMapsApiKey'
  | 'mapRef'
  | 'onNotify'
  | 'prevStyleKeyRef'
  | 'satelliteSource'
  | 'styleReadyRef'
  | 'theme'
>;

export function useBasemapTheme(ctx: BasemapThemeContext): void {
  const {
    googleMapsApiKey,
    mapRef,
    onNotify,
    prevStyleKeyRef,
    satelliteSource,
    styleReadyRef,
    theme,
  } = ctx;
  // Switch basemap style cleanly when theme or Google Satellite API key changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const trimmedKey = googleMapsApiKey.trim();
    // Google satellite uses the official Map Tiles API when a key is set, otherwise Google's tile servers directly.
    const useGoogleApi = theme === 'satellite' && satelliteSource === 'google' && !!trimmedKey;
    const styleKey =
      theme === 'satellite'
        ? useGoogleApi
          ? `satellite:google-api:${trimmedKey}`
          : `satellite:${satelliteSource}`
        : `${theme}:default`;

    if (prevStyleKeyRef.current === styleKey) return;
    const prevKey = prevStyleKeyRef.current;
    prevStyleKeyRef.current = styleKey;

    let cancelled = false;
    let applied = false;

    async function applyThemeStyle() {
      if (!map) return;
      const swapStyle = (nextStyle: string | StyleSpecification) => {
        styleReadyRef.current = false;
        try {
          if (map.getTerrain()) {
            map.setTerrain(null);
          }
        } catch {
          // Ignore if terrain already cleared
        }
        map.setStyle(nextStyle, { diff: false });
        applied = true;
      };

      if (useGoogleApi) {
        try {
          const sessionData = await createGoogleSatelliteSession(trimmedKey);
          if (cancelled) return;
          swapStyle(buildGoogleSatelliteStyle(sessionData.session, trimmedKey));
          return;
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : 'Session error';
          onNotify(`Google Map Tiles API unavailable (${msg}); using Google tiles without a key`);
          swapStyle(buildGoogleKeylessStyle('s'));
          return;
        }
      }

      if (theme === 'satellite' && satelliteSource !== 'esri') {
        if (cancelled) return;
        swapStyle(buildGoogleKeylessStyle(satelliteSource === 'google-hybrid' ? 'y' : 's'));
        return;
      }

      if (theme === 'night') {
        const dataBase = `${DATA_BASE}data/_region/`;
        const meta = await loadNightLightsMeta(dataBase);
        if (cancelled) return;
        swapStyle(buildNightStyle(meta, dataBase));
        return;
      }

      if (cancelled) return;
      swapStyle(getBasemapStyle(theme));
    }

    void applyThemeStyle();
    return () => {
      cancelled = true;
      // Cancelled before the (async) swap: forget the key so the next run applies it (StrictMode re-runs effects).
      if (!applied) prevStyleKeyRef.current = prevKey;
    };
  }, [theme, googleMapsApiKey, satelliteSource, onNotify]);
}
