import { buildingLabelFilter } from '../mapLabels';
import { bandColor, bandLabel, buildingPctAttr, buildingPercentiles, percentileBands, percentileStepExpression } from './buildingPercentiles';
import { getLensViewState } from '../../indicators/lensViewStore';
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
import { NON_RESIDENTIAL_CLASSES } from '../../utils/buildingPopulation';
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
import { dataOriginAndBase } from '../../utils/appBase';
import { buildSocioBuildingColor } from './heatMetrics';

const getOriginAndBase = dataOriginAndBase;

/** Colours each numeric colouring uses for its percentile bands, low to high. */
const pctRamp = (mode: BuildingColorMode, theme: BasemapTheme): string[] =>
  mode === 'population' ? POPULATION_RAMP : mode === 'landValue' || mode === 'smv' ? LAND_VALUE_RAMP : seqSteps(5, theme);

const PCT_UNIT: Record<string, (v: number) => string> = {
  height: (v) => `${v.toLocaleString('en-PH', { maximumFractionDigits: 1 })} m`,
  res: (v) => `${v.toLocaleString('en-PH', { maximumFractionDigits: 1 })} residents`,
  res_wp: (v) => `${v.toLocaleString('en-PH', { maximumFractionDigits: 1 })} residents`,
  zv: (v) => `₱${v.toLocaleString('en-PH', { maximumFractionDigits: 0 })} / m²`,
};

/** Deciles to colour a mode by percentile, when the Percentile switch is on and the mode is numeric. */
export function buildingPctDeciles(mode: BuildingColorMode, populationSource: PopulationSource = 'worldpop', colorBy = getLensViewState().colorBy): number[] | null {
  const attr = buildingPctAttr(mode, populationSource);
  if (colorBy !== 'percentile' || !attr) return null;
  return buildingPercentiles()?.[attr]?.deciles ?? null;
}

export function getBuildingLegend(
  mode: BuildingColorMode,
  theme: BasemapTheme = 'dark',
  populationSource: PopulationSource = 'worldpop',
  colorBy = getLensViewState().colorBy
): LegendItem[] {
  const sw = (label: string, color: string): LegendItem => ({ label, color, shape: 'swatch' });
  const deciles = buildingPctDeciles(mode, populationSource, colorBy);
  if (deciles) {
    const attr = buildingPctAttr(mode, populationSource)!;
    const f = PCT_UNIT[attr];
    const ramp = pctRamp(mode, theme);
    const rows = percentileBands(deciles).map((b, i) =>
      sw(
        `${i === 0 ? 'Province-wide percentile: ' : ''}${bandLabel(b)} (${b.from === null ? `under ${f(b.to!)}` : b.to === null ? `${f(b.from)} or more` : `${f(b.from)} to ${f(b.to)}`})`,
        bandColor(b, ramp)
      )
    );
    if (mode === 'population') rows.unshift(sw('No residents (est.)', POPULATION_NONE(theme)));
    return rows;
  }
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
      return [
        sw('No residents (est.)', POPULATION_NONE(theme)),
        ...POPULATION_BREAKS.map((label, i) => sw(label, POPULATION_RAMP[i])),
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
    case 'landValue':
      return [
        sw('< ₱500 / m²', '#1e3a5f'),
        sw('₱500–₱1.5K / m²', '#0d9488'),
        sw('₱1.5K–₱4K / m²', '#10b981'),
        sw('₱4K–₱10K / m²', '#eab308'),
        sw('₱10K–₱25K / m²', '#f97316'),
        sw('₱25K+ / m² prime', '#ef4444'),
      ];
    case 'smv':
      return [
        sw('< ₱500 / m²', '#1e3a5f'),
        sw('₱500–₱1.5K / m²', '#0d9488'),
        sw('₱1.5K–₱4K / m²', '#10b981'),
        sw('₱4K–₱10K / m²', '#eab308'),
        sw('₱10K–₱25K / m²', '#f97316'),
        sw('₱25K+ / m² prime', '#ef4444'),
        sw('No SMV (only Bacolod has one)', NEUTRAL.clay(theme)),
      ];
    case 'hazard':
      return [
        sw('Surge 5m+ (SSA 4)', '#991b1b'),
        sw('Surge 4–5m (SSA 3)', '#ef4444'),
        sw('Surge 3–4m (SSA 2)', '#f97316'),
        sw('Surge 2–3m (SSA 1)', '#facc15'),
        sw('Low-lying flood zone', '#38bdf8'),
        sw('No surge / low-lying flag', NEUTRAL.clay(theme)),
      ];
    case 'services':
      return [
        sw('Hospital / Clinic', '#ef4444'),
        sw('School / University', '#06b6d4'),
        sw('Civic / Government', '#14b8a6'),
        sw('Religious / Church', '#22c55e'),
        sw('Other buildings', NEUTRAL.clay(theme)),
      ];
    case 'height':
    default: {
      const ramp = seqSteps(5, theme);
      return HEIGHT_BREAKS.map((label, i) => sw(label, ramp[i]));
    }
  }
}


/**
 * Population mode has its own ramp (indigo, violet, pink, orange, yellow)
 * so it can't be confused with the slate "nothing here" greys or the blue height/vehicle
 * ramps. Buildings with no residents (non-residential or none estimated) share one warm grey; buildings
 * outside this LGU stay slate.
 */
export const POPULATION_RAMP = ['#6366f1', '#a855f7', '#ec4899', '#f97316', '#fde047'];
const LAND_VALUE_RAMP = ['#1e3a5f', '#0d9488', '#10b981', '#eab308', '#f97316', '#ef4444'];
export const POPULATION_GRADIENT_CSS = `linear-gradient(90deg, ${POPULATION_RAMP.join(', ')})`;
const POPULATION_NONE = (theme: BasemapTheme) => (theme === 'light' ? '#b5aca4' : '#79716b');

const POPULATION_BREAKS = ['1–2 residents', '3–4 residents', '5–7 residents', '8–14 residents', '15+ (high-density)'];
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
  populationSource: PopulationSource = 'worldpop',
  /** Province-wide deciles: colour the numeric modes by percentile band (null = by value). */
  deciles: number[] | null = null
): ExpressionSpecification {
  if (poiCategoryFilter && poiCategoryFilter !== 'all') {
    const matchColor = POI_COLORS[poiCategoryFilter] ?? CAT.orange;
    return withHighlights([['boolean', ['feature-state', 'catMatch'], false], matchColor, NEUTRAL.none(theme)]);
  }

  let baseExpr: unknown;
  if (deciles && mode === 'height') {
    baseExpr = percentileStepExpression(['coalesce', ['get', 'effective_height'], ['get', 'height'], 5], deciles, pctRamp(mode, theme), NEUTRAL.other);
  } else if (deciles && mode === 'landValue') {
    baseExpr = percentileStepExpression(bakedOrState('zv', 'zv'), deciles, pctRamp(mode, theme), NEUTRAL.clay(theme));
  } else if (deciles && mode === 'population') {
    const value = bakedOrState(populationSource === 'worldpop' ? 'res_wp' : 'res', 'res');
    baseExpr = [
      'case',
      ['in', ['downcase', ['coalesce', ['get', 'bclass'], 'unknown']], ['literal', NON_RESIDENTIAL_CLASSES]],
      POPULATION_NONE(theme),
      ['<', value, 0],
      NEUTRAL.outside,
      ['<=', value, 0],
      POPULATION_NONE(theme),
      percentileStepExpression(value, deciles, pctRamp(mode, theme), NEUTRAL.outside),
    ];
  } else if (mode === 'source') {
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
    // Estimated residents per building (WorldPop or PSA); exclude non-residential classes (commercial,
    // industrial, civic, etc.) while keeping residential & mixed_use habitable.
    const r = POPULATION_RAMP;
    baseExpr = [
      'case',
      ['in', ['downcase', ['coalesce', ['get', 'bclass'], 'unknown']], ['literal', NON_RESIDENTIAL_CLASSES]],
      POPULATION_NONE(theme),
      [
        'step',
        bakedOrState(populationSource === 'worldpop' ? 'res_wp' : 'res', 'res'),
        NEUTRAL.outside,
        0, POPULATION_NONE(theme),
        0.5, r[0],
        2.5, r[1],
        4.5, r[2],
        7.5, r[3],
        14.5, r[4],
      ],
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
  } else if (mode === 'landValue') {
    // Per-building BIR zonal land price per m² (PHP/m²) from feature-state 'zv' (matching the Voronoi ground surface).
    baseExpr = [
      'step',
      ['coalesce', ['feature-state', 'zv'], -1],
      NEUTRAL.clay(theme),
      1,
      '#1e3a5f',
      500,
      '#0d9488',
      1500,
      '#10b981',
      4000,
      '#eab308',
      10000,
      '#f97316',
      25000,
      '#ef4444',
    ];
  } else if (mode === 'smv') {
    // Per-building proposed 2028 SMV per m² from feature-state 'sv' (building_smv.bin), same bands as Land value so the
    // two schedules compare at a glance.
    baseExpr = [
      'step',
      ['coalesce', ['feature-state', 'sv'], -1],
      NEUTRAL.clay(theme),
      1, '#1e3a5f',
      500, '#0d9488',
      1500, '#10b981',
      4000, '#eab308',
      10000, '#f97316',
      25000, '#ef4444',
    ];
  } else if (mode === 'hazard') {
    // Per-building storm surge advisory (1-4) & low-lying flood flag (5) from building_hazard.bin feature-state 'hz'.
    baseExpr = [
      'match',
      ['coalesce', ['feature-state', 'hz'], 0],
      4,
      '#991b1b',
      3,
      '#ef4444',
      2,
      '#f97316',
      1,
      '#facc15',
      5,
      '#38bdf8',
      NEUTRAL.clay(theme),
    ];
  } else if (mode === 'services') {
    // Highlight civic, healthcare, education, and religious facilities while washing everything else to clay.
    baseExpr = [
      'match',
      ['downcase', ['coalesce', ['get', 'bclass'], 'unknown']],
      ['hospital', 'healthcare', 'clinic'],
      '#ef4444',
      ['school', 'education', 'college', 'university'],
      '#06b6d4',
      ['civic', 'public', 'government', 'institutional'],
      '#14b8a6',
      ['religious', 'church', 'cathedral', 'chapel', 'mosque', 'temple'],
      '#22c55e',
      NEUTRAL.clay(theme),
    ];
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
  populationSource: PopulationSource = 'worldpop'
): ExpressionSpecification {
  const r = seqSteps(5, theme);
  if (mode === 'height') {
    return ['interpolate', ['linear'], ['get', 'h'], ...HEIGHT_STOPS.flatMap((h, i) => [h, r[i]])] as unknown as ExpressionSpecification;
  }
  if (mode === 'population') {
    return [
      'step', ['get', populationSource === 'worldpop' ? 'res_wp' : 'res'],
      POPULATION_NONE(theme), 2, POPULATION_RAMP[0], 10, POPULATION_RAMP[1], 35, POPULATION_RAMP[2], 100, POPULATION_RAMP[3], 280, POPULATION_RAMP[4],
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

/** Hide baseline buildings that have been deleted, split, or reshaped via 3D CRUD overlays. */
export function syncHiddenBaselineBuildings(map: MapLibreMap, hiddenIds: string[]): void {
  const filter: ExpressionSpecification | null =
    hiddenIds.length > 0
      ? (['!', ['in', ['get', 'id'], ['literal', hiddenIds]]] as unknown as ExpressionSpecification)
      : null;
  for (const layerId of buildingLayerIds()) {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, filter);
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
      socioHeatmapMetric,
      socioHeatmapActive,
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

    // While the heatmap is on, buildings carry the same metric (its value is baked into the tile).
    const colorExpr = socioHeatmapActive
      ? withHighlights([buildSocioBuildingColor(socioHeatmapMetric, theme)])
      : buildBuildingColorExpression(
          buildingColorMode,
          theme,
          poiCategoryFilter,
          buildingConfidenceFilter,
          populationSource,
          buildingPctDeciles(buildingColorMode, populationSource)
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
      // The heatmap draws the field at this scale, so the cells go neutral rather than show another colouring.
      const massColor = socioHeatmapActive
        ? (NEUTRAL.none(theme) as unknown as ExpressionSpecification)
        : buildMassColorExpression(buildingColorMode, theme, populationSource);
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
        // Names stay off the default map; a building's inspector switches its own on.
        filter: buildingLabelFilter(),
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
