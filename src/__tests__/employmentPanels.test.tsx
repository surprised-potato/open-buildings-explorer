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

const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const ayungon = employment.barangays.Ayungon as unknown as { cropland_ha: number; jobs: { total: number }; jobs_low: { total: number }; jobs_high: { total: number } };
const lguRange = (employment.lgu as unknown as { range: { low: { jobs: number }; high: { jobs: number } } }).range;

describe('employment inspector panels', () => {
  it('LGU tiles show modelled jobs with the sampling range and the farm share', () => {
    render(createElement(LguJobsTiles, { bundle }));
    expect(screen.getByText('Jobs (modelled)')).toBeTruthy();
    expect(screen.getByText(new RegExp(`Range ${n0(lguRange.low.jobs)}–${n0(lguRange.high.jobs)}`))).toBeTruthy();
    expect(screen.getByText('Farm and fishing jobs')).toBeTruthy();
  });

  it('LGU details list every sector and the most-jobs barangays', () => {
    render(createElement(LguJobsDetails, { bundle }));
    for (const label of ['Agriculture & forestry', 'Fishing', 'Industry', 'Services', 'Total']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    const top = Object.entries(employment.barangays).sort((a, b) => b[1].jobs.total - a[1].jobs.total)[0][0];
    expect(screen.getAllByText(top).length).toBeGreaterThan(0);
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
    expect(screen.getByText(new RegExp(`${n0(ayungon.jobs.total)} jobs, range ${n0(ayungon.jobs_low.total)}–${n0(ayungon.jobs_high.total)}`))).toBeTruthy();
    render(createElement(BarangayJobsDetails, { emp: view.employment! }));
    expect(screen.getByText('Cropland (WorldCover 2021)')).toBeTruthy();
    expect(screen.getAllByText(`${n0(ayungon.cropland_ha)} ha`).length).toBeGreaterThan(0);
  });
});
