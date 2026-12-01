/**
 * The Traffic view's live chart: the last 45 simulated minutes of three figures as small multiples on one
 * time axis (one series each, so no legend: the title names it), with a dashed marker at every network edit.
 * Hovering shows the values at that minute and the edits made there.
 */
import { useState } from 'react';
import { useLiveLog, type EditMarker, type LiveSample } from '../../scenario/liveLog';

const W = 300;
const H = 54;
const PAD_L = 34;
const PAD_R = 6;

interface Series {
  key: string;
  title: string;
  get: (s: LiveSample) => number;
  fmt: (v: number) => string;
}

const SERIES: Series[] = [
  { key: 'trip', title: 'Average trip time (min)', get: (s) => s.avgTripMin, fmt: (v) => v.toFixed(1) },
  { key: 'speed', title: 'Speed (% of free flow)', get: (s) => s.speedRatio * 100, fmt: (v) => `${Math.round(v)}%` },
  { key: 'queued', title: 'Vehicles queued at signals', get: (s) => s.queued, fmt: (v) => Math.round(v).toLocaleString() },
];

const clock = (t: number) => {
  const h = Math.floor(t);
  const m = Math.floor((t - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

function Panel({ s, samples, markers, t0, t1, hover }: { s: Series; samples: LiveSample[]; markers: EditMarker[]; t0: number; t1: number; hover: number | null }) {
  const vals = samples.map(s.get);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi - lo < 1e-6) {
    hi += 1;
    lo = Math.max(0, lo - 1);
  }
  const pad = (hi - lo) * 0.1;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const x = (t: number) => PAD_L + ((t - t0) / Math.max(1e-6, t1 - t0)) * (W - PAD_L - PAD_R);
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 10);
  const d = samples.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(s.get(p)).toFixed(1)}`).join('');
  const last = samples[samples.length - 1];
  const hv = hover !== null ? samples[hover] : null;
  return (
    <figure style={{ margin: 0 }}>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-secondary)' }}>
        <span>{s.title}</span>
        <strong style={{ color: 'var(--text-primary)' }}>{last ? s.fmt(s.get(hv ?? last)) : '—'}</strong>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label={`${s.title}, last ${samples.length} minutes`} style={{ display: 'block', overflow: 'visible' }}>
        <line x1={PAD_L} x2={W - PAD_R} y1={H - 6} y2={H - 6} stroke="var(--border-subtle)" strokeWidth={1} />
        <text x={PAD_L - 4} y={y(hi) + 4} textAnchor="end" fontSize={9} fill="var(--text-muted)">
          {s.fmt(hi)}
        </text>
        <text x={PAD_L - 4} y={y(lo)} textAnchor="end" fontSize={9} fill="var(--text-muted)">
          {s.fmt(lo)}
        </text>
        {markers.map((m, i) => (
          <line key={i} x1={x(m.t)} x2={x(m.t)} y1={2} y2={H - 6} stroke="var(--text-secondary)" strokeWidth={1} strokeDasharray="3 3" />
        ))}
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hv && (
          <>
            <line x1={x(hv.t)} x2={x(hv.t)} y1={2} y2={H - 6} stroke="var(--text-primary)" strokeWidth={1} />
            <circle cx={x(hv.t)} cy={y(s.get(hv))} r={4} fill="var(--accent)" stroke="var(--panel-bg, #0b1220)" strokeWidth={2} />
          </>
        )}
      </svg>
    </figure>
  );
}

export function LiveChart() {
  const log = useLiveLog();
  const [hover, setHover] = useState<number | null>(null);
  const samples = log.samples;
  if (samples.length < 2) {
    return <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>The chart fills in as the simulation runs (one point per simulated minute).</p>;
  }
  const t0 = samples[0].t;
  const t1 = samples[samples.length - 1].t;
  const markers = log.markers.filter((m) => m.t >= t0 && m.t <= t1 + 0.01);
  const onMove = (ev: React.MouseEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const fx = ((ev.clientX - r.left) / r.width) * W;
    const t = t0 + ((fx - PAD_L) / (W - PAD_L - PAD_R)) * (t1 - t0);
    let best = 0;
    samples.forEach((s, i) => {
      if (Math.abs(s.t - t) < Math.abs(samples[best].t - t)) best = i;
    });
    setHover(best);
  };
  const hv = hover !== null ? samples[hover] : null;
  const near = hv ? markers.filter((m) => Math.abs(m.t - hv.t) < 1.5 / 60) : [];
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: 'grid', gap: 6, cursor: 'crosshair' }}>
        {SERIES.map((s) => (
          <Panel key={s.key} s={s} samples={samples} markers={markers} t0={t0} t1={t1} hover={hover} />
        ))}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)', paddingLeft: PAD_L * (100 / W) + '%' }}>
          <span>{clock(t0)}</span>
          <span>{hv ? clock(hv.t) : 'simulated time'}</span>
          <span>{clock(t1)}</span>
        </div>
      </div>
      {(near.length > 0 || markers.length > 0) && (
        <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', fontSize: 10.5, color: 'var(--text-secondary)', display: 'grid', gap: 2 }} aria-label="Edits made while running">
          {(near.length ? near : markers.slice(-4)).map((m, i) => (
            <li key={i}>
              <span style={{ color: 'var(--text-muted)' }}>┆ {clock(m.t)}</span> {m.label}
              {m.rerouted ? ` · ${m.rerouted} re-planned` : ''}
              {m.dropped ? ` · ${m.dropped} could not get through` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
