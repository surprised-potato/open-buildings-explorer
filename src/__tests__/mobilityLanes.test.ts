import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMobilityDataset } from '../utils/mobilityLoader';
import type { MobilityZonesMetadata } from '../utils/mobilityTypes';

const dir = 'public/data/bacolod';
const bin = `${dir}/mobility_network.bin`;
const have = fs.existsSync(bin) && new DataView(fs.readFileSync(bin).buffer.slice(0, 8)).getUint32(4, true) >= 3;

describe.skipIf(!have)('BMOB v3 lane block (Bacolod)', () => {
  it('reads lanes, lane width, side friction and saturation flow for every edge', () => {
    const raw = fs.readFileSync(bin);
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const meta = JSON.parse(fs.readFileSync(`${dir}/mobility_zones.json`, 'utf-8')) as MobilityZonesMetadata;
    const ds = parseMobilityDataset(buf, meta);
    expect(ds.edgeLanes?.length).toBe(ds.nEdges);
    expect(ds.edgeSatFlow?.length).toBe(ds.nEdges);
    const lanes = ds.edgeLanes!;
    expect(Math.max(...lanes)).toBeGreaterThanOrEqual(2); // multi-lane national roads
    expect(Math.min(...lanes)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...ds.edgeFriction!)).toBeLessThanOrEqual(4);
    const sat = Array.from(ds.edgeSatFlow!);
    expect(Math.min(...sat)).toBeGreaterThan(1000);
    expect(Math.max(...sat)).toBeLessThan(2600);
    const w = Array.from(ds.edgeLaneWidthDm!);
    expect(Math.min(...w)).toBeGreaterThanOrEqual(15);
    expect(Math.max(...w)).toBeLessThan(80);
  });
});
