import { ChevronRight, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { chartToSvg } from '../../reports/charts';
import type { ReportOutput, ReportTable } from '../../reports/types';

/** Sort key of a cell: numbers (also "1,234", "12.5%", "₱3 M", "+4%") sort as numbers, "–" last. */
export function sortKey(c: string | number | null): number | string | null {
  if (c === null || c === '' || c === '–') return null;
  if (typeof c === 'number') return c;
  const m = /^[+₱-]?\s*₱?(-?[\d,]+(?:\.\d+)?)\s*(B|M)?/.exec(c.trim());
  if (m) {
    const v = parseFloat(m[1].replace(/,/g, ''));
    const neg = c.trim().startsWith('-');
    const scale = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : 1;
    return (neg && v > 0 ? -v : v) * scale;
  }
  return c.toLowerCase();
}

function compare(a: string | number | null, b: string | number | null): number {
  const x = sortKey(a);
  const y = sortKey(b);
  if (x === null) return y === null ? 0 : 1;
  if (y === null) return -1;
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  return String(x).localeCompare(String(y));
}

const PAGE = 300;

export function ReportTableView({ table, onOpenRow }: { table: ReportTable; onOpenRow?: (id: string) => void }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [filter, setFilter] = useState('');
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    let list = table.rows.map((row, i) => ({ row, id: table.rowIds?.[i] ?? null }));
    const q = filter.trim().toLowerCase();
    if (q) list = list.filter((r) => r.row.some((c) => c !== null && String(c).toLowerCase().includes(q)));
    if (sort) list = [...list].sort((a, b) => sort.dir * compare(a.row[sort.col], b.row[sort.col]));
    return list;
  }, [table, sort, filter]);
  const shown = all ? rows : rows.slice(0, PAGE);
  const big = table.rows.length > 12;
  const clickable = Boolean(onOpenRow && table.rowIds);

  const toggle = (col: number) =>
    setSort((s) => {
      // Text columns start A→Z, number columns start high→low; a third click clears.
      const numeric = typeof sortKey(table.rows.find((r) => sortKey(r[col]) !== null)?.[col] ?? null) === 'number';
      const first: 1 | -1 = numeric ? -1 : 1;
      if (!s || s.col !== col) return { col, dir: first };
      if (s.dir === first) return { col, dir: (-first) as 1 | -1 };
      return null;
    });

  return (
    <div className="report-table-block">
      {big && (
        <label className="report-filter">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            className="text-input"
            placeholder={`Filter ${table.rows.length} rows…`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter table rows"
          />
          {filter && <span className="report-note">{rows.length} match</span>}
        </label>
      )}
      <div className="report-table-wrap">
        <table className="report-table">
          <thead>
            <tr>
              {table.columns.map((c, i) => (
                <th key={c} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" className="report-sort" onClick={() => toggle(i)} title="Sort">
                    {c}
                    <span aria-hidden="true">{sort?.col === i ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</span>
                  </button>
                </th>
              ))}
              {clickable && <th aria-label="Open" />}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row, id }, i) => (
              <tr
                key={id ?? i}
                className={clickable && id ? 'report-row-link' : undefined}
                onClick={clickable && id ? () => onOpenRow!(id) : undefined}
                tabIndex={clickable && id ? 0 : undefined}
                onKeyDown={
                  clickable && id
                    ? (e) => {
                        if (e.key === 'Enter') onOpenRow!(id);
                      }
                    : undefined
                }
              >
                {row.map((c, j) => (
                  <td key={j} className={typeof sortKey(c) === 'number' && j > 0 ? 'num' : undefined}>
                    {c === null ? '' : typeof c === 'number' ? c.toLocaleString('en-PH') : c}
                  </td>
                ))}
                {clickable && <td className="report-row-go">{id && <ChevronRight size={13} aria-hidden="true" />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE && (
        <p className="report-note">
          {all ? `All ${rows.length} rows.` : `Showing ${PAGE} of ${rows.length} rows.`}{' '}
          <button type="button" className="btn btn-link" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : 'Show all'}
          </button>
        </p>
      )}
    </div>
  );
}

export function ReportView({ report, onOpenRow }: { report: ReportOutput; onOpenRow?: (id: string) => void }) {
  return (
    <>
      <h3 className="report-title">{report.title}</h3>
      <p className="report-note">{report.subtitle}</p>
      {report.sections.map((s, si) => (
        <div key={`${report.title}-${si}-${s.heading}`} className="report-section">
          {!(si === 0 && s.tiles) && <h4>{s.heading}</h4>}
          {s.tiles && (
            <div className="report-tiles">
              {s.tiles.map((t) => (
                <div key={t.label} className="report-tile">
                  <span className="report-tile-label">{t.label}</span>
                  <span className="report-tile-value">{t.value}</span>
                  {t.sub && <span className="report-tile-sub">{t.sub}</span>}
                </div>
              ))}
            </div>
          )}
          {s.facts && (
            <dl className="report-facts">
              {s.facts.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {s.charts?.length ? (
            <div className="report-charts">
              {s.charts.map((c) => {
                const svg = chartToSvg(c);
                return svg ? (
                  <figure key={c.title} className="report-chart">
                    <figcaption>{c.title}</figcaption>
                    <div dangerouslySetInnerHTML={{ __html: svg }} />
                    {c.note && <p className="report-note">{c.note}</p>}
                  </figure>
                ) : null;
              })}
            </div>
          ) : null}
          {s.table && <ReportTableView table={s.table} onOpenRow={onOpenRow} />}
          {s.note && <p className="report-note">{s.note}</p>}
        </div>
      ))}
      {report.caveats.length > 0 && (
        <div className="report-section">
          <h4>Caveats</h4>
          <ul className="report-caveats">
            {report.caveats.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
