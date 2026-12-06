/**
 * One indicator across the peers as a ranked bar chart (inspector Lenses tab): one row per unit with its rank, name, a
 * bar and the number, the inspected unit highlighted, and a marker at the median. Bars show the percentile (0–100) or
 * the value (from zero, or on a log scale when the values are very skewed, as the map does).
 */
import { useEffect, useMemo, useRef } from 'react';
import { formatIndicator, type Indicator } from '../../indicators/registry';
import { ordinalPercentile, percentileRanks, valueDomain, valuePosition, type ColorBy } from '../../indicators/lensMap';
import type { RankingRow } from '../../indicators/rankings';
import type { ReportUnit } from '../../reports/units';

export interface BarRankingProps {
  column: Indicator;
  /** Rows sorted for display (best or largest first). */
  rows: RankingRow[];
  colorBy: ColorBy;
  subjectId: string;
  /** Bar colour (the lens accent). */
  accent: string;
  onPick?: (u: ReportUnit) => void;
}

export function BarRanking({ column, rows, colorBy, subjectId, accent, onPick }: BarRankingProps) {
  const values = useMemo(() => new Map(rows.map((r) => [r.unit.id, r.cells[column.id]?.value ?? null])), [rows, column.id]);
  const pct = useMemo(() => percentileRanks(values), [values]);
  const domain = useMemo(() => valueDomain([...values.values()]), [values]);
  // Value bars start at zero unless values go below it or the scale is logarithmic.
  const scale = useMemo(() => (domain ? { ...domain, min: domain.log || domain.min < 0 ? domain.min : 0 } : null), [domain]);
  const pos = (id: string) => {
    const v = values.get(id);
    if (v === null || v === undefined) return null;
    return colorBy === 'percentile' ? (pct.get(id) ?? 0) / 100 : scale ? valuePosition(v, scale) : 0;
  };
  const medianPos = colorBy === 'percentile' ? 0.5 : scale && domain ? valuePosition(domain.median, scale) : null;

  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const b = box.current;
    const row = b?.querySelector<HTMLElement>('.bar-rank-row.subject');
    if (b && row) b.scrollTop = Math.max(0, row.offsetTop - b.clientHeight / 2);
  }, [subjectId, column.id]);

  return (
    <div className="bar-rank" ref={box} role="table" aria-label={`${column.label}, ${colorBy === 'percentile' ? 'percentile' : 'value'} bars`}>
      {rows.map((r) => {
        const id = r.unit.id;
        const v = values.get(id) ?? null;
        const p = pos(id);
        const cell = r.cells[column.id];
        const tip = `${r.unit.name}: ${formatIndicator(column, v)}${column.unit ? ` ${column.unit}` : ''}${pct.has(id) ? ` · ${ordinalPercentile(pct.get(id)!)}` : ''}${cell?.rank ? ` · #${cell.rank}` : ''}`;
        return (
          <div
            key={id}
            role="row"
            className={`bar-rank-row ${id === subjectId ? 'subject' : ''} ${onPick ? 'clickable' : ''}`}
            aria-current={id === subjectId ? 'true' : undefined}
            title={tip}
            onClick={onPick ? () => onPick(r.unit) : undefined}
          >
            <span role="cell" className="bar-rank-n">{cell?.rank ?? '–'}</span>
            <span role="cell" className="bar-rank-name">{r.unit.name}</span>
            <span role="cell" className="bar-rank-track">
              {p !== null && <span className="bar-rank-bar" style={{ width: `${Math.max(1.5, 100 * p)}%`, background: accent }} />}
              {medianPos !== null && <span className="bar-rank-median" style={{ left: `${100 * medianPos}%` }} />}
            </span>
            <span role="cell" className="bar-rank-v">
              {colorBy === 'percentile' && pct.has(id) ? `${Math.round(pct.get(id)!)}` : formatIndicator(column, v, false)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
