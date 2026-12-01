/// <reference lib="webworker" />
/**
 * Applies scenarios off the main thread (re-routing takes about half a second on a city network). Holds
 * the base network, edge link and inventory from an `init` message; answers each `apply` with the edited
 * network. The base's travel demand stays on the main thread and is re-attached there, with the building tables.
 */
import { applyScenario } from './applyScenario';
import { parseEdgeInventoryLink, type EdgeInventoryLink, type RoadInventoryFile } from '../utils/roadInventory';
import type { MobilityDataset } from '../utils/mobilityTypes';
import type { Scenario } from './types';

export type ApplyWorkerIn =
  | { type: 'init'; base: MobilityDataset; link: { segments: number; edge_segment: Int32Array; edge_dir: Int8Array } | null; inventory: RoadInventoryFile | null }
  | { type: 'apply'; id: number; scenario: Scenario; baselineOdKm?: number[][] };

export type ApplyWorkerOut = { type: 'done'; id: number; result: ReturnType<typeof applyScenario> } | { type: 'error'; id: number; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let base: MobilityDataset | null = null;
let link: EdgeInventoryLink | null = null;
let inventory: RoadInventoryFile | null = null;

scope.onmessage = (ev: MessageEvent<ApplyWorkerIn>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    base = msg.base;
    link = msg.link ? parseEdgeInventoryLink({ segments: msg.link.segments, edge_segment: Array.from(msg.link.edge_segment), edge_dir: Array.from(msg.link.edge_dir) }) : null;
    inventory = msg.inventory;
    return;
  }
  if (!base) {
    scope.postMessage({ type: 'error', id: msg.id, message: 'not initialised' } satisfies ApplyWorkerOut);
    return;
  }
  try {
    const result = applyScenario(base, msg.scenario, { link, inventory, baselineOdKm: msg.baselineOdKm });
    // the demand and building tables are the main thread's own: send only what changed
    const ds = result.dataset;
    const out = { ...result, dataset: { ...ds, demand: undefined, buildings: ds.buildings ? ({ toHubNextEdge: ds.buildings.toHubNextEdge } as MobilityDataset['buildings']) : undefined } };
    scope.postMessage({ type: 'done', id: msg.id, result: out } satisfies ApplyWorkerOut);
  } catch (e) {
    scope.postMessage({ type: 'error', id: msg.id, message: e instanceof Error ? e.message : String(e) } satisfies ApplyWorkerOut);
  }
};
