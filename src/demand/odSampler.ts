/**
 * Trips for the browser simulation, sampled from the province travel model (scripts/model): the LGU's
 * subarea matrix demand_od.bin + demand_od.json. The browser no longer generates or distributes demand; it
 * only draws (purpose, mode, origin, destination, direction) for the current hour and places the ends.
 *
 * DMAT v1: header 8 x u32 [magic 'DMAT', version, nPurposes, nModes, nZones, nGateways, 0, 0], then float32
 * daily trips [purpose][mode][from][to] over zones (mobility_zones.json order) then gateways. Home-based
 * purposes are production -> attraction pairs: an outbound trip (from -> to) leaves in hour h with share
 * hourly[p].out[h], the return (to -> from) with share hourly[p].back[h]. NHB cells are one-way trips with
 * hourly[p].all[h].
 */

export const DMAT_MAGIC = 0x54414d44; // 'DMAT'

export interface DemandGateway {
  /** Node index in this LGU's mobility_network.bin. */
  node: number;
  lon: number;
  lat: number;
  daily_trips: number;
}

export interface DemandMatrixMeta {
  version: number;
  model: string;
  purposes: string[];
  modes: string[];
  zones: string[];
  gateways: DemandGateway[];
  hourly: Record<string, { out?: number[]; back?: number[]; all?: number[] }>;
  units: string;
}

export interface DemandMatrix {
  meta: DemandMatrixMeta;
  nPurposes: number;
  nModes: number;
  nZones: number;
  nGateways: number;
  /** nZones + nGateways */
  n: number;
  data: Float32Array;
}

export function parseDemandMatrix(buffer: ArrayBuffer, meta: DemandMatrixMeta): DemandMatrix {
  const view = new DataView(buffer);
  if (buffer.byteLength < 32 || view.getUint32(0, true) !== DMAT_MAGIC) throw new Error('Not a DMAT demand matrix');
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`Unsupported DMAT version ${version}`);
  const nPurposes = view.getUint32(8, true);
  const nModes = view.getUint32(12, true);
  const nZones = view.getUint32(16, true);
  const nGateways = view.getUint32(20, true);
  const n = nZones + nGateways;
  const len = nPurposes * nModes * n * n;
  if (buffer.byteLength < 32 + 4 * len) throw new Error('Truncated DMAT demand matrix');
  return { meta, nPurposes, nModes, nZones, nGateways, n, data: new Float32Array(buffer.slice(32, 32 + 4 * len)) };
}

export interface SampledTrip {
  /** Index into meta.purposes. */
  purpose: number;
  /** Index into meta.modes (the simulation's mode block order: walk, motorcycle, tricycle, car, puv). */
  mode: number;
  /** Origin / destination: 0..nZones-1 a zone, nZones.. a gateway. */
  from: number;
  to: number;
  /** True for the outbound leg of a home-based pair (home -> activity) or an NHB trip. */
  outbound: boolean;
  /** Home-based purpose (the PA pair has a home end). */
  homeBased: boolean;
}

interface HourTable {
  hour: number;
  cdf: Float64Array;
  personsPerHour: number;
  vehiclesPerHour: number;
}

/** Cumulative vehicle-weighted table over every (direction, purpose, mode, i, j) cell for one hour. */
export class OdSampler {
  private table: HourTable | null = null;
  private readonly occupancy: number[];
  private readonly hourStats: Array<{ persons: number; vehicles: number; vehByMode: number[] }>;
  readonly peakVehiclesPerHour: number;
  readonly peakPersonsPerHour: number;
  readonly peakHour: number;

  constructor(readonly dm: DemandMatrix, occupancyByMode: number[]) {
    this.occupancy = dm.meta.modes.map((_, m) => Math.max(1, occupancyByMode[m] ?? 1));
    this.hourStats = Array.from({ length: 24 }, (_, h) => this.totals(h));
    let best = 0;
    for (let h = 1; h < 24; h += 1) if (this.hourStats[h].vehicles > this.hourStats[best].vehicles) best = h;
    this.peakHour = best;
    this.peakVehiclesPerHour = this.hourStats[best].vehicles;
    this.peakPersonsPerHour = this.hourStats[best].persons;
  }

  private factor(p: number, kind: 'out' | 'back' | 'all', hour: number): number {
    const f = this.dm.meta.hourly[this.dm.meta.purposes[p]];
    return f?.[kind]?.[((hour % 24) + 24) % 24] ?? 0;
  }

  private isHomeBased(p: number): boolean {
    return this.dm.meta.purposes[p] !== 'nhb';
  }

  private totals(hour: number): { persons: number; vehicles: number; vehByMode: number[] } {
    const { nPurposes, nModes, n, data } = this.dm;
    let persons = 0;
    let vehicles = 0;
    const vehByMode = new Array(nModes).fill(0);
    const nn = n * n;
    for (let p = 0; p < nPurposes; p += 1) {
      const hb = this.isHomeBased(p);
      const f = hb ? this.factor(p, 'out', hour) + this.factor(p, 'back', hour) : this.factor(p, 'all', hour);
      for (let m = 0; m < nModes; m += 1) {
        let s = 0;
        const base = (p * nModes + m) * nn;
        for (let k = 0; k < nn; k += 1) s += data[base + k];
        persons += s * f;
        vehicles += (s * f) / this.occupancy[m];
        vehByMode[m] += (s * f) / this.occupancy[m];
      }
    }
    return { persons, vehicles, vehByMode };
  }

  /** Person and vehicle trips starting in the given hour (whole LGU subarea). */
  hourTotals(hour: number): { persons: number; vehicles: number; vehByMode: number[] } {
    return this.hourStats[((Math.floor(hour) % 24) + 24) % 24];
  }

  /** Vehicle trips starting this hour on the road (every mode except walking, mode 0). */
  roadVehiclesPerHour(hour: number): number {
    const v = this.hourTotals(hour).vehByMode;
    let s = 0;
    for (let m = 0; m < v.length; m += 1) if (this.dm.meta.modes[m] !== 'walk') s += v[m];
    return s;
  }

  /** Vehicle trips this hour relative to the peak hour (0..1): scales how many agents are on the map. */
  intensity(hour: number): number {
    return this.peakVehiclesPerHour > 0 ? this.hourTotals(hour).vehicles / this.peakVehiclesPerHour : 0;
  }

  private tableFor(hour: number): HourTable {
    const h = ((Math.floor(hour) % 24) + 24) % 24;
    if (this.table && this.table.hour === h) return this.table;
    const { nPurposes, nModes, n, data } = this.dm;
    const nn = n * n;
    const cells = nPurposes * nModes * nn;
    const cdf = new Float64Array(2 * cells);
    let acc = 0;
    for (let dir = 0; dir < 2; dir += 1) {
      for (let p = 0; p < nPurposes; p += 1) {
        const hb = this.isHomeBased(p);
        const f = hb ? this.factor(p, dir === 0 ? 'out' : 'back', h) : dir === 0 ? this.factor(p, 'all', h) : 0;
        for (let m = 0; m < nModes; m += 1) {
          const w = f / this.occupancy[m];
          const base = (p * nModes + m) * nn;
          const off = dir * cells + base;
          for (let k = 0; k < nn; k += 1) {
            acc += data[base + k] * w;
            cdf[off + k] = acc;
          }
        }
      }
    }
    const st = this.hourStats[h];
    this.table = { hour: h, cdf, personsPerHour: st.persons, vehiclesPerHour: st.vehicles };
    return this.table;
  }

  /** Draw one vehicle trip for this hour; null when the hour has no trips. */
  sample(hour: number, rng: () => number): SampledTrip | null {
    const t = this.tableFor(hour);
    const total = t.cdf[t.cdf.length - 1];
    if (!(total > 0)) return null;
    const x = rng() * total;
    let lo = 0;
    let hi = t.cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t.cdf[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    const { nModes, n, nPurposes } = this.dm;
    const nn = n * n;
    const cells = nPurposes * nModes * nn;
    const dir = lo >= cells ? 1 : 0;
    let k = lo - dir * cells;
    const p = Math.floor(k / (nModes * nn));
    k -= p * nModes * nn;
    const m = Math.floor(k / nn);
    k -= m * nn;
    const i = Math.floor(k / n);
    const j = k - i * n;
    const homeBased = this.isHomeBased(p);
    return dir === 0
      ? { purpose: p, mode: m, from: i, to: j, outbound: true, homeBased }
      : { purpose: p, mode: m, from: j, to: i, outbound: false, homeBased };
  }
}

export async function loadDemandMatrix(binUrl: string, jsonUrl: string, signal?: AbortSignal): Promise<DemandMatrix | null> {
  try {
    const [b, j] = await Promise.all([fetch(binUrl, { signal }), fetch(jsonUrl, { signal })]);
    if (!b.ok || !j.ok) return null;
    const [buf, meta] = await Promise.all([b.arrayBuffer(), j.json() as Promise<DemandMatrixMeta>]);
    return parseDemandMatrix(buf, meta);
  } catch {
    return null;
  }
}

/**
 * A flat matrix for synthetic test networks: `tripsPerPair` daily trips between every pair of zones (and,
 * unless `intrazonal` is false, inside each zone), split evenly over the modes, one home-based purpose with a flat hourly profile.
 * Not used for real places, which always read the travel model's matrices.
 */
export function uniformDemandMatrix(nZones: number, tripsPerPair = 100, intrazonal = true): DemandMatrix {
  const modes = ['walk', 'motorcycle', 'tricycle', 'car', 'puv'];
  const n = nZones;
  const data = new Float32Array(modes.length * n * n).fill(tripsPerPair / modes.length);
  if (!intrazonal) for (let m = 0; m < modes.length; m += 1) for (let i = 0; i < n; i += 1) data[m * n * n + i * n + i] = 0;
  const flat = Array.from({ length: 24 }, () => 1 / 24);
  return {
    meta: {
      version: 1,
      model: 'uniform-test',
      purposes: ['hbw'],
      modes,
      zones: Array.from({ length: n }, (_, i) => `zone${i}`),
      gateways: [],
      hourly: { hbw: { out: flat, back: flat } },
      units: 'test',
    },
    nPurposes: 1,
    nModes: modes.length,
    nZones: n,
    nGateways: 0,
    n,
    data,
  };
}
