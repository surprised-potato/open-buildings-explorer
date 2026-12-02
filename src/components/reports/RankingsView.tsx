/**
 * LGU rankings (Reports > Rankings): pick a lens, sort the 32 LGUs by any of its indicators, and see the chosen
 * column on a province map. Ranks only where the registry allows them; unranked columns are sortable but carry no
 * rank, with the reason under the table.
 */
import { ArrowDownUp, Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LENSES, TIER_LABELS, type Indicator, type LensId } from '../../indicators/registry';
import { classOf, formatCell, quantileBreaks, rankingCsv, rankingTable, sortRows } from '../../indicators/rankings';
import { downloadText } from '../../reports/export';
import type { ProvinceData } from '../../reports/units';
import { SEQ_BLUE } from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';

const LENS_KEY = 'twin.rankingsLens';
/** Light to dark, low to high; both ends stay visible on light and dark surfaces. */
const RAMP = SEQ_BLUE.slice(1, 6);

type Ring = Array<[number, number]>;
interface LguShape {
  lgu: string;
  rings: Ring[];
}

let shapesPromise: Promise<LguShape[]> | null = null;
function loadShapes(): Promise<LguShape[]> {
  shapesPromise ??= fetch(`${DATA_BASE}data/_region/boundaries.geojson`)
    .then((r) => (r.ok ? r.json() : { features: [] }))
    .then((fc: { features: Array<{ properties: { level?: string; lgu?: string }; geometry: { type: string; coordinates: unknown } }> }) =>
      fc.features
        .filter((f) => f.properties.level !== 'barangay' && f.properties.lgu)
        .map((f) => {
          const polys = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) as Ring[][];
          return { lgu: f.properties.lgu!, rings: polys.flat() };
        })
    )
    .catch(() => {
      shapesPromise = null;
      return [];
    });
  return shapesPromise;
}

function readLens(): LensId {
  try {
    const v = window.localStorage.getItem(LENS_KEY);
    if (v && LENSES.some((l) => l.id === v)) return v as LensId;
  } catch {
    // storage blocked
  }
  return 'people';
}

export interface RankingsViewProps {
  province: ProvinceData;
  /** Open an LGU's report. */
  onOpenLgu?: (slug: string) => void;
  /** Injected in tests. */
  shapes?: LguShape[];
}

export function RankingsView({ province, onOpenLgu, shapes: givenShapes }: RankingsViewProps) {
  const [lens, setLensState] = useState<LensId>(readLens);
  const [columnId, setColumnId] = useState<string | null>(null);
  const [order, setOrder] = useState<'best' | 'worst'>('best');
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [shapes, setShapes] = useState<LguShape[] | null>(givenShapes ?? null);

  useEffect(() => {
    if (givenShapes) return;
    let live = true;
    void loadShapes().then((s) => live && setShapes(s));
    return () => {
      live = false;
    };
  }, [givenShapes]);

  const setLens = (l: LensId) => {
    setLensState(l);
    setColumnId(null);
    setOrder('best');
    try {
      window.localStorage.setItem(LENS_KEY, l);
    } catch {
      // storage blocked
    }
  };

  const table = useMemo(() => rankingTable(lens, province.lgus), [lens, province]);
  const column = table.columns.find((c) => c.id === columnId) ?? table.columns[0];
  const rows = useMemo(() => sortRows(table, column.id, order), [table, column, order]);
  const lensInfo = LENSES.find((l) => l.id === lens)!;
  const unranked = table.columns.filter((c) => !c.rankAt.includes('lgu'));

  const sortBy = (c: Indicator) => {
    if (c.id === column.id) setOrder((o) => (o === 'best' ? 'worst' : 'best'));
    else {
      setColumnId(c.id);
      setOrder('best');
    }
  };

  return (
    <div className="rankings">
      <header className="rankings-head">
        <div>
          <h3 className="report-title">LGU rankings</h3>
          <p className="report-note">
            {province.lgus.length} cities and municipalities of {province.name}. Pick a lens, then a column to sort by
            and to colour the map.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => downloadText(`rankings-${lens}-${column.id}.csv`, 'text/csv', rankingCsv(table, rows))}
          title="Every column of this lens, in the current order, with ranks and sources"
        >
          <Download size={13} /> CSV
        </button>
      </header>

      <div className="lens-chips" role="tablist" aria-label="Lens">
        {LENSES.map((l) => (
          <button
            key={l.id}
            type="button"
            role="tab"
            aria-selected={l.id === lens}
            className={`lens-chip ${l.id === lens ? 'active' : ''}`}
            onClick={() => setLens(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      <p className="report-note">{lensInfo.description}</p>

      <div className="rankings-body">
        <div className="report-table-wrap rankings-table-wrap">
          <table className="report-table rankings-table">
            <thead>
              <tr>
                <th scope="col" className="num">#</th>
                <th scope="col">LGU</th>
                {table.columns.map((c) => (
                  <th
                    key={c.id}
                    scope="col"
                    className={`num ${c.id === column.id ? 'active' : ''}`}
                    aria-sort={c.id === column.id ? (order === 'best') === (c.direction !== -1) ? 'descending' : 'ascending' : 'none'}
                  >
                    <button type="button" className="rankings-sort" onClick={() => sortBy(c)} title={[c.source, `${c.tier}: ${TIER_LABELS[c.tier]}`, c.note].filter(Boolean).join('\n')}>
                      {c.label}
                      {c.unit ? <span className="rankings-unit"> {c.unit}</span> : null}
                      {!c.rankAt.includes('lgu') && <span className="rankings-unit"> (not ranked)</span>}
                      {c.id === column.id && <ArrowDownUp size={11} aria-hidden="true" />}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const lgu = r.unit.lgu!;
                const rank = r.cells[column.id]?.rank;
                return (
                  <tr
                    key={r.unit.id}
                    className={`${picked === lgu ? 'picked' : ''} ${hover === lgu ? 'hover' : ''}`}
                    onMouseEnter={() => setHover(lgu)}
                    onMouseLeave={() => setHover(null)}
                    onClick={() => setPicked(lgu)}
                  >
                    <td className="num">{rank ?? '–'}</td>
                    <th scope="row">
                      {onOpenLgu ? (
                        <button type="button" className="link-btn" onClick={() => onOpenLgu(lgu)} title={`Open the ${r.unit.name} report`}>
                          {r.unit.name}
                        </button>
                      ) : (
                        r.unit.name
                      )}
                    </th>
                    {table.columns.map((c) => {
                      const cell = r.cells[c.id];
                      return (
                        <td key={c.id} className={`num ${c.id === column.id ? 'active' : ''}`}>
                          {formatCell(c, cell?.value ?? null)}
                          {cell?.rank && c.id !== column.id ? <span className="rankings-rank"> #{cell.rank}</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <ProvinceMap
          shapes={shapes}
          column={column}
          values={new Map(table.rows.map((r) => [r.unit.lgu!, r.cells[column.id]?.value ?? null]))}
          ranks={new Map(table.rows.map((r) => [r.unit.lgu!, r.cells[column.id]?.rank ?? null]))}
          names={new Map(province.lgus.map((u) => [u.lgu!, u.name]))}
          hover={hover}
          picked={picked}
          onHover={setHover}
          onPick={setPicked}
        />
      </div>

      <ul className="report-caveats">
        <li>
          Ranks: 1 is the best where a direction is clear ({column.direction === 1 ? 'higher is better here' : column.direction === -1 ? 'lower is better here' : 'here neither is, so 1 is the largest'}). Ties share a rank.
        </li>
        {unranked.map((c) => (
          <li key={c.id}>
            {c.label} is shown but not ranked{c.note ? `: ${c.note}` : '.'}
          </li>
        ))}
        <li>Letters on hover: A published count, B derived from published data, C modelled or assumed. No composite score is computed.</li>
      </ul>
    </div>
  );
}

interface MapProps {
  shapes: LguShape[] | null;
  column: Indicator;
  values: Map<string, number | null>;
  ranks: Map<string, number | null>;
  names: Map<string, string>;
  hover: string | null;
  picked: string | null;
  onHover: (lgu: string | null) => void;
  onPick: (lgu: string) => void;
}

function ProvinceMap({ shapes, column, values, ranks, names, hover, picked, onHover, onPick }: MapProps) {
  const geo = useMemo(() => {
    if (!shapes?.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of shapes) for (const r of s.rings) for (const [x, y] of r) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180);
    const W = 400;
    const s = W / ((x1 - x0) * k);
    const H = (y1 - y0) * s;
    const paths = shapes.map((sh) => ({
      lgu: sh.lgu,
      d: sh.rings
        .map((r) => r.map(([x, y], i) => `${i ? 'L' : 'M'}${((x - x0) * k * s).toFixed(1)},${((y1 - y) * s).toFixed(1)}`).join('') + 'Z')
        .join(''),
    }));
    return { W, H, paths };
  }, [shapes]);

  const breaks = useMemo(() => quantileBreaks([...values.values()]), [values]);
  const fill = (lgu: string) => {
    const v = values.get(lgu);
    return v === null || v === undefined ? 'var(--bg-surface-elevated)' : RAMP[classOf(v, breaks)];
  };
  const focus = hover ?? picked;
  const focusValue = focus ? values.get(focus) ?? null : null;
  const focusRank = focus ? ranks.get(focus) ?? null : null;

  return (
    <figure className="rankings-map">
      <figcaption>
        <span className="report-chart-title">{column.label}</span>
        <span className="report-note rankings-readout" aria-live="polite">
          {focus ? `${names.get(focus) ?? focus}: ${formatCell(column, focusValue)}${column.unit ? ` ${column.unit}` : ''}${focusRank ? ` · #${focusRank}` : ''}` : 'Hover or select an LGU'}
        </span>
      </figcaption>
      {geo ? (
        <svg viewBox={`-4 -4 ${geo.W + 8} ${geo.H + 8}`} role="img" aria-label={`Map of ${column.label} by LGU`} onMouseLeave={() => onHover(null)}>
          {geo.paths.map((p) => (
            <path
              key={p.lgu}
              d={p.d}
              fill={fill(p.lgu)}
              className={`rankings-lgu ${p.lgu === focus ? 'focus' : ''}`}
              onMouseEnter={() => onHover(p.lgu)}
              onClick={() => onPick(p.lgu)}
            >
              <title>{`${names.get(p.lgu) ?? p.lgu}: ${formatCell(column, values.get(p.lgu) ?? null)}`}</title>
            </path>
          ))}
          {focus && geo.paths.filter((p) => p.lgu === focus).map((p) => <path key="focus" d={p.d} className="rankings-lgu-outline" />)}
        </svg>
      ) : (
        <p className="report-note">{shapes ? 'No boundaries to draw.' : 'Loading the map…'}</p>
      )}
      {breaks.length > 0 && (
        <div className="rankings-legend" aria-label="Map classes">
          {RAMP.map((c, i) => (
            <span key={c} className="rankings-legend-item">
              <span className="rankings-swatch" style={{ background: c }} />
              {i === 0 ? `under ${formatCell(column, breaks[0])}` : i === RAMP.length - 1 ? `${formatCell(column, breaks[i - 1])}+` : `${formatCell(column, breaks[i - 1])}–${formatCell(column, breaks[i])}`}
            </span>
          ))}
          <span className="rankings-legend-item">
            <span className="rankings-swatch none" />
            no data
          </span>
        </div>
      )}
      <p className="report-note">Five classes with about the same number of LGUs each; darker is higher.</p>
    </figure>
  );
}
