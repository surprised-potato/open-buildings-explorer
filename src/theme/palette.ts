/**
 * The one colour palette for the whole app: map layers, legends, the inspector, the Analyze panel and reports
 * all take their colours from here, so a colour means the same thing everywhere.
 *
 * - CAT: 8 categorical hues in a fixed order (identity). Validated (dataviz validate_palette.js) on the light
 *   (#ffffff) and dark (#111827) surfaces: every slot >= 3:1, adjacent CVD dE >= 8.4, normal-vision dE >= 19.3.
 * - SEQ_BLUE: the one sequential ramp for magnitude (height, residents, densities, counts). SEQ_ORANGE is the
 *   second sequential context (years). On dark surfaces the ramp runs dark -> light (more = brighter); on light
 *   surfaces light -> dark.
 * - STATUS: reserved for states (good / warning / serious / critical), always shown with a label.
 * - Semantic maps (building classes, place categories, travel modes, ...) pick from those, never new hexes.
 */

export type Theme = 'dark' | 'light' | 'satellite' | 'night' | string;
const isLight = (theme: Theme) => theme === 'light';

export const CAT = {
  blue: '#3987e5',
  orange: '#d95926',
  aqua: '#199e70',
  yellow: '#c98500',
  magenta: '#d55181',
  green: '#008300',
  violet: '#9085e9',
  red: '#e66767',
} as const;
/** Fixed categorical order for unnamed series (charts). Never cycled past 8: fold into "Other". */
export const CAT_ORDER: string[] = [CAT.blue, CAT.orange, CAT.aqua, CAT.yellow, CAT.magenta, CAT.green, CAT.violet, CAT.red];

export const STATUS = {
  good: '#0ca30c',
  warning: '#fab219',
  serious: '#ec835a',
  critical: '#d03b3b',
  /** The most severe step where a scale needs one more than "critical". */
  severe: '#8f2a2a',
} as const;

export const NEUTRAL = {
  /** Other / unknown / reference series. */
  other: '#94a3b8',
  /** Outside the active LGU, no value. */
  outside: '#64748b',
  /** "None" (zero residents, built before the record): recedes into the surface. */
  none: (theme: Theme) => (isLight(theme) ? '#cbd5e1' : '#334155'),
  /** No data at all. */
  noData: (theme: Theme) => (isLight(theme) ? '#e2e8f0' : '#1e293b'),
  clay: (theme: Theme) => (isLight(theme) ? '#e2e8f0' : '#cbd5e1'),
};

/** Blue ramp, steps 100 -> 700 (light -> dark). */
export const SEQ_BLUE = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];
/** Orange ramp, steps 100 -> 700 (light -> dark), for a second sequential context (years). */
export const SEQ_ORANGE = ['#fde3d3', '#f9c3a3', '#f39a6c', '#eb6834', '#d95926', '#b4441a', '#8a3312'];

/**
 * `n` colours from low to high magnitude on the given ramp, ordered for the surface: on dark (and satellite /
 * night) maps low values are dark and high values bright; on light ones the reverse. Never uses the step that
 * would vanish into the surface (700 on dark, 100 on light).
 */
export function seqSteps(n: number, theme: Theme, ramp: string[] = SEQ_BLUE): string[] {
  const usable = isLight(theme) ? ramp.slice(1) : [...ramp.slice(0, -1)].reverse();
  if (n <= 1) return [usable[usable.length - 1]];
  return Array.from({ length: n }, (_, i) => usable[Math.round((i * (usable.length - 1)) / (n - 1))]);
}

/** Building classes (map, legend, inspector, Analyze, reports). Grouped so related classes share a hue. */
export const CLASS_COLORS: Record<string, string> = {
  residential: CAT.blue,
  house: CAT.blue,
  apartments: CAT.blue,
  commercial: CAT.orange,
  retail: CAT.orange,
  supermarket: CAT.orange,
  hotel: CAT.orange,
  food: CAT.orange,
  mixed_use: CAT.magenta,
  office: CAT.violet,
  civic: CAT.aqua,
  government: CAT.aqua,
  education: CAT.aqua,
  school: CAT.aqua,
  university: CAT.aqua,
  healthcare: CAT.red,
  hospital: CAT.red,
  clinic: CAT.red,
  industrial: CAT.yellow,
  warehouse: CAT.yellow,
  religious: CAT.green,
  church: CAT.green,
  leisure: CAT.green,
  other: NEUTRAL.other,
  ancillary: NEUTRAL.other,
  unknown: NEUTRAL.other,
};
export const classColor = (bclass: string | null | undefined) => CLASS_COLORS[(bclass ?? '').toLowerCase()] ?? NEUTRAL.other;

/** Legend / chart groups of building classes, in display order. */
export const CLASS_GROUPS: Array<{ label: string; color: string }> = [
  { label: 'Residential', color: CAT.blue },
  { label: 'Commercial', color: CAT.orange },
  { label: 'Mixed use', color: CAT.magenta },
  { label: 'Office', color: CAT.violet },
  { label: 'Civic / education', color: CAT.aqua },
  { label: 'Healthcare', color: CAT.red },
  { label: 'Industrial', color: CAT.yellow },
  { label: 'Religious / leisure', color: CAT.green },
  { label: 'Other / unknown', color: NEUTRAL.other },
];

/** Place (POI) categories: the same hue as the building class they belong to. */
export const POI_COLORS: Record<string, string> = {
  commercial: CAT.orange,
  retail: CAT.orange,
  food: CAT.orange,
  hotel: CAT.orange,
  office: CAT.violet,
  healthcare: CAT.red,
  education: CAT.aqua,
  civic: CAT.aqua,
  religious: CAT.green,
  leisure: CAT.green,
  industrial: CAT.yellow,
  other: NEUTRAL.other,
};

/** Where a building's height comes from. */
export const HEIGHT_SOURCE_COLORS = { measured: CAT.blue, floors: CAT.aqua, estimated: CAT.yellow } as const;

/**
 * Electricity classes (index = class in building_electrification): 0 no data, 1 built after 2020, 2 likely
 * electrified, 3 uncertain, 4 likely unelectrified, 5 unelectrified and remote, 6 remote with no score.
 */
export function electricityColors(theme: Theme): string[] {
  return [NEUTRAL.noData(theme), NEUTRAL.none(theme), STATUS.good, STATUS.warning, STATUS.serious, STATUS.critical, STATUS.severe];
}

/** Storm surge: index = lowest advisory reaching the place (0 none, 1 = 2-3 m ... 4 = over 5 m). Lower = worse. */
export const SURGE_COLORS = ['transparent', STATUS.severe, STATUS.critical, STATUS.serious, STATUS.warning];

/** Year first seen (codes 1..8: by 2016, 2017 ... 2023); 0 = no signal. Older = dimmer on dark maps. */
export function yearColors(theme: Theme): string[] {
  return [NEUTRAL.noData(theme), NEUTRAL.none(theme), ...seqSteps(7, theme, SEQ_ORANGE)];
}

/** Travel modes (map dots, legend, simulation panel, reports). */
export const MODE_COLORS = {
  walk: '#94a3b8',
  motorcycle: CAT.magenta,
  tricycle: CAT.aqua,
  car: CAT.blue,
  puv: CAT.orange,
} as const;

/** Trip purposes: home-based work / education / other. */
export const PURPOSE_COLORS = { hbw: CAT.blue, hbe: CAT.orange, hbo: CAT.aqua } as const;

/** Land cover (WorldCover). */
export const LANDCOVER_COLORS: Record<string, string> = {
  Trees: CAT.green,
  Shrubs: CAT.aqua,
  Grass: CAT.aqua,
  Crops: CAT.yellow,
  'Built-up': NEUTRAL.other,
  Bare: CAT.orange,
  Water: CAT.blue,
  Wetland: CAT.violet,
  Mangrove: CAT.violet,
  Other: NEUTRAL.outside,
};

/** Interaction highlights on the map (not data colours). */
export const HIGHLIGHT = {
  selected: '#fde047',
  hover: '#7dd3fc',
  tripOrigin: STATUS.good,
  tripDest: STATUS.critical,
} as const;

/** Power grid: voltage tiers and facility types. */
export const POWER_COLORS = {
  ehv: CAT.red,
  hv: CAT.orange,
  subTx: CAT.aqua,
  dist: CAT.violet,
  towers: CAT.yellow,
  substations: CAT.magenta,
  plants: CAT.green,
  unknown: NEUTRAL.other,
} as const;

/** Power plants and projects by fuel (plant_source): one colour per fuel, same in the layer, legend and reports. */
export const POWER_FUEL_COLORS: Record<string, string> = {
  coal: '#4b5563',
  diesel: CAT.orange,
  gas: CAT.violet,
  biomass: CAT.green,
  solar: CAT.yellow,
  geothermal: CAT.red,
  hydro: CAT.blue,
  wind: CAT.aqua,
  battery: CAT.magenta,
};
export const POWER_FUEL_LABELS: Record<string, string> = {
  coal: 'Coal',
  diesel: 'Diesel / oil',
  gas: 'Gas',
  biomass: 'Biomass (bagasse, rice husk)',
  solar: 'Solar',
  geothermal: 'Geothermal',
  hydro: 'Hydro',
  wind: 'Wind',
  battery: 'Battery storage',
};

/** "#rrggbb" -> [r, g, b] for deck.gl. */
export function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/** Property value parts. */
export const VALUE_COLORS = { land: CAT.yellow, structure: CAT.blue } as const;

const norm = (label: string) =>
  label.toLowerCase().replace(/[–—]/g, '-').replace(/^reached by /, '').replace(/^first seen /, '').trim();

/** Colours that follow a label wherever it appears (charts in reports, the inspector and panels). */
const SEMANTIC: Record<string, string> = {
  // building classes
  residential: CAT.blue,
  commercial: CAT.orange,
  'commercial / retail': CAT.orange,
  'mixed use': CAT.magenta,
  'mixed-use': CAT.magenta,
  office: CAT.violet,
  civic: CAT.aqua,
  'civic / education': CAT.aqua,
  'civic / education / health': CAT.aqua,
  'civic / edu': CAT.aqua,
  healthcare: CAT.red,
  industrial: CAT.yellow,
  religious: CAT.green,
  'religious / leisure': CAT.green,
  unclassified: NEUTRAL.other,
  'unclassified / other': NEUTRAL.other,
  'other / unknown': NEUTRAL.other,
  classified: CAT.blue,
  // trip purposes
  work: PURPOSE_COLORS.hbw,
  'home-work': PURPOSE_COLORS.hbw,
  school: PURPOSE_COLORS.hbe,
  'home-school': PURPOSE_COLORS.hbe,
  'home-other': PURPOSE_COLORS.hbo,
  // travel modes
  walk: MODE_COLORS.walk,
  motorcycle: MODE_COLORS.motorcycle,
  tricycle: MODE_COLORS.tricycle,
  car: MODE_COLORS.car,
  'jeepney / bus': MODE_COLORS.puv,
  // land cover
  trees: LANDCOVER_COLORS.Trees,
  'tree cover': LANDCOVER_COLORS.Trees,
  shrubs: LANDCOVER_COLORS.Shrubs,
  grass: LANDCOVER_COLORS.Grass,
  crops: LANDCOVER_COLORS.Crops,
  cropland: LANDCOVER_COLORS.Crops,
  'built-up': LANDCOVER_COLORS['Built-up'],
  bare: LANDCOVER_COLORS.Bare,
  water: LANDCOVER_COLORS.Water,
  wetland: LANDCOVER_COLORS.Wetland,
  mangrove: LANDCOVER_COLORS.Mangrove,
  // property value
  land: VALUE_COLORS.land,
  structure: VALUE_COLORS.structure,
  structures: VALUE_COLORS.structure,
  // electricity
  electrified: STATUS.good,
  'likely electrified': STATUS.good,
  uncertain: STATUS.warning,
  unelectrified: STATUS.serious,
  'likely unelectrified': STATUS.serious,
  remote: STATUS.critical,
  'unelectrified, remote': STATUS.critical,
  'unelectrified, remote (1 km+)': STATUS.critical,
  'remote, no settlement score': STATUS.severe,
  'built after 2020': NEUTRAL.other,
  'no data': NEUTRAL.outside,
  // storm surge (lowest advisory that reaches)
  'surge 2-3 m': SURGE_COLORS[1],
  '2-3 m surge': SURGE_COLORS[1],
  '2-3 m': SURGE_COLORS[1],
  'surge 3-4 m': SURGE_COLORS[2],
  '3-4 m': SURGE_COLORS[2],
  'surge 4-5 m': SURGE_COLORS[3],
  '4-5 m': SURGE_COLORS[3],
  'surge over 5 m': SURGE_COLORS[4],
  'over 5 m': SURGE_COLORS[4],
  'not reached': NEUTRAL.other,
  // place location trust
  verified: STATUS.good,
  unverified: STATUS.warning,
  unrated: NEUTRAL.other,
};

/** The fixed colour for a label, or null when it has none. */
export function semanticColor(label: string): string | null {
  return SEMANTIC[norm(label)] ?? null;
}

/**
 * Colours for a list of series labels: each label's own colour where it has one, the rest take categorical
 * slots in order, skipping slots already used by a named label ("Other" is always grey).
 */
export function seriesColors(labels: string[]): string[] {
  const fixed = labels.map((l) => (norm(l) === 'other' ? NEUTRAL.other : semanticColor(l)));
  const used = new Set(fixed.filter(Boolean));
  const free = CAT_ORDER.filter((c) => !used.has(c));
  let k = 0;
  return fixed.map((c) => c ?? free[k++ % Math.max(1, free.length)] ?? NEUTRAL.other);
}

/** Road inventory: functional class (links share their parent's colour), jurisdiction, paved state. */
export const ROAD_CLASS_COLORS: Record<string, string> = {
  motorway: CAT.red,
  trunk: CAT.orange,
  primary: CAT.yellow,
  secondary: CAT.blue,
  tertiary: CAT.aqua,
  unclassified: CAT.violet,
  residential: NEUTRAL.other,
  living_street: NEUTRAL.other,
  /** Inventory only, not in the traffic simulation. */
  service: CAT.magenta,
  track: CAT.green,
};
export const roadClassColor = (hw: string | null | undefined) =>
  ROAD_CLASS_COLORS[(hw ?? '').replace(/_link$/, '')] ?? NEUTRAL.other;
export const ROAD_JURISDICTION_COLORS: Record<string, string> = {
  national: CAT.red,
  provincial: CAT.orange,
  city: CAT.blue,
  barangay: NEUTRAL.other,
  private: CAT.magenta,
};
export const ROAD_PAVED_COLORS = { paved: CAT.blue, unpaved: CAT.orange, unknown: NEUTRAL.other } as const;
/** How many of lanes / speed / surface / width come from OSM tags (0-4). A state, so STATUS colours. */
export const ROAD_CONFIDENCE_COLORS = [STATUS.critical, STATUS.serious, STATUS.warning, STATUS.good, STATUS.good];
/** Junction control types. */
export const JUNCTION_CONTROL_COLORS: Record<string, string> = {
  signal: STATUS.critical,
  roundabout: CAT.violet,
  none: NEUTRAL.other,
};
