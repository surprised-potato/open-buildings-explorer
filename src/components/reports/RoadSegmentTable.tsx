/**
 * Every road-inventory segment in one table: search, filters, sorting, a "group by road" mode, CSV export of
 * whatever is filtered, and a click to zoom the map to the road.
 */
import { ChevronRight, Download, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { downloadText } from '../../reports/export';
import {
  JURISDICTION_LABEL,
  SOURCE_LABEL,
  decodeSegment,
  roadClassLabel,
  type AttrSource,
  type RoadInventoryFile,
  type RoadSegment,
} from '../../utils/roadInventory';
import { roadClassColor } from '../../theme/palette';

export type Bbox = [number, number, number, number];

type SurfaceFilter = 'all' | 'paved' | 'unpaved' | 'unknown';
type DataFilter = 'all' | 'estimated' | 'tagged';
type NetworkFilter = 'all' | 'sim' | 'minor';
type SortDir = 1 | -1;

interface Row {
  key: string;
  name: string;
  hw: string;
  juris: string;
  jurisSrc: AttrSource;
  lanes: string;
  lanesSrc: AttrSource;
  oneway: string;
  speed: number;
  speedSrc: AttrSource;
  surface: string;
  surfaceSrc: AttrSource;
  width: number;
  widthSrc: AttrSource;
  lengthM: number;
  barangay: string;
  bridge: boolean;
  conf: number;
  pieces: number;
  bbox: Bbox;
  /** The segment the map selects when the row is opened. */
  seg: RoadSegment;
}

const PAGE = 100;
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'track'];
const baseHw = (hw: string) => hw.replace(/_link$/, '');
const direction = (o: number) => (o === 0 ? 'Two-way' : 'One-way');
const surfaceGroup = (s: RoadSegment): Exclude<SurfaceFilter, 'all'> => (s.paved === 1 ? 'paved' : s.paved === 0 ? 'unpaved' : 'unknown');
const fmtLen = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

function segRow(s: RoadSegment): Row {
  return {
    key: String(s.seg),
    name: s.name || `Unnamed ${roadClassLabel(s.hw).toLowerCase()}`,
    hw: s.hw,
    juris: s.juris,
    jurisSrc: s.juris_src,
    lanes: String(s.lanes),
    lanesSrc: s.lanes_src,
    oneway: direction(s.oneway),
    speed: s.speed_kmh,
    speedSrc: s.speed_src,
    surface: s.surface,
    surfaceSrc: s.surface_src,
    width: s.width_m,
    widthSrc: s.width_src,
    lengthM: s.length_m,
    barangay: s.brgy,
    bridge: s.bridge === 1,
    conf: s.conf,
    pieces: 1,
    bbox: [s.x0, s.y0, s.x1, s.y1],
    seg: s,
  };
}

/** One row per road (name + class): length-weighted where it matters, ranges where values differ. */
function groupRows(segs: RoadSegment[]): Row[] {
  const groups = new Map<string, RoadSegment[]>();
  for (const s of segs) {
    const k = `${s.name || `~${s.seg}`}|${baseHw(s.hw)}`;
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  const out: Row[] = [];
  for (const [k, g] of groups) {
    const total = g.reduce((a, s) => a + s.length_m, 0);
    const main = [...g].sort((a, b) => b.length_m - a.length_m)[0];
    const lanes = [...new Set(g.map((s) => s.lanes))].sort((a, b) => a - b);
    const brgys = [...new Set(g.map((s) => s.brgy).filter(Boolean))];
    const pavedM = g.filter((s) => s.paved === 1).reduce((a, s) => a + s.length_m, 0);
    const unpavedM = g.filter((s) => s.paved === 0).reduce((a, s) => a + s.length_m, 0);
    const conf = g.reduce((a, s) => a + s.conf * s.length_m, 0) / Math.max(total, 1e-9);
    const srcOf = (f: (s: RoadSegment) => AttrSource): AttrSource => {
      const osm = g.filter((s) => f(s) === 'osm').reduce((a, s) => a + s.length_m, 0);
      return osm >= total / 2 ? 'osm' : f(main);
    };
    out.push({
      ...segRow(main),
      key: k,
      lanes: lanes.length === 1 ? String(lanes[0]) : `${lanes[0]}–${lanes[lanes.length - 1]}`,
      lanesSrc: srcOf((s) => s.lanes_src),
      speedSrc: srcOf((s) => s.speed_src),
      surface: pavedM + unpavedM === 0 ? main.surface : pavedM >= unpavedM ? `paved ${Math.round((100 * pavedM) / total)}%` : `unpaved ${Math.round((100 * unpavedM) / total)}%`,
      surfaceSrc: srcOf((s) => s.surface_src),
      widthSrc: srcOf((s) => s.width_src),
      oneway: g.every((s) => s.oneway !== 0) ? 'One-way' : g.some((s) => s.oneway !== 0) ? 'Mixed' : 'Two-way',
      lengthM: total,
      barangay: brgys.length === 1 ? brgys[0] : `${brgys.length} barangays`,
      bridge: g.some((s) => s.bridge === 1),
      conf: Math.round(conf * 10) / 10,
      pieces: g.length,
      bbox: [Math.min(...g.map((s) => s.x0)), Math.min(...g.map((s) => s.y0)), Math.max(...g.map((s) => s.x1)), Math.max(...g.map((s) => s.y1))],
      seg: main,
    });
  }
  return out;
}

type ColKey = 'name' | 'hw' | 'juris' | 'lanes' | 'oneway' | 'speed' | 'surface' | 'width' | 'lengthM' | 'barangay' | 'conf' | 'pieces';
const COLS: Array<{ key: ColKey; label: string; num?: boolean; grouped?: boolean }> = [
  { key: 'name', label: 'Road' },
  { key: 'hw', label: 'Class' },
  { key: 'juris', label: 'Jurisdiction' },
  { key: 'lanes', label: 'Lanes', num: true },
  { key: 'oneway', label: 'Direction' },
  { key: 'speed', label: 'Speed', num: true },
  { key: 'surface', label: 'Surface' },
  { key: 'width', label: 'Width', num: true },
  { key: 'lengthM', label: 'Length', num: true },
  { key: 'pieces', label: 'Pieces', num: true, grouped: true },
  { key: 'barangay', label: 'Barangay' },
  { key: 'conf', label: 'Tagged', num: true },
];

const sortValue = (r: Row, k: ColKey): number | string => {
  switch (k) {
    case 'hw':
      return MAJOR.indexOf(baseHw(r.hw)) * 2 + (r.hw.endsWith('_link') ? 1 : 0);
    case 'lanes':
      return parseFloat(r.lanes);
    default:
      return r[k] as number | string;
  }
};

function Src({ src }: { src: AttrSource }) {
  if (src === 'osm') return null;
  return (
    <span className="road-src" title={src === 'derived' ? 'Derived from other OSM tags' : 'Assumed from the road class (not tagged in OSM)'}>
      {src === 'derived' ? 'd' : 'a'}
    </span>
  );
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: Row[], grouped: boolean): string {
  if (grouped) {
    const head = ['road', 'class', 'jurisdiction', 'lanes', 'direction', 'speed_kmh', 'surface', 'length_m', 'pieces', 'barangay', 'osm_tagged_of_4', 'bridge', 'west', 'south', 'east', 'north'];
    const body = rows.map((r) => [r.name, r.hw, r.juris, r.lanes, r.oneway, r.speed, r.surface, Math.round(r.lengthM), r.pieces, r.barangay, r.conf, r.bridge ? 1 : 0, ...r.bbox]);
    return [head, ...body].map((l) => l.map(csvCell).join(',')).join('\n') + '\n';
  }
  const head = [
    'segment', 'osm_way', 'name', 'ref', 'class', 'jurisdiction', 'jurisdiction_src', 'oneway', 'lanes', 'lanes_src', 'lanes_per_dir_sim',
    'speed_kmh', 'speed_src', 'surface', 'surface_src', 'paved', 'width_m', 'width_src', 'sidewalk', 'lit', 'bridge', 'tunnel', 'layer',
    'bridge_name', 'capacity_veh_h_per_dir', 'length_m', 'barangay', 'osm_tagged_of_4', 'in_simulation', 'subtype', 'access', 'lanes_fwd', 'lanes_bwd', 'center_turn', 'turn_fwd',
    'turn_bwd', 'lane_width_m', 'side_friction', 'sat_flow_pcu_h_ln', 'capacity_fwd_pcu_h', 'capacity_bwd_pcu_h', 'area', 'lon', 'lat',
  ];
  const body = rows.map(({ seg: s }) => [
    s.seg, s.way, s.name, s.ref, s.hw, s.juris, s.juris_src, s.oneway, s.lanes, s.lanes_src, s.lanes_dir, s.speed_kmh, s.speed_src, s.surface,
    s.surface_src, s.paved === -1 ? '' : s.paved, s.width_m, s.width_src, s.sidewalk, s.lit, s.bridge, s.tunnel, s.layer, s.bridge_name, s.cap_dir,
    s.length_m, s.brgy, s.conf, s.sim ?? 1, s.subtype ?? '', s.access ?? '', s.lanes_fwd ?? '', s.lanes_bwd ?? '', s.center_turn ?? '', s.turn_fwd ?? '',
    s.turn_bwd ?? '', s.lane_width_m ?? '', s.friction ?? '', s.sat_flow_ln ?? '', s.cap_fwd ?? '', s.cap_bwd ?? '', s.area ?? '', s.lon, s.lat,
  ]);
  return [head, ...body].map((l) => l.map(csvCell).join(',')).join('\n') + '\n';
}

export function RoadSegmentTable({
  file,
  barangay,
  fileSlug,
  onZoom,
}: {
  file: RoadInventoryFile;
  /** Limit to one barangay (barangay scope). */
  barangay: string | null;
  fileSlug: string;
  onZoom?: (seg: RoadSegment, bbox: Bbox) => void;
}) {
  const [query, setQuery] = useState('');
  const [cls, setCls] = useState('all');
  const [juris, setJuris] = useState('all');
  const [surface, setSurface] = useState<SurfaceFilter>('all');
  const [data, setData] = useState<DataFilter>('all');
  const [bridgesOnly, setBridgesOnly] = useState(false);
  const [network, setNetwork] = useState<NetworkFilter>('all');
  const [grouped, setGrouped] = useState(false);
  const [sort, setSort] = useState<{ key: ColKey; dir: SortDir }>({ key: 'lengthM', dir: -1 });
  const [page, setPage] = useState(0);

  const segments = useMemo(() => {
    const n = (file.columns.way as number[]).length;
    const out: RoadSegment[] = [];
    for (let i = 0; i < n; i += 1) {
      const s = decodeSegment(file, i);
      if (s && (!barangay || s.brgy === barangay)) out.push(s);
    }
    return out;
  }, [file, barangay]);

  const classes = useMemo(() => MAJOR.filter((c) => segments.some((s) => baseHw(s.hw) === c)), [segments]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return segments.filter(
      (s) =>
        (cls === 'all' || baseHw(s.hw) === cls) &&
        (juris === 'all' || s.juris === juris) &&
        (surface === 'all' || surfaceGroup(s) === surface) &&
        (data === 'all' || (data === 'estimated' ? s.conf <= 1 : s.conf >= 3)) &&
        (!bridgesOnly || s.bridge === 1) &&
        (network === 'all' || (network === 'sim') === ((s.sim ?? 1) !== 0)) &&
        (!q || s.name.toLowerCase().includes(q) || s.ref.toLowerCase().includes(q) || s.brgy.toLowerCase().includes(q) || String(s.way) === q)
    );
  }, [segments, query, cls, juris, surface, data, bridgesOnly, network]);

  const rows = useMemo(() => {
    const list = grouped ? groupRows(filtered) : filtered.map(segRow);
    const { key, dir } = sort;
    return list.sort((a, b) => {
      const x = sortValue(a, key);
      const y = sortValue(b, key);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return dir * c || b.lengthM - a.lengthM;
    });
  }, [filtered, grouped, sort]);

  const km = filtered.reduce((a, s) => a + s.length_m, 0) / 1000;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const p = Math.min(page, pages - 1);
  const shown = rows.slice(p * PAGE, (p + 1) * PAGE);
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(0);
  };
  const toggleSort = (key: ColKey, num?: boolean) =>
    setSort((s) => (s.key === key ? { key, dir: (-s.dir) as SortDir } : { key, dir: num || key === 'hw' ? (key === 'hw' ? 1 : -1) : 1 }));
  const cols = COLS.filter((c) => !c.grouped || grouped);

  return (
    <div className="report-table-block road-table">
      <div className="road-table-filters">
        <label className="report-filter">
          <Search size={13} aria-hidden="true" />
          <input
            className="text-input"
            type="search"
            placeholder="Road name, route no., barangay or OSM way id"
            value={query}
            onChange={(e) => reset(setQuery)(e.target.value)}
            aria-label="Search roads"
          />
        </label>
        <select className="select-input" value={cls} onChange={(e) => reset(setCls)(e.target.value)} aria-label="Road class">
          <option value="all">All classes</option>
          {classes.map((c) => (
            <option key={c} value={c}>
              {roadClassLabel(c)}
            </option>
          ))}
        </select>
        <select className="select-input" value={juris} onChange={(e) => reset(setJuris)(e.target.value)} aria-label="Jurisdiction">
          <option value="all">All jurisdictions</option>
          {Object.entries(JURISDICTION_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select className="select-input" value={surface} onChange={(e) => reset(setSurface)(e.target.value as SurfaceFilter)} aria-label="Surface">
          <option value="all">Any surface</option>
          <option value="paved">Paved</option>
          <option value="unpaved">Unpaved</option>
          <option value="unknown">Surface not recorded</option>
        </select>
        <select className="select-input" value={data} onChange={(e) => reset(setData)(e.target.value as DataFilter)} aria-label="Data quality">
          <option value="all">Any data quality</option>
          <option value="tagged">Mostly tagged in OSM (3–4 of 4)</option>
          <option value="estimated">Mostly estimated (0–1 of 4)</option>
        </select>
        {segments.some((s) => s.sim === 0) && (
          <select className="select-input" value={network} onChange={(e) => reset(setNetwork)(e.target.value as NetworkFilter)} aria-label="Simulation">
            <option value="all">Simulated and not</option>
            <option value="sim">In the traffic simulation</option>
            <option value="minor">Not simulated (tracks, driveways, other service roads)</option>
          </select>
        )}
        <label className="road-table-check">
          <input type="checkbox" checked={bridgesOnly} onChange={(e) => reset(setBridgesOnly)(e.target.checked)} /> Bridges only
        </label>
        <label className="road-table-check">
          <input type="checkbox" checked={grouped} onChange={(e) => reset(setGrouped)(e.target.checked)} /> One row per road
        </label>
      </div>

      <div className="road-table-summary">
        <span className="report-note">
          {rows.length.toLocaleString()} {grouped ? 'roads' : 'segments'} · {km.toLocaleString('en-PH', { maximumFractionDigits: 1 })} km
          {barangay ? ` in ${barangay}` : ''}
        </span>
        <button
          type="button"
          className="btn"
          disabled={rows.length === 0}
          onClick={() => downloadText(`${fileSlug}${grouped ? '-roads' : '-segments'}.csv`, 'text/csv', toCsv(rows, grouped))}
          title="Download the filtered rows with every attribute and its source"
        >
          <Download size={13} /> CSV ({rows.length.toLocaleString()} rows)
        </button>
      </div>

      <div className="report-table-wrap">
        <table className="report-table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  <button type="button" className="report-sort" onClick={() => toggleSort(c.key, c.num)} title="Sort">
                    {c.label}
                    {sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                </th>
              ))}
              {onZoom && <th aria-label="Show on map" />}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr
                key={r.key}
                className={onZoom ? 'report-row-link' : undefined}
                tabIndex={onZoom ? 0 : undefined}
                onClick={onZoom ? () => onZoom(r.seg, r.bbox) : undefined}
                onKeyDown={onZoom ? (e) => e.key === 'Enter' && onZoom(r.seg, r.bbox) : undefined}
                title={onZoom ? 'Show on the map' : undefined}
              >
                <td>
                  {r.name}
                  {r.bridge ? <span className="road-bridge-tag">bridge</span> : null}
                </td>
                <td>
                  <span className="road-class-swatch" style={{ background: roadClassColor(r.hw) }} aria-hidden="true" />
                  {roadClassLabel(r.hw)}
                </td>
                <td>
                  {JURISDICTION_LABEL[r.juris] ?? r.juris}
                  <Src src={r.jurisSrc} />
                </td>
                <td className="num">
                  {r.lanes}
                  <Src src={r.lanesSrc} />
                </td>
                <td>{r.oneway}</td>
                <td className="num">
                  {Math.round(r.speed)}
                  <Src src={r.speedSrc} />
                </td>
                <td>
                  {r.surface === 'unknown' ? '–' : r.surface.replace(/_/g, ' ')}
                  <Src src={r.surfaceSrc} />
                </td>
                <td className="num">
                  {r.width.toFixed(1)}
                  <Src src={r.widthSrc} />
                </td>
                <td className="num">{fmtLen(r.lengthM)}</td>
                {grouped && <td className="num">{r.pieces}</td>}
                <td>{r.barangay || '–'}</td>
                <td className="num" title="How many of lanes, speed, surface and width are tagged in OSM">
                  {r.conf}/4
                </td>
                {onZoom && (
                  <td className="report-row-go">
                    <ChevronRight size={13} aria-hidden="true" />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="road-table-summary">
        <span className="report-note">
          Speed in km/h, width in m. <span className="road-src">a</span> assumed from the road class, <span className="road-src">d</span> derived from other
          tags; unmarked values are {SOURCE_LABEL.osm} tags.
        </span>
        {pages > 1 && (
          <span className="road-table-pager">
            <button type="button" className="btn" disabled={p === 0} onClick={() => setPage(p - 1)}>
              Previous
            </button>
            <span className="report-note">
              {p * PAGE + 1}–{Math.min(rows.length, (p + 1) * PAGE)} of {rows.length.toLocaleString()}
            </span>
            <button type="button" className="btn" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>
              Next
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
