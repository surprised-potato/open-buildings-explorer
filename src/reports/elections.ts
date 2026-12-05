/**
 * Election results (scripts/build_elections.py -> _region/elections.json) as additive tallies on report units.
 *
 * Native unit: the city or municipality. Nothing is put below the LGU (no precinct data). Every race's votes add up
 * across LGUs; the sum is the whole race at its jurisdiction (province for governor, district for the House) and a
 * partial count elsewhere. Local races (mayor, vice mayor) cannot be added as races, so only derived counts roll
 * up: votes cast, the winner's margin in votes, contested races, offices won and votes by party.
 */

import { CAT_ORDER, NEUTRAL } from '../theme/palette';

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
 * borrows a hue that only means ATUN on the alliance map, where no national party is drawn. An alliance that COMELEC does
 * not record as a party (a campaign slate) needs its candidates tagged in scripts/build_elections.py first.
 */
export const ALLIANCE_COLORS: Record<string, string> = { UNEGA: partyColor('UNEGA'), ATUN: CAT_ORDER[6] };
export const NO_ALLIANCE = 'NONE';

/** The local alliance a candidate ran with, or null. */
export function allianceOf(c: Candidate, localParties: readonly string[]): string | null {
  if (c[2] && localParties.includes(c[2])) return c[2];
  return localParties.includes(c[1]) ? c[1] : null;
}

export const allianceColor = (a: string, none: string) => ALLIANCE_COLORS[a] ?? (a === NO_ALLIANCE ? none : NEUTRAL.outside);
export const allianceName = (a: string) => (a === NO_ALLIANCE ? 'No local alliance' : a === 'ATUN' ? 'ATUN (Aton Tandon Utod Negrosanon)' : a === 'UNEGA' ? 'UNEGA (United Negros Alliance)' : a);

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
