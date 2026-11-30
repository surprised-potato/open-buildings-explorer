import { describe, expect, it } from 'vitest';
import { facilitiesInBarangay, type HospitalCapacity, type SchoolCapacity } from '../utils/facilityCapacity';

const school = (name: string, total: number, barangay: string | null): SchoolCapacity => ({
  name,
  enrolment: { elementary: total },
  total,
  buildings: [name],
  barangay,
  source: { elementary: 'nosept 2020-2021' },
});
const hosp = (name: string, beds: number, barangay?: string): HospitalCapacity => ({
  name,
  level: 'Level 1',
  ownership: 'Government',
  beds,
  beds_source: 'test',
  barangay,
});

describe('facilitiesInBarangay', () => {
  const fc = {
    schools: { a: school('A ES', 300, 'Poblacion'), b: school('B NHS', 900, 'Poblacion'), c: school('C ES', 200, 'Other') },
    hospitals: { h: hosp('District Hospital', 50, 'Poblacion'), i: hosp('Clinic', 15, 'Other') },
  };

  it('lists the barangay schools largest first and totals pupils and beds', () => {
    const f = facilitiesInBarangay(fc, 'Poblacion');
    expect(f.schools.map((s) => s.name)).toEqual(['B NHS', 'A ES']);
    expect(f.pupils).toBe(1200);
    expect(f.hospitals.map((h) => h.name)).toEqual(['District Hospital']);
    expect(f.beds).toBe(50);
  });

  it('is empty for a barangay without facilities', () => {
    const f = facilitiesInBarangay(fc, 'Nowhere');
    expect(f).toEqual({ schools: [], hospitals: [], pupils: 0, beds: 0 });
  });
});
