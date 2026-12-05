/**
 * LGU election inspector: shown in place of the LGU inspector while the lens map shows election results (the map is
 * then locked to LGUs, see LensMapPicker.useElectionLock). One race at a time, the same race the map is coloured by:
 * a donut of the chosen year, a donut per year, party vote shares over the years, the leading party by year and the
 * votes cast. Votes are counted per city or municipality, so nothing here is split by barangay.
 *
 * Colours are the fixed party colours (reports/elections.ts partyColor), never by rank, and every slice and line is
 * labelled in a list next to it.
 */
import { useCallback, useMemo, useState } from 'react';
import { SeatChart, type SeatGrouping } from './SeatChart';
import { DISTRICTS } from '../../indicators/groupings';
import { DEFAULT_PARTY_CHOICE, parsePartyChoice, type PartyChoice, type PartyMode } from '../../indicators/lensMap';
import { PARTY_MODE_LABELS, PARTY_MODE_TIPS, barangayLevelAvailable, nextPartyChoice } from '../../indicators/partyMap';
import { partyRaceLabel } from '../../layers/builtins/lensMapLayer';
import {
  boardWinners,
  boardYears,
  councilWinners,
  councilYears,
  BARANGAY_RACES,
  BARANGAY_YEAR,
  MULTI_SEAT,
  NO_ALLIANCE,
  allianceColor,
  allianceName,
  allianceOf,
  allianceVotes,
  leadingAlliance,
  PARTY_INDEPENDENT,
  PARTY_MAP_RACES,
  PARTY_ORDER,
  PARTY_OTHER,
  displayName,
  partyBucket,
  partyColor,
  partyName,
  partyVotes,
  raceYears,
  type ElectionsFile,
  type Lgu2025File,
  type RaceId,
  type RaceRecord,
} from '../../reports/elections';
import { NEUTRAL } from '../../theme/palette';
import { useTwinStore } from '../../layers/registry';
import { ChartCard, Columns, CompareBars, KvTable, StackBar, StatTile, compact } from './charts';
import { LguElectionDetails, useElections, useLgu2025, usePlaceName } from './ElectionPanels';

const p1 = (v: number) => `${v.toFixed(1)}%`;
const bucketLabel = (b: string) => (b === PARTY_OTHER ? 'Other parties' : partyName(b));
const BUCKETS = [...PARTY_ORDER, PARTY_INDEPENDENT, PARTY_OTHER] as string[];

/** Jurisdiction note for a race counted in one LGU. */
function scopeNote(race: RaceId): string | null {
  if (race === 'mayor' || race === 'vice-mayor' || race === 'councilor') return null;
  if (race === 'governor' || race === 'vice-governor') return 'Votes cast in this LGU only; the race is province-wide (Bacolod does not vote for governor).';
  if (race === 'house' || race === 'board-member') return "Votes cast in this LGU only; the race covers the whole district.";
  return 'Votes cast in this LGU only; the race is nationwide.';
}

interface Slice {
  key: string;
  label: string;
  sub?: string;
  value: number;
  color: string;
}

/** Slices for one race: candidates (single seat, top 5 and the rest) or parties (multi-seat). */
function slicesOf(rec: RaceRecord | undefined, race: RaceId): Slice[] {
  if (!rec || rec.total <= 0) return [];
  if (MULTI_SEAT.has(race)) {
    const parties = partyVotes(rec);
    const shown = parties.slice(0, 6);
    const rest = parties.slice(6).reduce((a, p) => a + p.votes, 0);
    const out: Slice[] = shown.map((p) => ({ key: p.party, label: partyName(p.party), value: p.votes, color: partyColor(p.party) }));
    if (rest > 0) out.push({ key: '~rest', label: 'Other parties', value: rest, color: partyColor(PARTY_OTHER) });
    return out;
  }
  const cands = rec.c.filter((c) => c[0] !== 'Others');
  const shown = cands.slice(0, 5);
  const rest = rec.total - shown.reduce((a, c) => a + c[3], 0);
  const out: Slice[] = shown.map((c) => ({
    key: c[0],
    label: displayName(c[0]),
    sub: c[2] ? `${partyName(c[1])} with ${c[2]}` : partyName(c[1]),
    value: c[3],
    color: partyColor(c[1]),
  }));
  if (rest > 0) out.push({ key: '~rest', label: `${cands.length - shown.length} other candidates`, value: rest, color: partyColor(PARTY_OTHER) });
  return out;
}

/** Slices coloured by local alliance: candidates (single seat) or alliances plus the rest (multi-seat). */
function allianceSlicesOf(rec: RaceRecord | undefined, race: RaceId, local: readonly string[], none: string): Slice[] {
  if (!rec || rec.total <= 0) return [];
  if (MULTI_SEAT.has(race)) {
    const al = allianceVotes(rec, local);
    const rest = rec.total - al.reduce((a, x) => a + x.votes, 0);
    const out: Slice[] = al.map((a) => ({ key: a.alliance, label: allianceName(a.alliance), value: a.votes, color: allianceColor(a.alliance, none) }));
    if (rest > 0) out.push({ key: NO_ALLIANCE, label: allianceName(NO_ALLIANCE), value: rest, color: none });
    return out;
  }
  return slicesOf(rec, race).map((s) => {
    const c = rec.c.find((x) => x[0] !== 'Others' && displayName(x[0]) === s.label);
    const a = c ? allianceOf(c, local) : null;
    return { ...s, sub: a ? `${s.sub} · ${a}` : s.sub, color: a ? allianceColor(a, none) : none };
  });
}

/** Donut of slices; `hover` dims the others. */
function Donut({ slices, size, hover, onHover, center }: { slices: Slice[]; size: number; hover?: string | null; onHover?: (k: string | null) => void; center?: [string, string] }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  const r = size / 2;
  const inner = r * 0.58;
  let a0 = -Math.PI / 2;
  const arc = (from: number, to: number) => {
    const large = to - from > Math.PI ? 1 : 0;
    const p = (ang: number, rad: number) => `${r + rad * Math.cos(ang)},${r + rad * Math.sin(ang)}`;
    return `M${p(from, r)} A${r},${r} 0 ${large} 1 ${p(to, r)} L${p(to, inner)} A${inner},${inner} 0 ${large} 0 ${p(from, inner)} Z`;
  };
  return (
    <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {total > 0 &&
        slices.map((s) => {
          const span = (2 * Math.PI * s.value) / total;
          const from = a0;
          a0 += span;
          // A lone slice is a full ring: two half arcs.
          const d = span >= 2 * Math.PI - 1e-6 ? `${arc(from, from + Math.PI)} ${arc(from + Math.PI, from + 2 * Math.PI)}` : arc(from, from + span);
          return (
            <path
              key={s.key}
              d={d}
              fill={s.color}
              className={`elx-slice ${hover && hover !== s.key ? 'dim' : ''}`}
              onMouseEnter={onHover && (() => onHover(s.key))}
              onMouseLeave={onHover && (() => onHover(null))}
            >
              <title>{`${s.label}${s.sub ? ` (${s.sub})` : ''}: ${s.value.toLocaleString('en-PH')} votes, ${p1((100 * s.value) / total)}`}</title>
            </path>
          );
        })}
      {center && (
        <>
          <text x={r} y={r - 2} textAnchor="middle" className="elx-donut-center-big">
            {center[0]}
          </text>
          <text x={r} y={r + 12} textAnchor="middle" className="elx-donut-center">
            {center[1]}
          </text>
        </>
      )}
    </svg>
  );
}

/** Party vote shares by year, one line per party bucket, with a crosshair readout. */
function PartyLines({
  years,
  series,
  colorOf = (b) => partyColor(b),
  labelOf = bucketLabel,
}: {
  years: string[];
  series: Array<{ bucket: string; values: Array<number | null> }>;
  colorOf?: (bucket: string) => string;
  labelOf?: (bucket: string) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 300;
  const H = 120;
  const PAD = 4;
  const max = Math.max(10, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null)));
  const hi = Math.ceil(max / 10) * 10;
  const x = (i: number) => (years.length === 1 ? W / 2 : PAD + ((W - 2 * PAD) * i) / (years.length - 1));
  const y = (v: number) => H - 12 - ((H - 20) * v) / hi;
  return (
    <div className="elx-lines" onMouseLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Vote share by party and year"
        onMouseMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          const fx = ((e.clientX - b.left) / b.width) * W;
          let best = 0;
          years.forEach((_, i) => Math.abs(x(i) - fx) < Math.abs(x(best) - fx) && (best = i));
          setHover(best);
        }}
      >
        {[0, hi / 2, hi].map((t) => (
          <g key={t}>
            <line x1={0} x2={W} y1={y(t)} y2={y(t)} className="insp-grid" />
            <text x={W} y={y(t) - 2} textAnchor="end" className="elx-lines-axis">
              {t}%
            </text>
          </g>
        ))}
        {years.map((yr, i) => (
          <text key={yr} x={x(i)} y={H - 1} textAnchor={i === 0 ? 'start' : i === years.length - 1 ? 'end' : 'middle'} className="elx-lines-axis">
            {yr}
          </text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H - 12} className="insp-crosshair" />}
        {series.map((s) => {
          const color = colorOf(s.bucket);
          // Break the line where the party did not run.
          const segs: string[][] = [[]];
          s.values.forEach((v, i) => (v === null ? segs.push([]) : segs[segs.length - 1].push(`${x(i)},${y(v)}`)));
          return (
            <g key={s.bucket}>
              {segs.filter((g) => g.length > 1).map((g, k) => (
                <polyline key={k} points={g.join(' ')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
              ))}
              {s.values.map((v, i) =>
                v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 4 : 2.5} fill={color} stroke="var(--bg-surface)" strokeWidth={1.5} />
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="elx-lines-tip" style={{ left: `${(100 * x(hover)) / W}%` }}>
          <b>{years[hover]}</b>
          {series
            .filter((s) => s.values[hover] !== null)
            .sort((a, b) => (b.values[hover] ?? 0) - (a.values[hover] ?? 0))
            .map((s) => (
              <span key={s.bucket}>
                {labelOf(s.bucket)} {p1(s.values[hover]!)}
              </span>
            ))}
        </div>
      )}
      <div className="insp-legend">
        {series.map((s) => (
          <span key={s.bucket} className="insp-legend-item">
            <span className="insp-legend-swatch" style={{ background: colorOf(s.bucket) }} />
            {labelOf(s.bucket)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Party shares per bucket for one record (percent of the race's votes). */
function bucketShares(rec: RaceRecord | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of partyVotes(rec)) m.set(partyBucket(p.party), (m.get(partyBucket(p.party)) ?? 0) + p.share);
  return m;
}

function Body({ f, slug, name, choice, onPick, onSelectBarangay }: { f: ElectionsFile; slug: string; name: string; choice: string; onPick: (c: string) => void; onSelectBarangay?: (barangay: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const races = PARTY_MAP_RACES.filter((r) => raceYears(f, r).some((y) => f.lgus[slug]?.[y]?.[r]?.c.length));
  const pc = parsePartyChoice(choice);
  // Charts colour by party or alliance; the map's third mode (winner's share) has no categories, so charts use party.
  const mapMode: PartyMode = pc?.mode ?? 'party';
  const mode: PartyMode = mapMode === 'alliance' ? 'alliance' : 'party';
  const local = f.localParties;
  const { theme } = useTwinStore();
  const none = NEUTRAL.none(theme);
  const race: RaceId = pc && races.includes(pc.race) ? pc.race : 'mayor';
  const years = raceYears(f, race).filter((y) => f.lgus[slug]?.[y]?.[race]?.c.length);
  const year = pc && years.includes(pc.year) ? pc.year : years[years.length - 1];
  const cur: PartyChoice = pc ?? parsePartyChoice(DEFAULT_PARTY_CHOICE)!;
  const pick = (r: RaceId, y: string, m: PartyMode = mapMode) => {
    const ys = raceYears(f, r).filter((yy) => f.lgus[slug]?.[yy]?.[r]?.c.length);
    onPick(nextPartyChoice(f, { ...cur, race, year }, { race: r, year: ys.includes(y) ? y : ys[ys.length - 1], mode: m }));
  };
  const rec = year ? f.lgus[slug]?.[year]?.[race] : undefined;
  const slices = useMemo(() => (mode === 'alliance' ? allianceSlicesOf(rec, race, local, none) : slicesOf(rec, race)), [rec, race, mode, local, none]);
  const multi = MULTI_SEAT.has(race);
  const district = DISTRICTS.find((g) => g.lgus.includes(slug));

  const lineSeries = useMemo(() => {
    if (mode === 'alliance') {
      const per = years.map((y) => new Map(allianceVotes(f.lgus[slug]?.[y]?.[race], local).map((a) => [a.alliance, a.share])));
      return [...new Set(per.flatMap((m) => [...m.keys()]))].map((a) => ({ bucket: a, values: per.map((m) => m.get(a) ?? 0) }));
    }
    const per = years.map((y) => bucketShares(f.lgus[slug]?.[y]?.[race]));
    return BUCKETS.filter((b) => per.some((m) => (m.get(b) ?? 0) >= 1)).map((b) => ({ bucket: b, values: per.map((m) => m.get(b) ?? null) }));
  }, [f, slug, race, years, mode, local]);

  if (!races.length) return <p className="insp-chart-note">No election results for {name}.</p>;
  const note = scopeNote(race);
  const leaders = years.map((y) => {
    const r = f.lgus[slug]?.[y]?.[race];
    const top = r && !multi ? r.c[0] : null;
    const party = partyVotes(r)[0]?.party ?? '';
    const alliance = leadingAlliance(r, race, local) ?? NO_ALLIANCE;
    return { year: y, party, alliance, who: top ? displayName(top[0]) : partyName(party) };
  });
  const anyAlliance = leaders.some((l) => l.alliance !== NO_ALLIANCE) || lineSeries.length > 0;

  return (
    <>
      <div className="elx-pickers">
        <select className="text-input" aria-label="Race" value={race} onChange={(e) => pick(e.target.value as RaceId, year)}>
          {races.map((r) => (
            <option key={r} value={r}>
              {partyRaceLabel(r)}
            </option>
          ))}
        </select>
        <select className="text-input" aria-label="Year" value={year} onChange={(e) => pick(race, e.target.value)}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      <ModeSwitch mode={mapMode} race={race} onPick={(m) => pick(race, year, m)} />
      <p className="elx-lock-note">
        {modeNote(mapMode)}{' '}
        {cur.level === 'barangay'
          ? 'The map shows every barangay; click one to open it.'
          : `The map shows each LGU; click another to compare.${barangayLevelAvailable({ year, race }) ? ' For 2025 the map can also be drawn by barangay (lens-map picker).' : ' Before 2025 votes are counted per city or municipality, so barangay borders are off.'}`}
      </p>

      <ChartCard title={`${partyRaceLabel(race)} ${year}${multi ? ', votes by party' : ''}`} note={note ?? undefined}>
        <div className="elx-donut-row">
          <div className="elx-donut">
            <Donut
              slices={slices}
              size={112}
              hover={hover}
              onHover={setHover}
              center={rec ? [compact(rec.total), multi ? 'votes' : 'votes cast'] : undefined}
            />
          </div>
          <div className="elx-cands" role="list">
            {slices.map((s, i) => (
              <div
                key={s.key}
                role="listitem"
                className={`elx-cand ${hover === s.key || (!hover && i === 0) ? 'hl' : ''}`}
                onMouseEnter={() => setHover(s.key)}
                onMouseLeave={() => setHover(null)}
              >
                <span className="insp-legend-swatch" style={{ background: s.color }} />
                <span className="elx-cand-name" title={s.sub ? `${s.label} (${s.sub})` : s.label}>
                  {s.label} {s.sub && <small>{s.sub}</small>}
                </span>
                <b>{rec ? p1((100 * s.value) / rec.total) : ''}</b>
              </div>
            ))}
          </div>
        </div>
      </ChartCard>

      <Councils f={f} slug={slug} name={name} year={year} grouping={mode === 'alliance' ? 'alliance' : 'party'} none={none} />

      {years.length > 1 && (
        <ChartCard title={`${partyRaceLabel(race)} by year, votes by ${mode === 'alliance' ? 'local alliance' : 'party'}`} note="Click a year to show it here and on the map.">
          <div className="elx-multiples" role="group" aria-label="Pick a year">
            {years.map((y) => {
              const r = f.lgus[slug]?.[y]?.[race];
              const sl =
                mode === 'alliance'
                  ? allianceSlicesOf(r, race, local, none)
                  : partyVotes(r).map((p) => ({ key: p.party, label: partyName(p.party), value: p.votes, color: partyColor(p.party) }));
              return (
                <button key={y} type="button" className={`elx-multiple ${y === year ? 'active' : ''}`} aria-pressed={y === year} onClick={() => pick(race, y)}>
                  <Donut slices={sl} size={52} />
                  {y}
                </button>
              );
            })}
          </div>
        </ChartCard>
      )}

      {years.length > 1 && lineSeries.length > 0 && (
        <ChartCard
          title={`${partyRaceLabel(race)}: share of votes by ${mode === 'alliance' ? 'local alliance' : 'party'}`}
          note={
            mode === 'alliance'
              ? 'Votes for each alliance\'s candidates, ticket partners included; 0 where it fielded none.'
              : multi
                ? 'Multi-seat race: every vote for a party\'s candidates counts, so these are shares of votes, not of voters.'
                : undefined
          }
        >
          <PartyLines
            years={years}
            series={lineSeries}
            colorOf={mode === 'alliance' ? (b) => allianceColor(b, none) : undefined}
            labelOf={mode === 'alliance' ? allianceName : undefined}
          />
        </ChartCard>
      )}

      {years.length > 1 && (mode === 'party' || anyAlliance) && (
        <ChartCard
          title={
            mode === 'alliance'
              ? `${partyRaceLabel(race)}: local alliance by year`
              : multi
                ? `${partyRaceLabel(race)}: party with the most votes`
                : `${partyRaceLabel(race)}: winner in ${name}`
          }
        >
          <div className="elx-strip" role="list">
            {leaders.map((l) => {
              const label = mode === 'alliance' ? (l.alliance === NO_ALLIANCE ? 'None' : l.alliance) : partyName(l.party);
              const color = mode === 'alliance' ? allianceColor(l.alliance, none) : partyColor(l.party);
              return (
                <div key={l.year} role="listitem" className="elx-strip-cell" title={`${l.year}: ${l.who} (${partyName(l.party)}${l.alliance !== NO_ALLIANCE ? `, ${l.alliance}` : ''})`}>
                  <span className="elx-strip-bar" style={{ background: color, outline: l.year === year ? '2px solid var(--text-primary)' : undefined }} />
                  <b>{label}</b>
                  {l.year}
                </div>
              );
            })}
          </div>
        </ChartCard>
      )}

      {years.length > 1 && (
        <ChartCard title={`Votes cast in the ${partyRaceLabel(race).toLowerCase()} race`} note={multi ? 'Votes for all seats together (each voter casts several).' : undefined}>
          <Columns
            items={years.map((y) => ({ label: y, value: f.lgus[slug]?.[y]?.[race]?.total ?? 0 }))}
            highlight={years.indexOf(year)}
            ariaLabel={`Votes cast by year in ${name}`}
          />
        </ChartCard>
      )}

      {year === BARANGAY_YEAR && (BARANGAY_RACES as string[]).includes(race) && (
        <WhereVotes slug={slug} race={race} onSelectBarangay={onSelectBarangay} />
      )}

      {district && <p className="insp-chart-note">{name} is in the {district.name}. 2013 has local races only; 2010 lacks five LGUs.</p>}
      <LguElectionDetails slug={slug} name={name} />
    </>
  );
}

export function ElectionInspector({
  slug,
  name,
  choice,
  onPick,
  onSelectBarangay,
}: {
  slug: string;
  name: string;
  choice: string;
  onPick: (c: string) => void;
  /** Open a barangay (2025): the map switches to barangays for the same race. */
  onSelectBarangay?: (barangay: string) => void;
}) {
  const f = useElections();
  // Reached from a barangay the feature carries only the slug; show the LGU's name.
  const placeName = usePlaceName(slug);
  const display = name === slug ? placeName : name;
  if (!f) return <p className="insp-chart-note">Loading election results…</p>;
  if (!f.lgus[slug]) return <p className="insp-chart-note">No election results for {display}.</p>;
  return <Body f={f} slug={slug} name={display} choice={choice} onPick={onPick} onSelectBarangay={onSelectBarangay} />;
}

/** The LGU's council and the provincial board as seats won (hemicycles), for the year in view or the nearest. */
function Councils({ f, slug, name, year, grouping, none }: { f: ElectionsFile; slug: string; name: string; year: string; grouping: SeatGrouping; none: string }) {
  const cYears = useMemo(() => councilYears(f, slug), [f, slug]);
  const bYears = useMemo(() => boardYears(f), [f]);
  const council = useCallback((y: string) => councilWinners(f, slug, y), [f, slug]);
  const board = useCallback((y: string) => boardWinners(f, y)?.winners ?? null, [f]);
  const district = DISTRICTS.find((d) => d.lgus.includes(slug) && f.seats?.board[d.id]);
  const body = f.seats?.councils[slug]?.body ?? 'Council';
  const seats = f.seats?.councils[slug]?.seats ?? 0;
  if (!f.seats) return null;
  return (
    <>
      {cYears.length > 0 && (
        <SeatChart
          key={`c-${slug}-${grouping}`}
          title={(y) => `${body} of ${name}, ${y}`}
          years={cYears}
          initialYear={year}
          winnersFor={council}
          grouping={grouping}
          localParties={f.localParties}
          none={none}
          seats={seats}
          note={`${seats} elected councilors: the ${seats} with the most votes. The vice mayor presides; ex officio members (liga and SK presidents) are not elected on this ballot and are not shown. Seat counts from the 2025 certificates of canvass.`}
        />
      )}
      {bYears.length > 0 && (
        <SeatChart
          key={`b-${grouping}`}
          title={(y) => `Sangguniang Panlalawigan (provincial board), ${y}`}
          years={bYears}
          initialYear={year}
          winnersFor={board}
          grouping={grouping}
          localParties={f.localParties}
          none={none}
          seats={Object.values(f.seats.board).reduce((a, v) => a + v, 0)}
          highlight={district ? (w) => w.district === district.id : undefined}
          highlightLabel={district ? `the ${district.name}'s members, ${name}'s board district` : undefined}
          note="Two members per board district (the congressional districts outside Bacolod), the two with the most votes in the district. The vice governor presides; ex officio members are not shown."
        />
      )}
    </>
  );
}

function modeNote(m: PartyMode): string {
  if (m === 'alliance') return 'Local alliance: UNEGA or ATUN filed alone or on a ticket (LP/UNEGA counts as UNEGA), and Love Negros as reported in the news. Grey: none.';
  if (m === 'share') return "Winner's share: the race winner's percent of the votes in each area (the charts here colour by party).";
  return 'Party: a ticket such as LP/UNEGA counts under its national party (LP); switch to Local alliance to see UNEGA and Love Negros.';
}

function ModeSwitch({ mode, race, onPick }: { mode: PartyMode; race: RaceId; onPick: (m: PartyMode) => void }) {
  return (
    <div className="insp-tabs segmented-control" role="radiogroup" aria-label="Colour by">
      {(['party', 'alliance', 'share'] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          disabled={m === 'share' && MULTI_SEAT.has(race)}
          title={PARTY_MODE_TIPS[m]}
          className={`segmented-btn ${mode === m ? 'active' : ''}`}
          onClick={() => onPick(m)}
        >
          {PARTY_MODE_LABELS[m]}
        </button>
      ))}
    </div>
  );
}

const pctOf = (a: number, b: number) => (b > 0 ? (100 * a) / b : null);

/** LGU inspector, 2025: the race by barangay (the winner's share, or the leading party for multi-seat races) and turnout. */
function WhereVotes({ slug, race, onSelectBarangay }: { slug: string; race: RaceId; onSelectBarangay?: (b: string) => void }) {
  const full = useLgu2025(slug);
  if (!full) return <p className="insp-chart-note">Loading results by barangay…</p>;
  const multi = MULTI_SEAT.has(race);
  // The LGU-wide winner (single seat): top of the race summed over the LGU's barangays.
  const sum = new Map<string, number>();
  for (const b of Object.values(full.barangays)) for (const c of b.races[race]?.c ?? []) sum.set(c[0], (sum.get(c[0]) ?? 0) + c[3]);
  const lguTop = [...sum.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const rows = Object.entries(full.barangays)
    .map(([name, b]) => {
      const rec = b.races[race];
      const lead = rec?.c[0];
      const share = multi ? (partyVotes(rec)[0]?.share ?? null) : rec ? pctOf(rec.c.find((c) => c[0] === lguTop)?.[3] ?? 0, rec.total) : null;
      return {
        name,
        share,
        color: multi ? partyColor(partyVotes(rec)[0]?.party ?? '') : partyColor(rec?.c.find((c) => c[0] === lguTop)?.[1] ?? ''),
        lostTo: !multi && lead && lead[0] !== lguTop ? lead : null,
        party: multi ? partyVotes(rec)[0]?.party ?? '' : '',
        turnout: b.registered ? pctOf(b.voted ?? 0, b.registered) : null,
      };
    })
    .filter((r) => r.share !== null)
    .sort((a, b) => b.share! - a.share!);
  const lost = rows.filter((r) => r.lostTo).length;
  return (
    <ChartCard
      title={multi ? `${partyRaceLabel(race)} 2025: leading party by barangay` : `${partyRaceLabel(race)} 2025: where ${lguTop ? displayName(lguTop) : 'the winner'}'s votes came from`}
      note={
        <>
          {multi
            ? 'Bar: the leading party\'s share of the votes in each barangay.'
            : `Bar: the winner's share of the votes in each barangay${lost ? `; carried by another candidate in ${lost} barangay${lost === 1 ? '' : 's'} (marked).` : '.'}`}{' '}
          Turnout from the precinct returns. Click a barangay to open it.
        </>
      }
    >
      <div className="elx-where" role="list">
        {rows.map((r) => (
          <button key={r.name} type="button" role="listitem" className="elx-where-row" onClick={() => onSelectBarangay?.(r.name)} disabled={!onSelectBarangay}>
            <span className="elx-where-name">{r.name}</span>
            <span className="insp-bar-track">
              <span className="insp-bar-fill" style={{ width: `${r.share}%`, background: r.color }} />
            </span>
            <span className="elx-where-val">
              {p1(r.share!)}
              {multi ? ` ${partyName(r.party)}` : ''}
              {r.lostTo && <small title={`Led by ${displayName(r.lostTo[0])} (${partyName(r.lostTo[1])})`}> ✕ {partyName(r.lostTo[1])}</small>}
            </span>
            <span className="elx-where-turnout" title="Turnout">{r.turnout === null ? '–' : `${Math.round(r.turnout)}%`}</span>
          </button>
        ))}
      </div>
    </ChartCard>
  );
}

/** Each clustered precinct's result for a single-seat race: one 100% bar per precinct, candidates in party colours. */
function PrecinctRace({ race, precincts }: { race: RaceId; precincts: Lgu2025File['precincts'] }) {
  // Candidates in order of their votes over the barangay, the top 5 by name and the rest as one series.
  const tot = new Map<string, { party: string; votes: number }>();
  for (const p of precincts) for (const [n, party, v] of p.r?.[race] ?? []) tot.set(n, { party, votes: (tot.get(n)?.votes ?? 0) + v });
  const order = [...tot.entries()].sort((a, b) => b[1].votes - a[1].votes);
  const shown = order.slice(0, 5);
  const rest = order.length > shown.length;
  const series = [...shown.map(([n]) => displayName(n)), ...(rest ? ['Others'] : [])];
  const colors = [...shown.map(([, c]) => partyColor(c.party)), ...(rest ? [partyColor(PARTY_OTHER)] : [])];
  const rows = precincts.map((p) => {
    const m = new Map((p.r?.[race] ?? []).map(([n, , v]) => [n, v]));
    const own = shown.map(([n]) => m.get(n) ?? 0);
    const others = [...m.entries()].filter(([n]) => !shown.some(([s]) => s === n)).reduce((a, [, v]) => a + v, 0);
    // Short label (the stack's label column is narrow; many precincts share a voting centre): precinct number and turnout.
    const turnout = p.registered ? ` ${Math.round((100 * (p.voted ?? 0)) / p.registered)}%` : '';
    return { label: `#${p.id.slice(-3)}${turnout}`, values: rest ? [...own, others] : own };
  });
  // First row: the whole barangay, so the legend's shares are the barangay's.
  const all = shown.map(([, c]) => c.votes);
  const allRest = order.slice(shown.length).reduce((a, [, c]) => a + c.votes, 0);
  rows.unshift({ label: 'All', values: rest ? [...all, allRest] : all });
  return (
    <ChartCard
      title={`${partyRaceLabel(race)} 2025 by clustered precinct`}
      note="Each bar is 100% of one clustered precinct's votes, labelled with its number (last 3 digits, as in the table below) and turnout; the All bar and the legend are the whole barangay. Party colours: two candidates of one party share a colour, so read the names."
    >
      <StackBar series={series} rows={rows} colors={colors} ariaLabel={`${partyRaceLabel(race)} by clustered precinct`} />
    </ChartCard>
  );
}

/**
 * Barangay election inspector (2025): the barangay's own results from its clustered precincts' election returns,
 * compared with the whole LGU, with turnout and the precinct list.
 */
export function BarangayElectionInspector({
  slug,
  barangay,
  choice,
  onPick,
  onSelectLgu,
}: {
  slug: string;
  barangay: string;
  choice: string;
  onPick: (c: string) => void;
  onSelectLgu: (lguName: string) => void;
}) {
  const f = useElections();
  const full = useLgu2025(slug);
  const lguName = usePlaceName(slug);
  const { theme } = useTwinStore();
  const [hover, setHover] = useState<string | null>(null);
  const none = NEUTRAL.none(theme);
  const pc = parsePartyChoice(choice) ?? parsePartyChoice(DEFAULT_PARTY_CHOICE)!;
  const race: RaceId = (BARANGAY_RACES as string[]).includes(pc.race) ? pc.race : 'mayor';
  const b = full?.barangays[barangay];
  const rec = b?.races[race];
  const mode: PartyMode = pc.mode === 'alliance' ? 'alliance' : 'party';
  const local = f?.localParties ?? ['UNEGA', 'ATUN'];
  const slices = useMemo(() => (mode === 'alliance' ? allianceSlicesOf(rec, race, local, none) : slicesOf(rec, race)), [rec, race, mode, local, none]);
  if (!f || !full) return <p className="insp-chart-note">Loading 2025 results…</p>;
  if (!b) return <p className="insp-chart-note">No 2025 election returns for {barangay}.</p>;
  const pick = (patch: Partial<PartyChoice>) => onPick(nextPartyChoice(f, { ...pc, race, year: BARANGAY_YEAR, level: 'barangay' }, { ...patch, year: BARANGAY_YEAR, level: 'barangay' }));
  const multi = MULTI_SEAT.has(race);
  const races = BARANGAY_RACES.filter((r) => b.races[r]?.c.length);

  // The LGU's own figures, summed from all its barangays.
  const lgu = Object.values(full.barangays);
  const lguRace = new Map<string, number>();
  let lguTotal = 0;
  for (const x of lgu) {
    const r = x.races[race];
    if (!r) continue;
    lguTotal += r.total;
    for (const c of r.c) lguRace.set(c[0], (lguRace.get(c[0]) ?? 0) + c[3]);
  }
  const lguTop = [...lguRace.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const turnout = b.registered ? pctOf(b.voted ?? 0, b.registered) : null;
  const lguReg = lgu.reduce((a, x) => a + (x.registered ?? 0), 0);
  const lguVoted = lgu.reduce((a, x) => a + (x.registered ? x.voted ?? 0 : 0), 0);
  const lguTurnout = pctOf(lguVoted, lguReg);
  const turnouts = lgu.map((x) => (x.registered ? pctOf(x.voted ?? 0, x.registered) : null)).filter((x): x is number => x !== null);
  const rank = turnout !== null ? turnouts.filter((t) => t > turnout).length + 1 : null;
  const here = rec ? rec.c.find((c) => c[0] === lguTop) : null;
  const lead = rec?.c[0];
  const precincts = full.precincts.filter((p) => p.barangay === barangay);

  return (
    <>
      <div className="elx-pickers">
        <select className="text-input" aria-label="Race" value={race} onChange={(e) => pick({ race: e.target.value as RaceId })}>
          {races.map((r) => (
            <option key={r} value={r}>
              {partyRaceLabel(r)}
            </option>
          ))}
        </select>
        <button type="button" className="btn" onClick={() => onSelectLgu(lguName)} title={`Open ${lguName}'s election inspector`}>
          {lguName} ›
        </button>
      </div>
      <ModeSwitch mode={pc.mode} race={race} onPick={(m) => pick({ mode: m })} />
      <p className="elx-lock-note">
        2025 results from this barangay&apos;s {b.precincts} clustered precinct{b.precincts === 1 ? '' : 's'} (COMELEC election returns). {modeNote(pc.mode)}
      </p>

      <div className="insp-tiles">
        <StatTile
          label="Turnout 2025"
          value={turnout === null ? '–' : p1(turnout)}
          badge={rank ? `#${rank} of ${turnouts.length} in ${lguName}` : undefined}
          sub={b.registered ? `${(b.voted ?? 0).toLocaleString('en-PH')} of ${b.registered.toLocaleString('en-PH')} registered` : 'Not in the returns'}
        />
        {!multi && lead && (
          <StatTile
            label={`Led here: ${partyRaceLabel(race).toLowerCase()}`}
            value={displayName(lead[0])}
            sub={`${partyName(lead[1])}${lead[2] ? ` · ${lead[2]}` : ''}${lguTop && lead[0] !== lguTop ? ` · ${displayName(lguTop)} won ${race === 'mayor' || race === 'vice-mayor' ? lguName : 'the race'}` : ''}`}
          />
        )}
      </div>

      <ChartCard title={`${partyRaceLabel(race)} 2025 in ${barangay}${multi ? ', votes by party' : ''}`}>
        <div className="elx-donut-row">
          <div className="elx-donut">
            <Donut slices={slices} size={112} hover={hover} onHover={setHover} center={rec ? [compact(rec.total), 'votes'] : undefined} />
          </div>
          <div className="elx-cands" role="list">
            {slices.map((s, i) => (
              <div key={s.key} role="listitem" className={`elx-cand ${hover === s.key || (!hover && i === 0) ? 'hl' : ''}`} onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}>
                <span className="insp-legend-swatch" style={{ background: s.color }} />
                <span className="elx-cand-name" title={s.sub ? `${s.label} (${s.sub})` : s.label}>
                  {s.label} {s.sub && <small>{s.sub}</small>}
                </span>
                <b>{rec ? p1((100 * s.value) / rec.total) : ''}</b>
              </div>
            ))}
          </div>
        </div>
      </ChartCard>

      {((!multi && here && rec) || (turnout !== null && lguTurnout !== null)) && (
        <ChartCard title={`${barangay} compared with ${lguName}`} note={race === 'mayor' || race === 'vice-mayor' || race === 'councilor' ? undefined : `${lguName}: votes cast in the LGU only.`}>
          <CompareBars
            names={[barangay, lguName]}
            ariaLabel={`${barangay} compared with ${lguName}`}
            rows={[
              ...(!multi && here && rec && lguTop
                ? [{ label: `Votes for ${displayName(lguTop)}`, a: (100 * here[3]) / rec.total, b: (100 * (lguRace.get(lguTop) ?? 0)) / lguTotal, format: p1 }]
                : []),
              ...(turnout !== null && lguTurnout !== null ? [{ label: 'Turnout', a: turnout, b: lguTurnout, format: p1 }] : []),
            ]}
          />
        </ChartCard>
      )}

      {!multi && precincts.some((p) => p.r?.[race]?.length) && <PrecinctRace race={race} precincts={precincts} />}

      <ChartCard title="Clustered precincts" note="One row per clustered precinct (hover for its id); registered voters and voters from its election return.">
        <KvTable
          columns={['Voting centre', 'Registered', 'Voted', 'Turnout']}
          rows={precincts.map((p) => [
            <span key="c" title={`Clustered precinct ${p.id}${p.cluster ? ` (precincts ${p.cluster})` : ''}`}>#{p.id.slice(-3)} {displayName(p.center)}</span>,
            p.registered?.toLocaleString('en-PH') ?? '–',
            p.voted?.toLocaleString('en-PH') ?? '–',
            p.registered ? p1((100 * (p.voted ?? 0)) / p.registered) : '–',
          ])}
        />
      </ChartCard>
    </>
  );
}
