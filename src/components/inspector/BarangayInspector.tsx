/**
 * Barangay inspector: key numbers with ranks and small charts in Overview; the Barangay profile report's tables
 * plus the property, electricity, year-built, surge and land-cover breakdowns in Details.
 */
import { Check, ClipboardCopy, FileText, Maximize2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTwinStore } from '../../layers/registry';
import { barangayProfile } from '../../reports/lguReports';
import { lguContext } from '../../reports/topics';
import { reportToCsv } from '../../reports/export';
import { requestReport } from '../../reports/request';
import { barangayView, loadBarangayBundle, type BarangayBundle, type Rank } from '../../utils/barangayData';
import { PLACE_SLUG } from '../../utils/place';
import { loadBuildingSocio, type BarangaySocio, type LguSocio } from '../../utils/buildingSocio';
import { facilitiesInBarangay, loadFacilityCapacity, type BarangayFacilities } from '../../utils/facilityCapacity';
import { MODE_COLORS, NEUTRAL } from '../../theme/palette';
import { BarList, ChartCard, Columns, DetailSection, KvTable, ShareLines, StackBar, StatTile, compact } from './charts';
import { SURGE_COLORS, electricityColors } from '../../theme/palette';
import { formatPhp } from './format';
import { BarangayJobsCard, BarangayJobsDetails } from './EmploymentPanels';
import { DATA_BASE } from '../../utils/appBase';
import { POP_LABEL } from '../../utils/censusSource';


const rankText = (r?: Rank) => (r ? `#${r.rank} of ${r.of}` : undefined);
const n0 = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Math.round(v).toLocaleString('en-PH'));
const pct = (v: number, total: number) => (total > 0 ? `${((100 * v) / total).toFixed(1)}%` : '–');
const YEAR_SHORT = (label: string) => (label.startsWith('By ') ? `≤${label.slice(-2)}` : /^\d{4}$/.test(label) ? `'${label.slice(2)}` : label);
/** Electricity classes in display order, in the same colours as the map's Electricity mode. */
const EL_COLORS = electricityColors('dark');
const ELECTRICITY_ORDER: Array<{ cls: number; color: string }> = [2, 3, 4, 5, 6, 1].map((cls) => ({ cls, color: EL_COLORS[cls] }));

export interface BarangayInspectorProps {
  mode: 'overview' | 'details';
  name: string;
  place: string;
  onFitBounds?: (bbox: [number, number, number, number]) => void;
}

export function BarangayInspector({ mode, name, place, onFitBounds }: BarangayInspectorProps) {
  const { populationSource, setActiveView, buildingPois } = useTwinStore();
  const [bundle, setBundle] = useState<BarangayBundle | null>(null);
  const [copied, setCopied] = useState(false);
  const [socio, setSocio] = useState<{ brgy: BarangaySocio | null; lgu: LguSocio; povertyRank: Rank | undefined } | null>(null);
  const [facilities, setFacilities] = useState<BarangayFacilities | null>(null);

  useEffect(() => {
    setSocio(null);
    setFacilities(null);
    let live = true;
    void loadBuildingSocio(DATA_BASE, place).then((t) => {
      if (!live || !t) return;
      const i = t.meta.barangays.indexOf(name);
      const brgy = i >= 0 ? t.meta.perBarangay[i] ?? null : null;
      // Rank 1 = highest poverty in the LGU.
      const all = t.meta.perBarangay.filter((b): b is BarangaySocio => !!b);
      const povertyRank = brgy ? { rank: 1 + all.filter((b) => b.poverty > brgy.poverty).length, of: all.length } : undefined;
      setSocio({ brgy, lgu: t.meta.lgu, povertyRank });
    });
    void loadFacilityCapacity(DATA_BASE, place).then((fc) => live && fc && setFacilities(facilitiesInBarangay(fc, name)));
    return () => {
      live = false;
    };
  }, [place, name]);

  useEffect(() => {
    setBundle(null);
    let live = true;
    void loadBarangayBundle(DATA_BASE, place).then((b) => live && setBundle(b));
    return () => {
      live = false;
    };
  }, [place]);

  const view = useMemo(() => (bundle ? barangayView(bundle, name, populationSource) : null), [bundle, name, populationSource]);

  // The Overview report at barangay scope, built from this LGU's files (so Details matches the Reports view).
  const profile = useMemo(() => {
    if (!bundle?.analytics) return null;
    const ctx = lguContext(bundle, name, { pois: place === PLACE_SLUG ? buildingPois : null });
    if (!ctx) return null;
    try {
      return barangayProfile.build(ctx);
    } catch {
      return null;
    }
  }, [bundle, name, buildingPois, place]);

  if (!bundle) return <p className="insp-chart-note">Loading barangay data…</p>;
  if (!view || (!view.item && !view.population)) {
    return <p className="insp-chart-note">No barangay data for {name}.</p>;
  }

  const bbox = view.item?.bbox;
  const actions = (
    <div className="insp-actions">
      {bbox && onFitBounds && (
        <button type="button" className="btn" onClick={() => onFitBounds(bbox)}>
          <Maximize2 size={13} aria-hidden="true" /> Zoom to barangay
        </button>
      )}
      <button
        type="button"
        className="btn"
        onClick={() => {
          requestReport({ topic: 'overview', scope: { level: 'barangay', lgu: place, barangay: name } });
          setActiveView('reports');
        }}
      >
        <FileText size={13} aria-hidden="true" /> Full report
      </button>
    </div>
  );

  if (mode === 'overview') {
    const el = view.electricity;
    const elTotal = el ? el.classes.reduce((s, c) => s + c.people, 0) : 0;
    return (
      <>
        {(view.typeLabel || view.areaKm2 !== null) && (
          <div className="insp-chips">
            {view.typeLabel && <span className="insp-chip">{view.typeLabel}</span>}
            {view.areaKm2 !== null && <span className="insp-chip">{view.areaKm2.toFixed(2)} km²</span>}
            {view.lowLyingPct !== null && view.lowLyingPct > 0 && <span className="insp-chip tone-warning">{view.lowLyingPct.toFixed(0)}% low-lying</span>}
          </div>
        )}
        <div className="insp-tiles">
          <StatTile
            label="Residents"
            value={n0(view.population)}
            badge={rankText(view.ranks.population)}
            sub={view.popDensity ? `${n0(view.popDensity)} per km² · ${POP_LABEL}` : `${POP_LABEL} census`}
          />
          <StatTile
            label="Buildings"
            value={n0(view.buildings)}
            badge={rankText(view.ranks.buildings)}
            sub={view.buildingDensity ? `${n0(view.buildingDensity)} per km²` : undefined}
          />
          <StatTile
            label="Est. property value"
            value={view.value ? formatPhp(view.value.total) : '–'}
            badge={rankText(view.ranks.value)}
            sub={view.value ? `${formatPhp(view.value.land)} land · ${formatPhp(view.value.structure)} buildings` : 'No valuation'}
            title="Sum of building estimates: lot area × BIR zonal value plus floor area × build cost. Not market prices."
          />
          <StatTile
            label="People in dark buildings"
            value={el ? n0(el.darkPeople) : '–'}
            badge={rankText(view.ranks.dark)}
            tone={el && el.darkPeople > 0 ? (el.darkPeople / Math.max(1, elTotal) > 0.2 ? 'critical' : 'warning') : el ? 'good' : undefined}
            sub={el ? `${n0(el.darkBuildings)} buildings with little or no night light` : 'No night-light data'}
            title="Residents of buildings classed as likely unelectrified, unelectrified and remote, or remote without a settlement score (HREA 2020). A place to check, not a fact."
          />
        </div>
        {(socio?.brgy || (facilities && (facilities.pupils > 0 || facilities.beds > 0))) && (
          <div className="insp-tiles">
            {socio?.brgy && (
              <StatTile
                label="Households (est.)"
                value={n0(socio.brgy.households)}
                sub={`${Math.round(socio.brgy.carShare * 100)}% with a car · LGU ${Math.round(socio.lgu.households_car_share * 100)}%`}
                title="Residents divided by the LGU's average household size; car ownership from LTO 2021 registrations spread by poverty and zonal value (NOSEPT 2022). Estimates."
              />
            )}
            {socio?.brgy && (
              <StatTile
                label="Below the poverty line"
                value={`${Math.round(socio.brgy.poverty * 100)}%`}
                badge={rankText(socio.povertyRank)}
                tone={socio.brgy.poverty < 0.1 ? 'good' : socio.brgy.poverty < 0.2 ? 'warning' : socio.brgy.poverty < 0.3 ? 'serious' : 'critical'}
                sub={`LGU ${Math.round(socio.lgu.poverty_share * 100)}% (PSA 2018)`}
                title="The LGU's PSA 2018 small-area poverty incidence, spread over its barangays by BIR zonal value. Rank 1 = highest in the LGU. An estimate."
              />
            )}
            {facilities && (
              <StatTile
                label="School pupils (est.)"
                value={n0(facilities.pupils)}
                sub={`${facilities.schools.length} school${facilities.schools.length === 1 ? '' : 's'}`}
                title="DepEd enrolment by LGU (NOSEPT 2022) split over its schools by level and building size."
              />
            )}
            {facilities && (
              <StatTile
                label="Hospital beds"
                value={n0(facilities.beds)}
                sub={`${facilities.hospitals.length} hospital${facilities.hospitals.length === 1 ? '' : 's'}`}
                title="Provincial hospitals' beds from NOSEPT 2022 Table 8.10A; others typical for their level (assumed)."
              />
            )}
          </div>
        )}
        {actions}

        {socio?.brgy && (
          <ChartCard title="Households by vehicle" note="Estimate: LTO 2021 registrations spread over households by PSA 2018 poverty and BIR zonal values.">
            <StackBar
              ariaLabel={`Households in ${name} and the LGU by vehicle ownership`}
              series={['No vehicle', 'Motorcycle only', 'Car']}
              colors={[NEUTRAL.other, MODE_COLORS.motorcycle, MODE_COLORS.car]}
              rows={[
                { label: name, values: [socio.brgy.noVehicleShare, socio.brgy.motoShare, socio.brgy.carShare] },
                {
                  label: 'LGU',
                  values: [socio.lgu.households_no_vehicle_share, socio.lgu.households_motorcycle_only_share, socio.lgu.households_car_share],
                },
              ]}
            />
          </ChartCard>
        )}

        {socio?.brgy && (
          <ChartCard title="Water and sanitation" note="Likely shares of households (PHO 2021 LGU figures, tilted by barangay density). Estimates.">
            <BarList
              ariaLabel={`Water and sanitation in ${name} and the LGU`}
              items={[
                { label: `Piped water · ${name}`, value: socio.brgy.pipedWater, display: `${Math.round(socio.brgy.pipedWater * 100)}%` },
                { label: 'Piped water · LGU', value: socio.lgu.piped_water_share, display: `${Math.round(socio.lgu.piped_water_share * 100)}%`, color: NEUTRAL.other },
                { label: `Basic sanitation · ${name}`, value: socio.brgy.sanitation, display: `${Math.round(socio.brgy.sanitation * 100)}%` },
                { label: 'Basic sanitation · LGU', value: socio.lgu.sanitation_share, display: `${Math.round(socio.lgu.sanitation_share * 100)}%`, color: NEUTRAL.other },
              ]}
            />
          </ChartCard>
        )}

        {facilities && (facilities.schools.length > 0 || facilities.hospitals.length > 0) && (
          <ChartCard
            title="Schools and hospitals"
            note="Pupils: the LGU's DepEd enrolment split over its schools (estimate). Beds: NOSEPT 2022 or typical for the hospital's level."
          >
            {facilities.schools.length > 0 && (
              <BarList
                ariaLabel={`Schools in ${name} by estimated pupils`}
                items={facilities.schools.slice(0, 6).map((s) => ({ label: s.name, value: s.total, display: `≈ ${n0(s.total)} pupils` }))}
              />
            )}
            {facilities.hospitals.length > 0 && (
              <BarList
                ariaLabel={`Hospitals in ${name} by beds`}
                items={facilities.hospitals.map((h) => ({ label: h.name, value: h.beds, display: `${h.beds} beds${h.level ? ` · ${h.level}` : ''}` }))}
              />
            )}
          </ChartCard>
        )}

        {view.classMix && (
          <ChartCard title="Buildings by class">
            <StackBar
              ariaLabel={`Buildings by class in ${name} and the LGU`}
              series={view.classMix.labels}
              rows={[
                { label: name, values: view.classMix.mine },
                { label: 'LGU', values: view.classMix.lgu },
              ]}
            />
          </ChartCard>
        )}

        {view.ages && (
          <ChartCard title="Residents by age" note={view.item?.children_pct !== undefined ? `${view.item.children_pct?.toFixed(0)}% children, ${view.item.seniors_pct?.toFixed(0)}% seniors.` : undefined}>
            <BarList ariaLabel={`Residents of ${name} by age band`} items={view.ages.map((a) => ({ label: a.label, value: a.value, display: n0(a.value) }))} />
          </ChartCard>
        )}

        {view.years && (
          <ChartCard title="Buildings by year first seen" note={view.newSites ? `${n0(view.newSites)} new building sites since 2017.` : undefined}>
            <Columns ariaLabel={`Buildings in ${name} by year first seen in satellite imagery`} items={view.years.map((y) => ({ label: YEAR_SHORT(y.label), value: y.value, display: `${n0(y.value)} buildings` }))} />
          </ChartCard>
        )}

        {el && elTotal > 0 && (
          <ChartCard title="Electricity (night lights, 2020)" note="People by the class of their building. Dark is a place to check, not a fact.">
            <StackBar
              ariaLabel={`People in ${name} by electricity class`}
              series={ELECTRICITY_ORDER.map((o) => el.classes[o.cls]?.label ?? '')}
              colors={ELECTRICITY_ORDER.map((o) => o.color)}
              rows={[{ label: name, values: ELECTRICITY_ORDER.map((o) => el.classes[o.cls]?.people ?? 0) }]}
            />
            <ShareLines
              ariaLabel={`Share of buildings lit each year in ${name} and the LGU`}
              years={el.litShare.map((p) => p.year)}
              series={[
                { name, values: el.litShare.map((p) => p.share) },
                { name: 'LGU', values: el.lguLitShare.map((p) => p.share) },
              ]}
            />
          </ChartCard>
        )}

        {view.surge && view.surge.residentsReached + view.surge.valueReached > 0 && (
          <ChartCard
            title="Storm surge exposure"
            note={`${n0(view.surge.residentsReached)} residents and ${formatPhp(view.surge.valueReached)} of property in surge areas (lowest advisory that reaches them).`}
          >
            <BarList
              ariaLabel={`Residents of ${name} by storm surge band`}
              items={view.surge.bands.slice(1).map((b, i) => ({ label: b.label.replace('Surge ', ''), value: b.residents, display: `${compact(b.residents)} people`, color: SURGE_COLORS[i + 1] }))}
            />
          </ChartCard>
        )}

        {view.landcover && (
          <ChartCard title="Land cover (satellite, 10 m)">
            <StackBar
              ariaLabel={`Land cover of ${name}`}
              series={view.landcover.slice(0, 6).map((l) => l.label)}
              rows={[{ label: name, values: view.landcover.slice(0, 6).map((l) => l.value) }]}
            />
          </ChartCard>
        )}

        {view.employment && <BarangayJobsCard name={name} emp={view.employment} />}

        {view.purpose && (
          <ChartCard title="Why residents travel">
            <StackBar
              ariaLabel={`Trip purpose mix of ${name} compared with the LGU`}
              series={['Work', 'School', 'Other']}
              rows={[
                { label: name, values: view.purpose.mine },
                { label: 'LGU', values: view.purpose.lgu },
              ]}
            />
          </ChartCard>
        )}

        {view.pois.length > 0 && (
          <ChartCard title={`Places by category (${n0(view.item?.poi_count)})`}>
            <BarList ariaLabel={`Points of interest in ${name} by category`} items={view.pois.slice(0, 6).map((p) => ({ label: p.label, value: p.value, display: n0(p.value) }))} />
          </ChartCard>
        )}
      </>
    );
  }

  // ---- Details ----
  const el = view.electricity;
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
          {copied ? <Check size={13} /> : <ClipboardCopy size={13} />} {copied ? 'Copied' : 'Copy profile as CSV'}
        </button>
      )}

      {profile?.sections.map((s) => (
        <DetailSection key={s.heading} title={s.heading}>
          {s.facts && <KvTable rows={s.facts.map(([k, v]) => [k, v])} />}
          {s.table && <KvTable columns={s.table.columns} rows={s.table.rows.map((r) => r.map((c) => String(c)))} />}
        </DetailSection>
      ))}

      {view.value && (
        <DetailSection title="Property value by land use">
          <KvTable
            columns={['Group', 'Buildings', 'Value']}
            rows={[
              ...view.value.byGroup.map((gr) => [gr.label, n0(gr.buildings), formatPhp(gr.total)]),
              ['Land', '', formatPhp(view.value.land)],
              ['Structures', '', formatPhp(view.value.structure)],
              ['Total', n0(view.buildings), formatPhp(view.value.total)],
            ]}
          />
        </DetailSection>
      )}

      {el && (
        <DetailSection title="Electricity by class (HREA 2020)">
          <KvTable
            columns={['Class', 'Buildings', 'People']}
            rows={el.classes.map((c) => [c.label, n0(c.buildings), n0(c.people)])}
          />
          <KvTable columns={['Year', 'Lit share', 'LGU']} rows={el.litShare.map((p, i) => [String(p.year), p.share === null ? '–' : `${Math.round(p.share * 100)}%`, el.lguLitShare[i]?.share == null ? '–' : `${Math.round((el.lguLitShare[i].share ?? 0) * 100)}%`])} />
        </DetailSection>
      )}

      {socio?.brgy && (
        <DetailSection title="Households (estimate, NOSEPT 2022)">
          <KvTable
            columns={['', name, 'LGU']}
            rows={[
              ['Households', n0(socio.brgy.households), n0(socio.lgu.households)],
              ['Cars', n0(socio.brgy.cars), n0(socio.lgu.cars)],
              ['Motorcycles', n0(socio.brgy.motorcycles), n0(socio.lgu.motorcycles)],
              ['Households with a car', `${Math.round(socio.brgy.carShare * 100)}%`, `${Math.round(socio.lgu.households_car_share * 100)}%`],
              ['Motorcycle only', `${Math.round(socio.brgy.motoShare * 100)}%`, `${Math.round(socio.lgu.households_motorcycle_only_share * 100)}%`],
              ['No vehicle', `${Math.round(socio.brgy.noVehicleShare * 100)}%`, `${Math.round(socio.lgu.households_no_vehicle_share * 100)}%`],
              ['Below the poverty line', `${Math.round(socio.brgy.poverty * 100)}%`, `${Math.round(socio.lgu.poverty_share * 100)}%`],
              ['Piped water (level 3)', `${Math.round(socio.brgy.pipedWater * 100)}%`, `${Math.round(socio.lgu.piped_water_share * 100)}%`],
              ['Basic sanitation', `${Math.round(socio.brgy.sanitation * 100)}%`, `${Math.round(socio.lgu.sanitation_share * 100)}%`],
            ]}
          />
          <p className="insp-chart-note">
            Modelled from LGU tables (LTO 2021 registrations, PSA 2018 poverty, PHO 2021 water and sanitation); the LGU column
            matches them, the barangay split is an estimate.
          </p>
        </DetailSection>
      )}

      {view.years && (
        <DetailSection title="Buildings by year first seen">
          <KvTable columns={['Year', 'Buildings', 'Share']} rows={view.years.map((y) => [y.label, n0(y.value), pct(y.value, view.years!.reduce((s, x) => s + x.value, 0))])} />
        </DetailSection>
      )}

      {view.surge && (
        <DetailSection title="Storm surge bands">
          <KvTable columns={['Band', 'Residents', 'Buildings', 'Value']} rows={view.surge.bands.map((b) => [b.label, n0(b.residents), n0(b.buildings), formatPhp(b.value)])} />
        </DetailSection>
      )}

      {view.landcover && (
        <DetailSection title="Land cover">
          <KvTable columns={['Class', 'Share of area']} rows={view.landcover.map((l) => [l.label, `${l.value.toFixed(1)}%`])} />
        </DetailSection>
      )}

      {view.employment && <BarangayJobsDetails emp={view.employment} />}

      {profile?.caveats.length ? <p className="insp-chart-note">{profile.caveats.join(' ')}</p> : null}
    </>
  );
}
