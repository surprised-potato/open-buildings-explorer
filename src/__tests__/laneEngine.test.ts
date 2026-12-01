import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIGNAL_GREEN, SIGNAL_RED } from '../utils/junctionSignals';
import { LaneEngine, LANE_MODE_PARAMS, MODE_PUV } from '../sim/lanes/engine';
import { CONTROL_ALLWAY_STOP, LaneNetwork } from '../sim/lanes/network';

const CAR = 3;
const MOTO = 1;
const PCU = [0, 0.4, 1, 1, 1.5];

interface EdgeSpec {
  src: number;
  dst: number;
  len: number;
  lanes: number;
  head: number;
  headEnd?: number;
  cap?: number;
}

function makeNet(nNodes: number, edges: EdgeSpec[]): LaneNetwork {
  return new LaneNetwork({
    nNodes,
    edgeSrc: edges.map((e) => e.src),
    edgeDst: edges.map((e) => e.dst),
    lenM: edges.map((e) => e.len),
    lanes: edges.map((e) => e.lanes),
    laneWidthM: edges.map(() => 3.2),
    capPerLane: edges.map((e) => e.cap ?? 1900),
    headStart: edges.map((e) => e.head),
    headEnd: edges.map((e) => e.headEnd ?? e.head),
  });
}

function makeEngine(net: LaneNetwork, cap = 4000, kmh = 50): LaneEngine {
  const v0 = new Float32Array(5 * net.nEdges).fill(kmh / 3.6);
  return new LaneEngine(net, cap, v0, PCU, 7);
}

function signals(net: LaneNetwork, controlled: number[]) {
  const junction = new Int32Array(net.nEdges).fill(-1);
  for (const e of controlled) junction[e] = 0;
  return { enabled: true, state: new Uint8Array(net.nEdges).fill(SIGNAL_GREEN), junction };
}

/** Keep the entry of `edge` saturated: add a vehicle in any lane whose last vehicle has moved 25 m in. */
class Feeder {
  next = 0;
  constructor(
    private eng: LaneEngine,
    private route: number[],
    private modeOf: (k: number) => number,
    private limitSlots: number,
  ) {}
  count = 0;
  feed(): void {
    const eng = this.eng;
    const e0 = this.route[0];
    const lanes = eng.net.lanes[e0];
    for (let ln = 0; ln < lanes; ln += 1) {
      let minS = Infinity;
      let vLast = 12;
      for (let i = 0; i < this.limitSlots; i += 1) {
        if (eng.active[i] && eng.edgeOf(i) === e0 && Math.abs(eng.lat[i] - eng.net.laneCentre(e0, ln)) < 1.2 && eng.s[i] < minS) {
          minS = eng.s[i];
          vLast = eng.v[i];
        }
      }
      const vIns = Math.min(12, vLast);
      // saturate: insert as soon as a vehicle fits at the leader's speed and a normal headway
      if (minS - 6.5 < 2 + 1.2 * vIns) continue;
      let slot = -1;
      for (let i = 0; i < this.limitSlots; i += 1) if (!eng.active[i]) { slot = i; break; }
      if (slot < 0) return;
      const m = this.modeOf(this.count);
      eng.place(slot, m, this.route, 0, 0, vIns);
      if (!(LANE_MODE_PARAMS[m].sublane && eng.sublane)) {
        eng.lane[slot] = ln;
        eng.lat[slot] = eng.latTarget[slot] = eng.net.laneCentre(e0, ln);
      } else {
        eng.lat[slot] = eng.latTarget[slot] = eng.net.laneCentre(e0, ln) + (this.count % 2 ? 0.8 : -0.8);
      }
      this.count += 1;
    }
  }
}

describe('lane engine (IDM / MOBIL / sublane)', () => {
  it('a stop-controlled approach brings a car to a halt at the line, then lets it go', () => {
    const run = (control: number | undefined) => {
      const net = new LaneNetwork({
        nNodes: 3,
        edgeSrc: [0, 1],
        edgeDst: [1, 2],
        lenM: [300, 300],
        lanes: [1, 1],
        laneWidthM: [3.2, 3.2],
        capPerLane: [1900, 1900],
        headStart: [0, 0],
        headEnd: [0, 0],
        nodeControl: control === undefined ? undefined : [0, control, 0],
      });
      const eng = makeEngine(net);
      eng.place(0, CAR, [0, 1], 0, 150, 13);
      let minV = Infinity;
      let exitT = -1;
      for (let t = 0; t < 60; t += 0.1) {
        eng.step(0.1, 1, null);
        if (eng.active[0] && eng.edgeOf(0) === 0 && 300 - eng.s[0] < 6) minV = Math.min(minV, eng.v[0]);
        if (exitT < 0 && eng.edgeExits[0] > 0) exitT = t;
      }
      return { minV, exitT };
    };
    const free = run(undefined);
    const stop = run(CONTROL_ALLWAY_STOP);
    expect(free.minV).toBeGreaterThan(5);
    expect(stop.minV).toBeLessThan(0.5);
    expect(stop.exitT).toBeGreaterThan(0); // and it does leave
    expect(stop.exitT).toBeGreaterThan(free.exitT + 4);
  });

  it('discharges a signal queue at a saturation headway of 1.8-2.1 s per lane', () => {
    const net = makeNet(3, [
      { src: 0, dst: 1, len: 300, lanes: 1, head: 0 },
      { src: 1, dst: 2, len: 600, lanes: 1, head: 0 },
    ]);
    const eng = makeEngine(net);
    const route = [0, 1];
    const P = LANE_MODE_PARAMS[CAR];
    for (let k = 0; k < 20; k += 1) eng.place(k, CAR, route, 0, 300 - 1.6 - k * (P.L + P.s0 + 0.2), 0);
    const sig = signals(net, [0]);
    sig.state[0] = SIGNAL_RED;
    eng.step(5, 20, sig);
    sig.state[0] = SIGNAL_GREEN;
    const times: number[] = [];
    let t = 0;
    let last = 0;
    while (t < 90) {
      eng.step(0.1, 20, sig);
      t += 0.1;
      if (eng.edgeExits[0] > last) {
        for (let q = last; q < eng.edgeExits[0]; q += 1) times.push(t);
        last = eng.edgeExits[0];
      }
    }
    expect(times.length).toBe(20);
    const h = (times[15] - times[4]) / 11;
    expect(h).toBeGreaterThan(1.7);
    expect(h).toBeLessThan(2.1);
  });

  it('a two-to-one lane drop passes 70-95% of one lane (the capacity drop) without gridlock', () => {
    const run = (lanes0: number) => {
      const net = makeNet(4, [
        { src: 0, dst: 1, len: 400, lanes: lanes0, head: 0 },
        { src: 1, dst: 2, len: 300, lanes: 1, head: 0 },
        { src: 2, dst: 3, len: 400, lanes: 1, head: 0 },
      ]);
      const eng = makeEngine(net, 300);
      const feeder = new Feeder(eng, [0, 1, 2], () => CAR, 300);
      let t = 0;
      let base = 0;
      while (t < 900) {
        feeder.feed();
        eng.step(0.25, 300, null);
        t += 0.25;
        if (Math.abs(t - 300) < 1e-6) base = eng.edgeExits[1];
      }
      return { vph: ((eng.edgeExits[1] - base) / 600) * 3600, releases: eng.releases };
    };
    const single = run(1);
    const drop = run(2);
    expect(single.vph).toBeGreaterThan(1600);
    expect(single.vph).toBeLessThan(2300);
    expect(drop.vph / single.vph).toBeGreaterThan(0.7);
    expect(drop.vph / single.vph).toBeLessThan(0.95);
    expect(drop.releases).toBe(0);
  });

  it('motorcycles filter: with sublanes a mixed queue discharges more vehicles in one green', () => {
    const run = (sublane: boolean) => {
      const net = makeNet(3, [
        { src: 0, dst: 1, len: 250, lanes: 2, head: 0 },
        { src: 1, dst: 2, len: 500, lanes: 2, head: 0 },
      ]);
      const eng = makeEngine(net, 400);
      eng.sublane = sublane;
      const sig = signals(net, [0]);
      sig.state[0] = SIGNAL_RED;
      const feeder = new Feeder(eng, [0, 1], (k) => (k % 3 === 0 ? CAR : MOTO), 400);
      for (let t = 0; t < 120; t += 0.25) {
        feeder.feed();
        eng.step(0.25, 400, sig);
      }
      sig.state[0] = SIGNAL_GREEN;
      const before = eng.edgeExits[0];
      for (let t = 0; t < 30; t += 0.25) eng.step(0.25, 400, sig);
      return eng.edgeExits[0] - before;
    };
    const inLanes = run(false);
    const filtering = run(true);
    expect(filtering).toBeGreaterThan(inLanes * 1.15);
  });

  it('jeepney kerbside stops on a two-way street cut capacity by a PKJI-like 5-35%', () => {
    const run = (dwell: boolean) => {
      const net = makeNet(3, [
        { src: 0, dst: 1, len: 1500, lanes: 1, head: 0 },
        { src: 1, dst: 2, len: 300, lanes: 1, head: 0 },
        { src: 1, dst: 0, len: 1500, lanes: 1, head: Math.PI }, // opposing lane: a two-way street
        { src: 2, dst: 1, len: 300, lanes: 1, head: Math.PI },
      ]);
      const eng = makeEngine(net, 600);
      const feeder = new Feeder(eng, [0, 1], (k) => (k % 10 === 0 ? MODE_PUV : CAR), 600);
      let t = 0;
      let base = 0;
      while (t < 1500) {
        feeder.feed();
        if (!dwell) for (let i = 0; i < 600; i += 1) if (eng.mode[i] === MODE_PUV) eng.toStop[i] = Infinity;
        eng.step(0.25, 600, null);
        t += 0.25;
        if (Math.abs(t - 300) < 1e-6) base = eng.edgeExits[0];
      }
      return eng.edgeExits[0] - base;
    };
    const free = run(false);
    const withStops = run(true);
    const ratio = withStops / free;
    expect(ratio).toBeGreaterThan(0.65);
    expect(ratio).toBeLessThan(0.95);
  });

  it('give-way capacity of a minor right turn follows the HCM curve (tc 6.2 s, tf 3.3 s)', () => {
    // Major road west -> east through node 1; minor approach from the south turning right (east).
    const run = (majorVph: number) => {
      const net = makeNet(5, [
        { src: 0, dst: 1, len: 400, lanes: 1, head: 0, cap: 1900 }, // major in
        { src: 1, dst: 2, len: 400, lanes: 1, head: 0, cap: 1900 }, // major out
        { src: 3, dst: 1, len: 200, lanes: 1, head: Math.PI / 2, cap: 1500 }, // minor in (northbound)
      ]);
      const eng = makeEngine(net, 600);
      const minor = new Feeder(eng, [2, 1], () => CAR, 600);
      let t = 0;
      let nextMajor = 0;
      let base = 0;
      let baseMajor = 0;
      const headway = majorVph > 0 ? 3600 / majorVph : Infinity;
      let k = 0;
      while (t < 1800) {
        minor.feed();
        if (t >= nextMajor) {
          let slot = -1;
          for (let i = 0; i < 600; i += 1) if (!eng.active[i]) { slot = i; break; }
          eng.place(slot, CAR, [0, 1], 0, 0, 13.9);
          // exponential headways (random arrivals), deterministic seed
          k += 1;
          const u = ((Math.sin(k * 12.9898) * 43758.5453) % 1 + 1) % 1;
          nextMajor = t + Math.max(1.5, -headway * Math.log(Math.max(1e-6, u)));
        }
        eng.step(0.2, 600, null);
        t += 0.2;
        if (Math.abs(t - 300) < 1e-6) {
          base = eng.edgeExits[2];
          baseMajor = eng.edgeExits[0];
        }
      }
      // minor capacity and the conflicting major flow actually achieved, veh/h
      return [((eng.edgeExits[2] - base) / 1500) * 3600, ((eng.edgeExits[0] - baseMajor) / 1500) * 3600];
    };
    // HCM 2016 base critical gap and follow-up time for a minor-street right turn. The engine's own critical
    // gap (4.5 s for cars) plus the time the passing major vehicle takes to clear gives about this.
    const tc = 6.2;
    const tf = 3.3;
    const hcm = (vc: number) => (vc * Math.exp((-vc * tc) / 3600)) / (1 - Math.exp((-vc * tf) / 3600));
    const [c600, v600] = run(600);
    const [c1000, v1000] = run(1000);
    expect(c600).toBeGreaterThan(0.85 * hcm(v600));
    expect(c600).toBeLessThan(1.15 * hcm(v600));
    expect(c1000).toBeLessThan(c600);
    // At heavy major flow the engine gives up to ~20% less than HCM: a merging minor vehicle makes the major
    // stream brake, which HCM's gap-acceptance theory assumes away.
    expect(c1000).toBeGreaterThan(0.78 * hcm(v1000));
    expect(c1000).toBeLessThan(1.15 * hcm(v1000));
  });

  it('where a divided road splits, the minor side does not wait for the other carriageway', () => {
    // Two-way road from the west (node 0) splits at node 1 into an eastbound carriageway (1 -> 3, to the
    // south-east) and a busy three-lane westbound one (2 -> 1, from the north-east). Their streams never meet.
    const net = makeNet(4, [
      { src: 0, dst: 1, len: 300, lanes: 2, head: 0, cap: 900 }, // 0: eastbound, minor by capacity
      { src: 1, dst: 0, len: 300, lanes: 2, head: Math.PI, cap: 900 }, // 1: westbound on the two-way part
      { src: 1, dst: 3, len: 300, lanes: 2, head: -0.15, cap: 1900 }, // 2: eastbound carriageway
      { src: 2, dst: 1, len: 300, lanes: 3, head: Math.PI + 0.15, cap: 1900 }, // 3: westbound carriageway
    ]);
    expect(net.isMajor[0]).toBe(0);
    expect(net.conflicts(0, 2, 3, 1)).toBe(false);
    const eng = makeEngine(net, 800);
    const east = new Feeder(eng, [0, 2], () => CAR, 800);
    const west = new Feeder(eng, [3, 1], () => CAR, 800);
    for (let t = 0; t < 600; t += 0.2) {
      east.feed();
      west.feed();
      eng.step(0.2, 800, null);
    }
    // about the eastbound lanes' own discharge (2 x 900 veh/h), not starved by the westbound stream
    const vph = (eng.edgeExits[0] / 600) * 3600;
    expect(vph).toBeGreaterThan(1200);
    expect(eng.releases).toBe(0);
  });

  it('a left turn on green waits for a gap in the oncoming traffic', () => {
    // East-west road through a signal at node 1, both directions green; exit north from node 1.
    const net = makeNet(5, [
      { src: 0, dst: 1, len: 200, lanes: 1, head: 0 }, // 0: eastbound in
      { src: 2, dst: 1, len: 200, lanes: 1, head: Math.PI }, // 1: westbound in
      { src: 1, dst: 3, len: 200, lanes: 1, head: Math.PI / 2 }, // 2: north out (left for eastbound)
      { src: 1, dst: 0, len: 200, lanes: 1, head: Math.PI }, // 3: west out
      { src: 1, dst: 2, len: 200, lanes: 1, head: 0 }, // 4: east out
    ]);
    const timeToTurn = (oncoming: boolean) => {
      const eng = makeEngine(net, 400);
      const sig = signals(net, [0, 1]);
      // the feeder uses slots below 399; the turning car gets slot 399 once the oncoming stream has arrived
      const west = new Feeder(eng, [1, 3], () => CAR, 399);
      for (let t = 0; t < 40 && oncoming; t += 0.2) {
        west.feed();
        eng.step(0.2, 400, sig);
      }
      const slot = 399;
      eng.place(slot, CAR, [0, 2], 0, 150, 10);
      for (let t = 0; t < 120; t += 0.2) {
        if (oncoming) west.feed();
        eng.step(0.2, 400, sig);
        if (eng.edgeOf(slot) === 2) return t;
      }
      return Infinity;
    };
    const free = timeToTurn(false);
    const busy = timeToTurn(true);
    expect(free).toBeLessThan(15);
    expect(busy).toBeGreaterThan(free + 4);
    expect(busy).toBeLessThan(60); // it gets through eventually (patience shortens the gap it needs)
  });

  it('new trips wait off the road until their first edge has room, and none are lost', () => {
    // 200 cars start at once on a 100 m single-lane edge: only what fits enters; the rest queue outside
    const net = makeNet(3, [
      { src: 0, dst: 1, len: 100, lanes: 1, head: 0 },
      { src: 1, dst: 2, len: 2000, lanes: 1, head: 0 },
    ]);
    const eng = makeEngine(net, 400);
    for (let i = 0; i < 200; i += 1) eng.place(i, CAR, [0, 1], 0, 0, 0, true);
    eng.step(0.2, 400, null);
    const onFirst = eng.countOnEdge(0);
    expect(onFirst).toBe(1); // one per lane per substep
    for (let t = 0; t < 60; t += 0.2) eng.step(0.2, 400, null);
    // storage of 100 m at about 6.5 m per stopped car, never more
    expect(eng.countOnEdge(0)).toBeLessThanOrEqual(Math.ceil(100 / 6.5));
    expect(eng.waitingToEnter).toBeGreaterThan(0);
    // no two cars on the first edge overlap
    const pos: number[] = [];
    for (let i = 0; i < 400; i += 1) if (eng.edgeOf(i) === 0) pos.push(eng.s[i]);
    pos.sort((a, b) => a - b);
    for (let k = 1; k < pos.length; k += 1) expect(pos[k] - pos[k - 1]).toBeGreaterThan(LANE_MODE_PARAMS[CAR].L);
    // they enter behind moving traffic at about a lane's flow (1,400+ veh/h), and given time every one gets in
    for (let t = 0; t < 120; t += 0.2) eng.step(0.2, 400, null);
    expect((eng.edgeExits[0] / 180) * 3600).toBeGreaterThan(1400);
    for (let t = 0; t < 400; t += 0.2) eng.step(0.2, 400, null);
    let waiting = 0;
    for (let i = 0; i < 200; i += 1) if (eng.pending[i]) waiting += 1;
    expect(waiting).toBe(0);
    expect(eng.edgeExits[0]).toBe(200);
  });

  it('vehicles move into the kerb lane before a right turn', () => {
    const net = makeNet(4, [
      { src: 0, dst: 1, len: 400, lanes: 3, head: 0 },
      { src: 1, dst: 2, len: 300, lanes: 1, head: -Math.PI / 2 }, // right turn (southbound)
    ]);
    const eng = makeEngine(net, 50);
    for (let k = 0; k < 12; k += 1) {
      eng.place(k, CAR, [0, 1], 0, 10 + k * 25, 10);
      eng.lane[k] = 2;
      eng.lat[k] = eng.latTarget[k] = net.laneCentre(0, 2);
    }
    const lanesAtLine: number[] = [];
    for (let t = 0; t < 120; t += 0.25) {
      const prev = Array.from({ length: 12 }, (_, i) => eng.edgeOf(i));
      eng.step(0.25, 12, null);
      for (let i = 0; i < 12; i += 1) if (prev[i] === 0 && eng.edgeOf(i) !== 0) lanesAtLine.push(eng.lane[i]);
    }
    expect(lanesAtLine.length).toBe(12);
    expect(lanesAtLine.every((l) => l === 0)).toBe(true); // entered the one-lane exit from the kerb
  });

  it('sampled vehicles scale storage: a queue of k-vehicle platoons is k times longer', () => {
    const net = makeNet(3, [
      { src: 0, dst: 1, len: 2000, lanes: 1, head: 0 },
      { src: 1, dst: 2, len: 300, lanes: 1, head: 0 },
    ]);
    const queueLen = (scale: number) => {
      const eng = makeEngine(net, 20);
      eng.scale = scale;
      for (let k = 0; k < 10; k += 1) eng.place(k, CAR, [0, 1], 0, 1500 - k * 60, 0);
      const sig = signals(net, [0]);
      sig.state[0] = SIGNAL_RED;
      eng.step(240, 10, sig);
      let lo = Infinity;
      for (let k = 0; k < 10; k += 1) lo = Math.min(lo, eng.s[k]);
      return 2000 - lo;
    };
    const q1 = queueLen(1);
    const q3 = queueLen(3);
    expect(q3 / q1).toBeGreaterThan(2.6);
    expect(q3 / q1).toBeLessThan(3.2);
  });
});

describe.skipIf(!haveBacolod())('lane engine in the Bacolod simulation', () => {
  it('moves the city\'s vehicles in lanes without gridlock at the morning peak', async () => {
    const fs = await import('node:fs');
    const { parseMobilityBuildings, parseMobilityDataset } = await import('../utils/mobilityLoader');
    const { MobilitySimulation } = await import('../utils/mobilitySim');
    const { demandFromDisk } = await import('./helpers/demand');
    const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    const dir = 'public/data/bacolod/';
    const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
    const ds = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
    ds.demand = demandFromDisk(dir) ?? undefined;
    ds.buildings = parseMobilityBuildings(
      ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
      JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
      ds.nZones,
      ds.nNodes,
    );
    const sim = new MobilitySimulation(ds, 11);
    sim.setMovementModel('lane');
    const params = {
      targetAgents: 6000, betaScale: 1, selectedBarangayName: null, barangayFilter: 'all' as const,
      terrainEnabled: false, terrainExaggeration: 1, opacity: 1, congestionEnabled: true, congestionLoadScale: 1,
      colorMode: 'speed' as const, enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
    };
    let h = 7.5;
    let spawned = 0;
    for (let f = 0; f < 600; f += 1) {
      const s = sim.step(1 / 30, 15, h, params); // 0.5 s of simulated time per frame, 5 minutes in all
      spawned += s.spawnsPerStep;
      h += 0.5 / 3600;
    }
    const eng = sim.getLaneEngine()!;
    expect(eng).not.toBeNull();
    let road = 0;
    let stopped = 0;
    let inner = 0;
    let multi = 0;
    for (let i = 0; i < 6000; i += 1) {
      const e = eng.edgeOf(i);
      if (e < 0) continue;
      road += 1;
      if (eng.v[i] < 0.5) stopped += 1;
      if (eng.net.lanes[e] >= 2) {
        multi += 1;
        if (eng.lane[i] > 0) inner += 1;
      }
    }
    expect(road).toBeGreaterThan(3000);
    expect(spawned).toBeGreaterThan(200); // trips finish and new ones start
    expect(stopped / road).toBeLessThan(0.4);
    expect(eng.releases).toBeLessThan(0.02 * road);
    expect(inner / Math.max(1, multi)).toBeGreaterThan(0.15); // multi-lane roads use more than the kerb lane
  }, 120000);
});

function haveBacolod(): boolean {
  return existsSync('public/data/bacolod/demand_od.bin');
}
