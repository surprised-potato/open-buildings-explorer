import { describe, expect, it } from 'vitest';
import {
  BUILDING_SOCIO_MAGIC,
  lookupBuildingSocio,
  parseBuildingSocio,
  socioIdAt,
  socioPercents,
  type BuildingSocioMeta,
} from '../utils/buildingSocio';

const META = { source: 's', note: 'n', barangays: [], perBarangay: [], lgu: {}, assumptions: [] } as unknown as BuildingSocioMeta;

function build(rows: Array<{ id: number; hh: number; cars: number; motos: number; u8: number[] }>): ArrayBuffer {
  const n = rows.length;
  const buf = new ArrayBuffer(16 + n * 16 + n * 6 + n * 6);
  const dv = new DataView(buf);
  dv.setUint32(0, BUILDING_SOCIO_MAGIC, true);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, n, true);
  const ids = new Uint8Array(buf, 16, n * 16);
  rows.forEach((r, i) => ids.fill(r.id, i * 16, i * 16 + 16));
  const o = 16 + n * 16; // odd n makes the u16 columns unaligned, as in real files
  rows.forEach((r, i) => {
    dv.setUint16(o + i * 2, r.hh, true);
    dv.setUint16(o + 2 * n + i * 2, r.cars, true);
    dv.setUint16(o + 4 * n + i * 2, r.motos, true);
    r.u8.forEach((v, k) => dv.setUint8(o + 6 * n + k * n + i, v));
  });
  return buf;
}

describe('building_socio.bin', () => {
  const buf = build([
    { id: 0x11, hh: 25, cars: 40, motos: 75, u8: [50, 150, 60, 40, 200, 225] },
    { id: 0x22, hh: 0, cars: 0, motos: 0, u8: [0, 250, 0, 0, 0, 0] },
    { id: 0x33, hh: 10, cars: 0, motos: 30, u8: [125, 200, 50, 0, 25, 100] },
  ]);
  const t = parseBuildingSocio(buf, META);

  it('reads every column, including unaligned u16s', () => {
    expect(t.n).toBe(3);
    const id = socioIdAt(t, 0);
    expect(id).toBe('11111111-1111-1111-1111-111111111111');
    const s = lookupBuildingSocio(t, id)!;
    expect(s.households).toBe(2.5);
    expect(s.cars).toBe(0.4);
    expect(s.motorcycles).toBe(0.75);
    expect(s.poverty).toBe(0.2);
    expect(s.noVehicleShare + s.motoOnlyShare + s.carShare).toBeCloseTo(1, 5);
    expect(s.pipedWater).toBe(0.8);
    expect(s.sanitation).toBe(0.9);
  });

  it('finds the last row and misses unknown ids', () => {
    expect(lookupBuildingSocio(t, socioIdAt(t, 2))?.poverty).toBe(0.5);
    expect(lookupBuildingSocio(t, '44444444-4444-4444-4444-444444444444')).toBeNull();
  });

  it('gives map percents only where people live', () => {
    expect(socioPercents(t, 0)).toEqual({ cs: 16, pv: 20 });
    expect(socioPercents(t, 1)).toBeNull();
  });
});
