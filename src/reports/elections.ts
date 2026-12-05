/**
 * Election results (scripts/build_elections.py -> _region/elections.json) as additive tallies on report units.
 *
 * Native unit: the city or municipality. Nothing is put below the LGU (no precinct data). Every race's votes add up
 * across LGUs; the sum is the whole race at its jurisdiction (province for governor, district for the House) and a
 * partial count elsewhere. Local races (mayor, vice mayor) cannot be added as races, so only derived counts roll
 * up: votes cast, the winner's margin in votes, contested races, offices won and votes by party.
 */

import { CAT_ORDER, NEUTRAL } from '../theme/palette';
import { DISTRICTS } from '../indicators/groupings';

export type RaceId =
  | 'president' | 'vice-president' | 'senator' | 'party-list'
  | 'governor' | 'vice-governor' | 'board-member' | 'house'
  | 'mayor' | 'vice-mayor' | 'councilor';

/** [name, party, local partner or null, votes], sorted by votes. */
export type Candidate = [string, string, string | null, number];

export interface RaceRecord {
  total: number;
  c: Candidate[];
}

export interface ElectionsFile {
  source: string;
  note: string;
  years: number[];
  races: Record<RaceId, { label: string; jurisdiction: 'nation' | 'province' | 'board-district' | 'district' | 'lgu'; seats: number | null }>;
  parties: Record<string, string>;
  localParties: string[];
  lgus: Record<string, Record<string, Partial<Record<RaceId, RaceRecord>>>>;
  districts: Record<string, Record<string, Partial<Record<RaceId, RaceRecord>>>>;
  province: Record<string, Partial<Record<RaceId, RaceRecord>>>;
  checks: Record<string, unknown>;
  /** Elected seats per council and board district (2025 certificates of canvass; scripts/curated/council_seats_2025.json). */
  seats?: { councils: Record<string, { seats: number; body: string }>; board: Record<string, number> } | null;
}

/** Races whose votes add up across LGUs into one race (candidates are the same everywhere in the jurisdiction). */
export const ADDITIVE_RACES: RaceId[] = ['president', 'vice-president', 'senator', 'party-list', 'governor', 'vice-governor', 'board-member', 'house'];
/** Single-seat races run separately in every LGU. */
export const LOCAL_RACES = ['mayor', 'vice-mayor'] as const;
export type LocalRace = (typeof LOCAL_RACES)[number];

export interface Tally {
  total: number;
  /** Votes by candidate name, and each candidate's party. */
  votes: Record<string, number>;
  party: Record<string, string>;
}

export interface LocalTally {
  /** Votes cast in the race, summed over LGUs. */
  votes: number;
  /** Winner minus runner-up, in votes (the whole race when uncontested). */
  margin: number;
  races: number;
  uncontested: number;
  /** Votes and offices won by party. */
  partyVotes: Record<string, number>;
  partyWins: Record<string, number>;
}

export interface ElectionFacts {
  /** year -> race -> tally, for the additive races. */
  races: Record<string, Partial<Record<RaceId, Tally>>>;
  /** year -> mayor / vice mayor tallies. */
  local: Record<string, Partial<Record<LocalRace, LocalTally>>>;
  /** year -> councilor votes by party (multi-seat: votes, not voters). */
  councilParty: Record<string, Record<string, number>>;
}

const emptyLocal = (): LocalTally => ({ votes: 0, margin: 0, races: 0, uncontested: 0, partyVotes: {}, partyWins: {} });
const add = (a: Record<string, number>, k: string, v: number) => {
  a[k] = (a[k] ?? 0) + v;
};

function tallyOf(rec: RaceRecord): Tally {
  const t: Tally = { total: rec.total, votes: {}, party: {} };
  for (const [name, party, , v] of rec.c) {
    add(t.votes, name, v);
    t.party[name] ??= party;
  }
  return t;
}

/** One LGU's results as tallies. */
export function lguElectionFacts(raw: Record<string, Partial<Record<RaceId, RaceRecord>>> | undefined): ElectionFacts | null {
  if (!raw) return null;
  const f: ElectionFacts = { races: {}, local: {}, councilParty: {} };
  for (const [year, races] of Object.entries(raw)) {
    for (const race of ADDITIVE_RACES) {
      const rec = races[race];
      if (rec) (f.races[year] ??= {})[race] = tallyOf(rec);
    }
    for (const race of LOCAL_RACES) {
      const rec = races[race];
      if (!rec || !rec.c.length) continue;
      const t = emptyLocal();
      t.votes = rec.total;
      t.margin = rec.c.length > 1 ? rec.c[0][3] - rec.c[1][3] : rec.total;
      t.races = 1;
      t.uncontested = rec.c.length === 1 ? 1 : 0;
      for (const [, party, , v] of rec.c) add(t.partyVotes, party, v);
      t.partyWins[rec.c[0][1]] = 1;
      (f.local[year] ??= {})[race] = t;
    }
    const council = races.councilor;
    if (council) {
      const m: Record<string, number> = {};
      for (const [, party, , v] of council.c) add(m, party, v);
      f.councilParty[year] = m;
    }
  }
  return f;
}

/** Sum of several units' tallies (a district or the province from its LGUs). */
export function sumElections(list: Array<ElectionFacts | null | undefined>): ElectionFacts | null {
  const have = list.filter((x): x is ElectionFacts => !!x);
  if (!have.length) return null;
  const out: ElectionFacts = { races: {}, local: {}, councilParty: {} };
  for (const f of have) {
    for (const [year, races] of Object.entries(f.races)) {
      for (const [race, t] of Object.entries(races) as Array<[RaceId, Tally]>) {
        const o = ((out.races[year] ??= {})[race] ??= { total: 0, votes: {}, party: {} });
        o.total += t.total;
        for (const [k, v] of Object.entries(t.votes)) add(o.votes, k, v);
        for (const [k, p] of Object.entries(t.party)) o.party[k] ??= p;
      }
    }
    for (const [year, races] of Object.entries(f.local)) {
      for (const [race, t] of Object.entries(races) as Array<[LocalRace, LocalTally]>) {
        const o = ((out.local[year] ??= {})[race] ??= emptyLocal());
        o.votes += t.votes;
        o.margin += t.margin;
        o.races += t.races;
        o.uncontested += t.uncontested;
        for (const [k, v] of Object.entries(t.partyVotes)) add(o.partyVotes, k, v);
        for (const [k, v] of Object.entries(t.partyWins)) add(o.partyWins, k, v);
      }
    }
    for (const [year, m] of Object.entries(f.councilParty)) {
      const o = (out.councilParty[year] ??= {});
      for (const [k, v] of Object.entries(m)) add(o, k, v);
    }
  }
  return out;
}

/** Add race records published only above the LGU (2013 House and board district totals, early governor rows) where
 *  the LGU sum has nothing for that race and year. */
export function withNativeTotals(f: ElectionFacts | null, extra: Record<string, Partial<Record<RaceId, RaceRecord>>> | undefined): ElectionFacts | null {
  if (!extra) return f;
  const out = f ?? { races: {}, local: {}, councilParty: {} };
  for (const [year, races] of Object.entries(extra)) {
    for (const [race, rec] of Object.entries(races) as Array<[RaceId, RaceRecord]>) {
      const cur = out.races[year]?.[race];
      if (!cur || cur.total === 0) (out.races[year] ??= {})[race] = tallyOf(rec);
    }
  }
  return out;
}

/** Candidates of a tally, sorted by votes. */
export function ranked(t: Tally | undefined): Array<{ name: string; party: string; votes: number; share: number }> {
  if (!t || t.total <= 0) return [];
  return Object.entries(t.votes)
    .map(([name, votes]) => ({ name, party: t.party[name] ?? '', votes, share: (100 * votes) / t.total }))
    .sort((a, b) => b.votes - a.votes);
}

/** Residents aged 18+ from the age bands [0-4, 5-14, 15-24, 25-59, 60+]: 15-24 counted at 7/10 (ages 18-24). */
export const adults18 = (ages: number[]) => 0.7 * (ages[2] ?? 0) + (ages[3] ?? 0) + (ages[4] ?? 0);

export const ELECTION_YEARS = ['2010', '2013', '2016', '2019', '2022', '2025'];
export const LATEST_YEAR = '2025';
export const PRESIDENTIAL_YEARS = ['2010', '2016', '2022'];

/** "MARCOS, BONGBONG" -> "Bongbong Marcos". */
export function displayName(name: string): string {
  const title = (s: string) => s.toLowerCase().replace(/(^|[\s\-'.])([a-zñ])/g, (_, a: string, b: string) => a + b.toUpperCase());
  const i = name.indexOf(',');
  return i < 0 ? title(name) : `${title(name.slice(i + 1).trim())} ${title(name.slice(0, i).trim())}`;
}

export const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

let filePromise: Promise<ElectionsFile | null> | null = null;
/** The results file, fetched once. */
export function loadElections(base: string): Promise<ElectionsFile | null> {
  filePromise ??= fetch(`${base}data/_region/elections.json`)
    .then((r) => (r.ok ? (r.json() as Promise<ElectionsFile>) : null))
    .then(rememberElections)
    .catch(() => {
      filePromise = null;
      return null;
    });
  return filePromise;
}

export interface LocalResult {
  year: string;
  winner: Candidate;
  runnerUp: Candidate | null;
  total: number;
  /** Winner's share and margin over the runner-up, in points of the race's votes. */
  share: number;
  margin: number;
}

/** A local race (mayor, vice mayor) in one LGU across the years, oldest first. */
export function localHistory(f: ElectionsFile, slug: string, race: LocalRace): LocalResult[] {
  const ys = f.lgus[slug] ?? {};
  return Object.keys(ys)
    .sort()
    .flatMap((year) => {
      const rec = ys[year][race];
      if (!rec || !rec.c.length || rec.total <= 0) return [];
      const [w, r] = rec.c;
      return [{ year, winner: w, runnerUp: r ?? null, total: rec.total, share: (100 * w[3]) / rec.total, margin: (100 * (w[3] - (r?.[3] ?? 0))) / rec.total }];
    });
}

/** A race summed over several LGUs (a district's House race from its LGUs), candidates sorted by votes. */
export function sumRace(f: ElectionsFile, slugs: string[], year: string, race: RaceId): RaceRecord | null {
  const votes = new Map<string, Candidate>();
  let total = 0;
  for (const s of slugs) {
    const rec = f.lgus[s]?.[year]?.[race];
    if (!rec) continue;
    total += rec.total;
    for (const c of rec.c) {
      const cur = votes.get(c[0]);
      votes.set(c[0], cur ? [cur[0], cur[1], cur[2], cur[3] + c[3]] : [...c] as Candidate);
    }
  }
  if (!total) return null;
  return { total, c: [...votes.values()].sort((a, b) => b[3] - a[3]) };
}

/** "NPC" or "LP with UNEGA" for a candidate. */
export const partyText = (c: Candidate) => {
  const name = c[1] === 'IND' ? 'Independent' : c[1] || 'No party recorded';
  return c[2] ? `${name} with ${c[2]}` : name;
};

// ------------------------------------------------------------ parties on the map and in the LGU election inspector

/** Races an LGU can be coloured by. Party-list has no parties; for multi-seat races the party is the one with the most
 *  votes. */
export const PARTY_MAP_RACES: RaceId[] = ['mayor', 'vice-mayor', 'councilor', 'governor', 'vice-governor', 'board-member', 'house', 'president', 'vice-president', 'senator'];
export const MULTI_SEAT: ReadonlySet<RaceId> = new Set(['councilor', 'board-member', 'senator', 'party-list']);

/**
 * Fixed party colours, the app's 8 categorical hues in order (src/theme/palette.ts CAT_ORDER), given once to the
 * parties that lead the most LGU races 2010-2025, so a party keeps its colour in every race and year. Independents and
 * every other party share two neutrals and are always labelled. These are not the parties' own colours.
 */
export const PARTY_ORDER = ['NPC', 'NUP', 'LP', 'LAKAS', 'PDPLBN', 'UNA', 'PFP', 'UNEGA'] as const;
export const PARTY_INDEPENDENT = 'IND';
export const PARTY_OTHER = 'Other';

let latestFile: ElectionsFile | null = null;
/** The results file once loaded, else null (for map painting, which cannot wait). */
export const loadedElections = () => latestFile;
export function rememberElections(f: ElectionsFile | null) {
  if (f) latestFile = f;
  return f;
}

/** Short party name for legends: "NPC", "Independent", "Not recorded". */
export function partyName(code: string): string {
  if (code === PARTY_INDEPENDENT) return 'Independent';
  if (code === 'NOT RECORDED' || code === '') return 'Not recorded';
  if (code === 'PDPLBN') return 'PDP–Laban';
  return code;
}

/** Bucket a party falls in for colour: itself when it has a fixed colour, else IND or Other. */
export const partyBucket = (code: string) =>
  (PARTY_ORDER as readonly string[]).includes(code) ? code : code === PARTY_INDEPENDENT ? PARTY_INDEPENDENT : PARTY_OTHER;

/** Votes by party in one race record, largest first. Party-list "Others" (no party) is left out. */
export function partyVotes(rec: RaceRecord | undefined): Array<{ party: string; votes: number; share: number }> {
  if (!rec || rec.total <= 0) return [];
  const m = new Map<string, number>();
  for (const [name, party, , v] of rec.c) if (name !== 'Others') m.set(party, (m.get(party) ?? 0) + v);
  return [...m.entries()].map(([party, votes]) => ({ party, votes, share: (100 * votes) / rec.total })).sort((a, b) => b.votes - a.votes);
}

/** The party with the most votes in an LGU's race: the winner's (or local leader's) party in single-seat races. */
export const leadingParty = (rec: RaceRecord | undefined): string | null => partyVotes(rec)[0]?.party ?? null;

/** Years in which a race was counted per LGU, oldest first. */
export function raceYears(f: ElectionsFile, race: RaceId): string[] {
  const ys = new Set<string>();
  for (const years of Object.values(f.lgus)) for (const [y, races] of Object.entries(years)) if (races[race]?.c.length) ys.add(y);
  return [...ys].sort();
}

/** Leading party per LGU for one race and year (LGUs without the race are absent). */
export function partyMap(f: ElectionsFile, year: string, race: RaceId): Map<string, string> {
  const out = new Map<string, string>();
  for (const [slug, years] of Object.entries(f.lgus)) {
    const p = leadingParty(years[year]?.[race]);
    if (p) out.set(slug, p);
  }
  return out;
}

/** Colour of a party (see PARTY_ORDER). */
export function partyColor(code: string): string {
  const b = partyBucket(code);
  const i = (PARTY_ORDER as readonly string[]).indexOf(b);
  return i >= 0 ? CAT_ORDER[i] : b === PARTY_INDEPENDENT ? NEUTRAL.other : NEUTRAL.outside;
}

// ------------------------------------------------------------ local alliances (Negros parties, alone or on a ticket)

/**
 * Local alliances and their colours. A candidate belongs to one when filed under it alone ("UNEGA") or as the local
 * partner of a national party ("LP/UNEGA" -> LP with UNEGA). Colours: UNEGA keeps its party-map colour; ATUN (2010 only)
 * and Love Negros borrow hues that only mean them on the alliance map, where no national party is drawn. Love Negros
 * is tagged from news reports (scripts/curated/alliances_2025.json), not from COMELEC filings. An alliance that COMELEC does
 * not record as a party (a campaign slate) needs its candidates tagged in scripts/build_elections.py first.
 */
export const ALLIANCE_COLORS: Record<string, string> = { UNEGA: partyColor('UNEGA'), ATUN: CAT_ORDER[6], 'LOVE NEGROS': CAT_ORDER[5] };
export const NO_ALLIANCE = 'NONE';

/** The local alliance a candidate ran with, or null. */
export function allianceOf(c: Candidate, localParties: readonly string[]): string | null {
  if (c[2] && localParties.includes(c[2])) return c[2];
  return localParties.includes(c[1]) ? c[1] : null;
}

export const allianceColor = (a: string, none: string) => ALLIANCE_COLORS[a] ?? (a === NO_ALLIANCE ? none : NEUTRAL.outside);
export const allianceName = (a: string) =>
  a === NO_ALLIANCE ? 'No local alliance'
  : a === 'ATUN' ? 'ATUN (Aton Tandon Utod Negrosanon)'
  : a === 'UNEGA' ? 'UNEGA (United Negros Alliance)'
  : a === 'LOVE NEGROS' ? 'Love Negros (news reports, not COMELEC)'
  : a;

/** Votes for each alliance in a race record (ticket votes included), and the share of the race. */
export function allianceVotes(rec: RaceRecord | undefined, localParties: readonly string[]): Array<{ alliance: string; votes: number; share: number }> {
  if (!rec || rec.total <= 0) return [];
  const m = new Map<string, number>();
  for (const c of rec.c) {
    const a = allianceOf(c, localParties);
    if (a) m.set(a, (m.get(a) ?? 0) + c[3]);
  }
  return [...m.entries()].map(([alliance, votes]) => ({ alliance, votes, share: (100 * votes) / rec.total })).sort((a, b) => b.votes - a.votes);
}

/**
 * An LGU's local alliance in a race: in single-seat races the winner's (or the local leader's); in multi-seat races
 * the alliance whose candidates drew more votes than any one other party's. NO_ALLIANCE otherwise.
 */
export function leadingAlliance(rec: RaceRecord | undefined, race: RaceId, localParties: readonly string[]): string | null {
  if (!rec || !rec.c.length) return null;
  if (!MULTI_SEAT.has(race)) return allianceOf(rec.c[0], localParties) ?? NO_ALLIANCE;
  const m = new Map<string, number>();
  for (const c of rec.c) {
    if (c[0] === 'Others') continue;
    const key = allianceOf(c, localParties) ?? `party:${c[1]}`;
    m.set(key, (m.get(key) ?? 0) + c[3]);
  }
  const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && !top[0].startsWith('party:') ? top[0] : NO_ALLIANCE;
}

/** Alliance per LGU for one race and year. */
export function allianceMap(f: ElectionsFile, year: string, race: RaceId): Map<string, string> {
  const out = new Map<string, string>();
  for (const [slug, years] of Object.entries(f.lgus)) {
    const a = leadingAlliance(years[year]?.[race], race, f.localParties);
    if (a) out.set(slug, a);
  }
  return out;
}

// ------------------------------------------------------------ 2025 by barangay (precinct election returns)

/** One race in one barangay (_region/elections_2025_barangays.json). Single-seat races carry the local leader `l`
 *  and the race winner `w` with the winner's votes here; multi-seat races carry votes by party `p`. */
export interface BrgyRace {
  t: number;
  l?: Candidate;
  w?: Candidate;
  p?: Record<string, number>;
}
export interface Brgy2025 {
  precincts: number;
  /** Registered voters and voters from the election returns; null when a precinct's header is missing. */
  registered: number | null;
  voted: number | null;
  r: Partial<Record<RaceId, BrgyRace>>;
}
export interface Barangays2025File {
  source: string;
  note: string;
  /** "lgu/Barangay name" -> results. */
  barangays: Record<string, Brgy2025>;
}

/** Full results for one LGU (public/data/{lgu}/election_2025.json), loaded by its inspectors. */
export interface Lgu2025File {
  source: string;
  barangays: Record<string, { precincts: number; registered: number | null; voted: number | null; races: Partial<Record<RaceId, RaceRecord>> }>;
  precincts: Array<{
    id: string;
    barangay: string;
    center: string;
    cluster: string | null;
    registered: number | null;
    voted: number | null;
    /** Single-seat races in this clustered precinct: [name, party, votes], most votes first. */
    r?: Partial<Record<RaceId, Array<[string, string, number]>>>;
  }>;
}

/** Races mapped by barangay (2025 only): the single-seat races and the councilors and board by party. */
export const BARANGAY_RACES: RaceId[] = ['mayor', 'vice-mayor', 'councilor', 'governor', 'vice-governor', 'board-member', 'house'];
export const BARANGAY_YEAR = '2025';

let brgyFile: Barangays2025File | null = null;
let brgyPromise: Promise<Barangays2025File | null> | null = null;
export const loadedBarangays2025 = () => brgyFile;
export function loadBarangays2025(base: string): Promise<Barangays2025File | null> {
  brgyPromise ??= fetch(`${base}data/_region/elections_2025_barangays.json`)
    .then((r) => (r.ok ? (r.json() as Promise<Barangays2025File>) : null))
    .then((f) => (brgyFile = f))
    .catch(() => {
      brgyPromise = null;
      return null;
    });
  return brgyPromise;
}

const lguFiles = new Map<string, Promise<Lgu2025File | null>>();
export function loadLgu2025(base: string, slug: string): Promise<Lgu2025File | null> {
  let p = lguFiles.get(slug);
  if (!p) {
    p = fetch(`${base}data/${slug}/election_2025.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Lgu2025File>) : null))
      .catch(() => {
        lguFiles.delete(slug);
        return null;
      });
    lguFiles.set(slug, p);
  }
  return p;
}

/** Party with the most votes in a barangay race, and its local alliance (a candidate's tagged alliance, or the party
 *  itself when it is a local one). */
export function brgyLeadingParty(r: BrgyRace | undefined): string | null {
  if (!r) return null;
  if (r.l) return r.l[1];
  const top = Object.entries(r.p ?? {}).sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : null;
}
export function brgyLeadingAlliance(r: BrgyRace | undefined, localParties: readonly string[]): string | null {
  if (!r) return null;
  if (r.l) return allianceOf(r.l, localParties) ?? NO_ALLIANCE;
  const m = new Map<string, number>();
  for (const [party, v] of Object.entries(r.p ?? {})) {
    const key = localParties.includes(party) ? party : `party:${party}`;
    m.set(key, (m.get(key) ?? 0) + v);
  }
  const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && !top[0].startsWith('party:') ? top[0] : NO_ALLIANCE;
}
/** The race winner's share of the votes in a barangay (single-seat races), percent. */
export const brgyWinnerShare = (r: BrgyRace | undefined): number | null => (r?.w && r.t > 0 ? (100 * r.w[3]) / r.t : null);

/** Additive 2025 figures on report units: barangays from the returns, summed to LGUs, districts and the province. */
export interface Vote25 {
  barangays: number;
  /** Registered voters and voters over barangays whose every precinct reported them (`withTurnout` of them). */
  registered: number;
  voted: number;
  withTurnout: number;
  mayorVotes: number;
  /** Votes here for the candidate who won the LGU's mayor race. */
  mayorWinnerVotes: number;
  /** Barangays where someone other than the elected mayor led. */
  mayorLostBarangays: number;
}
export function vote25Of(b: Brgy2025 | undefined): Vote25 | null {
  if (!b) return null;
  const m = b.r.mayor;
  const ok = b.registered !== null && b.voted !== null;
  return {
    barangays: 1,
    registered: ok ? b.registered! : 0,
    voted: ok ? b.voted! : 0,
    withTurnout: ok ? 1 : 0,
    mayorVotes: m?.t ?? 0,
    mayorWinnerVotes: m?.w?.[3] ?? 0,
    mayorLostBarangays: m?.l && m.w && m.l[0] !== m.w[0] ? 1 : 0,
  };
}
export function sumVote25(list: Array<Vote25 | null | undefined>): Vote25 | null {
  const have = list.filter((x): x is Vote25 => !!x);
  if (!have.length) return null;
  const out: Vote25 = { barangays: 0, registered: 0, voted: 0, withTurnout: 0, mayorVotes: 0, mayorWinnerVotes: 0, mayorLostBarangays: 0 };
  for (const x of have) for (const k of Object.keys(out) as Array<keyof Vote25>) out[k] += x[k];
  return out;
}

/**
 * The winner of a single-seat race as seen from one LGU: the LGU's own race (mayor, vice mayor), the district's (House,
 * summed over its LGUs), or the province's (governor, vice governor; and for president and VP the province's leader,
 * since this file holds no national totals).
 */
export function raceWinnerName(f: ElectionsFile, year: string, race: RaceId, slug: string): string | null {
  if (race === 'mayor' || race === 'vice-mayor') return f.lgus[slug]?.[year]?.[race]?.c[0]?.[0] ?? null;
  const members = race === 'house' ? (DISTRICTS.find((d) => d.lgus.includes(slug))?.lgus ?? [slug]) : Object.keys(f.lgus);
  return sumRace(f, members, year, race)?.c[0]?.[0] ?? null;
}

/** Winner's share of the votes per LGU (single-seat races), percent. */
export function winnerShareMap(f: ElectionsFile, year: string, race: RaceId): Map<string, number> {
  const out = new Map<string, number>();
  const cache = new Map<string, string | null>();
  for (const [slug, years] of Object.entries(f.lgus)) {
    const rec = years[year]?.[race];
    if (!rec || rec.total <= 0) continue;
    const key = race === 'house' ? `house:${DISTRICTS.find((d) => d.lgus.includes(slug))?.id}` : race === 'mayor' || race === 'vice-mayor' ? slug : race;
    if (!cache.has(key)) cache.set(key, raceWinnerName(f, year, race, slug));
    const w = cache.get(key);
    const v = rec.c.find((c) => c[0] === w)?.[3] ?? 0;
    out.set(slug, (100 * v) / rec.total);
  }
  return out;
}


// ------------------------------------------------------------ councils and the provincial board (seats won)

export interface SeatWinner {
  candidate: Candidate;
  /** Board district id for the provincial board. */
  district?: string;
}

/**
 * The elected members of an LGU's council (Sangguniang Bayan / Panlungsod) in a year: the top N by votes, N from the
 * 2025 canvass (council sizes are set by law and did not change 2010-2025). Null where the year has no full record.
 */
export function councilWinners(f: ElectionsFile, slug: string, year: string): SeatWinner[] | null {
  const n = f.seats?.councils[slug]?.seats;
  const rec = f.lgus[slug]?.[year]?.councilor;
  if (!n || !rec || rec.c.length < n) return null;
  return rec.c.filter((c) => c[0] !== 'Others').slice(0, n).map((candidate) => ({ candidate }));
}

/**
 * The elected members of the provincial board in a year: the top 2 of each board district (the congressional districts
 * outside Bacolod), summed over the district's LGUs, or from the district totals where only those were published
 * (2013). A district whose LGUs are not all in the year's results is left out (`missing`).
 */
export function boardWinners(f: ElectionsFile, year: string): { winners: SeatWinner[]; missing: string[]; seats: number } | null {
  const board = f.seats?.board;
  if (!board) return null;
  const winners: SeatWinner[] = [];
  const missing: string[] = [];
  for (const d of DISTRICTS) {
    const n = board[d.id];
    if (!n) continue;
    const complete = d.lgus.every((s) => f.lgus[s]?.[year]?.['board-member']);
    const rec = complete ? sumRace(f, d.lgus, year, 'board-member') : f.districts[d.id]?.[year]?.['board-member'] ?? null;
    if (!rec || rec.c.length < n) {
      missing.push(d.id);
      continue;
    }
    for (const candidate of rec.c.slice(0, n)) winners.push({ candidate, district: d.id });
  }
  const seats = Object.values(board).reduce((a, v) => a + v, 0);
  return winners.length ? { winners, missing, seats } : null;
}

/** Years in which an LGU's council can be shown in full. */
export const councilYears = (f: ElectionsFile, slug: string) => ELECTION_YEARS.filter((y) => councilWinners(f, slug, y));
/** Years in which every board district can be shown. */
export const boardYears = (f: ElectionsFile) => ELECTION_YEARS.filter((y) => boardWinners(f, y)?.missing.length === 0);
