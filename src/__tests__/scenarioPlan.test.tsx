import fs from 'node:fs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const dir = 'public/data/bacolod/';
const have = fs.existsSync(`${dir}mobility_network.bin`) && fs.existsSync(`${dir}mobility_edge_inventory.json`);
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

vi.mock('../utils/mobilityLoader', async () => {
  const actual = await vi.importActual<typeof import('../utils/mobilityLoader')>('../utils/mobilityLoader');
  return {
    ...actual,
    loadMobilityDataset: async () => {
      const meta = JSON.parse(fs.readFileSync(`${dir}mobility_zones.json`, 'utf-8'));
      const ds = actual.parseMobilityDataset(ab(fs.readFileSync(`${dir}mobility_network.bin`)), meta);
      ds.demand = (await import('./helpers/demand')).demandFromDisk(dir) ?? undefined;
      ds.buildings = actual.parseMobilityBuildings(
        ab(fs.readFileSync(`${dir}mobility_buildings.bin`)),
        JSON.parse(fs.readFileSync(`${dir}mobility_buildings.json`, 'utf-8')),
        ds.nZones,
        ds.nNodes
      );
      return ds;
    },
  };
});
vi.mock('../utils/roadInventory', async () => {
  const actual = await vi.importActual<typeof import('../utils/roadInventory')>('../utils/roadInventory');
  return {
    ...actual,
    loadRoadInventory: async () => JSON.parse(fs.readFileSync(`${dir}road_inventory.json`, 'utf-8')),
    loadEdgeInventoryLink: async () => actual.parseEdgeInventoryLink(JSON.parse(fs.readFileSync(`${dir}mobility_edge_inventory.json`, 'utf-8'))),
  };
});

import * as plan from '../scenario/store';
import { ScenarioPanel } from '../components/ScenarioPanel';

describe.skipIf(!have)('Plan view store and panel (Bacolod)', () => {
  it('picks roads, draws a bridge, adds a signal, and draws the overlay', async () => {
    localStorage.clear();
    await plan.ensurePlanData('/');
    const st0 = plan.getPlanState();
    expect(st0.base).not.toBeNull();
    expect(st0.scenario?.edits).toEqual([]);
    const ds = st0.base!;

    // close: pick two segments, then close them
    plan.setTool('close');
    const inv = st0.inventory!;
    const bridge = inv.bridges.find((b) => b.road === 'Carlos Hilado Highway')!;
    for (const s of bridge.segments) plan.handlePlanClick({ lngLat: [bridge.lon, bridge.lat], segment: s, junctionNode: null });
    expect(plan.getPlanState().picked).toEqual(bridge.segments);
    expect(plan.planOverlay().features.some((f) => f.properties.kind === 'picked')).toBe(true);
    plan.addEdit({ kind: 'close', segments: plan.getPlanState().picked });
    let st = plan.getPlanState();
    expect(st.scenario!.edits).toHaveLength(1);
    expect(st.applied!.diagnostics.closedEdges).toBeGreaterThan(0);
    expect(st.picked).toEqual([]);
    expect(plan.planOverlay().features.filter((f) => f.properties.kind === 'closed').length).toBeGreaterThan(0);

    // road: start on a node, a free bend point, end part-way along an edge
    plan.setTool('road');
    const a = 100;
    const e = 5000;
    const mid = Math.floor((ds.geomOffs[e] + ds.geomOffs[e + 1]) / 2);
    expect(plan.handlePlanClick({ lngLat: [ds.nodeLon[a], ds.nodeLat[a]], segment: null, junctionNode: null })).toBe(true);
    plan.handlePlanClick({ lngLat: [ds.nodeLon[a] + 0.003, ds.nodeLat[a] + 0.003], segment: null, junctionNode: null });
    plan.handlePlanClick({ lngLat: [ds.geomCoords[2 * mid], ds.geomCoords[2 * mid + 1]], segment: null, junctionNode: null });
    st = plan.getPlanState();
    expect(st.draft.start).toEqual({ node: a });
    expect(st.draft.end).not.toBeNull();
    expect(st.draft.points).toHaveLength(3);
    plan.addEdit({ kind: 'addRoad', points: st.draft.points, start: st.draft.start!, end: st.draft.end!, speedKmh: 40, lanesPerDir: 1, roadClass: 'tertiary', twoWay: true, structure: 'bridge' });
    st = plan.getPlanState();
    expect(st.applied!.diagnostics.addedEdges).toBeGreaterThanOrEqual(2);
    expect(plan.planOverlay().features.some((f) => f.properties.kind === 'new-bridge')).toBe(true);

    // signal at a junction
    plan.setTool('signal');
    plan.handlePlanClick({ lngLat: [ds.nodeLon[a], ds.nodeLat[a]], segment: null, junctionNode: 200 });
    expect(plan.getPlanState().pickedNode).toBe(200);
    plan.addEdit({ kind: 'signal', node: 200, action: 'add', cycleSec: 80 });
    st = plan.getPlanState();
    expect(st.scenario!.edits.map((x) => x.kind)).toEqual(['close', 'addRoad', 'signal']);
    expect(st.applied!.signalTimings).toEqual([{ node: 200, cycleSec: 80, greenSplitsSec: undefined }]);

    // the draft survives a reload and the file round-trips
    const saved = JSON.parse(localStorage.getItem('twin.scenario.draft.bacolod')!);
    expect(saved.edits).toHaveLength(3);
    expect(plan.loadScenario(JSON.parse(plan.scenarioJson()))).toEqual([]);

    // live switch hands the scenario network to the Simulate view
    expect(plan.liveScenario()).toBeNull();
    plan.setLive(true);
    expect(plan.liveScenario()!.dataset.nEdges).toBeGreaterThan(ds.nEdges);
    plan.setLive(false);

    plan.undoLastEdit();
    expect(plan.getPlanState().scenario!.edits).toHaveLength(2);
  }, 120000);

  it('renders the panel with the edits', async () => {
    render(<ScenarioPanel onClose={() => {}} onGoSimulate={() => {}} />);
    expect(await screen.findByText(/Edits \(2\)/)).toBeTruthy();
    expect(screen.getByText(/Close Carlos Hilado Highway/)).toBeTruthy();
    expect(screen.getByText(/New bridge/)).toBeTruthy();
    expect(screen.getByRole('option', { name: /River bridges closed/ })).toBeTruthy();
    // switching tools updates the help text
    fireEvent.click(screen.getByRole('tab', { name: /Close/ }));
    expect(screen.getByText(/Click roads on the map to pick them/)).toBeTruthy();
  }, 120000);

  it('compares the scenario with today', async () => {
    const compare = await import('../scenario/compare');
    // a short run keeps the test quick
    Object.assign(compare.AM_PEAK, { startHour: 7, warmupHours: 0.2, endHour: 7.6, agents: 3000 });
    await act(async () => {
      await plan.runCompare();
    });
    const st = plan.getPlanState();
    expect(st.compare.status).toBe('done');
    expect(st.compare.deltas.find((d) => d.key === 'avgTripMin')).toBeTruthy();
    expect(st.compare.volumeDelta!.length).toBe(st.applied!.dataset.nEdges);
    expect(plan.planOverlay().features.some((f) => f.properties.kind === 'more' || f.properties.kind === 'less')).toBe(true);
  }, 300000);
});
