/**
 * Party map data: for a "party|alliance|share:year:race[@barangay]" choice (lensMap.parsePartyChoice), the value of
 * every LGU or barangay. LGUs come from the canvass (_region/elections.json, every year); barangays from the 2025
 * precinct returns (_region/elections_2025_barangays.json). Categories are party codes or alliances; shares are the
 * race winner's percent of the votes, classed into five quantiles over all units of that level.
 */
import { classOf, quantileBreaks } from './rankings';
import { parsePartyChoice, partyChoice, type PartyChoice } from './lensMap';
import {
  allianceColor,
  allianceMap,
  allianceName,
  brgyLeadingAlliance,
  brgyLeadingParty,
  brgyWinnerShare,
  BARANGAY_RACES,
  BARANGAY_YEAR,
  MULTI_SEAT,
  NO_ALLIANCE,
  raceYears,
  partyBucket,
  partyColor,
  partyMap,
  partyName,
  PARTY_INDEPENDENT,
  PARTY_ORDER,
  PARTY_OTHER,
  winnerShareMap,
  type Barangays2025File,
  type ElectionsFile,
} from '../reports/elections';

export interface PartyMapData {
  choice: PartyChoice;
  /** Feature key ("lgu" slug, or "lgu/Barangay") -> party code, alliance or winner's share. */
  values: Map<string, string | number>;
  /** Five-class breaks for shares. */
  breaks: number[];
}

const DEFAULT_LOCAL = ['UNEGA', 'ATUN'];

/** Null while a needed file is loading (the canvass for LGUs and for alliances; the barangay file for barangays). */
export function partyMapData(choice: string | null | undefined, f: ElectionsFile | null, bf: Barangays2025File | null): PartyMapData | null {
  const pc = parsePartyChoice(choice);
  if (!pc) return null;
  const values = new Map<string, string | number>();
  if (pc.level === 'barangay') {
    if (!bf || (pc.mode === 'alliance' && !f)) return null;
    const local = f?.localParties ?? DEFAULT_LOCAL;
    for (const [key, b] of Object.entries(bf.barangays)) {
      const r = b.r[pc.race];
      const v = pc.mode === 'party' ? brgyLeadingParty(r) : pc.mode === 'alliance' ? brgyLeadingAlliance(r, local) : brgyWinnerShare(r);
      if (v !== null) values.set(key, v);
    }
  } else {
    if (!f) return null;
    const m = pc.mode === 'party' ? partyMap(f, pc.year, pc.race) : pc.mode === 'alliance' ? allianceMap(f, pc.year, pc.race) : winnerShareMap(f, pc.year, pc.race);
    for (const [k, v] of m) values.set(k, v);
  }
  const breaks = pc.mode === 'share' ? quantileBreaks([...values.values()] as number[]) : [];
  return { choice: pc, values, breaks };
}

/** Colour of one value. */
export function partyMapColor(d: PartyMapData, v: string | number, ramp: string[], none: string): string {
  if (typeof v === 'number') return ramp[classOf(v, d.breaks)];
  return d.choice.mode === 'alliance' ? allianceColor(v, none) : partyColor(v);
}

/** A MapLibre `match` over the feature keys. */
export function partyMapColorExpression(d: PartyMapData, ramp: string[], none: string, noData: string): unknown {
  const pairs: unknown[] = [];
  for (const [k, v] of d.values) pairs.push(k, partyMapColor(d, v, ramp, none));
  const key = d.choice.level === 'barangay' ? ['concat', ['get', 'lgu'], '/', ['get', 'name']] : ['get', 'lgu'];
  return pairs.length ? ['match', key, ...pairs, noData] : noData;
}

/** Legend rows: [label, colour], counting units per category or per share class. */
export function partyMapLegendRows(d: PartyMapData, ramp: string[], none: string): Array<[string, string]> {
  const unit = d.choice.level === 'barangay' ? 'barangay' : 'LGU';
  const n = (k: number) => `${k} ${unit}${k === 1 ? '' : 's'}`;
  if (d.choice.mode === 'share') {
    const b = d.breaks;
    const counts = [0, 0, 0, 0, 0];
    for (const v of d.values.values()) counts[classOf(v as number, b)]++;
    const f = (x: number) => `${Math.round(x)}%`;
    if (!b.length) return [];
    const top = b[3] >= 99.95 ? '100% (uncontested, or every vote here)' : `${f(b[3])} or more`;
    const labels = [`Under ${f(b[0])}`, `${f(b[0])}–${f(b[1])}`, `${f(b[1])}–${f(b[2])}`, `${f(b[2])}–${b[3] >= 99.95 ? 'under 100%' : f(b[3])}`, top];
    return labels.map((l, i) => [`${l} (${n(counts[i])})`, ramp[i]]);
  }
  const counts = new Map<string, number>();
  const bucket = d.choice.mode === 'alliance' ? (v: string) => v : partyBucket;
  for (const v of d.values.values()) counts.set(bucket(v as string), (counts.get(bucket(v as string)) ?? 0) + 1);
  const order =
    d.choice.mode === 'alliance'
      ? [...counts.keys()].sort((a, b) => (a === NO_ALLIANCE ? 1 : b === NO_ALLIANCE ? -1 : counts.get(b)! - counts.get(a)!))
      : ([...PARTY_ORDER, PARTY_INDEPENDENT, PARTY_OTHER] as string[]).filter((k) => counts.has(k));
  return order.map((k) => {
    const label = d.choice.mode === 'alliance' ? allianceName(k) : k === PARTY_OTHER ? 'Other parties' : partyName(k);
    return [`${label} (${n(counts.get(k)!)})`, d.choice.mode === 'alliance' ? allianceColor(k, none) : partyColor(k)];
  });
}

/** A choice made valid: a year the race was counted in, no share for multi-seat races, barangays only for 2025. */
export function nextPartyChoice(f: ElectionsFile, cur: PartyChoice, patch: Partial<PartyChoice>): string {
  const race = patch.race ?? cur.race;
  const ys = raceYears(f, race);
  const want = patch.year ?? cur.year;
  const year = ys.includes(want) ? want : ys[ys.length - 1];
  let mode = patch.mode ?? cur.mode;
  if (mode === 'share' && MULTI_SEAT.has(race)) mode = 'party';
  const level = patch.level ?? cur.level;
  return partyChoice(year, race, mode, level);
}
export const barangayLevelAvailable = (pc: Pick<PartyChoice, 'year' | 'race'>) =>
  pc.year === BARANGAY_YEAR && (BARANGAY_RACES as string[]).includes(pc.race);
export const PARTY_MODE_LABELS: Record<PartyChoice['mode'], string> = { party: 'Party', alliance: 'Local alliance', share: "Winner's share" };
export const PARTY_MODE_TIPS: Record<PartyChoice['mode'], string> = {
  party: 'National party; a ticket counts under its national party',
  alliance: 'UNEGA or ATUN filed alone or on a ticket, and Love Negros as reported in the news',
  share: "The race winner's share of the votes (single-seat races)",
};
