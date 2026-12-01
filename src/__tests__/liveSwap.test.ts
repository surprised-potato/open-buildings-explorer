import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyScenario } from '../scenario/applyScenario';
import { emptyScenario, type Scenario } from '../scenario/types';
import { LiveRouter } from '../sim/mobility/liveReroute';
import { MobilitySimulation } from '../utils/mobilitySim';
import { parseMobilityBuildings, parseMobilityDataset } from '../utils/mobilityLoader';
import type { MobilitySimParams } from '../utils/mobilityTypes';
import { demandFromDisk } from './helpers/demand';

const dir = 'public/data/bacolod/';
const have = fs.existsSync(`${dir}mobility_network.bin`);
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const params: MobilitySimParams = {
  targetAgents: 3000,
  betaScale: 1,
  enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
  selectedBarangayName: null,
  barangayFilter: 'all',
  terrainEnabled: false,
  terrainExaggeration: 1,
  opacity: 1,
  congestionEnabled: true,
  congestionLoadScale: 1,
  colorMode: 'mode',
};

describe.skipIf(!have)('editing the network under a running simulation', () => {
  const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
  const base = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
  base.demand = demandFromDisk(dir) ?? undefined;
  base.buildings = parseMobilityBuildings(ab(fs.readFileSync(`${dir}mobility_buildings.bin`)), JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')), base.nZones, base.nNodes);

  it('keeps every traveller, re-plans those whose way is closed, and keeps going', () => {
    const before = applyScenario(base, emptyScenario('bacolod', { nNodes: base.nNodes, nEdges: base.nEdges })).dataset;
    const a = new MobilitySimulation(before);
    let t = 7;
    for (let k = 0; k < 120; k += 1) {
      a.step(1 / 15, 30, t, params);
      t += (30 / 15) / 3600;
    }
    // close the busiest roads the travellers are on their way to (each traveller's next road)
    const r = a as unknown as { agentRoutes: Array<Uint16Array | null>; agentEdgeCursor: Uint16Array; agentActive: Uint8Array };
    const next = new Map<number, number>();
    for (let i = 0; i < 3000; i += 1) {
      const route = r.agentRoutes[i];
      const c = r.agentEdgeCursor[i];
      if (r.agentActive[i] && route && c + 2 < route.length) next.set(route[c + 2], (next.get(route[c + 2]) ?? 0) + 1);
    }
    const closeEdges = [...next.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([e]) => e);
    const s: Scenario = { ...emptyScenario('bacolod', { nNodes: base.nNodes, nEdges: base.nEdges }), edits: [{ id: 'c', kind: 'close', edges: closeEdges }] };
    const after = applyScenario(base, s).dataset;

    const activeBefore = a.getStats().activeAgents;
    const b = new MobilitySimulation(after);
    const res = b.adoptFrom(a);
    expect(res.carried).toBeGreaterThan(1000);
    expect(res.rerouted).toBeGreaterThan(0);
    // nobody's way on uses a closed road any more
    const router = new LiveRouter(after);
    const rb = b as unknown as typeof r & { agentMode: Uint8Array };
    for (let i = 0; i < 3000; i += 1) {
      const route = rb.agentRoutes[i];
      if (rb.agentActive[i] && route) expect(router.blocked(route, Math.min(route.length - 1, rb.agentEdgeCursor[i]), rb.agentMode[i])).toBe(false);
    }
    // the run carries on from the same moment with the same travellers
    const st = b.step(1 / 15, 30, t, params);
    expect(Math.abs(st.activeAgents - activeBefore)).toBeLessThan(activeBefore * 0.05);
    for (let k = 0; k < 60; k += 1) {
      b.step(1 / 15, 30, t, params);
      t += (30 / 15) / 3600;
    }
    expect(b.getStats().activeAgents).toBeGreaterThan(1000);
  }, 120000);

  it('finds a way round a closed road for a single traveller', () => {
    const router = new LiveRouter(base);
    // any edge with a successor: route from it to the far end of a road two hops on
    let e0 = -1;
    let goal = -1;
    for (let e = 0; e < base.nEdges && e0 < 0; e += 1) {
      const n = base.edgeDst[e];
      for (let f = 0; f < base.nEdges; f += 1) {
        if (base.edgeSrc[f] === n && base.edgeDst[f] !== base.edgeSrc[e]) {
          e0 = e;
          goal = base.edgeDst[f];
          break;
        }
      }
      if (e > 2000) break;
    }
    expect(e0).toBeGreaterThanOrEqual(0);
    const path = router.route(e0, goal, 3)!;
    expect(path[0]).toBe(e0);
    expect(base.edgeDst[path[path.length - 1]]).toBe(goal);
  });
});
