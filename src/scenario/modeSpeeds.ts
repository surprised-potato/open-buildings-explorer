/**
 * Per-mode free-flow times from a road's speed, ported from the simulation's own rules so edited and new
 * roads behave like the exported network:
 *  - vendor/trafficsim/server/economy.py build_mode_arrays (Bacolod's calibrated mode_cfg): each mode drives
 *    at min(road speed x factor, cap); walking is a fixed 4.5 km/h; tricycles are banned where the road's
 *    car speed is over 55 km/h.
 *  - scripts/export_trafficsim_network.py apply_signal_delay: +20 s on motorised modes for edges that end
 *    at a signalised node.
 *  - vendor/trafficsim/osm_import.py: capacity per lane by class, default speed by class.
 * Mode order matches mobility_network.bin: walk, motorcycle, tricycle, car, puv.
 */

export const MODE_BLOCKS = ['walk', 'motorcycle', 'tricycle', 'car', 'puv'] as const;
export const N_MODES = MODE_BLOCKS.length;
/** Time written for a closed (mode, edge); above every "banned" threshold in the sim and exporter. */
export const CLOSED_T0_SEC = 1e7;
/** The sim treats an edge time at or above this as impassable. */
export const BANNED_EDGE_SEC = 1e6;
export const SIGNAL_DELAY_SEC = 20;
export const SIGNAL_SNAP_M = 25;
/** Average extra delay (s) a motorised vehicle loses at a sign-controlled approach, for routing and the legacy sim. */
export const STOP_DELAY_SEC = 6;
export const YIELD_DELAY_SEC = 2;

interface ModeRule {
  fixedKmh?: number;
  factor?: number;
  capKmh?: number;
  banAboveKmh?: number;
}

/** Bacolod's calibrated mode_cfg (vendor/trafficsim/states/bacolod/state.json). */
export const MODE_RULES: Record<(typeof MODE_BLOCKS)[number], ModeRule> = {
  walk: { fixedKmh: 4.5 },
  motorcycle: { factor: 0.9, capKmh: 60 },
  tricycle: { factor: 0.5, capKmh: 25, banAboveKmh: 55 },
  car: { factor: 0.95, capKmh: 80 },
  puv: { factor: 0.6, capKmh: 40 },
};

export const LANE_CAPACITY: Record<string, number> = {
  motorway: 2000,
  trunk: 1800,
  primary: 1600,
  secondary: 1200,
  tertiary: 1000,
  motorway_link: 1500,
  trunk_link: 1400,
};
export const DEFAULT_LANE_CAPACITY = 800;
export const DEFAULT_SPEED: Record<string, number> = {
  motorway: 100,
  trunk: 80,
  primary: 60,
  secondary: 50,
  tertiary: 40,
  unclassified: 40,
  residential: 30,
  living_street: 15,
  motorway_link: 60,
  trunk_link: 50,
  primary_link: 40,
  secondary_link: 40,
  tertiary_link: 30,
};

export const laneCapacity = (roadClass: string) => LANE_CAPACITY[roadClass] ?? DEFAULT_LANE_CAPACITY;

/** Side-friction classes (MKJI 1997 / PKJI 2014), same order as scripts/lanes.py FRICTION. */
export const FRICTION = ['VL', 'L', 'M', 'H', 'VH'] as const;
const interp = (t: Array<[number, number]>, x: number) => {
  if (x <= t[0][0]) return Math.max(0.35, t[0][1] + ((x - t[0][0]) * (t[1][1] - t[0][1])) / (t[1][0] - t[0][0]));
  for (let i = 1; i < t.length; i += 1) if (x <= t[i][0]) return t[i - 1][1] + ((x - t[i - 1][0]) * (t[i][1] - t[i - 1][1])) / (t[i][0] - t[i - 1][0]);
  return t[t.length - 1][1];
};
const FCW_URBAN_LANE: Array<[number, number]> = [[3.0, 0.92], [3.25, 0.96], [3.5, 1.0], [3.75, 1.04], [4.0, 1.08]];
const FCW_URBAN_2UD: Array<[number, number]> = [[5, 0.56], [6, 0.87], [7, 1.0], [8, 1.14], [9, 1.25], [10, 1.29], [11, 1.34]];
const FCSF_URBAN: Record<'2UD' | '4UD' | 'D', number[]> = {
  '2UD': [0.95, 0.91, 0.86, 0.78, 0.68],
  '4UD': [0.95, 0.93, 0.89, 0.82, 0.73],
  D: [0.96, 0.94, 0.92, 0.86, 0.8],
};
export const LANE_WIDTH_M: Record<string, number> = { motorway: 3.5, trunk: 3.35, primary: 3.35, secondary: 3.25, tertiary: 3.0 };
export const citySizeFactor = (pop: number) => (pop < 1e5 ? 0.86 : pop < 5e5 ? 0.9 : pop < 1e6 ? 0.94 : pop < 3e6 ? 1.0 : 1.04);

/**
 * Capacity of one direction (pcu/h) of an urban road, as scripts/lanes.py capacity(): MKJI 1997 / PKJI 2014
 * C0 x width factor x side friction x city size. 2/2 undivided roads share 2,900 pcu/h between directions.
 */
export function pkjiCapacity(opts: {
  roadClass: string;
  lanesPerDir: number;
  twoWay: boolean;
  laneWidthM?: number;
  divided?: boolean;
  friction?: (typeof FRICTION)[number];
  cityPop?: number;
}): number {
  const n = Math.max(1, Math.round(opts.lanesPerDir));
  const w = opts.laneWidthM ?? LANE_WIDTH_M[opts.roadClass.replace(/_link$/, '')] ?? 2.8;
  const k = Math.max(0, FRICTION.indexOf(opts.friction ?? 'L'));
  const fcs = citySizeFactor(opts.cityPop ?? 6e5);
  const type = !opts.twoWay || opts.divided ? 'D' : n === 1 ? '2UD' : '4UD';
  if (type === '2UD') return (2900 * interp(FCW_URBAN_2UD, 2 * w) * FCSF_URBAN['2UD'][k] * fcs) / 2;
  return (type === 'D' ? 1650 : 1500) * n * interp(FCW_URBAN_LANE, w) * FCSF_URBAN[type][k] * fcs;
}

/**
 * Free-flow seconds per mode for an edge of `lenKm` on a road whose car-equivalent speed is `roadKmh`
 * (the OSM maxspeed or class default). `signalAtEnd` adds the fixed signal delay to motorised modes.
 */
export function modeT0Sec(lenKm: number, roadKmh: number, signalAtEnd = false): number[] {
  return MODE_BLOCKS.map((m, i) => {
    const r = MODE_RULES[m];
    if (r.banAboveKmh !== undefined && roadKmh > r.banAboveKmh) return CLOSED_T0_SEC;
    const v = r.fixedKmh ?? Math.min(roadKmh * (r.factor ?? 1), r.capKmh ?? Infinity);
    const sec = (lenKm / Math.max(v, 0.5)) * 3600;
    return i >= 1 && signalAtEnd ? sec + SIGNAL_DELAY_SEC : sec;
  });
}
