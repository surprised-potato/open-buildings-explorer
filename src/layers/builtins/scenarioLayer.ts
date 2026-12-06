import type maplibregl from 'maplibre-gl';
import type { LegendItem, TwinLayerDefinition } from '../types';
import { planOverlay } from '../../scenario/store';
import { laneDetailVisible } from './laneDetailLayer';
import { CAT, HIGHLIGHT, NEUTRAL, STATUS } from '../../theme/palette';
import { raiseLayers } from '../layerOrder';

export const SCENARIO_SOURCE_ID = 'scenario-overlay';
const LINE_ID = 'scenario-lines';
const DASH_ID = 'scenario-lines-dashed';
const VOL_ID = 'scenario-volume';
const CASING_ID = 'scenario-bridge-casing';
const POINT_ID = 'scenario-points';
const CHEVRON_ID = 'scenario-oneway-chevrons';
const LEG_ID = 'scenario-junction-legs';
const BAN_ID = 'scenario-turn-bans';
const CTL_ID = 'scenario-control-points';
const CTL_LABEL_ID = 'scenario-control-labels';
const LAYER_IDS = [VOL_ID, CASING_ID, LINE_ID, DASH_ID, LEG_ID, BAN_ID, CHEVRON_ID, POINT_ID, CTL_ID, CTL_LABEL_ID];

export const SCENARIO_COLORS = {
  closed: STATUS.critical,
  restricted: STATUS.warning,
  modified: CAT.violet,
  newRoad: CAT.green,
  more: CAT.orange,
  less: CAT.blue,
  picked: HIGHLIGHT.selected,
  draft: HIGHLIGHT.hover,
  turnBan: STATUS.critical,
  oneWay: CAT.violet,
  controlChanged: CAT.violet,
} as const;

export const SCENARIO_LEGEND: LegendItem[] = [
  { label: 'Closed road', color: SCENARIO_COLORS.closed, shape: 'line' },
  { label: 'Closed to some modes', color: SCENARIO_COLORS.restricted, shape: 'line' },
  { label: 'Changed road', color: SCENARIO_COLORS.modified, shape: 'line' },
  { label: 'New road / bridge', color: SCENARIO_COLORS.newRoad, shape: 'line' },
  { label: 'One-way direction (arrows)', color: SCENARIO_COLORS.oneWay, shape: 'line' },
  { label: 'Banned turn', color: SCENARIO_COLORS.turnBan, shape: 'line' },
  { label: 'Changed junction control', color: SCENARIO_COLORS.controlChanged, shape: 'circle' },
  { label: 'More traffic than today', color: SCENARIO_COLORS.more, shape: 'line' },
  { label: 'Less traffic than today', color: SCENARIO_COLORS.less, shape: 'line' },
];

const kind = ['get', 'kind'] as unknown as maplibregl.ExpressionSpecification;

/** Push the current scenario overlay to the map (called when the Plan state changes). */
export function updateScenarioOverlay(map: maplibregl.Map): void {
  const src = map.getSource(SCENARIO_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  src?.setData(planOverlay() as never);
}

/**
 * The Plan view's drawing: scenario edits (closures, changes, new roads, signals), the roads or junction
 * being picked, the road being drawn, and the traffic change from the last comparison.
 */
export const scenarioLayer: TwinLayerDefinition = {
  id: 'scenario',
  name: 'Scenario Edits',
  description: 'Road closures, changes, new roads and signals in the scenario being planned, and its traffic change.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 1,
  legend: SCENARIO_LEGEND,
  maplibre(ctx) {
    const { map, visible, opacity, theme } = ctx;
    if (!visible && !map.getSource(SCENARIO_SOURCE_ID)) return [];
    if (!map.getSource(SCENARIO_SOURCE_ID)) {
      map.addSource(SCENARIO_SOURCE_ID, { type: 'geojson', data: planOverlay() as never });
    }
    const visibility = visible ? 'visible' : 'none';
    const casing = theme === 'light' ? '#0f172a' : '#f8fafc';
    if (!map.getLayer(LINE_ID)) {
      map.addLayer({
        id: VOL_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        filter: ['in', kind, ['literal', ['more', 'less']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', kind, 'more', SCENARIO_COLORS.more, SCENARIO_COLORS.less],
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['+', 1, ['*', 3, ['get', 'w']]], 16, ['+', 2, ['*', 10, ['get', 'w']]]],
          'line-opacity': 0.75,
        },
      });
      map.addLayer({
        id: CASING_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        filter: ['==', kind, 'new-bridge'],
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': casing, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 6, 16, 14] },
      });
      map.addLayer({
        id: LINE_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        filter: ['in', kind, ['literal', ['modified', 'new-road', 'new-bridge', 'picked']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            kind,
            'modified',
            SCENARIO_COLORS.modified,
            'picked',
            SCENARIO_COLORS.picked,
            SCENARIO_COLORS.newRoad,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 9],
        },
      });
      map.addLayer({
        id: DASH_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        filter: ['in', kind, ['literal', ['closed', 'restricted', 'draft']]],
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': ['match', kind, 'closed', SCENARIO_COLORS.closed, 'restricted', SCENARIO_COLORS.restricted, SCENARIO_COLORS.draft],
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 8],
          'line-dasharray': [1.2, 0.8],
        },
      });
      map.addLayer({
        id: LEG_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        // closer in, the lane-detail layer shows the approaches with their priority signs
        maxzoom: 16.5,
        filter: ['in', kind, ['literal', ['leg-major', 'leg-minor']]],
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': SCENARIO_COLORS.picked,
          'line-width': ['match', kind, 'leg-major', 7, 3],
          'line-opacity': 0.9,
        },
      });
      map.addLayer({
        id: BAN_ID,
        type: 'line',
        source: SCENARIO_SOURCE_ID,
        filter: ['==', kind, 'turn-ban'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        minzoom: 15,
        paint: { 'line-color': SCENARIO_COLORS.turnBan, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 2, 18, 5], 'line-dasharray': [0.6, 1.2] },
      });
      map.addLayer({
        id: CHEVRON_ID,
        type: 'symbol',
        source: SCENARIO_SOURCE_ID,
        filter: ['==', kind, 'oneway'],
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 45,
          'text-field': '>',
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 12, 18, 22],
          'text-keep-upright': false,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'text-rotation-alignment': 'map',
        },
        paint: { 'text-color': SCENARIO_COLORS.oneWay, 'text-halo-color': casing, 'text-halo-width': 1.5 },
      });
      map.addLayer({
        id: POINT_ID,
        type: 'circle',
        source: SCENARIO_SOURCE_ID,
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['in', ['slice', kind, 0, 4], ['literal', ['ctl-', 'turn']]]]],
        paint: {
          'circle-radius': ['match', kind, 'draft-point', 4, 'draft-snap', 6, 8],
          'circle-color': [
            'match',
            kind,
            'signal-add',
            STATUS.critical,
            'signal-remove',
            NEUTRAL.other,
            'signal-retime',
            STATUS.warning,
            'picked-node',
            SCENARIO_COLORS.picked,
            'draft-snap',
            SCENARIO_COLORS.newRoad,
            SCENARIO_COLORS.draft,
          ],
          'circle-stroke-color': casing,
          'circle-stroke-width': 2,
        },
      });
      map.addLayer({
        id: CTL_ID,
        type: 'circle',
        source: SCENARIO_SOURCE_ID,
        filter: ['in', ['slice', kind, 0, 4], ['literal', ['ctl-']]],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 5, 17, 11],
          'circle-color': ['match', kind, 'ctl-signal', STATUS.critical, 'ctl-allway-stop', STATUS.serious, 'ctl-yield', STATUS.warning, 'ctl-priority', CAT.blue, 'ctl-uncontrolled', NEUTRAL.other, SCENARIO_COLORS.controlChanged],
          'circle-stroke-color': SCENARIO_COLORS.controlChanged,
          'circle-stroke-width': 3,
        },
      });
      map.addLayer({
        id: CTL_LABEL_ID,
        type: 'symbol',
        source: SCENARIO_SOURCE_ID,
        filter: ['any', ['in', ['slice', kind, 0, 4], ['literal', ['ctl-']]], ['==', kind, 'turn-ban-x']],
        minzoom: 14.5,
        layout: { 'text-field': ['get', 'label'], 'text-size': 11, 'text-offset': [0, 1.5], 'text-anchor': 'top', 'text-allow-overlap': true },
        paint: { 'text-color': theme === 'light' ? '#0f172a' : '#f8fafc', 'text-halo-color': theme === 'light' ? 'rgba(255,255,255,0.9)' : 'rgba(11,18,32,0.9)', 'text-halo-width': 1.5 },
      });
    } else {
      updateScenarioOverlay(map);
    }
    for (const id of LAYER_IDS) map.setLayoutProperty(id, 'visibility', visibility);
    // keep the scenario drawing above the roads and buildings (and below the deck.gl vehicles)
    raiseLayers(map, LAYER_IDS);
    // with the lane drawing on, close in it outlines edited and selected roads itself
    map.setLayerZoomRange(LINE_ID, 0, laneDetailVisible(map) ? 15.5 : 24);
    map.setPaintProperty(LINE_ID, 'line-opacity', opacity);
    map.setPaintProperty(DASH_ID, 'line-opacity', opacity);
    return [];
  },
};
