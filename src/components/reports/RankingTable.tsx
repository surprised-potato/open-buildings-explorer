/**
 * The ranking table shared by Reports > Rankings and the inspectors' Lenses tab: one row per unit, one column per
 * indicator of a lens, sorted by a column. Cells show the value with the rank beside it (Rankings), or only ranks or
 * only totals (the inspector's Rank | Totals switch). Unranked columns carry no rank (registry rankAt).
 */
import { ArrowDownUp } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { TIER_LABELS, type Indicator } from '../../indicators/registry';
import { formatCell, type RankingRow, type RankingTable } from '../../indicators/rankings';
import type { ReportUnit } from '../../reports/units';
import { FlowMark } from '../inspector/LensPanel';

export type RankingCellMode = 'both' | 'rank' | 'total';

export interface RankingTableViewProps {
  table: RankingTable;
  rows: RankingRow[];
  column: Indicator;
  order: 'best' | 'worst';
  onSort: (c: Indicator) => void;
  mode?: RankingCellMode;
  /** Header of the name column ("LGU", "Barangay", ...). */
  unitLabel: string;
  renderName?: (u: ReportUnit) => ReactNode;
  /** An extra column after the name (the LGU of each barangay). */
  extra?: { label: string; render: (u: ReportUnit) => ReactNode };
  /** The unit being inspected: highlighted and scrolled into view. */
  subjectId?: string | null;
  picked?: string | null;
  hover?: string | null;
  onHover?: (id: string | null) => void;
  onPick?: (u: ReportUnit) => void;
  className?: string;
}

export function RankingTableView({
  table,
  rows,
  column,
  order,
  onSort,
  mode = 'both',
  unitLabel,
  renderName,
  extra,
  subjectId,
  picked,
  hover,
  onHover,
  onPick,
  className = '',
}: RankingTableViewProps) {
  const level = table.level;
  const wrap = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // Scroll the inspected unit into view within the table's own box (not the page).
    const box = wrap.current;
    const row = box?.querySelector<HTMLTableRowElement>('tr.subject');
    if (box && row) box.scrollTop = Math.max(0, row.offsetTop - box.clientHeight / 2);
  }, [subjectId, column.id, order]);

  return (
    <div className={`report-table-wrap rankings-table-wrap ${className}`} ref={wrap}>
      <table className="report-table rankings-table">
        <thead>
          <tr>
            <th scope="col" className="num">#</th>
            <th scope="col">{unitLabel}</th>
            {extra && <th scope="col">{extra.label}</th>}
            {table.columns.map((c) => (
              <th
                key={c.id}
                scope="col"
                className={`num ${c.id === column.id ? 'active' : ''}`}
                aria-sort={c.id === column.id ? ((order === 'best') === (c.direction !== -1) ? 'descending' : 'ascending') : 'none'}
              >
                <button type="button" className="rankings-sort" onClick={() => onSort(c)} title={[c.source, `${c.tier}: ${TIER_LABELS[c.tier]}`, c.note].filter(Boolean).join('\n')}>
                  <FlowMark flow={c.flow} /> {c.label}
                  {c.unit && mode !== 'rank' ? <span className="rankings-unit"> {c.unit}</span> : null}
                  {!c.rankAt.includes(level) && <span className="rankings-unit"> (not ranked)</span>}
                  {c.id === column.id && <ArrowDownUp size={11} aria-hidden="true" />}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const id = r.unit.id;
            const rank = r.cells[column.id]?.rank;
            return (
              <tr
                key={id}
                className={`${picked === id ? 'picked' : ''} ${hover === id ? 'hover' : ''} ${subjectId === id ? 'subject' : ''}`}
                aria-current={subjectId === id ? 'true' : undefined}
                onMouseEnter={onHover ? () => onHover(id) : undefined}
                onMouseLeave={onHover ? () => onHover(null) : undefined}
                onClick={onPick ? () => onPick(r.unit) : undefined}
              >
                <td className="num">{rank ?? '–'}</td>
                <th scope="row">{renderName ? renderName(r.unit) : r.unit.name}</th>
                {extra && <td>{extra.render(r.unit)}</td>}
                {table.columns.map((c) => {
                  const cell = r.cells[c.id];
                  const active = c.id === column.id;
                  return (
                    <td key={c.id} className={`num ${active ? 'active' : ''}`}>
                      {mode === 'rank' ? (
                        cell?.rank ? `#${cell.rank}` : '–'
                      ) : (
                        <>
                          {formatCell(c, cell?.value ?? null)}
                          {mode === 'both' && cell?.rank && !active ? <span className="rankings-rank"> #{cell.rank}</span> : null}
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
