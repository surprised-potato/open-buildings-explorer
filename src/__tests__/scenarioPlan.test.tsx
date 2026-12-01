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
import { JunctionInspector } from '../components/plan/JunctionInspector';
import { RoadEditor } from '../components/plan/RoadEditor';
import { PlanToolbar } from '../components/plan/PlanToolbar';
import { TwinStoreProvider } from '../layers/registry';

describe.skipIf(!have)('Plan view store and panel (Bacolod)', () => {
  it('picks roads, draws a bridge, adds a signal, and draws the overlay', async () => {
    localStorage.clear();
    await plan.ensurePlanData('/');
    const st0 = plan.getPlanState();
    expect(st0.base).not.toBeNull();
    expect(st0.scenario?.edits).toEqual([]);
    const ds = st0.base!;

    // close: pick two segments, then close them
    plan.setTool('select');
    const inv = st0.inventory!;
    const bridge = inv.bridges.find((b) => b.road === 'Carlos Hilado Highway')!;
    bridge.segments.forEach((s, i) => plan.handlePlanClick({ lngLat: [bridge.lon, bridge.lat], segment: s, junctionNode: null, additive: i > 0 }));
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

  it('renders the panel with the edits and the saved scenarios', async () => {
    render(
      <TwinStoreProvider>
        <PlanToolbar />
        <ScenarioPanel onClose={() => {}} />
      </TwinStoreProvider>
    );
    // Live / Scenario / Compare tabs; the edits are on the Scenario tab
    expect(await screen.findByRole('tab', { name: /Live/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Scenario/ }));
    expect(await screen.findByText(/Edits \(2\)/)).toBeTruthy();
    expect(screen.getByText(/Close Carlos Hilado Highway/)).toBeTruthy();
    expect(screen.getByText(/New bridge/)).toBeTruthy();
    expect(screen.getByRole('option', { name: /River bridges closed/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: /Saved scenarios/ })).toBeTruthy();
    // the icon tools act on a click; the full controls are in the inspector
    expect(screen.getByRole('tab', { name: /Close/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Junction/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /New road/ }));
    expect(screen.getByText(/Click on an existing road to start/)).toBeTruthy();
    act(() => plan.setTool('select'));
  }, 120000);

  it('sets junction control, priority and a banned turn from the inspector, live, and draws them', async () => {
    const { junctionInfo } = await import('../scenario/junctionInfo');
    const base = plan.getPlanState().base!;
    let node = -1;
    for (let n = 0; n < base.nNodes && node < 0; n += 1) {
      const info = junctionInfo(base, n);
      if (info && info.legs.length >= 3 && info.legs.some((l) => l.turns.includes('left')) && info.todayControl !== 'signal') node = n;
    }
    expect(node).toBeGreaterThanOrEqual(0);
    const before = plan.getPlanState().scenario!.edits.length;
    plan.setTool('select');
    plan.handlePlanClick({ lngLat: [base.nodeLon[node], base.nodeLat[node]], segment: null, junctionNode: node });
    expect(plan.getPlanState().pickedNode).toBe(node);
    const Live = () => <JunctionInspector st={plan.usePlanState()} node={node} />;
    render(<Live />);
    // no Apply button: each change is in the scenario at once, and the map preview is ready before re-routing
    fireEvent.click(await screen.findByRole('radio', { name: /All-way stop/ }));
    let st = plan.getPlanState();
    let edit = st.scenario!.edits.find((e) => e.kind === 'junction' && e.node === node);
    expect(edit && edit.kind === 'junction' && edit.control).toBe('allway-stop');
    expect(st.pending).toBe(true);
    expect(st.preview).not.toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /left: allowed/ })[0]);
    expect(screen.getAllByRole('button', { name: /left: banned/ }).length).toBe(1);
    act(() => plan.flushPlanApply());
    st = plan.getPlanState();
    edit = st.scenario!.edits.find((e) => e.kind === 'junction' && e.node === node);
    expect(edit && edit.kind === 'junction' && edit.approaches?.[0].banTurns).toEqual(['left']);
    expect(st.pending).toBe(false);
    expect(st.applied!.diagnostics.turnsBanned).toBeGreaterThan(0);
    const kinds = plan.planOverlay().features.map((f) => f.properties.kind);
    expect(kinds).toContain('ctl-allway-stop');
    expect(kinds).toContain('turn-ban');
    // one edit per junction however many changes
    expect(plan.getPlanState().scenario!.edits.length).toBe(before + 1);

    // switching the edit off removes its effect without deleting it
    act(() => plan.toggleEdit(edit!.id));
    st = plan.getPlanState();
    expect(st.scenario!.edits.find((e) => e.id === edit!.id)!.enabled).toBe(false);
    expect(st.applied!.dataset.turnBans).toBeUndefined();
    act(() => plan.toggleEdit(edit!.id));

    // back to today removes the edit
    fireEvent.click(screen.getByRole('button', { name: /Back to today/ }));
    act(() => plan.flushPlanApply());
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
  }, 120000);

  it('edits roads from the inspector: lanes each way, direction, speed and closure, one edit per change kind', async () => {
    const st0 = plan.getPlanState();
    const link = st0.link!;
    // a two-way simulated segment
    let seg = -1;
    for (let s = 0; s < link.edgeSegment.length && seg < 0; s += 1) {
      const edges = link.segmentEdges(s);
      if (edges.length >= 2 && edges.some((e) => link.edgeDir[e] === 1) && edges.some((e) => link.edgeDir[e] === -1)) seg = s;
    }
    expect(seg).toBeGreaterThanOrEqual(0);
    const before = st0.scenario!.edits.length;
    const Live = () => <RoadEditor st={plan.usePlanState()} segs={[seg]} />;
    render(<Live />);
    const more = await screen.findAllByRole('button', { name: /More lanes/ });
    const fwd0 = Number(screen.getAllByLabelText(/^Lanes /)[0].textContent);
    fireEvent.click(more[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /More lanes/ })[0]);
    let edits = plan.getPlanState().scenario!.edits;
    expect(edits.length).toBe(before + 1);
    const m = edits[edits.length - 1];
    expect(m.kind === 'modify' && m.lanesFwd).toBe(fwd0 + 2);
    // the preview network already has the new lanes along the way
    const along = link.segmentEdges(seg).find((e) => link.edgeDir[e] === 1)!;
    expect(plan.getPlanState().preview!.dataset.edgeLanes![along]).toBe(Math.min(255, fwd0 + 2));
    expect(Number(screen.getAllByLabelText(/^Lanes /)[0].textContent)).toBe(fwd0 + 2);

    // direction and closure each add one edit; changing them again replaces it
    fireEvent.click(screen.getAllByRole('radio')[1]);
    fireEvent.click(screen.getAllByRole('radio')[2]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Closed' }));
    edits = plan.getPlanState().scenario!.edits;
    expect(edits.filter((e) => e.kind === 'direction')).toHaveLength(1);
    expect(edits.filter((e) => e.kind === 'direction')[0]).toMatchObject({ segments: [seg], flow: 'ba' });
    const mine = (e: (typeof edits)[number]) => 'segments' in e && Boolean(e.segments?.includes(seg));
    expect(edits.filter((e) => e.kind === 'close' && mine(e))).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Closed' }));
    expect(plan.getPlanState().scenario!.edits.filter((e) => e.kind === 'close' && mine(e))).toHaveLength(0);

    // back to today, field by field
    fireEvent.click(screen.getAllByRole('radio')[0]);
    fireEvent.click(screen.getByRole('button', { name: /Reset lanes/ }));
    act(() => plan.flushPlanApply());
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
    expect(plan.getPlanState().applied!.dataset.edgeLanes![along]).toBe(fwd0);

    // a change to a bigger selection takes those roads out of the smaller edit's way without losing its other fields
    plan.setRoadField([seg], 'speedKmh', 20);
    plan.setRoadField([seg, seg + 1], 'lanesFwd', 3);
    edits = plan.getPlanState().scenario!.edits.filter((e) => e.kind === 'modify');
    expect(edits.find((e) => e.kind === 'modify' && e.speedKmh === 20)).toMatchObject({ segments: [seg] });
    expect(edits.find((e) => e.kind === 'modify' && e.lanesFwd === 3)).toMatchObject({ segments: [seg, seg + 1] });
    plan.setRoadField([seg], 'speedKmh', undefined);
    plan.setRoadField([seg, seg + 1], 'lanesFwd', undefined);
    act(() => plan.flushPlanApply());
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
  }, 120000);

  it('closes and turns roads with one click of the Close and Direction tools', () => {
    const link = plan.getPlanState().link!;
    let seg = -1;
    for (let x = 0; x < link.edgeSegment.length && seg < 0; x += 1) {
      const edges = link.segmentEdges(x);
      if (edges.some((e) => link.edgeDir[e] === 1) && edges.some((e) => link.edgeDir[e] === -1)) seg = x;
    }
    const before = plan.getPlanState().scenario!.edits.length;
    const click = () => plan.handlePlanClick({ lngLat: [0, 0], segment: seg, junctionNode: null });
    plan.setTool('close');
    click();
    expect(plan.roadIsClosed(seg)).toBe(true);
    expect(plan.getPlanState().picked).toEqual([seg]);
    click();
    expect(plan.roadIsClosed(seg)).toBe(false);
    plan.setTool('direction');
    click();
    expect(plan.getPlanState().scenario!.edits.at(-1)).toMatchObject({ kind: 'direction', flow: 'ab', segments: [seg] });
    click();
    expect(plan.getPlanState().scenario!.edits.at(-1)).toMatchObject({ kind: 'direction', flow: 'ba' });
    click();
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
    plan.setTool('select');
    act(() => plan.flushPlanApply());
  });

  it('undoes and redoes every change', () => {
    const before = plan.getPlanState().scenario!.edits.length;
    plan.setRoadClosed([10, 11], true);
    plan.setRoadDirection([12], 'ab');
    expect(plan.getPlanState().scenario!.edits.length).toBe(before + 2);
    plan.undo();
    expect(plan.getPlanState().scenario!.edits.length).toBe(before + 1);
    plan.undo();
    expect(plan.getPlanState().scenario!.edits.length).toBe(before);
    expect(plan.getPlanState().canRedo).toBe(true);
    plan.redo();
    plan.redo();
    expect(plan.getPlanState().scenario!.edits.length).toBe(before + 2);
    expect(plan.getPlanState().canRedo).toBe(false);
    plan.undo();
    plan.undo();
    act(() => plan.flushPlanApply());
  });

  it('saves scenarios in the browser and opens them again', () => {
    plan.renameScenario('Lacson test');
    plan.setRoadClosed([10], true);
    expect(plan.hasUnsavedChanges()).toBe(true);
    expect(plan.saveScenario()).toBe(true);
    expect(plan.hasUnsavedChanges()).toBe(false);
    const id = plan.getPlanState().scenario!.id;
    const n = plan.getPlanState().scenario!.edits.length;
    expect(plan.saveScenario('Lacson copy')).toBe(true);
    const copyId = plan.getPlanState().scenario!.id;
    expect(copyId).not.toBe(id);
    expect(plan.getPlanState().saved.map((x) => x.name)).toEqual(['Lacson copy', 'Lacson test']);
    plan.setRoadClosed([10], false);
    expect(plan.hasUnsavedChanges()).toBe(true);
    expect(plan.loadSavedScenario(id)).toBe(true);
    expect(plan.getPlanState().scenario!.name).toBe('Lacson test');
    expect(plan.getPlanState().scenario!.edits.length).toBe(n);
    expect(plan.hasUnsavedChanges()).toBe(false);
    plan.renameSavedScenario(id, 'Lacson renamed');
    expect(plan.getPlanState().scenario!.name).toBe('Lacson renamed');
    plan.deleteSavedScenario(copyId);
    expect(plan.getPlanState().saved.map((x) => x.name)).toEqual(['Lacson renamed']);
    // stored, so a reload finds them
    expect(JSON.parse(localStorage.getItem('twin.scenario.saved.bacolod')!)).toHaveLength(1);
    plan.setRoadClosed([10], false);
    act(() => plan.flushPlanApply());
  });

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
    plan.flushPlanApply();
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
