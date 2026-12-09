/**
 * Bacolod City's proposed 2028 Schedule of Market Values for one barangay: street rows with their 2017 value, the
 * proposed 2028 value, the change, and the BIR zonal value on the same street; residential subdivisions; CSV.
 * Hidden for LGUs that have no SMV file.
 */
import { Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DATA_BASE } from '../../utils/appBase';
import { loadBirZonal, type BirZonalFile } from '../../utils/birZonal';
import { SMV_CAVEAT, compareWithBir, landValueBandColor, loadSmv, median, smvRowsFor, smvStreetsToCsv, smvSubdivisionsFor, type SmvFile, type SmvStreetLine } from '../../utils/smv';
import { DetailSection, StatTile } from './charts';

const peso = (v: number | null | undefined) => (v == null ? '–' : `₱${Math.round(v).toLocaleString('en-PH')}`);
const pct = (v: number | null) => (v === null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(0)}%`);
/** Rows shown before "Show all". */
const FIRST_ROWS = 12;

type SortKey = 'value' | 'change' | 'street';

export interface SmvPanelProps {
  name: string;
  place: string;
}

/** SMV vs BIR on the same street: "+18% vs BIR" (teal above, rose below). */
function VsBir({ smv, bir }: { smv: number | null; bir: number | null }) {
  if (!smv || !bir) return null;
  const d = (smv / bir - 1) * 100;
  return <span className={`smv-vs ${d >= 0 ? 'up' : 'down'}`}>{`${d >= 0 ? '+' : ''}${d.toFixed(0)}% vs BIR`}</span>;
}

/** 2017 → 2028 as two stacked bars against the barangay's highest row. */
function ChangeBar({ v17, v28, max }: { v17: number | null; v28: number | null; max: number }) {
  if (!v28 || !max) return null;
  return (
    <span className="smv-bar" aria-hidden="true">
      {v17 ? <i className="old" style={{ width: `${(v17 / max) * 100}%` }} /> : null}
      <i className="new" style={{ width: `${(v28 / max) * 100}%` }} />
    </span>
  );
}

export function SmvPanel({ name, place }: SmvPanelProps) {
  const [smv, setSmv] = useState<SmvFile | null | undefined>(undefined);
  const [bir, setBir] = useState<BirZonalFile | null>(null);
  const [sort, setSort] = useState<SortKey>('value');
  const [showAll, setShowAll] = useState(false);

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
  useEffect(() => setShowAll(false), [name]);

  const rows = useMemo(() => (smv ? compareWithBir(smvRowsFor(smv, name), bir?.barangays[name]) : []), [smv, bir, name]);
  const sorted = useMemo(() => {
    const out = [...rows];
    const by: Record<SortKey, (a: SmvStreetLine, b: SmvStreetLine) => number> = {
      value: (a, b) => (b.smv2028 ?? 0) - (a.smv2028 ?? 0) || a.street.localeCompare(b.street),
      change: (a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity),
      street: (a, b) => a.street.localeCompare(b.street) || a.from_to.localeCompare(b.from_to),
    };
    return out.sort(by[sort]);
  }, [rows, sort]);
  const subs = useMemo(() => (smv ? [...smvSubdivisionsFor(smv, name)].sort((a, b) => (b.smv2028 ?? 0) - (a.smv2028 ?? 0)) : []), [smv, name]);

  if (!smv) return null; // loading, or an LGU without the schedule
  if (rows.length === 0 && subs.length === 0) {
    return (
      <DetailSection title="Proposed 2028 SMV">
        <p className="insp-chart-note">The proposed schedule lists no street rows or subdivisions for {name}. Buildings here take the city medians.</p>
      </DetailSection>
    );
  }

  const v28 = rows.map((r) => r.smv2028).filter((v): v is number => !!v);
  const changes = rows.map((r) => r.changePct).filter((v): v is number => v !== null);
  const birCom = (bir?.barangays[name] ?? []).filter((e) => e.group === 'commercial').map((e) => e.value);
  const smvMed = median(v28);
  const birMed = median(birCom);
  const subMed = median(subs.map((s) => s.smv2028).filter((v): v is number => !!v));
  const max = Math.max(1, ...rows.map((r) => Math.max(r.smv2028 ?? 0, r.smv2017 ?? 0)));
  const shown = showAll ? sorted : sorted.slice(0, FIRST_ROWS);

  const download = () => {
    const url = URL.createObjectURL(new Blob([smvStreetsToCsv(rows)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `smv-2028-${place}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DetailSection title="Market values, proposed 2028 SMV">
      <div className="smv-banner">
        <span className="smv-badge">Proposed</span>
        <span>{SMV_CAVEAT}</span>
      </div>
      <div className="insp-tiles">
        {rows.length > 0 && (
          <StatTile label="Street rows, median" value={`${peso(smvMed)}/m²`} sub={`${rows.length} row${rows.length === 1 ? '' : 's'} · ${pct(median(changes))} since 2017`} />
        )}
        {smvMed !== null && birMed !== null && (
          <StatTile
            label="SMV vs BIR commercial"
            value={`${(smvMed / birMed).toFixed(2)}×`}
            sub={`BIR median ${peso(birMed)}/m²`}
            title="Median of the SMV street rows over the median of the BIR commercial rows in this barangay. The schedules list different streets: a guide, not a like-for-like comparison."
          />
        )}
        {subs.length > 0 && <StatTile label="Subdivisions, median" value={`${peso(subMed)}/m²`} sub={`${subs.length} listed · prices houses here`} />}
      </div>
      {rows.length > 0 && (
        <>
          <div className="zv-controls">
            <span className="zv-check">Street rows, ₱ per m²</span>
            <div className="zv-sort" role="group" aria-label="Sort rows">
              {(['value', 'change', 'street'] as const).map((k) => (
                <button key={k} type="button" className={`btn ${sort === k ? 'active' : ''}`} aria-pressed={sort === k} onClick={() => setSort(k)}>
                  {k === 'value' ? 'Value' : k === 'change' ? 'Change' : 'Street'}
                </button>
              ))}
            </div>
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
              {shown.map((r, i) => (
                <tr key={`${r.street}|${r.from_to}|${i}`}>
                  <td>
                    <span className="zv-dot" style={{ background: landValueBandColor(r.smv2028 ?? 0) }} aria-hidden="true" />
                    {r.street}
                    {r.from_to && <div className="zv-vicinity">{r.from_to}</div>}
                    <ChangeBar v17={r.smv2017} v28={r.smv2028} max={max} />
                  </td>
                  <td>{r.subclass}</td>
                  <td className="zv-value">{peso(r.smv2017)}</td>
                  <td className="zv-value">
                    <b>{peso(r.smv2028)}</b>
                    {r.changePct !== null ? <div className="zv-vicinity">{pct(r.changePct)}</div> : <div className="zv-vicinity">new row</div>}
                  </td>
                  <td className="zv-value">
                    {peso(r.birCommercial)}
                    <div>
                      <VsBir smv={r.smv2028} bir={r.birCommercial} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sorted.length > FIRST_ROWS && (
            <button type="button" className="btn smv-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${sorted.length} rows`}
            </button>
          )}
          <p className="insp-chart-note">
            Dots use the map's land-value bands. BIR com. is the BIR commercial zonal value on a street with the same name in this barangay
            (median if several rows); a dash means no match, not zero. The two schedules list different stretches, so compare levels, not rows.
          </p>
        </>
      )}
      {subs.length > 0 && (
        <>
          <h4 className="section-label">Residential subdivisions, ₱ per m²</h4>
          <table className="kv-table insp-table zv-table smv-table">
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
                  <td>
                    <span className="zv-dot" style={{ background: landValueBandColor(s.smv2028 ?? 0) }} aria-hidden="true" />
                    {s.name}
                  </td>
                  <td className="zv-value">{peso(s.smv2017)}</td>
                  <td className="zv-value">
                    <b>{peso(s.smv2028)}</b>
                    {s.smv2017 && s.smv2028 ? <div className="zv-vicinity">{pct((s.smv2028 / s.smv2017 - 1) * 100)}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="insp-chart-note">Houses in this barangay are priced at the median of these subdivisions when the building value uses the SMV.</p>
        </>
      )}
    </DetailSection>
  );
}
