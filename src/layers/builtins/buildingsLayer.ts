import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type {
  BasemapTheme,
  PopulationSource,
  BuildingClassConfidenceFilter,
  BuildingColorMode,
  LegendItem,
  TwinLayerDefinition,
} from '../types';
import { placeFile, placePmtiles } from '../../utils/place';
import { regionBuildingShards, regionFile } from '../../utils/regionTiles';

function getOriginAndBase(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${origin}${base}`;
}

export function getBuildingLegend(mode: BuildingColorMode): LegendItem[] {
  switch (mode) {
    case 'source':
      return [
        { label: 'Measured Height', color: '#10b981', shape: 'swatch' },
        { label: 'From Floor Count', color: '#3b82f6', shape: 'swatch' },
        { label: 'Class/Area Heuristic', color: '#f59e0b', shape: 'swatch' },
      ];
    case 'class':
      return [
        { label: 'Residential', color: '#60a5fa', shape: 'swatch' },
        { label: 'Commercial / Retail', color: '#f59e0b', shape: 'swatch' },
        { label: 'Mixed-Use', color: '#ec4899', shape: 'swatch' },
        { label: 'Office', color: '#818cf8', shape: 'swatch' },
        { label: 'Civic / Edu', color: '#2dd4bf', shape: 'swatch' },
        { label: 'Healthcare', color: '#f43f5e', shape: 'swatch' },
        { label: 'Industrial', color: '#a78bfa', shape: 'swatch' },
        { label: 'Religious', color: '#e879f9', shape: 'swatch' },
        { label: 'Other / Unknown', color: '#94a3b8', shape: 'swatch' },
      ];
    case 'clay':
      return [{ label: 'Architectural Clay', color: '#cbd5e1', shape: 'swatch' }];
    case 'population':
      return [
        { label: 'No residents (est.)', color: '#334155', shape: 'swatch' },
        { label: '1–2 residents', color: '#38bdf8', shape: 'swatch' },
        { label: '3–5', color: '#2dd4bf', shape: 'swatch' },
        { label: '6–11', color: '#f59e0b', shape: 'swatch' },
        { label: '12–29', color: '#f97316', shape: 'swatch' },
        { label: '30+', color: '#ef4444', shape: 'swatch' },
        { label: 'Outside this LGU', color: '#64748b', shape: 'swatch' },
      ];
    case 'yearBuilt':
      return [
        { label: 'By 2016', color: '#475569', shape: 'swatch' },
        { label: '2017', color: '#3b82f6', shape: 'swatch' },
        { label: '2018', color: '#06b6d4', shape: 'swatch' },
        { label: '2019', color: '#14b8a6', shape: 'swatch' },
        { label: '2020', color: '#22c55e', shape: 'swatch' },
        { label: '2021', color: '#a3e635', shape: 'swatch' },
        { label: '2022', color: '#facc15', shape: 'swatch' },
        { label: '2023', color: '#f97316', shape: 'swatch' },
        { label: 'No signal in 2023 imagery', color: '#1e293b', shape: 'swatch' },
        { label: 'Outside this LGU', color: '#64748b', shape: 'swatch' },
      ];
    case 'electricity':
      return [
        { label: 'Likely electrified', color: '#facc15', shape: 'swatch' },
        { label: 'Uncertain', color: '#a3a3a3', shape: 'swatch' },
        { label: 'Likely unelectrified', color: '#3b82f6', shape: 'swatch' },
        { label: 'Unelectrified, remote (1 km+)', color: '#ef4444', shape: 'swatch' },
        { label: 'Remote, no settlement score', color: '#f97316', shape: 'swatch' },
        { label: 'Built after 2020', color: '#475569', shape: 'swatch' },
        { label: 'No data', color: '#1e293b', shape: 'swatch' },
        { label: 'Outside this LGU', color: '#64748b', shape: 'swatch' },
      ];
    case 'height':
    default:
      return [
        { label: '< 6 m (Low-rise)', color: '#38bdf8', shape: 'swatch' },
        { label: '6–12 m', color: '#2dd4bf', shape: 'swatch' },
        { label: '12–24 m', color: '#f59e0b', shape: 'swatch' },
        { label: '24–45 m', color: '#f97316', shape: 'swatch' },
        { label: '45 m+ (High-rise)', color: '#ef4444', shape: 'swatch' },
      ];
  }
}

export const POI_CATEGORY_COLORS: Record<string, string> = {
  commercial: '#f59e0b',
  retail: '#fb923c',
  food: '#f97316',
  hotel: '#fbbf24',
  office: '#818cf8',
  healthcare: '#f43f5e',
  education: '#2dd4bf',
  civic: '#34d399',
  religious: '#e879f9',
  industrial: '#a78bfa',
  leisure: '#38bdf8',
  other: '#94a3b8',
};

/** Per-building value: the tile attribute (region tiles bake it in), else feature state (per-LGU tiles), else -1. */
function bakedOrState(attr: string, state: string): ExpressionSpecification {
  return ['coalesce', ['get', attr], ['feature-state', state], -1] as unknown as ExpressionSpecification;
}

function buildBuildingColorExpression(
  mode: BuildingColorMode,
  theme: BasemapTheme,
  poiCategoryFilter?: string,
  confidenceFilter?: BuildingClassConfidenceFilter,
  populationSource: PopulationSource = 'psa'
): ExpressionSpecification {
  if (poiCategoryFilter && poiCategoryFilter !== 'all') {
    const matchColor = POI_CATEGORY_COLORS[poiCategoryFilter] ?? '#f59e0b';
    const mutedColor = theme === 'light' ? '#cbd5e1' : '#334155';
    return [
      'case',
      ['boolean', ['feature-state', 'tripOrigin'], false],
      '#22c55e',
      ['boolean', ['feature-state', 'tripDest'], false],
      '#ef4444',
      ['boolean', ['feature-state', 'selected'], false],
      '#fde047',
      ['boolean', ['feature-state', 'hover'], false],
      '#38bdf8',
      ['boolean', ['feature-state', 'catMatch'], false],
      matchColor,
      mutedColor,
    ];
  }

  let baseExpr: ExpressionSpecification;

  if (mode === 'source') {
    baseExpr = [
      'match',
      ['get', 'height_source'],
      'measured',
      '#10b981',
      'floors',
      '#3b82f6',
      'estimated',
      '#f59e0b',
      '#94a3b8',
    ];
  } else if (mode === 'class') {
    baseExpr = [
      'match',
      ['downcase', ['coalesce', ['get', 'bclass'], 'unknown']],
      'residential',
      '#60a5fa',
      'house',
      '#60a5fa',
      'detached',
      '#60a5fa',
      'semidetached_house',
      '#60a5fa',
      'terrace',
      '#60a5fa',
      'bungalow',
      '#60a5fa',
      'apartments',
      '#3b82f6',
      'dormitory',
      '#3b82f6',
      'commercial',
      '#f59e0b',
      'retail',
      '#fb923c',
      'hotel',
      '#fbbf24',
      'resort',
      '#fbbf24',
      'mixed_use',
      '#ec4899',
      'office',
      '#818cf8',
      'civic',
      '#34d399',
      'public',
      '#34d399',
      'government',
      '#34d399',
      'school',
      '#2dd4bf',
      'education',
      '#2dd4bf',
      'college',
      '#2dd4bf',
      'university',
      '#2dd4bf',
      'hospital',
      '#f43f5e',
      'healthcare',
      '#f43f5e',
      'clinic',
      '#f43f5e',
      'industrial',
      '#a78bfa',
      'warehouse',
      '#a78bfa',
      'factory',
      '#a78bfa',
      'manufacture',
      '#a78bfa',
      'religious',
      '#e879f9',
      'church',
      '#e879f9',
      'cathedral',
      '#e879f9',
      'chapel',
      '#e879f9',
      'mosque',
      '#e879f9',
      'temple',
      '#e879f9',
      '#94a3b8',
    ];
  } else if (mode === 'population') {
    // Estimated residents per building: tile attribute 'res' / 'res_wp' (region tiles), or feature state 'res'
    // (per-LGU tiles, see TwinViewport); -1 = building not in the table.
    baseExpr = [
      'step',
      bakedOrState(populationSource === 'worldpop' ? 'res_wp' : 'res', 'res'),
      '#64748b',
      0,
      '#334155',
      0.5,
      '#38bdf8',
      2.5,
      '#2dd4bf',
      5.5,
      '#f59e0b',
      11.5,
      '#f97316',
      29.5,
      '#ef4444',
    ] as unknown as ExpressionSpecification;
  } else if (mode === 'yearBuilt') {
    // First year seen in Open Buildings 2.5D Temporal, set as feature state 'fy' (see TwinViewport) from
    // building_first_seen.bin: 0 no signal, 1 by 2016, 2..8 = 2017..2023; -1 = not in the table.
    baseExpr = [
      'match',
      bakedOrState('fy', 'fy'),
      0,
      '#1e293b',
      1,
      '#475569',
      2,
      '#3b82f6',
      3,
      '#06b6d4',
      4,
      '#14b8a6',
      5,
      '#22c55e',
      6,
      '#a3e635',
      7,
      '#facc15',
      8,
      '#f97316',
      '#64748b',
    ] as unknown as ExpressionSpecification;
  } else if (mode === 'electricity') {
    // Night-light electrification class (HREA 2020), set as feature state 'el' (see TwinViewport) from
    // building_electrification.bin: 0 no data, 1 built after 2020, 2 electrified, 3 uncertain,
    // 4 unelectrified, 5 unelectrified and remote, 6 remote without a settlement score; -1 = not in the table.
    baseExpr = [
      'match',
      bakedOrState('el', 'el'),
      0,
      '#1e293b',
      1,
      '#475569',
      2,
      '#facc15',
      3,
      '#a3a3a3',
      4,
      '#3b82f6',
      5,
      '#ef4444',
      6,
      '#f97316',
      '#64748b',
    ] as unknown as ExpressionSpecification;
  } else if (mode === 'clay') {
    const clayColor = theme === 'dark' ? '#cbd5e1' : '#e2e8f0';
    baseExpr = ['literal', clayColor] as unknown as ExpressionSpecification;
    return [
      'case',
      ['boolean', ['feature-state', 'tripOrigin'], false],
      '#22c55e',
      ['boolean', ['feature-state', 'tripDest'], false],
      '#ef4444',
      ['boolean', ['feature-state', 'selected'], false],
      '#fde047',
      ['boolean', ['feature-state', 'hover'], false],
      '#38bdf8',
      clayColor,
    ];
  } else {
    baseExpr = [
      'interpolate',
      ['linear'],
      ['coalesce', ['get', 'effective_height'], ['get', 'height'], 5],
      4,
      '#38bdf8',
      10,
      '#2dd4bf',
      18,
      '#f59e0b',
      32,
      '#f97316',
      55,
      '#ef4444',
    ];
  }

  return [
    'case',
    ['boolean', ['feature-state', 'tripOrigin'], false],
    '#22c55e',
    ['boolean', ['feature-state', 'tripDest'], false],
    '#ef4444',
    ['boolean', ['feature-state', 'selected'], false],
    '#fde047',
    ['boolean', ['feature-state', 'hover'], false],
    '#38bdf8',
    ...(mode === 'class' && confidenceFilter === 'hide_inferred'
      ? [
          [
            '==',
            ['coalesce', ['get', 'class_confidence'], 'unknown'],
            'inferred',
          ] as unknown as ExpressionSpecification,
          theme === 'light' ? '#cbd5e1' : '#475569',
        ]
      : mode === 'class' && confidenceFilter === 'verified_only'
        ? [
            [
              '!=',
              ['coalesce', ['get', 'class_confidence'], 'unknown'],
              'verified',
            ] as unknown as ExpressionSpecification,
            theme === 'light' ? '#cbd5e1' : '#475569',
          ]
        : []),
    baseExpr,
  ];
}

/** Colour of the zoomed-out 100 m / 400 m building-mass cells (region tiles), following the colour mode. */
export function buildMassColorExpression(
  mode: BuildingColorMode,
  theme: BasemapTheme,
  populationSource: PopulationSource = 'psa'
): ExpressionSpecification {
  if (mode === 'height') {
    return ['interpolate', ['linear'], ['get', 'h'], 4, '#38bdf8', 10, '#2dd4bf', 18, '#f59e0b', 32, '#f97316', 55, '#ef4444'] as unknown as ExpressionSpecification;
  }
  if (mode === 'population') {
    return [
      'step', ['get', populationSource === 'worldpop' ? 'res_wp' : 'res'],
      '#334155', 1, '#38bdf8', 15, '#2dd4bf', 50, '#f59e0b', 150, '#f97316', 400, '#ef4444',
    ] as unknown as ExpressionSpecification;
  }
  if (mode === 'electricity') {
    return [
      'case', ['has', 'lit'],
      ['interpolate', ['linear'], ['get', 'lit'], 0, '#ef4444', 0.5, '#a3a3a3', 1, '#facc15'],
      '#1e293b',
    ] as unknown as ExpressionSpecification;
  }
  if (mode === 'class') {
    const byClass = buildBuildingColorExpression('class', theme);
    // Same palette as the buildings, keyed on the cell's most common class.
    return JSON.parse(JSON.stringify(byClass[byClass.length - 1]).replace('["get","bclass"]', '["get","cls"]'));
  }
  const lo = theme === 'light' ? '#cbd5e1' : '#334155';
  const hi = theme === 'light' ? '#64748b' : '#cbd5e1';
  return ['interpolate', ['linear'], ['get', 'cov'], 0, lo, 40, hi] as unknown as ExpressionSpecification;
}

export const BUILDINGS_SOURCE_ID = 'bacolod-buildings';
export const BUILDINGS_LAYER_ID = 'buildings-3d';

/**
 * Map sources holding buildings: one per region shard (latitude band), or the single per-LGU source. Shard 0
 * keeps BUILDINGS_SOURCE_ID, so code written for one source still works for it.
 */
export function buildingSourceIds(): string[] {
  const n = Math.max(1, regionBuildingShards().length);
  return Array.from({ length: n }, (_, k) => (k === 0 ? BUILDINGS_SOURCE_ID : `${BUILDINGS_SOURCE_ID}-${k}`));
}

/** The fill-extrusion layer of each building source, in the same order. */
export function buildingLayerIds(): string[] {
  return buildingSourceIds().map((_, k) => (k === 0 ? BUILDINGS_LAYER_ID : `${BUILDINGS_LAYER_ID}-${k}`));
}

export function isBuildingLayerId(id: string | undefined): boolean {
  return Boolean(id) && (id === BUILDINGS_LAYER_ID || id!.startsWith(`${BUILDINGS_LAYER_ID}-`));
}

/** Feature state on a building, in whichever source holds it (setting it on the others is harmless). */
export function setBuildingState(map: MapLibreMap, id: string | number, state: Record<string, unknown>): void {
  for (const source of buildingSourceIds()) {
    if (!map.getSource(source)) continue;
    try {
      map.setFeatureState({ source, sourceLayer: 'buildings', id }, state);
    } catch {
      // Tile not loaded yet; ignore
    }
  }
}
export const BUILDINGS_MASS_SOURCE_ID = 'region-building-mass';
export const BUILDINGS_MASS_LAYER_ID = 'buildings-mass';
export const BUILDINGS_MASS_LO_LAYER_ID = 'buildings-mass-lo';
export const BUILDINGS_LABELS_SOURCE_ID = 'bacolod-building-labels';
export const BUILDINGS_LABELS_LAYER_ID = 'buildings-poi-labels';

export const buildingsLayer: TwinLayerDefinition = {
  id: 'buildings',
  name: '3D Buildings',
  description:
    'Overture Maps building footprints classified with OSM places and extruded by measured, floor-derived, or heuristic height.',
  category: 'base',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 0.92,
  pickableLayerIds: [BUILDINGS_LAYER_ID, BUILDINGS_LABELS_LAYER_ID],
  legend: getBuildingLegend('class'),
  maplibre(ctx) {
    const {
      map,
      visible,
      opacity,
      buildingColorMode,
      buildingConfidenceFilter,
      theme,
      poiCategoryFilter,
      populationSource,
    } = ctx;
    // Province-wide tiles when the deployment has them (one de-duplicated set with per-building data baked
    // in, loaded tile by tile as they come into view); otherwise this LGU's own tiles.
    const shards = regionBuildingShards();
    const region = shards.length > 0;
    const urls = (region ? shards : [placePmtiles('buildings')]).map((f) => `pmtiles://${getOriginAndBase()}${f}`);
    const sourceIds = buildingSourceIds();
    const layerIds = buildingLayerIds();
    sourceIds.forEach((id, k) => {
      if (!map.getSource(id)) map.addSource(id, { type: 'vector', url: urls[k], promoteId: 'id' });
    });

    if (!region && !map.getSource(BUILDINGS_LABELS_SOURCE_ID)) {
      map.addSource(BUILDINGS_LABELS_SOURCE_ID, {
        type: 'geojson',
        data: `${getOriginAndBase()}${placeFile('building_labels.geojson')}`,
      });
    }

    const colorExpr = buildBuildingColorExpression(
      buildingColorMode,
      theme,
      poiCategoryFilter,
      buildingConfidenceFilter,
      populationSource
    );
    const visibility = visible ? 'visible' : 'none';
    const labelColor = theme === 'light' ? '#0f172a' : '#f8fafc';
    const labelHalo = theme === 'light' ? '#ffffff' : '#090d16';

    layerIds.forEach((layerId, k) => {
      if (!map.getLayer(layerId)) {
        map.addLayer({
          id: layerId,
          type: 'fill-extrusion',
          source: sourceIds[k],
          'source-layer': 'buildings',
          // Region tiles hold buildings from z14 (below that the mass cells stand in).
          minzoom: region ? 14 : 11,
          layout: { visibility },
          paint: {
            'fill-extrusion-color': colorExpr,
            'fill-extrusion-height': ['coalesce', ['get', 'effective_height'], ['get', 'height'], 5],
            'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
            'fill-extrusion-opacity': opacity,
            'fill-extrusion-vertical-gradient': true,
          },
        });
      } else {
        map.setLayoutProperty(layerId, 'visibility', visibility);
        map.setPaintProperty(layerId, 'fill-extrusion-color', colorExpr);
        map.setPaintProperty(layerId, 'fill-extrusion-opacity', opacity);
      }
    });

    const massUrl = regionFile('mass'); // mass cells and labels
    if (region && massUrl && !map.getSource(BUILDINGS_MASS_SOURCE_ID)) {
      map.addSource(BUILDINGS_MASS_SOURCE_ID, { type: 'vector', url: `pmtiles://${getOriginAndBase()}${massUrl}` });
    }
    if (region && massUrl) {
      const massColor = buildMassColorExpression(buildingColorMode, theme, populationSource);
      // Cell height: the buildings' mean height, scaled down where they cover little of the cell.
      const massHeight = ['*', ['get', 'h'], ['min', 1, ['max', 0.15, ['/', ['get', 'cov'], 40]]]];
      // Fade the cells out as the real buildings take over at z14.
      const massOpacity = ['interpolate', ['linear'], ['zoom'], 13.2, opacity * 0.85, 14, 0];
      for (const [id, layer, minzoom, maxzoom] of [
        [BUILDINGS_MASS_LO_LAYER_ID, 'mass_lo', 7, 11],
        [BUILDINGS_MASS_LAYER_ID, 'mass', 11, 14],
      ] as const) {
        if (!map.getLayer(id)) {
          map.addLayer(
            {
              id,
              type: 'fill-extrusion',
              source: BUILDINGS_MASS_SOURCE_ID,
              'source-layer': layer,
              minzoom,
              maxzoom,
              layout: { visibility },
              paint: {
                'fill-extrusion-color': massColor,
                'fill-extrusion-height': massHeight as never,
                'fill-extrusion-base': 0,
                'fill-extrusion-opacity': massOpacity as never,
              },
            },
            BUILDINGS_LAYER_ID
          );
        } else {
          map.setLayoutProperty(id, 'visibility', visibility);
          map.setPaintProperty(id, 'fill-extrusion-color', massColor);
          map.setPaintProperty(id, 'fill-extrusion-opacity', massOpacity);
        }
      }
    }

    if (!map.getLayer(BUILDINGS_LABELS_LAYER_ID)) {
      map.addLayer({
        id: BUILDINGS_LABELS_LAYER_ID,
        type: 'symbol',
        ...(region
          ? { source: BUILDINGS_MASS_SOURCE_ID, 'source-layer': 'labels' }
          : { source: BUILDINGS_LABELS_SOURCE_ID }),
        minzoom: 16,
        layout: {
          visibility,
          'text-field': ['get', 'label'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 16, 10.5, 18, 12.5],
          'text-max-width': 11,
          'text-anchor': 'center',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': labelColor,
          'text-halo-color': labelHalo,
          'text-halo-width': 1.6,
          'text-opacity': opacity,
        },
      });
    } else {
      map.setLayoutProperty(BUILDINGS_LABELS_LAYER_ID, 'visibility', visibility);
      map.setPaintProperty(BUILDINGS_LABELS_LAYER_ID, 'text-color', labelColor);
      map.setPaintProperty(BUILDINGS_LABELS_LAYER_ID, 'text-halo-color', labelHalo);
      map.setPaintProperty(BUILDINGS_LABELS_LAYER_ID, 'text-opacity', opacity);
    }

    return [...layerIds, BUILDINGS_LABELS_LAYER_ID];
  },
};
