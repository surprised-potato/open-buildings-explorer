/**
 * LGU (city / municipality) inspector: the whole local government's key numbers, with its barangays listed to
 * jump into, in Overview; the City snapshot report's tables and the LGU-wide household figures in Details.
 */
import { Check, ClipboardCopy, FileText, Maximize2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTwinStore } from '../../layers/registry';
import { citySnapshot } from '../../reports/lguReports';
import { lguContext } from '../../reports/topics';
import { reportToCsv } from '../../reports/export';
import { requestReport } from '../../reports/request';
import { barangayView, loadBarangayBundle, type BarangayBundle } from '../../utils/barangayData';
import { loadBuildingSocio, type LguSocio } from '../../utils/buildingSocio';
import { PLACE_SLUG } from '../../utils/place';
import { ChartCard, DetailSection, KvTable, StatTile, compact } from './charts';
import { formatPhp } from './format';
import { LguJobsDetails, LguJobsTiles } from './EmploymentPanels';
import { LguElectionDetails } from './ElectionPanels';
import { SmvLguSection } from './SmvLguSection';
import { DATA_BASE } from '../../utils/appBase';
import { POP_LABEL } from '../../utils/censusSource';

const n0 = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Math.round(v).toLocaleString('en-PH'));

export interface LguInspectorProps {
  mode: 'overview' | 'details';
  /** LGU slug. */
  place: string;
  onFitBounds?: (bbox: [number, number, number, number]) => void;
  /** Open one of this LGU's barangays in the barangay inspector. */
  onSelectBarangay?: (name: string) => void;
}

export function LguInspector({ mode, place, onFitBounds, onSelectBarangay }: LguInspectorProps) {
  const { populationSource, setActiveView, buildingPois } = useTwinStore();
  const [bundle, setBundle] = useState<BarangayBundle | null>(null);
  const [socio, setSocio] = useState<LguSocio | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setBundle(null);
    setSocio(null);
    let live = true;
    void loadBarangayBundle(DATA_BASE, place).then((b) => live && setBundle(b));
    void loadBuildingSocio(DATA_BASE, place).then((t) => live && t && setSocio(t.meta.lgu));
    return () => {
      live = false;
    };
  }, [place]);

  // LGU totals that are not in the citywide record: property value and people in dark buildings, summed over barangays.
  const totals = useMemo(() => {
    if (!bundle?.analytics) return null;
    let value = 0;
    let dark = 0;
    let hasValue = false;
    let hasDark = false;
    const rows = bundle.analytics.barangays.map((b) => {
      const v = barangayView(bundle, b.name, populationSource);
      if (v.value) {
        value += v.value.total;
        hasValue = true;
      }
      if (v.electricity) {
        dark += v.electricity.darkPeople;
        hasDark = true;
      }
      return { name: b.name, population: v.population ?? 0, buildings: b.building_count };
    });
    return { value: hasValue ? value : null, dark: hasDark ? dark : null, rows };
  }, [bundle, populationSource]);

  const profile = useMemo(() => {
    if (!bundle?.analytics) return null;
    const ctx = lguContext(bundle, null, { pois: place === PLACE_SLUG ? buildingPois : null });
    if (!ctx) return null;
    try {
      return citySnapshot.build(ctx);
    } catch {
      return null;
    }
  }, [bundle, buildingPois, place]);

  if (!bundle) return <p className="insp-chart-note">Loading LGU data…</p>;
  if (!bundle.analytics || !totals) return <p className="insp-chart-note">No data for this LGU yet.</p>;

  const c = bundle.analytics.citywide;
  const name = bundle.place?.displayName ?? bundle.place?.name ?? place;
  const population = bundle.population?.population ?? bundle.place?.population ?? bundle.place?.population2020 ?? null;
  const bbox = bundle.place?.bbox;
  const topByPop = [...totals.rows].sort((a, b) => b.population - a.population).slice(0, 8);

  const actions = (
    <div className="insp-actions">
      {bbox && onFitBounds && (
        <button type="button" className="btn" onClick={() => onFitBounds(bbox)}>
          <Maximize2 size={13} aria-hidden="true" /> Zoom to {bundle.place?.kind ?? 'LGU'}
        </button>
      )}
      <button
        type="button"
        className="btn"
        onClick={() => {
          requestReport({ topic: 'overview', scope: { level: 'lgu', lgu: place } });
          setActiveView('reports');
        }}
      >
        <FileText size={13} aria-hidden="true" /> Full report
      </button>
    </div>
  );

  if (mode === 'overview') {
    return (
      <>
        <div className="insp-chips">
          {bundle.place?.kind && <span className="insp-chip">{bundle.place.kind === 'city' ? 'City' : 'Municipality'}</span>}
          <span className="insp-chip">{c.barangays} barangays</span>
          <span className="insp-chip">{c.area_km2.toFixed(1)} km²</span>
          {c.low_lying_pct > 0 && <span className="insp-chip tone-warning">{c.low_lying_pct.toFixed(0)}% low-lying</span>}
        </div>
        <div className="insp-tiles">
          <StatTile
            label="Residents"
            value={n0(population)}
            sub={population && c.area_km2 ? `${n0(population / c.area_km2)} per km² · ${POP_LABEL}` : `${POP_LABEL} census`}
          />
          <StatTile label="Buildings" value={n0(c.building_count)} sub={`${c.built_coverage_pct.toFixed(1)}% of the land built on`} />
          <StatTile
            label="Est. property value"
            value={totals.value !== null ? formatPhp(totals.value) : '–'}
            sub="Sum of building estimates"
            title="Sum of building estimates: lot area × BIR zonal value plus floor area × build cost. Not market prices."
          />
          <StatTile
            label="People in dark buildings"
            value={totals.dark !== null ? n0(totals.dark) : '–'}
            sub="Little or no night light"
            title="Residents of buildings classed as likely unelectrified (HREA 2020). A place to check, not a fact."
          />
        </div>
        <LguJobsTiles bundle={bundle} />
        {socio && (
          <div className="insp-tiles">
            <StatTile
              label="Households (est.)"
              value={n0(socio.households)}
              sub={`${socio.household_size.toFixed(1)} people per household`}
              title="Census residents divided by the LGU's average household size (NOSEPT 2022)."
            />
            <StatTile
              label="Below the poverty line"
              value={`${Math.round(socio.poverty_share * 100)}%`}
              sub="PSA 2018 small-area estimate"
            />
          </div>
        )}
        {actions}
        <ChartCard title="Largest barangays" note="Select one to open its barangay inspector.">
          <KvTable
            columns={['Barangay', 'Residents', 'Buildings']}
            rows={topByPop.map((b) => [
              onSelectBarangay ? (
                <button key={b.name} type="button" className="link-btn" onClick={() => onSelectBarangay(b.name)}>
                  {b.name}
                </button>
              ) : (
                b.name
              ),
              compact(b.population),
              compact(b.buildings),
            ])}
          />
        </ChartCard>
      </>
    );
  }

  return (
    <>
      {actions}
      {profile && (
        <button
          type="button"
          className="btn"
          style={{ width: '100%', justifyContent: 'center' }}
          onClick={() => {
            void navigator.clipboard.writeText(reportToCsv(profile)).then(
              () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1800);
              },
              () => undefined
            );
          }}
        >
          {copied ? <Check size={13} /> : <ClipboardCopy size={13} />} {copied ? 'Copied' : `Copy ${name} snapshot as CSV`}
        </button>
      )}
      {profile?.sections.map((s) => (
        <DetailSection key={s.heading} title={s.heading}>
          {s.facts && <KvTable rows={s.facts.map(([k, v]) => [k, v])} />}
          {s.table && <KvTable columns={s.table.columns} rows={s.table.rows.map((r) => r.map((cell) => String(cell)))} />}
        </DetailSection>
      ))}
      {socio && (
        <DetailSection title="Households and LGU figures (NOSEPT 2022)">
          <KvTable
            rows={[
              ['Households (residents ÷ household size)', n0(socio.households)],
              ['Average household size', socio.household_size.toFixed(1)],
              ['Below the poverty line (PSA 2018)', `${Math.round(socio.poverty_share * 100)}%`],
              ['Piped water, level 3 (PHO 2021)', `${Math.round(socio.piped_water_share * 100)}%`],
              ['Basic sanitation (PHO 2021)', `${Math.round(socio.sanitation_share * 100)}%`],
            ]}
          />
          <p className="insp-chart-note">
            Vehicle registrations (LTO 2021) are published for the whole province only, and electricity sales per power
            utility: both are in the Lenses tab as the province&apos;s and the utility&apos;s figures.
          </p>
        </DetailSection>
      )}
      <SmvLguSection place={place} />
      <LguJobsDetails bundle={bundle} />
      <LguElectionDetails slug={place} name={bundle.place?.displayName ?? place} />
      {profile?.caveats.length ? <p className="insp-chart-note">{profile.caveats.join(' ')}</p> : null}
    </>
  );
}
