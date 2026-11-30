/**
 * Session-wide simulation preferences, read by every simulation when it starts or steps. The setters that also
 * touch the running simulation live in src/utils/mobilitySim.ts.
 */

/**
 * How motorised vehicles move. 'lane': the lane-level microsimulation (src/sim/lanes: IDM car-following,
 * MOBIL lane changes, motorcycle sublanes, give-way, jeepney stops). 'queue': the earlier single-file model
 * with BPR slow-downs. Fast-forward (more than LANE_MAX_DT_SEC of simulated time per frame) always uses the
 * queue model with analytical signal delay.
 */
export type MovementModel = 'lane' | 'queue';
export const LANE_MAX_DT_SEC = 4;

let preferredMovementModel: MovementModel = 'lane';
let autoAgentCount = true;

/** Whether the agent count follows the travel model (true) or the slider (false). */
export function getAutoAgentCount(): boolean {
  return autoAgentCount;
}
export function setAutoAgentCount(on: boolean): void {
  autoAgentCount = on;
}
export function getPreferredMovementModel(): MovementModel {
  return preferredMovementModel;
}
/** Remember the model for simulations started later (see setPreferredMovementModel in utils/mobilitySim). */
export function storePreferredMovementModel(m: MovementModel): void {
  preferredMovementModel = m;
}
