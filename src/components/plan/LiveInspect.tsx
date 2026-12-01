/**
 * The inspector's Live tab while the simulation runs: for a road, each direction's vehicles, load, V/C and
 * speed; for a junction, its signal phase and seconds left, and each approach's vehicles and V/C. Refreshed
 * once a second from the running simulation.
 */
import { useEffect, useState } from 'react';
import { getActiveSimulation } from '../../utils/mobilitySim';
import { compassName } from '../../scenario/junctionInfo';
import { artContext, bearingOf, pointOn } from '../../layers/roadArt/geometry';
import { STATUS } from '../../theme/palette';
import type { EdgeInventoryLink } from '../../utils/roadInventory';

function vcColor(vc: number): string {
  if (vc >= 1) return STATUS.critical;
  if (vc >= 0.85) return STATUS.serious;
  if (vc >= 0.6) return STATUS.warning;
  return STATUS.good;
}

interface Row {
  label: string;
  agents: number;
  pcu: number;
  vc: number;
  speed: number;
}

function useTick(ms = 1000): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

function Table({ rows, first }: { rows: Row[]; first: string }) {
  return (
    <table className="kv-table insp-table" style={{ fontSize: 11 }}>
      <thead>
        <tr>
          <th scope="col">{first}</th>
          <th scope="col">Vehicles</th>
          <th scope="col">V/C</th>
          <th scope="col">Speed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <th scope="row">{r.label}</th>
            <td>{r.agents.toLocaleString()}</td>
            <td style={{ color: vcColor(r.vc), fontWeight: 600 }}>{r.vc.toFixed(2)}</td>
            <td>{Math.round(r.speed * 100)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const NOT_RUNNING = (
  <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>
    The simulation is not running. Start it from the Traffic panel (Live tab) or the play bar to see live traffic here.
  </p>
);

/** Live figures of a road: one row per direction. */
export function LiveRoad({ seg, link }: { seg: number; link: EdgeInventoryLink | null }) {
  useTick();
  const sim = getActiveSimulation();
  if (!sim || !link) return NOT_RUNNING;
  const load = sim.getEdgeLoad();
  const ds = sim.dataset;
  const c = artContext(ds);
  const rows: Row[] = link
    .segmentEdges(seg)
    .filter((e) => e < ds.nEdges)
    .map((e) => ({
      label: `→ ${compassName(bearingOf(pointOn(c, e, 0, false)))}`,
      agents: load.agents[e] ?? 0,
      pcu: load.pcu[e] ?? 0,
      vc: load.vc[e] ?? 0,
      speed: load.speedRatio[e] ?? 1,
    }));
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <Table rows={rows} first="Direction" />
      <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: 0 }}>Speed is a share of free flow. Updates every second.</p>
    </div>
  );
}

/** Live figures of a junction: its signal state and each approach. */
export function LiveJunction({ node }: { node: number }) {
  useTick();
  const sim = getActiveSimulation();
  if (!sim) return NOT_RUNNING;
  const ds = sim.dataset;
  if (node >= ds.nNodes) return NOT_RUNNING;
  const load = sim.getEdgeLoad();
  const c = artContext(ds);
  const rows: Row[] = [];
  for (let k = c.inOffs[node]; k < c.inOffs[node + 1]; k += 1) {
    const e = c.inEdges[k];
    const p = pointOn(c, e, 0, true);
    rows.push({
      label: `from ${compassName(bearingOf(p) + 180)}`,
      agents: load.agents[e] ?? 0,
      pcu: load.pcu[e] ?? 0,
      vc: load.vc[e] ?? 0,
      speed: load.speedRatio[e] ?? 1,
    });
  }
  const jid = sim.junctionIdAtNode(node);
  const snap = jid !== null ? sim.getJunctionSnapshot(jid) : null;
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {snap ? (
        <div className="metrics-grid">
          <div className="metric-box">
            <div className="metric-label">Green for</div>
            <div className="metric-value">{snap.phases[snap.activePhaseIdx]?.compassLabel ?? '—'}</div>
          </div>
          <div className="metric-box">
            <div className="metric-label">{snap.activeAspect === 'green' ? 'Seconds left' : snap.activeAspect === 'amber' ? 'Amber' : 'All red'}</div>
            <div className="metric-value">{Math.max(0, Math.round(snap.phaseRemainingSec))} s</div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Queued</div>
            <div className="metric-value">{Math.round(snap.totalQueuePcu)} pcu</div>
          </div>
        </div>
      ) : (
        <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: 0 }}>No signal here: approaches go by priority, stop or give-way rules.</p>
      )}
      <Table rows={rows} first="Approach" />
    </div>
  );
}
