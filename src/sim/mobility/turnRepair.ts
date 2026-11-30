/**
 * Route repair around banned turns. The hub trees are node-based, so they cannot express "no left turn from
 * edge a into edge b". A route built from them is checked edge pair by edge pair; where it crosses a banned
 * turn, the stretch from the last good edge to the route's final edge is re-planned by a Dijkstra whose state
 * is the edge (so a banned transition is simply not an arc). Rare in practice: only routes through a banned
 * junction are touched.
 */
import { buildOutAdjacency, type OutAdjacency } from '../../utils/routeTrees';

const BANNED_SEC = 1e6;
const MAX_ROUNDS = 4;

export class TurnRepairer {
  private readonly banned = new Set<number>();
  private readonly adj: OutAdjacency;

  constructor(
    nEdges: number,
    edgeSrc: ArrayLike<number>,
    private readonly edgeDst: ArrayLike<number>,
    nNodes: number,
    bans: ArrayLike<number>
  ) {
    for (let i = 0; i + 1 < bans.length; i += 2) this.banned.add(bans[i] * 65536 + bans[i + 1]);
    this.adj = buildOutAdjacency(nNodes, edgeSrc, nEdges);
  }

  get active(): boolean {
    return this.banned.size > 0;
  }

  isBanned(a: number, b: number): boolean {
    return this.banned.has(a * 65536 + b);
  }

  private firstViolation(route: ArrayLike<number>): number {
    for (let i = 0; i + 1 < route.length; i += 1) if (this.banned.has(route[i] * 65536 + route[i + 1])) return i;
    return -1;
  }

  /**
   * The route with every banned turn avoided, or null when no legal route reaches the same last edge.
   * `times` is the mode's free-flow seconds per edge (a block of edgeT0Sec).
   */
  repair(route: Uint16Array, times: ArrayLike<number>): Uint16Array | null {
    let cur: ArrayLike<number> = route;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const v = this.firstViolation(cur);
      if (v < 0) return Uint16Array.from(cur);
      const goal = cur[cur.length - 1];
      const path = this.shortest(cur[v], goal, times);
      if (!path) return null;
      const out: number[] = [];
      for (let i = 0; i < v; i += 1) out.push(cur[i]);
      for (const e of path) out.push(e);
      cur = out;
    }
    return this.firstViolation(cur) < 0 ? Uint16Array.from(cur) : null;
  }

  /** Edge sequence from `from` to `to` (both included) obeying the bans, or null. */
  private shortest(from: number, to: number, times: ArrayLike<number>): number[] | null {
    if (from === to) return [from];
    const dist = new Map<number, number>([[from, 0]]);
    const prev = new Map<number, number>();
    // binary heap of [cost, edge]
    const heap: Array<[number, number]> = [[0, from]];
    const push = (item: [number, number]) => {
      heap.push(item);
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
      if (e === to) {
        const path = [e];
        let k = e;
        while (k !== from) {
          k = prev.get(k)!;
          path.push(k);
        }
        return path.reverse();
      }
      if (++settled > 200000) return null;
      const n = this.edgeDst[e];
      for (let p = offs[n]; p < offs[n + 1]; p += 1) {
        const f = edges[p];
        const t = times[f];
        if (!(t < BANNED_SEC) || this.banned.has(e * 65536 + f)) continue;
        const nd = d + Math.max(0.05, t);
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
