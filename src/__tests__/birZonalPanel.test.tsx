import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BirZonalPanel } from '../components/inspector/BirZonalPanel';
import type { BirZonalFile } from '../utils/birZonal';

let file: BirZonalFile | null = null;
vi.mock('../utils/birZonal', async () => {
  const actual = await vi.importActual<typeof import('../utils/birZonal')>('../utils/birZonal');
  return { ...actual, loadBirZonal: async () => file };
});

const meta = { kind: 'city', name: 'Makati', displayName: 'Makati City', province: 'Metro Manila' } as never;

beforeEach(() => {
  file = {
    source: 'BIR',
    department_order: 'DO 1-2021',
    revision: '5th',
    effectivity: '2021-06-01',
    barangays: {
      Dasmariñas: [
        { street: 'ACACIA', vicinity: '', code: 'RR', group: 'residential', value: 300000, mapped: true },
        { street: 'AMORSOLO', vicinity: '', code: 'RR', group: 'residential', value: 275000, mapped: false },
        { street: 'PASAY ROAD', vicinity: 'Ayala to EDSA', code: 'CR', group: 'commercial', value: 500000, mapped: true },
      ],
      Empty: [],
    },
  };
});

describe('BirZonalPanel', () => {
  it('shows the tiles, summary, map coverage and rows', async () => {
    render(createElement(BirZonalPanel, { name: 'Dasmariñas', place: 't', meta }));
    await waitFor(() => expect(screen.getByText('ACACIA')).toBeTruthy());
    expect(screen.getByText('City of Makati')).toBeTruthy();
    expect(screen.getByText('₱300,000', { selector: '.insp-tile-value' })).toBeTruthy(); // median of 3
    expect(screen.getByText(/from ₱275,000 to ₱300,000 per m²/)).toBeTruthy();
    expect(screen.getByText(/Newest revision in force: 2021/)).toBeTruthy();
    expect(screen.getByText(/2 of its 3 streets are drawn on the map/)).toBeTruthy();
    expect(screen.getByText('PASAY ROAD')).toBeTruthy();
  });

  it('hides commercial rows with the residential filter', async () => {
    render(createElement(BirZonalPanel, { name: 'Dasmariñas', place: 't', meta }));
    await waitFor(() => expect(screen.getByText('PASAY ROAD')).toBeTruthy());
    fireEvent.click(screen.getByLabelText(/Only residential entries/));
    expect(screen.queryByText('PASAY ROAD')).toBeNull();
    expect(screen.getByText('AMORSOLO')).toBeTruthy();
  });

  it('says so when the barangay has no entries or the LGU has no file', async () => {
    const { unmount } = render(createElement(BirZonalPanel, { name: 'Empty', place: 't', meta }));
    await waitFor(() => expect(screen.getByText(/no entries for Empty/)).toBeTruthy());
    unmount();
    file = null;
    render(createElement(BirZonalPanel, { name: 'Dasmariñas', place: 'u', meta }));
    await waitFor(() => expect(screen.getByText(/no entries for Dasmariñas/)).toBeTruthy());
  });
});
