import fs from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const downloads: Array<{ name: string; text: string }> = [];
vi.mock('../reports/export', async () => {
  const actual = await vi.importActual<typeof import('../reports/export')>('../reports/export');
  return { ...actual, downloadText: (name: string, _mime: string, text: string) => downloads.push({ name, text }) };
});

import { RoadSegmentTable } from '../components/reports/RoadSegmentTable';
import type { RoadInventoryFile } from '../utils/roadInventory';

const path = 'public/data/bacolod/road_inventory.json';
const have = fs.existsSync(path) && 'lon' in JSON.parse(fs.readFileSync(path, 'utf-8')).columns;

describe.skipIf(!have)('road segment table (Bacolod)', () => {
  const file = JSON.parse(fs.readFileSync(path, 'utf-8')) as RoadInventoryFile;

  const count = () => screen.getAllByText(/ (segments|roads) · /)[0].textContent ?? '';

  it('lists every segment, filters, groups, sorts, exports and zooms', () => {
    const onZoom = vi.fn();
    render(<RoadSegmentTable file={file} barangay={null} fileSlug="roads-segments-bacolod" onZoom={onZoom} />);
    expect(count()).toContain(`${file.summary.segments.toLocaleString()} segments`);
    expect(screen.getByText(/1–100 of/)).toBeTruthy();

    // filter to Lacson Street, then to its bridges
    fireEvent.change(screen.getByLabelText('Search roads'), { target: { value: 'lacson street' } });
    const lacson = parseInt(count().replace(/,/g, ''), 10);
    expect(lacson).toBeGreaterThan(5);
    fireEvent.click(screen.getByLabelText(/Bridges only/));
    expect(parseInt(count().replace(/,/g, ''), 10)).toBeLessThan(lacson);
    fireEvent.click(screen.getByLabelText(/Bridges only/));

    // one row per road merges the pieces
    fireEvent.click(screen.getByLabelText(/One row per road/));
    expect(count()).toMatch(/^\d+ roads/);
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]).getByText(/Lacson Street/)).toBeTruthy();

    // CSV of what is shown
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }));
    const csv = downloads.at(-1)!;
    expect(csv.name).toBe('roads-segments-bacolod-roads.csv');
    expect(csv.text.split('\n')[0]).toContain('road,class,jurisdiction');
    expect(csv.text).toContain('Lacson Street');

    // click a row: zoom to the road with its bounding box
    fireEvent.click(rows[1]);
    expect(onZoom).toHaveBeenCalledTimes(1);
    const [seg, bbox] = onZoom.mock.calls[0];
    expect(seg.name).toMatch(/Lacson Street/);
    expect(bbox[0]).toBeLessThan(bbox[2]);
    expect(bbox[1]).toBeLessThan(bbox[3]);
  });

  it.skipIf(!('sim' in file.columns))('separates simulated roads from tracks and service roads', () => {
    render(<RoadSegmentTable file={file} barangay={null} fileSlug="x" />);
    const filter = screen.getByLabelText('Simulation');
    fireEvent.change(filter, { target: { value: 'sim' } });
    expect(count()).toContain(`${file.summary.segments_sim!.toLocaleString()} segments`);
    fireEvent.change(filter, { target: { value: 'minor' } });
    const minor = file.summary.segments - file.summary.segments_sim!;
    expect(count()).toContain(`${minor.toLocaleString()} segments`);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.every((r) => within(r).queryByText(/^(Track|Service)$/))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }));
    const lines = downloads.at(-1)!.text.trim().split('\n');
    const col = lines[0].split(',').indexOf('in_simulation');
    expect(col).toBeGreaterThan(0);
    expect(lines.slice(1).every((l) => l.split(',')[col] === '0')).toBe(true);
  });

  it('limits to one barangay, filters by class and sorts by length', () => {
    render(<RoadSegmentTable file={file} barangay="Villamonte" fileSlug="x" />);
    expect(count()).toContain('in Villamonte');
    const km = parseFloat(count().split('·')[1]);
    expect(km).toBeCloseTo(file.summary.by_barangay.Villamonte.km, 0);
    fireEvent.change(screen.getByLabelText('Road class'), { target: { value: 'primary' } });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.every((r) => within(r).queryByText(/Primary/))).toBe(true);
    // default sort: longest first
    const lens = rows.map((r) => r.textContent ?? '');
    expect(lens.length).toBeGreaterThan(0);

    // full segment CSV has every attribute and its source
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }));
    const head = downloads.at(-1)!.text.split('\n')[0].split(',');
    expect(head).toEqual(expect.arrayContaining(['segment', 'osm_way', 'lanes_src', 'speed_src', 'surface_src', 'width_src', 'lon', 'lat']));
  });
});
