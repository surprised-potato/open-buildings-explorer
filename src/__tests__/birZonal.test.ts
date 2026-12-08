import { describe, expect, it } from 'vitest';
import { entriesToCsv, summarizeEntries, zonalDotColor, type BirZonalEntry } from '../utils/birZonal';

const row = (street: string, code: string, group: BirZonalEntry['group'], value: number, mapped?: boolean): BirZonalEntry => ({
  street,
  vicinity: '',
  code,
  group,
  value,
  mapped,
});

const rows = [
  row('ACACIA', 'RR', 'residential', 300000, true),
  row('ACACIA', 'CR', 'commercial', 500000, true),
  row('AMORSOLO', 'RR', 'residential', 275000, false),
  row('BANYAN', 'RR', 'residential', 300000, true),
];

describe('BIR zonal summary', () => {
  it('computes mean, median, extremes and the dominant code', () => {
    const s = summarizeEntries(rows);
    expect(s.entries).toBe(4);
    expect(s.mean).toBe(343750);
    expect(s.median).toBe(300000);
    expect(s.min).toBe(275000);
    expect(s.max).toBe(500000);
    expect(s.topCode).toBe('RR');
  });

  it('keeps only residential rows when asked', () => {
    const s = summarizeEntries(rows, true);
    expect(s.entries).toBe(3);
    expect(s.max).toBe(300000);
  });

  it('counts distinct streets and the ones drawn on the map', () => {
    const s = summarizeEntries(rows);
    expect(s.streets).toBe(3);
    expect(s.mappedStreets).toBe(2);
  });

  it('handles an empty barangay', () => {
    const s = summarizeEntries([]);
    expect(s).toMatchObject({ entries: 0, mean: null, median: null, topCode: null });
  });

  it('averages the two middle values for an even count', () => {
    expect(summarizeEntries([row('A', 'RR', 'residential', 100), row('B', 'RR', 'residential', 300)]).median).toBe(200);
  });
});

describe('zonal dot colour and CSV', () => {
  it('steps up with value', () => {
    expect(zonalDotColor(500)).not.toBe(zonalDotColor(25000));
    expect(zonalDotColor(25000)).toBe(zonalDotColor(1e7));
  });

  it('quotes cells that contain commas', () => {
    const csv = entriesToCsv([{ ...row('Rizal, Ext.', 'RR', 'residential', 1000), vicinity: 'A to B' }]);
    expect(csv.split('\n')).toEqual(['street,vicinity,class,group,php_per_sqm', '"Rizal, Ext.",A to B,RR,residential,1000']);
  });
});
