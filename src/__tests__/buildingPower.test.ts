import { describe, expect, it } from 'vitest';
import { FLAG_DARK, buildingKwh, lookupBuildingPower, parseBuildingPower, roundKwh, type PowerUse } from '../utils/buildingPower';

function table(rows: Array<{ id: string; weight: number; cls: number; flags: number }>): ArrayBuffer {
  const n = rows.length;
  const buf = new ArrayBuffer(16 + n * 22);
  new Uint32Array(buf, 0, 4).set([0x52575042, 1, n, 0]);
  const bytes = new Uint8Array(buf);
  const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
  sorted.forEach((r, i) => {
    const hex = r.id.replace(/-/g, '');
    for (let k = 0; k < 16; k += 1) bytes[16 + i * 16 + k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16);
    new Float32Array(buf, 16 + n * 16, n)[i] = r.weight;
    bytes[16 + n * 20 + i] = r.cls;
    bytes[16 + n * 21 + i] = r.flags;
  });
  return buf;
}

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const use: PowerUse = {
  referenceYear: 2021, classes: [],
  utilities: { NOCECO: { factors: [200, 40, 60, 15], weightSums: [], mwh: [], year: 2021, unallocatedMwh: 0, assumedShares: false, lgus: ['kabankalan'] } },
  lgus: { kabankalan: { utility: 'NOCECO', mwh: [] }, bacolod: { utility: null, mwh: [] } },
};

describe('building power table', () => {
  const t = parseBuildingPower(table([{ id: B, weight: 3, cls: 0, flags: 0 }, { id: A, weight: 100, cls: 1, flags: FLAG_DARK }]), {});

  it('finds a building and reads weight, class and flags', () => {
    expect(lookupBuildingPower(t, A)).toEqual({ weight: 100, salesClass: 1, flags: FLAG_DARK });
    expect(lookupBuildingPower(t, B)?.weight).toBe(3);
    expect(lookupBuildingPower(t, '00000000-0000-0000-0000-0000000000ff')).toBeNull();
  });

  it('rejects a table with the wrong magic', () => {
    const buf = table([{ id: A, weight: 1, cls: 0, flags: 0 }]);
    new Uint32Array(buf, 0, 1)[0] = 1;
    expect(() => parseBuildingPower(buf, {})).toThrow(/magic/);
  });

  it('multiplies the weight by its utility factor, and gives nothing without a utility', () => {
    expect(buildingKwh(lookupBuildingPower(t, B)!, use, 'kabankalan')?.kwhPerYear).toBe(600);
    expect(buildingKwh(lookupBuildingPower(t, A)!, use, 'kabankalan')?.salesClass).toBe('commercial');
    expect(buildingKwh(lookupBuildingPower(t, B)!, use, 'bacolod')).toBeNull();
  });

  it('rounds to two significant figures', () => {
    expect(roundKwh(12345)).toBe(12000);
    expect(roundKwh(987)).toBe(990);
    expect(roundKwh(7)).toBe(7);
    expect(roundKwh(0)).toBe(0);
  });
});
