/**
 * Province-wide tiles written by scripts/build_region_tiles.py (public/data/_region/tiles.json). When present,
 * the map shows every LGU at once from one de-duplicated set of tiles, with each building's data (residents,
 * year first seen, electricity, zonal value, surge) baked in as attributes, and loads only the tiles in view.
 * main.tsx loads the manifest before render so layers can ask for it synchronously.
 */

export interface RegionPlace {
  slug: string;
  name: string;
  bbox: [number, number, number, number] | null;
  center: [number, number] | null;
}

export interface RegionTilesManifest {
  region: string;
  files: { buildings: string; mass?: string; roads: string; base: string; overlays: string; boundaries: string };
  /** Buildings split into latitude bands, one file each (GitHub Pages takes files under 100 MB). */
  buildingShards?: string[];
  layers: Record<string, { minzoom: number; maxzoom: number }>;
  places: RegionPlace[];
}

let manifest: RegionTilesManifest | null = null;

export function setRegionTiles(m: RegionTilesManifest | null): void {
  manifest = m;
}

/** The region tile manifest, or null when this deployment has none (per-LGU tiles only). */
export function getRegionTiles(): RegionTilesManifest | null {
  return manifest;
}

/** "data/_region/<file>" for one of the region files, or null without region tiles. */
export function regionFile(kind: keyof RegionTilesManifest['files']): string | null {
  const name = manifest?.files[kind];
  return name ? `data/_region/${name}` : null;
}

export async function loadRegionTiles(baseUrl: string): Promise<RegionTilesManifest | null> {
  try {
    const res = await fetch(`${baseUrl}data/_region/tiles.json`);
    const m = res.ok ? ((await res.json().catch(() => null)) as RegionTilesManifest | null) : null;
    manifest = m && m.files && Array.isArray(m.places) ? m : null;
  } catch {
    manifest = null;
  }
  return manifest;
}

/**
 * Source for an overlay layer: the province-wide overlays.pmtiles (vector, `layer` inside it) when available,
 * else this LGU's GeoJSON file.
 */
export function overlaySource(layer: 'new_sites' | 'hazards' | 'transit' | 'campuses', geojsonPath: string, base: string) {
  const file = regionFile('overlays');
  if (file) {
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    return { source: { type: 'vector' as const, url: `pmtiles://${origin}${base}${file}` }, sourceLayer: { 'source-layer': layer } };
  }
  return { source: { type: 'geojson' as const, data: `${base}${geojsonPath}` }, sourceLayer: {} };
}

/** "data/_region/<file>" for each buildings shard (one map source each); empty without region tiles. */
export function regionBuildingShards(): string[] {
  if (!manifest) return [];
  const shards = manifest.buildingShards?.length ? manifest.buildingShards : [manifest.files.buildings];
  return shards.map((f) => `data/_region/${f}`);
}
