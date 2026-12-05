/**
 * LGU election inspector: shown in place of the LGU inspector while the lens map shows election results (the map is
 * then locked to LGUs, see LensMapPicker.useElectionLock). One race at a time, the same race the map is coloured by:
 * a donut of the chosen year, a donut per year, party vote shares over the years, the leading party by year and the
 * votes cast. Votes are counted per city or municipality, so nothing here is split by barangay.
 *
 * Colours are the fixed party colours (reports/elections.ts partyColor), never by rank, and every slice and line is
 * labelled in a list next to it.
 */
import { useMemo, useState } from 'react';
import { DISTRICTS } from '../../indicators/groupings';
import { parsePartyChoice, partyChoice, type PartyMode } from '../../indicators/lensMap';
import { partyRaceLabel } from '../../layers/builtins/lensMapLayer';
import {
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
  type RaceId,
  type RaceRecord,
} from '../../reports/elections';
import { NEUTRAL } from '../../theme/palette';
import { useTwinStore } from '../../layers/registry';
import { ChartCard, Columns, compact } from './charts';
import { LguElectionDetails, useElections } from './ElectionPanels';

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

function Body({ f, slug, name, choice, onPick }: { f: ElectionsFile; slug: string; name: string; choice: string; onPick: (c: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const races = PARTY_MAP_RACES.filter((r) => raceYears(f, r).some((y) => f.lgus[slug]?.[y]?.[r]?.c.length));
  const pc = parsePartyChoice(choice);
  const mode: PartyMode = pc?.mode ?? 'party';
  const local = f.localParties;
  const { theme } = useTwinStore();
  const none = NEUTRAL.none(theme);
  const race: RaceId = pc && races.includes(pc.race) ? pc.race : 'mayor';
  const years = raceYears(f, race).filter((y) => f.lgus[slug]?.[y]?.[race]?.c.length);
  const year = pc && years.includes(pc.year) ? pc.year : years[years.length - 1];
  const pick = (r: RaceId, y: string, m: PartyMode = mode) => {
    const ys = raceYears(f, r).filter((yy) => f.lgus[slug]?.[yy]?.[r]?.c.length);
    onPick(partyChoice(ys.includes(y) ? y : ys[ys.length - 1], r, m));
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
      <div className="insp-tabs segmented-control" role="radiogroup" aria-label="Colour by">
        {(['party', 'alliance'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} className={`segmented-btn ${mode === m ? 'active' : ''}`} onClick={() => pick(race, year, m)}>
            {m === 'party' ? 'Party' : 'Local alliance'}
          </button>
        ))}
      </div>
      <p className="elx-lock-note">
        {mode === 'alliance'
          ? 'Local alliance: UNEGA or ATUN, filed alone or as the local partner on a ticket (LP/UNEGA counts here as UNEGA). Grey: no local alliance.'
          : 'Party: a ticket such as LP/UNEGA counts under its national party (LP); switch to Local alliance to see UNEGA.'}{' '}
        The map shows each LGU&apos;s {mode === 'alliance' ? 'local alliance' : 'leading party'} in this race; click another LGU to compare. Barangay borders are off
        while election results are shown: votes are counted per city or municipality.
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

      {district && <p className="insp-chart-note">{name} is in the {district.name}. 2013 has local races only; 2010 lacks five LGUs.</p>}
      <LguElectionDetails slug={slug} name={name} />
    </>
  );
}

export function ElectionInspector({ slug, name, choice, onPick }: { slug: string; name: string; choice: string; onPick: (c: string) => void }) {
  const f = useElections();
  if (!f) return <p className="insp-chart-note">Loading election results…</p>;
  if (!f.lgus[slug]) return <p className="insp-chart-note">No election results for {name}.</p>;
  return <Body f={f} slug={slug} name={name} choice={choice} onPick={onPick} />;
}
