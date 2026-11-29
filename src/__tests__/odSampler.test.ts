import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OdSampler } from '../demand/odSampler';
import { parseMobilityBuildings, parseMobilityDataset } from '../utils/mobilityLoader';
import { MobilitySimulation } from '../utils/mobilitySim';
import { demandFromDisk } from './helpers/demand';

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const dir = 'public/data/bacolod/';
const dm = demandFromDisk(dir);

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!dm)('travel-model trip sampler (Bacolod)', () => {
  const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
  const occ = meta.modes.map((m: { occupancy_min?: number; occupancy_max?: number; occupancy?: number }) =>
    m.occupancy ?? ((m.occupancy_min ?? 1) + (m.occupancy_max ?? 1)) / 2);

  it('matches the network zones and has valid gateways', () => {
    expect(dm!.meta.zones).toEqual(meta.zones.map((z: { name: string }) => z.name));
    expect(dm!.nGateways).toBeGreaterThan(3);
    for (const g of dm!.meta.gateways) expect(g.node).toBeLessThan(meta.n_nodes);
  });

  it('hourly trips add up to the daily matrix and peak in the morning', () => {
    const s = new OdSampler(dm!, occ);
    let daily = 0;
    const nn = dm!.n * dm!.n;
    dm!.meta.purposes.forEach((p, pi) => {
      let sum = 0;
      for (let k = pi * dm!.nModes * nn; k < (pi + 1) * dm!.nModes * nn; k += 1) sum += dm!.data[k];
      daily += p === 'nhb' ? sum : 2 * sum; // a home-based pair is a trip out and a trip back
    });
    let hourly = 0;
    for (let h = 0; h < 24; h += 1) hourly += s.hourTotals(h).persons;
    expect(hourly / daily).toBeCloseTo(1, 4);
    expect(s.peakHour).toBe(7);
    expect(s.intensity(7)).toBe(1);
    expect(s.intensity(3)).toBeLessThan(0.4);
  });

  it('samples purposes, modes and directions in proportion to the matrix', () => {
    const s = new OdSampler(dm!, occ);
    const rng = mulberry(7);
    const nn = dm!.n * dm!.n;
    // expected vehicle share by mode at 07:00
    const exp = new Array(dm!.nModes).fill(0);
    dm!.meta.purposes.forEach((p, pi) => {
      const f = dm!.meta.hourly[p];
      const w = p === 'nhb' ? f.all![7] : f.out![7] + f.back![7];
      for (let m = 0; m < dm!.nModes; m += 1) {
        let sum = 0;
        for (let k = (pi * dm!.nModes + m) * nn; k < (pi * dm!.nModes + m + 1) * nn; k += 1) sum += dm!.data[k];
        exp[m] += (sum * w) / Math.max(1, occ[m]);
      }
    });
    const tot = exp.reduce((a, b) => a + b, 0);
    const got = new Array(dm!.nModes).fill(0);
    let outbound = 0;
    let gateway = 0;
    const N = 40000;
    for (let i = 0; i < N; i += 1) {
      const t = s.sample(7.5, rng)!;
      got[t.mode] += 1;
      if (t.outbound) outbound += 1;
      if (t.from >= dm!.nZones || t.to >= dm!.nZones) gateway += 1;
    }
    for (let m = 0; m < dm!.nModes; m += 1) expect(Math.abs(got[m] / N - exp[m] / tot)).toBeLessThan(0.01);
    expect(outbound / N).toBeGreaterThan(0.6); // the morning is mostly home -> work / school
    expect(gateway / N).toBeGreaterThan(0.02); // commuters from neighbouring towns
  });

  it('the simulation spawns travel-model trips, including commuters entering at gateways', () => {
    const ds = parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
    ds.demand = dm!;
    ds.buildings = parseMobilityBuildings(
      ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
      JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
      ds.nZones,
      ds.nNodes
    );
    const params = {
      targetAgents: 4000, betaScale: 1, selectedBarangayName: null, barangayFilter: 'all', terrainEnabled: false,
      terrainExaggeration: 1, opacity: 1, congestionEnabled: false, congestionLoadScale: 1, colorMode: 'mode',
      enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
    } as never;
    const sim = new MobilitySimulation(ds, 3);
    let stats = sim.step(1 / 30, 60, 7.5, params);
    for (let i = 0; i < 40; i += 1) stats = sim.step(1 / 30, 60, 7.5, params);
    expect(stats.activeAgents).toBeGreaterThan(3500);
    for (const m of ['walk', 'motorcycle', 'tricycle', 'car', 'puv'] as const) expect(stats.modeCounts[m]).toBeGreaterThan(0);
    let noHomeBuilding = 0;
    for (let i = 0; i < 4000; i += 1) {
      const info = sim.getAgentInfo(i, false, 1, true);
      if (info && (!info.originBuilding || !info.destBuilding)) noHomeBuilding += 1;
    }
    expect(noHomeBuilding).toBeGreaterThan(40); // gateway trips have one end outside the city
    // fewer agents at night, following the matrix
    const night = sim.step(1 / 30, 60, 3, params);
    expect(night.activeAgents).toBeLessThan(stats.activeAgents * 0.5);
  });
});
