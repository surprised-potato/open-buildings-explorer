/**
 * Which land value the building inspector prices land with: the BIR zonal value (default) or the proposed SMV, where
 * the place has one. Shared by every inspector and kept across visits, so an assessor can switch once and click
 * through buildings.
 */
import { useSyncExternalStore } from 'react';

export type ValuationBasis = 'bir' | 'smv';

const KEY = 'obx.valuationBasis';
const listeners = new Set<() => void>();

function read(): ValuationBasis {
  try {
    return globalThis.localStorage?.getItem(KEY) === 'smv' ? 'smv' : 'bir';
  } catch {
    return 'bir';
  }
}

let current: ValuationBasis = read();

export function getValuationBasis(): ValuationBasis {
  return current;
}

export function setValuationBasis(basis: ValuationBasis): void {
  if (basis === current) return;
  current = basis;
  try {
    globalThis.localStorage?.setItem(KEY, basis);
  } catch {
    // private mode: keep it for this session only
  }
  listeners.forEach((l) => l());
}

export function useValuationBasis(): ValuationBasis {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getValuationBasis,
    getValuationBasis
  );
}

export const VALUATION_BASIS_LABEL: Record<ValuationBasis, string> = {
  bir: 'BIR zonal',
  smv: 'SMV 2028 (proposed)',
};
