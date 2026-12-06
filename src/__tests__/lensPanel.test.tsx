import { existsSync, readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { LensPanel } from '../components/inspector/LensPanel';
import { INDICATOR_BY_ID, formatIndicator } from '../indicators/registry';
import type { BarangayBundle } from '../utils/barangayData';
import { buildProvince, regionalInputs, type ProvinceData } from '../reports/units';

const readPath = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const read = <T,>(slug: string, f: string): T | null => readPath<T>(`public/data/${slug}/${f}`);
const files: Array<[keyof BarangayBundle, string]> = [
  ['analytics', 'barangay_analytics.json'], ['demographics', 'barangay_demographics.json'], ['demand', 'barangay_demand.json'],
  ['typology', 'barangay_typology.json'], ['landcover', 'barangay_landcover.json'], ['employment', 'barangay_employment.json'],
  ['property', 'barangay_property.json'], ['electrification', 'building_electrification.json'], ['firstSeen', 'building_first_seen.json'],
  ['population', 'building_population.json'], ['place', 'place.json'], ['manifest', 'manifest.json'], ['zonal', 'building_zonal.json'],
];
const bundle = (slug: string) => Object.fromEntries([['slug', slug], ...files.map(([k, f]) => [k, read(slug, f)])]) as unknown as BarangayBundle;

const slugs = (JSON.parse(readFileSync('public/data/places.json', 'utf8')) as { places: Array<{ slug: string }> }).places.map((p) => p.slug);
const province: ProvinceData = buildProvince(
  slugs.map(bundle),
  'Negros Occidental',
  regionalInputs(
    readPath('public/data/_region/power_use.json'),
    readPath('public/data/_region/road_inventory_index.json'),
    readPath('public/data/_region/travel_model_lgu_flows.json')
  )
);
const load = () => Promise.resolve(province);

describe('lens panel', () => {
  it('shows an LGU ranked among all LGUs, and switches lens', async () => {
    window.localStorage.removeItem('twin.inspectorLens');
    const mapped: string[] = [];
    render(createElement(LensPanel, { scope: { level: 'lgu', lgu: 'bacolod' }, load, onShowOnMap: (id: string) => mapped.push(id), mapped: 'growth' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'People & welfare' })).toBeTruthy());
    const list = screen.getByRole('list', { name: 'People & welfare indicators' });
    expect(within(list).getAllByText(`#1 of ${province.lgus.length}`).length).toBeGreaterThan(0); // largest population
    const bacolod = province.lgus.find((u) => u.lgu === 'bacolod')!;
    const pov = INDICATOR_BY_ID.get('poverty')!;
    expect(within(list).getByText(formatIndicator(pov, pov.get(bacolod)))).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Transport & mobility' }));
    const transport = screen.getByRole('list', { name: 'Transport & mobility indicators' });
    expect(within(transport).getByText('Road length')).toBeTruthy();
    expect(window.localStorage.getItem('twin.inspectorLens')).toBe('transport');
    fireEvent.click(screen.getByRole('button', { name: 'Show Road length on the map' }));
    expect(mapped).toEqual(['road-km']);
  });

  it('ranks a barangay among its LGU\'s barangays, and shows LGU-published figures as the LGU\'s', async () => {
    window.localStorage.setItem('twin.inspectorLens', 'people');
    const lgu = province.lgus.find((u) => u.lgu === 'bacolod')!;
    const b = lgu.children[0];
    render(createElement(LensPanel, { scope: { level: 'barangay', lgu: 'bacolod', barangay: b.name }, load }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'People & welfare indicators' })).toBeTruthy());
    const own = within(screen.getByRole('list', { name: 'People & welfare indicators' })).getAllByRole('listitem');
    expect(own.some((r) => r.textContent?.includes('Households in poverty'))).toBe(false);
    const ctx = within(screen.getByRole('list', { name: 'Published for a larger area' })).getAllByRole('listitem');
    const poverty = ctx.find((r) => r.textContent?.includes('Households in poverty'))!;
    const pov = INDICATOR_BY_ID.get('poverty')!;
    expect(poverty.textContent).toContain(lgu.name);
    expect(poverty.textContent).toContain(formatIndicator(pov, pov.get(lgu)));
    expect(poverty.textContent).toContain(`of ${province.lgus.length}`);
    const rows = screen.getAllByRole('listitem');
    const residents = rows.find((r) => r.textContent?.startsWith('Residents'))!;
    expect(residents.textContent).toContain(`of ${lgu.children.length}`);
    expect(residents.textContent).toContain('of LGU');
    // Transport road figures exist for LGUs only.
    expect(screen.queryByRole('tab', { name: 'Transport & mobility' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Transport & mobility' }));
    expect(screen.queryByText('Road length')).toBeNull();
  });

  it('shows the viewed indicator as ranked bars: icons pick it, forms switch it, percentile or value bars', async () => {
    window.localStorage.removeItem('twin.colorBy');
    const opened: string[] = [];
    const mapped: string[] = [];
    render(
      createElement(LensPanel, {
        scope: { level: 'lgu', lgu: 'bacolod' },
        load,
        lens: 'people',
        mapped: 'population',
        onShowOnMap: (id: string) => mapped.push(id),
        onSelectUnit: (u: { id: string }) => opened.push(u.id),
      })
    );
    await waitFor(() => expect(screen.getByRole('table', { name: /Residents/ })).toBeTruthy());
    expect(screen.queryByRole('tab', { name: 'People & welfare' })).toBeNull(); // fixed lens: no chips
    const rows = () => within(screen.getByRole('table', { name: /bars/ })).getAllByRole('row');
    expect(rows()).toHaveLength(province.lgus.length);
    const subject = rows().find((r) => r.classList.contains('subject'))!;
    expect(subject.textContent).toContain('Bacolod');
    expect(screen.getByText(/percentile/, { selector: '.lens-rank-summary' })).toBeTruthy();

    // Residents has two forms: Total and Per km².
    fireEvent.click(screen.getByRole('radio', { name: 'Per km²' }));
    expect(mapped).toEqual(['pop-density']);
    fireEvent.click(screen.getByRole('button', { name: 'Households in poverty' }));
    expect(mapped).toEqual(['pop-density', 'poverty']);

    const bar = () => subject.querySelector<HTMLElement>('.bar-rank-bar')!.style.width;
    const before = rows().find((r) => r.classList.contains('subject'))!.textContent;
    fireEvent.click(screen.getByRole('radio', { name: 'Value' }));
    expect(rows().find((r) => r.classList.contains('subject'))!.textContent).not.toBe(before);
    expect(window.localStorage.getItem('twin.colorBy')).toBe('value');
    expect(bar()).toBeTruthy();

    fireEvent.click(rows().find((r) => !r.classList.contains('subject'))!);
    expect(opened).toHaveLength(1);
  });
});
