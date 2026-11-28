import { describe, expect, it } from 'vitest';
import {
  BUILDING_ELECTRIFICATION_MAGIC,
  electrificationIdAt,
  litSinceLabel,
  lookupBuildingElectrification,
  parseBuildingElectrification,
  type BuildingElectrificationMeta,
} from '../utils/buildingElectrification';

const meta = { classes: [], years: [2013, 2020], perBarangay: {} } as unknown as BuildingElectrificationMeta;

/** Two buildings, ids 00..01 (electrified, lit since 2016) and 00..02 (remote, no settlement pixel). */
function fixture(): ArrayBuffer {
  const n = 2;
  const buf = new ArrayBuffer(16 + n * 16 + n * 5);
  new Uint32Array(buf, 0, 4).set([BUILDING_ELECTRIFICATION_MAGIC, 1, n, 2020]);
  const ids = new Uint8Array(buf, 16, n * 16);
  ids[15] = 1;
  ids[31] = 2;
  const tail = new Uint8Array(buf, 16 + n * 16);
  tail.set([2, 6, /* ls */ 225, 255, /* pl */ 200, 255, /* since */ 4, 0, /* dist */ 0, 255]);
  return buf;
}

describe('building electrification table', () => {
  it('parses and finds buildings by id', () => {
    const t = parseBuildingElectrification(fixture(), meta);
    expect(t.n).toBe(2);
    expect(electrificationIdAt(t, 1)).toBe('00000000-0000-0000-0000-000000000002');
    const a = lookupBuildingElectrification(t, '00000000-0000-0000-0000-000000000001')!;
    expect(a.label).toBe('Likely electrified');
    expect(a.lightscore).toBeCloseTo(0.9);
    expect(a.nightsLit).toBeCloseTo(0.8);
    expect(a.litSince).toBe('Since 2016');
    expect(a.distanceToLitM).toBe(0);
    const b = lookupBuildingElectrification(t, '00000000-0000-0000-0000-000000000002')!;
    expect(b.cls).toBe(6);
    expect(b.lightscore).toBeNull();
    expect(b.litSince).toBeNull();
    expect(b.distanceToLitM).toBeNull();
    expect(lookupBuildingElectrification(t, '00000000-0000-0000-0000-000000000003')).toBeNull();
  });

  it('labels lit-since codes', () => {
    expect(litSinceLabel(0)).toBe('Not lit in 2020');
    expect(litSinceLabel(1)).toBe('Since 2013 or earlier');
    expect(litSinceLabel(8)).toBe('Since 2020');
  });

  it('rejects a wrong magic', () => {
    expect(() => parseBuildingElectrification(new ArrayBuffer(32), meta)).toThrow();
  });
});
