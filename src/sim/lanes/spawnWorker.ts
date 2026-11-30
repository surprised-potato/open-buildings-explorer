import type { LanePort } from './workerRunner';

/** Start the lane-engine worker (Vite bundles laneWorker.ts as a module worker). Null where workers are unavailable. */
export function spawnLaneWorker(): LanePort | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./laneWorker.ts', import.meta.url), { type: 'module' }) as unknown as LanePort;
  } catch {
    return null;
  }
}
