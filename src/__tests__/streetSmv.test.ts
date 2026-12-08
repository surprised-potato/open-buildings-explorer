import { describe, expect, it } from 'vitest';
import { streetSmv, streetSmvText } from '../utils/useStreetSmv';
import { normalizeStreet } from '../utils/streetNames';
import type { SmvFile, SmvUrbanRow } from '../utils/smv';

const row = (street: string, b: string[], v17: number | null, v28: number, sub = 'C-5'): SmvUrbanRow => ({
  street, from_to: '', barangays: b, barangays_raw: '', zone: null, smv2017: v17, subclass: sub, smv2028: v28, street_key: normalizeStreet(street),
});
const FILE = { urban: [row('Lacson Street', ['Barangay 1'], 20000, 40000), row('Lacson Street', ['Barangay 1'], 20000, 60000), row('Rizal St.', ['Barangay 2'], null, 7000, 'C-1')], subdivisions: [] } as unknown as SmvFile;

describe('streetSmv', () => {
  it('is null without a file, street or match', () => {
    expect(streetSmv(null, 'Lacson St')).toBeNull();
    expect(streetSmv(FILE, null)).toBeNull();
    expect(streetSmv(FILE, 'Nowhere Ave')).toBeNull();
  });
  it('takes the median across stretches', () => {
    const s = streetSmv(FILE, 'Lacson St.', 'Barangay 1')!;
    expect(s.smv2028).toBe(50000);
    expect(s.stretches).toBe(2);
    expect(s.changePct).toBe(150);
    expect(streetSmvText(s)).toContain('₱50,000/m²');
    expect(streetSmvText(s)).toContain('(proposed)');
  });
  it('omits change when 2017 is unlisted', () => {
    const t = streetSmvText(streetSmv(FILE, 'Rizal Street', 'Barangay 2')!);
    expect(t).toContain('C-1');
    expect(t).not.toContain('vs 2017');
  });
});
