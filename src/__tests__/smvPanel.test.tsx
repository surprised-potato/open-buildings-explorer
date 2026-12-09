import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SmvLguSection } from '../components/inspector/SmvLguSection';
import { SmvPanel } from '../components/inspector/SmvPanel';
import type { BirZonalFile } from '../utils/birZonal';
import type { SmvFile } from '../utils/smv';

let smv: SmvFile | null = null;
let bir: BirZonalFile | null = null;
vi.mock('../utils/smv', async () => {
  const actual = await vi.importActual<typeof import('../utils/smv')>('../utils/smv');
  return { ...actual, loadSmv: async () => smv };
});
vi.mock('../utils/birZonal', async () => {
  const actual = await vi.importActual<typeof import('../utils/birZonal')>('../utils/birZonal');
  return { ...actual, loadBirZonal: async () => bir };
});

const urban = (street: string, from_to: string, barangays: string[], smv2017: number | null, smv2028: number) => ({
  street, from_to, barangays, barangays_raw: '', zone: null, smv2017, subclass: 'C-3', smv2028, street_key: street.toUpperCase().replace(/ ST\.?$/, ''),
});

beforeEach(() => {
  smv = {
    meta: { source: 's', source_url: 'u', status: 'proposed', note: 'n', downloaded: '2026-12-09', agri_unit: 'PHP per hectare (assumed)', not_published: ['Residential sub-class 5 has no value in the source.'], counts: {} },
    subclass: { residential: { '1': 6500, '5': null }, commercial: { 'C-3': { smv2028: 38300, smv2017: 25000, change: '53%' } }, industrial: { '1': 12900 } },
    urban: [urban('Lacson St.', 'Lupit River - Lizares', ['Barangay 12'], 25000, 38300), urban('Rizal St.', 'A - B', ['Barangay 12'], null, 7000), urban('Other St.', 'C - D', ['Barangay 99'], 1000, 2000)],
    subdivisions: [{ name: 'ACCO', zone: 'X', barangays: ['Barangay 12'], smv2017: 1200, smv2028: 1920 }],
    agri: [{ class: 'Sugarland', subclass: '1st', smv2017: 330000, smv2028: 590000 }],
    buildings: [{ type_code: '1', type: 'Single-detached', subclass: 'V-A', cost_per_m2: 13500 }, { type_code: '4', type: 'Row house', subclass: 'V-A', cost_per_m2: 11200 }],
    accessories: [{ group: 'Decks', code: '', description: 'Roofed', value: 30, unit: 'percent of base cost' }],
    condos: [{ developer: 'SMDC', project: '', unit: 'FLEXI', floor_area_m2: 28.5, selling_price: 4480000, smv_per_m2: 157083 }],
    cemeteries: [{ park: 'Sacred Heart', category: 'Lawn Lots', item: '', size: null, smv2017: 11000, smv2028: 28751 }],
    banoceh: [{ street: 'BANOCEH', from_to: 'G - T', barangay: 'Estefania', subclass: 'C-13', smv2017: null, bir2023: null, smv2028: 4000 }],
  };
  bir = {
    source: 'BIR', department_order: null, revision: null, effectivity: '2023-11-01',
    barangays: { 'Barangay 12': [{ street: 'LACSON ST', vicinity: '', code: 'CR', group: 'commercial', value: 30000 }] },
  };
});

describe('SmvPanel', () => {
  it('shows the barangay\'s street rows with change and the BIR value, and the proposed caveat', async () => {
    render(createElement(SmvPanel, { name: 'Barangay 12', place: 'bacolod' }));
    await waitFor(() => expect(screen.getByText('Lacson St.')).toBeTruthy());
    expect(screen.getByText(/Proposed 2028 values, not yet adopted/)).toBeTruthy();
    expect(screen.getByText('+53%')).toBeTruthy(); // the row's change
    expect(screen.getByText(/2 rows · \+53% since 2017/)).toBeTruthy(); // the median tile
    expect(screen.getByText('+28% vs BIR')).toBeTruthy(); // 38,300 over 30,000 on the same street
    expect(screen.getByText('0.76×')).toBeTruthy(); // median 22,650 over the BIR commercial median
    expect(screen.getByText('new row')).toBeTruthy(); // Rizal has no 2017 value
    expect(screen.getByText('₱30,000')).toBeTruthy(); // BIR commercial on the same street
    expect(screen.queryByText('Other St.')).toBeNull(); // another barangay
    expect(screen.getByText('ACCO')).toBeTruthy();
  });

  it('says so when the barangay has no rows, and renders nothing without a schedule', async () => {
    const { unmount, container } = render(createElement(SmvPanel, { name: 'Barangay 1', place: 'bacolod' }));
    await waitFor(() => expect(screen.getByText(/lists no street rows or subdivisions for Barangay 1/)).toBeTruthy());
    unmount();
    smv = null;
    const second = render(createElement(SmvPanel, { name: 'Barangay 12', place: 'silay' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(second.container.textContent).toBe('');
    expect(container).toBeTruthy();
  });
});

describe('SmvPanel sorting', () => {
  it('sorts by value, change and street name', async () => {
    smv!.urban.push(urban('Araneta St.', 'E - F', ['Barangay 12'], 1000, 5000));
    render(createElement(SmvPanel, { name: 'Barangay 12', place: 'bacolod' }));
    await waitFor(() => expect(screen.getByText('Lacson St.')).toBeTruthy());
    const firstStreet = () => document.querySelector('.smv-table tbody tr td')?.textContent ?? '';
    expect(firstStreet()).toContain('Lacson St.'); // highest 2028 value first
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(firstStreet()).toContain('Araneta St.'); // +400%
    fireEvent.click(screen.getByRole('button', { name: 'Street' }));
    expect(firstStreet()).toContain('Araneta St.');
    fireEvent.click(screen.getByRole('button', { name: 'Value' }));
    expect(firstStreet()).toContain('Lacson St.');
  });
});

describe('SmvLguSection', () => {
  it('lists the schedules and switches the building type', async () => {
    render(createElement(SmvLguSection, { place: 'bacolod' }));
    await waitFor(() => expect(screen.getByText('Schedule of Market Values 2028 (proposed)')).toBeTruthy());
    expect(screen.getByText('Sub-class values (₱ per m²)')).toBeTruthy();
    expect(screen.getByText('Sugarland')).toBeTruthy();
    expect(screen.getAllByText('not published').length).toBeGreaterThan(0); // residential sub-class 5
    expect(screen.getByText('₱13,500')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '4' } });
    expect(screen.getByText('₱11,200')).toBeTruthy();
  });

  it('renders nothing for an LGU without the schedule', async () => {
    smv = null;
    const { container } = render(createElement(SmvLguSection, { place: 'silay' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});
