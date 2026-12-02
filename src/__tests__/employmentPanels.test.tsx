import { existsSync, readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { BarangayBundle, BarangayEmploymentData } from '../utils/barangayData';
import { barangayView } from '../utils/barangayData';
import { BarangayJobsCard, BarangayJobsDetails, LguJobsDetails, LguJobsTiles } from '../components/inspector/EmploymentPanels';

const employment = JSON.parse(readFileSync('public/data/la-carlota/barangay_employment.json', 'utf8')) as BarangayEmploymentData;
const read = <T,>(f: string): T | null => (existsSync(`public/data/la-carlota/${f}`) ? (JSON.parse(readFileSync(`public/data/la-carlota/${f}`, 'utf8')) as T) : null);

const bundle = {
  slug: 'la-carlota',
  analytics: read('barangay_analytics.json'),
  demographics: read('barangay_demographics.json'),
  demand: null, typology: null, landcover: read('barangay_landcover.json'), employment,
  property: null, electrification: null, firstSeen: null, population: null, place: null, manifest: null, zonal: null,
} as unknown as BarangayBundle;

describe('employment inspector panels', () => {
  it('LGU tiles show modelled jobs with the sampling range and the farm share', () => {
    render(createElement(LguJobsTiles, { bundle }));
    expect(screen.getByText('Jobs (modelled)')).toBeTruthy();
    expect(screen.getByText(/Range 27,689–37,221/)).toBeTruthy();
    expect(screen.getByText('Farm and fishing jobs')).toBeTruthy();
  });

  it('LGU details list every sector and the most-jobs barangays', () => {
    render(createElement(LguJobsDetails, { bundle }));
    for (const label of ['Agriculture & forestry', 'Fishing', 'Industry', 'Services', 'Total']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.getByText('Barangay III')).toBeTruthy();
    expect(screen.getByText(/Modelled, not counted/)).toBeTruthy();
  });

  it('renders nothing when the employment file is missing', () => {
    const none = { ...bundle, employment: null } as BarangayBundle;
    const { container } = render(createElement(LguJobsTiles, { bundle: none }));
    expect(container.innerHTML).toBe('');
    expect(barangayView(none, 'Ayungon', 'psa').employment).toBeNull();
  });

  it('barangay card and details carry the barangay’s own numbers', () => {
    const view = barangayView(bundle, 'Ayungon', 'psa');
    render(createElement(BarangayJobsCard, { name: 'Ayungon', emp: view.employment! }));
    expect(screen.getByText(/1,495 jobs, range 1,204–1,817/)).toBeTruthy();
    render(createElement(BarangayJobsDetails, { emp: view.employment! }));
    expect(screen.getByText('Cropland (WorldCover 2021)')).toBeTruthy();
    expect(screen.getAllByText('401 ha').length).toBeGreaterThan(0);
  });
});
