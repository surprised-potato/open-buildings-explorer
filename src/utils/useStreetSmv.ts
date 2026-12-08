import { useEffect, useState } from 'react';
import { DATA_BASE } from './appBase';
import { PLACE_SLUG } from './place';
import { changePct, loadSmv, smvForStreet, type SmvFile } from './smv';

export interface StreetSmv {
  /** Median proposed 2028 value over the street's rows (₱/m²), and 2017's where listed. */
  smv2028: number;
  smv2017: number | null;
  changePct: number | null;
  /** Commercial sub-class when the street has a single one, else null. */
  subclass: string | null;
  /** Number of listed stretches of the street. */
  stretches: number;
}

/** The SMV file of a place, once loaded (null while loading and for LGUs without the schedule). */
export function useSmvFile(place: string = PLACE_SLUG): SmvFile | null {
  const [file, setFile] = useState<SmvFile | null>(null);
  useEffect(() => {
    let live = true;
    setFile(null);
    void loadSmv(DATA_BASE, place).then((f) => live && setFile(f));
    return () => {
      live = false;
    };
  }, [place]);
  return file;
}

/** Proposed 2028 SMV on a named street (road or building inspector); null when the place has none or no row matches. */
export function streetSmv(file: SmvFile | null, street: string | null | undefined, barangay?: string | null): StreetSmv | null {
  if (!file || !street) return null;
  const hit = smvForStreet(file, street, barangay ?? undefined);
  if (!hit) return null;
  const classes = new Set(hit.rows.map((r) => r.subclass));
  return {
    smv2028: hit.median2028,
    smv2017: hit.median2017,
    changePct: changePct(hit.median2017, hit.median2028),
    subclass: classes.size === 1 ? [...classes][0] : null,
    stretches: hit.rows.length,
  };
}

/** "₱44,900/m² · C-2 · +55% vs 2017 (proposed)". */
export function streetSmvText(s: StreetSmv): string {
  const parts = [`₱${Math.round(s.smv2028).toLocaleString('en-PH')}/m²${s.stretches > 1 ? ` (median of ${s.stretches} stretches)` : ''}`];
  if (s.subclass) parts.push(s.subclass);
  if (s.changePct !== null) parts.push(`${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(0)}% vs 2017`);
  return `${parts.join(' · ')} (proposed)`;
}
