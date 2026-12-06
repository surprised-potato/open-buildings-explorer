/**
 * Rankings (Reports > Rankings): pick a level (LGUs, barangays, congressional districts, utility areas) and a lens,
 * sort the units by any of its indicators, and see the chosen column on a province map; "Show on map" draws it on the
 * main map as an LGU or barangay lens. Ranks only where the registry allows
 * them; unranked columns are sortable but carry no rank, with the reason under the table. Figures published for a
 * larger unit than the level (vehicles for the province, electricity for utilities) do not appear as columns.
 */
import { Download, MapIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LENSES, type Indicator, type LensId } from '../../indicators/registry';
import { RankingTableView } from './RankingTable';
import { INDICATOR_BY_ID } from '../../indicators/registry';
import { measuresOf, type Measure } from '../../indicators/measures';
import { MeasureIcon } from '../../indicators/icons';
import { ColorBySwitch } from '../inspector/LensPanel';
import { useLensViewState } from '../../indicators/lensViewStore';
import { rampColor, valueDomain, valuePosition, type ColorBy } from '../../indicators/lensMap';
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
/** An LGU outline, or a barangay's (`lgu` is then "slug/barangay name", the barangay unit's key). */
interface LguShape {
  lgu: string;
  rings: Ring[];
}
interface Shapes {
  lgus: LguShape[];
  barangays: LguShape[];
}

let shapesPromise: Promise<Shapes> | null = null;
function loadShapes(): Promise<Shapes> {
  shapesPromise ??= fetch(`${DATA_BASE}data/_region/boundaries.geojson`)
    .then((r) => (r.ok ? r.json() : { features: [] }))
    .then((fc: { features: Array<{ properties: { level?: string; lgu?: string; name?: string }; geometry: { type: string; coordinates: unknown } }> }) => {
      const out: Shapes = { lgus: [], barangays: [] };
      for (const f of fc.features) {
        if (!f.properties.lgu) continue;
        const polys = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) as Ring[][];
        if (f.properties.level === 'barangay') out.barangays.push({ lgu: `${f.properties.lgu}/${f.properties.name ?? ''}`, rings: polys.flat() });
        else out.lgus.push({ lgu: f.properties.lgu, rings: polys.flat() });
      }
      return out;
    })
    .catch(() => {
      shapesPromise = null;
      return { lgus: [], barangays: [] };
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
  /** Draw a column on the main map as a lens at the LGU or barangay level. */
  onShowOnMap?: (lens: LensId, tier: 'lgu' | 'barangay', choice: string) => void;
  /** Injected in tests. */
  shapes?: LguShape[];
  barangayShapes?: LguShape[];
}

export function RankingsView({ province, onOpenLgu, onShowOnMap, shapes: givenShapes, barangayShapes }: RankingsViewProps) {
  const [lens, setLensState] = useState<LensId>(readLens);
  const [level, setLevelState] = useState<RankingLevel>(readLevel);
  const [columnId, setColumnId] = useState<string | null>(null);
  const [order, setOrder] = useState<'best' | 'worst'>('best');
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  /** Barangay level: one LGU's barangays, or every barangay of the province (''). */
  const [lguFilter, setLguFilter] = useState('');
  const [shapes, setShapes] = useState<Shapes | null>(givenShapes ? { lgus: givenShapes, barangays: barangayShapes ?? [] } : null);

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
  const units = useMemo(
    () =>
      level === 'lgu'
        ? province.lgus
        : level === 'barangay'
          ? province.barangays.filter((b) => !lguFilter || b.lgu === lguFilter)
          : level === 'district'
            ? province.districts
            : province.utilities,
    [level, lguFilter, province]
  );
  const lenses = LENSES.filter((l) => rankingColumns(l.id, level).length > 0);
  const activeLens = lenses.some((l) => l.id === lens) ? lens : lenses[0].id;
  const table = useMemo(() => rankingTable(activeLens, units, level), [activeLens, units, level]);
  /** One column per measure, in the form picked for it (Total, Share...); the CSV keeps every form. */
  const [forms, setForms] = useState<Record<string, string>>({});
  const measures = useMemo(() => measuresOf(table.columns), [table]);
  const measureByIndicator = useMemo(() => {
    const m = new Map<string, Measure>();
    for (const x of measures) for (const v of x.variants) m.set(v.indicator, x);
    return m;
  }, [measures]);
  const shown = useMemo(
    () => ({
      ...table,
      columns: measures.map((m) => INDICATOR_BY_ID.get(forms[m.id] && m.variants.some((v) => v.indicator === forms[m.id]) ? forms[m.id] : m.variants[0].indicator)!),
    }),
    [table, measures, forms]
  );
  const column = shown.columns.find((c) => c.id === columnId) ?? shown.columns[0];
  const rows = useMemo(() => sortRows(table, column.id, order), [table, column, order]);
  const { colorBy } = useLensViewState();
  const columnMeasure = measureByIndicator.get(column.id);
  const lensInfo = LENSES.find((l) => l.id === activeLens)!;
  const unranked = table.columns.filter((c) => !c.rankAt.includes(level));
  /** Shape key (LGU slug, or "slug/barangay") → the row unit that contains it (itself at LGU and barangay level). */
  const unitOfLgu = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of units) {
      if (u.level === 'lgu') m.set(u.lgu!, u.id);
      else if (u.level === 'barangay') m.set(`${u.lgu}/${u.name}`, u.id);
      else for (const c of u.children) m.set(c.lgu!, u.id);
    }
    return m;
  }, [units]);
  const mapShapes = useMemo(() => {
    if (!shapes) return null;
    if (level !== 'barangay') return shapes.lgus;
    return shapes.barangays.filter((b) => !lguFilter || b.lgu.startsWith(`${lguFilter}/`));
  }, [shapes, level, lguFilter]);
  const lguNames = useMemo(() => new Map(province.lgus.map((l) => [l.lgu!, l.name])), [province]);

  const lguLink = (u: { lgu: string | null; name: string }) =>
    onOpenLgu && u.lgu ? (
      <button key={u.lgu} type="button" className="link-btn" onClick={() => onOpenLgu(u.lgu!)} title={`Open the ${u.name} report`}>
        {u.name}
      </button>
    ) : (
      <span key={u.lgu ?? u.name}>{u.name}</span>
    );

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
              : level === 'barangay'
                ? `${units.length} barangays${lguFilter ? ` of ${lguNames.get(lguFilter) ?? lguFilter}` : ` of ${province.name}`}, ranked among those shown.`
                : level === 'district'
                ? `${province.districts.length} congressional districts (Bacolod is its own), each the sum of its LGUs.`
                : `${province.utilities.length} electric cooperative franchise areas, each the sum of the LGUs it serves.`}{' '}
            Pick a lens, then a column to sort by and to colour the map.
          </p>
        </div>
        {onShowOnMap && (
          <button
            type="button"
            className="btn"
            onClick={() => onShowOnMap(activeLens, level === 'barangay' ? 'barangay' : 'lgu', `${column.id}@${level}`)}
            title={`Colour the main map by ${column.label}, ${level === 'barangay' ? 'by barangay' : 'by LGU'}: a click there opens the ${level === 'barangay' ? 'barangay' : 'LGU'}`}
          >
            <MapIcon size={13} /> Show on map
          </button>
        )}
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
      {level === 'barangay' && (
        <label className="rankings-filter">
          <span>Barangays of</span>
          <select className="text-input" value={lguFilter} onChange={(e) => setLguFilter(e.target.value)} aria-label="Barangays of">
            <option value="">All LGUs</option>
            {province.lgus.map((l) => (
              <option key={l.lgu} value={l.lgu!}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      )}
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
      <div className="rankings-sorted">
        {columnMeasure && <MeasureIcon id={columnMeasure.icon} size={16} />}
        <span>
          Sorted by <b>{column.label}</b>
          {column.unit ? ` (${column.unit})` : ''}
          {!column.rankAt.includes(level) ? ', not ranked' : ''}. Hover an icon for its name; a dot marks columns that are not ranked.
        </span>
      </div>

      <div className="rankings-body">
        <RankingTableView
          table={shown}
          rows={rows}
          measureFor={(c) => measureByIndicator.get(c.id) ?? null}
          onForm={(m, id) => {
            setForms((f) => ({ ...f, [m.id]: id }));
            if (columnMeasure?.id === m.id) setColumnId(id);
          }}
          column={column}
          order={order}
          onSort={sortBy}
          unitLabel={levelInfo.one}
          picked={picked}
          hover={hover}
          onHover={setHover}
          onPick={(u) => setPicked(u.id)}
          extra={level === 'barangay' && !lguFilter ? { label: 'LGU', render: (u) => lguLink({ lgu: u.lgu, name: lguNames.get(u.lgu ?? '') ?? u.lgu ?? '' }) } : undefined}
          renderName={(u) =>
            u.level === 'lgu' ? (
              lguLink(u)
            ) : u.level === 'barangay' ? (
              u.name
            ) : (
              <>
                {u.name}
                <span className="rankings-members">{u.children.map(lguLink)}</span>
              </>
            )
          }
        />

        <ProvinceMap
          shapes={mapShapes}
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
          colorBy={colorBy}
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
        {level === 'barangay' && (
          <li>
            Barangays show only figures published or measured for barangays; a figure published per LGU is not spread down
            and is not a column here. Ranks are among the barangays shown{lguFilter ? ' (this LGU)' : ' (the whole province)'}.
          </li>
        )}
        {(level === 'district' || level === 'utility') && <li>Districts and utility areas are sums of their LGUs: counts add up, rates are ratios of the sums, and shares are weighted by households or residents.</li>}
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
  colorBy: ColorBy;
}

function ProvinceMap({ shapes, unitOfLgu, byLevel, column, values, ranks, names, hover, picked, onHover, onPick, colorBy }: MapProps) {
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
  const domain = useMemo(() => valueDomain([...values.values()]), [values]);
  const unitOf = (lgu: string) => unitOfLgu.get(lgu) ?? lgu;
  const fill = (lgu: string) => {
    const v = values.get(unitOf(lgu));
    if (v === null || v === undefined) return 'var(--bg-surface-elevated)';
    return colorBy === 'value' && domain ? rampColor(RAMP, valuePosition(v, domain)) : RAMP[classOf(v, breaks)];
  };
  const focus = hover ?? picked;
  const focusValue = focus ? values.get(focus) ?? null : null;
  const focusRank = focus ? ranks.get(focus) ?? null : null;

  return (
    <figure className="rankings-map">
      <figcaption>
        <span className="report-chart-title">{column.label}</span>
        <span className="report-note rankings-readout" aria-live="polite">
          {focus ? `${names.get(focus) ?? focus}: ${formatCell(column, focusValue)}${column.unit ? ` ${column.unit}` : ''}${focusRank ? ` · #${focusRank}` : ''}` : `Hover or select ${byLevel === 'LGUs' ? 'an LGU' : byLevel === 'Barangays' ? 'a barangay' : byLevel === 'Districts' ? 'a district' : 'a utility area'}`}
        </span>
      </figcaption>
      {geo ? (
        <svg viewBox={`-4 -4 ${geo.W + 8} ${geo.H + 8}`} role="img" aria-label={`Map of ${column.label} by ${byLevel === 'LGUs' ? 'LGU' : byLevel === 'Barangays' ? 'barangay' : byLevel.toLowerCase()}`} onMouseLeave={() => onHover(null)}>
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
      <div className="rankings-colorby">
        <span>Colour by</span>
        <ColorBySwitch />
      </div>
      {colorBy === 'value' && domain && (
        <div className="rankings-legend" aria-label="Map scale">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <span key={t} className="rankings-legend-item">
              <span className="rankings-swatch" style={{ background: rampColor(RAMP, t) }} />
              {formatCell(column, domain.log ? Math.expm1(Math.log1p(domain.min) + t * (Math.log1p(domain.max) - Math.log1p(domain.min))) : domain.min + t * (domain.max - domain.min))}
            </span>
          ))}
          {domain.log && <span className="rankings-legend-item">log scale</span>}
        </div>
      )}
      {colorBy === 'percentile' && breaks.length > 0 && (
        <div className="rankings-legend" aria-label="Map classes">
          {RAMP.map((c, i) => (
            <span key={c} className="rankings-legend-item">
              <span className="rankings-swatch" style={{ background: c }} />
              {i === 0 ? `bottom 20%: under ${formatCell(column, breaks[0])}` : i === RAMP.length - 1 ? `top 20%: ${formatCell(column, breaks[i - 1])}+` : `${formatCell(column, breaks[i - 1])}–${formatCell(column, breaks[i])}`}
            </span>
          ))}
          <span className="rankings-legend-item">
            <span className="rankings-swatch none" />
            no data
          </span>
        </div>
      )}
      <p className="report-note">
        {colorBy === 'value'
          ? `Coloured by the value itself${domain?.log ? ' on a log scale (the largest is over 20 times the median)' : ''}; darker is higher.`
          : `${values.size >= 10 ? `Percentile bands of 20%, about the same number of ${byLevel === 'LGUs' ? 'LGUs' : byLevel.toLowerCase()} each` : `Five classes over only ${values.size} ${byLevel.toLowerCase()}, so some are empty`}; darker is higher.`}
      </p>
    </figure>
  );
}
