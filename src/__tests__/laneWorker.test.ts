import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNAL_GREEN, SIGNAL_RED } from '../utils/junctionSignals';
import { LaneEngine } from '../sim/lanes/engine';
import { LaneNetwork, type LaneNetworkInput } from '../sim/lanes/network';
import { WorkerLaneRunner, createLaneWorkerHandler, type LanePort, type LaneSnapshot, type LaneWorkerMessage } from '../sim/lanes/workerRunner';

/** An in-thread stand-in for the Web Worker: the real message handler, answering at once. */
class FakeWorker implements LanePort {
  onmessage: ((ev: { data: LaneSnapshot }) => void) | null = null;
  terminated = false;
  posted = 0;
  private readonly handle = createLaneWorkerHandler((msg) => this.onmessage?.({ data: structuredClone(msg) }));
  constructor(..._args: unknown[]) {}
  postMessage(msg: LaneWorkerMessage): void {
    this.posted += 1;
    this.handle(structuredClone(msg));
  }
  terminate(): void {
    this.terminated = true;
  }
}

const input: LaneNetworkInput = {
  nNodes: 3,
  edgeSrc: [0, 1],
  edgeDst: [1, 2],
  lenM: [300, 600],
  lanes: [1, 1],
  laneWidthM: [3.2, 3.2],
  headStart: [0, 0],
  headEnd: [0, 0],
};
const PCU = [0, 0.4, 1, 1, 1.5];

describe('lane engine in a Web Worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reproduces the in-thread engine, one frame behind', () => {
    const v0 = new Float32Array(10).fill(13.9);
    const local = new LaneEngine(new LaneNetwork(input), 40, v0, PCU, 3);
    const port = new FakeWorker();
    const remote = new WorkerLaneRunner(port, input, 40, v0, PCU, 3);
    for (let k = 0; k < 10; k += 1) {
      local.place(k, 3, [0, 1], 0, 290 - k * 7, 0);
      remote.place(k, 3, [0, 1], 0, 290 - k * 7, 0);
    }
    const sig = { enabled: true, state: new Uint8Array(2).fill(SIGNAL_RED), junction: Int32Array.from([0, -1]) };
    const localS: number[][] = [];
    const remoteS: number[][] = [];
    for (let f = 0; f < 60; f += 1) {
      if (f === 20) sig.state[0] = SIGNAL_GREEN;
      local.advance(0.5, 10, sig);
      localS.push(Array.from(local.s.slice(0, 10)));
      remote.advance(0.5, 10, sig);
      remoteS.push(Array.from(remote.s.slice(0, 10)));
    }
    // remote frame f shows the worker's step f-1, which ran with frame f-1's signal state
    for (let f = 1; f < 60; f += 1) {
      for (let k = 0; k < 10; k += 1) {
        if (remote.edgeOf(k) < 0) continue;
        expect(remoteS[f][k]).toBeCloseTo(localS[f - 1][k], 4);
      }
    }
    expect(port.posted).toBe(61); // init + one step per frame
  });

  it('a slot placed again before the snapshot arrives keeps its new trip', () => {
    const v0 = new Float32Array(10).fill(13.9);
    let pending: LaneSnapshot | null = null;
    const handle = createLaneWorkerHandler((msg) => (pending = msg));
    const port: LanePort = {
      onmessage: null,
      postMessage: (msg) => handle(structuredClone(msg)),
      terminate: () => {},
    };
    const runner = new WorkerLaneRunner(port, input, 4, v0, PCU, 1);
    runner.place(0, 3, [0, 1], 0, 100, 10);
    runner.advance(1, 1, null); // posts step 1 (the worker answers into `pending`)
    runner.place(0, 3, [1], 0, 5, 0); // a new trip before step 1's snapshot is delivered
    port.onmessage?.({ data: pending! });
    pending = null;
    runner.advance(1, 1, null); // applies step 1: must not overwrite slot 0
    expect(runner.active[0]).toBe(0);
    port.onmessage?.({ data: pending! });
    runner.advance(1, 1, null); // applies step 2, which includes the new placement
    expect(runner.active[0]).toBe(1);
    expect(runner.edgeOf(0)).toBe(1);
    expect(runner.s[0]).toBeLessThan(30);
  });

  it.skipIf(!existsSync('public/data/bacolod/demand_od.bin'))('the live simulation runs Bacolod through the worker', async () => {
    const created: FakeWorker[] = [];
    vi.stubGlobal(
      'Worker',
      class extends FakeWorker {
        constructor(...a: unknown[]) {
          super(...a);
          created.push(this);
        }
      },
    );
    const fs = await import('node:fs');
    const { parseMobilityBuildings, parseMobilityDataset } = await import('../utils/mobilityLoader');
    const { MobilitySimulation, setActiveSimulation, setAutoAgentCount } = await import('../utils/mobilitySim');
    setAutoAgentCount(false);
    const { demandFromDisk } = await import('./helpers/demand');
    const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    const dir = 'public/data/bacolod/';
    const ds = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8')));
    ds.demand = demandFromDisk(dir) ?? undefined;
    ds.buildings = parseMobilityBuildings(
      ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
      JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
      ds.nZones,
      ds.nNodes,
    );
    const sim = new MobilitySimulation(ds, 5);
    setActiveSimulation(sim);
    sim.setMovementModel('lane');
    const params = {
      targetAgents: 3000, betaScale: 1, selectedBarangayName: null, barangayFilter: 'all' as const,
      terrainEnabled: false, terrainExaggeration: 1, opacity: 1, congestionEnabled: true, congestionLoadScale: 1,
      colorMode: 'speed' as const, enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
    };
    let spawned = 0;
    let h = 7.5;
    for (let f = 0; f < 300; f += 1) {
      spawned += sim.step(1 / 30, 15, h, params).spawnsPerStep;
      h += 0.5 / 3600;
    }
    expect(sim.isLaneInWorker()).toBe(true);
    expect(created.length).toBe(1);
    const eng = sim.getLaneEngine()!;
    let moving = 0;
    let road = 0;
    for (let i = 0; i < 3000; i += 1) {
      if (eng.edgeOf(i) < 0) continue;
      road += 1;
      if (eng.v[i] > 1) moving += 1;
    }
    expect(road).toBeGreaterThan(1500);
    expect(moving / road).toBeGreaterThan(0.5);
    expect(spawned).toBeGreaterThan(50);
    // a new active simulation shuts the old one's worker down
    setActiveSimulation(null);
    setAutoAgentCount(true);
    expect(created[0].terminated).toBe(true);
  }, 120000);
});
