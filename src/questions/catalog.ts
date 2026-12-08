/**
 * Declarative Business & Governance Question Catalog across all 4 Tracks:
 *  - Track 1: LGU Governance & RPT / Tax Mapping (5 questions)
 *  - Track 2: Business & Site Intelligence (4 questions)
 *  - Track 3: DRRM & Hazard Field Validation (4 questions)
 *  - Track 4: Water Resources, Mini-Hydro, Energy & Infrastructure (4 questions)
 */
import type { BarangayChoroplethMetric, BuildingColorMode } from '../layers/types';
import type { EntityType, RecordTrack } from '../records/types';

export interface QuestionTrackMeta {
  id: RecordTrack;
  label: string;
  shortLabel: string;
  description: string;
  ready: boolean;
  defaultQuickAdd: {
    entityType: EntityType;
    buttonLabel: string;
    pinLabel: string;
  };
}

export const QUESTION_TRACKS: QuestionTrackMeta[] = [
  {
    id: 'governance',
    label: 'LGU Governance & RPT',
    shortLabel: 'Governance',
    description: 'Real Property Tax roll reconciliation, building verification, SMV vs. BIR zonal values, and BPLO business permits.',
    ready: true,
    defaultQuickAdd: {
      entityType: 'custom_building',
      buttonLabel: '+ Add Building',
      pinLabel: 'New Missing Building',
    },
  },
  {
    id: 'business',
    label: 'Business & Site Intelligence',
    shortLabel: 'Business',
    description: 'Underserved catchment discovery, tenant directory CRUD, commercial vacancies, and competitor tracking.',
    ready: true,
    defaultQuickAdd: {
      entityType: 'site_shortlist',
      buttonLabel: '+ Shortlist Site',
      pinLabel: 'Shortlisted Business Site',
    },
  },
  {
    id: 'drrm',
    label: 'DRRM & Hazard Validation',
    shortLabel: 'DRRM',
    description: 'Ground-truthed flood/surge depth, evacuation shelter capacity, vulnerable buildings, and storm incident logs.',
    ready: true,
    defaultQuickAdd: {
      entityType: 'hazard_observation',
      buttonLabel: '+ Log Flood / Hazard',
      pinLabel: 'Flood / Hazard Observation',
    },
  },
  {
    id: 'infrastructure',
    label: 'Water, Hydro & Infra Pipeline',
    shortLabel: 'Infra & Water',
    description: 'Mini-hydro, bulk water, and dam feasibility pipeline, field stream gauges, electrification, and road projects.',
    ready: true,
    defaultQuickAdd: {
      entityType: 'water_project_record',
      buttonLabel: '+ Log Water / Infra',
      pinLabel: 'Water / Infra Project',
    },
  },
];

export interface QuestionMapPreset {
  buildingColorMode?: BuildingColorMode;
  choropleth?: BarangayChoroplethMetric;
  /** Lens-map choice (`indicator` or `indicator@level`); turns the lens map on and the older choropleth off. */
  lensMapIndicator?: string;
  enableLayers?: string[];
  disableLayers?: string[];
}

export interface GovernanceQuestion {
  id: string;
  track: RecordTrack;
  title: string;
  subtitle: string;
  persona: string;
  actionHint: string;
  preset: QuestionMapPreset;
  quickAdd?: {
    entityType: EntityType;
    buttonLabel: string;
    pinLabel: string;
  };
}

export const GOVERNANCE_QUESTIONS: GovernanceQuestion[] = [
  // ── Track 1: LGU Governance & RPT ─────────────────────────────────────────
  {
    id: 'rpt-gap',
    track: 'governance',
    title: 'Where is our uncollected Real Property Tax (RPT) gap?',
    subtitle: 'Compare BIR-modelled tax base against verified Tax Declarations, delinquency arrears, and land-use reclassifications.',
    persona: 'City / Municipal Assessor & Treasurer',
    actionHint: 'Click any building on the map to encode its TDN, owner, actual class, and RPT payment status.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'zonal_res_median',
      enableLayers: ['buildings', 'boundaries', 'records-overlay'],
      disableLayers: ['new-building-sites', 'poi-heatmap', 'watershed', 'hazard-surge'],
    },
  },
  {
    id: 'tax-roll-verify',
    track: 'governance',
    title: 'Which buildings are misclassified, new, or missing from the tax roll?',
    subtitle: 'Spot post-2020 construction and ML-inferred classes, add newly built structures directly on the map, or mark demolished ones.',
    persona: 'Tax Mapping & Field Appraisal Team',
    actionHint: 'Use "+ Add Building" to place missing structures, or click a highlighted post-2020 building to verify.',
    preset: {
      buildingColorMode: 'yearBuilt',
      choropleth: 'off',
      enableLayers: ['buildings', 'new-building-sites', 'boundaries', 'records-overlay'],
      disableLayers: ['poi-heatmap'],
    },
    quickAdd: { entityType: 'custom_building', buttonLabel: '+ Add Building', pinLabel: 'New Missing Building' },
  },
  {
    id: 'smv-vs-bir',
    track: 'governance',
    title: 'How do BIR Zonal Values compare to actual LGU SMV?',
    subtitle: 'Map the proposed 2028 SMV against the BIR zonal floor (Bacolod), and override BIR estimates with your LGU SMV or official appraisals to see the live valuation impact.',
    persona: 'Assessor Valuation Committee',
    actionHint: 'Click any building to override SMV (₱/m²) or official Assessed Value and inspect the live delta.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'zonal_com_median',
      lensMapIndicator: 'smv-vs-bir@barangay',
      enableLayers: ['buildings', 'boundaries', 'records-overlay'],
      disableLayers: ['new-building-sites', 'poi-heatmap'],
    },
  },
  {
    id: 'business-permits',
    track: 'governance',
    title: 'Which commercial & mixed-use buildings lack active business permits?',
    subtitle: 'Cross-check commercial structures and OSM POIs against BPLO records to surface unpermitted or expired operations.',
    persona: 'Business Permits & Licensing Office (BPLO)',
    actionHint: 'Click any commercial or mixed-use building to encode its Business Name, Permit No., and Permit Status.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'commercial_share_pct',
      enableLayers: ['buildings', 'boundaries', 'poi-heatmap', 'records-overlay'],
      disableLayers: ['new-building-sites'],
    },
  },
  {
    id: 'field-audit',
    track: 'governance',
    title: 'What is our field verification coverage across barangays?',
    subtitle: 'Track verified vs. modelled building coverage per barangay, resolve flagged appraisals, and export LGU audit packs.',
    persona: 'Planning & Development Office (CPDO / MPDO)',
    actionHint: 'Review barangay progress below or open the Records Table to export CSV, GeoJSON, or JSON backups.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'building_density_per_km2',
      enableLayers: ['buildings', 'boundaries', 'records-overlay'],
      disableLayers: ['new-building-sites', 'poi-heatmap'],
    },
  },

  // ── Track 2: Business & Site Intelligence ─────────────────────────────────
  {
    id: 'biz-catchment',
    track: 'business',
    title: 'Where are the highest-demand, underserved catchments for our business?',
    subtitle: 'Combine population density, commercial share, and POI gaps to shortlist high-potential retail, clinic, or warehouse sites.',
    persona: 'Expansion & Site Selection Team',
    actionHint: 'Click "+ Shortlist Site" to drop a pin on a candidate location and encode rent, CAPEX, and field score.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'pop_density_built_per_km2',
      enableLayers: ['buildings', 'boundaries', 'poi-heatmap', 'records-overlay'],
      disableLayers: ['hazard-surge', 'watershed'],
    },
    quickAdd: { entityType: 'site_shortlist', buttonLabel: '+ Shortlist Site', pinLabel: 'Shortlisted Site' },
  },
  {
    id: 'biz-tenants',
    track: 'business',
    title: 'Which businesses actually occupy each commercial building today?',
    subtitle: 'Replace stale OSM POIs with verified ground-truth tenant rosters, occupancy state, and business categories.',
    persona: 'Commercial Broker & LEIPO',
    actionHint: 'Use "+ Log Tenant" to place a verified tenant record on any commercial building or strip.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'commercial_share_pct',
      enableLayers: ['buildings', 'boundaries', 'records-overlay'],
      disableLayers: ['poi-heatmap'],
    },
    quickAdd: { entityType: 'business_tenant', buttonLabel: '+ Log Tenant', pinLabel: 'Commercial Tenant' },
  },
  {
    id: 'biz-vacancies',
    track: 'business',
    title: 'Where are vacant commercial spaces & mispriced lots on major corridors?',
    subtitle: 'Track asking rent (₱/m²/mo) alongside BIR commercial zonal floors to spot undervalued lease opportunities.',
    persona: 'Real Estate Developer / Investor',
    actionHint: 'Use "+ Add Listing" to log vacant commercial spaces with asking rent and broker contact.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'zonal_com_median',
      enableLayers: ['buildings', 'roads', 'boundaries', 'records-overlay'],
      disableLayers: ['poi-heatmap'],
    },
    quickAdd: { entityType: 'commercial_listing', buttonLabel: '+ Add Listing', pinLabel: 'Vacant Commercial Listing' },
  },
  {
    id: 'biz-competitors',
    track: 'business',
    title: 'How saturated is our trade area with direct competitors?',
    subtitle: 'Map verified competitors and commercial hubs against barangay population density to quantify saturation.',
    persona: 'Market Research & Strategy',
    actionHint: 'Inspect the POI heatmap and add verified competitor tenant pins to compare trade areas.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'poi_count',
      enableLayers: ['buildings', 'poi-heatmap', 'boundaries', 'records-overlay'],
    },
    quickAdd: { entityType: 'business_tenant', buttonLabel: '+ Log Competitor', pinLabel: 'Competitor Location' },
  },

  // ── Track 3: DRRM & Hazard Field Validation ───────────────────────────────
  {
    id: 'drrm-groundtruth',
    track: 'drrm',
    title: 'Where do modelled flood & surge zones match observed flood depths?',
    subtitle: 'Ground-truth storm surge and bare-earth terrain depressions with real historical flood depths and drainage causes.',
    persona: 'City / Municipal DRRMO',
    actionHint: 'Click "+ Log Flood Depth" and tap any flooded street or purok to record depth (cm) and typhoon event.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'mean_elev_m',
      enableLayers: ['buildings', 'hazard-surge', 'dem-relief', 'boundaries', 'records-overlay'],
      disableLayers: ['poi-heatmap'],
    },
    quickAdd: { entityType: 'hazard_observation', buttonLabel: '+ Log Flood Depth', pinLabel: 'Flood Observation' },
  },
  {
    id: 'drrm-shelters',
    track: 'drrm',
    title: 'Do our evacuation centers have enough capacity for vulnerable residents?',
    subtitle: 'Encode verified shelter capacity, generator backup, clean water, and PWD access against barangay senior/child populations.',
    persona: 'DRRMO & CSWDO / MSWDO',
    actionHint: 'Click "+ Add Evacuation Center" on any school, gym, or barangay hall to log verified capacity.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'seniors_pct',
      enableLayers: ['buildings', 'hazard-surge', 'boundaries', 'records-overlay'],
      disableLayers: ['dem-relief'],
    },
    quickAdd: { entityType: 'evacuation_center', buttonLabel: '+ Add Shelter', pinLabel: 'Evacuation Center' },
  },
  {
    id: 'drrm-critical',
    track: 'drrm',
    title: 'Which critical facilities & vulnerable blocks sit in verified high-risk zones?',
    subtitle: 'Flag hospitals, schools, substations, and dense residential clusters requiring Priority 1 evacuation.',
    persona: 'Barangay DRRM Committee',
    actionHint: 'Click "+ Flag Vulnerable Site" on high-risk buildings to assign rescue priority (P1–P3).',
    preset: {
      buildingColorMode: 'population',
      choropleth: 'children_pct',
      enableLayers: ['buildings', 'hazard-surge', 'boundaries', 'records-overlay'],
    },
    quickAdd: { entityType: 'vulnerability_flag', buttonLabel: '+ Flag Vulnerable', pinLabel: 'Vulnerable Facility / Block' },
  },
  {
    id: 'drrm-incidents',
    track: 'drrm',
    title: 'Where are active storm incidents, landslides, or blocked roads right now?',
    subtitle: 'Track live field reports (flooding, landslides, fallen poles, damaged bridges) from Open → Responding → Cleared.',
    persona: 'Emergency Operations Center (EOC)',
    actionHint: 'Click "+ Log Incident" to drop a live incident pin and track response status.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'off',
      enableLayers: ['buildings', 'dem-slope', 'roads', 'records-overlay'],
      disableLayers: ['hazard-surge'],
    },
    quickAdd: { entityType: 'incident_report', buttonLabel: '+ Log Incident', pinLabel: 'Active Incident' },
  },

  // ── Track 4: Water Resources, Mini-Hydro, Energy & Infrastructure ─────────
  {
    id: 'infra-hydro',
    track: 'infrastructure',
    title: 'Which screened Mini-Hydro, Bulk Water, & Dam sites pass field feasibility?',
    subtitle: 'Track the 60 screened mini-hydro, 50 bulk-water, and 40 impounding sites from Screening through FS, ROW, and Construction.',
    persona: 'Provincial Engineering / Energy Developer',
    actionHint: 'Click "+ Log Water Project" near any screened weir or river reach to record stage, MW/MLD, and ROW status.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'off',
      enableLayers: ['watershed', 'power-grid', 'boundaries', 'records-overlay'],
      disableLayers: ['hazard-surge', 'poi-heatmap'],
    },
    quickAdd: { entityType: 'water_project_record', buttonLabel: '+ Log Water Project', pinLabel: 'Water / Hydro Project' },
  },
  {
    id: 'infra-gauges',
    track: 'infrastructure',
    title: 'How do field stream-gauge readings recalibrate our modelled river flows?',
    subtitle: 'Encode spot-gauging discharge (m³/s) and water stage (m) on river reaches to validate Q30/Q50/Q80/Q95 estimates.',
    persona: 'Hydrologist / Water District',
    actionHint: 'Click "+ Log Stream Gauge" on any river reach to record measured flow (m³/s) and stage (m).',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'off',
      enableLayers: ['watershed', 'dem-relief', 'records-overlay'],
      disableLayers: ['power-grid'],
    },
    quickAdd: { entityType: 'stream_gauge_reading', buttonLabel: '+ Log Gauge Reading', pinLabel: 'Stream Gauge Reading' },
  },
  {
    id: 'infra-electrify',
    track: 'infrastructure',
    title: 'Which unelectrified communities fit grid extension vs. micro-hydro / solar?',
    subtitle: 'Ground-truth HREA unelectrified clusters with verified household counts and select the optimal electrification technology.',
    persona: 'Electric Cooperative (CENECO / NONECO / NOCECO)',
    actionHint: 'Click "+ Verify Cluster" on an unelectrified cluster to encode household count and recommended tech.',
    preset: {
      buildingColorMode: 'electricity',
      choropleth: 'off',
      enableLayers: ['unelectrified-clusters', 'power-grid', 'watershed', 'records-overlay'],
      disableLayers: ['dem-relief'],
    },
    quickAdd: { entityType: 'electrification_site', buttonLabel: '+ Verify Cluster', pinLabel: 'Electrification Cluster' },
  },
  {
    id: 'infra-roads',
    track: 'infrastructure',
    title: 'What is the status, budget, and progress of active road & civic projects?',
    subtitle: 'Monitor capital infrastructure projects, contractors, funding sources, and physical completion % on the road network.',
    persona: 'City / Provincial Engineer & DPWH',
    actionHint: 'Click "+ Add Infra Project" on any road, bridge, or drainage corridor to track budget and % completion.',
    preset: {
      buildingColorMode: 'class',
      choropleth: 'off',
      enableLayers: ['road-inventory', 'boundaries', 'records-overlay'],
      disableLayers: ['watershed', 'unelectrified-clusters'],
    },
    quickAdd: { entityType: 'infra_project', buttonLabel: '+ Add Infra Project', pinLabel: 'Infrastructure Project' },
  },
];

export function getQuestionsByTrack(track: RecordTrack): GovernanceQuestion[] {
  return GOVERNANCE_QUESTIONS.filter((q) => q.track === track);
}

export function getQuestionById(id: string): GovernanceQuestion {
  return GOVERNANCE_QUESTIONS.find((q) => q.id === id) ?? GOVERNANCE_QUESTIONS[0];
}
