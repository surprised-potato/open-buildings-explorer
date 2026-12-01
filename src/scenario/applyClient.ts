/**
 * Apply a scenario in a Web Worker (see applyWorker.ts), so re-routing does not freeze the map or the running
 * simulation. Falls back to applying in this thread where workers are unavailable (tests) or fail.
 */
import { applyScenario, type ScenarioContext, type ScenarioResult } from './applyScenario';
import type { MobilityDataset } from '../utils/mobilityTypes';
import type { Scenario } from './types';
import type { ApplyWorkerIn, ApplyWorkerOut } from './applyWorker';

let worker: Worker | null = null;
let workerFor: MobilityDataset | null = null;
let broken = false;
let seq = 0;
const waiting = new Map<number, { resolve: (r: ScenarioResult) => void; reject: (e: Error) => void }>();

function ensureWorker(base: MobilityDataset, ctx: ScenarioContext): Worker | null {
  if (broken || typeof Worker === 'undefined') return null;
  if (worker && workerFor === base) return worker;
  try {
    worker?.terminate();
    worker = new Worker(new URL('./applyWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<ApplyWorkerOut>) => {
      const m = ev.data;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.type === 'done') w.resolve(m.result);
      else w.reject(new Error(m.message));
    };
    worker.onerror = () => {
      broken = true;
      for (const w of waiting.values()) w.reject(new Error('scenario worker failed'));
      waiting.clear();
    };
    // the building tables go along once: re-routing rebuilds their access trees
    const lite: MobilityDataset = { ...base, demand: undefined };
    const link = ctx.link ? { segments: ctx.link.segments, edge_segment: ctx.link.edgeSegment, edge_dir: ctx.link.edgeDir } : null;
    worker.postMessage({ type: 'init', base: lite, link, inventory: ctx.inventory ?? null } satisfies ApplyWorkerIn);
    workerFor = base;
    return worker;
  } catch {
    broken = true;
    return null;
  }
}

/** The edited network, built in the worker when possible. */
export async function applyScenarioAsync(base: MobilityDataset, scenario: Scenario, ctx: ScenarioContext = {}): Promise<ScenarioResult> {
  const w = ensureWorker(base, ctx);
  if (!w) return applyScenario(base, scenario, ctx);
  const id = ++seq;
  try {
    const result = await new Promise<ScenarioResult>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      w.postMessage({ type: 'apply', id, scenario, baselineOdKm: ctx.baselineOdKm } satisfies ApplyWorkerIn);
    });
    // re-attach the base's demand and building tables (with the edited network's access trees)
    const ds = result.dataset;
    ds.demand = base.demand;
    ds.buildings = base.buildings ? { ...base.buildings, toHubNextEdge: ds.buildings?.toHubNextEdge ?? base.buildings.toHubNextEdge } : undefined;
    return result;
  } catch {
    return applyScenario(base, scenario, ctx);
  }
}
