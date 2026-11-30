/**
 * Which imagery the Satellite basemap shows: Esri World Imagery, or Google's satellite / hybrid map tiles
 * loaded straight from Google's tile servers (no API key, the same layers Solar Geo Planner uses). The
 * choice is a per-browser preference kept in localStorage.
 */
import { useSyncExternalStore } from 'react';
import type { StyleSpecification } from 'maplibre-gl';

export type SatelliteSource = 'esri' | 'google' | 'google-hybrid';

export const SATELLITE_SOURCES: Array<{ value: SatelliteSource; label: string; hint: string }> = [
  { value: 'google', label: 'Google', hint: 'Google satellite imagery, up to zoom 20' },
  { value: 'google-hybrid', label: 'Hybrid', hint: 'Google satellite with road and place labels' },
  { value: 'esri', label: 'Esri', hint: 'Esri World Imagery, up to zoom 18' },
];

const STORAGE_KEY = 'obe_satellite_source_v1';
const DEFAULT_SOURCE: SatelliteSource = 'google';

function read(): SatelliteSource {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    if (v === 'esri' || v === 'google' || v === 'google-hybrid') return v;
  } catch {
    // Storage blocked: fall back to the default.
  }
  return DEFAULT_SOURCE;
}

let current: SatelliteSource = typeof window === 'undefined' ? DEFAULT_SOURCE : read();
const listeners = new Set<() => void>();

export function getSatelliteSource(): SatelliteSource {
  return current;
}

export function setSatelliteSource(next: SatelliteSource): void {
  if (next === current) return;
  current = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not persisted; still applies for this session.
  }
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useSatelliteSource(): SatelliteSource {
  return useSyncExternalStore(subscribe, getSatelliteSource, getSatelliteSource);
}

/** Google map tile URLs over the four mt0–mt3 hosts; lyrs 's' = satellite, 'y' = hybrid (satellite + labels). */
export function googleTileUrls(lyrs: 's' | 'y'): string[] {
  return [0, 1, 2, 3].map((n) => `https://mt${n}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}`);
}

export function buildGoogleKeylessStyle(lyrs: 's' | 'y'): StyleSpecification {
  const id = lyrs === 'y' ? 'google-hybrid' : 'google-satellite';
  return {
    version: 8,
    projection: { type: 'mercator' },
    sources: {
      [id]: {
        type: 'raster',
        tiles: googleTileUrls(lyrs),
        tileSize: 256,
        maxzoom: 20,
        attribution: 'Imagery © Google',
      },
    },
    layers: [{ id: `${id}-layer`, type: 'raster', source: id }],
  };
}
