/**
 * Seats won, as a hemicycle of dots (one per elected seat) with a year switch and a seat-change table, for a city or
 * municipal council (Sangguniang Bayan / Panlungsod) and the provincial board (Sangguniang Panlalawigan).
 *
 * Seats are grouped by party (or by local alliance) in the fixed party order, left to right, and coloured with the fixed
 * party colours; every group is named in the table, so colour is never the only cue. Hover a dot for the member.
 */
import { useMemo, useState } from 'react';
import {
  NO_ALLIANCE,
  PARTY_INDEPENDENT,
  PARTY_ORDER,
  allianceColor,
  allianceName,
  allianceOf,
  displayName,
  partyColor,
  partyName,
  type SeatWinner,
} from '../../reports/elections';
import { ChartCard } from './charts';

export type SeatGrouping = 'party' | 'alliance';

interface Dot {
  x: number;
  y: number;
  angle: number;
  radius: number;
}

/** Seat positions on concentric arcs, ordered left to right (then inside out). */
export function hemicyclePositions(n: number): { dots: Dot[]; r: number } {
  const rows = n <= 6 ? 1 : n <= 14 ? 2 : n <= 32 ? 3 : n <= 60 ? 4 : 5;
  const inner = rows === 1 ? 1 : 0.42;
  const radii = Array.from({ length: rows }, (_, i) => (rows === 1 ? 1 : inner + ((1 - inner) * i) / (rows - 1)));
  const sum = radii.reduce((a, r) => a + r, 0);
  // Seats per row in proportion to the arc length, rounded so they add up to n.
  const exact = radii.map((r) => (n * r) / sum);
  const counts = exact.map(Math.floor);
  let left = n - counts.reduce((a, c) => a + c, 0);
  exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]).forEach(([, i]) => left-- > 0 && counts[i]++);
  const dots: Dot[] = [];
  radii.forEach((radius, i) => {
    const k = counts[i];
    for (let j = 0; j < k; j++) {
      const angle = k === 1 ? Math.PI / 2 : Math.PI - (j * Math.PI) / (k - 1);
      dots.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle), angle, radius });
    }
  });
  dots.sort((a, b) => b.angle - a.angle || a.radius - b.radius);
  const gap = rows === 1 ? 1 : (1 - inner) / (rows - 1);
  const arc = Math.min(...counts.map((k, i) => (k > 1 ? (Math.PI * radii[i]) / (k - 1) : Math.PI)));
  return { dots, r: Math.min(0.42 * gap, 0.42 * arc, 0.12) };
}

const groupOrder = (key: string) => {
  const i = (PARTY_ORDER as readonly string[]).indexOf(key);
  return i >= 0 ? i : key === PARTY_INDEPENDENT ? 100 : key === NO_ALLIANCE ? 200 : 50;
};

export function SeatChart({
  title,
  years,
  initialYear,
  winnersFor,
  grouping,
  localParties,
  none,
  seats,
  highlight,
  highlightLabel,
  note,
}: {
  title: (year: string) => string;
  years: string[];
  initialYear?: string;
  winnersFor: (year: string) => SeatWinner[] | null;
  grouping: SeatGrouping;
  localParties: readonly string[];
  none: string;
  seats: number;
  /** Ring the seats of one board district (the LGU's own). */
  highlight?: (w: SeatWinner) => boolean;
  highlightLabel?: string;
  note?: string;
}) {
  const [year, setYear] = useState(initialYear && years.includes(initialYear) ? initialYear : years[years.length - 1]);
  const y = years.includes(year) ? year : years[years.length - 1];
  const prev = years[years.indexOf(y) - 1] ?? null;
  const keyOf = (w: SeatWinner) => (grouping === 'alliance' ? allianceOf(w.candidate, localParties) ?? NO_ALLIANCE : w.candidate[1]);
  const colorOf = (k: string) => (grouping === 'alliance' ? allianceColor(k, none) : partyColor(k));
  const labelOf = (k: string) => (grouping === 'alliance' ? allianceName(k) : partyName(k));

  const now = useMemo(() => winnersFor(y) ?? [], [winnersFor, y]);
  const before = useMemo(() => (prev ? winnersFor(prev) ?? [] : []), [winnersFor, prev]);
  const count = (ws: SeatWinner[]) => {
    const m = new Map<string, number>();
    for (const w of ws) m.set(keyOf(w), (m.get(keyOf(w)) ?? 0) + 1);
    return m;
  };
  const cNow = count(now);
  const cBefore = count(before);
  const groups = [...new Set([...cNow.keys(), ...cBefore.keys()])].sort((a, b) => groupOrder(a) - groupOrder(b) || a.localeCompare(b));
  // Dots left to right, group by group; within a group the most votes first.
  const ordered = [...now].sort((a, b) => groupOrder(keyOf(a)) - groupOrder(keyOf(b)) || keyOf(a).localeCompare(keyOf(b)) || b.candidate[3] - a.candidate[3]);
  const { dots, r } = hemicyclePositions(Math.max(ordered.length, 1));
  // Bounds: the outer arc plus a dot's radius on every side (the bottom row sits on the baseline).
  const pad = r + 0.03;
  const W = 2 * (1 + pad);
  const top = -(1 + pad);
  const H = 1 + 2 * pad;

  if (!years.length) return null;
  return (
    <ChartCard title={title(y)} note={note}>
      {years.length > 1 && (
        <div className="seat-years" role="radiogroup" aria-label="Election year">
          {years.map((yy) => (
            <button key={yy} type="button" role="radio" aria-checked={yy === y} className={`lens-chip ${yy === y ? 'active' : ''}`} onClick={() => setYear(yy)}>
              {yy}
            </button>
          ))}
        </div>
      )}
      <svg className="seat-hemicycle" viewBox={`${-W / 2} ${top} ${W} ${H}`} role="img" aria-label={`${ordered.length} seats by ${grouping}, ${y}`}>
        {ordered.map((w, i) => {
          const d = dots[i];
          const k = keyOf(w);
          const ring = highlight?.(w);
          return (
            <circle key={`${w.candidate[0]}-${i}`} cx={d.x} cy={-d.y} r={r} fill={colorOf(k)} className={`seat-dot ${ring ? 'ring' : ''}`}>
              <title>{`${displayName(w.candidate[0])} (${partyName(w.candidate[1])}${w.candidate[2] ? `, ${w.candidate[2]}` : ''}): ${w.candidate[3].toLocaleString('en-PH')} votes${w.district ? `, ${w.district.replace('district-', 'district ')}` : ''}`}</title>
            </circle>
          );
        })}
        <text x={0} y={-0.1} textAnchor="middle" className="seat-total">
          {ordered.length}
        </text>
        <text x={0} y={-0.01} textAnchor="middle" className="seat-total-sub">
          {ordered.length < seats ? `of ${seats} seats` : 'seats'}
        </text>
      </svg>
      <table className="kv-table insp-table seat-table">
        <thead>
          <tr>
            <th>{grouping === 'alliance' ? 'Alliance' : 'Party'}</th>
            {prev && <th>{prev}</th>}
            <th>{y}</th>
            {prev && <th>Change</th>}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const a = cBefore.get(g) ?? 0;
            const b = cNow.get(g) ?? 0;
            return (
              <tr key={g}>
                <td>
                  <span className="insp-legend-swatch" style={{ background: colorOf(g), display: 'inline-block', marginRight: 6 }} />
                  {labelOf(g)}
                </td>
                {prev && <td>{a}</td>}
                <td>
                  <b>{b}</b>
                </td>
                {prev && <td>{b === a ? '0' : b > a ? `↑ ${b - a}` : `↓ ${a - b}`}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {highlightLabel && <p className="insp-chart-note">Ringed: {highlightLabel}.</p>}
      <details className="seat-members">
        <summary>Elected members, {y}</summary>
        <ol>
          {[...now]
            .sort((a, b) => (a.district ?? '').localeCompare(b.district ?? '') || b.candidate[3] - a.candidate[3])
            .map((w) => (
              <li key={`${w.candidate[0]}-${w.district ?? ''}`}>
                <span className="insp-legend-swatch" style={{ background: colorOf(keyOf(w)), display: 'inline-block', marginRight: 6 }} />
                {displayName(w.candidate[0])} <small>{partyName(w.candidate[1])}{w.candidate[2] ? ` · ${w.candidate[2]}` : ''}{w.district ? ` · ${w.district.replace('district-', 'District ')}` : ''}</small>{' '}
                <b>{w.candidate[3].toLocaleString('en-PH')}</b>
              </li>
            ))}
        </ol>
      </details>
    </ChartCard>
  );
}
