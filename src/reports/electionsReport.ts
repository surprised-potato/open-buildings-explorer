/**
 * Reports › Elections. Results are counted per city or municipality (_region/elections.json): the province scope
 * compares LGUs and districts, an LGU shows its own races, and a barangay shows its LGU's. For 2025 the precinct
 * returns (_region/elections_2025_barangays.json) add each LGU's barangays and a barangay's own results. National races
 * here are this province's partial counts.
 */
import { DISTRICTS } from '../indicators/groupings';
import {
  ELECTION_YEARS,
  LATEST_YEAR,
  PRESIDENTIAL_YEARS,
  displayName,
  localHistory,
  partyText,
  ranked,
  sumRace,
  type Barangays2025File,
  type Brgy2025,
  type Candidate,
  type ElectionsFile,
  type RaceId,
  type RaceRecord,
  type Tally,
} from './elections';
import type { ReportChart } from './charts';
import type { ReportOutput, ReportSection } from './types';
import type { ReportUnit, ScopeData, ScopeLevel } from './units';

export const ELECTION_VIEWS = [
  { id: 'local', label: 'Local races' },
  { id: 'provincial', label: 'Provincial & Congress' },
  { id: 'national', label: 'National' },
  { id: 'parties', label: 'Parties' },
];

const n0 = (v: number) => Math.round(v).toLocaleString('en-PH');
const p1 = (v: number) => `${v.toFixed(1)}%`;
const pct = (a: number, b: number) => (b > 0 ? p1((100 * a) / b) : '–');
const party = (code: string) => (code === 'IND' ? 'Independent' : code || '–');

const CAVEATS = [
  'Source: COMELEC results compiled by OpenHalalan (github.com/RobertRLeung/OpenHalalan), votes per city or municipality. Ranks are recomputed from the votes.',
  'Before 2025 there are no precinct or barangay results: barangays show their city or municipality, and registered voters are not in the source.',
  '2025 by barangay: COMELEC election returns per clustered precinct (via github.com/klescosia/ph-elections2025), summed to barangays; registered voters and voters from each return\'s header. Barangay sums equal the canvass in every race.',
  'National races (president, vice president, senators, party-list) are this province\'s partial counts, not the national result.',
  '2013 has local races only, with House and board totals per district; 2010 has no results for Binalbagan, La Carlota, Pontevedra, Salvador Benedicto and Valladolid.',
  'Parties as filed; a ticket with the United Negros Alliance (UNEGA) counts under the national party. Councilor and board seats are not counted because the number of seats per LGU is not in the source.',
];

function candidateRows(rec: RaceRecord | null | undefined, top = 8): Array<Array<string | number>> {
  if (!rec || rec.total <= 0) return [];
  return rec.c.slice(0, top).map((c, i) => [i + 1, displayName(c[0]), partyText(c), n0(c[3]), pct(c[3], rec.total)]);
}

const tallyRec = (t: Tally | undefined): RaceRecord | null =>
  t && t.total > 0 ? { total: t.total, c: ranked(t).map((r) => [r.name, r.party, null, r.votes] as Candidate) } : null;

function winnerLine(rec: RaceRecord | null): string {
  if (!rec || !rec.c.length) return '–';
  const [w, r] = rec.c;
  return `${displayName(w[0])} (${party(w[1])}), ${pct(w[3], rec.total)}${r ? `, by ${((100 * (w[3] - r[3])) / rec.total).toFixed(1)} pts` : ', uncontested'}`;
}

// ---------------------------------------------------------------- province scope

function provinceLocal(f: ElectionsFile, data: ScopeData): ReportSection[] {
  const lgus = data.province.lgus;
  const t = data.province.province.elections?.local[LATEST_YEAR]?.mayor;
  const rows = lgus.map((u) => {
    const h = localHistory(f, u.lgu!, 'mayor');
    const r = h.find((x) => x.year === LATEST_YEAR);
    return r
      ? [u.name, displayName(r.winner[0]), partyText(r.winner), p1(r.share), r.runnerUp ? r.margin.toFixed(1) : 'uncontested', n0(r.total)]
      : [u.name, '–', '–', '–', '–', '–'];
  });
  const history = lgus.map((u) => {
    const h = localHistory(f, u.lgu!, 'mayor');
    return [u.name, ...ELECTION_YEARS.map((y) => party(h.find((x) => x.year === y)?.winner[1] ?? ''))];
  });
  return [
    {
      heading: `Mayors elected ${LATEST_YEAR}`,
      tiles: t
        ? [
            { label: 'Votes cast for mayor', value: n0(t.votes), sub: `${t.races} races` },
            { label: 'Uncontested races', value: String(t.uncontested), sub: `of ${t.races}` },
            { label: 'Average winning margin', value: `${((100 * t.margin) / Math.max(1, t.votes)).toFixed(1)} pts`, sub: 'summed margins ÷ summed votes' },
          ]
        : undefined,
      table: { columns: ['LGU', 'Mayor', 'Party', 'Share', 'Margin (pts)', 'Votes cast'], rows, rowIds: lgus.map((u) => u.lgu) },
    },
    {
      heading: "Mayor's party by election",
      table: { columns: ['LGU', ...ELECTION_YEARS], rows: history, rowIds: lgus.map((u) => u.lgu) },
      note: 'A dash where the source has no result (2010: five LGUs).',
    },
  ];
}

function provinceProvincial(data: ScopeData): ReportSection[] {
  const e = data.province.province.elections;
  const gov = (race: RaceId) =>
    ELECTION_YEARS.flatMap((y) => {
      const rec = tallyRec(e?.races[y]?.[race]);
      return rec ? [[y, winnerLine(rec), n0(rec.total)]] : [];
    }).reverse();
  const houseYears = ['2025', '2022', '2019', '2016'];
  const houseRows = data.province.districts.map((d) => [
    d.name,
    ...houseYears.map((y) => {
      const rec = tallyRec(d.elections?.races[y]?.house);
      return rec ? `${displayName(rec.c[0][0])} (${party(rec.c[0][1])}) ${pct(rec.c[0][3], rec.total)}` : '–';
    }),
  ]);
  const board = data.province.districts
    .filter((d) => d.elections?.races[LATEST_YEAR]?.['board-member'])
    .map((d) => {
      const r = ranked(d.elections!.races[LATEST_YEAR]!['board-member']);
      return [d.name, r.slice(0, 4).map((c) => `${displayName(c.name)} (${party(c.party)})`).join('; ')];
    });
  return [
    { heading: 'Governor (full result; Bacolod does not vote)', table: { columns: ['Year', 'Winner', 'Votes'], rows: gov('governor') } },
    { heading: 'Vice governor', table: { columns: ['Year', 'Winner', 'Votes'], rows: gov('vice-governor') } },
    {
      heading: 'House representatives by district (winner, party, share)',
      table: { columns: ['District', ...houseYears], rows: houseRows },
      note: 'Each district\'s race summed over its LGUs.',
    },
    {
      heading: `Provincial board, leading candidates ${LATEST_YEAR}`,
      table: { columns: ['District', 'Most votes'], rows: board },
      note: 'The number of seats per board district is not in the source, so winners are not marked.',
    },
  ];
}

function provinceNational(data: ScopeData): ReportSection[] {
  const e = data.province.province.elections;
  const out: ReportSection[] = [];
  for (const y of [...PRESIDENTIAL_YEARS].reverse()) {
    const pres = tallyRec(e?.races[y]?.president);
    if (!pres) continue;
    const top = pres.c.slice(0, 3).map((c) => c[0]);
    out.push({
      heading: `President ${y}: votes in ${data.province.name}`,
      table: { columns: ['#', 'Candidate', 'Party', 'Votes', 'Share'], rows: candidateRows(pres, 6) },
    });
    out.push({
      heading: `President ${y}: share by LGU`,
      table: {
        columns: ['LGU', ...top.map(displayName)],
        rows: data.province.lgus.map((u) => {
          const t = u.elections?.races[y]?.president;
          return [u.name, ...top.map((n) => (t ? pct(t.votes[n] ?? 0, t.total) : '–'))];
        }),
        rowIds: data.province.lgus.map((u) => u.lgu),
      },
    });
    const vp = tallyRec(e?.races[y]?.['vice-president']);
    if (vp) out.push({ heading: `Vice President ${y}`, table: { columns: ['#', 'Candidate', 'Party', 'Votes', 'Share'], rows: candidateRows(vp, 5) } });
  }
  for (const y of ['2025', '2022']) {
    const sen = tallyRec(e?.races[y]?.senator);
    if (sen) {
      out.push({
        heading: `Senators ${y}: the province's top 12`,
        table: { columns: ['#', 'Candidate', 'Party', 'Votes', 'Share of senator votes'], rows: candidateRows(sen, 12) },
        note: 'Each voter picks up to 12, so shares are of all senator votes.',
      });
    }
  }
  const pl = tallyRec(e?.races[LATEST_YEAR]?.['party-list']);
  if (pl) {
    out.push({
      heading: `Party-list ${LATEST_YEAR}: the province's top 10`,
      table: { columns: ['#', 'Group', 'Party', 'Votes', 'Share'], rows: candidateRows({ ...pl, c: pl.c.filter((c) => c[0] !== 'Others') }, 10) },
      note: 'Each LGU keeps its top 15 groups; the rest are summed as "Others", so groups outside every LGU\'s top 15 are undercounted.',
    });
  }
  return out;
}

function partiesSections(units: ReportUnit[], level: ScopeLevel | 'district', scopeName: string, e: ReportUnit['elections']): ReportSection[] {
  const years = ELECTION_YEARS.filter((y) => e?.local[y]?.mayor);
  const parties = [...new Set(years.flatMap((y) => Object.keys(e!.local[y]!.mayor!.partyWins)))].sort(
    (a, b) => (e!.local[LATEST_YEAR]?.mayor?.partyWins[b] ?? 0) - (e!.local[LATEST_YEAR]?.mayor?.partyWins[a] ?? 0) || a.localeCompare(b),
  );
  // At most 7 parties keep their own colour: those with the most mayoralties in their best year, so a party strong in
  // one election is not folded away; the rest are "Other". Then by most mayoralties overall.
  const wins = (p: string) => years.map((y) => e!.local[y]!.mayor!.partyWins[p] ?? 0);
  const best = (p: string) => Math.max(...wins(p));
  const total = (p: string) => wins(p).reduce((a, v) => a + v, 0);
  const shown = [...parties].sort((a, b) => best(b) - best(a) || total(b) - total(a)).slice(0, parties.length > 8 ? 7 : 8);
  const chart: ReportChart = {
    kind: 'stack',
    title: 'Mayoralties won by party',
    series: [...shown.map(party), ...(parties.length > shown.length ? ['Other'] : [])],
    rows: years.map((y) => {
      const w = e!.local[y]!.mayor!.partyWins;
      const own = shown.map((p) => w[p] ?? 0);
      const rest = Object.entries(w).filter(([p]) => !shown.includes(p)).reduce((acc, [, v]) => acc + v, 0);
      return { label: y, values: parties.length > shown.length ? [...own, rest] : own };
    }),
    normalize: false,
    note: 'Parties by colour in a fixed order, not party colours; the table below has every party.',
  };
  const sections: ReportSection[] = [
    {
      heading: `Mayoralties won by party, ${scopeName}`,
      charts: level === 'province' ? [chart] : undefined,
      table: {
        columns: ['Party', ...years],
        rows: parties.map((p) => [party(p), ...years.map((y) => e!.local[y]!.mayor!.partyWins[p] ?? 0)]),
      },
    },
    {
      heading: `Share of mayor votes by party, ${scopeName}`,
      table: {
        columns: ['Party', ...years],
        rows: parties.map((p) => [party(p), ...years.map((y) => pct(e!.local[y]!.mayor!.partyVotes[p] ?? 0, e!.local[y]!.mayor!.votes))]),
      },
    },
  ];
  const cy = years.filter((y) => e?.councilParty[y]);
  if (cy.length) {
    const latest = e!.councilParty[cy[cy.length - 1]];
    const tot = Object.values(latest).reduce((a, v) => a + v, 0);
    sections.push({
      heading: `Councilor votes by party, ${cy[cy.length - 1]}`,
      table: {
        columns: ['Party', 'Votes', 'Share'],
        rows: Object.entries(latest).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([p, v]) => [party(p), n0(v), pct(v, tot)]),
      },
      note: 'Voters choose several councilors, so these are votes, not voters.',
    });
  }
  if (level === 'province') {
    sections.push({
      heading: `Mayoralties won by party and district, ${LATEST_YEAR}`,
      table: {
        columns: ['District', ...parties],
        rows: units.map((d) => [d.name, ...parties.map((p) => d.elections?.local[LATEST_YEAR]?.mayor?.partyWins[p] ?? 0)]),
      },
    });
  }
  return sections;
}

// ---------------------------------------------------------------- LGU scope

function lguSections(f: ElectionsFile, slug: string, name: string, view: string): ReportSection[] {
  const ys = f.lgus[slug] ?? {};
  const years = Object.keys(ys).sort().reverse();
  const cols = ['#', 'Candidate', 'Party', 'Votes', 'Share'];
  if (view === 'local') {
    return years.flatMap((y) => [
      { heading: `Mayor ${y}`, table: { columns: cols, rows: candidateRows(ys[y].mayor) } },
      ...(ys[y]['vice-mayor'] ? [{ heading: `Vice mayor ${y}`, table: { columns: cols, rows: candidateRows(ys[y]['vice-mayor']) } }] : []),
      ...(y === years[0] && ys[y].councilor
        ? [{ heading: `Councilors ${y} (top 12)`, table: { columns: cols, rows: candidateRows(ys[y].councilor, 12) }, note: 'Shares are of all councilor votes.' }]
        : []),
    ]);
  }
  if (view === 'provincial') {
    const district = DISTRICTS.find((g) => g.lgus.includes(slug));
    return years.flatMap((y) => {
      const out: ReportSection[] = [];
      if (ys[y].governor) out.push({ heading: `Governor ${y}: votes in ${name}`, table: { columns: cols, rows: candidateRows(ys[y].governor, 5) } });
      const house = district ? sumRace(f, district.lgus, y, 'house') : null;
      if (house) {
        out.push({
          heading: `House ${y}: ${district!.name} (whole district)`,
          table: { columns: cols, rows: candidateRows(house, 5) },
          note: ys[y].house ? `In ${name}: ${winnerLine(ys[y].house!)}.` : undefined,
        });
      }
      return out;
    });
  }
  if (view === 'national') {
    return years.flatMap((y) =>
      (['president', 'vice-president', 'senator'] as RaceId[]).flatMap((race) =>
        ys[y][race]
          ? [{
              heading: `${race === 'president' ? 'President' : race === 'vice-president' ? 'Vice President' : 'Senators'} ${y}: votes in ${name}`,
              table: { columns: cols, rows: candidateRows(ys[y][race], race === 'senator' ? 12 : 5) },
            }]
          : [],
      ),
    );
  }
  return [];
}

// ---------------------------------------------------------------- 2025 by barangay

const BRGY_RACES: Array<[RaceId, string]> = [
  ['mayor', 'Mayor'], ['vice-mayor', 'Vice mayor'], ['governor', 'Governor'], ['vice-governor', 'Vice governor'], ['house', 'House'],
];
const turnoutOf = (b: Brgy2025) => (b.registered ? pct(b.voted ?? 0, b.registered) : '–');

function lguBarangays2025(bf: Barangays2025File, slug: string, name: string): ReportSection {
  const keys = Object.keys(bf.barangays).filter((k) => k.startsWith(`${slug}/`)).sort();
  const rows = keys.map((k) => {
    const b = bf.barangays[k];
    const m = b.r.mayor;
    return [
      k.slice(slug.length + 1),
      b.registered === null ? '–' : n0(b.registered),
      b.voted === null ? '–' : n0(b.voted),
      turnoutOf(b),
      m?.l ? `${displayName(m.l[0])} (${party(m.l[1])})` : '–',
      m?.w ? pct(m.w[3], m.t) : '–',
    ];
  });
  return {
    heading: `2025 by barangay, ${name}`,
    table: { columns: ['Barangay', 'Registered', 'Voted', 'Turnout', 'Mayor: led here', "Elected mayor's share"], rows, rowIds: keys },
    note: 'From the clustered precincts\' election returns. "Led here" can differ from the LGU winner.',
  };
}

function barangay2025(bf: Barangays2025File, key: string, name: string): ReportSection[] {
  const b = bf.barangays[key];
  if (!b) return [];
  const rows = BRGY_RACES.flatMap(([race, label]) => {
    const r = b.r[race];
    if (!r?.l) return [];
    return [[label, `${displayName(r.l[0])} (${party(r.l[1])})`, pct(r.l[3], r.t), r.w ? `${displayName(r.w[0])} (${party(r.w[1])})` : '–', r.w ? pct(r.w[3], r.t) : '–', n0(r.t)]];
  });
  return [
    {
      heading: `2025 in ${name}`,
      tiles: [
        { label: 'Turnout', value: turnoutOf(b), sub: b.registered ? `${n0(b.voted ?? 0)} of ${n0(b.registered)} registered` : 'not in the returns' },
        { label: 'Clustered precincts', value: String(b.precincts) },
      ],
      table: { columns: ['Race', 'Led here', 'Share', 'Race winner', "Winner's share here", 'Votes'], rows },
      note: 'Race winner: the LGU\'s for mayor and vice mayor, the district\'s for the House, the province\'s for governor.',
    },
  ];
}

// ---------------------------------------------------------------- entry

export function electionsReport(data: ScopeData, view: string | null): ReportOutput {
  const f = data.province.elections;
  const s = data.subject;
  const v = view ?? 'local';
  const label = ELECTION_VIEWS.find((x) => x.id === v)?.label ?? 'Elections';
  if (!f) {
    return { title: `Elections · ${s.name}`, subtitle: 'The election results file is not loaded.', sections: [], caveats: CAVEATS };
  }
  if (s.level === 'province') {
    const sections =
      v === 'provincial' ? provinceProvincial(data)
      : v === 'national' ? provinceNational(data)
      : v === 'parties' ? partiesSections(data.province.districts, 'province', data.province.name, s.elections)
      : provinceLocal(f, data);
    return { title: `Elections · ${label} · ${s.name}`, subtitle: `${data.province.lgus.length} cities and municipalities, 2010–2025.`, sections, caveats: CAVEATS };
  }
  const lgu = s.level === 'barangay' ? data.parent! : s;
  const slug = lgu.lgu!;
  const sections = v === 'parties' ? partiesSections([lgu], 'lgu', lgu.name, lgu.elections) : lguSections(f, slug, lgu.name, v);
  const bf = data.province.barangays2025;
  if (bf && v === 'local') {
    if (s.level === 'barangay') sections.unshift(...barangay2025(bf, `${slug}/${s.name}`, s.name));
    else sections.unshift(lguBarangays2025(bf, slug, lgu.name));
  }
  const mayorLine = localHistory(f, slug, 'mayor').map((r) => `${r.year} ${party(r.winner[1])}`).join(' → ');
  if (v === 'parties' && mayorLine) sections.unshift({ heading: "Mayor's party by election", facts: [[lgu.name, mayorLine]] });
  return {
    title: `Elections · ${label} · ${s.name}`,
    subtitle:
      s.level === 'barangay'
        ? bf && v === 'local'
          ? `2025 from ${s.name}'s precinct returns; earlier years are counted per city or municipality, not by barangay (${lgu.name}'s results).`
          : `Votes are counted per city or municipality: these are ${lgu.name}'s results, not ${s.name}'s.`
        : `Results counted in ${lgu.name}, 2010–2025.`,
    sections,
    caveats: CAVEATS,
  };
}
