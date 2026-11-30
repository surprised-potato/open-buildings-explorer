/** School enrolment and hospital beds per building (facility_capacity.json, written by
 *  scripts/estimate_facility_capacity.py from NOSEPT 2022 DepEd enrolment and hospital tables). */

import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';

export interface SchoolCapacity {
  name: string;
  enrolment: Partial<Record<'kinder' | 'elementary' | 'jhs' | 'shs', number>>;
  total: number;
  buildings: string[];
  barangay: string | null;
  source: Record<string, string>;
}

export interface HospitalCapacity {
  name: string;
  poi_name?: string;
  level: string | null;
  ownership: string | null;
  beds: number;
  beds_source: string;
  barangay?: string;
}

export interface FacilityCapacity {
  source: string;
  note: string;
  schools: Record<string, SchoolCapacity>;
  hospitals: Record<string, HospitalCapacity>;
  /** School building id for every building of a multi-building school. */
  schoolOf: Map<string, string>;
}

export const SCHOOL_LEVEL_LABELS: Record<string, string> = {
  kinder: 'Kindergarten',
  elementary: 'Elementary',
  jhs: 'Junior high',
  shs: 'Senior high',
};

const cached = new Map<string, Promise<FacilityCapacity | null>>();

export function loadFacilityCapacity(base: string, slug: string = PLACE_SLUG): Promise<FacilityCapacity | null> {
  return cachedByPlace(cached, slug, async () => {
    try {
      const res = await fetch(`${base}${placeFile('facility_capacity.json', slug)}`);
      if (!res.ok) return null;
      const doc = (await res.json()) as Omit<FacilityCapacity, 'schoolOf'>;
      const schoolOf = new Map<string, string>();
      for (const [main, s] of Object.entries(doc.schools)) {
        for (const b of s.buildings) schoolOf.set(b, main);
        schoolOf.set(main, main);
      }
      return { ...doc, schoolOf };
    } catch {
      return null;
    }
  });
}

export function lookupFacility(
  fc: FacilityCapacity,
  gersId: string
): { school: SchoolCapacity | null; hospital: HospitalCapacity | null } {
  const main = fc.schoolOf.get(gersId);
  return { school: main ? fc.schools[main] ?? null : null, hospital: fc.hospitals[gersId] ?? null };
}

export interface BarangayFacilities {
  schools: SchoolCapacity[];
  hospitals: HospitalCapacity[];
  pupils: number;
  beds: number;
}

/** A barangay's schools (largest first) and hospitals (most beds first), with totals. */
export function facilitiesInBarangay(fc: Pick<FacilityCapacity, 'schools' | 'hospitals'>, barangay: string): BarangayFacilities {
  const schools = Object.values(fc.schools)
    .filter((s) => s.barangay === barangay)
    .sort((a, b) => b.total - a.total);
  const hospitals = Object.values(fc.hospitals)
    .filter((h) => h.barangay === barangay)
    .sort((a, b) => b.beds - a.beds);
  return {
    schools,
    hospitals,
    pupils: schools.reduce((s, x) => s + x.total, 0),
    beds: hospitals.reduce((s, x) => s + x.beds, 0),
  };
}
