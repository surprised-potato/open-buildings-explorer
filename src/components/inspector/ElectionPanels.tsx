/**
 * Election results in the inspectors. Votes are counted per city or municipality (_region/elections.json), so the
 * LGU inspector shows them in full and smaller units show their LGU's results, never a split of them.
 */
import { useEffect, useState } from 'react';
import { DISTRICTS } from '../../indicators/groupings';
import {
  displayName,
  loadElections,
  localHistory,
  partyText,
  sumRace,
  type ElectionsFile,
  type LocalResult,
} from '../../reports/elections';
import { DATA_BASE } from '../../utils/appBase';
import { DetailSection, KvTable } from './charts';

const n0 = (v: number) => Math.round(v).toLocaleString('en-PH');
const p1 = (v: number) => `${v.toFixed(1)}%`;

export function useElections(): ElectionsFile | null {
  const [f, setF] = useState<ElectionsFile | null>(null);
  useEffect(() => {
    let live = true;
    void loadElections(DATA_BASE).then((x) => live && setF(x));
    return () => {
      live = false;
    };
  }, []);
  return f;
}

const winnerRow = (r: LocalResult) => [
  r.year,
  `${displayName(r.winner[0])} (${partyText(r.winner)})`,
  p1(r.share),
  r.runnerUp ? `${r.margin.toFixed(1)} pts` : 'uncontested',
  n0(r.total),
];

/** LGU inspector, Details: mayors and vice mayors by year, the district's House race, the LGU's national results. */
export function LguElectionDetails({ slug, name }: { slug: string; name: string }) {
  const f = useElections();
  if (!f || !f.lgus[slug]) return null;
  const mayors = localHistory(f, slug, 'mayor');
  const vices = localHistory(f, slug, 'vice-mayor');
  const district = DISTRICTS.find((g) => g.lgus.includes(slug));
  const latestHouseYear = ['2025', '2022'].find((y) => f.lgus[slug]?.[y]?.house);
  const house = district && latestHouseYear ? sumRace(f, district.lgus, latestHouseYear, 'house') : null;
  const pres = f.lgus[slug]?.['2022']?.president;
  return (
    <DetailSection title="Elections (COMELEC via OpenHalalan)">
      {mayors.length > 0 && (
        <>
          <KvTable columns={['Mayor', 'Winner', 'Share', 'Margin', 'Votes']} rows={mayors.slice().reverse().map(winnerRow)} />
          <p className="insp-chart-note">
            Mayor&apos;s party by election: {mayors.map((r) => `${r.year} ${r.winner[1] === 'IND' ? 'Independent' : r.winner[1]}`).join(' → ')}.
          </p>
        </>
      )}
      {vices.length > 0 && <KvTable columns={['Vice mayor', 'Winner', 'Share', 'Margin', 'Votes']} rows={vices.slice().reverse().map(winnerRow)} />}
      {house && district && (
        <KvTable
          columns={[`House ${latestHouseYear}, ${district.name}`, 'Votes', 'Share']}
          rows={house.c.slice(0, 4).map((c) => [`${displayName(c[0])} (${partyText(c)})`, n0(c[3]), p1((100 * c[3]) / house.total)])}
        />
      )}
      {pres && (
        <KvTable
          columns={[`President 2022, votes in ${name}`, 'Votes', 'Share']}
          rows={pres.c.slice(0, 3).map((c) => [displayName(c[0]), n0(c[3]), p1((100 * c[3]) / pres.total)])}
        />
      )}
      <p className="insp-chart-note">
        Votes per city or municipality; ranks recomputed from the votes. The House race is summed over the
        district&apos;s LGUs. 2013 has local races only; 2010 lacks five LGUs. More in Reports › Elections.
      </p>
    </DetailSection>
  );
}

/** "Mayor elected 2025: …" for a building's or barangay's LGU, or null while loading. */
export function useLatestMayor(slug: string | null | undefined): string | null {
  const f = useElections();
  if (!f || !slug) return null;
  const h = localHistory(f, slug, 'mayor');
  const r = h[h.length - 1];
  return r ? `${displayName(r.winner[0])} (${partyText(r.winner)}), ${r.year}` : null;
}
