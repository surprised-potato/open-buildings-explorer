/**
 * Road inventory data (scripts/build_road_inventory.py): the segment table and summaries in
 * road_inventory.json, and mobility_edge_inventory.json, which links each simulation edge to its segment.
 */
import { PLACE_SLUG, placeFile } from './place';
import { DATA_BASE } from './appBase';

export type AttrSource = 'osm' | 'derived' | 'default';

interface StringColumn {
  values: string[];
  index: number[];
}

export interface RoadInventorySummary {
  segments: number;
  km: number;
  /** Simulated roads only (absent in inventories built before tracks and service roads were added). */
  segments_sim?: number;
  km_sim?: number;
  /** km of simulation roads, tracks and service roads. */
  km_by_network?: Record<string, number>;
  km_by_class: Record<string, number>;
  km_by_surface: Record<string, number>;
  km_by_paved: Record<string, number>;
  km_by_jurisdiction: Record<string, number>;
  km_by_lanes: Record<string, number>;
  km_oneway: number;
  share_not_from_osm: Record<string, number>;
  junctions: number;
  junctions_by_control: Record<string, number>;
  /** Lane model QA, simulated roads only (absent before 2026-11-30). */
  lanes_qa?: {
    km_by_lanes_src: Record<string, number>;
    km_by_friction: Record<string, number>;
    km_by_area: Record<string, number>;
    km_with_turn_lanes: number;
    km_with_center_turn: number;
    median_capacity_by_class: Record<string, number>;
    method: string;
  };
  by_barangay: Record<
    string,
    { km: number; km_sim?: number; km_by_class: Record<string, number>; km_paved: number; km_unpaved: number; bridges: number }
  >;
  /** Bridges by source, culvert crossings and bridges on national roads (absent before 2026-12-06). */
  bridges_osm?: number;
  bridges_inferred?: number;
  culverts?: number;
  bridges_national?: number;
  bridges_national_m?: number;
  /** NOSEPT 2022 Table 12.8 national bridges for this LGU (2021); null where the table has none (Bacolod). */
  nosept?: { national: number; national_m: number; year: number } | null;
}

export interface RoadBridge {
  way: number;
  name: string;
  name_src: AttrSource;
  road: string;
  class: string;
  length_m: number;
  lanes: number;
  width_m: number;
  barangay: string;
  lon: number;
  lat: number;
  segments: number[];
  /** osm: an OSM bridge way; inferred: a road crossing a river, canal or major-road stream with no bridge tag. */
  src?: 'osm' | 'inferred';
  juris?: string;
  /** The waterway crossed (river, canal, stream), when one is mapped there. */
  waterway?: string;
  waterway_name?: string;
}

/** One bridge span (road_bridges.geojson): the geometry the map, the 3D decks and Lane Detail draw. */
export interface RoadBridgeFeature {
  type: 'Feature';
  geometry: { type: 'MultiLineString'; coordinates: Array<Array<[number, number]>> };
  properties: {
    id: number;
    way: number;
    src: 'osm' | 'inferred';
    name: string;
    road: string;
    class: string;
    width_m: number;
    lanes: number;
    juris: string;
    length_m: number;
    waterway: string;
    waterway_name: string;
    segments: number[];
    /** Lanes along / against the drawn line and the one-way direction (absent in spans built before the lane paint). */
    lanes_fwd?: number;
    lanes_bwd?: number;
    oneway?: number;
  };
}
export interface RoadBridgeCollection {
  type: 'FeatureCollection';
  features: RoadBridgeFeature[];
}

export interface RoadInventoryFile {
  version: number;
  place: string;
  source: string;
  notes: string[];
  summary: RoadInventorySummary;
  bridges: RoadBridge[];
  edge_link: { edges: number; exact: number; nearest: number; unmatched: number; rate: number } | null;
  columns: Record<string, number[] | StringColumn>;
}

/** One inventory segment, decoded from the columnar table (same fields as the PMTiles feature properties). */
export interface RoadSegment {
  seg: number;
  way: number;
  hw: string;
  name: string;
  ref: string;
  juris: string;
  juris_src: AttrSource;
  oneway: number;
  lanes: number;
  lanes_src: AttrSource;
  lanes_dir: number;
  speed_kmh: number;
  speed_src: AttrSource;
  surface: string;
  surface_src: AttrSource;
  paved: number;
  width_m: number;
  width_src: AttrSource;
  sidewalk: string;
  lit: string;
  bridge: number;
  tunnel: number;
  layer: number;
  bridge_name: string;
  /** osm | inferred, empty when not a bridge; culvert 1 where the road crosses water through a culvert. */
  bridge_src?: string;
  culvert?: number;
  cap_dir: number;
  length_m: number;
  brgy: string;
  conf: number;
  /** Lane model (scripts/lanes.py; absent in inventories built before 2026-11-30): lanes along / against the
   *  way, centre turn lane, turn:lanes per direction, lane width, MKJI side-friction class (VL..VH), signal
   *  saturation flow per lane and PKJI capacity per direction (pcu/h), urban or rural area. */
  lanes_fwd?: number;
  lanes_bwd?: number;
  center_turn?: number;
  turn_fwd?: string;
  turn_bwd?: string;
  lane_width_m?: number;
  friction?: string;
  sat_flow_ln?: number;
  cap_fwd?: number;
  cap_bwd?: number;
  area?: string;
  /** 1 = part of the traffic simulation; 0 = track or service road, inventory only (absent before 2026-11-29: all 1). */
  sim?: number;
  /** service=* (driveway, parking_aisle, alley, ...) or tracktype=* (grade1-5). */
  subtype?: string;
  access?: string;
  /** Halfway point and bounding box (absent in inventories built before 2026-11-29). */
  lon: number;
  lat: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface EdgeInventoryLink {
  segments: number;
  /** Per simulation edge: inventory segment index, or -1. */
  edgeSegment: Int32Array;
  /** Per simulation edge: +1 along the OSM way, -1 against it, 0 unmatched. */
  edgeDir: Int8Array;
  /** Per segment: the simulation edges on it (one per direction it carries traffic). */
  segmentEdges(seg: number): number[];
}

const inventoryCache = new Map<string, Promise<RoadInventoryFile | null>>();
const linkCache = new Map<string, Promise<EdgeInventoryLink | null>>();

function dataUrl(name: string, slug: string): string {
  const base = DATA_BASE;
  return `${base}${placeFile(name, slug)}`;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function loadRoadInventory(slug: string = PLACE_SLUG): Promise<RoadInventoryFile | null> {
  let p = inventoryCache.get(slug);
  if (!p) {
    p = fetchJson<RoadInventoryFile>(dataUrl('road_inventory.json', slug));
    inventoryCache.set(slug, p);
  }
  return p;
}

const bridgesCache = new Map<string, Promise<RoadBridgeCollection | null>>();

/** The place's bridge spans (road_bridges.geojson), or null when the inventory predates them. */
export function loadRoadBridges(slug: string = PLACE_SLUG): Promise<RoadBridgeCollection | null> {
  let p = bridgesCache.get(slug);
  if (!p) {
    p = fetchJson<RoadBridgeCollection>(dataUrl('road_bridges.geojson', slug));
    bridgesCache.set(slug, p);
  }
  return p;
}

export function decodeSegment(file: RoadInventoryFile, seg: number): RoadSegment | null {
  const way = file.columns.way as number[] | undefined;
  if (!way || seg < 0 || seg >= way.length) return null;
  const out: Record<string, unknown> = { seg };
  for (const [name, col] of Object.entries(file.columns)) {
    out[name] = Array.isArray(col) ? col[seg] : col.values[col.index[seg]];
  }
  return out as unknown as RoadSegment;
}

export function parseEdgeInventoryLink(raw: {
  segments: number;
  edge_segment: number[];
  edge_dir: number[];
}): EdgeInventoryLink {
  const edgeSegment = Int32Array.from(raw.edge_segment);
  const edgeDir = Int8Array.from(raw.edge_dir);
  let bySegment: Map<number, number[]> | null = null;
  return {
    segments: raw.segments,
    edgeSegment,
    edgeDir,
    segmentEdges(seg: number): number[] {
      if (!bySegment) {
        bySegment = new Map();
        for (let e = 0; e < edgeSegment.length; e += 1) {
          const s = edgeSegment[e];
          if (s < 0) continue;
          const list = bySegment.get(s);
          if (list) list.push(e);
          else bySegment.set(s, [e]);
        }
      }
      return bySegment.get(seg) ?? [];
    },
  };
}

export function loadEdgeInventoryLink(slug: string = PLACE_SLUG): Promise<EdgeInventoryLink | null> {
  let p = linkCache.get(slug);
  if (!p) {
    p = fetchJson<{ segments: number; edge_segment: number[]; edge_dir: number[] }>(
      dataUrl('mobility_edge_inventory.json', slug)
    ).then((raw) => (raw ? parseEdgeInventoryLink(raw) : null));
    linkCache.set(slug, p);
  }
  return p;
}

export const SOURCE_LABEL: Record<AttrSource, string> = {
  osm: 'OSM',
  derived: 'Derived',
  default: 'Assumed',
};

export const JURISDICTION_LABEL: Record<string, string> = {
  national: 'National',
  provincial: 'Provincial',
  city: 'City',
  barangay: 'Barangay',
  private: 'Private',
};

export function roadClassLabel(hw: string): string {
  const base = hw.replace(/_link$/, '');
  const label = base === 'living_street' ? 'Living street' : base[0]?.toUpperCase() + base.slice(1);
  return hw.endsWith('_link') ? `${label} link` : label;
}

/** One LGU's row in the province rollup (scripts/build_all_road_inventories.py). */
export interface RoadIndexPlace {
  slug: string;
  name: string;
  segments: number;
  km: number;
  /** Simulated roads only (tracks and service roads excluded). */
  km_sim?: number;
  km_major: number;
  km_by_class: Record<string, number>;
  km_by_jurisdiction: Record<string, number>;
  km_by_paved: Record<string, number>;
  km_by_network?: Record<string, number>;
  km_by_lanes_src?: Record<string, number>;
  km_by_friction?: Record<string, number>;
  km_oneway: number;
  bridges: number;
  bridge_m: number;
  junctions: number;
  signals: number;
  roundabouts: number;
  share_not_from_osm: Record<string, number>;
  edge_match_rate: number | null;
  barangays: number;
  qa: string[];
}

export interface RoadInventoryIndex {
  version: number;
  generated_at: string;
  places: RoadIndexPlace[];
  /** LGUs with no inventory built. */
  missing: string[];
  totals: Omit<RoadIndexPlace, 'slug' | 'name' | 'edge_match_rate' | 'barangays' | 'qa'> & { lgus: number; km_by_network?: Record<string, number> };
}

let indexCache: Promise<RoadInventoryIndex | null> | null = null;

/** The province rollup in _region/road_inventory_index.json (null if not built). */
export function loadRoadInventoryIndex(): Promise<RoadInventoryIndex | null> {
  if (!indexCache) {
    const base = DATA_BASE;
    indexCache = fetchJson<RoadInventoryIndex>(`${base}data/_region/road_inventory_index.json`);
  }
  return indexCache;
}
