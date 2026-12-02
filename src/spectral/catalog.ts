/**
 * Cities: Skylines-inspired "Spectral Vision" (Info Views) catalog.
 *
 * Each lens washes non-relevant layers away, highlights one urban system in
 * high-contrast semantic color, and pairs with a compact gradient/swatch
 * legend, live LGU health metrics, and a one-click jump to the matching
 * Question & Field CRUD workflow.
 */
import type {
  BarangayChoroplethMetric,
  BuildingColorMode,
  RoadInventoryColorBy,
} from '../layers/types';
import type { RecordTrack } from '../records/types';
import { POP_LABEL } from '../utils/censusSource';

export type SpectralLensId =
  | 'electricity'
  | 'water'
  | 'land-value'
  | 'population'
  | 'traffic'
  | 'hazards'
  | 'zoning'
  | 'growth'
  | 'services'
  | 'terrain';

export interface SpectralLegendSpec {
  kind: 'gradient' | 'swatches';
  lowLabel?: string;
  highLabel?: string;
  gradientCss?: string;
  swatches?: Array<{ label: string; color: string }>;
}

export interface SpectralLensDefinition {
  id: SpectralLensId;
  label: string;
  shortLabel: string;
  accent: string;
  description: string;
  dimBasemap: boolean;
  preset: {
    buildingColorMode: BuildingColorMode;
    choropleth: BarangayChoroplethMetric;
    enableLayers: string[];
    disableLayers: string[];
    roadColorBy?: RoadInventoryColorBy;
  };
  legend: SpectralLegendSpec;
  linkedQuestion: {
    track: RecordTrack;
    questionId: string;
    ctaLabel: string;
  };
}

/** Standard layers we explicitly toggle off unless a lens enables them. */
const ALL_OVERLAY_LAYERS = [
  'dem-relief',
  'dem-slope',
  'watershed',
  'hazard-surge',
  'dem-contours',
  'roads',
  'road-inventory',
  'transit',
  'power-grid',
  'unelectrified-clusters',
  'poi-heatmap',
  'new-building-sites',
];

function only(enabled: string[]): { enableLayers: string[]; disableLayers: string[] } {
  const set = new Set(enabled);
  return {
    enableLayers: ['buildings', 'boundaries', 'records-overlay', ...enabled],
    disableLayers: ALL_OVERLAY_LAYERS.filter((id) => !set.has(id)),
  };
}

export const SPECTRAL_LENSES: SpectralLensDefinition[] = [
  {
    id: 'electricity',
    label: 'Electricity & Grid',
    shortLabel: 'Electricity',
    accent: '#facc15',
    description: 'Transmission grid, substations, HREA electrified stock, and off-grid clusters.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'electricity',
      choropleth: 'off',
      ...only(['power-grid', 'unelectrified-clusters']),
    },
    legend: {
      kind: 'swatches',
      swatches: [
        { label: 'Electrified', color: '#22c55e' },
        { label: 'Uncertain', color: '#f59e0b' },
        { label: 'Unelectrified', color: '#ef4444' },
        { label: '230/138/69 kV Grid', color: '#facc15' },
      ],
    },
    linkedQuestion: {
      track: 'infrastructure',
      questionId: 'infra-electrify',
      ctaLabel: 'Electrification CRUD',
    },
  },
  {
    id: 'water',
    label: 'Water & Hydro',
    shortLabel: 'Water',
    accent: '#38bdf8',
    description: 'Calibrated river reaches, 60 mini-hydro layouts, bulk water intakes, and impounding sites.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'clay',
      choropleth: 'off',
      ...only(['watershed', 'dem-relief']),
    },
    legend: {
      kind: 'swatches',
      swatches: [
        { label: 'River Network', color: '#38bdf8' },
        { label: 'Mini-Hydro', color: '#10b981' },
        { label: 'Bulk Water', color: '#06b6d4' },
        { label: 'Impounding Dam', color: '#f59e0b' },
      ],
    },
    linkedQuestion: {
      track: 'infrastructure',
      questionId: 'infra-hydro',
      ctaLabel: 'Water & Gauge CRUD',
    },
  },
  {
    id: 'land-value',
    label: 'Land Value & RPT',
    shortLabel: 'Land Value',
    accent: '#10b981',
    description: 'Building-seeded Voronoi land surface & 3D buildings colored by BIR zonal price per m² (₱/m²).',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'landValue',
      choropleth: 'off',
      ...only([]),
    },
    legend: {
      kind: 'gradient',
      lowLabel: '< ₱500/m²',
      highLabel: '₱25K+/m² Prime',
      gradientCss: 'linear-gradient(90deg, #1e3a5f, #0d9488, #10b981, #eab308, #f97316, #ef4444)',
    },
    linkedQuestion: {
      track: 'governance',
      questionId: 'rpt-gap',
      ctaLabel: 'RPT Gap CRUD',
    },
  },
  {
    id: 'population',
    label: 'Population Density',
    shortLabel: 'Population',
    accent: '#a855f7',
    description: `Per-building ${POP_LABEL} / WorldPop residents and barangay density.`,
    dimBasemap: true,
    preset: {
      buildingColorMode: 'population',
      choropleth: 'pop_density_built_per_km2',
      ...only([]),
    },
    legend: {
      kind: 'gradient',
      lowLabel: 'Sparse (≤800/km² built-up)',
      highLabel: 'Dense (14K+/km² · 15+/bldg)',
      gradientCss: 'linear-gradient(90deg, #6366f1, #a855f7, #ec4899, #f97316, #fde047)',
    },
    linkedQuestion: {
      track: 'business',
      questionId: 'biz-catchment',
      ctaLabel: 'Catchment Shortlist',
    },
  },
  {
    id: 'traffic',
    label: 'Traffic & Transit',
    shortLabel: 'Traffic',
    accent: '#f97316',
    description: 'Road inventory speed & hierarchy overlaid with public transit corridors.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'clay',
      choropleth: 'off',
      roadColorBy: 'speed',
      ...only(['road-inventory', 'transit']),
    },
    legend: {
      kind: 'gradient',
      lowLabel: 'Slow / Local',
      highLabel: 'Arterial / Fast',
      gradientCss: 'linear-gradient(90deg, #ef4444, #f59e0b, #22c55e, #38bdf8)',
    },
    linkedQuestion: {
      track: 'infrastructure',
      questionId: 'infra-roads',
      ctaLabel: 'Road Projects CRUD',
    },
  },
  {
    id: 'hazards',
    label: 'Hazards & DRRM',
    shortLabel: 'Hazards',
    accent: '#ef4444',
    description: 'Per-building storm surge & low-lying flood exposure, steep slopes, and evacuation shelters.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'hazard',
      choropleth: 'off',
      ...only(['hazard-surge', 'dem-slope']),
    },
    legend: {
      kind: 'swatches',
      swatches: [
        { label: 'Surge 4–5m+', color: '#ef4444' },
        { label: 'Surge 2–4m', color: '#f97316' },
        { label: 'Low-Lying Flood', color: '#38bdf8' },
        { label: 'Safe / Clay', color: '#64748b' },
      ],
    },
    linkedQuestion: {
      track: 'drrm',
      questionId: 'drrm-groundtruth',
      ctaLabel: 'DRRM Field CRUD',
    },
  },
  {
    id: 'zoning',
    label: 'Zoning & Commerce',
    shortLabel: 'Zoning',
    accent: '#fb923c',
    description: '3D building land-use classes paired with commercial POI density.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'class',
      choropleth: 'commercial_share_pct',
      ...only(['poi-heatmap']),
    },
    legend: {
      kind: 'swatches',
      swatches: [
        { label: 'Residential', color: '#3b82f6' },
        { label: 'Commercial', color: '#f97316' },
        { label: 'Mixed Use', color: '#d946ef' },
        { label: 'Industrial', color: '#eab308' },
      ],
    },
    linkedQuestion: {
      track: 'business',
      questionId: 'biz-tenants',
      ctaLabel: 'Tenant & BPLO CRUD',
    },
  },
  {
    id: 'growth',
    label: 'Urban Growth',
    shortLabel: 'Growth',
    accent: '#06b6d4',
    description: 'Building construction age highlighting post-2020 expansion hotspots.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'yearBuilt',
      choropleth: 'built_coverage_pct',
      ...only(['new-building-sites']),
    },
    legend: {
      kind: 'gradient',
      lowLabel: '≤ 2016',
      highLabel: '2021–2023 New',
      gradientCss: 'linear-gradient(90deg, #334155, #3b82f6, #06b6d4, #22d3ee, #f472b6)',
    },
    linkedQuestion: {
      track: 'governance',
      questionId: 'tax-roll-verify',
      ctaLabel: 'Verify New Buildings',
    },
  },
  {
    id: 'services',
    label: 'Civic Services',
    shortLabel: 'Services',
    accent: '#14b8a6',
    description: 'Hospitals, schools, civic halls, and religious hubs highlighted against a clay city base.',
    dimBasemap: true,
    preset: {
      buildingColorMode: 'services',
      choropleth: 'seniors_pct',
      ...only([]),
    },
    legend: {
      kind: 'swatches',
      swatches: [
        { label: 'Health / Hospital', color: '#ef4444' },
        { label: 'School / Civic', color: '#14b8a6' },
        { label: 'Religious', color: '#22c55e' },
      ],
    },
    linkedQuestion: {
      track: 'drrm',
      questionId: 'drrm-shelters',
      ctaLabel: 'Evacuation Centers',
    },
  },
  {
    id: 'terrain',
    label: 'Terrain & Green',
    shortLabel: 'Terrain',
    accent: '#22c55e',
    description: 'Bare-earth 30 m elevation relief, topographic contours, and ESA tree cover.',
    dimBasemap: false,
    preset: {
      buildingColorMode: 'clay',
      choropleth: 'tree_cover_pct',
      ...only(['dem-relief', 'dem-contours']),
    },
    legend: {
      kind: 'gradient',
      lowLabel: 'Low Tree %',
      highLabel: 'Dense Forest',
      gradientCss: 'linear-gradient(90deg, #78716c, #84cc16, #22c55e, #15803d)',
    },
    linkedQuestion: {
      track: 'infrastructure',
      questionId: 'infra-gauges',
      ctaLabel: 'Watershed Gauges',
    },
  },
];

export function getSpectralLens(id: SpectralLensId | null | undefined): SpectralLensDefinition | null {
  if (!id) return null;
  return SPECTRAL_LENSES.find((l) => l.id === id) ?? null;
}
