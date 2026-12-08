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
import { SCHOOL_LEVEL_LABELS, facilitiesInBarangay, loadFacilityCapacity, type BarangayFacilities } from '../../utils/facilityCapacity';
import { NEUTRAL } from '../../theme/palette';
import { BarList, ChartCard, Columns, DetailSection, KvTable, ShareLines, StackBar, StatTile, compact } from './charts';
import { SURGE_COLORS, electricityColors } from '../../theme/palette';
import { formatPhp } from './format';
import { BirZonalPanel } from './BirZonalPanel';
import { SmvPanel } from './SmvPanel';
import { BarangayJobsCard, BarangayJobsDetails } from './EmploymentPanels';
import { useLatestMayor } from './ElectionPanels';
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
  // Households are the barangay's census residents ÷ the LGU's household size. Poverty, water and sanitation are
  // published per LGU (NOSEPT 2022) and shown as the LGU's figures, not split by barangay.
  const [socio, setSocio] = useState<{ brgy: BarangaySocio | null; lgu: LguSocio } | null>(null);
  const [facilities, setFacilities] = useState<BarangayFacilities | null>(null);

  useEffect(() => {
    setSocio(null);
    setFacilities(null);
    let live = true;
    void loadBuildingSocio(DATA_BASE, place).then((t) => {
      if (!live || !t) return;
      const i = t.meta.barangays.indexOf(name);
      const brgy = i >= 0 ? t.meta.perBarangay[i] ?? null : null;
      setSocio({ brgy, lgu: t.meta.lgu });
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
  const mayor = useLatestMayor(place);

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
  const lguName = bundle.place?.displayName ?? place;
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
        {bundle.smv?.barangays[name]?.com && (
          <div className="insp-tiles">
            <StatTile
              label="Proposed 2028 SMV"
              value={`₱${Math.round(bundle.smv.barangays[name].com!.median2028).toLocaleString('en-PH')}/m²`}
              sub={`median of ${bundle.smv.barangays[name].com!.n} street rows${
                bundle.smv.barangays[name].com!.change_pct !== null ? ` · ${bundle.smv.barangays[name].com!.change_pct! >= 0 ? '+' : ''}${bundle.smv.barangays[name].com!.change_pct!.toFixed(0)}% vs 2017` : ''
              }`}
              title="Bacolod City's proposed Schedule of Market Values for 2028: proposed, not adopted. Details tab has the street rows."
            />
          </div>
        )}
        {(socio?.brgy || (facilities && (facilities.pupils > 0 || facilities.beds > 0))) && (
          <div className="insp-tiles">
            {socio?.brgy && (
              <StatTile
                label="Households (est.)"
                value={n0(socio.brgy.households)}
                sub={`Residents ÷ ${socio.lgu.household_size} per household (LGU)`}
                title="The barangay's census residents divided by the LGU's average household size (NOSEPT 2022)."
              />
            )}
            {socio && (
              <StatTile
                label="Poverty · LGU figure"
                value={`${Math.round(socio.lgu.poverty_share * 100)}%`}
                tone={socio.lgu.poverty_share < 0.1 ? 'good' : socio.lgu.poverty_share < 0.2 ? 'warning' : socio.lgu.poverty_share < 0.3 ? 'serious' : 'critical'}
                sub={`${lguName}, PSA 2018 · not split by barangay`}
                title="PSA 2018 small-area poverty incidence, published per LGU (NOSEPT 2022 Table 2.3C). There is no barangay figure, so the LGU's is shown."
              />
            )}
            {facilities && (
              <StatTile
                label="Schools"
                value={n0(facilities.schools.length)}
                sub="Enrolment is published per LGU"
                title="Schools mapped in the barangay (OSM and Overture). DepEd enrolment is published per LGU (NOSEPT 2022): see the LGU's Lenses tab."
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

        {socio && (
          <ChartCard
            title={`Water and sanitation · ${lguName}`}
            note="Shares of households, published per LGU (PHO 2021, NOSEPT 2022). There are no barangay figures."
          >
            <BarList
              ariaLabel={`Water and sanitation in ${lguName}`}
              items={[
                { label: 'Piped water (level 3)', value: socio.lgu.piped_water_share, display: `${Math.round(socio.lgu.piped_water_share * 100)}%`, color: NEUTRAL.other },
                { label: 'Basic sanitation', value: socio.lgu.sanitation_share, display: `${Math.round(socio.lgu.sanitation_share * 100)}%`, color: NEUTRAL.other },
              ]}
            />
          </ChartCard>
        )}

        {facilities && (facilities.schools.length > 0 || facilities.hospitals.length > 0) && (
          <ChartCard
            title="Schools and hospitals"
            note="Schools by the levels their names suggest; enrolment is published per LGU only. Beds: NOSEPT 2022 or typical for the hospital's level."
          >
            {facilities.schools.length > 0 && (
              <KvTable
                columns={['School', 'Levels']}
                rows={facilities.schools.slice(0, 8).map((s) => [
                  s.name,
                  Object.keys(s.enrolment).map((k) => SCHOOL_LEVEL_LABELS[k] ?? k).join(', ') || '–',
                ])}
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

      <BirZonalPanel name={name} place={place} meta={bundle.place} />

      <SmvPanel name={name} place={place} />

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
        <DetailSection title={`Households and LGU figures (NOSEPT 2022)`}>
          <KvTable
            columns={['', name, lguName]}
            rows={[
              ['Households (residents ÷ household size)', n0(socio.brgy.households), n0(socio.lgu.households)],
              ['Average household size', '–', String(socio.lgu.household_size)],
              ['Below the poverty line (PSA 2018)', '–', `${Math.round(socio.lgu.poverty_share * 100)}%`],
              ['Piped water, level 3 (PHO 2021)', '–', `${Math.round(socio.lgu.piped_water_share * 100)}%`],
              ['Basic sanitation (PHO 2021)', '–', `${Math.round(socio.lgu.sanitation_share * 100)}%`],
            ]}
          />
          <p className="insp-chart-note">
            Poverty, water and sanitation are published per LGU, so the barangay column is empty rather than an estimate.
            Vehicle registrations are published for the whole province only (see the Transport lens).
          </p>
        </DetailSection>
      )}

      {mayor && (
        <DetailSection title="Elections">
          <KvTable rows={[['Mayor of ' + lguName, mayor]]} />
          <p className="insp-chart-note">
            Votes are counted per city or municipality, so there are no barangay results: see {lguName}&apos;s inspector or
            Reports › Elections.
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
