/**
 * Rankings: one lens's indicators as columns over the province's LGUs, barangays, congressional districts or utility areas,
 * sortable by any column, with ranks only where the registry allows them (rankAt). Pure functions so the table, the
 * map and the CSV agree.
 */
import { formatIndicator, lensIndicators, rankTable, type Indicator, type Level, type LensId } from './registry';

export type RankingLevel = Extract<Level, 'barangay' | 'lgu' | 'district' | 'utility'>;
export const RANKING_LEVELS: Array<{ id: RankingLevel; label: string; one: string }> = [
  { id: 'lgu', label: 'LGUs', one: 'LGU' },
  { id: 'barangay', label: 'Barangays', one: 'Barangay' },
  { id: 'district', label: 'Districts', one: 'District' },
  { id: 'utility', label: 'Utility areas', one: 'Utility area' },
];
const NATIVE_LABEL: Record<Indicator['native'], string> = {
  building: 'measured and added up', barangay: 'barangay', lgu: 'LGU', utility: 'power utility', province: 'province',
};
import type { ReportUnit } from '../reports/units';

export interface RankingCell {
  value: number | null;
  /** Rank among the units, or null where the indicator is not ranked at this level or the value is missing. */
  rank: number | null;
}

export interface RankingRow {
  unit: ReportUnit;
  cells: Record<string, RankingCell>;
}

/** A lens's indicators at a level, ranked columns first (registry order otherwise). */
export function rankingColumns(lens: LensId, level: RankingLevel = 'lgu'): Indicator[] {
  const all = lensIndicators(lens, level);
  return [...all.filter((i) => i.rankAt.includes(level)), ...all.filter((i) => !i.rankAt.includes(level))];
}

export interface RankingTable {
  level: RankingLevel;
  columns: Indicator[];
  rows: RankingRow[];
}

export function rankingTable(lens: LensId, units: ReportUnit[], level: RankingLevel = 'lgu'): RankingTable {
  const columns = rankingColumns(lens, level);
  const rows: RankingRow[] = units.map((unit) => ({ unit, cells: {} }));
  const byId = new Map(rows.map((r) => [r.unit.id, r]));
  for (const ind of columns) {
    const ranked = ind.rankAt.includes(level);
    for (const r of rankTable(ind, units)) {
      byId.get(r.unit.id)!.cells[ind.id] = { value: r.value, rank: ranked ? r.rank : null };
    }
  }
  return { level, columns, rows };
}

/**
 * Rows sorted by a column. `best` puts the best first for directional indicators and the largest first for
 * neutral ones; missing values always go last.
 */
export function sortRows(table: RankingTable, columnId: string, order: 'best' | 'worst' = 'best'): RankingRow[] {
  const ind = table.columns.find((c) => c.id === columnId);
  if (!ind) return table.rows;
  const sign = (ind.direction === -1 ? -1 : 1) * (order === 'best' ? 1 : -1);
  return [...table.rows].sort((a, b) => {
    const va = a.cells[columnId]?.value ?? null;
    const vb = b.cells[columnId]?.value ?? null;
    if (va === null) return vb === null ? a.unit.name.localeCompare(b.unit.name) : 1;
    if (vb === null) return -1;
    return sign * (vb - va) || a.unit.name.localeCompare(b.unit.name);
  });
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** CSV of the table in the given row order: raw values (not formatted) plus a rank column per ranked indicator. */
export function rankingCsv(table: RankingTable, rows: RankingRow[] = table.rows): string {
  const lv = table.level;
  const head = [RANKING_LEVELS.find((l) => l.id === lv)!.one, lv === 'lgu' ? 'Kind' : lv === 'barangay' ? 'LGU' : 'LGUs'];
  for (const c of table.columns) {
    head.push(c.unit ? `${c.label} (${c.unit})` : c.label);
    if (c.rankAt.includes(lv)) head.push(`${c.label}: rank`);
  }
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    const out = [
      r.unit.name,
      lv === 'lgu' ? r.unit.kind ?? '' : lv === 'barangay' ? r.unit.lguName ?? r.unit.lgu ?? '' : r.unit.children.map((c) => c.name).join('; '),
    ];
    for (const c of table.columns) {
      const cell = r.cells[c.id];
      out.push(cell?.value === null || cell?.value === undefined ? '' : String(+cell.value.toPrecision(8)));
      if (c.rankAt.includes(lv)) out.push(cell?.rank ? String(cell.rank) : '');
    }
    lines.push(out.map(csvCell).join(','));
  }
  const sources = table.columns.map((c) => `${c.label}: ${c.source} (tier ${c.tier}; native unit: ${NATIVE_LABEL[c.native]})`);
  lines.push('', ...sources.map((s) => csvCell(`# ${s}`)));
  return lines.join('\n');
}

/** Five quantile breaks of the non-missing values, for the map's colour classes. */
export function quantileBreaks(values: Array<number | null>, classes = 5): number[] {
  const v = values.filter((x): x is number => x !== null).sort((a, b) => a - b);
  if (!v.length) return [];
  return Array.from({ length: classes - 1 }, (_, i) => v[Math.floor(((i + 1) * v.length) / classes)]);
}

export function classOf(value: number, breaks: number[]): number {
  let k = 0;
  while (k < breaks.length && value >= breaks[k]) k++;
  return k;
}

export const formatCell = (ind: Indicator, v: number | null) => formatIndicator(ind, v, false);
