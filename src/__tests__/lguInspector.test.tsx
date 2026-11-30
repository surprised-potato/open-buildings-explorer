import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LguInspector } from '../components/inspector/LguInspector';
import { TwinStoreProvider } from '../layers/registry';

const brgy = (name: string, building_count: number) => ({ name, building_count, population: building_count * 4 });

vi.mock('../utils/barangayData', async () => {
  const actual = await vi.importActual<typeof import('../utils/barangayData')>('../utils/barangayData');
  return {
    ...actual,
    loadBarangayBundle: async () => ({
      slug: 'test',
      place: { displayName: 'Testville', name: 'Testville', kind: 'city', population2020: 1000, bbox: [0, 0, 1, 1] },
      population: null,
      analytics: {
        generated_at: '2026-01-01',
        citywide: {
          barangays: 2, area_km2: 4, building_count: 300, footprint_m2: 0, built_coverage_pct: 5, est_gfa_m2: 0,
          commercial_count: 0, commercial_share_pct: 0, mixed_use_count: 0, residential_count: 300, industrial_count: 0,
          civic_edu_health_count: 0, poi_count: 0, mean_elev_m: 5, low_lying_pct: 12, green_space_pct: 0,
        },
        barangays: [brgy('Alpha', 100), brgy('Beta', 200)],
      },
      demographics: null, demand: null, typology: {}, landcover: null, property: null, electrification: null,
      firstSeen: null, manifest: null, zonal: null,
    }),
    barangayView: () => ({ population: 400, value: null, electricity: null }),
  };
});
vi.mock('../utils/buildingSocio', async () => {
  const actual = await vi.importActual<typeof import('../utils/buildingSocio')>('../utils/buildingSocio');
  return { ...actual, loadBuildingSocio: async () => null };
});

describe('LGU inspector', () => {
  it('shows the LGU numbers and opens a barangay from its list', async () => {
    const picked: string[] = [];
    render(
      createElement(
        TwinStoreProvider,
        null,
        createElement(LguInspector, { mode: 'overview', place: 'test', onSelectBarangay: (n: string) => picked.push(n) })
      )
    );
    await waitFor(() => expect(screen.getByText('2 barangays')).toBeTruthy());
    expect(screen.getByText('City')).toBeTruthy();
    expect(screen.getAllByText('Residents').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(picked).toEqual(['Alpha']);
  });
});
