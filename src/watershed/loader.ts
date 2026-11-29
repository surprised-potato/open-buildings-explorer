import type {
  DamGridMeta,
  MaragandangCaseStudy,
  ReachGraph,
  WatershedCandidates,
  WatershedGrids,
} from './types';

let graphPromise: Promise<ReachGraph | null> | null = null;
let candPromise: Promise<WatershedCandidates | null> | null = null;
let gridsPromise: Promise<WatershedGrids | null> | null = null;
let caseStudyPromise: Promise<MaragandangCaseStudy | null> | null = null;

export function loadMaragandangCaseStudy(baseUrl: string): Promise<MaragandangCaseStudy | null> {
  if (!caseStudyPromise) {
    caseStudyPromise = fetch(`${baseUrl}data/_region/watershed/maragandang_survey.json`)
      .then((res) => (res.ok ? (res.json() as Promise<MaragandangCaseStudy>) : null))
      .catch(() => null);
  }
  return caseStudyPromise;
}

export function loadReachGraph(baseUrl: string): Promise<ReachGraph | null> {
  if (!graphPromise) {
    graphPromise = fetch(`${baseUrl}data/_region/watershed/reach_graph.json`)
      .then((res) => (res.ok ? (res.json() as Promise<ReachGraph>) : null))
      .catch(() => null);
  }
  return graphPromise;
}

export function loadWaterCandidates(baseUrl: string): Promise<WatershedCandidates | null> {
  if (!candPromise) {
    candPromise = fetch(`${baseUrl}data/_region/watershed/candidates.json`)
      .then((res) => (res.ok ? (res.json() as Promise<WatershedCandidates>) : null))
      .catch(() => null);
  }
  return candPromise;
}

async function fetchInt16Bin(url: string, expectedCount: number): Promise<Int16Array | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength < expectedCount * 2) return null;
  const view = new DataView(buf);
  const out = new Int16Array(expectedCount);
  for (let i = 0; i < expectedCount; i += 1) {
    out[i] = view.getInt16(i * 2, true);
  }
  return out;
}

export function loadWatershedGrids(baseUrl: string): Promise<WatershedGrids | null> {
  if (!gridsPromise) {
    gridsPromise = (async () => {
      try {
        const metaRes = await fetch(`${baseUrl}data/_region/watershed/grid_meta.json`);
        if (!metaRes.ok) return null;
        const meta = (await metaRes.json()) as DamGridMeta;
        const count = meta.width * meta.height;
        const [fabdem, gedtm30] = await Promise.all([
          fetchInt16Bin(`${baseUrl}${meta.fabdem_file}`, count),
          fetchInt16Bin(`${baseUrl}${meta.gedtm30_file}`, count),
        ]);
        if (!fabdem || !gedtm30) return null;
        return { meta, fabdem, gedtm30 };
      } catch {
        return null;
      }
    })();
  }
  return gridsPromise;
}
