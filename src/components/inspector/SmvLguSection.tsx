/**
 * The whole proposed 2028 Schedule of Market Values for an LGU that has one (Bacolod City): sub-class values,
 * agricultural land, building base costs, add-ons, condominiums, cemeteries and the BANOCEH highway rows.
 * Each schedule is collapsed under its own heading.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DATA_BASE } from '../../utils/appBase';
import { SMV_CAVEAT, loadSmv, type SmvFile } from '../../utils/smv';
import { DetailSection, KvTable } from './charts';

const peso = (v: number | null | undefined) => (v === null || v === undefined ? 'not published' : `₱${Math.round(v).toLocaleString('en-PH')}`);
const money = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toLocaleString('en-PH', { maximumFractionDigits: 2 }));

function Schedule({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="smv-schedule">
      <summary>{title}</summary>
      {children}
    </details>
  );
}

export function SmvLguSection({ place }: { place: string }) {
  const [smv, setSmv] = useState<SmvFile | null>(null);
  const [type, setType] = useState('1');

  useEffect(() => {
    setSmv(null);
    let live = true;
    void loadSmv(DATA_BASE, place).then((f) => live && setSmv(f));
    return () => {
      live = false;
    };
  }, [place]);

  const types = useMemo(() => {
    const seen = new Map<string, string>();
    for (const b of smv?.buildings ?? []) if (!seen.has(b.type_code)) seen.set(b.type_code, b.type);
    return [...seen.entries()];
  }, [smv]);

  if (!smv) return null;
  const sc = smv.subclass;
  const accGroups = [...new Set(smv.accessories.map((a) => a.group))];
  const parks = [...new Set(smv.cemeteries.map((c) => c.park))];

  return (
    <DetailSection title="Schedule of Market Values 2028 (proposed)">
      <p className="insp-chart-note">
        {SMV_CAVEAT} From the city&apos;s General Revision 2028 proposal ({smv.meta.downloaded}).
      </p>
      <Schedule title="Sub-class values (₱ per m²)">
        <KvTable
          columns={['Commercial', '2028', '2017', 'Change']}
          rows={Object.entries(sc.commercial).map(([k, v]) => [k, peso(v.smv2028), v.smv2017 === null ? 'new' : peso(v.smv2017), v.change])}
        />
        <KvTable columns={['Residential sub-class', '2028']} rows={Object.entries(sc.residential).map(([k, v]) => [k, peso(v)])} />
        <KvTable columns={['Industrial sub-class', '2028']} rows={Object.entries(sc.industrial).map(([k, v]) => [k, peso(v)])} />
        <p className="insp-chart-note">{smv.meta.not_published.join(' ')}</p>
      </Schedule>
      <Schedule title="Agricultural land">
        <KvTable
          columns={['Land type', 'Class', '2017', '2028']}
          rows={smv.agri.map((a) => [a.note ? `${a.class} (${a.note})` : a.class, a.subclass, peso(a.smv2017), peso(a.smv2028)])}
        />
        <p className="insp-chart-note">{smv.meta.agri_unit}.</p>
      </Schedule>
      <Schedule title="Building base construction cost (₱ per m²)">
        <label className="zv-check">
          Building type{' '}
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {types.map(([code, label]) => (
              <option key={code} value={code}>
                {code}: {label}
              </option>
            ))}
          </select>
        </label>
        <KvTable
          columns={['Sub-class', 'Cost']}
          rows={smv.buildings.filter((b) => b.type_code === type).map((b) => [b.subclass, peso(b.cost_per_m2)])}
        />
      </Schedule>
      <Schedule title="Add-ons and deductions to building cost">
        {accGroups.map((g) => (
          <KvTable
            key={g}
            columns={[g, 'Value']}
            rows={smv.accessories.filter((a) => a.group === g).map((a) => [`${a.code ? `${a.code}. ` : ''}${a.description}`, a.unit.startsWith('percent') ? `${a.value}%` : `₱${money(a.value)} ${a.unit}`])}
          />
        ))}
      </Schedule>
      <Schedule title="Condominiums">
        <KvTable
          columns={['Project', 'Unit', 'm²', 'Price', '₱/m²']}
          rows={smv.condos.map((c) => [[c.project || c.developer, c.project ? c.developer : ''].filter(Boolean).join(' · '), c.unit, String(c.floor_area_m2), c.selling_price === null ? '–' : peso(c.selling_price), peso(c.smv_per_m2)])}
        />
        <p className="insp-chart-note">
          Megaworld&apos;s rows have no selling price; the source prints their per-m² column one row too low, so each unit&apos;s own value is shown.
        </p>
      </Schedule>
      <Schedule title="Memorial parks (₱ per m²)">
        {parks.map((p) => (
          <KvTable
            key={p}
            columns={[p, '2017', '2028']}
            rows={smv.cemeteries.filter((c) => c.park === p).map((c) => [[c.category, c.item, c.size].filter(Boolean).join(' · ') || '–', peso(c.smv2017), peso(c.smv2028)])}
          />
        ))}
      </Schedule>
      <Schedule title="BANOCEH (economic highway) rows">
        <KvTable
          columns={['Barangay', 'Stretch', 'Class', '2028']}
          rows={smv.banoceh.map((b) => [b.barangay, b.from_to, b.subclass, peso(b.smv2028)])}
        />
      </Schedule>
    </DetailSection>
  );
}
