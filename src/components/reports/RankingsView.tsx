/**
 * Rankings (Reports > Rankings): pick a level (LGUs, congressional districts, utility areas) and a lens, sort the
 * units by any of its indicators, and see the chosen column on a province map. Ranks only where the registry allows
 * them; unranked columns are sortable but carry no rank, with the reason under the table. Figures published for a
 * larger unit than the level (vehicles for the province, electricity for utilities) do not appear as columns.
 */
import { ArrowDownUp, Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LENSES, TIER_LABELS, type Indicator, type LensId } from '../../indicators/registry';
import { FlowMark } from '../inspector/LensPanel';
import {
  RANKING_LEVELS,
  classOf,
  formatCell,
  quantileBreaks,
  rankingColumns,
  rankingCsv,
  rankingTable,
  sortRows,
  type RankingLevel,
} from '../../indicators/rankings';
import { downloadText } from '../../reports/export';
import type { ProvinceData } from '../../reports/units';
import { SEQ_BLUE } from '../../theme/palette';
import { DATA_BASE } from '../../utils/appBase';

const LENS_KEY = 'twin.rankingsLens';
const LEVEL_KEY = 'twin.rankingsLevel';

function readLevel(): RankingLevel {
  try {
    const v = window.localStorage.getItem(LEVEL_KEY);
    if (v && RANKING_LEVELS.some((l) => l.id === v)) return v as RankingLevel;
  } catch {
    // storage blocked
  }
  return 'lgu';
}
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
  const [level, setLevelState] = useState<RankingLevel>(readLevel);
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

  const setLevel = (l: RankingLevel) => {
    setLevelState(l);
    setColumnId(null);
    setOrder('best');
    setPicked(null);
    try {
      window.localStorage.setItem(LEVEL_KEY, l);
    } catch {
      // storage blocked
    }
  };

  const levelInfo = RANKING_LEVELS.find((l) => l.id === level)!;
  const units = level === 'lgu' ? province.lgus : level === 'district' ? province.districts : province.utilities;
  const lenses = LENSES.filter((l) => rankingColumns(l.id, level).length > 0);
  const activeLens = lenses.some((l) => l.id === lens) ? lens : lenses[0].id;
  const table = useMemo(() => rankingTable(activeLens, units, level), [activeLens, units, level]);
  const column = table.columns.find((c) => c.id === columnId) ?? table.columns[0];
  const rows = useMemo(() => sortRows(table, column.id, order), [table, column, order]);
  const lensInfo = LENSES.find((l) => l.id === activeLens)!;
  const unranked = table.columns.filter((c) => !c.rankAt.includes(level));
  /** LGU slug → the row unit that contains it (itself at LGU level), for the map. */
  const unitOfLgu = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of units) {
      if (u.level === 'lgu') m.set(u.lgu!, u.id);
      else for (const c of u.children) m.set(c.lgu!, u.id);
    }
    return m;
  }, [units]);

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
          <h3 className="report-title">Rankings</h3>
          <p className="report-note">
            {level === 'lgu'
              ? `${province.lgus.length} cities and municipalities of ${province.name}.`
              : level === 'district'
                ? `${province.districts.length} congressional districts (Bacolod is its own), each the sum of its LGUs.`
                : `${province.utilities.length} electric cooperative franchise areas, each the sum of the LGUs it serves.`}{' '}
            Pick a lens, then a column to sort by and to colour the map.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => downloadText(`rankings-${level}-${activeLens}-${column.id}.csv`, 'text/csv', rankingCsv(table, rows))}
          title="Every column of this lens, in the current order, with ranks and sources"
        >
          <Download size={13} /> CSV
        </button>
      </header>

      <div className="rankings-levels" role="radiogroup" aria-label="Rank">
        {RANKING_LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={l.id === level}
            className={`btn ${l.id === level ? 'active' : ''}`}
            onClick={() => setLevel(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      <div className="lens-chips" role="tablist" aria-label="Lens">
        {lenses.map((l) => (
          <button
            key={l.id}
            type="button"
            role="tab"
            aria-selected={l.id === activeLens}
            className={`lens-chip ${l.id === activeLens ? 'active' : ''}`}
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
                <th scope="col">{levelInfo.one}</th>
                {table.columns.map((c) => (
                  <th
                    key={c.id}
                    scope="col"
                    className={`num ${c.id === column.id ? 'active' : ''}`}
                    aria-sort={c.id === column.id ? (order === 'best') === (c.direction !== -1) ? 'descending' : 'ascending' : 'none'}
                  >
                    <button type="button" className="rankings-sort" onClick={() => sortBy(c)} title={[c.source, `${c.tier}: ${TIER_LABELS[c.tier]}`, c.note].filter(Boolean).join('\n')}>
                      <FlowMark flow={c.flow} /> {c.label}
                      {c.unit ? <span className="rankings-unit"> {c.unit}</span> : null}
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
                const lguLink = (u: { lgu: string | null; name: string }) =>
                  onOpenLgu && u.lgu ? (
                    <button key={u.lgu} type="button" className="link-btn" onClick={() => onOpenLgu(u.lgu!)} title={`Open the ${u.name} report`}>
                      {u.name}
                    </button>
                  ) : (
                    <span key={u.lgu ?? u.name}>{u.name}</span>
                  );
                return (
                  <tr
                    key={id}
                    className={`${picked === id ? 'picked' : ''} ${hover === id ? 'hover' : ''}`}
                    onMouseEnter={() => setHover(id)}
                    onMouseLeave={() => setHover(null)}
                    onClick={() => setPicked(id)}
                  >
                    <td className="num">{rank ?? '–'}</td>
                    <th scope="row">
                      {r.unit.level === 'lgu' ? (
                        lguLink(r.unit)
                      ) : (
                        <>
                          {r.unit.name}
                          <span className="rankings-members">{r.unit.children.map(lguLink)}</span>
                        </>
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
          unitOfLgu={unitOfLgu}
          values={new Map(table.rows.map((r) => [r.unit.id, r.cells[column.id]?.value ?? null]))}
          ranks={new Map(table.rows.map((r) => [r.unit.id, r.cells[column.id]?.rank ?? null]))}
          names={new Map(table.rows.map((r) => [r.unit.id, r.unit.name]))}
          byLevel={levelInfo.label}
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
        {level === 'utility' && <li>There are only {province.utilities.length} utility areas: read their ranks as a comparison, not a league table.</li>}
        {(activeLens === 'elections' || activeLens === 'national-vote') && (
          <li>
            Election results are counted per city or municipality (COMELEC via OpenHalalan) and summed to districts; national
            races here are this province&apos;s partial counts. Neither direction is better, so 1 is the largest.
          </li>
        )}
        {activeLens === 'elections-barangay' && (
          <li>
            2025 figures from COMELEC&apos;s clustered-precinct election returns, summed to barangays, LGUs and districts:
            turnout is voters ÷ registered voters of the summed precincts. Neither direction is better, so 1 is the largest.
          </li>
        )}
        {level !== 'lgu' && <li>Districts and utility areas are sums of their LGUs: counts add up, rates are ratios of the sums, and shares are weighted by households or residents.</li>}
        <li>Figures published only for a larger area are not split up and are not columns here: vehicle registrations (province), electricity sales (utility areas{level === 'utility' ? ', ranked above' : ''}).</li>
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
  /** LGU slug → id of the row unit containing it. Values, ranks, names, hover and picked are keyed by row id. */
  unitOfLgu: Map<string, string>;
  byLevel: string;
  column: Indicator;
  values: Map<string, number | null>;
  ranks: Map<string, number | null>;
  names: Map<string, string>;
  hover: string | null;
  picked: string | null;
  onHover: (lgu: string | null) => void;
  onPick: (lgu: string) => void;
}

function ProvinceMap({ shapes, unitOfLgu, byLevel, column, values, ranks, names, hover, picked, onHover, onPick }: MapProps) {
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
  const unitOf = (lgu: string) => unitOfLgu.get(lgu) ?? lgu;
  const fill = (lgu: string) => {
    const v = values.get(unitOf(lgu));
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
          {focus ? `${names.get(focus) ?? focus}: ${formatCell(column, focusValue)}${column.unit ? ` ${column.unit}` : ''}${focusRank ? ` · #${focusRank}` : ''}` : `Hover or select ${byLevel === 'LGUs' ? 'an LGU' : byLevel === 'Districts' ? 'a district' : 'a utility area'}`}
        </span>
      </figcaption>
      {geo ? (
        <svg viewBox={`-4 -4 ${geo.W + 8} ${geo.H + 8}`} role="img" aria-label={`Map of ${column.label} by ${byLevel === 'LGUs' ? 'LGU' : byLevel.toLowerCase()}`} onMouseLeave={() => onHover(null)}>
          {geo.paths.map((p) => {
            const u = unitOf(p.lgu);
            return (
              <path
                key={p.lgu}
                d={p.d}
                fill={fill(p.lgu)}
                className={`rankings-lgu ${u === focus ? 'focus' : ''}`}
                onMouseEnter={() => onHover(u)}
                onClick={() => onPick(u)}
              >
                <title>{`${names.get(u) ?? u}: ${formatCell(column, values.get(u) ?? null)}`}</title>
              </path>
            );
          })}
          {focus && geo.paths.filter((p) => unitOf(p.lgu) === focus).map((p) => <path key={`focus-${p.lgu}`} d={p.d} className="rankings-lgu-outline" />)}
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
      <p className="report-note">
        {values.size >= 10 ? `Five classes with about the same number of ${byLevel === 'LGUs' ? 'LGUs' : byLevel.toLowerCase()} each` : `Five classes over only ${values.size} ${byLevel.toLowerCase()}, so some are empty`}; darker is higher.
      </p>
    </figure>
  );
}
