/**
 * Bacolod City's proposed 2028 Schedule of Market Values for one barangay: street rows with their 2017 value, the
 * proposed 2028 value, the change, and the BIR zonal value on the same street; residential subdivisions; CSV.
 * Hidden for LGUs that have no SMV file.
 */
import { Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DATA_BASE } from '../../utils/appBase';
import { loadBirZonal, type BirZonalFile } from '../../utils/birZonal';
import { SMV_CAVEAT, compareWithBir, loadSmv, median, smvRowsFor, smvStreetsToCsv, smvSubdivisionsFor, type SmvFile } from '../../utils/smv';
import { DetailSection, StatTile } from './charts';
import { formatPhpFull } from './format';

const peso = (v: number | null) => (v === null ? '–' : `₱${Math.round(v).toLocaleString('en-PH')}`);
const pct = (v: number | null) => (v === null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(0)}%`);

export interface SmvPanelProps {
  name: string;
  place: string;
}

export function SmvPanel({ name, place }: SmvPanelProps) {
  const [smv, setSmv] = useState<SmvFile | null | undefined>(undefined);
  const [bir, setBir] = useState<BirZonalFile | null>(null);

  useEffect(() => {
    setSmv(undefined);
    setBir(null);
    let live = true;
    void loadSmv(DATA_BASE, place).then((f) => live && setSmv(f));
    void loadBirZonal(DATA_BASE, place).then((f) => live && setBir(f));
    return () => {
      live = false;
    };
  }, [place]);

  const rows = useMemo(() => (smv ? compareWithBir(smvRowsFor(smv, name), bir?.barangays[name]) : []), [smv, bir, name]);
  const subs = useMemo(() => (smv ? smvSubdivisionsFor(smv, name) : []), [smv, name]);

  if (!smv) return null; // loading, or an LGU without the schedule
  if (rows.length === 0 && subs.length === 0) {
    return (
      <DetailSection title="Proposed 2028 SMV">
        <p className="insp-chart-note">The proposed schedule lists no street rows or subdivisions for {name}.</p>
      </DetailSection>
    );
  }

  const v28 = rows.map((r) => r.smv2028).filter((v): v is number => !!v);
  const changes = rows.map((r) => r.changePct).filter((v): v is number => v !== null);
  const download = () => {
    const url = URL.createObjectURL(new Blob([smvStreetsToCsv(rows)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `smv-2028-${place}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DetailSection title="Proposed 2028 SMV (market values)">
      <p className="insp-chart-note">{SMV_CAVEAT}</p>
      {rows.length > 0 && (
        <div className="insp-tiles">
          <StatTile label="Street rows" value={String(rows.length)} />
          <StatTile label="Median 2028 / m²" value={peso(median(v28))} />
          <StatTile label="Median change since 2017" value={pct(median(changes))} title="Street rows that had a 2017 value; new rows are left out." />
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="zv-controls">
            <span className="zv-check">Street rows, ₱ per m²</span>
            <button type="button" className="btn" onClick={download}>
              <Download size={13} aria-hidden="true" /> CSV
            </button>
          </div>
          <table className="kv-table insp-table zv-table smv-table">
            <thead>
              <tr>
                <th scope="col">Street or stretch</th>
                <th scope="col">Class</th>
                <th scope="col">2017</th>
                <th scope="col">2028</th>
                <th scope="col">BIR com.</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.street}|${r.from_to}|${i}`}>
                  <td>
                    {r.street}
                    {r.from_to && <div className="zv-vicinity">{r.from_to}</div>}
                  </td>
                  <td>{r.subclass}</td>
                  <td className="zv-value">{peso(r.smv2017)}</td>
                  <td className="zv-value">
                    {formatPhpFull(r.smv2028 ?? 0)}
                    {r.changePct !== null && <div className="zv-vicinity">{pct(r.changePct)}</div>}
                  </td>
                  <td className="zv-value">{peso(r.birCommercial)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="insp-chart-note">
            BIR com. is the BIR commercial zonal value on a street with the same name in this barangay (median if several rows); a dash means no
            match, not zero. The two schedules list different stretches, so compare levels, not rows.
          </p>
        </>
      )}
      {subs.length > 0 && (
        <>
          <h4 className="section-label">Residential subdivisions, ₱ per m²</h4>
          <table className="kv-table insp-table zv-table">
            <thead>
              <tr>
                <th scope="col">Subdivision</th>
                <th scope="col">2017</th>
                <th scope="col">2028</th>
              </tr>
            </thead>
            <tbody>
              {subs.map((s, i) => (
                <tr key={`${s.name}|${i}`}>
                  <td>{s.name}</td>
                  <td className="zv-value">{peso(s.smv2017)}</td>
                  <td className="zv-value">{peso(s.smv2028)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </DetailSection>
  );
}
