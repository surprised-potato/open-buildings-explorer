import type { LegendItem, RoadInventoryColorBy, TwinLayerDefinition } from '../types';
import { placeFile } from '../../utils/place';
import {
  HIGHLIGHT,
  JUNCTION_CONTROL_COLORS,
  NEUTRAL,
  ROAD_CLASS_COLORS,
  ROAD_CONFIDENCE_COLORS,
  ROAD_JURISDICTION_COLORS,
  ROAD_PAVED_COLORS,
  seqSteps,
  type Theme,
} from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';

export const ROAD_INV_SOURCE_ID = 'road-inventory';
export const ROAD_INV_JUNCTION_SOURCE_ID = 'road-inventory-junctions';
export const ROAD_INV_LINE_ID = 'road-inventory-line';
/** Tracks and service roads: in the inventory, not in the traffic simulation (dashed). */
export const ROAD_INV_MINOR_ID = 'road-inventory-minor';
export const ROAD_INV_BRIDGE_ID = 'road-inventory-bridge';
/** Bridges inferred from road and waterway crossings (no OSM bridge tag): dashed casing. */
export const ROAD_INV_BRIDGE_INFERRED_ID = 'road-inventory-bridge-inferred';
/** Bridge spans (road_bridges.geojson): an inferred bridge outlines only its span, not its whole segment. */
export const ROAD_INV_BRIDGE_SOURCE_ID = 'road-inventory-bridges';
export const ROAD_INV_JUNCTION_ID = 'road-inventory-junction';
export const ROAD_INV_JUNCTION_MINOR_ID = 'road-inventory-junction-minor';
export const ROAD_INV_SELECTED_ID = 'road-inventory-selected';

export const ROAD_INVENTORY_COLOR_OPTIONS: Array<{ value: RoadInventoryColorBy; label: string }> = [
  { value: 'class', label: 'Road class' },
  { value: 'jurisdiction', label: 'Jurisdiction' },
  { value: 'lanes', label: 'Lanes' },
  { value: 'speed', label: 'Speed limit' },
  { value: 'surface', label: 'Surface' },
  { value: 'confidence', label: 'Data from OSM' },
];

const LANE_BREAKS = [1, 2, 3, 4, 6];
const SPEED_BREAKS = [20, 30, 40, 50, 60, 80];
const CLASS_LEGEND: Array<[string, string]> = [
  ['Trunk', 'trunk'],
  ['Primary', 'primary'],
  ['Secondary', 'secondary'],
  ['Tertiary', 'tertiary'],
  ['Unclassified', 'unclassified'],
  ['Residential / local', 'residential'],
];
/** Segments the simulation drives on (older inventories have no sim column: all simulated). */
const SIM_FILTER = ['!=', ['to-number', ['get', 'sim'], 1], 0];
const MINOR_FILTER = ['==', ['to-number', ['get', 'sim'], 1], 0];
const MINOR_DASH = [2, 1.5];

const hwExpr = ['coalesce', ['get', 'hw'], ''];
/** Class colours with *_link roads sharing their parent's colour. */
const CLASS_TABLE: Record<string, string> = Object.fromEntries(
  Object.entries(ROAD_CLASS_COLORS).flatMap(([k, v]) =>
    ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(k) ? [[k, v], [`${k}_link`, v]] : [[k, v]]
  )
);
const MAJOR_HW = ['motorway', 'trunk', 'primary', 'motorway_link', 'trunk_link', 'primary_link'];
const MID_HW = ['secondary', 'tertiary', 'secondary_link', 'tertiary_link'];

function stepExpr(prop: string, breaks: number[], colors: string[]): unknown[] {
  const expr: unknown[] = ['step', ['to-number', ['get', prop], 0], colors[0]];
  for (let i = 1; i < breaks.length; i += 1) expr.push(breaks[i], colors[i]);
  return expr;
}

function matchExpr(input: unknown, table: Record<string, string>, fallback: string): unknown[] {
  const expr: unknown[] = ['match', input];
  for (const [k, v] of Object.entries(table)) expr.push(k, v);
  expr.push(fallback);
  return expr;
}

export function roadInventoryColorExpr(by: RoadInventoryColorBy, theme: Theme): unknown[] {
  switch (by) {
    case 'jurisdiction':
      return matchExpr(['get', 'juris'], ROAD_JURISDICTION_COLORS, NEUTRAL.other);
    case 'lanes':
      return stepExpr('lanes', LANE_BREAKS, seqSteps(LANE_BREAKS.length, theme));
    case 'speed':
      return stepExpr('speed_kmh', SPEED_BREAKS, seqSteps(SPEED_BREAKS.length, theme));
    case 'surface':
      return ['match', ['to-number', ['get', 'paved'], -1], 1, ROAD_PAVED_COLORS.paved, 0, ROAD_PAVED_COLORS.unpaved, ROAD_PAVED_COLORS.unknown];
    case 'confidence':
      return ['match', ['to-number', ['get', 'conf'], 0], 0, ROAD_CONFIDENCE_COLORS[0], 1, ROAD_CONFIDENCE_COLORS[1], 2, ROAD_CONFIDENCE_COLORS[2], ROAD_CONFIDENCE_COLORS[3]];
    case 'class':
    default:
      return matchExpr(hwExpr, CLASS_TABLE, NEUTRAL.other);
  }
}

export function getRoadInventoryLegend(by: RoadInventoryColorBy, theme: Theme): LegendItem[] {
  const line = (label: string, color: string): LegendItem => ({ label, color, shape: 'line' });
  switch (by) {
    case 'jurisdiction':
      return [
        line('National road', ROAD_JURISDICTION_COLORS.national),
        line('Provincial road', ROAD_JURISDICTION_COLORS.provincial),
        line('City road (mostly assumed)', ROAD_JURISDICTION_COLORS.city),
        line('Barangay road (mostly assumed)', ROAD_JURISDICTION_COLORS.barangay),
        line('Private (driveway, parking, compound)', ROAD_JURISDICTION_COLORS.private),
        { label: 'Dashed: not in the traffic simulation', color: NEUTRAL.other, shape: 'line' },
      ];
    case 'lanes': {
      const c = seqSteps(LANE_BREAKS.length, theme);
      return ['1 lane', '2 lanes', '3 lanes', '4–5 lanes', '6+ lanes'].map((l, i) => line(l, c[i]));
    }
    case 'speed': {
      const c = seqSteps(SPEED_BREAKS.length, theme);
      return ['< 30 km/h', '30 km/h', '40 km/h', '50 km/h', '60 km/h', '80+ km/h'].map((l, i) => line(l, c[i]));
    }
    case 'surface':
      return [
        line('Paved', ROAD_PAVED_COLORS.paved),
        line('Unpaved', ROAD_PAVED_COLORS.unpaved),
        line('Surface unknown', ROAD_PAVED_COLORS.unknown),
      ];
    case 'confidence':
      return [
        line('3–4 of lanes, speed, surface, width tagged', ROAD_CONFIDENCE_COLORS[3]),
        line('2 tagged', ROAD_CONFIDENCE_COLORS[2]),
        line('1 tagged', ROAD_CONFIDENCE_COLORS[1]),
        line('All estimated', ROAD_CONFIDENCE_COLORS[0]),
      ];
    case 'class':
    default:
      return [
        ...CLASS_LEGEND.map(([label, k]) => line(label, ROAD_CLASS_COLORS[k])),
        line('Service road (urban public ones simulated)', ROAD_CLASS_COLORS.service),
        line('Track', ROAD_CLASS_COLORS.track),
        { label: 'Dashed: not in the traffic simulation', color: NEUTRAL.other, shape: 'line' },
        { label: 'Bridge / flyover (OSM)', color: '#f8fafc', shape: 'line' },
        { label: 'Bridge (inferred from a river crossing, dashed)', color: '#cbd5e1', shape: 'line' },
        { label: 'Signalised junction', color: JUNCTION_CONTROL_COLORS.signal, shape: 'swatch' },
      ];
  }
}

const widthExpr = [
  'interpolate',
  ['linear'],
  ['zoom'],
  11,
  ['match', hwExpr, MAJOR_HW, 2.2, MID_HW, 1.4, 0.5],
  16,
  ['match', hwExpr, MAJOR_HW, 7, MID_HW, 4.5, 2.2],
];

const bridgeWidthOf = (cls: unknown) => [
  'interpolate',
  ['linear'],
  ['zoom'],
  11,
  ['match', cls, MAJOR_HW, 4, MID_HW, 3, 2.5],
  16,
  ['match', cls, MAJOR_HW, 11, MID_HW, 8, 5.5],
];
const bridgeWidthExpr = bridgeWidthOf(hwExpr);
/** Bridge spans carry the road class as `class`. */
const spanWidthExpr = bridgeWidthOf(['coalesce', ['get', 'class'], '']);

/**
 * Road inventory: every drivable OSM segment with its attributes (scripts/build_road_inventory.py), coloured
 * by one attribute at a time. Bridges get a light casing; junctions show their control type.
 */
export const roadInventoryLayer: TwinLayerDefinition = {
  id: 'road-inventory',
  name: 'Road Inventory',
  description: 'Every road segment with lanes, speed, surface, jurisdiction and bridges (OpenStreetMap, gaps estimated). Dashed roads (tracks, driveways, parking aisles, private and rural service roads) are listed but not in the traffic simulation.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.95,
  pickableLayerIds: [ROAD_INV_LINE_ID, ROAD_INV_MINOR_ID, ROAD_INV_JUNCTION_ID, ROAD_INV_JUNCTION_MINOR_ID],
  maplibre(ctx) {
    const { map, visible, opacity, theme } = ctx;
    const by = ctx.roadInventoryColorBy ?? 'class';
    if (!visible && !map.getSource(ROAD_INV_SOURCE_ID)) return [];
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:5173';
    const base = DATA_BASE;
    if (!map.getSource(ROAD_INV_SOURCE_ID)) {
      map.addSource(ROAD_INV_SOURCE_ID, { type: 'vector', url: `pmtiles://${origin}${base}${placeFile('road_inventory.pmtiles')}` });
      map.addSource(ROAD_INV_JUNCTION_SOURCE_ID, { type: 'geojson', data: `${base}${placeFile('road_junctions.geojson')}` });
      map.addSource(ROAD_INV_BRIDGE_SOURCE_ID, { type: 'geojson', data: `${base}${placeFile('road_bridges.geojson')}` });
    }
    const visibility = visible ? 'visible' : 'none';
    const beforeId = map.getLayer('buildings-3d') ? 'buildings-3d' : undefined;
    const color = roadInventoryColorExpr(by, theme) as never;

    if (!map.getLayer(ROAD_INV_LINE_ID)) {
      const casing = theme === 'light' ? '#0f172a' : '#f8fafc';
      map.addLayer(
        {
          id: ROAD_INV_BRIDGE_ID,
          type: 'line',
          source: ROAD_INV_BRIDGE_SOURCE_ID,
          filter: ['==', ['get', 'src'], 'osm'],
          layout: { visibility, 'line-cap': 'butt', 'line-join': 'round' },
          paint: { 'line-color': casing, 'line-width': spanWidthExpr as never, 'line-opacity': opacity },
        },
        beforeId
      );
      map.addLayer(
        {
          id: ROAD_INV_BRIDGE_INFERRED_ID,
          type: 'line',
          source: ROAD_INV_BRIDGE_SOURCE_ID,
          filter: ['==', ['get', 'src'], 'inferred'],
          layout: { visibility, 'line-cap': 'butt', 'line-join': 'round' },
          paint: { 'line-color': casing, 'line-width': spanWidthExpr as never, 'line-opacity': opacity, 'line-dasharray': [1, 0.6] },
        },
        beforeId
      );
      map.addLayer(
        {
          id: ROAD_INV_MINOR_ID,
          type: 'line',
          source: ROAD_INV_SOURCE_ID,
          'source-layer': 'road_inventory',
          filter: MINOR_FILTER as never,
          minzoom: 13,
          layout: { visibility, 'line-cap': 'butt', 'line-join': 'round' },
          paint: { 'line-color': color, 'line-width': widthExpr as never, 'line-opacity': opacity, 'line-dasharray': MINOR_DASH },
        },
        beforeId
      );
      map.addLayer(
        {
          id: ROAD_INV_LINE_ID,
          type: 'line',
          source: ROAD_INV_SOURCE_ID,
          'source-layer': 'road_inventory',
          filter: SIM_FILTER as never,
          layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': color, 'line-width': widthExpr as never, 'line-opacity': opacity },
        },
        beforeId
      );
      map.addLayer(
        {
          id: ROAD_INV_SELECTED_ID,
          type: 'line',
          source: ROAD_INV_SOURCE_ID,
          'source-layer': 'road_inventory',
          filter: ['==', ['get', 'seg'], -1],
          layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': HIGHLIGHT.selected, 'line-width': bridgeWidthExpr as never, 'line-opacity': 0.9 },
        },
        beforeId
      );
      const stroke = theme === 'light' ? '#ffffff' : '#0f172a';
      // Uncontrolled junctions (thousands) only at street level; signals and roundabouts from z13.
      map.addLayer(
        {
          id: ROAD_INV_JUNCTION_MINOR_ID,
          type: 'circle',
          source: ROAD_INV_JUNCTION_SOURCE_ID,
          filter: ['==', ['get', 'control'], 'none'],
          minzoom: 16,
          layout: { visibility },
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 2, 18, 3.5],
            'circle-color': JUNCTION_CONTROL_COLORS.none,
            'circle-stroke-color': stroke,
            'circle-stroke-width': 1,
            'circle-opacity': opacity,
          },
        },
        beforeId
      );
      map.addLayer(
        {
          id: ROAD_INV_JUNCTION_ID,
          type: 'circle',
          source: ROAD_INV_JUNCTION_SOURCE_ID,
          filter: ['!=', ['get', 'control'], 'none'],
          minzoom: 13,
          layout: { visibility },
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 3, 18, 7],
            'circle-color': matchExpr(['get', 'control'], JUNCTION_CONTROL_COLORS, NEUTRAL.other) as never,
            'circle-stroke-color': stroke,
            'circle-stroke-width': 1,
            'circle-opacity': opacity,
          },
        },
        beforeId
      );
    } else {
      map.setPaintProperty(ROAD_INV_LINE_ID, 'line-color', color);
      map.setPaintProperty(ROAD_INV_MINOR_ID, 'line-color', color);
    }
    // Over 3D terrain the bridge decks (deck.gl) carry OSM bridges, so the draped segments and their casing step
    // aside; an inferred bridge is a short span on a longer segment, so its segment stays.
    const terrain = Boolean(ctx.terrainEnabled);
    const notDecked = ['!', ['all', ['==', ['to-number', ['get', 'bridge'], 0], 1], ['!=', ['coalesce', ['get', 'bridge_src'], ''], 'inferred']]];
    map.setFilter(ROAD_INV_LINE_ID, (terrain ? ['all', SIM_FILTER, notDecked] : SIM_FILTER) as never);
    map.setFilter(ROAD_INV_MINOR_ID, (terrain ? ['all', MINOR_FILTER, notDecked] : MINOR_FILTER) as never);
    for (const id of [ROAD_INV_BRIDGE_ID, ROAD_INV_BRIDGE_INFERRED_ID]) map.setLayoutProperty(id, 'visibility', visible && !terrain ? 'visible' : 'none');
    for (const id of [ROAD_INV_MINOR_ID, ROAD_INV_LINE_ID, ROAD_INV_SELECTED_ID, ROAD_INV_JUNCTION_MINOR_ID, ROAD_INV_JUNCTION_ID]) {
      map.setLayoutProperty(id, 'visibility', visibility);
    }
    const sel = ctx.selectedFeature;
    const selSeg = sel?.layerId === 'road-inventory' && typeof sel.properties?.seg === 'number' ? sel.properties.seg : -1;
    map.setFilter(ROAD_INV_SELECTED_ID, ['==', ['get', 'seg'], selSeg]);
    map.setPaintProperty(ROAD_INV_LINE_ID, 'line-opacity', opacity);
    map.setPaintProperty(ROAD_INV_MINOR_ID, 'line-opacity', opacity);
    map.setPaintProperty(ROAD_INV_BRIDGE_ID, 'line-opacity', opacity);
    map.setPaintProperty(ROAD_INV_BRIDGE_INFERRED_ID, 'line-opacity', opacity);
    map.setPaintProperty(ROAD_INV_JUNCTION_ID, 'circle-opacity', opacity);
    map.setPaintProperty(ROAD_INV_JUNCTION_MINOR_ID, 'circle-opacity', opacity);
    return [ROAD_INV_LINE_ID, ROAD_INV_MINOR_ID, ROAD_INV_JUNCTION_ID, ROAD_INV_JUNCTION_MINOR_ID];
  },
};
