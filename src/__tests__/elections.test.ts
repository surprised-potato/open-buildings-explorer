import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BarangayBundle } from '../utils/barangayData';
import { buildProvince, regionalInputs, resolveScope } from '../reports/units';
import { ELECTION_VIEWS, electionsReport } from '../reports/electionsReport';
import { reportToCsv } from '../reports/export';
import { NO_ALLIANCE, allianceMap, allianceOf, PARTY_MAP_RACES, lguElectionFacts, leadingParty, partyBucket, partyColor, partyMap, partyVotes, raceYears, ranked, sumElections, type ElectionsFile } from '../reports/elections';
import { electionLockLevel, isElectionChoice, parsePartyChoice, partyChoice } from '../indicators/lensMap';
import { partyMapData, partyMapLegendRows } from '../indicators/partyMap';
import { boardWinners, boardYears, brgyWinnerShare, councilWinners, councilYears, winnerShareMap, type Barangays2025File } from '../reports/elections';
import { hemicyclePositions } from '../components/inspector/SeatChart';
import { getPartyMapLegend } from '../layers/builtins/lensMapLayer';
import { INDICATORS, INDICATOR_BY_ID, contextFor, lensIndicators, rankIndicator } from '../indicators/registry';

const readPath = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const files: Array<[keyof BarangayBundle, string]> = [
  ['analytics', 'barangay_analytics.json'], ['demographics', 'barangay_demographics.json'], ['population', 'building_population.json'],
  ['place', 'place.json'], ['employment', 'barangay_employment.json'],
];
const bundle = (slug: string) =>
  Object.fromEntries([['slug', slug], ...files.map(([k, f]) => [k, readPath(`public/data/${slug}/${f}`)])]) as unknown as BarangayBundle;
const slugs = (JSON.parse(readFileSync('public/data/places.json', 'utf8')) as { places: Array<{ slug: string }> }).places.map((p) => p.slug);
const file = readPath<ElectionsFile>('public/data/_region/elections.json');
const brgy = readPath<Barangays2025File>('public/data/_region/elections_2025_barangays.json');
const province = buildProvince(
  slugs.map(bundle),
  'Negros Occidental',
  regionalInputs(readPath('public/data/_region/power_use.json'), null, null, null, file, brgy),
);

describe.skipIf(!file)('election roll-ups', () => {
  const lgu = (s: string) => province.lgus.find((u) => u.lgu === s)!;

  it('national and provincial races add up from LGUs to districts to the province', () => {
    for (const [year, race] of [['2022', 'president'], ['2025', 'senator'], ['2025', 'governor'], ['2016', 'vice-president']] as const) {
      const lguSum = province.lgus.reduce((a, u) => a + (u.elections?.races[year]?.[race]?.total ?? 0), 0);
      const distSum = province.districts.reduce((a, u) => a + (u.elections?.races[year]?.[race]?.total ?? 0), 0);
      expect(distSum).toBe(lguSum);
      expect(province.province.elections?.races[year]?.[race]?.total).toBe(lguSum);
    }
  });

  it('a district\'s House race is the sum of its LGUs; 2013 uses the district totals', () => {
    for (const d of province.districts) {
      const sum = d.children.reduce((a, u) => a + (u.elections?.races['2022']?.house?.total ?? 0), 0);
      expect(d.elections?.races['2022']?.house?.total).toBe(sum);
      expect(d.elections?.races['2013']?.house?.total ?? 0).toBeGreaterThan(0);
    }
    const fifth = province.districts.find((d) => d.name === '5th District')!;
    expect(ranked(fifth.elections?.races['2022']?.house)[0].votes).toBeGreaterThan(0);
  });

  it('Bacolod does not vote for governor', () => {
    expect(lgu('bacolod').elections?.races['2025']?.governor).toBeUndefined();
    expect(lgu('hinigaran').elections?.races['2025']?.governor?.total ?? 0).toBeGreaterThan(0);
  });

  it('local races roll up as counts: margins, uncontested races and offices won', () => {
    for (const d of province.districts) {
      const t = d.elections!.local['2025']!.mayor!;
      const kids = d.children.map((u) => u.elections!.local['2025']!.mayor!);
      expect(t.votes).toBe(kids.reduce((a, k) => a + k.votes, 0));
      expect(t.margin).toBe(kids.reduce((a, k) => a + k.margin, 0));
      expect(t.races).toBe(d.children.length);
      expect(Object.values(t.partyWins).reduce((a, v) => a + v, 0)).toBe(d.children.length);
    }
    const p = province.province.elections!.local['2025']!.mayor!;
    expect(p.races).toBe(32);
    expect(p.uncontested).toBe(7); // Cadiz, Ilog, Pontevedra, Sagay, San Carlos, Toboso, Victorias
    const bac = lgu('bacolod').elections!.local['2025']!.mayor!;
    expect(bac.partyWins).toEqual({ NPC: 1 });
    expect(bac.margin).toBe(157150 - 143307);
  });

  it('utility areas and barangays carry no elections; sums of nothing are null', () => {
    expect(province.utilities.every((u) => !u.elections)).toBe(true);
    expect(lgu('hinigaran').children.every((b) => !b.elections)).toBe(true);
    expect(sumElections([null, undefined])).toBeNull();
    expect(lguElectionFacts(undefined)).toBeNull();
  });

  it('registers candidate and party indicators, only at LGU and district level', () => {
    const elections = INDICATORS.filter((i) => (i.lens === 'elections' || i.lens === 'national-vote') && i.native === 'lgu');
    expect(elections.length).toBeGreaterThan(20);
    for (const i of elections) {
      expect(i.levels).not.toContain('barangay');
      expect(i.levels).not.toContain('utility');
      expect(i.native).toBe('lgu');
    }
    const ids = lensIndicators('national-vote', 'lgu').map((i) => i.id);
    expect(ids.some((id) => id.startsWith('vote-2022-president-'))).toBe(true);
    expect(lensIndicators('elections', 'lgu').map((i) => i.id)).toContain('mayor-party-2025-npc');
    expect(lensIndicators('elections', 'utility')).toHaveLength(0);
  });

  it('ranks districts on votes cast; a barangay sees its LGU\'s figure', () => {
    const votes = INDICATOR_BY_ID.get('votes-cast')!;
    const d = province.districts[0];
    expect(rankIndicator(votes, d, province.districts)?.of).toBe(7);
    const margin = INDICATOR_BY_ID.get('mayor-margin')!;
    const t = d.elections!.local['2025']!.mayor!;
    expect(margin.get(d)).toBeCloseTo((100 * t.margin) / t.votes, 9);
    const b = lgu('hinigaran').children[0];
    const ctx = contextFor(province, votes, b)!;
    expect(ctx.unit.lgu).toBe('hinigaran');
    expect(ctx.value).toBe(lgu('hinigaran').elections!.local['2025']!.mayor!.votes);
  });

  it('the Elections report builds in every view at province, LGU and barangay scope', () => {
    const b = lgu('hinigaran').children[0];
    for (const scope of [{ level: 'province' as const }, { level: 'lgu' as const, lgu: 'hinigaran' }, { level: 'barangay' as const, lgu: 'hinigaran', barangay: b.name }]) {
      const data = resolveScope(province, scope);
      for (const v of ELECTION_VIEWS) {
        const out = electionsReport(data, v.id);
        expect(out.sections.length, `${v.id} @ ${scope.level}`).toBeGreaterThan(0);
        expect(reportToCsv(out)).toContain(out.title);
      }
    }
    const local = electionsReport(resolveScope(province, { level: 'province' }), 'local');
    expect(local.sections[0].table!.rows).toHaveLength(32);
    expect(local.sections[0].table!.rows.find((r) => r[0] === 'Bacolod City')![1]).toBe('Greg Gasataya');
    const brgy = electionsReport(resolveScope(province, { level: 'barangay', lgu: 'hinigaran', barangay: b.name }), 'local');
    expect(brgy.subtitle).toContain('not');
    const parties = electionsReport(resolveScope(province, { level: 'province' }), 'parties');
    const won = parties.sections[0].table!.rows.reduce((a, r) => a + Number(r[r.length - 1]), 0);
    expect(won).toBe(32);
  });

  it('party map: the leading party per LGU, fixed colours, a legend that counts every LGU', () => {
    const f = file!;
    const m = partyMap(f, '2025', 'mayor');
    expect(m.size).toBe(32);
    expect(m.get('bacolod')).toBe('NPC');
    expect(partyMap(f, '2025', 'governor').has('bacolod')).toBe(false);
    for (const race of PARTY_MAP_RACES) expect(raceYears(f, race).length, race).toBeGreaterThan(0);
    expect(raceYears(f, 'president')).toEqual(['2010', '2016', '2022']);
    // Multi-seat: the party with the most votes summed over its candidates.
    const council = f.lgus.hinigaran['2025'].councilor!;
    const pv = partyVotes(council);
    expect(pv.reduce((a, p) => a + p.votes, 0)).toBe(council.total);
    expect(leadingParty(council)).toBe(pv[0].party);
    // Legend rows (minus "not counted") add up to the LGUs with the race.
    const rows = getPartyMapLegend(partyChoice('2025', 'mayor'), f, 'dark');
    const n = rows.slice(0, -1).reduce((a, r) => a + Number(/\((\d+) LGU/.exec(r.label)![1]), 0);
    expect(n).toBe(32);
  });
});

describe.skipIf(!file)('local alliances', () => {
  it('counts UNEGA tickets as UNEGA: 11 mayors in 2013, of whom 6 ran on a national ticket', () => {
    const f = file!;
    const m = allianceMap(f, '2013', 'mayor');
    expect([...m.values()].filter((a) => a === 'UNEGA')).toHaveLength(11);
    expect([...partyMap(f, '2013', 'mayor').values()].filter((p) => p === 'UNEGA')).toHaveLength(5);
    expect([...allianceMap(f, '2025', 'mayor').values()].filter((a) => a !== NO_ALLIANCE)).toHaveLength(2);
    expect([...allianceMap(f, '2010', 'governor').values()].filter((a) => a === 'ATUN').length).toBeGreaterThan(0);
  });
  it('tags Love Negros from the curated list: the governor in every voting LGU, Ferrer in the 4th District', () => {
    const f = file!;
    const gov = allianceMap(f, '2025', 'governor');
    expect([...gov.values()].filter((a) => a === 'LOVE NEGROS')).toHaveLength(31);
    expect(allianceMap(f, '2025', 'house').get('bago')).toBe('LOVE NEGROS');
    expect(allianceMap(f, '2022', 'governor').get('hinigaran')).toBe(NO_ALLIANCE); // 2025 only
  });

  it('reads the alliance from a ticket or a local party alone', () => {
    const L = ['ATUN', 'UNEGA'];
    expect(allianceOf(['A', 'LP', 'UNEGA', 1], L)).toBe('UNEGA');
    expect(allianceOf(['A', 'UNEGA', null, 1], L)).toBe('UNEGA');
    expect(allianceOf(['A', 'NPC', null, 1], L)).toBeNull();
    expect(parsePartyChoice('alliance:2013:mayor')).toEqual({ year: '2013', race: 'mayor', mode: 'alliance', level: 'lgu' });
    expect(isElectionChoice('alliance:2013:mayor')).toBe(true);
  });
});

describe('party colours and the election lock', () => {
  it('a party keeps one colour; unlisted parties share "Other"', () => {
    expect(partyColor('NPC')).not.toBe(partyColor('NUP'));
    expect(partyColor('ATUN')).toBe(partyColor('PDDS'));
    expect(partyBucket('ATUN')).toBe('Other');
    expect(partyColor('IND')).not.toBe(partyColor('ATUN'));
  });

  it('parses party choices and knows which lens-map choices lock the map to LGUs', () => {
    expect(parsePartyChoice('party:2022:house')).toEqual({ year: '2022', race: 'house', mode: 'party', level: 'lgu' });
    expect(parsePartyChoice('party:2022:party-list')).toBeNull();
    expect(parsePartyChoice('poverty')).toBeNull();
    expect(isElectionChoice('party:2025:mayor')).toBe(true);
    expect(isElectionChoice('votes-cast@district')).toBe(true);
    expect(isElectionChoice('vote-2022-president-x')).toBe(true);
    expect(isElectionChoice('poverty@barangay')).toBe(false);
  });
});

describe.skipIf(!file || !brgy)('2025 by barangay (precinct returns)', () => {
  it('barangay facts add up to LGUs, districts and the province; mayor votes equal the canvass', () => {
    for (const u of province.lgus) {
      const kids = u.children.map((c) => c.vote25).filter(Boolean);
      expect(kids.length, u.lgu!).toBe(u.children.length);
      expect(u.vote25!.mayorVotes, u.lgu!).toBe(file!.lgus[u.lgu!]['2025'].mayor!.total);
      expect(u.vote25!.voted).toBe(kids.reduce((a, k) => a + k!.voted, 0));
    }
    expect(province.province.vote25!.barangays).toBe(662);
    expect(province.districts.reduce((a, d) => a + d.vote25!.barangays, 0)).toBe(662);
    expect(province.utilities.every((u) => !u.vote25)).toBe(true);
  });

  it('registers barangay-native turnout and winner-share indicators', () => {
    const t = INDICATOR_BY_ID.get('turnout-2025')!;
    expect(t.native).toBe('barangay');
    expect(t.levels).toEqual(expect.arrayContaining(['barangay', 'lgu', 'district']));
    expect(t.levels).not.toContain('utility');
    const w = INDICATOR_BY_ID.get('mayor-winner-share-2025')!;
    const bac = province.lgus.find((u) => u.lgu === 'bacolod')!;
    expect(w.get(bac)).toBeCloseTo((100 * 157150) / file!.lgus.bacolod['2025'].mayor!.total, 6);
  });

  it('parses barangay choices (2025 and barangay races only) and locks the map to that level', () => {
    expect(parsePartyChoice('share:2025:mayor@barangay')).toEqual({ year: '2025', race: 'mayor', mode: 'share', level: 'barangay' });
    expect(parsePartyChoice('party:2022:mayor@barangay')!.level).toBe('lgu');
    expect(parsePartyChoice('party:2025:senator@barangay')!.level).toBe('lgu');
    expect(parsePartyChoice('share:2025:councilor')!.mode).toBe('party');
    expect(electionLockLevel('party:2025:mayor@barangay')).toBe('barangay');
    expect(electionLockLevel('turnout-2025@barangay')).toBe('barangay');
    expect(electionLockLevel('turnout-2025@lgu')).toBe('barangay'); // the barangay lens is always drawn by barangay
    expect(INDICATOR_BY_ID.get('turnout-2025')!.lens).toBe('elections-barangay');
    expect(lensIndicators('elections-barangay', 'barangay').map((i) => i.id)).toEqual(expect.arrayContaining(['turnout-2025', 'mayor-winner-share-2025', 'registered-2025']));
    expect(electionLockLevel('votes-cast')).toBe('lgu');
    expect(electionLockLevel('poverty@barangay')).toBeNull();
    expect(partyChoice('2025', 'mayor', 'share', 'barangay')).toBe('share:2025:mayor@barangay');
  });

  it('party map by barangay: every barangay has a leader; legend counts 662; shares are percents', () => {
    const d = partyMapData('party:2025:mayor@barangay', file, brgy)!;
    expect(d.values.size).toBe(662);
    const rows = partyMapLegendRows(d, ['a', 'b', 'c', 'd', 'e'], 'none');
    expect(rows.reduce((a, [l]) => a + Number(/\((\d+) barangay/.exec(l)![1]), 0)).toBe(662);
    const s = partyMapData('share:2025:mayor@barangay', file, brgy)!;
    for (const v of s.values.values()) expect(v as number).toBeGreaterThanOrEqual(0);
    expect(s.breaks).toHaveLength(4);
    // Bacolod's winner share in each barangay is his votes there over the barangay's mayor votes.
    const b = Object.entries(brgy!.barangays).find(([k]) => k.startsWith('bacolod/'))![1];
    expect(brgyWinnerShare(b.r.mayor)).toBeCloseTo((100 * b.r.mayor!.w![3]) / b.r.mayor!.t, 9);
    expect(winnerShareMap(file!, '2025', 'mayor').get('bacolod')).toBeCloseTo((100 * 157150) / file!.lgus.bacolod['2025'].mayor!.total, 6);
  });

  it('the report shows a barangay its own 2025 results and an LGU its barangays', () => {
    const h = province.lgus.find((u) => u.lgu === 'hinigaran')!;
    const b = h.children[0];
    const out = electionsReport(resolveScope(province, { level: 'barangay', lgu: 'hinigaran', barangay: b.name }), 'local');
    expect(out.sections[0].heading).toBe(`2025 in ${b.name}`);
    expect(out.sections[0].table!.rows.length).toBeGreaterThan(3);
    const lgu = electionsReport(resolveScope(province, { level: 'lgu', lgu: 'hinigaran' }), 'local');
    expect(lgu.sections[0].table!.rows).toHaveLength(h.children.length);
    expect(reportToCsv(lgu)).toContain('Turnout');
  });
});

describe.skipIf(!file)('councils and the provincial board', () => {
  it('seat counts come from the 2025 canvass: 8 per municipality, 10 per component city, 12 for Bacolod, 2 per board district', () => {
    const seats = file!.seats!;
    expect(seats.councils.hinigaran).toEqual({ seats: 8, body: 'Sangguniang Bayan' });
    expect(seats.councils.bacolod.seats).toBe(12);
    expect(seats.councils.bago).toEqual({ seats: 10, body: 'Sangguniang Panlungsod' });
    expect(Object.values(seats.board).reduce((a, v) => a + v, 0)).toBe(12);
  });

  it('council winners are the top N by votes; the board takes two per district', () => {
    const w = councilWinners(file!, 'hinigaran', '2025')!;
    expect(w).toHaveLength(8);
    const all = file!.lgus.hinigaran['2025'].councilor!.c;
    expect(w.map((x) => x.candidate[0])).toEqual(all.slice(0, 8).map((c) => c[0]));
    expect(councilYears(file!, 'hinigaran')).toEqual(expect.arrayContaining(['2013', '2016', '2019', '2022', '2025']));
    const b = boardWinners(file!, '2025')!;
    expect(b.winners).toHaveLength(12);
    expect(b.missing).toEqual([]);
    expect(boardYears(file!)).toEqual(expect.arrayContaining(['2013', '2016', '2019', '2022', '2025']));
    expect(boardWinners(file!, '2013')!.winners).toHaveLength(12); // from the district totals
  });

  it('lays out a hemicycle with one dot per seat, left to right', () => {
    for (const n of [8, 10, 12, 30]) {
      const { dots, r } = hemicyclePositions(n);
      expect(dots).toHaveLength(n);
      expect(r).toBeGreaterThan(0);
      for (let i = 1; i < dots.length; i++) expect(dots[i].angle).toBeLessThanOrEqual(dots[i - 1].angle + 1e-9);
    }
  });
});

