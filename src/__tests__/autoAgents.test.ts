import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demandFromDisk } from './helpers/demand';
import { parseMobilityBuildings, parseMobilityDataset } from '../utils/mobilityLoader';
import { MobilitySimulation, setActiveSimulation } from '../utils/mobilitySim';

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const have = (slug: string) => existsSync(`public/data/${slug}/demand_od.bin`);

/** Agent count the live simulation picks for a place at 7:30 (peak) and 2:00 (night). */
function autoCount(slug: string): { peak: number; night: number } {
  const dir = `public/data/${slug}/`;
  const ds = parseMobilityDataset(ab(readFileSync(`${dir}mobility_network.bin`)), JSON.parse(readFileSync(`${dir}mobility_zones.json`, 'utf-8')));
  ds.demand = demandFromDisk(dir) ?? undefined;
  if (existsSync(`${dir}mobility_buildings.bin`)) {
    ds.buildings = parseMobilityBuildings(ab(readFileSync(`${dir}mobility_buildings.bin`)), JSON.parse(readFileSync(`${dir}mobility_buildings.json`, 'utf-8')), ds.nZones, ds.nNodes);
  }
  const sim = new MobilitySimulation(ds, 2);
  setActiveSimulation(sim);
  const p = {
    targetAgents: 15000, betaScale: 1, selectedBarangayName: null, barangayFilter: 'all' as const,
    terrainEnabled: false, terrainExaggeration: 1, opacity: 1, congestionEnabled: true, congestionLoadScale: 1,
    colorMode: 'mode' as const, enabledModes: { walk: true, motorcycle: true, tricycle: true, car: true, puv: true },
  };
  let peak = 0;
  for (let f = 0; f < 5; f += 1) peak = sim.step(1 / 60, 1, 7.5, p).targetAgents;
  let night = peak;
  // glides down over simulated time (10-minute time constant): 100 steps of a simulated minute
  for (let f = 0; f < 100; f += 1) night = sim.step(1 / 60, 3600, 2.0, p).targetAgents;
  setActiveSimulation(null);
  return { peak, night };
}

describe.skipIf(!have('bacolod') || !have('san-enrique'))('automatic agent count', () => {
  it('follows each town\'s travel demand: Bacolod gets far more agents than a small town, nights fewer', () => {
    const city = autoCount('bacolod');
    const town = autoCount('san-enrique');
    expect(city.peak).toBeGreaterThan(20000); // more than the old fixed 15,000
    expect(town.peak).toBeLessThan(5000);
    expect(city.peak / town.peak).toBeGreaterThan(8);
    expect(city.night).toBeLessThan(0.3 * city.peak);
  }, 120000);
});
