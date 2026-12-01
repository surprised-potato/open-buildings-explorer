import type { ExpressionSpecification } from 'maplibre-gl';
import { POWER_COLORS, POWER_FUEL_COLORS, POWER_FUEL_LABELS } from '../../theme/palette';
import type { PowerGridFilterKey, PowerGridFilters, TwinLayerDefinition } from '../types';
import { DATA_BASE } from '../../utils/appBase';

export const POWER_GRID_SOURCE_ID = 'region-power-grid';
export const POWER_PLANTS_FILL_ID = 'power-plants-fill';
export const POWER_PLANTS_LINE_ID = 'power-plants-line';
export const POWER_PLANTS_POINT_ID = 'power-plants-point';
export const POWER_SUBSTATIONS_FILL_ID = 'power-substations-fill';
export const POWER_SUBSTATIONS_LINE_ID = 'power-substations-line';
export const POWER_SUBSTATIONS_POINT_ID = 'power-substations-point';
export const POWER_LINES_CASING_ID = 'power-lines-casing';
export const POWER_LINES_SOLID_ID = 'power-lines-solid';
export const POWER_LINES_DASHED_ID = 'power-lines-dashed';
export const POWER_TOWERS_POINT_ID = 'power-towers-point';
export const POWER_LABELS_ID = 'power-labels';
/** Line and cable names follow the line; symbol-placement cannot be data-driven, so they get their own layer. */
export const POWER_LINE_LABELS_ID = 'power-labels-line';

export const DEFAULT_POWER_GRID_FILTERS: PowerGridFilters = {
  ehv230: true,
  hv138: true,
  sub69: true,
  dist: true,
  towers: true,
  substations: true,
  plants: true,
};

export const POWER_GRID_FILTER_OPTIONS: Array<{
  key: PowerGridFilterKey;
  label: string;
  color: string;
}> = [
  { key: 'ehv230', label: '230 kV+ (EHV / HVDC)', color: POWER_COLORS.ehv },
  { key: 'hv138', label: '138 kV (HV)', color: POWER_COLORS.hv },
  { key: 'sub69', label: '69 kV (Sub-TX)', color: POWER_COLORS.subTx },
  { key: 'dist', label: 'Dist / Cable / Other', color: POWER_COLORS.dist },
  { key: 'towers', label: 'Towers (z13+)', color: POWER_COLORS.towers },
  { key: 'substations', label: 'Substations', color: POWER_COLORS.substations },
  { key: 'plants', label: 'Power Plants', color: POWER_COLORS.plants },
];

/** Plant colour by fuel (plant_source); fuels without a colour keep the plant green. */
export const PLANT_COLOR_EXPR: ExpressionSpecification = [
  'match',
  ['get', 'plant_source'],
  ...Object.entries(POWER_FUEL_COLORS).flat(),
  POWER_COLORS.plants,
] as unknown as ExpressionSpecification;

/** Marker radius grows with installed capacity (MW); plants with no figure get the small size. */
const plantRadius = (small: number, big: number): ExpressionSpecification =>
  [
    'interpolate',
    ['linear'],
    ['coalesce', ['to-number', ['get', 'installed_mw']], 5],
    0,
    small,
    50,
    small + (big - small) * 0.45,
    200,
    big,
  ] as unknown as ExpressionSpecification;

const LINE_COLOR_EXPR: ExpressionSpecification = [
  'case',
  ['==', ['get', 'kind'], 'cable'],
  POWER_COLORS.dist,
  [
    'match',
    ['get', 'voltage_tier'],
    '230+',
    POWER_COLORS.ehv,
    '138',
    POWER_COLORS.hv,
    '69',
    POWER_COLORS.subTx,
    'dist',
    POWER_COLORS.unknown,
    POWER_COLORS.dist,
  ],
];

const LINE_WIDTH_EXPR: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  9,
  ['match', ['get', 'voltage_tier'], '230+', 2.4, '138', 1.8, '69', 1.3, 1.0],
  15,
  ['match', ['get', 'voltage_tier'], '230+', 4.8, '138', 3.6, '69', 2.6, 1.8],
];

function buildActiveTiers(filters: PowerGridFilters): string[] {
  const tiers: string[] = [];
  if (filters.ehv230) tiers.push('230+');
  if (filters.hv138) tiers.push('138');
  if (filters.sub69) tiers.push('69');
  if (filters.dist) tiers.push('dist', 'unknown');
  return tiers;
}

export const powerGridLayer: TwinLayerDefinition = {
  id: 'power-grid',
  name: 'Power Grid & Substations',
  description:
    'NGCP transmission corridors, towers, substations, and power plants (OSM + manual & future feeder overlays).',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.9,
  pickableLayerIds: [
    POWER_LINES_SOLID_ID,
    POWER_LINES_DASHED_ID,
    POWER_SUBSTATIONS_FILL_ID,
    POWER_SUBSTATIONS_POINT_ID,
    POWER_PLANTS_FILL_ID,
    POWER_PLANTS_POINT_ID,
    POWER_TOWERS_POINT_ID,
  ],
  legend: [
    { label: '230–350 kV (EHV / HVDC)', color: POWER_COLORS.ehv, shape: 'line' },
    { label: '138 kV Transmission', color: POWER_COLORS.hv, shape: 'line' },
    { label: '69 kV Sub-transmission', color: POWER_COLORS.subTx, shape: 'line' },
    { label: 'Submarine / Dist / Inferred (dashed)', color: POWER_COLORS.dist, shape: 'line' },
    { label: 'Substation', color: POWER_COLORS.substations, shape: 'circle' },
    ...Object.keys(POWER_FUEL_COLORS).map((f) => ({ label: `Plant: ${POWER_FUEL_LABELS[f]}`, color: POWER_FUEL_COLORS[f], shape: 'swatch' as const })),
  ],
  maplibre(ctx) {
    const { map, visible, opacity, powerGridFilters, theme } = ctx;
    const base = DATA_BASE;
    const filters = powerGridFilters ?? DEFAULT_POWER_GRID_FILTERS;
    const activeTiers = buildActiveTiers(filters);

    if (!map.getSource(POWER_GRID_SOURCE_ID)) {
      map.addSource(POWER_GRID_SOURCE_ID, {
        type: 'geojson',
        data: `${base}data/_region/power_grid.geojson`,
      });
    }

    const belowBuildings = map.getLayer('buildings-3d') ? 'buildings-3d' : undefined;
    const linesVisible = visible && activeTiers.length > 0 ? 'visible' : 'none';
    const subVis = visible && filters.substations ? 'visible' : 'none';
    const plantVis = visible && filters.plants ? 'visible' : 'none';
    const towerVis = visible && filters.towers ? 'visible' : 'none';
    const labelVis =
      visible && (filters.substations || filters.plants || activeTiers.length > 0)
        ? 'visible'
        : 'none';

    const tierList = activeTiers.length > 0 ? activeTiers : ['__none__'];
    const baseLineFilter: ExpressionSpecification = [
      'all',
      ['in', ['get', 'kind'], ['literal', ['line', 'minor_line', 'cable']]],
      ['in', ['get', 'voltage_tier'], ['literal', tierList]],
    ];
    const solidLineFilter: ExpressionSpecification = [
      'all',
      baseLineFilter,
      ['!=', ['get', 'confidence'], 'inferred'],
      ['==', ['coalesce', ['get', 'status'], 'operational'], 'operational'],
    ];
    const dashedLineFilter: ExpressionSpecification = [
      'all',
      baseLineFilter,
      [
        'any',
        ['==', ['get', 'confidence'], 'inferred'],
        ['!=', ['coalesce', ['get', 'status'], 'operational'], 'operational'],
      ],
    ];

    const labelParts: ExpressionSpecification[] = [];
    if (filters.substations) {
      labelParts.push(['==', ['get', 'kind'], 'substation']);
    }
    if (filters.plants) {
      labelParts.push(['==', ['get', 'kind'], 'plant']);
    }
    if (activeTiers.length > 0) {
      labelParts.push([
        'all',
        ['in', ['get', 'kind'], ['literal', ['line', 'cable']]],
        ['in', ['get', 'voltage_tier'], ['literal', tierList]],
      ]);
    }
    const labelFilter: ExpressionSpecification =
      labelParts.length > 0
        ? ['all', ['has', 'name'], ['any', ...labelParts]]
        : ['==', ['get', 'kind'], '__none__'];
    const isLineKind: ExpressionSpecification = ['in', ['get', 'kind'], ['literal', ['line', 'cable']]];
    const pointLabelFilter: ExpressionSpecification = ['all', labelFilter, ['!', isLineKind]];
    const lineLabelFilter: ExpressionSpecification = ['all', labelFilter, isLineKind];

    const haloColor = theme === 'light' ? '#f8fafc' : '#0b1220';
    const textColor = theme === 'light' ? '#0f172a' : '#f8fafc';
    const strokeColor = theme === 'light' ? '#ffffff' : '#0f172a';

    if (!map.getLayer(POWER_PLANTS_FILL_ID)) {
      map.addLayer(
        {
          id: POWER_PLANTS_FILL_ID,
          type: 'fill',
          source: POWER_GRID_SOURCE_ID,
          filter: [
            'all',
            ['==', ['get', 'kind'], 'plant'],
            ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          ],
          layout: { visibility: plantVis },
          paint: { 'fill-color': PLANT_COLOR_EXPR, 'fill-opacity': opacity * 0.4 },
        },
        belowBuildings
      );
      map.addLayer(
        {
          id: POWER_PLANTS_LINE_ID,
          type: 'line',
          source: POWER_GRID_SOURCE_ID,
          filter: [
            'all',
            ['==', ['get', 'kind'], 'plant'],
            ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          ],
          layout: { visibility: plantVis },
          paint: { 'line-color': PLANT_COLOR_EXPR, 'line-width': 1.8, 'line-opacity': opacity },
        },
        belowBuildings
      );
      map.addLayer(
        {
          id: POWER_SUBSTATIONS_FILL_ID,
          type: 'fill',
          source: POWER_GRID_SOURCE_ID,
          filter: [
            'all',
            ['==', ['get', 'kind'], 'substation'],
            ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          ],
          layout: { visibility: subVis },
          paint: { 'fill-color': POWER_COLORS.substations, 'fill-opacity': opacity * 0.35 },
        },
        belowBuildings
      );
      map.addLayer(
        {
          id: POWER_SUBSTATIONS_LINE_ID,
          type: 'line',
          source: POWER_GRID_SOURCE_ID,
          filter: [
            'all',
            ['==', ['get', 'kind'], 'substation'],
            ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          ],
          layout: { visibility: subVis },
          paint: { 'line-color': POWER_COLORS.substations, 'line-width': 1.8, 'line-opacity': opacity },
        },
        belowBuildings
      );

      map.addLayer({
        id: POWER_LINES_CASING_ID,
        type: 'line',
        source: POWER_GRID_SOURCE_ID,
        filter: baseLineFilter,
        layout: { visibility: linesVisible, 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': strokeColor,
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            9,
            ['match', ['get', 'voltage_tier'], '230+', 4.2, '138', 3.4, '69', 2.6, 2.0],
            15,
            ['match', ['get', 'voltage_tier'], '230+', 7.2, '138', 5.8, '69', 4.4, 3.2],
          ],
          'line-opacity': opacity * 0.65,
        },
      });
      map.addLayer({
        id: POWER_LINES_SOLID_ID,
        type: 'line',
        source: POWER_GRID_SOURCE_ID,
        filter: solidLineFilter,
        layout: { visibility: linesVisible, 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': LINE_COLOR_EXPR,
          'line-width': LINE_WIDTH_EXPR,
          'line-opacity': opacity,
        },
      });
      map.addLayer({
        id: POWER_LINES_DASHED_ID,
        type: 'line',
        source: POWER_GRID_SOURCE_ID,
        filter: dashedLineFilter,
        layout: { visibility: linesVisible, 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': LINE_COLOR_EXPR,
          'line-width': LINE_WIDTH_EXPR,
          'line-dasharray': [3, 2],
          'line-opacity': opacity,
        },
      });

      map.addLayer({
        id: POWER_TOWERS_POINT_ID,
        type: 'circle',
        source: POWER_GRID_SOURCE_ID,
        minzoom: 13,
        filter: ['all', ['==', ['get', 'kind'], 'tower'], ['==', ['geometry-type'], 'Point']],
        layout: { visibility: towerVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.4, 16, 5.2],
          'circle-color': POWER_COLORS.towers,
          'circle-stroke-color': strokeColor,
          'circle-stroke-width': 1.2,
          'circle-opacity': opacity,
          'circle-stroke-opacity': opacity,
        },
      });

      map.addLayer({
        id: POWER_PLANTS_POINT_ID,
        type: 'circle',
        source: POWER_GRID_SOURCE_ID,
        filter: ['all', ['==', ['get', 'kind'], 'plant'], ['==', ['geometry-type'], 'Point']],
        layout: { visibility: plantVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, plantRadius(3.5, 7), 14, plantRadius(6, 14)],
          'circle-color': PLANT_COLOR_EXPR,
          'circle-stroke-color': strokeColor,
          'circle-stroke-width': 1.6,
          'circle-opacity': opacity,
          'circle-stroke-opacity': opacity,
        },
      });

      map.addLayer({
        id: POWER_SUBSTATIONS_POINT_ID,
        type: 'circle',
        source: POWER_GRID_SOURCE_ID,
        filter: ['all', ['==', ['get', 'kind'], 'substation'], ['==', ['geometry-type'], 'Point']],
        layout: { visibility: subVis },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4.2, 14, 7.5],
          'circle-color': POWER_COLORS.substations,
          'circle-stroke-color': strokeColor,
          'circle-stroke-width': 1.8,
          'circle-opacity': opacity,
          'circle-stroke-opacity': opacity,
        },
      });

      map.addLayer({
        id: POWER_LABELS_ID,
        type: 'symbol',
        source: POWER_GRID_SOURCE_ID,
        minzoom: 11.5,
        filter: pointLabelFilter,
        layout: {
          visibility: labelVis,
          'text-field': [
            'case',
            ['has', 'voltage_kv'],
            ['concat', ['get', 'name'], ' · ', ['to-string', ['get', 'voltage_kv']], ' kV'],
            ['get', 'name'],
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-offset': [0, 1.1],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': textColor,
          'text-halo-color': haloColor,
          'text-halo-width': 1.4,
          'text-opacity': opacity,
        },
      });
      map.addLayer({
        id: POWER_LINE_LABELS_ID,
        type: 'symbol',
        source: POWER_GRID_SOURCE_ID,
        minzoom: 11.5,
        filter: lineLabelFilter,
        layout: {
          visibility: labelVis,
          'text-field': [
            'case',
            ['has', 'voltage_kv'],
            ['concat', ['get', 'name'], ' · ', ['to-string', ['get', 'voltage_kv']], ' kV'],
            ['get', 'name'],
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-optional': true,
          'symbol-placement': 'line',
        },
        paint: {
          'text-color': textColor,
          'text-halo-color': haloColor,
          'text-halo-width': 1.4,
          'text-opacity': opacity,
        },
      });
    } else {
      for (const id of [POWER_PLANTS_FILL_ID, POWER_PLANTS_LINE_ID, POWER_PLANTS_POINT_ID]) {
        map.setLayoutProperty(id, 'visibility', plantVis);
      }
      for (const id of [POWER_SUBSTATIONS_FILL_ID, POWER_SUBSTATIONS_LINE_ID, POWER_SUBSTATIONS_POINT_ID]) {
        map.setLayoutProperty(id, 'visibility', subVis);
      }
      for (const id of [POWER_LINES_CASING_ID, POWER_LINES_SOLID_ID, POWER_LINES_DASHED_ID]) {
        map.setLayoutProperty(id, 'visibility', linesVisible);
      }
      map.setFilter(POWER_LINES_CASING_ID, baseLineFilter);
      map.setFilter(POWER_LINES_SOLID_ID, solidLineFilter);
      map.setFilter(POWER_LINES_DASHED_ID, dashedLineFilter);
      map.setLayoutProperty(POWER_TOWERS_POINT_ID, 'visibility', towerVis);
      map.setLayoutProperty(POWER_LABELS_ID, 'visibility', labelVis);
      map.setFilter(POWER_LABELS_ID, pointLabelFilter);
      map.setLayoutProperty(POWER_LINE_LABELS_ID, 'visibility', labelVis);
      map.setFilter(POWER_LINE_LABELS_ID, lineLabelFilter);

      map.setPaintProperty(POWER_PLANTS_FILL_ID, 'fill-opacity', opacity * 0.28);
      map.setPaintProperty(POWER_PLANTS_LINE_ID, 'line-opacity', opacity);
      map.setPaintProperty(POWER_SUBSTATIONS_FILL_ID, 'fill-opacity', opacity * 0.35);
      map.setPaintProperty(POWER_SUBSTATIONS_LINE_ID, 'line-opacity', opacity);
      map.setPaintProperty(POWER_LINES_CASING_ID, 'line-opacity', opacity * 0.65);
      map.setPaintProperty(POWER_LINES_SOLID_ID, 'line-opacity', opacity);
      map.setPaintProperty(POWER_LINES_DASHED_ID, 'line-opacity', opacity);
      map.setPaintProperty(POWER_TOWERS_POINT_ID, 'circle-opacity', opacity);
      map.setPaintProperty(POWER_TOWERS_POINT_ID, 'circle-stroke-opacity', opacity);
      map.setPaintProperty(POWER_PLANTS_POINT_ID, 'circle-opacity', opacity);
      map.setPaintProperty(POWER_PLANTS_POINT_ID, 'circle-stroke-opacity', opacity);
      map.setPaintProperty(POWER_SUBSTATIONS_POINT_ID, 'circle-opacity', opacity);
      map.setPaintProperty(POWER_SUBSTATIONS_POINT_ID, 'circle-stroke-opacity', opacity);
      map.setPaintProperty(POWER_LABELS_ID, 'text-opacity', opacity);
      map.setPaintProperty(POWER_LABELS_ID, 'text-color', textColor);
      map.setPaintProperty(POWER_LABELS_ID, 'text-halo-color', haloColor);
      map.setPaintProperty(POWER_LINE_LABELS_ID, 'text-opacity', opacity);
      map.setPaintProperty(POWER_LINE_LABELS_ID, 'text-color', textColor);
      map.setPaintProperty(POWER_LINE_LABELS_ID, 'text-halo-color', haloColor);
    }

    return [
      POWER_LINES_SOLID_ID,
      POWER_LINES_DASHED_ID,
      POWER_SUBSTATIONS_FILL_ID,
      POWER_SUBSTATIONS_POINT_ID,
      POWER_PLANTS_FILL_ID,
      POWER_PLANTS_POINT_ID,
      POWER_TOWERS_POINT_ID,
    ];
  },
};
