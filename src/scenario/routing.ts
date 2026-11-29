/**
 * Rebuild everything in a MobilityDataset that depends on the network's travel times: the per-zone hub
 * trees (fromHubPrevEdge, buildings.toHubNextEdge), access spurs, and hub-to-hub skims. Same method as
 * export_trafficsim_network.build_zones_and_trees / compute_zone_skims, run in the browser with TreeSolver.
 *
 * Baseline and scenario must both go through this function before being compared, so that tie-breaking
 * between equal-cost paths is the same on both sides.
 */
import { NO_EDGE, TreeSolver, buildOutAdjacency } from '../utils/routeTrees';
import type { MobilityDataset, MobilitySkims, MobilityZoneMeta } from '../utils/mobilityTypes';
import { BANNED_EDGE_SEC } from './modeSpeeds';

/** Routing profiles (mobility_zones.json routing_profiles) -> mode block of edgeT0Sec. */
export const PROFILE_MODE_BLOCK = [3, 2, 0] as const; // motorized = car, tricycle, walk
const M_PER_DEG = 111_320;

export interface RoutingResult {
  fromHubPrevEdge: Uint16Array;
  toHubNextEdge: Uint16Array;
  zones: MobilityZoneMeta[];
  skims: MobilitySkims;
  /** Zones whose hub was moved because the old hub lost its connections. */
  movedHubs: Array<{ zone: number; from: number; to: number }>;
}

function inAdjacency(nNodes: number, edgeDst: ArrayLike<number>, nEdges: number) {
  return buildOutAdjacency(nNodes, edgeDst, nEdges);
}

function reachCount(prev: Uint16Array, off: number, nNodes: number): number {
  let n = 1;
  for (let i = 0; i < nNodes; i += 1) if (prev[off + i] !== NO_EDGE) n += 1;
  return n;
}

export function rebuildRouting(ds: MobilityDataset): RoutingResult {
  const { nNodes, nEdges, edgeSrc, edgeDst, edgeT0Sec, edgeLenKm } = ds;
  const zonesIn = ds.meta.zones;
  const nZones = zonesIn.length;
  const fromHub = new Uint16Array(3 * nZones * nNodes).fill(NO_EDGE);
  const toHub = new Uint16Array(3 * nZones * nNodes).fill(NO_EDGE);
  const fwd = new TreeSolver(nNodes, nEdges, buildOutAdjacency(nNodes, edgeSrc, nEdges), edgeDst);
  const rev = new TreeSolver(nNodes, nEdges, inAdjacency(nNodes, edgeDst, nEdges), edgeSrc);
  const weights = PROFILE_MODE_BLOCK.map((b) => edgeT0Sec.subarray(b * nEdges, (b + 1) * nEdges));

  // Hubs: keep the exported hub unless it no longer reaches most of the network (its roads were closed).
  const scratch = new Uint16Array(nNodes);
  const hubs = zonesIn.map((z) => z.hub_node);
  const reach = hubs.map((h) => {
    fwd.solve(h, weights[0], BANNED_EDGE_SEC, scratch, 0);
    const a = reachCount(scratch, 0, nNodes);
    rev.solve(h, weights[0], BANNED_EDGE_SEC, scratch, 0);
    return Math.min(a, reachCount(scratch, 0, nNodes));
  });
  const best = Math.max(...reach, 1);
  const movedHubs: RoutingResult['movedHubs'] = [];
  const kx = M_PER_DEG * Math.cos(((ds.nodeLat[0] ?? 10.67) * Math.PI) / 180);
  for (let z = 0; z < nZones; z += 1) {
    if (reach[z] >= 0.5 * best) continue;
    const h = hubs[z];
    const order = Array.from({ length: nNodes }, (_, i) => i)
      .sort(
        (a, b) =>
          Math.hypot((ds.nodeLon[a] - ds.nodeLon[h]) * kx, (ds.nodeLat[a] - ds.nodeLat[h]) * M_PER_DEG) -
          Math.hypot((ds.nodeLon[b] - ds.nodeLon[h]) * kx, (ds.nodeLat[b] - ds.nodeLat[h]) * M_PER_DEG)
      )
      .slice(1, 60);
    for (const cand of order) {
      fwd.solve(cand, weights[0], BANNED_EDGE_SEC, scratch, 0);
      if (reachCount(scratch, 0, nNodes) < 0.9 * best) continue;
      rev.solve(cand, weights[0], BANNED_EDGE_SEC, scratch, 0);
      if (reachCount(scratch, 0, nNodes) < 0.9 * best) continue;
      movedHubs.push({ zone: z, from: h, to: cand });
      hubs[z] = cand;
      break;
    }
  }

  for (let z = 0; z < nZones; z += 1) {
    for (let p = 0; p < 3; p += 1) {
      const off = (p * nZones + z) * nNodes;
      fwd.solve(hubs[z], weights[p], BANNED_EDGE_SEC, fromHub, off);
      rev.solve(hubs[z], weights[p], BANNED_EDGE_SEC, toHub, off);
    }
  }

  const zones: MobilityZoneMeta[] = zonesIn.map((z, zi) => {
    const hub = hubs[zi];
    const spurs: Record<string, [number[], number[], number[]]> = {};
    const access = new Set<number>();
    for (const list of Object.values(z.access_nodes)) for (const [n] of list) access.add(n);
    for (const n of access) {
      spurs[String(n)] = [0, 1, 2].map((p) => {
        const off = (p * nZones + zi) * nNodes;
        const out: number[] = [];
        const seen = new Set([n]);
        let cur = n;
        while (cur !== hub) {
          const e = toHub[off + cur];
          if (e === NO_EDGE) break;
          out.push(e);
          cur = edgeDst[e];
          if (seen.has(cur)) break;
          seen.add(cur);
        }
        return out;
      }) as [number[], number[], number[]];
    }
    return { ...z, hub_node: hub, access_spurs: spurs };
  });

  // Hub-to-hub skims along the from-hub trees.
  const carT0 = weights[0];
  const od_km: number[][] = [];
  const od_min: number[][] = [];
  const od_walk_km: number[][] = [];
  const trace = (p: number, from: number, toNode: number): [number, number] | null => {
    const off = (p * nZones + from) * nNodes;
    let km = 0;
    let sec = 0;
    let cur = toNode;
    let guard = 0;
    while (cur !== hubs[from]) {
      const e = fromHub[off + cur];
      if (e === NO_EDGE || guard > nNodes) return null;
      km += edgeLenKm[e];
      sec += carT0[e];
      cur = edgeSrc[e];
      guard += 1;
    }
    return [km, sec];
  };
  for (let i = 0; i < nZones; i += 1) {
    od_km.push(new Array<number>(nZones).fill(-1));
    od_min.push(new Array<number>(nZones).fill(-1));
    od_walk_km.push(new Array<number>(nZones).fill(-1));
    for (let j = 0; j < nZones; j += 1) {
      if (i === j) {
        od_km[i][j] = od_min[i][j] = od_walk_km[i][j] = 0;
        continue;
      }
      const m = trace(0, i, hubs[j]);
      if (m) {
        od_km[i][j] = Math.round(m[0] * 1000) / 1000;
        od_min[i][j] = Math.round((m[1] / 60) * 100) / 100;
      }
      const w = trace(2, i, hubs[j]);
      if (w) od_walk_km[i][j] = Math.round(w[0] * 1000) / 1000;
    }
  }
  for (let i = 0; i < nZones; i += 1) {
    const cands = od_km[i].filter((v, j) => j !== i && v > 0);
    zones[i].nn_km = cands.length ? Math.round(Math.min(...cands) * 1000) / 1000 : 1;
  }
  return { fromHubPrevEdge: fromHub, toHubNextEdge: toHub, zones, skims: { od_km, od_min, od_walk_km }, movedHubs };
}
