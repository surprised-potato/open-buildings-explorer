import { existsSync, readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { RankingsView } from '../components/reports/RankingsView';
import { classOf, quantileBreaks, rankingColumns, rankingCsv, rankingTable, sortRows } from '../indicators/rankings';
import { INDICATOR_BY_ID } from '../indicators/registry';
import type { BarangayBundle } from '../utils/barangayData';
import { buildProvince, regionalInputs } from '../reports/units';

const readPath = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const files: Array<[keyof BarangayBundle, string]> = [
  ['analytics', 'barangay_analytics.json'], ['demographics', 'barangay_demographics.json'], ['demand', 'barangay_demand.json'],
  ['typology', 'barangay_typology.json'], ['landcover', 'barangay_landcover.json'], ['employment', 'barangay_employment.json'],
  ['property', 'barangay_property.json'], ['electrification', 'building_electrification.json'], ['firstSeen', 'building_first_seen.json'],
  ['population', 'building_population.json'], ['place', 'place.json'], ['manifest', 'manifest.json'], ['zonal', 'building_zonal.json'],
];
const bundle = (slug: string) =>
  Object.fromEntries([['slug', slug], ...files.map(([k, f]) => [k, readPath(`public/data/${slug}/${f}`)])]) as unknown as BarangayBundle;
const slugs = (JSON.parse(readFileSync('public/data/places.json', 'utf8')) as { places: Array<{ slug: string }> }).places.map((p) => p.slug);
const province = buildProvince(
  slugs.map(bundle),
  'Negros Occidental',
  regionalInputs(
    readPath('public/data/_region/power_use.json'),
    readPath('public/data/_region/road_inventory_index.json'),
    readPath('public/data/_region/travel_model_lgu_flows.json'),
    readPath('public/data/_region/building_socio_summary.json')
  )
);

describe('rankings table', () => {
  it('puts ranked columns first and ranks only where rankAt allows', () => {
    const cols = rankingColumns('economy');
    const firstUnranked = cols.findIndex((c) => !c.rankAt.includes('lgu'));
    expect(cols.slice(firstUnranked).every((c) => !c.rankAt.includes('lgu'))).toBe(true);
    const t = rankingTable('economy', province.lgus);
    expect(t.rows).toHaveLength(province.lgus.length);
    expect(t.rows.every((r) => r.cells['jobs-per-resident'].rank === null)).toBe(true);
    expect(t.rows.some((r) => r.cells['nonfarm-share'].rank === 1)).toBe(true);
  });

  it('sorts best first by direction, missing values last, and reverses', () => {
    const t = rankingTable('people', province.lgus);
    const best = sortRows(t, 'poverty', 'best').map((r) => r.cells.poverty.value).filter((v) => v !== null) as number[];
    expect(best).toEqual([...best].sort((a, b) => a - b)); // lower poverty is better
    const worst = sortRows(t, 'poverty', 'worst');
    expect(worst[0].cells.poverty.value).toBe(Math.max(...best));
    expect(sortRows(t, 'population')[0].unit.lgu).toBe('bacolod');
  });

  it('CSV has one line per LGU, raw values, rank columns and sources', () => {
    const t = rankingTable('transport', province.lgus);
    const csv = rankingCsv(t).split('\n');
    expect(csv[0]).toContain('Road length');
    expect(csv[0]).toContain('Road length: rank');
    const bacolod = csv.find((l) => l.startsWith('Bacolod'))!;
    const km = INDICATOR_BY_ID.get('road-km')!.get(province.lgus.find((u) => u.lgu === 'bacolod')!)!;
    expect(bacolod.split(',')[2]).toBe(String(+km.toPrecision(8)));
    expect(csv.filter((l) => l.startsWith('# ')).length).toBe(t.columns.length);
  });

  it('quantile classes cover the range', () => {
    const vals = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const b = quantileBreaks(vals);
    expect(b).toHaveLength(4);
    expect(classOf(1, b)).toBe(0);
    expect(classOf(10, b)).toBe(4);
  });
});

describe('rankings view', () => {
  it('renders the lens table, sorts on a header click and opens an LGU', () => {
    window.localStorage.removeItem('twin.rankingsLens');
    const opened: string[] = [];
    const shapes = province.lgus.map((u, i) => ({ lgu: u.lgu!, rings: [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 0]] as Array<[number, number]>] }));
    render(createElement(RankingsView, { province, shapes, onOpenLgu: (s: string) => opened.push(s) }));
    const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(province.lgus.length);
    expect(rows()[0].textContent).toContain('Bacolod'); // largest population first

    fireEvent.click(screen.getByRole('button', { name: /^Residents/ })); // same column again: reverse
    expect(rows()[0].textContent).not.toContain('Bacolod');

    fireEvent.click(screen.getByRole('tab', { name: 'Health' }));
    // Hospital beds is one column with two forms.
    expect(screen.getAllByRole('button', { name: /Hospital beds/ })).toHaveLength(1);
    fireEvent.change(screen.getByRole('combobox', { name: 'Hospital beds: form' }), { target: { value: 'beds-per-1000' } });
    expect(screen.getByRole('button', { name: /Hospital beds per 1,000/ })).toBeTruthy();

    fireEvent.click(within(rows()[0]).getByRole('button'));
    expect(opened).toHaveLength(1);
    expect(screen.getByRole('img', { name: /by LGU/ }).querySelectorAll('path.rankings-lgu')).toHaveLength(province.lgus.length);
  });

  it('switches to districts and utility areas, colouring each LGU by its group', () => {
    window.localStorage.removeItem('twin.rankingsLevel');
    window.localStorage.setItem('twin.rankingsLens', 'water');
    const shapes = province.lgus.map((u, i) => ({ lgu: u.lgu!, rings: [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 0]] as Array<[number, number]>] }));
    render(createElement(RankingsView, { province, shapes }));
    fireEvent.click(screen.getByRole('radio', { name: 'Districts' }));
    const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(7);
    expect(screen.getByRole('button', { name: /Households with piped water/ })).toBeTruthy();
    const svg = screen.getByRole('img', { name: /by districts/ });
    const fills = new Set([...svg.querySelectorAll('path.rankings-lgu')].map((p) => p.getAttribute('fill')));
    expect(fills.size).toBeLessThanOrEqual(6); // 7 districts in 5 classes (+ no data)
    fireEvent.click(screen.getByRole('radio', { name: 'Utility areas' }));
    expect(rows()).toHaveLength(3);
    fireEvent.click(screen.getByRole('tab', { name: 'Energy' }));
    expect(screen.getByRole('button', { name: /Estimated electricity use/ }).textContent).not.toContain('not ranked');
  });

  it('district CSV lists members and native units', () => {
    const t = rankingTable('water', province.districts, 'district');
    const csv = rankingCsv(t).split('\n');
    expect(csv[0].startsWith('District,LGUs')).toBe(true);
    expect(csv.find((l) => l.startsWith('Bacolod'))).toContain('Bacolod City');
    expect(csv.some((l) => l.includes('native unit: LGU'))).toBe(true);
  });

  it('ranks barangays across the province or within one LGU, on a barangay map', () => {
    window.localStorage.setItem('twin.rankingsLens', 'people');
    window.localStorage.removeItem('twin.rankingsLevel');
    const shapes = province.lgus.map((u, i) => ({ lgu: u.lgu!, rings: [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 0]] as Array<[number, number]>] }));
    const barangayShapes = province.barangays.map((u, i) => ({ lgu: `${u.lgu}/${u.name}`, rings: [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 0]] as Array<[number, number]>] }));
    const shown: string[] = [];
    render(createElement(RankingsView, { province, shapes, barangayShapes, onShowOnMap: (_l: string, tier: string, c: string) => shown.push(`${tier} ${c}`) }));
    fireEvent.click(screen.getByRole('radio', { name: 'Barangays' }));
    const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(province.barangays.length);
    expect(screen.getByRole('img', { name: /by barangay/ }).querySelectorAll('path.rankings-lgu')).toHaveLength(province.barangays.length);
    fireEvent.change(screen.getByRole('combobox', { name: 'Barangays of' }), { target: { value: 'bacolod' } });
    const bacolod = province.lgus.find((u) => u.lgu === 'bacolod')!;
    expect(rows()).toHaveLength(bacolod.children.length);
    expect(rows()[0].textContent).toContain('1');
    fireEvent.click(screen.getByRole('button', { name: /Show on map/ }));
    expect(shown[0]).toMatch(/^barangay [a-z-]+@barangay$/);
  });

  it('barangay CSV names each barangay\'s LGU', () => {
    const t = rankingTable('people', province.barangays.slice(0, 5), 'barangay');
    const csv = rankingCsv(t).split('\n');
    expect(csv[0].startsWith('Barangay,LGU')).toBe(true);
    expect(csv[1]).toContain(province.barangays[0].lguName ?? province.barangays[0].lgu!);
  });
});

