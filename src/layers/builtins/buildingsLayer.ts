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
import {
  CAT,
  CLASS_GROUPS,
  HEIGHT_SOURCE_COLORS,
  HIGHLIGHT,
  NEUTRAL,
  POI_COLORS,
  STATUS,
  electricityColors,
  seqSteps,
  yearColors,
} from '../../theme/palette';

function getOriginAndBase(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173';
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${origin}${base}`;
}

export function getBuildingLegend(mode: BuildingColorMode, theme: BasemapTheme = 'dark'): LegendItem[] {
  const sw = (label: string, color: string): LegendItem => ({ label, color, shape: 'swatch' });
  switch (mode) {
    case 'source':
      return [
        sw('Measured height', HEIGHT_SOURCE_COLORS.measured),
        sw('From floor count', HEIGHT_SOURCE_COLORS.floors),
        sw('Estimated from class / area', HEIGHT_SOURCE_COLORS.estimated),
      ];
    case 'class':
      return CLASS_GROUPS.map((g) => sw(g.label, g.color));
    case 'clay':
      return [sw('Architectural clay', NEUTRAL.clay(theme))];
    case 'population': {
      const ramp = seqSteps(5, theme);
      return [
        sw('No residents (est.)', NEUTRAL.none(theme)),
        ...POPULATION_BREAKS.map((label, i) => sw(label, ramp[i])),
        sw('Outside this LGU', NEUTRAL.outside),
      ];
    }
    case 'yearBuilt': {
      const c = yearColors(theme);
      return [
        sw('By 2016', c[1]),
        ...['2017', '2018', '2019', '2020', '2021', '2022', '2023'].map((y, i) => sw(y, c[i + 2])),
        sw('No signal in 2023 imagery', c[0]),
        sw('Outside this LGU', NEUTRAL.outside),
      ];
    }
    case 'electricity': {
      const c = electricityColors(theme);
      return [
        sw('Likely electrified', c[2]),
        sw('Uncertain', c[3]),
        sw('Likely unelectrified', c[4]),
        sw('Unelectrified, remote (1 km+)', c[5]),
        sw('Remote, no settlement score', c[6]),
        sw('Built after 2020', c[1]),
        sw('No data', c[0]),
        sw('Outside this LGU', NEUTRAL.outside),
      ];
    }
    case 'height':
    default: {
      const ramp = seqSteps(5, theme);
      return HEIGHT_BREAKS.map((label, i) => sw(label, ramp[i]));
    }
  }
}

const POPULATION_BREAKS = ['1–2 residents', '3–5', '6–11', '12–29', '30+'];
const HEIGHT_BREAKS = ['< 6 m (low-rise)', '6–12 m', '12–24 m', '24–45 m', '45 m+ (high-rise)'];
const HEIGHT_STOPS = [4, 10, 18, 32, 55];

/** Same as the shared POI palette (kept as an export for existing imports). */
export const POI_CATEGORY_COLORS: Record<string, string> = POI_COLORS;

/** Bulk class -> colour pairs for a MapLibre match on the building class. */
const CLASS_MATCH: Array<[string, string]> = [
  ...['residential', 'house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'apartments', 'dormitory'].map((k) => [k, CAT.blue] as [string, string]),
  ...['commercial', 'retail', 'supermarket', 'hotel', 'resort'].map((k) => [k, CAT.orange] as [string, string]),
  ['mixed_use', CAT.magenta],
  ['office', CAT.violet],
  ...['civic', 'public', 'government', 'school', 'education', 'college', 'university'].map((k) => [k, CAT.aqua] as [string, string]),
  ...['hospital', 'healthcare', 'clinic'].map((k) => [k, CAT.red] as [string, string]),
  ...['industrial', 'warehouse', 'factory', 'manufacture'].map((k) => [k, CAT.yellow] as [string, string]),
  ...['religious', 'church', 'cathedral', 'chapel', 'mosque', 'temple'].map((k) => [k, CAT.green] as [string, string]),
];

/** Selected / hover / trip endpoint highlight, then the given colour. */
function withHighlights(rest: unknown[]): ExpressionSpecification {
  return [
    'case',
    ['boolean', ['feature-state', 'tripOrigin'], false],
    HIGHLIGHT.tripOrigin,
    ['boolean', ['feature-state', 'tripDest'], false],
    HIGHLIGHT.tripDest,
    ['boolean', ['feature-state', 'selected'], false],
    HIGHLIGHT.selected,
    ['boolean', ['feature-state', 'hover'], false],
    HIGHLIGHT.hover,
    ...rest,
  ] as unknown as ExpressionSpecification;
}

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
    const matchColor = POI_COLORS[poiCategoryFilter] ?? CAT.orange;
    return withHighlights([['boolean', ['feature-state', 'catMatch'], false], matchColor, NEUTRAL.none(theme)]);
  }

  let baseExpr: unknown;
  if (mode === 'source') {
    baseExpr = [
      'match',
      ['get', 'height_source'],
      'measured',
      HEIGHT_SOURCE_COLORS.measured,
      'floors',
      HEIGHT_SOURCE_COLORS.floors,
      'estimated',
      HEIGHT_SOURCE_COLORS.estimated,
      NEUTRAL.other,
    ];
  } else if (mode === 'class') {
    baseExpr = ['match', ['downcase', ['coalesce', ['get', 'bclass'], 'unknown']], ...CLASS_MATCH.flat(), NEUTRAL.other];
  } else if (mode === 'population') {
    // Estimated residents per building: tile attribute 'res' / 'res_wp' (region tiles), or feature state 'res'
    // (per-LGU tiles, see TwinViewport); -1 = building not in the table.
    const r = seqSteps(5, theme);
    baseExpr = [
      'step',
      bakedOrState(populationSource === 'worldpop' ? 'res_wp' : 'res', 'res'),
      NEUTRAL.outside,
      0, NEUTRAL.none(theme),
      0.5, r[0],
      2.5, r[1],
      5.5, r[2],
      11.5, r[3],
      29.5, r[4],
    ];
  } else if (mode === 'yearBuilt') {
    // First year seen in Open Buildings 2.5D Temporal: 0 no signal, 1 by 2016, 2..8 = 2017..2023; -1 = not in the table.
    const c = yearColors(theme);
    baseExpr = ['match', bakedOrState('fy', 'fy'), ...c.flatMap((col, code) => [code, col]), NEUTRAL.outside];
  } else if (mode === 'electricity') {
    // Night-light class (HREA 2020): 0 no data, 1 built after 2020, 2 electrified, 3 uncertain, 4 unelectrified,
    // 5 unelectrified and remote, 6 remote without a settlement score; -1 = not in the table.
    const c = electricityColors(theme);
    baseExpr = ['match', bakedOrState('el', 'el'), ...c.flatMap((col, cls) => [cls, col]), NEUTRAL.outside];
  } else if (mode === 'clay') {
    return withHighlights([NEUTRAL.clay(theme)]);
  } else {
    const r = seqSteps(5, theme);
    baseExpr = [
      'interpolate',
      ['linear'],
      ['coalesce', ['get', 'effective_height'], ['get', 'height'], 5],
      ...HEIGHT_STOPS.flatMap((h, i) => [h, r[i]]),
    ];
  }

  const greyOut =
    mode === 'class' && confidenceFilter === 'hide_inferred'
      ? [['==', ['coalesce', ['get', 'class_confidence'], 'unknown'], 'inferred'], NEUTRAL.none(theme)]
      : mode === 'class' && confidenceFilter === 'verified_only'
        ? [['!=', ['coalesce', ['get', 'class_confidence'], 'unknown'], 'verified'], NEUTRAL.none(theme)]
        : [];
  return withHighlights([...greyOut, baseExpr]);
}

/** Colour of the zoomed-out 100 m / 400 m building-mass cells (region tiles), following the colour mode. */
export function buildMassColorExpression(
  mode: BuildingColorMode,
  theme: BasemapTheme,
  populationSource: PopulationSource = 'psa'
): ExpressionSpecification {
  const r = seqSteps(5, theme);
  if (mode === 'height') {
    return ['interpolate', ['linear'], ['get', 'h'], ...HEIGHT_STOPS.flatMap((h, i) => [h, r[i]])] as unknown as ExpressionSpecification;
  }
  if (mode === 'population') {
    return [
      'step', ['get', populationSource === 'worldpop' ? 'res_wp' : 'res'],
      NEUTRAL.none(theme), 1, r[0], 15, r[1], 50, r[2], 150, r[3], 400, r[4],
    ] as unknown as ExpressionSpecification;
  }
  if (mode === 'electricity') {
    // Share of the cell's buildings lit: same status colours as the buildings (unelectrified -> uncertain -> lit).
    return [
      'case', ['has', 'lit'],
      ['interpolate', ['linear'], ['get', 'lit'], 0, STATUS.critical, 0.35, STATUS.serious, 0.5, STATUS.warning, 0.8, STATUS.good],
      NEUTRAL.noData(theme),
    ] as unknown as ExpressionSpecification;
  }
  if (mode === 'class') {
    return ['match', ['downcase', ['coalesce', ['get', 'cls'], 'unknown']], ...CLASS_MATCH.flat(), NEUTRAL.other] as unknown as ExpressionSpecification;
  }
  return ['interpolate', ['linear'], ['get', 'cov'], 0, NEUTRAL.none(theme), 40, NEUTRAL.clay(theme)] as unknown as ExpressionSpecification;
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
