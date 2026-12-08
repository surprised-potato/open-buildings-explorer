/**
 * BIR zonal values for one barangay: average / median / entry count, a one-line summary, and the schedule's street
 * table (residential-only filter, CSV download). Shown in the barangay inspector's Details tab.
 */
import { Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DATA_BASE } from '../../utils/appBase';
import { entriesToCsv, loadBirZonal, summarizeEntries, zonalDotColor, type BirZonalFile } from '../../utils/birZonal';
import type { PlaceMeta } from '../../utils/place';
import { DetailSection, StatTile } from './charts';
import { formatPhpFull } from './format';

const CODE_LABEL: Record<string, string> = {
  RR: 'Residential regular (RR)',
  RC: 'Residential condominium (RC)',
  CR: 'Commercial regular (CR)',
  CC: 'Commercial condominium (CC)',
  I: 'Industrial (I)',
  GP: 'Government / public (GP)',
};

const peso = (v: number | null) => (v === null ? '–' : `₱${Math.round(v).toLocaleString('en-PH')}`);

export interface BirZonalPanelProps {
  name: string;
  place: string;
  /** place.json of the LGU, for the breadcrumb. */
  meta?: PlaceMeta | null;
}

export function BirZonalPanel({ name, place, meta }: BirZonalPanelProps) {
  const [file, setFile] = useState<BirZonalFile | null | undefined>(undefined);
  const [residentialOnly, setResidentialOnly] = useState(false);
  const [sort, setSort] = useState<'street' | 'value'>('street');

  useEffect(() => {
    setFile(undefined);
    let live = true;
    void loadBirZonal(DATA_BASE, place).then((f) => live && setFile(f));
    return () => {
      live = false;
    };
  }, [place]);

  const all = file?.barangays[name];
  const shown = useMemo(() => {
    const rows = (all ?? []).filter((r) => !residentialOnly || r.group === 'residential');
    return [...rows].sort((a, b) =>
      sort === 'value' ? b.value - a.value || a.street.localeCompare(b.street) : a.street.localeCompare(b.street) || b.value - a.value
    );
  }, [all, residentialOnly, sort]);

  if (file === undefined) return <p className="insp-chart-note">Loading BIR zonal values…</p>;
  if (!file || !all || all.length === 0) {
    return (
      <DetailSection title="BIR zonal values">
        <p className="insp-chart-note">The BIR schedule has no entries for {name}.</p>
      </DetailSection>
    );
  }

  const sum = summarizeEntries(all);
  const res = summarizeEntries(all, true);
  const year = file.effectivity ? file.effectivity.slice(0, 4) : null;
  const lgu = meta ? `${meta.kind === 'city' ? 'City' : 'Municipality'} of ${meta.name}` : place;
  const downloadCsv = () => {
    const url = URL.createObjectURL(new Blob([entriesToCsv(shown)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `bir-zonal-${place}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DetailSection title="BIR zonal values">
      <nav className="zv-crumbs" aria-label="Location">
        <span>Philippines</span>
        {meta?.province && <span>{meta.province}</span>}
        <span>{lgu}</span>
      </nav>
      <div className="zv-kicker">Barangay</div>
      <div className="zv-name">{name}</div>
      <div className="insp-tiles">
        <StatTile label="Average / m²" value={peso(sum.mean)} title="Mean of the schedule's entries, not area-weighted." />
        <StatTile label="Median / m²" value={peso(sum.median)} />
        <StatTile label="Entries" value={String(sum.entries)} />
      </div>
      <p className="insp-chart-note">
        {res.entries > 0 ? (
          <>
            Residential zonal values from {peso(res.min)} to {peso(res.max)} per m².{' '}
            {res.topCode && <>Mostly {CODE_LABEL[res.topCode] ?? res.topCode} lots. </>}
          </>
        ) : (
          <>No residential entries. </>
        )}
        {year && <>Newest revision in force: {year}{file.department_order ? ` (${file.department_order})` : ''}. </>}
        Tax floors set by the BIR, not market prices or assessed values.
      </p>
      <p className="insp-chart-note">
        {sum.entries} entries in the BIR schedule for this barangay.{' '}
        {file.barangays[name]?.some((r) => r.mapped !== undefined) &&
          `${sum.mappedStreets} of its ${sum.streets} streets are drawn on the map from OpenStreetMap.`}
      </p>
      <div className="zv-controls">
        <label className="zv-check">
          <input type="checkbox" checked={residentialOnly} onChange={(e) => setResidentialOnly(e.target.checked)} /> Only residential entries
        </label>
        <div className="zv-sort" role="group" aria-label="Sort rows">
          <button type="button" className={`btn ${sort === 'street' ? 'active' : ''}`} aria-pressed={sort === 'street'} onClick={() => setSort('street')}>
            Street
          </button>
          <button type="button" className={`btn ${sort === 'value' ? 'active' : ''}`} aria-pressed={sort === 'value'} onClick={() => setSort('value')}>
            Value
          </button>
        </div>
        <button type="button" className="btn" onClick={downloadCsv}>
          <Download size={13} aria-hidden="true" /> CSV
        </button>
      </div>
      <table className="kv-table insp-table zv-table">
        <thead>
          <tr>
            <th scope="col">Street or area</th>
            <th scope="col">Class</th>
            <th scope="col">₱ / m²</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={`${r.street}|${r.vicinity}|${r.code}|${i}`}>
              <td>
                {r.street}
                {r.vicinity && <div className="zv-vicinity">{r.vicinity}</div>}
              </td>
              <td>{r.code}</td>
              <td className="zv-value">
                <span className="zv-dot" style={{ background: zonalDotColor(r.value) }} aria-hidden="true" />
                {formatPhpFull(r.value)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DetailSection>
  );
}
