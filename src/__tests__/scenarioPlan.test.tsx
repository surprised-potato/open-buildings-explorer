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
    plan.setTool('junction');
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

  it('sets junction control, priority and a banned turn from the inspector, and draws them', async () => {
    const { junctionInfo } = await import('../scenario/junctionInfo');
    const base = plan.getPlanState().base!;
    let node = -1;
    for (let n = 0; n < base.nNodes && node < 0; n += 1) {
      const info = junctionInfo(base, n);
      if (info && info.legs.length >= 3 && info.legs.some((l) => l.turns.includes('left')) && info.todayControl !== 'signal') node = n;
    }
    expect(node).toBeGreaterThanOrEqual(0);
    const before = plan.getPlanState().scenario!.edits.length;
    plan.setTool('junction');
    plan.handlePlanClick({ lngLat: [base.nodeLon[node], base.nodeLat[node]], segment: null, junctionNode: node });
    render(<ScenarioPanel onClose={() => {}} onGoSimulate={() => {}} />);
    fireEvent.click(await screen.findByRole('radio', { name: /All-way stop/ }));
    const left = screen.getAllByRole('button', { name: /left: allowed/ })[0];
    fireEvent.click(left);
    expect(left.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /Apply to scenario/ }));
    let st = plan.getPlanState();
    const edit = st.scenario!.edits.find((e) => e.kind === 'junction' && e.node === node);
    expect(edit && edit.kind === 'junction' && edit.control).toBe('allway-stop');
    expect(edit && edit.kind === 'junction' && edit.approaches?.[0].banTurns).toEqual(['left']);
    expect(st.applied!.diagnostics.turnsBanned).toBeGreaterThan(0);
    const kinds = plan.planOverlay().features.map((f) => f.properties.kind);
    expect(kinds).toContain('ctl-allway-stop');
    expect(kinds).toContain('turn-ban');
    expect(kinds).toContain('leg-major');

    // applying again replaces the node's edit rather than stacking another
    fireEvent.click(screen.getByRole('button', { name: /Apply to scenario/ }));
    expect(plan.getPlanState().scenario!.edits.length).toBe(before + 1);

    // switching the edit off removes its effect without deleting it
    fireEvent.click(await screen.findByRole('checkbox', { name: /Apply: .*all-way stop/i }));
    st = plan.getPlanState();
    expect(st.scenario!.edits.find((e) => e.kind === 'junction')!.enabled).toBe(false);
    expect(st.applied!.dataset.turnBans).toBeUndefined();

    // back to today removes the edit
    fireEvent.click(screen.getByRole('button', { name: /Back to today/ }));
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
    act(() => plan.setTool('none'));
  }, 120000);

  it('edits a junction from its signs on the map', async () => {
    const { junctionInfo } = await import('../scenario/junctionInfo');
    const base = plan.getPlanState().base!;
    const node = 10403; // Fortich St x Palanca Ave, priority control today
    const info = junctionInfo(base, node)!;
    expect(info.todayControl).toBe('priority');
    const leg = info.legs.find((l) => l.turns.includes('left'))!;
    const before = plan.getPlanState().scenario!.edits.length;
    const nodeEdit = () => plan.getPlanState().scenario!.edits.find((e) => e.kind === 'junction' && e.node === node);

    expect(plan.clickJunctionSign(node, leg.edge, 'left')).toBe(true);
    let edit = nodeEdit();
    expect(edit && edit.kind === 'junction' && edit.approaches).toEqual([{ edge: leg.edge, banTurns: ['left'] }]);
    expect(plan.getPlanState().pickedNode).toBe(node);
    expect(plan.getPlanState().applied!.dataset.turnBans!.length).toBeGreaterThan(0);

    // the control sign cycles the control and keeps the bans
    expect(plan.clickJunctionSign(node, leg.edge, 'control')).toBe(true);
    edit = nodeEdit();
    expect(edit && edit.kind === 'junction' && edit.control).toBe('allway-stop');
    expect(edit && edit.kind === 'junction' && edit.approaches?.[0].banTurns).toEqual(['left']);

    // signs for rules the simulation does not model do nothing
    expect(plan.clickJunctionSign(node, leg.edge, 'na-blocked')).toBe(false);

    // allow the turn again, then cycle back round to today's control: the edit goes away
    plan.clickJunctionSign(node, leg.edge, 'left');
    edit = nodeEdit();
    expect(edit && edit.kind === 'junction' && edit.approaches).toBeUndefined();
    for (let k = 0; k < 4; k += 1) plan.clickJunctionSign(node, leg.edge, 'control');
    expect(nodeEdit()).toBeUndefined();
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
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
