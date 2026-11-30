/** Per-building household estimates (building_socio.bin, written by scripts/estimate_building_socio.py from
 *  NOSEPT 2022 LGU tables). Ids are sorted 16-byte UUIDs; lookup is a binary search. After the ids: u16
 *  households x10, u16 cars x100, u16 motorcycles x100, then u8 x250: poverty, no-vehicle share,
 *  motorcycle-only share, car share, piped water, basic sanitation. Every value is an estimate. */

import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';
import { uuidBytes } from './buildingPopulation';

export const BUILDING_SOCIO_MAGIC = 0x434f5342;

export interface BarangaySocio {
  households: number;
  cars: number;
  motorcycles: number;
  carShare: number;
  motoShare: number;
  noVehicleShare: number;
  poverty: number;
  pipedWater: number;
  sanitation: number;
}

export interface LguSocio {
  households: number;
  household_size: number;
  cars: number;
  motorcycles: number;
  cars_per_1000: number;
  motorcycles_per_1000: number;
  households_car_share: number;
  households_motorcycle_only_share: number;
  households_no_vehicle_share: number;
  poverty_share: number;
  piped_water_share: number;
  sanitation_share: number;
}

export interface BuildingSocioMeta {
  source: string;
  note: string;
  barangays: string[];
  perBarangay: Array<BarangaySocio | null>;
  lgu: LguSocio;
  assumptions: string[];
}

export interface BuildingSocioTable {
  n: number;
  ids: Uint8Array;
  households: Uint16Array;
  cars: Uint16Array;
  motorcycles: Uint16Array;
  poverty: Uint8Array;
  noVehicle: Uint8Array;
  motoOnly: Uint8Array;
  car: Uint8Array;
  water: Uint8Array;
  sanitation: Uint8Array;
  meta: BuildingSocioMeta;
}

export interface BuildingSocio {
  households: number;
  cars: number;
  motorcycles: number;
  /** Probability a household here is below the poverty line (0-1). */
  poverty: number;
  /** Household shares (0-1): no vehicle, motorcycle only, at least one car. */
  noVehicleShare: number;
  motoOnlyShare: number;
  carShare: number;
  /** Probability of a level-3 (piped, in-house) water connection. */
  pipedWater: number;
  sanitation: number;
}

/** Copy a little-endian u16 column (the offset may be odd-aligned for typed-array views). */
function u16(buf: ArrayBuffer, offset: number, n: number): Uint16Array {
  const out = new Uint16Array(n);
  const dv = new DataView(buf, offset, n * 2);
  for (let i = 0; i < n; i += 1) out[i] = dv.getUint16(i * 2, true);
  return out;
}

export function parseBuildingSocio(buf: ArrayBuffer, meta: BuildingSocioMeta): BuildingSocioTable {
  const head = new Uint32Array(buf, 0, 4);
  if (head[0] !== BUILDING_SOCIO_MAGIC) throw new Error('Bad building_socio.bin magic');
  const n = head[2];
  const o = 16 + n * 16;
  const u8 = (k: number) => new Uint8Array(buf, o + 6 * n + k * n, n);
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    households: u16(buf, o, n),
    cars: u16(buf, o + 2 * n, n),
    motorcycles: u16(buf, o + 4 * n, n),
    poverty: u8(0),
    noVehicle: u8(1),
    motoOnly: u8(2),
    car: u8(3),
    water: u8(4),
    sanitation: u8(5),
    meta,
  };
}

export function socioIdAt(table: BuildingSocioTable, i: number): string {
  let hex = '';
  for (let k = 0; k < 16; k += 1) hex += table.ids[i * 16 + k].toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Whole-percent car-household share and poverty likelihood, for map colours; null when nobody lives there. */
export function socioPercents(table: BuildingSocioTable, i: number): { cs: number; pv: number } | null {
  if (table.households[i] === 0) return null;
  return { cs: Math.round(table.car[i] / 2.5), pv: Math.round(table.poverty[i] / 2.5) };
}

export function lookupBuildingSocio(table: BuildingSocioTable, gersId: string): BuildingSocio | null {
  const key = uuidBytes(gersId);
  if (!key) return null;
  let lo = 0;
  let hi = table.n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const o = mid * 16;
    let cmp = 0;
    for (let i = 0; i < 16 && cmp === 0; i += 1) cmp = table.ids[o + i] - key[i];
    if (cmp === 0) {
      return {
        households: table.households[mid] / 10,
        cars: table.cars[mid] / 100,
        motorcycles: table.motorcycles[mid] / 100,
        poverty: table.poverty[mid] / 250,
        noVehicleShare: table.noVehicle[mid] / 250,
        motoOnlyShare: table.motoOnly[mid] / 250,
        carShare: table.car[mid] / 250,
        pipedWater: table.water[mid] / 250,
        sanitation: table.sanitation[mid] / 250,
      };
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/** Lifts, taxis and habal-habal: households without the vehicle still make some car / motorcycle trips. */
const CAR_WITHOUT_CAR = 0.05;
const MOTO_WITHOUT_MOTO = 0.2;

/**
 * Home-end weights for car and motorcycle trips per simulation building (`gersIds`: 16 bytes per building,
 * dataset order): expected vehicles plus a small share of households for rides in others' vehicles.
 */
export function vehicleHomeWeights(table: BuildingSocioTable, gersIds: Uint8Array, count: number): { car: Float32Array; moto: Float32Array } {
  const car = new Float32Array(count);
  const moto = new Float32Array(count);
  for (let b = 0; b < count; b += 1) {
    const o = b * 16;
    let lo = 0;
    let hi = table.n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const m = mid * 16;
      let cmp = 0;
      for (let i = 0; i < 16 && cmp === 0; i += 1) cmp = table.ids[m + i] - gersIds[o + i];
      if (cmp === 0) {
        const hh = table.households[mid] / 10;
        car[b] = table.cars[mid] / 100 + CAR_WITHOUT_CAR * hh;
        moto[b] = table.motorcycles[mid] / 100 + MOTO_WITHOUT_MOTO * hh;
        break;
      }
      if (cmp < 0) lo = mid + 1;
      else hi = mid - 1;
    }
  }
  return { car, moto };
}

const cached = new Map<string, Promise<BuildingSocioTable | null>>();

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent. */
export function loadBuildingSocio(base: string, slug: string = PLACE_SLUG): Promise<BuildingSocioTable | null> {
  return cachedByPlace(cached, slug, async () => {
    try {
      const [b, j] = await Promise.all([
        fetch(`${base}${placeFile('building_socio.bin', slug)}`),
        fetch(`${base}${placeFile('building_socio.json', slug)}`),
      ]);
      if (!b.ok || !j.ok) return null;
      return parseBuildingSocio(await b.arrayBuffer(), (await j.json()) as BuildingSocioMeta);
    } catch {
      return null;
    }
  });
}
