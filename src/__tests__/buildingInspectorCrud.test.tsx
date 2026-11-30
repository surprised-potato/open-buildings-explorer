import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BuildingInspector } from '../components/inspector/BuildingInspector';
import { TwinStoreProvider } from '../layers/registry';
import { MemoryRepository } from '../records/repository';
import {
  beginEditBuilding,
  cancelBuildingDraw,
  createCustomBuilding,
  getRecordsState,
  loadRecordsForPlace,
  setRecordRepository,
} from '../records/store';
import type { RecordEnvelope } from '../records/types';

const ring: [number, number][] = [
  [122.96, 10.67],
  [122.9604, 10.67],
  [122.9604, 10.6704],
  [122.96, 10.6704],
  [122.96, 10.67],
];

async function makeBuilding(): Promise<RecordEnvelope> {
  const rec = await createCustomBuilding({
    place: 'bacolod',
    barangay: 'Villamonte',
    coords: [122.9602, 10.6702],
    payload: { label: 'New Arcade', actualClass: 'commercial', actualFloors: 2, footprintM2: 150 },
    status: 'verified',
  });
  return { ...rec, footprint: ring };
}

function mount(record: RecordEnvelope | null, extra: Partial<React.ComponentProps<typeof BuildingInspector>> = {}) {
  return render(
    createElement(
      TwinStoreProvider,
      null,
      createElement(BuildingInspector, {
        mode: 'overview',
        props: { bclass: 'commercial', name: 'New Arcade' },
        gersId: record?.targetId ?? null,
        place: 'bacolod',
        coords: [122.9602, 10.6702],
        groundElevation: null,
        record,
        ...extra,
      })
    )
  );
}

describe('building inspector CRUD for new and edited buildings', () => {
  beforeEach(async () => {
    setRecordRepository(new MemoryRepository());
    await loadRecordsForPlace('bacolod');
    cancelBuildingDraw();
  });

  it('shows the building actions and the record form for a new building', async () => {
    const rec = await makeBuilding();
    mount(rec);
    expect(screen.getByRole('toolbar', { name: 'Building actions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit shape' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Split' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a building' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete building' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo edits' })).toBeNull();
  });

  it('starts the edit tool on the saved footprint', async () => {
    const rec = await makeBuilding();
    mount(rec);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit shape' }));
    });
    const d = getRecordsState().buildingDraw;
    expect(d.tool).toBe('edit');
    expect(d.targetRecordId).toBe(rec.id);
    expect(d.draftVertices.length).toBe(4);
  });

  it('deletes a building after confirming', async () => {
    const rec = await makeBuilding();
    let deleted = false;
    mount(rec, { onDeleted: () => (deleted = true) });
    fireEvent.click(screen.getByRole('button', { name: 'Delete building' }));
    expect(screen.getByRole('alert').textContent).toContain('Delete building?');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    });
    expect(deleted).toBe(true);
    expect(getRecordsState().records).toHaveLength(0);
  });

  it('offers undo and demolish for an edited baseline building', async () => {
    beginEditBuilding({ baselineId: 'gers-9', ring: ring.slice(0, 4), bclass: 'residential' });
    const rec = { ...(await makeBuilding()), entityType: 'building_assessment' as const, targetId: 'gers-9' };
    mount(rec);
    expect(screen.getByRole('button', { name: 'Undo edits' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Demolish (hide) building' })).toBeTruthy();
  });

  it('shows no actions while placing a new building', () => {
    mount(null, { createMode: true });
    expect(screen.queryByRole('toolbar', { name: 'Building actions' })).toBeNull();
  });
});

describe('edits show up across the inspector', () => {
  beforeEach(async () => {
    setRecordRepository(new MemoryRepository());
    await loadRecordsForPlace('bacolod');
    cancelBuildingDraw();
  });

  it('Overview reflects an edited class, floors and height; Details says what changed', async () => {
    const { upsertBuildingOverlay } = await import('../records/store');
    const saved = await upsertBuildingOverlay({
      targetId: 'gers-77',
      place: 'bacolod',
      payload: { actualClass: 'commercial', actualFloors: 5, footprintM2: 200 },
      baselineSnapshot: { actualClass: 'residential', actualFloors: 2, actualHeightM: 6.4, footprintM2: 120 },
      status: 'verified',
    });
    const baselineProps = { bclass: 'residential', effective_height: 6.4, num_floors: 2, area_m2: 120 };
    const { unmount } = mount(null, { props: baselineProps, gersId: 'gers-77', record: saved });
    expect(screen.getAllByText(/16\.0 m/).length).toBeGreaterThan(0); // 5 floors x 3.2 m
    expect(screen.getByText(/5 floors/)).toBeTruthy();
    expect(screen.getAllByText(/edited/).length).toBeGreaterThan(0);
    unmount();

    mount(null, { mode: 'details', props: baselineProps, gersId: 'gers-77', record: saved });
    expect(screen.getByText(/Edit building record/)).toBeTruthy();
    expect(screen.getByText(/edited, was Residential/i)).toBeTruthy();
    expect(screen.getByText(/edited, was 6\.4 m/)).toBeTruthy();
  });
});
