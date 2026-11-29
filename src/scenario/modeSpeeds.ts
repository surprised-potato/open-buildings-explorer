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
