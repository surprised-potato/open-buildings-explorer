import { computePathLengthMeters } from '../utils/geometry';
import type {
  BankSide,
  DamGridMeta,
  HydroLayoutResult,
  HydroProfileSample,
  TurbineType,
  WatershedGrids,
} from './types';

const G = 9.81;
const RHO = 1000;
const ETA_HYDRO = 0.76; // Calibrated to Maragandang 2 MHPP Feasibility Study
const DARCY_F = 0.018;
const PHP_PER_USD = 57.0;
const CRF_10PCT_25YR = 0.1102;

function sampleGrid(data: Int16Array, meta: DamGridMeta, lon: number, lat: number): number | null {
  const [west, south, east, north] = meta.bbox;
  if (lon < west || lon > east || lat < south || lat > north) return null;
  const u = (lon - west) / (east - west);
  const v = (north - lat) / (north - south);
  const fx = Math.max(0, Math.min(meta.width - 1, u * (meta.width - 1)));
  const fy = Math.max(0, Math.min(meta.height - 1, v * (meta.height - 1)));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(meta.width - 1, x0 + 1);
  const y1 = Math.min(meta.height - 1, y0 + 1);
  const dx = fx - x0;
  const dy = fy - y0;
  const corners = [
    { raw: data[y0 * meta.width + x0], w: (1 - dx) * (1 - dy) },
    { raw: data[y0 * meta.width + x1], w: dx * (1 - dy) },
    { raw: data[y1 * meta.width + x0], w: (1 - dx) * dy },
    { raw: data[y1 * meta.width + x1], w: dx * dy },
  ];
  let sum = 0;
  let wSum = 0;
  for (const c of corners) {
    if (c.raw === meta.nodata) continue;
    sum += c.raw * meta.scale * c.w;
    wSum += c.w;
  }
  return wSum > 0 ? sum / wSum : null;
}

function lonLatToRC(meta: DamGridMeta, lon: number, lat: number): [number, number] {
  const [west, south, east, north] = meta.bbox;
  const c = Math.round(((lon - west) / (east - west)) * (meta.width - 1));
  const r = Math.round(((north - lat) / (north - south)) * (meta.height - 1));
  return [
    Math.max(0, Math.min(meta.height - 1, r)),
    Math.max(0, Math.min(meta.width - 1, c)),
  ];
}

function rcToLonLat(meta: DamGridMeta, r: number, c: number): [number, number] {
  const [west, south, east, north] = meta.bbox;
  const lon = west + (c / (meta.width - 1)) * (east - west);
  const lat = north - (r / (meta.height - 1)) * (north - south);
  return [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5];
}

/** Turbine selection matching the standard Q-H domains (Figure 7-6 of Maragandang 2 FS). */
export function selectTurbine(netHeadM: number, designFlowCms: number): TurbineType {
  if (netHeadM >= 100 && designFlowCms < 4.0) return 'Pelton';
  if (netHeadM >= 35 && designFlowCms >= 1.2) return 'Francis';
  if (netHeadM >= 65) return 'Francis';
  if (netHeadM < 30 && designFlowCms >= 2.5) return 'Kaplan';
  return 'Crossflow';
}

/** Size steel penstock diameter, friction headloss, hoop-stress thickness, and steel tonnage. */
export function sizePenstock(
  designFlowCms: number,
  grossHeadM: number,
  penstockLengthM: number
): {
  diameterM: number;
  velocityMs: number;
  frictionLossM: number;
  thicknessMm: number;
  steelTons: number;
} {
  // Target economic velocity ~3.0 m/s -> D = sqrt(4Q / (pi * v)), snapped to 50 mm increments
  const q = Math.max(0.05, designFlowCms);
  const rawD = Math.sqrt((4 * q) / (Math.PI * 3.0));
  const diameterM = Math.max(0.25, Math.min(2.4, Math.ceil(rawD * 20) / 20));
  const area = (Math.PI * diameterM * diameterM) / 4;
  const velocityMs = q / area;
  // Darcy-Weisbach friction + 15% minor bend/valve losses
  const hf = DARCY_F * (penstockLengthM / diameterM) * ((velocityMs * velocityMs) / (2 * G));
  const frictionLossM = hf * 1.15;

  // Barlow hoop stress with 1.25x water-hammer surge, sigma_a = 140 MPa, +2 mm corrosion allowance
  const surgeHead = Math.max(10, grossHeadM * 1.25);
  const pressurePa = RHO * G * surgeHead;
  const tMeters = (pressurePa * diameterM) / (2 * 140e6);
  const thicknessMm = Math.max(6, Math.ceil(tMeters * 1000 + 2));
  // Steel density 7,850 kg/m^3; average thickness ~75% of max bottom thickness (tapered penstock)
  const avgT = (thicknessMm * 0.75) / 1000;
  const steelKg = Math.PI * diameterM * avgT * penstockLengthM * 7850;
  return {
    diameterM: Math.round(diameterM * 100) / 100,
    velocityMs: Math.round(velocityMs * 100) / 100,
    frictionLossM: Math.round(frictionLossM * 10) / 10,
    thicknessMm,
    steelTons: Math.round((steelKg / 1000) * 10) / 10,
  };
}

/**
 * Find a contour-following headrace path on the 90 m bare-earth grid using bounded Dijkstra
 * from weir -> forebay, penalizing elevation deviation from a gentle 0.35% downward grade.
 */
function routeContourHeadrace(
  fabdem: Int16Array,
  meta: DamGridMeta,
  weirCoord: [number, number],
  forebayCoord: [number, number],
  weirElevM: number
): [number, number][] {
  const [sr, sc] = lonLatToRC(meta, weirCoord[0], weirCoord[1]);
  const [tr, tc] = lonLatToRC(meta, forebayCoord[0], forebayCoord[1]);
  if (sr === tr && sc === tc) return [weirCoord, forebayCoord];

  const pad = 14;
  const rMin = Math.max(0, Math.min(sr, tr) - pad);
  const rMax = Math.min(meta.height - 1, Math.max(sr, tr) + pad);
  const cMin = Math.max(0, Math.min(sc, tc) - pad);
  const cMax = Math.min(meta.width - 1, Math.max(sc, tc) + pad);
  const subW = cMax - cMin + 1;
  const subH = rMax - rMin + 1;
  const n = subW * subH;
  if (n > 25000) return [weirCoord, forebayCoord];

  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);

  const toIdx = (r: number, c: number) => (r - rMin) * subW + (c - cMin);
  const startIdx = toIdx(sr, sc);
  const goalIdx = toIdx(tr, tc);
  dist[startIdx] = 0;

  // Simple binary min-heap for fast Dijkstra (< 5 ms)
  const heapIdx: number[] = [startIdx];
  const heapCost: number[] = [0];
  const push = (idx: number, cost: number) => {
    heapIdx.push(idx);
    heapCost.push(cost);
    let i = heapIdx.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapCost[p] <= heapCost[i]) break;
      [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
      [heapCost[p], heapCost[i]] = [heapCost[i], heapCost[p]];
      i = p;
    }
  };
  const pop = (): number => {
    const top = heapIdx[0];
    const lastI = heapIdx.pop()!;
    const lastC = heapCost.pop()!;
    if (heapIdx.length > 0) {
      heapIdx[0] = lastI;
      heapCost[0] = lastC;
      let i = 0;
      const len = heapIdx.length;
      while (true) {
        let s = i;
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        if (l < len && heapCost[l] < heapCost[s]) s = l;
        if (r < len && heapCost[r] < heapCost[s]) s = r;
        if (s === i) break;
        [heapIdx[s], heapIdx[i]] = [heapIdx[i], heapIdx[s]];
        [heapCost[s], heapCost[i]] = [heapCost[i], heapCost[s]];
        i = s;
      }
    }
    return top;
  };

  const totalChord = Math.max(1, Math.hypot(tr - sr, tc - sc));
  const dirs = [
    [-1, 0, 1],
    [1, 0, 1],
    [0, -1, 1],
    [0, 1, 1],
    [-1, -1, 1.414],
    [-1, 1, 1.414],
    [1, -1, 1.414],
    [1, 1, 1.414],
  ];

  while (heapIdx.length > 0) {
    const u = pop();
    if (visited[u]) continue;
    visited[u] = 1;
    if (u === goalIdx) break;

    const ur = Math.floor(u / subW) + rMin;
    const uc = (u % subW) + cMin;
    const uCost = dist[u];

    for (const [dr, dc, stepFactor] of dirs) {
      const nr = ur + dr;
      const nc = uc + dc;
      if (nr < rMin || nr > rMax || nc < cMin || nc > cMax) continue;
      const v = toIdx(nr, nc);
      if (visited[v]) continue;

      const raw = fabdem[nr * meta.width + nc];
      if (raw === meta.nodata) continue;
      const z = raw * meta.scale;
      // Target contour elevation drops gently at ~0.35% along chord
      const prog = Math.min(1, Math.hypot(nr - sr, nc - sc) / totalChord);
      const targetZ = weirElevM - prog * totalChord * meta.cell_m * 0.0035;
      const zErr = z - targetZ;
      // Penalize going uphill above weir (deep tunnel/cut) and dropping too far below contour (lost head)
      const elevPenalty = zErr > 0 ? zErr * 4.5 : Math.abs(zErr) * 3.0;
      const edgeCost = stepFactor * meta.cell_m + elevPenalty * 14.0;
      const cand = uCost + edgeCost;
      if (cand < dist[v]) {
        dist[v] = cand;
        prev[v] = u;
        push(v, cand);
      }
    }
  }

  if (prev[goalIdx] === -1) return [weirCoord, forebayCoord];

  const path: [number, number][] = [];
  let cur = goalIdx;
  while (cur !== -1) {
    const r = Math.floor(cur / subW) + rMin;
    const c = (cur % subW) + cMin;
    path.push(rcToLonLat(meta, r, c));
    cur = prev[cur];
  }
  path.reverse();
  path[0] = weirCoord;
  path[path.length - 1] = forebayCoord;
  return path;
}

/**
 * Evaluate a bank (left or right) to find the best forebay spur above the powerhouse
 * that preserves gross head while minimizing penstock length.
 */
function pickForebayOnBank(
  fabdem: Int16Array,
  meta: DamGridMeta,
  weirCoord: [number, number],
  powerhouseCoord: [number, number],
  weirElevM: number,
  bank: 'left' | 'right'
): { coord: [number, number]; elevM: number; score: number } {
  const dx = powerhouseCoord[0] - weirCoord[0];
  const dy = powerhouseCoord[1] - weirCoord[1];
  const chordDeg = Math.hypot(dx, dy) || 1e-5;
  // Perpendicular unit vector (left = +1, right = -1)
  const sign = bank === 'left' ? 1 : -1;
  const nx = (sign * -dy) / chordDeg;
  const ny = (sign * dx) / chordDeg;

  let best = {
    coord: [
      weirCoord[0] + dx * 0.65 + nx * 0.002,
      weirCoord[1] + dy * 0.65 + ny * 0.002,
    ] as [number, number],
    elevM: weirElevM - 4,
    score: -Infinity,
  };

  // Search candidate forebay spurs 55%–92% of the way toward the powerhouse, offset 120 m–850 m onto the valley wall
  for (const along of [0.55, 0.65, 0.75, 0.84, 0.91]) {
    for (const offM of [120, 220, 340, 480, 650, 850]) {
      const offDeg = offM / 111320;
      const lon = weirCoord[0] + dx * along + nx * offDeg;
      const lat = weirCoord[1] + dy * along + ny * offDeg;
      const z = sampleGrid(fabdem, meta, lon, lat);
      if (z === null) continue;
      // Forebay must sit below weir (gravity headrace) and near weir contour
      const dropFromWeir = weirElevM - z;
      if (dropFromWeir < 1.5 || dropFromWeir > 35) continue;
      const penLen = computePathLengthMeters([[lon, lat], powerhouseCoord]);
      const headPreserved = z - (sampleGrid(fabdem, meta, powerhouseCoord[0], powerhouseCoord[1]) ?? 0);
      if (headPreserved < 10) continue;
      // Maximize preserved head per meter of penstock (steep spur near powerhouse)
      const score = headPreserved * 1.4 - penLen * 0.08 - Math.abs(dropFromWeir - 5) * 1.2;
      if (score > best.score) {
        best = {
          coord: [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5],
          elevM: Math.round(z * 10) / 10,
          score,
        };
      }
    }
  }

  return best;
}

export interface HydroLayoutOptions {
  bank?: BankSide;
  gridKm?: number;
}

/**
 * Synthesize a complete Run-of-River mini-hydro civil layout (Weir -> Contour Headrace ->
 * Forebay -> Steep-Spur Penstock -> Flood-Safe Powerhouse) from two endpoints on the bare-earth DEM.
 */
export function optimizeHydroLayout(
  grids: WatershedGrids,
  weirCoord: [number, number],
  powerhouseCoord: [number, number],
  designFlowCms: number,
  firmFlowCms: number,
  options: HydroLayoutOptions = {}
): HydroLayoutResult | null {
  const { meta, fabdem, gedtm30 } = grids;
  const rawZWeir = sampleGrid(fabdem, meta, weirCoord[0], weirCoord[1]);
  const rawZPh = sampleGrid(fabdem, meta, powerhouseCoord[0], powerhouseCoord[1]);
  if (rawZWeir === null || rawZPh === null) return null;

  // Ensure weir is always the higher point (auto-swap if user clicked powerhouse first)
  let wCoord = weirCoord;
  let phCoord = powerhouseCoord;
  let zWeir = rawZWeir;
  let zPh = rawZPh;
  if (zPh > zWeir) {
    [wCoord, phCoord] = [phCoord, wCoord];
    [zWeir, zPh] = [zPh, zWeir];
  }

  const chordM = computePathLengthMeters([wCoord, phCoord]);
  if (chordM < 80 || zWeir - zPh < 8) return null;

  const bankPref = options.bank ?? 'auto';
  const leftFb = pickForebayOnBank(fabdem, meta, wCoord, phCoord, zWeir, 'left');
  const rightFb = pickForebayOnBank(fabdem, meta, wCoord, phCoord, zWeir, 'right');
  const chosenBank: 'left' | 'right' =
    bankPref === 'left'
      ? 'left'
      : bankPref === 'right'
        ? 'right'
        : leftFb.score >= rightFb.score
          ? 'left'
          : 'right';
  const forebay = chosenBank === 'left' ? leftFb : rightFb;

  const headracePath = routeContourHeadrace(fabdem, meta, wCoord, forebay.coord, zWeir);
  const penstockPath: [number, number][] = [forebay.coord, phCoord];

  const headraceLengthM = Math.round(computePathLengthMeters(headracePath));
  const penstockLengthM = Math.round(computePathLengthMeters(penstockPath));

  // Flood-safe powerhouse bench sits +4 m above thalweg (tailrace clearance)
  const powerhouseElevM = Math.round((zPh + 4.0) * 10) / 10;
  const weirElevM = Math.round(zWeir * 10) / 10;
  const grossHeadM = Math.max(5, Math.round((weirElevM - powerhouseElevM) * 10) / 10);

  // Cross-DEM head uncertainty (FABDEM vs GEDTM-30)
  const gzWeir = sampleGrid(gedtm30, meta, wCoord[0], wCoord[1]) ?? zWeir;
  const gzPh = sampleGrid(gedtm30, meta, phCoord[0], phCoord[1]) ?? zPh;
  const crossDemHeadDeltaM = Math.round(Math.abs((zWeir - zPh) - (gzWeir - gzPh)) * 10) / 10;

  // Hydraulic losses: gentle 0.35% headrace slope loss + Darcy-Weisbach penstock friction
  const headraceLossM = Math.round(Math.min(grossHeadM * 0.15, headraceLengthM * 0.0035) * 10) / 10;
  const forebayElevM = Math.round((weirElevM - headraceLossM) * 10) / 10;
  const pen = sizePenstock(designFlowCms, Math.max(5, forebayElevM - powerhouseElevM), penstockLengthM);
  const netHeadM = Math.max(3, Math.round((grossHeadM - headraceLossM - pen.frictionLossM) * 10) / 10);

  const turbineType = selectTurbine(netHeadM, designFlowCms);
  const designKw = Math.round(ETA_HYDRO * G * designFlowCms * netHeadM);
  const firmKw = Math.round(ETA_HYDRO * G * firmFlowCms * netHeadM);
  const gwhYr = Math.round(((designKw * 0.56 * 8760) / 1e6) * 100) / 100;

  // Component-level screening CAPEX (PHP):
  // - Weir + intake + desander + forebay: ~PHP 28M + 0.015M/kW
  // - Headrace canal/pipe: ~PHP 18,000/m
  // - Penstock steel fabricated & installed: ~PHP 195,000/ton
  // - Powerhouse + electro-mechanical + grid-tie: ~$1,650/kW + $85k/km grid
  const gridKm = options.gridKm ?? 2.5;
  const civilWeirPhp = 22e6 + designKw * 14_000;
  const headracePhp = headraceLengthM * 18_000;
  const penstockPhp = pen.steelTons * 195_000;
  const emAndGridPhp = (designKw * 1650 + gridKm * 85_000) * PHP_PER_USD;
  const capexPhp = civilWeirPhp + headracePhp + penstockPhp + emAndGridPhp;
  const annualCost = capexPhp * (CRF_10PCT_25YR + 0.025);
  const lcoePhp = gwhYr > 0 ? Math.round((annualCost / (gwhYr * 1e6)) * 100) / 100 : 0;

  // Build longitudinal profile along headrace + penstock for SVG chart
  const profile: HydroProfileSample[] = [];
  let cumDist = 0;
  for (let i = 0; i < headracePath.length; i += 1) {
    const pt = headracePath[i];
    if (i > 0) cumDist += computePathLengthMeters([headracePath[i - 1], pt]);
    const frac = headraceLengthM > 0 ? Math.min(1, cumDist / headraceLengthM) : 0;
    const zg = sampleGrid(fabdem, meta, pt[0], pt[1]) ?? weirElevM;
    const zged = sampleGrid(gedtm30, meta, pt[0], pt[1]) ?? zg;
    profile.push({
      distM: Math.round(cumDist),
      lon: pt[0],
      lat: pt[1],
      zGround: Math.round(zg * 10) / 10,
      zGedtm: Math.round(zged * 10) / 10,
      zPipe: Math.round((weirElevM - frac * headraceLossM) * 10) / 10,
      segment: 'headrace',
    });
  }
  const penSteps = Math.max(8, Math.min(28, Math.ceil(penstockLengthM / 50)));
  for (let k = 1; k <= penSteps; k += 1) {
    const t = k / penSteps;
    const lon = forebay.coord[0] + (phCoord[0] - forebay.coord[0]) * t;
    const lat = forebay.coord[1] + (phCoord[1] - forebay.coord[1]) * t;
    const zg = sampleGrid(fabdem, meta, lon, lat) ?? powerhouseElevM;
    const zged = sampleGrid(gedtm30, meta, lon, lat) ?? zg;
    profile.push({
      distM: Math.round(headraceLengthM + t * penstockLengthM),
      lon,
      lat,
      zGround: Math.round(zg * 10) / 10,
      zGedtm: Math.round(zged * 10) / 10,
      zPipe: Math.round((forebayElevM - t * (forebayElevM - powerhouseElevM)) * 10) / 10,
      segment: 'penstock',
    });
  }

  return {
    weirCoord: wCoord,
    weirElevM,
    forebayCoord: forebay.coord,
    forebayElevM,
    powerhouseCoord: phCoord,
    powerhouseElevM,
    chosenBank,
    headracePath,
    penstockPath,
    profile,
    headraceLengthM,
    penstockLengthM,
    grossHeadM,
    headraceLossM,
    frictionLossM: pen.frictionLossM,
    netHeadM,
    crossDemHeadDeltaM,
    designFlowCms: Math.round(designFlowCms * 100) / 100,
    firmFlowCms: Math.round(firmFlowCms * 100) / 100,
    penstockDiameterM: pen.diameterM,
    penstockVelocityMs: pen.velocityMs,
    penstockThicknessMm: pen.thicknessMm,
    penstockSteelTons: pen.steelTons,
    turbineType,
    designKw,
    firmKw,
    gwhYr,
    capexMPhp: Math.round((capexPhp / 1e6) * 10) / 10,
    lcoePhp,
  };
}
