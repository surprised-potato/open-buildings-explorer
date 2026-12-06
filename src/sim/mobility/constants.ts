/** Tuning constants and physical sizes for the mobility simulation (src/sim/mobility/*). */
import type { MobilityPurposeId, MobilityRole } from '../../utils/mobilityTypes';

/** Agent slots (buffer size). The automatic count follows the travel model up to this cap. */
export const MAX_AGENTS = 60000;
/** Floor for the automatic agent count (small towns at night still show some traffic). */
export const AUTO_MIN_AGENTS = 150;
/** Trip time over free-flow time assumed when sizing the swarm (moderate peak delay). */
export const AUTO_DELAY_ALLOWANCE = 1.2;
/** Time constant (simulated seconds) of the automatic swarm size's glide toward the travel model's count. */
export const AUTO_TARGET_TAU_SEC = 600;
export const INVALID_EDGE = 0xffff;
export const ROLE_INDEX: Record<MobilityRole, number> = { home: 0, work: 1, school: 2, other: 3 };
export const ROLES: readonly MobilityRole[] = ['home', 'work', 'school', 'other'] as const;
export const K_ALTERNATIVES = 8;
/** Trips inside one barangay favour nearby buildings: exp(-d / this) (sitio-scale decay). */
export const INTRAZONAL_DECAY_KM = 0.8;
/** Travel-model purposes -> the simulation's three purpose labels (hbw, hbe, hbo). */
export const MODEL_PURPOSE_TO_SIM: Record<string, number> = { hbw: 0, hbe_basic: 1, hbe_tertiary: 1, hbe: 1, hbo: 2, nhb: 2 };
export const CONGESTION_EVERY_N_STEPS = 3;
/**
 * Every zone's route trees (all variants) are re-solved on live congested times once per this many simulated
 * seconds, one tree at a time. Paced by simulated time, so a run in long steps (the Compare run, fast-forward)
 * re-routes as often as the live view.
 */
export const ROUTE_TREE_CYCLE_SEC = 300;
/** At most this many trees are re-solved in one step (each is a Dijkstra over the whole network). */
export const MAX_TREES_PER_STEP = 4;
/**
 * Each destination keeps this many route trees, solved on differently perturbed edge costs, and a
 * trip picks one at random. Near-equal corridors (e.g. Burgos vs C.L. Montelibano) then share
 * traffic instead of the marginally cheaper one taking all of it.
 */
export const ROUTE_VARIANTS = 3;
/** Std-dev of the log-normal per-edge cost perturbation (about +/-25 %). */
export const ROUTE_NOISE_SIGMA = 0.25;
/** Car edge times at or above this (s) are banned edges and never traversed. */
export const BANNED_EDGE_SEC = 1e6;


export const PURPOSE_IDS: readonly MobilityPurposeId[] = ['hbw', 'hbe', 'hbo'] as const;
export const CONGESTION_SMOOTH_TAU_SEC = 4.0;
export const BPR_ALPHA = 0.15;
export const MAX_BPR_MULT = 8.0;
/** Right-hand carriageway offset (Philippines RHT) so opposing directions separate cleanly. */
export const CARRIAGEWAY_OFFSET_M = 2.0;
/** Pedestrian sidewalk offset used when an edge has no width data. */
export const SIDEWALK_OFFSET_M = 4.2;
/** Distance from the kerb to the walkers' line on the footway. */
export const SIDEWALK_MARGIN_M = 1.5;
/** Walkers never get closer to the road's line than this. */
export const SIDEWALK_MIN_OFFSET_M = 2.5;
/** Stop-line setback from junction center node before the first queued vehicle. */
export const STOP_LINE_SETBACK_M = 5.0;
/** Physical vehicle capsule lengths (m) by mode: walk, motorcycle, tricycle, car, puv. */
export const MODE_LENGTH_M: readonly number[] = [0.65, 1.5, 2.0, 3.0, 5.0];
/** Physical vehicle capsule widths (m) by mode. */
export const MODE_WIDTH_M: readonly number[] = [0.65, 0.9, 1.3, 1.7, 2.1];
/** Height of particles above the ground surface (just enough to avoid flickering into the terrain). */
export const PARTICLE_LIFT_M = 1.0;
/** Minimum bumper-to-bumper clearance (m) between vehicles on the same lane. */
export const MIN_BUMPER_GAP_M = 1.8;
/** Distance (m) from an unsignalized node within which a major-road vehicle claims right-of-way. */
export const MAJOR_APPROACH_ZONE_M = 14.0;
/** Maximum seconds a minor-road vehicle waits before asserting a gap at an unsignalized junction. */
export const MINOR_YIELD_PATIENCE_SEC = 6.0;
/** Minimum box-clearance headway (s) between crossing vehicles at an unsignalized junction. */
export const UNSIGNALIZED_BOX_HEADWAY_SEC = 1.0;
/** Maximum seconds a vehicle waits on downstream spillback before anti-gridlock creep release. */
export const DEADLOCK_RELEASE_SEC = 12.0;
/** Height of route / congestion lines above the ground surface. */
export const PATH_LIFT_M = 0.8;
export const CONCURRENT_CITY_PEOPLE_PEAK = 32000;
/** Tunable congestion calibration (edge storage multiplier on capacity*t0/3600). */
export const CONGESTION_TUNING = { critScale: 3.0 };

export const MODE_BASE_RADIUS: readonly number[] = [
  1.9, // walk (compact sidewalk dot)
  2.5, // motorcycle
  2.6, // tricycle
  3.0, // car
  4.2, // puv (15-20 passenger jeepney)
];

export const DEFAULT_MODE_PHYSICS: ReadonlyArray<{
  occMin: number;
  occMax: number;
  pcu: number;
  congests: boolean;
  laneFilter: number;
}> = [
  { occMin: 1, occMax: 1, pcu: 0.0, congests: false, laneFilter: 0.0 }, // walk
  { occMin: 1, occMax: 2, pcu: 0.4, congests: true, laneFilter: 0.65 }, // motorcycle
  { occMin: 1, occMax: 4, pcu: 0.6, congests: true, laneFilter: 1.0 }, // tricycle
  { occMin: 1, occMax: 3, pcu: 1.0, congests: true, laneFilter: 1.0 }, // car
  { occMin: 15, occMax: 20, pcu: 2.0, congests: true, laneFilter: 1.0 }, // puv
];

export interface TripTally {
  out: Uint32Array;
  in: Uint32Array;
  outScaled: Float32Array;
  inScaled: Float32Array;
  /** Simulated seconds covered by the tally. */
  simSec: number;
}
