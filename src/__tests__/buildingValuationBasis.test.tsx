import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildingInspector } from '../components/inspector/BuildingInspector';
import { TwinStoreProvider } from '../layers/registry';
import type { BuildingZonalEstimate } from '../utils/buildingZonal';
import { getValuationBasis, setValuationBasis } from '../utils/valuationBasis';

const valuation = {
  note: 'n',
  costSource: 'c',
  coverage: { residential: 0.6, commercial: 0.8, industrial: 0.6 },
  costPerM2: { residential: 10700, commercial: 15000, industrial: 8500 },
};
const BIR: BuildingZonalEstimate = { value: 42000, tier: 1, tierLabel: 'Street match in barangay', street: 'Gonzaga St', valuation };
const SMV: BuildingZonalEstimate = { value: 52600, tier: 1, tierLabel: 'SMV street row in barangay', street: 'Gonzaga St', valuation };

vi.mock('../utils/buildingZonal', async () => {
  const actual = await vi.importActual<typeof import('../utils/buildingZonal')>('../utils/buildingZonal');
  return {
    ...actual,
    loadBuildingZonal: async () => ({ kind: 'bir' }),
    loadBuildingSmv: async () => ({ kind: 'smv' }),
    lookupBuildingZonal: (t: { kind: string }) => (t.kind === 'smv' ? SMV : BIR),
  };
});

const mount = () =>
  render(
    createElement(
      TwinStoreProvider,
      null,
      createElement(BuildingInspector, {
        mode: 'details',
        props: { bclass: 'commercial' },
        gersId: '0f0e0d0c-0b0a-0908-0706-050403020100',
        place: 'bacolod',
        coords: [122.95, 10.67],
        groundElevation: null,
        record: null,
      })
    )
  );

afterEach(() => setValuationBasis('bir'));

describe('building value on BIR or SMV', () => {
  it('shows both land values and switches the basis', async () => {
    mount();
    await waitFor(() => expect(screen.getByText('Proposed 2028 SMV')).toBeTruthy());
    expect(screen.getByText('BIR zonal value')).toBeTruthy();
    const smvBtn = screen.getByRole('button', { name: 'SMV 2028 (proposed)' });
    expect(screen.getByRole('button', { name: 'BIR zonal' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(smvBtn);
    });
    expect(getValuationBasis()).toBe('smv');
    expect(screen.getByRole('button', { name: 'SMV 2028 (proposed)' }).getAttribute('aria-pressed')).toBe('true');
  });
});
