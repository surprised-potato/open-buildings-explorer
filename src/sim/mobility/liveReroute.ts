/**
 * Re-planning travellers who are already on the road, after the network changed under a running simulation
 * (a road closed, turned one-way, a turn banned) or to let a share of them find quicker ways round congestion.
 * An edge-state Dijkstra from the edge the traveller is on to its destination node, so banned turns and closed
 * roads are simply not arcs. Pure apart from its scratch maps.
 */
import { buildOutAdjacency, type OutAdjacency } from '../../utils/routeTrees';
import type { MobilityDataset } from '../../utils/mobilityTypes';

const CLOSED_SEC = 1e6;
const WALK = 0;

export class LiveRouter {
  private readonly adj: OutAdjacency;
  private readonly banned = new Set<number>();
  private readonly nE: number;

  constructor(private readonly ds: MobilityDataset) {
    this.nE = ds.nEdges;
    this.adj = buildOutAdjacency(ds.nNodes, ds.edgeSrc, ds.nEdges);
    const b = ds.turnBans;
    if (b) for (let i = 0; i + 1 < b.length; i += 2) this.banned.add(b[i] * 65536 + b[i + 1]);
  }

  /** Free-flow seconds of edge e for mode m (CLOSED_SEC or more when closed to it). */
  t0(m: number, e: number): number {
    return this.ds.edgeT0Sec[m * this.nE + e];
  }

  isBanned(a: number, b: number): boolean {
    return this.banned.has(a * 65536 + b);
  }

  /**
   * Whether the rest of a route (from the edge at `cursor`, which the traveller is already on) is blocked for
   * mode `m`: a later edge closed to it, or a banned turn (walkers ignore turn bans).
   */
  blocked(route: ArrayLike<number>, cursor: number, m: number): boolean {
    for (let k = cursor; k < route.length; k += 1) {
      const e = route[k];
      if (e >= this.nE) return true;
      if (k > cursor && !(this.t0(m, e) < CLOSED_SEC)) return true;
      if (m !== WALK && k + 1 < route.length && this.isBanned(e, route[k + 1])) return true;
    }
    return false;
  }

  /**
   * Quickest edge sequence from `fromEdge` (included) to any open edge ending at `goalNode`, for mode `m`,
   * with `weight(e)` multiplying each edge's free-flow time (congestion); null when there is none.
   */
  route(fromEdge: number, goalNode: number, m: number, weight?: (e: number) => number, maxSettled = 60000): number[] | null {
    const ds = this.ds;
    if (ds.edgeDst[fromEdge] === goalNode) return [fromEdge];
    const dist = new Map<number, number>([[fromEdge, 0]]);
    const prev = new Map<number, number>();
    const heap: Array<[number, number]> = [[0, fromEdge]];
    const push = (it: [number, number]) => {
      heap.push(it);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = (): [number, number] => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c += 1;
          if (heap[c][0] >= heap[i][0]) break;
          [heap[c], heap[i]] = [heap[i], heap[c]];
          i = c;
        }
      }
      return top;
    };
    const { offs, edges } = this.adj;
    let settled = 0;
    while (heap.length) {
      const [d, e] = pop();
      if (d > (dist.get(e) ?? Infinity)) continue;
      if (e !== fromEdge && ds.edgeDst[e] === goalNode) {
        const path = [e];
        let k = e;
        while (k !== fromEdge) {
          k = prev.get(k)!;
          path.push(k);
        }
        return path.reverse();
      }
      if (++settled > maxSettled) return null;
      const n = ds.edgeDst[e];
      for (let p = offs[n]; p < offs[n + 1]; p += 1) {
        const f = edges[p];
        const t = this.t0(m, f);
        if (!(t < CLOSED_SEC) || (m !== WALK && this.isBanned(e, f))) continue;
        // no U-turn back onto the same road unless it is the only way (dead ends are handled by the cap)
        const nd = d + Math.max(0.05, t) * (weight ? weight(f) : 1) + (ds.edgeDst[f] === ds.edgeSrc[e] ? 20 : 0);
        if (nd < (dist.get(f) ?? Infinity)) {
          dist.set(f, nd);
          prev.set(f, e);
          push([nd, f]);
        }
      }
    }
    return null;
  }
}
