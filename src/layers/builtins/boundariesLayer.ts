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

/** Every LGU's outlines and barangays when region files exist (tagged with `lgu`), else this LGU's. */
function getBoundariesUrl(): string {
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${base}${regionFile('boundaries') ?? placeFile('boundaries.geojson')}`;
}

export const BOUNDARIES_SOURCE_ID = 'bacolod-boundaries';
export const BOUNDARIES_FILL_ID = 'boundaries-fill';
export const BOUNDARIES_BARANGAY_LINE_ID = 'boundaries-barangay-line';
export const BOUNDARIES_CITY_LINE_ID = 'boundaries-city-line';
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
    label: 'Children aged 0–14 (% of residents, PSA 2020)',
    shortLabel: 'Children %',
    unit: '%',
    breaks: [18, 22, 26, 30, 34],
  },
  seniors_pct: {
    metric: 'seniors_pct',
    label: 'Seniors aged 60+ (% of residents, PSA 2020)',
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
    'Bacolod City administrative limits and 61 barangay boundaries with choropleth analytics.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 0.8,
  pickableLayerIds: [BOUNDARIES_FILL_ID],
  legend: [
    { label: 'City Boundary', color: '#f59e0b', shape: 'line' },
    { label: 'Barangay Border', color: '#38bdf8', shape: 'line' },
  ],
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
    const barangayColor = theme === 'light' ? '#0284c7' : '#38bdf8';
    const cityColor = theme === 'light' ? '#d97706' : '#fbbf24';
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
    const lineOpacity = activeMetric ? 0.9 * opacity : 0.72 * opacity;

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

    if (!map.getLayer(BOUNDARIES_BARANGAY_LINE_ID)) {
      map.addLayer({
        id: BOUNDARIES_BARANGAY_LINE_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'barangay'],
        layout: { visibility },
        paint: {
          'line-color': barangayColor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 15, 1.8],
          'line-dasharray': [3, 2],
          'line-opacity': lineOpacity,
        },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_BARANGAY_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_BARANGAY_LINE_ID, 'line-color', barangayColor);
      map.setPaintProperty(BOUNDARIES_BARANGAY_LINE_ID, 'line-opacity', lineOpacity);
    }

    if (!map.getLayer(BOUNDARIES_CITY_LINE_ID)) {
      map.addLayer({
        id: BOUNDARIES_CITY_LINE_ID,
        type: 'line',
        source: BOUNDARIES_SOURCE_ID,
        filter: ['==', ['get', 'level'], 'city'],
        layout: { visibility },
        paint: {
          'line-color': cityColor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.8, 15, 3.0],
          'line-opacity': 0.9 * opacity,
        },
      });
    } else {
      map.setLayoutProperty(BOUNDARIES_CITY_LINE_ID, 'visibility', visibility);
      map.setPaintProperty(BOUNDARIES_CITY_LINE_ID, 'line-color', cityColor);
      map.setPaintProperty(
        BOUNDARIES_CITY_LINE_ID,
        'line-opacity',
        0.9 * opacity
      );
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
