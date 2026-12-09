/**
 * Lens views: what picking a lens in the map palette does besides drawing the lens map. Each lens recolours the 3D
 * buildings and switches on the overlays that belong to it (the power grid for Energy, storm surge for Hazards, ...);
 * every other overlay goes off. Leaving the lens view restores the layers you had before (lensViewStore.ts).
 *
 * These folded in the former Spectral Views: population -> People, land value and growth -> Housing, zoning ->
 * Commerce, services -> Education and Health, traffic -> Transport, electricity -> Energy, water -> Water, hazards ->
 * Hazards. The terrain view's relief and contours stay under Layers > Elevation views.
 */
import {
  Building2,
  Bus,
  CalendarClock,
  Coins,
  Landmark,
  Database,
  Hospital,
  Ruler,
  Shapes,
  TriangleAlert,
  Droplets,
  GraduationCap,
  HeartPulse,
  Home,
  Factory,
  Sprout,
  Users,
  Vote,
  Waves,
  Zap,
  Globe,
  type LucideIcon,
} from 'lucide-react';
import type { BuildingColorMode, RoadInventoryColorBy } from '../layers/types';
import { INDICATOR_BY_ID, INDICATORS, LENSES, type Lens, type LensId, type Level } from './registry';
import {
  DEFAULT_PARTY_CHOICE,
  electionLockLevel,
  lensMapLevel,
  lensMapLevels,
  parseLensMapChoice,
  parsePartyChoice,
  partyChoice,
} from './lensMap';
import { BARANGAY_YEAR } from '../reports/elections';
import type { LensTier } from './lensViewStore';

export interface LensLook {
  buildings: BuildingColorMode;
  /** Overlay layers switched on; every other overlay in OVERLAY_LAYERS goes off. */
  overlays: string[];
  roadColorBy?: RoadInventoryColorBy;
}

export interface LensView extends LensLook {
  icon: LucideIcon;
  /** Tint of the lens's palette icon. */
  accent: string;
  /** Indicator id or party-map choice drawn when the lens opens; null = the lens's first mappable indicator. */
  defaultIndicator: string | null;
  /** Mute the basemap so the lens colours stand out. */
  dimBasemap: boolean;
  /** Field workflow in the Questions view that goes with this lens. */
  question?: { id: string; label: string };
  /** A different look while one of these indicators is drawn. */
  overrides?: Record<string, Partial<LensLook>>;
}

/** Overlays a lens view controls: on if the lens lists them, off otherwise. */
export const OVERLAY_LAYERS = [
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

const growthLook: Partial<LensLook> = { buildings: 'yearBuilt', overlays: ['new-building-sites'] };
const election = (defaultIndicator: string | null, icon: LucideIcon, accent: string): LensView => ({
  icon,
  accent,
  defaultIndicator,
  buildings: 'clay',
  overlays: [],
  dimBasemap: true,
});

export const LENS_VIEWS: Record<LensId, LensView> = {
  people: {
    icon: Users,
    accent: '#a855f7',
    defaultIndicator: 'pop-density',
    buildings: 'population',
    overlays: [],
    dimBasemap: true,
    question: { id: 'biz-catchment', label: 'Catchment shortlist' },
  },
  housing: {
    icon: Home,
    accent: '#10b981',
    defaultIndicator: 'value-per-resident',
    buildings: 'landValue',
    overlays: [],
    dimBasemap: true,
    question: { id: 'rpt-gap', label: 'Property tax gap' },
    overrides: { buildings: growthLook, 'new-buildings': growthLook, 'new-buildings-share': growthLook },
  },
  economy: {
    icon: Factory,
    accent: '#fb923c',
    defaultIndicator: 'nonfarm-share',
    buildings: 'class',
    overlays: ['poi-heatmap'],
    dimBasemap: true,
    question: { id: 'biz-tenants', label: 'Tenants and business permits' },
  },
  agriculture: { icon: Sprout, accent: '#84cc16', defaultIndicator: 'farm-share', buildings: 'clay', overlays: [], dimBasemap: true },
  education: { icon: GraduationCap, accent: '#14b8a6', defaultIndicator: 'pupils-per-1000', buildings: 'services', overlays: [], dimBasemap: true },
  health: {
    icon: HeartPulse,
    accent: '#f43f5e',
    defaultIndicator: 'beds-per-1000',
    buildings: 'services',
    overlays: [],
    dimBasemap: true,
    question: { id: 'drrm-shelters', label: 'Evacuation centres' },
  },
  transport: {
    icon: Bus,
    accent: '#f97316',
    defaultIndicator: 'road-density',
    buildings: 'clay',
    overlays: ['road-inventory', 'transit'],
    roadColorBy: 'speed',
    dimBasemap: true,
    question: { id: 'infra-roads', label: 'Road projects' },
  },
  energy: {
    icon: Zap,
    accent: '#facc15',
    defaultIndicator: 'dark-share',
    buildings: 'electricity',
    overlays: ['power-grid', 'unelectrified-clusters'],
    dimBasemap: true,
    question: { id: 'infra-electrify', label: 'Electrification sites' },
  },
  water: {
    icon: Droplets,
    accent: '#38bdf8',
    defaultIndicator: 'piped-water',
    buildings: 'clay',
    overlays: ['watershed', 'dem-relief'],
    dimBasemap: true,
    question: { id: 'infra-hydro', label: 'Water and gauges' },
  },
  hazards: {
    icon: Waves,
    accent: '#ef4444',
    defaultIndicator: 'low-lying',
    buildings: 'hazard',
    overlays: ['hazard-surge', 'dem-slope'],
    dimBasemap: true,
    question: { id: 'drrm-groundtruth', label: 'Hazard field checks' },
    overrides: { 'tree-cover': { buildings: 'clay', overlays: ['dem-relief', 'dem-contours'] } },
  },
  elections: election(DEFAULT_PARTY_CHOICE, Vote, '#e879f9'),
  'elections-barangay': election(partyChoice(BARANGAY_YEAR, 'mayor', 'party', 'barangay'), Building2, '#c084fc'),
  'national-vote': election(null, Globe, '#60a5fa'),
};

/** The lens a lens-map choice belongs to (party maps: local elections, or the 2025 barangay lens). */
export function lensOfChoice(choice: string | null | undefined): LensId | null {
  const pc = parsePartyChoice(choice);
  if (pc) return pc.level === 'barangay' ? 'elections-barangay' : 'elections';
  const id = (choice ?? '').split('@')[0];
  return INDICATOR_BY_ID.get(id)?.lens ?? null;
}

/** The buildings and overlays for a lens while a given indicator is drawn. */
export function lensLook(lens: LensId, choice: string | null | undefined): LensLook {
  const v = LENS_VIEWS[lens];
  const o = v.overrides?.[(choice ?? '').split('@')[0]];
  return {
    buildings: o?.buildings ?? v.buildings,
    overlays: o?.overlays ?? v.overlays,
    roadColorBy: o?.roadColorBy ?? v.roadColorBy,
  };
}

/**
 * Layer visibility for a look: base layers on, the look's overlays on, the other overlays off. Barangay borders: on
 * for barangay lenses, off for building lenses, and left to the level lock for LGU lenses (useElectionLock turns them
 * off and the LGU limit on).
 */
export function lookLayers(tier: LensTier, look: LensLook): Record<string, boolean> {
  const out: Record<string, boolean> = { buildings: true, 'records-overlay': true };
  if (tier === 'barangay') out.boundaries = true;
  if (tier === 'building') out.boundaries = false;
  const on = new Set(look.overlays);
  for (const id of OVERLAY_LAYERS) out[id] = on.has(id);
  return out;
}

// ------------------------------------------------------------ levels: LGU, barangay and building lenses
export const LENS_TIERS: Array<{ id: LensTier; label: string; tip: string }> = [
  { id: 'lgu', label: 'LGU', tip: 'Colour the map by city or municipality (or district and utility area). A click opens the LGU.' },
  { id: 'barangay', label: 'Barangay', tip: 'Colour the map by barangay. A click opens the barangay.' },
  { id: 'building', label: 'Building', tip: 'Colour the 3D buildings. A click opens the building.' },
];

/** Lens-map levels each map tier draws at. Districts and utility areas are groups of LGUs. */
export const TIER_LEVELS: Record<Exclude<LensTier, 'building'>, Level[]> = {
  lgu: ['lgu', 'district', 'utility'],
  barangay: ['barangay'],
};

const ELECTION_TIER: Partial<Record<LensId, Exclude<LensTier, 'building'>>> = {
  elections: 'lgu',
  'national-vote': 'lgu',
  'elections-barangay': 'barangay',
};

/** Whether a lens has indicators at a map tier (the election lenses are fixed: their indicators load later). */
export function lensInTier(lens: LensId, tier: Exclude<LensTier, 'building'>): boolean {
  const fixed = ELECTION_TIER[lens];
  if (fixed) return fixed === tier;
  return INDICATORS.some((i) => i.lens === lens && i.levels.some((l) => TIER_LEVELS[tier].includes(l)));
}

export const lensesForTier = (tier: Exclude<LensTier, 'building'>): Lens[] => LENSES.filter((l) => lensInTier(l.id, tier));

/** Short label of a lens in the palette ("Elections 2025" in the barangay tier). */
export const lensTierLabel = (lens: Lens, tier: LensTier) => (tier === 'barangay' && lens.id === 'elections-barangay' ? 'Elections 2025' : lens.label);

/** Whether an indicator can be drawn at a map tier. */
export const indicatorInTier = (id: string, tier: Exclude<LensTier, 'building'>) =>
  (INDICATOR_BY_ID.get(id)?.levels ?? []).some((l) => TIER_LEVELS[tier].includes(l));

/** A lens-map choice redrawn at a tier's level: the default level if it is in the tier, else the first allowed one.
 *  Null when the indicator does not exist at that tier. */
export function tierChoice(choice: string, tier: Exclude<LensTier, 'building'>): string | null {
  const pc = parsePartyChoice(choice);
  if (pc) return tier === 'barangay' ? partyChoice(BARANGAY_YEAR, pc.race, pc.mode, 'barangay') : partyChoice(pc.year, pc.race, pc.mode, 'lgu');
  const ind = INDICATOR_BY_ID.get(choice.split('@')[0]);
  if (!ind) return null;
  const allowed = lensMapLevels(ind).filter((l) => TIER_LEVELS[tier].includes(l));
  if (!allowed.length) return null;
  const asked = choice.split('@')[1] as Level | undefined;
  const level = asked && allowed.includes(asked) ? asked : allowed.includes(lensMapLevel(ind)) ? lensMapLevel(ind) : allowed[0];
  return `${ind.id}@${level}`;
}

/** The map tier a lens-map choice is drawn at. */
export function tierOfChoice(choice: string | null | undefined): Exclude<LensTier, 'building'> {
  const pc = parsePartyChoice(choice);
  if (pc) return pc.level;
  const id = (choice ?? '').split('@')[0];
  if (INDICATOR_BY_ID.get(id)?.lens === 'elections-barangay') return 'barangay';
  return INDICATOR_BY_ID.has(id) && parseLensMapChoice(choice).level === 'barangay' ? 'barangay' : 'lgu';
}

export interface BuildingLens {
  mode: BuildingColorMode;
  label: string;
  hint: string;
  icon: LucideIcon;
  accent: string;
  /** Overlays that go with the colouring (borrowed from the sector lens it belongs to). */
  overlays: string[];
}

export const BUILDING_LENSES: BuildingLens[] = [
  { mode: 'height', label: 'Height', hint: 'Buildings by height, from low-rise blue to high-rise red.', icon: Ruler, accent: '#60a5fa', overlays: [] },
  {
    mode: 'class', label: 'Land use', hint: 'Building use: residential, commercial, civic, industrial and more, with the places-of-business heatmap.',
    icon: Shapes, accent: '#fb923c', overlays: LENS_VIEWS.economy.overlays,
  },
  { mode: 'population', label: 'People', hint: 'Estimated residents per building.', icon: Users, accent: '#a855f7', overlays: [] },
  {
    mode: 'yearBuilt', label: 'Year built', hint: 'First year the building shows up in satellite imagery (Open Buildings 2.5D, 2016–2023), with new-building sites.',
    icon: CalendarClock, accent: '#10b981', overlays: growthLook.overlays!,
  },
  {
    mode: 'electricity', label: 'Electricity', hint: 'Likely electricity access from night-time light (HREA 2020), with the power grid and off-grid clusters.',
    icon: Zap, accent: '#facc15', overlays: LENS_VIEWS.energy.overlays,
  },
  { mode: 'landValue', label: 'Land value', hint: 'Estimated land value per m² (BIR zonal values).', icon: Coins, accent: '#14b8a6', overlays: [] },
  {
    mode: 'smv', label: 'SMV 2028', hint: 'Proposed 2028 Schedule of Market Values per m² (Bacolod only; not yet adopted). Shops take their street\'s value, houses their barangay\'s subdivision median.',
    icon: Landmark, accent: '#2dd4bf', overlays: [],
  },
  {
    mode: 'hazard', label: 'Hazard', hint: 'Buildings reached by storm surge or on low or steep ground, with the surge and slope layers.',
    icon: TriangleAlert, accent: '#ef4444', overlays: LENS_VIEWS.hazards.overlays,
  },
  { mode: 'services', label: 'Services', hint: 'Schools, health facilities and other civic services.', icon: Hospital, accent: '#f43f5e', overlays: [] },
  { mode: 'source', label: 'Height source', hint: 'Where each height comes from: measured, from a floor count, or estimated.', icon: Database, accent: '#94a3b8', overlays: [] },
];

/** The building lens that goes with a sector lens, and back, for switching tiers with a lens on. */
const SECTOR_BUILDING: Partial<Record<LensId, BuildingColorMode>> = {
  people: 'population', housing: 'landValue', economy: 'class', education: 'services', health: 'services', energy: 'electricity', hazards: 'hazard',
};
const BUILDING_SECTOR: Partial<Record<BuildingColorMode, LensId>> = {
  population: 'people', landValue: 'housing', smv: 'housing', yearBuilt: 'housing', class: 'economy', services: 'health', electricity: 'energy', hazard: 'hazards',
};
export const buildingLensForSector = (lens: LensId | null): BuildingColorMode => (lens && SECTOR_BUILDING[lens]) || 'height';
/** The sector lens to open when moving to a map tier: the same sector (elections swap between local and 2025
 *  barangays) if it is in the tier, else the first lens of the tier. */
export function sectorForTier(from: { lens: LensId | null; building: BuildingColorMode | null }, tier: Exclude<LensTier, 'building'>): LensId {
  let lens = from.lens ?? (from.building ? BUILDING_SECTOR[from.building] ?? null : null);
  if (lens === 'elections' && tier === 'barangay') lens = 'elections-barangay';
  if (lens === 'elections-barangay' && tier === 'lgu') lens = 'elections';
  return lens && lensInTier(lens, tier) ? lens : lensesForTier(tier)[0].id;
}

/**
 * What a map click opens: while a lens view is on, the unit of its level (the LGU, the barangay, or only buildings);
 * otherwise the election lock of a lens map showing election results (lensMap.ts electionLockLevel), else null.
 */
export function lensClickLevel(
  view: { activeLensId: LensId | null; buildingLens: BuildingColorMode | null },
  lensMapOn: boolean,
  choice: string | null | undefined
): LensTier | null {
  if (view.buildingLens) return 'building';
  if (view.activeLensId && lensMapOn) return tierOfChoice(choice);
  return lensMapOn ? electionLockLevel(choice) : null;
}
