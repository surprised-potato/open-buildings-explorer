import type { ExpressionSpecification } from 'maplibre-gl';
import type {
  BasemapTheme,
  BarangayChoroplethMetric,
  LegendItem,
  TwinLayerDefinition,
} from '../types';
import { PLACE_SLUG, placeFile } from '../../utils/place';
import { regionFile } from '../../utils/regionTiles';
import { seqSteps } from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';
import { POP_LABEL } from '../../utils/censusSource';

/** Every LGU's outlines and barangays when region files exist (tagged with `lgu`), else this LGU's. */
export function getBoundariesUrl(): string {
  const base = DATA_BASE;
  return `${base}${regionFile('boundaries') ?? placeFile('boundaries.geojson')}`;
}

export const BOUNDARIES_SOURCE_ID = 'bacolod-boundaries';
export const BOUNDARIES_FILL_ID = 'boundaries-fill';
export const BOUNDARIES_BARANGAY_LINE_ID = 'boundaries-barangay-line';
export const BOUNDARIES_CITY_LINE_ID = 'boundaries-city-line';
export const BOUNDARIES_CITY_CASING_ID = 'boundaries-city-casing';
/** Invisible fill over the whole LGU: a click anywhere inside opens the LGU inspector when no barangay is picked. */
export const BOUNDARIES_CITY_FILL_ID = 'boundaries-city-fill';
export const BOUNDARIES_BARANGAY_CASING_ID = 'boundaries-barangay-casing';
export const BOUNDARIES_SELECTED_FILL_ID = 'boundaries-selected-fill';
export const BOUNDARIES_SELECTED_GLOW_ID = 'boundaries-selected-glow';
export const BOUNDARIES_SELECTED_LINE_ID = 'boundaries-selected-line';
export const BOUNDARIES_LABEL_ID = 'boundaries-label';
export const BOUNDARIES_SELECTED_LABEL_ID = 'boundaries-selected-label';

export interface ChoroplethMetricMeta {
  metric: Exclude<BarangayChoroplethMetric, 'off'>;
  label: string;
  shortLabel: string;
  unit: string;
  /** Breakpoints, low to high; coloured by the shared sequential ramp (choroplethStops). */
  breaks: number[];
  /** When true, interpolate in log space (prevents extreme urban outliers from crushing rural/suburban variance). */
  logScale?: boolean;
}

export const CHOROPLETH_CONFIG: Record<
  Exclude<BarangayChoroplethMetric, 'off'>,
  ChoroplethMetricMeta
> = {
  building_density_per_km2: {
    metric: 'building_density_per_km2',
    label: 'Building Density (/km²)',
    shortLabel: 'Density',
    unit: '/km²',
    breaks: [0, 500, 2000, 5000, 9000],
  },
  commercial_share_pct: {
    metric: 'commercial_share_pct',
    label: 'Commercial Share (%)',
    shortLabel: 'Commercial %',
    unit: '%',
    breaks: [0, 2, 6, 12, 25],
  },
  poi_count: {
    metric: 'poi_count',
    label: 'Linked Places (POIs)',
    shortLabel: 'POIs',
    unit: ' POIs',
    breaks: [0, 15, 60, 180, 450],
  },
  built_coverage_pct: {
    metric: 'built_coverage_pct',
    label: 'Built Coverage (%)',
    shortLabel: 'Built %',
    unit: '%',
    breaks: [0, 5, 15, 30, 50],
  },
  mean_elev_m: {
    metric: 'mean_elev_m',
    label: 'Mean Elevation (m ASL)',
    shortLabel: 'Elevation',
    unit: ' m',
    breaks: [0, 3, 10, 35, 120],
  },
  green_space_pct: {
    metric: 'green_space_pct',
    label: 'Green Space (%)',
    shortLabel: 'Green %',
    unit: '%',
    breaks: [0, 2, 8, 20, 40],
  },
  pop_density_built_per_km2: {
    metric: 'pop_density_built_per_km2',
    label: 'Built-up Density (residents/km² of inhabited area, log-SD scale)',
    shortLabel: 'Built-up /km²',
    unit: '/km²',
    // Province-wide log10 mean ± SD stops (-1.2σ … +2.0σ across 617 barangays), rounded
    breaks: [800, 1700, 3400, 7000, 14000],
    logScale: true,
  },
  pop_density_per_km2: {
    metric: 'pop_density_per_km2',
    label: 'Population Density (residents/km², log-SD scale)',
    shortLabel: 'Pop./km²',
    unit: '/km²',
    // Province-wide log10 mean ± SD stops (-1.2σ, -0.4σ, +0.4σ, +1.2σ, +2.0σ across 617 barangays)
    breaks: [70, 260, 1000, 3700, 14000],
    logScale: true,
  },
  children_pct: {
    metric: 'children_pct',
    label: `Children aged 0–14 (% of residents, ${POP_LABEL})`,
    shortLabel: 'Children %',
    unit: '%',
    breaks: [18, 22, 26, 30, 34],
  },
  seniors_pct: {
    metric: 'seniors_pct',
    label: `Seniors aged 60+ (% of residents, ${POP_LABEL})`,
    shortLabel: 'Seniors %',
    unit: '%',
    breaks: [5, 7, 9, 11, 14],
  },
  tree_cover_pct: {
    metric: 'tree_cover_pct',
    label: 'Tree Cover (% of area, ESA WorldCover)',
    shortLabel: 'Tree %',
    unit: '%',
    breaks: [0, 10, 25, 45, 70],
  },
  zonal_res_median: {
    metric: 'zonal_res_median',
    label: 'Residential Land Value (BIR zonal, ₱/m²)',
    shortLabel: 'Land ₱ (res)',
    unit: '',
    breaks: [1500, 3000, 6000, 12000, 20000],
  },
  zonal_com_median: {
    metric: 'zonal_com_median',
    label: 'Commercial Land Value (BIR zonal, ₱/m²)',
    shortLabel: 'Land ₱ (com)',
    unit: '',
    breaks: [3000, 6000, 15000, 30000, 45000],
  },
  car_hh_pct: {
    metric: 'car_hh_pct',
    label: 'Households with a car (%, NOSEPT 2022 estimate)',
    shortLabel: 'Car HH %',
    unit: '%',
    breaks: [0, 5, 10, 20, 35],
  },
  poverty_pct: {
    metric: 'poverty_pct',
    label: 'Households below the poverty line (%, NOSEPT 2022 estimate)',
    shortLabel: 'Poverty %',
    unit: '%',
    breaks: [0, 10, 20, 30, 45],
  },
  piped_water_pct: {
    metric: 'piped_water_pct',
    label: 'Households with piped water, level 3 (%, NOSEPT 2022 estimate)',
    shortLabel: 'Piped water %',
    unit: '%',
    breaks: [0, 20, 40, 60, 80],
  },
  sanitation_pct: {
    metric: 'sanitation_pct',
    label: 'Households with basic sanitation (%, NOSEPT 2022 estimate)',
    shortLabel: 'Sanitation %',
    unit: '%',
    breaks: [0, 40, 60, 75, 90],
  },
  cars_per_1000: {
    metric: 'cars_per_1000',
    label: 'Private cars per 1,000 residents (NOSEPT 2022 estimate)',
    shortLabel: 'Cars/1,000',
    unit: '/1,000',
    breaks: [0, 5, 15, 30, 60],
  },
  pupils: {
    metric: 'pupils',
    label: 'School pupils enrolled (NOSEPT 2022 / DepEd estimate)',
    shortLabel: 'Pupils',
    unit: ' pupils',
    breaks: [0, 200, 800, 2000, 5000],
    logScale: true,
  },
  hospital_beds: {
    metric: 'hospital_beds',
    label: 'Hospital beds (NOSEPT 2022, typical beds where unlisted)',
    shortLabel: 'Hospital beds',
    unit: ' beds',
    breaks: [0, 10, 50, 150, 400],
    logScale: true,
  },
};

/**
 * The metric's breakpoints coloured with the shared sequential ramp: every choropleth uses the same
 * ramp, low to high, ordered for the map theme.
 */
export function choroplethStops(cfg: ChoroplethMetricMeta, theme: BasemapTheme = 'dark'): Array<[number, string]> {
  const ramp = seqSteps(cfg.breaks.length, theme);
  return cfg.breaks.map((v, i) => [v, ramp[i]]);
}

export function getChoroplethLegend(metric: BarangayChoroplethMetric, theme: BasemapTheme = 'dark'): LegendItem[] {
  if (metric === 'off') return [];
  const cfg = CHOROPLETH_CONFIG[metric];
  return choroplethStops(cfg, theme).map(([val, color]) => ({
    label: cfg.unit === '' ? `₱${val.toLocaleString()}` : `${val}${cfg.unit}`,
    color,
    shape: 'swatch',
  }));
}

export const boundariesLayer: TwinLayerDefinition = {
  id: 'boundaries',
  name: 'Barangay Boundaries',
  description:
    'Barangay borders, names and choropleth analytics. The city or municipal limit is its own layer.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 0.8,
  pickableLayerIds: [BOUNDARIES_FILL_ID],
  legend: [{ label: 'Barangay Border', color: '#7dd3fc', shape: 'line' }],
  maplibre(ctx) {
    const {
      map,
      visible,
      opacity,
      theme,
      barangayChoropleth,
      selectedBarangayName,
    } = ctx;

    if (!map.getSource(BOUNDARIES_SOURCE_ID)) {
      map.addSource(BOUNDARIES_SOURCE_ID, {
        type: 'geojson',
        data: getBoundariesUrl(),
        generateId: true,
      });
    }

    const visibility = visible ? 'visible' : 'none';
    const barangayColor = theme === 'light' ? '#0369a1' : '#7dd3fc';
    const labelColor = theme === 'light' ? '#0f172a' : '#e2e8f0';
    const labelHalo = theme === 'light' ? '#ffffff' : '#090d16';

    const activeMetric =
      barangayChoropleth && barangayChoropleth !== 'off'
        ? CHOROPLETH_CONFIG[barangayChoropleth]
        : null;

    const fillColor: string | ExpressionSpecification = activeMetric
      ? ([
          'interpolate',
          ['linear'],
          activeMetric.logScale
            ? ['ln', ['max', 1, ['coalesce', ['get', activeMetric.metric], 1]]]
            : ['coalesce', ['get', activeMetric.metric], 0],
          ...choroplethStops(activeMetric, theme).flatMap(([val, color]) => [
            activeMetric.logScale ? Math.log(Math.max(1, val)) : val,
            color,
          ]),
        ] as unknown as ExpressionSpecification)
      : barangayColor;
    const fillOpacity = activeMetric ? 0.48 * opacity : 0.02 * opacity;

    if (!map.getLayer(BOUNDARIES_FILL_ID)) {
      map.addLayer({
        id: BOUNDARIES_FILL_ID,
        type: 'fill',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'barangay'],
        layout: { visibility },
        paint: {
          'fill-color': fillColor,
          'fill-opacity': fillOpacity,
        },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_FILL_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_FILL_ID, 'fill-color', fillColor);
      map.setPaintProperty(BOUNDARIES_FILL_ID, 'fill-opacity', fillOpacity);
    }

    // A dark/light casing under a solid line keeps borders readable over any fill, imagery or terrain.
    const casingColor = theme === 'light' ? '#ffffff' : '#020617';
    const casingOpacity = 0.7 * opacity;
    const barangayWidth = ['interpolate', ['linear'], ['zoom'], 9, 1.2, 12, 2.2, 16, 3.6] as ExpressionSpecification;
    const casingWidth = ['interpolate', ['linear'], ['zoom'], 9, 2.8, 12, 4.4, 16, 6.4] as ExpressionSpecification;
    const barangayLineOpacity = Math.min(1, (activeMetric ? 1 : 0.95) * opacity + 0.05);

    if (!map.getLayer(BOUNDARIES_BARANGAY_CASING_ID)) {
      map.addLayer({
        id: BOUNDARIES_BARANGAY_CASING_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'barangay'],
        layout: { visibility, 'line-join': 'round' },
        paint: { 'line-color': casingColor, 'line-width': casingWidth, 'line-opacity': casingOpacity },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_BARANGAY_CASING_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_BARANGAY_CASING_ID, 'line-color', casingColor);
      map.setPaintProperty(BOUNDARIES_BARANGAY_CASING_ID, 'line-opacity', casingOpacity);
    }

    if (!map.getLayer(BOUNDARIES_BARANGAY_LINE_ID)) {
      map.addLayer({
        id: BOUNDARIES_BARANGAY_LINE_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'barangay'],
        layout: { visibility, 'line-join': 'round' },
        paint: {
          'line-color': barangayColor,
          'line-width': barangayWidth,
          'line-opacity': barangayLineOpacity,
        },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_BARANGAY_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_BARANGAY_LINE_ID, 'line-color', barangayColor);
      map.setPaintProperty(BOUNDARIES_BARANGAY_LINE_ID, 'line-opacity', barangayLineOpacity);
    }

    const hasSelection = Boolean(selectedBarangayName);
    const selectedVisibility = visible && hasSelection ? 'visible' : 'none';
    const selectedFilter = [
      'all',
      ['==', ['get', 'level'], 'barangay'],
      ['==', ['get', 'name'], selectedBarangayName ?? ''],
      // Barangay names repeat across LGUs (Poblacion, Barangay 1...): only the active LGU's.
      ['==', ['coalesce', ['get', 'lgu'], PLACE_SLUG], PLACE_SLUG],
    ] as unknown as ExpressionSpecification;
    const selectedStrokeColor = theme === 'light' ? '#d97706' : '#fde047';
    const selectedGlowColor = theme === 'light' ? '#f59e0b' : '#fde047';
    const selectedFillColor = activeMetric
      ? '#ffffff'
      : theme === 'light'
        ? '#f59e0b'
        : '#fde047';
    const selectedFillOpacity = activeMetric ? 0.16 * opacity : 0.2 * opacity;

    if (!map.getLayer(BOUNDARIES_SELECTED_FILL_ID)) {
      map.addLayer({
        id: BOUNDARIES_SELECTED_FILL_ID,
        type: 'fill',
        source: BOUNDARIES_SOURCE_ID,
        filter: selectedFilter,
        layout: { visibility: selectedVisibility },
        paint: {
          'fill-color': selectedFillColor,
          'fill-opacity': selectedFillOpacity,
        },
      });
    } else {
      map.setFilter(BOUNDARIES_SELECTED_FILL_ID, selectedFilter);
      map.setLayoutProperty(
        BOUNDARIES_SELECTED_FILL_ID,
        'visibility',
        selectedVisibility
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_FILL_ID,
        'fill-color',
        selectedFillColor
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_FILL_ID,
        'fill-opacity',
        selectedFillOpacity
      );
    }

    if (!map.getLayer(BOUNDARIES_SELECTED_GLOW_ID)) {
      map.addLayer({
        id: BOUNDARIES_SELECTED_GLOW_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: selectedFilter,
        layout: {
          visibility: selectedVisibility,
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': selectedGlowColor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7, 15, 12],
          'line-blur': 6,
          'line-opacity': 0.5 * opacity,
        },
      });
    } else {
      map.setFilter(BOUNDARIES_SELECTED_GLOW_ID, selectedFilter);
      map.setLayoutProperty(
        BOUNDARIES_SELECTED_GLOW_ID,
        'visibility',
        selectedVisibility
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_GLOW_ID,
        'line-color',
        selectedGlowColor
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_GLOW_ID,
        'line-opacity',
        0.5 * opacity
      );
    }

    if (!map.getLayer(BOUNDARIES_SELECTED_LINE_ID)) {
      map.addLayer({
        id: BOUNDARIES_SELECTED_LINE_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: selectedFilter,
        layout: {
          visibility: selectedVisibility,
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': selectedStrokeColor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.8, 15, 4.5],
          'line-opacity': 0.98 * opacity,
        },
      });
    } else {
      map.setFilter(BOUNDARIES_SELECTED_LINE_ID, selectedFilter);
      map.setLayoutProperty(
        BOUNDARIES_SELECTED_LINE_ID,
        'visibility',
        selectedVisibility
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_LINE_ID,
        'line-color',
        selectedStrokeColor
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_LINE_ID,
        'line-opacity',
        0.98 * opacity
      );
    }

    if (!map.getLayer(BOUNDARIES_LABEL_ID)) {
      map.addLayer({
        id: BOUNDARIES_LABEL_ID,
        type: 'symbol',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'barangay'],
        minzoom: 12,
        layout: {
          visibility,
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10, 15, 13],
          'text-letter-spacing': 0.04,
          'text-max-width': 10,
        },
        paint: {
          'text-color': labelColor,
          'text-halo-color': labelHalo,
          'text-halo-width': 1.5,
          'text-opacity': 0.85 * opacity,
        },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_LABEL_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_LABEL_ID, 'text-color', labelColor);
      map.setPaintProperty(BOUNDARIES_LABEL_ID, 'text-halo-color', labelHalo);
      map.setPaintProperty(BOUNDARIES_LABEL_ID, 'text-opacity', 0.85 * opacity);
    }

    if (!map.getLayer(BOUNDARIES_SELECTED_LABEL_ID)) {
      map.addLayer({
        id: BOUNDARIES_SELECTED_LABEL_ID,
        type: 'symbol',
        source: BOUNDARIES_SOURCE_ID,
        filter: selectedFilter,
        minzoom: 10,
        layout: {
          visibility: selectedVisibility,
          'text-field': ['get', 'name'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 12, 15, 15],
          'text-letter-spacing': 0.05,
          'text-max-width': 12,
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': selectedStrokeColor,
          'text-halo-color': labelHalo,
          'text-halo-width': 2.2,
          'text-opacity': 0.98 * opacity,
        },
      });
    } else {
      map.setFilter(BOUNDARIES_SELECTED_LABEL_ID, selectedFilter);
      map.setLayoutProperty(
        BOUNDARIES_SELECTED_LABEL_ID,
        'visibility',
        selectedVisibility
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_LABEL_ID,
        'text-color',
        selectedStrokeColor
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_LABEL_ID,
        'text-halo-color',
        labelHalo
      );
      map.setPaintProperty(
        BOUNDARIES_SELECTED_LABEL_ID,
        'text-opacity',
        0.98 * opacity
      );
    }

    return [BOUNDARIES_FILL_ID];
  },
};

/** The city / municipal limit, split out so it can be shown or hidden on its own. */
export const lguBoundaryLayer: TwinLayerDefinition = {
  id: 'lgu-boundary',
  name: 'City / Municipal Boundary',
  description: 'The outer limit of each city or municipality, drawn as a bold line.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 1,
  // Click the limit line, or anywhere inside the LGU while barangay borders are off, to open the LGU inspector.
  pickableLayerIds: [BOUNDARIES_CITY_LINE_ID, BOUNDARIES_CITY_FILL_ID],
  legend: [{ label: 'City Boundary', color: '#fbbf24', shape: 'line' }],
  maplibre(ctx) {
    const { map, visible, opacity, theme } = ctx;
    if (!map.getSource(BOUNDARIES_SOURCE_ID)) {
      map.addSource(BOUNDARIES_SOURCE_ID, { type: 'geojson', data: getBoundariesUrl(), generateId: true });
    }
    const visibility = visible ? 'visible' : 'none';
    const color = theme === 'light' ? '#b45309' : '#fbbf24';
    const casing = theme === 'light' ? '#ffffff' : '#020617';
    const width = ['interpolate', ['linear'], ['zoom'], 8, 2.4, 12, 4, 16, 6] as ExpressionSpecification;
    const casingWidth = ['interpolate', ['linear'], ['zoom'], 8, 5, 12, 7.5, 16, 10] as ExpressionSpecification;
    const filter = ['==', ['get', 'level'], 'city'] as ExpressionSpecification;

    const ensure = (id: string, lineColor: string, lineWidth: ExpressionSpecification, lineOpacity: number) => {
      if (!map.getLayer(id)) {
        map.addLayer({
          id,
          type: 'line',
          source: BOUNDARIES_SOURCE_ID,
          filter,
          layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': lineColor, 'line-width': lineWidth, 'line-opacity': lineOpacity },
        });
      } else {
        map.setLayoutProperty(id, 'visibility', visibility);
        map.setPaintProperty(id, 'line-color', lineColor);
        map.setPaintProperty(id, 'line-opacity', lineOpacity);
      }
    };
    // Under the barangay fill, so a barangay click still wins when that layer is on. Opacity is near zero but not
    // zero: it only has to be there to be clicked.
    if (!map.getLayer(BOUNDARIES_CITY_FILL_ID)) {
      map.addLayer(
        {
          id: BOUNDARIES_CITY_FILL_ID,
          type: 'fill',
          source: BOUNDARIES_SOURCE_ID,
          filter,
          layout: { visibility },
          paint: { 'fill-color': color, 'fill-opacity': 0.01 },
        },
        map.getLayer(BOUNDARIES_FILL_ID) ? BOUNDARIES_FILL_ID : undefined
      );
    } else {
      map.setLayoutProperty(BOUNDARIES_CITY_FILL_ID, 'visibility', visibility);
    }
    ensure(BOUNDARIES_CITY_CASING_ID, casing, casingWidth, 0.65 * opacity);
    ensure(BOUNDARIES_CITY_LINE_ID, color, width, opacity);
    return [];
  },
};
