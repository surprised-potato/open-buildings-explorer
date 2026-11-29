import type { DamType } from './types';

const PHP_PER_USD = 57.0;
const CRF_10PCT_25YR = 0.1102;

/** Screening-level CAPEX (PHP millions) and LCOE (PHP/kWh) for run-of-river mini/micro-hydro. */
export function estimateHydroEconomics(
  designKw: number,
  gwhYr: number,
  gridKm = 3.0
): { capexMPhp: number; lcoePhp: number } {
  if (!Number.isFinite(designKw) || designKw <= 0 || !Number.isFinite(gwhYr) || gwhYr <= 0) {
    return { capexMPhp: 0, lcoePhp: 0 };
  }
  const usdPerKw = designKw < 250 ? 4200 : designKw < 1500 ? 3400 : 2600;
  const gridUsd = Math.max(0, gridKm) * 85_000;
  const capexPhp = (designKw * usdPerKw + gridUsd) * PHP_PER_USD;
  const annualCost = capexPhp * (CRF_10PCT_25YR + 0.025);
  const lcoe = annualCost / (gwhYr * 1e6);
  return {
    capexMPhp: Math.round((capexPhp / 1e6) * 10) / 10,
    lcoePhp: Math.round(lcoe * 100) / 100,
  };
}

/** Screening-level CAPEX (PHP millions) and unit water cost (PHP/m^3) for bulk water intake. */
export function estimateBulkWaterEconomics(
  yieldMld: number,
  pipeKm = 5.0,
  gravity = true
): { capexMPhp: number; unitCostPhp: number } {
  if (!Number.isFinite(yieldMld) || yieldMld <= 0) {
    return { capexMPhp: 0, unitCostPhp: 0 };
  }
  const intakeTreatUsd = yieldMld * 550_000;
  const pipeUsd = Math.max(0, pipeKm) * 280_000 * Math.sqrt(Math.max(0.5, yieldMld / 10));
  const capexPhp = (intakeTreatUsd + pipeUsd) * PHP_PER_USD;
  const annualM3 = yieldMld * 1000 * 365;
  const annualCost = capexPhp * (CRF_10PCT_25YR + 0.04);
  const unitCost = annualCost / annualM3 + (gravity ? 0 : 4.5);
  return {
    capexMPhp: Math.round((capexPhp / 1e6) * 10) / 10,
    unitCostPhp: Math.round(unitCost * 100) / 100,
  };
}

/** Screening-level CAPEX (PHP millions) and storage unit cost (PHP/m^3) for a small impounding dam. */
export function estimateDamEconomics(
  fillVolumeM3: number,
  storageMcm: number,
  damType: DamType
): { capexMPhp: number; costPerM3Php: number } {
  if (!Number.isFinite(fillVolumeM3) || fillVolumeM3 <= 0) {
    return { capexMPhp: 0, costPerM3Php: 0 };
  }
  // Earthfill ~PHP 1,400/m^3 compacted fill; Concrete gravity/RCC ~PHP 5,800/m^3; +35% spillway/appurtenances
  const unitFillPhp = damType === 'concrete' ? 5800 : 1400;
  const capexPhp = fillVolumeM3 * unitFillPhp * 1.35;
  const storageM3 = Math.max(0, storageMcm * 1e6);
  return {
    capexMPhp: Math.round((capexPhp / 1e6) * 10) / 10,
    costPerM3Php: storageM3 > 0 ? Math.round((capexPhp / storageM3) * 10) / 10 : 0,
  };
}
