/**
 * Small charts for the inspector panel (about 300 px wide). Plain HTML/CSS bars so text stays crisp at any
 * width; the one line chart is SVG. Colours come from theme/palette.ts (the same palette as the map and the
 * reports); every chart has visible labels or a legend and an aria-label.
 */
import { useState, type ReactNode } from 'react';
import { CAT, CAT_ORDER, seriesColors } from '../../theme/palette';

/** The shared categorical palette; single-series bars use slot 1, a highlighted bar slot 2. */
export const VIZ = CAT_ORDER;
const ONE = CAT.blue;
const HL = CAT.orange;

/** Compact number: 1,234 / 12.3k / 4.5M / 1.2B. */
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
  if (a >= 100) return Math.round(v).toLocaleString('en-PH');
  if (a >= 10) return v.toFixed(0);
  return v.toFixed(1).replace(/\.0$/, '');
}

export function ChartCard({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <figure className="insp-chart">
      <figcaption className="insp-chart-title">{title}</figcaption>
      {children}
      {note && <div className="insp-chart-note">{note}</div>}
    </figure>
  );
}

export interface TileProps {
  label: string;
  value: string;
  sub?: ReactNode;
  /** e.g. "#4 of 61" */
  badge?: string;
  tone?: 'good' | 'warning' | 'serious' | 'critical';
  title?: string;
}

export function StatTile({ label, value, sub, badge, tone, title }: TileProps) {
  return (
    <div className={`insp-tile ${tone ? `tone-${tone}` : ''}`} title={title}>
      <div className="insp-tile-label">
        <span>{label}</span>
        {badge && <span className="insp-tile-badge">{badge}</span>}
      </div>
      <div className="insp-tile-value">{value}</div>
      {sub && <div className="insp-tile-sub">{sub}</div>}
    </div>
  );
}

export interface BarItem {
  label: string;
  value: number;
  display?: string;
  /** Own colour for a named category (e.g. a surge band); otherwise the single-series colour. */
  color?: string;
}

/** Horizontal bars, one series. `highlight` marks one bar in the second colour (with its label in bold). */
export function BarList({ items, highlight, ariaLabel }: { items: BarItem[]; highlight?: number; ariaLabel: string }) {
  const max = Math.max(1e-9, ...items.map((i) => i.value));
  return (
    <div className="insp-bars" role="img" aria-label={ariaLabel}>
      {items.map((it, i) => (
        <div key={it.label} className={`insp-bar-row ${i === highlight ? 'hl' : ''}`} title={`${it.label}: ${it.display ?? compact(it.value)}`}>
          <span className="insp-bar-label">{it.label}</span>
          <span className="insp-bar-track">
            <span
              className="insp-bar-fill"
              style={{ width: `${(100 * it.value) / max}%`, background: i === highlight ? HL : it.color ?? ONE }}
            />
          </span>
          <span className="insp-bar-value">{it.display ?? compact(it.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** Vertical columns (e.g. buildings per year), one highlighted. */
export function Columns({ items, highlight, ariaLabel }: { items: BarItem[]; highlight?: number; ariaLabel: string }) {
  const max = Math.max(1e-9, ...items.map((i) => i.value));
  return (
    <div className="insp-cols" role="img" aria-label={ariaLabel}>
      {items.map((it, i) => (
        <div key={it.label} className={`insp-col ${i === highlight ? 'hl' : ''}`} title={`${it.label}: ${it.display ?? compact(it.value)}`}>
          <span className="insp-col-value">{i === highlight || it.value === max ? compact(it.value) : ''}</span>
          <span className="insp-col-track">
            <span
              className="insp-col-fill"
              style={{ height: `${Math.max(it.value > 0 ? 2 : 0, (100 * it.value) / max)}%`, background: i === highlight ? HL : it.color ?? ONE }}
            />
          </span>
          <span className="insp-col-label">{it.label}</span>
        </div>
      ))}
    </div>
  );
}

/** One or more 100 % stacked bars sharing a legend (with each segment's share for the first row). */
export function StackBar({
  series,
  rows,
  colors = seriesColors(series),
  format = (v: number, total: number) => `${Math.round((100 * v) / total)}%`,
  ariaLabel,
}: {
  series: string[];
  rows: Array<{ label: string; values: number[] }>;
  colors?: string[];
  format?: (v: number, total: number) => string;
  ariaLabel: string;
}) {
  const first = rows[0];
  const firstTotal = first ? first.values.reduce((s, v) => s + v, 0) : 0;
  return (
    <div className="insp-stack" role="img" aria-label={ariaLabel}>
      {rows.map((r) => {
        const total = r.values.reduce((s, v) => s + v, 0);
        return (
          <div key={r.label} className="insp-stack-row">
            {rows.length > 1 && <span className="insp-stack-label">{r.label}</span>}
            <span className="insp-stack-track">
              {total > 0 &&
                r.values.map((v, i) =>
                  v > 0 ? (
                    <span
                      key={series[i]}
                      className="insp-stack-seg"
                      style={{ flexGrow: v, background: colors[i % colors.length] }}
                      title={`${r.label} · ${series[i]}: ${format(v, total)}`}
                    />
                  ) : null
                )}
            </span>
          </div>
        );
      })}
      <div className="insp-legend">
        {series.map((s, i) =>
          first && first.values[i] > 0 ? (
            <span key={s} className="insp-legend-item">
              <span className="insp-legend-swatch" style={{ background: colors[i % colors.length] }} />
              {s} <b>{firstTotal > 0 ? format(first.values[i], firstTotal) : ''}</b>
            </span>
          ) : null
        )}
      </div>
    </div>
  );
}

/** A value on a fixed scale with labelled thresholds (e.g. light score 0-1 with 0.2 and 0.5). */
export function ScaleMarker({
  value,
  min = 0,
  max = 1,
  marks,
  ariaLabel,
  format = (v: number) => v.toFixed(2),
}: {
  value: number;
  min?: number;
  max?: number;
  marks: Array<{ at: number; label: string }>;
  ariaLabel: string;
  format?: (v: number) => string;
}) {
  const pos = (v: number) => `${(100 * (Math.min(max, Math.max(min, v)) - min)) / (max - min)}%`;
  return (
    <div className="insp-scale" role="img" aria-label={ariaLabel}>
      <div className="insp-scale-track">
        {marks.map((m) => (
          <span key={m.label} className="insp-scale-tick" style={{ left: pos(m.at) }} />
        ))}
        <span className="insp-scale-marker" style={{ left: pos(value) }} title={format(value)}>
          <span className="insp-scale-marker-label">{format(value)}</span>
        </span>
      </div>
      <div className="insp-scale-labels">
        <span style={{ left: 0 }}>{format(min)}</span>
        {marks.map((m) => (
          <span key={m.label} style={{ left: pos(m.at) }}>
            {m.label}
          </span>
        ))}
        <span style={{ right: 0, left: 'auto' }}>{format(max)}</span>
      </div>
    </div>
  );
}

/** Pairs of bars per row: this thing vs a reference (e.g. building vs its barangay's typical building). */
export function CompareBars({
  rows,
  names,
  ariaLabel,
}: {
  rows: Array<{ label: string; a: number; b: number; format: (v: number) => string }>;
  names: [string, string];
  ariaLabel: string;
}) {
  return (
    <div className="insp-compare" role="img" aria-label={ariaLabel}>
      {rows.map((r) => {
        const max = Math.max(1e-9, r.a, r.b);
        const ratio = r.b > 0 ? r.a / r.b : null;
        return (
          <div key={r.label} className="insp-compare-row">
            <div className="insp-compare-head">
              <span>{r.label}</span>
              {ratio !== null && <span className="insp-compare-ratio">{ratio >= 0.95 && ratio <= 1.05 ? 'about average' : `${ratio.toFixed(1)}×`}</span>}
            </div>
            {[r.a, r.b].map((v, i) => (
              <div key={i} className="insp-bar-row" title={`${names[i]}: ${r.format(v)}`}>
                <span className="insp-bar-track">
                  <span className="insp-bar-fill" style={{ width: `${(100 * v) / max}%`, background: i === 0 ? ONE : 'var(--viz-ref)' }} />
                </span>
                <span className="insp-bar-value">{r.format(v)}</span>
              </div>
            ))}
          </div>
        );
      })}
      <div className="insp-legend">
        {names.map((n, i) => (
          <span key={n} className="insp-legend-item">
            <span className="insp-legend-swatch" style={{ background: i === 0 ? ONE : 'var(--viz-ref)' }} />
            {n}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Line chart of shares (0-1) over years, one or two series, with a hover readout. */
export function ShareLines({
  years,
  series,
  ariaLabel,
}: {
  years: number[];
  series: Array<{ name: string; values: Array<number | null> }>;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 300;
  const H = 70;
  const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (!vals.length || years.length < 2) return null;
  const lo = Math.max(0, Math.floor(Math.min(...vals) * 10) / 10 - 0.05);
  const hi = 1;
  const x = (i: number) => (W * i) / (years.length - 1);
  const y = (v: number) => H - (H * (v - lo)) / (hi - lo || 1);
  const colors = [ONE, 'var(--viz-ref)'];
  const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);
  return (
    <div className="insp-lines" role="img" aria-label={ariaLabel}>
      <div className="insp-lines-plot" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <line x1={0} x2={W} y1={y(hi)} y2={y(hi)} className="insp-grid" vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={W} y1={H} y2={H} className="insp-grid" vectorEffect="non-scaling-stroke" />
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="insp-crosshair" vectorEffect="non-scaling-stroke" />}
          {series.map((s, k) => {
            const pts = s.values
              .map((v, i) => (v === null ? null : `${x(i)},${y(v)}`))
              .filter(Boolean)
              .join(' ');
            return (
              <polyline
                key={s.name}
                points={pts}
                fill="none"
                stroke={colors[k]}
                strokeWidth={2}
                strokeDasharray={k === 1 ? '4 3' : undefined}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
        <div className="insp-lines-hits">
          {years.map((yr, i) => (
            <span key={yr} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={-1} />
          ))}
        </div>
        <span className="insp-lines-axis top">{pct(hi)}</span>
        <span className="insp-lines-axis bottom">{pct(lo)}</span>
        {hover !== null && (
          <div className="insp-lines-tip" style={{ left: `${(100 * hover) / (years.length - 1)}%` }}>
            <b>{years[hover]}</b>
            {series.map((s) => (
              <span key={s.name}>
                {s.name} {pct(s.values[hover])}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="insp-lines-years">
        <span>{years[0]}</span>
        <span>{years[years.length - 1]}</span>
      </div>
      {series.length > 1 && (
        <div className="insp-legend">
          {series.map((s, k) => (
            <span key={s.name} className="insp-legend-item">
              <span className={`insp-legend-swatch ${k === 1 ? 'dashed' : ''}`} style={{ background: colors[k] }} />
              {s.name} <b>{pct(s.values[s.values.length - 1])}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Key-value table for the Details view. */
export function KvTable({ rows, columns }: { rows: Array<Array<ReactNode>>; columns?: string[] }) {
  return (
    <table className="kv-table insp-table">
      {columns && (
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) =>
              j === 0 && !columns ? (
                <th key={j} scope="row">
                  {c}
                </th>
              ) : (
                <td key={j}>{c}</td>
              )
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="insp-detail">
      <h3 className="section-label">{title}</h3>
      {children}
    </section>
  );
}
