/**
 * Lens tab of the LGU and barangay inspectors: one sector at a time (src/indicators/registry.ts). First a ranking
 * table of the peers (every LGU, or the barangays of the LGU) by the lens's indicators, with this unit highlighted and
 * a Rank | Totals switch; then, folded, each indicator with its value, how it compares with the level above, its rank
 * (only where the registry says a rank means something), a strip of where the peers sit, and its source and tier.
 * Figures published only for a larger unit (an LGU table, a utility, the province) are not spread down: they are listed
 * as that unit's figure.
 */
import { MapIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  LENSES,
  TIER_LABELS,
  containingUnit,
  contextFor,
  formatIndicator,
  lensContextIndicators,
  lensIndicators,
  peersOf,
  rankIndicator,
  shownAt,
  type ContextFigure,
  type Flow,
  type Indicator,
  type IndicatorRank,
  type LensId,
  type Level,
} from '../../indicators/registry';
import { loadProvince, resolveScope, type ProvinceData, type ReportScope, type ReportUnit } from '../../reports/units';
import { DATA_BASE } from '../../utils/appBase';
import { rankingTable, sortRows, type RankingLevel } from '../../indicators/rankings';
import { BarRanking } from '../reports/BarRanking';
import { measureOf, measuresOf, type Measure } from '../../indicators/measures';
import { MeasureIcon } from '../../indicators/icons';
import { LENS_VIEWS } from '../../indicators/lensViews';
import { setColorBy, useLensViewState } from '../../indicators/lensViewStore';
import { ordinalPercentile, percentileRanks } from '../../indicators/lensMap';

const LENS_KEY = 'twin.inspectorLens';

/** Percentile | Value switch shared by the lens maps, building colourings and the inspector bars. */
export function ColorBySwitch({ disabled, note }: { disabled?: boolean; note?: string }) {
  const { colorBy } = useLensViewState();
  return (
    <div className="segmented-control color-by" role="radiogroup" aria-label="Colour by" title={note}>
      {(['percentile', 'value'] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={colorBy === m}
          disabled={disabled}
          className={`segmented-btn ${colorBy === m && !disabled ? 'active' : ''}`}
          onClick={() => setColorBy(m)}
        >
          {m === 'percentile' ? 'Percentile' : 'Value'}
        </button>
      ))}
    </div>
  );
}

/** Icon buttons for the measures of a lens; the active one is pressed. */
export function MeasureStrip({ measures, active, onPick }: { measures: Measure[]; active: string | null; onPick: (m: Measure) => void }) {
  return (
    <div className="measure-strip" role="toolbar" aria-label="Indicators">
      {measures.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`measure-btn ${m.id === active ? 'active' : ''}`}
          aria-pressed={m.id === active}
          aria-label={m.label}
          title={m.label}
          onClick={() => onPick(m)}
        >
          <MeasureIcon id={m.icon} size={17} />
        </button>
      ))}
    </div>
  );
}

export const FLOW_MARKS: Record<Flow, { mark: string; label: string }> = {
  up: { mark: '↑', label: 'Measured on buildings, land or roads and added up' },
  down: { mark: '↓', label: 'Published for this unit or a larger one' },
  hybrid: { mark: '↕', label: 'Modelled: a published total placed by measured data' },
  rule: { mark: '·', label: 'Estimated per building by rule' },
};

export function FlowMark({ flow }: { flow: Flow }) {
  const f = FLOW_MARKS[flow];
  return (
    <span className={`lens-flow flow-${flow}`} title={f.label} aria-label={f.label}>
      {f.mark}
    </span>
  );
}

const rankText = (r: IndicatorRank | null) => (r ? `#${r.rank} of ${r.of}` : null);

function readLens(): LensId {
  try {
    const v = window.localStorage.getItem(LENS_KEY);
    if (v && LENSES.some((l) => l.id === v)) return v as LensId;
  } catch {
    // storage blocked
  }
  return 'people';
}

export interface LensPanelProps {
  scope: ReportScope & { level: 'lgu' | 'barangay' };
  /** Injected in tests; defaults to loading every LGU's files. */
  load?: () => Promise<ProvinceData>;
  /** Colour the main map by an indicator (lens map layer). */
  onShowOnMap?: (indicatorId: string) => void;
  /** Indicator the lens map is showing, if it is on. */
  mapped?: string | null;
  /** The lens view's lens: fixed (no lens chips), and a column click also draws it on the map. */
  lens?: LensId;
  /** Open another LGU or barangay (a click on its row in the ranking table). */
  onSelectUnit?: (u: ReportUnit) => void;
}

export function LensPanel({ scope, load, onShowOnMap, mapped, lens: fixedLens, onSelectUnit }: LensPanelProps) {
  const [province, setProvince] = useState<ProvinceData | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [ownLens, setLensState] = useState<LensId>(readLens);
  const lens = fixedLens ?? ownLens;
  const { colorBy } = useLensViewState();
  const [sort, setSort] = useState<{ col: string | null; order: 'best' | 'worst' }>({ col: null, order: 'best' });

  useEffect(() => {
    let live = true;
    const p = load ? load() : loadProvince(DATA_BASE, (done, total) => live && setProgress({ done, total }));
    p.then(
      (d) => live && setProvince(d),
      () => live && setFailed(true)
    );
    return () => {
      live = false;
    };
  }, [load]);

  const setLens = (l: LensId) => {
    setLensState(l);
    setSort({ col: null, order: 'best' });
    try {
      window.localStorage.setItem(LENS_KEY, l);
    } catch {
      // storage blocked: keep the choice for this session only
    }
  };

  const data = useMemo(() => (province ? resolveScope(province, scope) : null), [province, scope]);
  const subjectLevel = data?.subject.level;
  const table = useMemo(
    () => (data && (subjectLevel === 'lgu' || subjectLevel === 'barangay') ? rankingTable(lens, data.peers, subjectLevel as RankingLevel) : null),
    [data, lens, subjectLevel]
  );

  if (failed) return <p className="insp-chart-note">Could not load the province data for the lenses.</p>;
  if (!data) {
    return (
      <p className="insp-chart-note">
        Loading every LGU to rank against{progress ? ` (${progress.done} of ${progress.total})` : ''}…
      </p>
    );
  }
  if (data.subject.level !== scope.level) return <p className="insp-chart-note">No lens data for this {scope.level}.</p>;

  const { subject, parent, peers } = data;
  const level = subject.level;
  const lenses = LENSES.filter((l) => lensIndicators(l.id, level).length + lensContextIndicators(l.id, level).length > 0);
  const active = lenses.find((l) => l.id === lens) ?? lenses[0];
  const indicators = lensIndicators(active.id, level);
  const context = lensContextIndicators(active.id, level)
    .map((ind) => contextFor(province!, ind, subject))
    .filter((c): c is ContextFigure => !!c);
  const groups = level === 'lgu' ? (['district', 'utility'] as const).map((g) => containingUnit(province!, subject, g)).filter((u): u is ReportUnit => !!u) : [];
  const peerLabel = level === 'lgu' ? `${peers.length} LGUs` : `${peers.length} barangays of ${parent?.name ?? 'the LGU'}`;

  const column = table?.columns.find((c) => c.id === sort.col) ?? table?.columns.find((c) => c.id === mapped) ?? table?.columns[0] ?? null;
  const rows = table && column ? sortRows(table, column.id, sort.order) : [];
  const subjectCell = column ? table?.rows.find((r) => r.unit.id === subject.id)?.cells[column.id] : undefined;
  const measures = table ? measuresOf(table.columns) : [];
  const measure = column ? measures.find((m) => m.variants.some((v) => v.indicator === column.id)) ?? measureOf(column.id) : null;
  const subjectPct = column && table ? percentileRanks(new Map(table.rows.map((r) => [r.unit.id, r.cells[column.id]?.value ?? null]))).get(subject.id) : undefined;
  const pick = (id: string) => {
    setSort({ col: id, order: 'best' });
    if (fixedLens && id !== mapped) onShowOnMap?.(id);
  };
  /** A measure from the strip: the same form as now when it has one (Total, Share...), else its first. */
  const pickMeasure = (m: Measure) => {
    const form = measure?.variants.find((v) => v.indicator === column?.id)?.label;
    pick((m.variants.find((v) => v.label === form) ?? m.variants[0]).indicator);
  };

  return (
    <>
      {!fixedLens && (
        <div className="lens-chips" role="tablist" aria-label="Lens">
          {lenses.map((l) => (
            <button
              key={l.id}
              type="button"
              role="tab"
              aria-selected={l.id === active.id}
              className={`lens-chip ${l.id === active.id ? 'active' : ''}`}
              onClick={() => setLens(l.id)}
              title={l.description}
            >
              {l.label}
            </button>
          ))}
        </div>
      )}
      <p className="insp-chart-note lens-desc">
        {fixedLens ? <strong>{active.label}. </strong> : null}
        {active.description}
      </p>
      {table && column && table.columns.length > 0 && (
        <section className="lens-rank" aria-label={`${active.label}: ranking of the ${peerLabel}`}>
          <MeasureStrip measures={measures} active={measure?.id ?? null} onPick={pickMeasure} />
          {measure && measure.variants.length > 1 && (
            <div className="lens-map-levels measure-forms" role="radiogroup" aria-label={`${measure.label}: form`}>
              {measure.variants.map((v) => (
                <button key={v.indicator} type="button" role="radio" aria-checked={v.indicator === column.id} className={`lens-chip ${v.indicator === column.id ? 'active' : ''}`} onClick={() => pick(v.indicator)}>
                  {v.label}
                </button>
              ))}
            </div>
          )}
          <div className="lens-rank-head">
            <span className="lens-rank-summary">
              <span className="lens-rank-title">{column.label}</span>
              <b>{formatIndicator(column, subjectCell?.value ?? null)}</b>
              {subjectCell?.rank ? ` · #${subjectCell.rank} of ${table.rows.filter((r) => r.cells[column.id]?.rank).length}` : column.rankAt.includes(level as Level) ? '' : ' · not ranked'}
              {subjectPct !== undefined ? ` · ${ordinalPercentile(subjectPct)}` : ''}
            </span>
            <ColorBySwitch />
          </div>
          <BarRanking
            column={column}
            rows={rows}
            colorBy={colorBy}
            subjectId={subject.id}
            accent={LENS_VIEWS[active.id].accent}
            onPick={onSelectUnit ? (u) => u.id !== subject.id && onSelectUnit(u) : undefined}
          />
          <p className="insp-chart-note">
            Among the {peerLabel}, best or largest first. Bars show the {colorBy === 'percentile' ? 'percentile (0–100)' : 'value'}; the line marks the
            median.{fixedLens ? ' Picking an indicator also draws it on the map.' : ''}
            {onSelectUnit ? ' Click a row to open it.' : ''}
          </p>
        </section>
      )}
      <details className="lens-details" open={!table || table.columns.length === 0}>
        <summary>Indicator details</summary>
        <ul className="lens-list" aria-label={`${active.label} indicators`}>
          {indicators.map((ind) => (
            <LensRow
              key={ind.id}
              ind={ind}
              subject={subject}
              parent={parent}
              peers={peers}
              groups={groups}
              province={province!}
              onShowOnMap={onShowOnMap}
              mapped={mapped === ind.id}
            />
          ))}
        </ul>
        {context.length > 0 && (
          <>
            <h4 className="lens-context-title">Published for a larger area</h4>
            <ul className="lens-list lens-context" aria-label="Published for a larger area">
              {context.map((c) => (
                <ContextRow key={c.indicator.id} c={c} onShowOnMap={onShowOnMap} mapped={mapped === c.indicator.id} />
              ))}
            </ul>
          </>
        )}
        <p className="insp-chart-note">
          Indicators without a rank are shown only: their values mostly reflect how they were estimated. Figures published
          only for a larger area (an LGU table, a power utility, the province) are not split up: they are shown for that
          area. Marks: ↑ measured and added up, ↓ published for that unit, ↕ modelled, · estimated by rule. Letters: A
          published count, B derived from published data, C modelled. Hover a row for its source.
        </p>
      </details>
    </>
  );
}

interface LensRowProps {
  ind: Indicator;
  subject: ReportUnit;
  parent: ReportUnit | null;
  peers: ReportUnit[];
  /** For an LGU: its district and utility area, compared on the same indicator. */
  groups: ReportUnit[];
  province: ProvinceData;
  onShowOnMap?: (indicatorId: string) => void;
  mapped?: boolean;
}

function MapButton({ ind, mapped, onShowOnMap }: { ind: Indicator; mapped?: boolean; onShowOnMap?: (id: string) => void }) {
  if (!onShowOnMap || ind.levels.length === 0) return null;
  return (
    <button
      type="button"
      className={`lens-map-btn ${mapped ? 'active' : ''}`}
      aria-label={`Show ${ind.label} on the map`}
      aria-pressed={mapped}
      title={mapped ? 'On the map now' : 'Colour the map by this indicator'}
      onClick={() => onShowOnMap(ind.id)}
    >
      <MapIcon size={12} aria-hidden="true" />
    </button>
  );
}

function ContextRow({ c, onShowOnMap, mapped }: { c: ContextFigure; onShowOnMap?: (id: string) => void; mapped?: boolean }) {
  const { indicator: ind, unit, value, rank } = c;
  const tone = rank?.side === 'better' ? 'tone-good' : rank?.side === 'worse' ? 'tone-serious' : '';
  const title = [ind.source, `${ind.tier}: ${TIER_LABELS[ind.tier]}`, ind.note].filter(Boolean).join('\n');
  return (
    <li className="lens-row" title={title}>
      <div className="lens-row-head">
        <span className="lens-label">{ind.label}</span>
        <span className="lens-value">{formatIndicator(ind, value)}</span>
      </div>
      <div className="lens-row-meta">
        <span className="lens-compare">{unit.level === 'province' ? 'Province' : unit.name}</span>
        {rank && (
          <span className={`insp-chip ${tone}`}>
            {tone && <span className="insp-chip-dot" />}
            {rankText(rank)}
          </span>
        )}
        <MapButton ind={ind} mapped={mapped} onShowOnMap={onShowOnMap} />
        <FlowMark flow={ind.flow} />
        <span className={`lens-tier tier-${ind.tier}`} aria-label={TIER_LABELS[ind.tier]}>
          {ind.tier}
        </span>
      </div>
    </li>
  );
}

function LensRow({ ind, subject, parent, peers, groups, province, onShowOnMap, mapped }: LensRowProps) {
  const v = ind.get(subject);
  const rank = rankIndicator(ind, subject, peers);
  const pv = parent ? ind.get(parent) : null;
  const parentName = parent?.level === 'province' ? 'Province' : 'LGU';
  let compare: string | null = null;
  if (v !== null && pv !== null && parent) {
    compare =
      ind.rollup === 'sum'
        ? pv > 0
          ? `${((100 * v) / pv).toFixed(v / pv < 0.1 ? 1 : 0)}% of ${parent.level === 'province' ? 'province' : 'LGU'}`
          : null
        : `${parentName}: ${formatIndicator(ind, pv, false)}`;
  }
  const tone = rank?.side === 'better' ? 'tone-good' : rank?.side === 'worse' ? 'tone-serious' : '';
  const title = [ind.source, `${ind.tier}: ${TIER_LABELS[ind.tier]}`, ind.note].filter(Boolean).join('\n');
  return (
    <li className="lens-row" title={title}>
      <div className="lens-row-head">
        <span className="lens-label">{ind.label}</span>
        <span className="lens-value">{formatIndicator(ind, v)}</span>
      </div>
      <div className="lens-row-meta">
        {rank ? (
          <span className={`insp-chip ${tone}`}>
            {tone && <span className="insp-chip-dot" />}#{rank.rank} of {rank.of}
          </span>
        ) : (
          <span className="lens-norank">not ranked</span>
        )}
        {compare && <span className="lens-compare">{compare}</span>}
        <MapButton ind={ind} mapped={mapped} onShowOnMap={onShowOnMap} />
        <FlowMark flow={ind.flow} />
        <span className={`lens-tier tier-${ind.tier}`} aria-label={TIER_LABELS[ind.tier]}>
          {ind.tier}
        </span>
      </div>
      {rank && v !== null && <PeerStrip ind={ind} value={v} peers={peers} />}
      {groups.some((g) => shownAt(ind, g.level)) && (
        <div className="lens-groups">
          {groups
            .filter((g) => shownAt(ind, g.level))
            .map((g) => {
              const r = rankIndicator(ind, g, peersOf(province, g));
              return (
                <span key={g.id}>
                  {g.name}: {formatIndicator(ind, ind.get(g), false)}
                  {r ? ` (${rankText(r)})` : ''}
                </span>
              );
            })}
        </div>
      )}
    </li>
  );
}

/** Where the peers sit, low to high, with this unit marked. */
function PeerStrip({ ind, value, peers }: { ind: Indicator; value: number; peers: ReportUnit[] }) {
  const vals = peers.map((p) => ind.get(p)).filter((x): x is number => x !== null);
  if (vals.length < 2) return null;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const x = (n: number) => (hi > lo ? (100 * (n - lo)) / (hi - lo) : 50);
  return (
    <div className="lens-strip" aria-hidden="true">
      <div className="lens-strip-track">
        {vals.map((n, i) => (
          <span key={i} className="lens-strip-tick" style={{ left: `${x(n)}%` }} />
        ))}
        <span className="lens-strip-mark" style={{ left: `${x(value)}%` }} />
      </div>
      <div className="lens-strip-ends">
        <span>{formatIndicator(ind, lo, false)}</span>
        <span>{formatIndicator(ind, hi, false)}</span>
      </div>
    </div>
  );
}
