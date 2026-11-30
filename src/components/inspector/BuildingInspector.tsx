/**
 * Building inspector: key numbers, status chips and small charts in Overview; every value and the
 * property-value computation as tables in Details.
 */
import { Check, Copy, ExternalLink, Store } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTwinStore } from '../../layers/registry';
import type { BuildingPoiItem } from '../../layers/types';
import { buildGersIndex, gersKey } from '../../reports/tripGeneration';
import { barangayView, buildingVsBarangay, loadBarangayBundle, type BarangayBundle } from '../../utils/barangayData';
import { loadBuildingElectrification, lookupBuildingElectrification, type BuildingElectrification } from '../../utils/buildingElectrification';
import { loadBuildingSocio, lookupBuildingSocio, type BuildingSocio, type BuildingSocioMeta } from '../../utils/buildingSocio';
import {
  SCHOOL_LEVEL_LABELS,
  loadFacilityCapacity,
  lookupFacility,
  type HospitalCapacity,
  type SchoolCapacity,
} from '../../utils/facilityCapacity';
import { loadBuildingFirstSeen, lookupBuildingFirstSeen, type BuildingFirstSeen } from '../../utils/buildingFirstSeen';
import { loadBuildingHazard, lookupBuildingHazard, type BuildingHazard } from '../../utils/buildingHazard';
import {
  isHabitableBuildingClass,
  loadBuildingPopulation,
  lookupBuildingPopulation,
  type BuildingPopulation,
} from '../../utils/buildingPopulation';
import {
  estimateBuildingValue,
  landUseGroup,
  loadBuildingZonal,
  lookupBuildingZonal,
  type BuildingZonalEstimate,
} from '../../utils/buildingZonal';
import { formatElevation } from '../../utils/demSampler';
import { formatArea } from '../../utils/geometry';
import { getActiveSimulation } from '../../utils/mobilitySim';
import type { MobilityBuildings } from '../../utils/mobilityTypes';
import {
  BarList,
  ChartCard,
  Columns,
  CompareBars,
  DetailSection,
  KvTable,
  ScaleMarker,
  ShareLines,
  StackBar,
  StatTile,
  compact,
  type TileProps,
} from './charts';
import { PoiCard, fmtResidents, formatClassLabel, formatPhp, formatPhpFull, formatPropValue } from './format';
import { BuildingCrudForm } from './BuildingCrudForm';
import { MODE_COLORS, NEUTRAL } from '../../theme/palette';
import { useRecordsState } from '../../records/store';

const BASE = import.meta.env?.BASE_URL ?? '/';
const gersIndexCache = new WeakMap<MobilityBuildings, Map<string, number>>();

type Tone = TileProps['tone'];
const VEHICLE_SERIES = ['No vehicle', 'Motorcycle only', 'Car'];
const POVERTY_TONE = (p: number): Tone => (p < 0.1 ? 'good' : p < 0.2 ? 'warning' : p < 0.3 ? 'serious' : 'critical');
const pct0 = (v: number) => `${Math.round(v * 100)}%`;
const LEVEL_SHORT: Record<string, string> = { kinder: 'Kinder', elementary: 'Elementary', jhs: 'Junior high', shs: 'Senior high' };
/** "Elementary + junior high", from a school's enrolment levels. */
function levelText(enrolment: Record<string, number | undefined>): string {
  const lv = Object.keys(enrolment).filter((k) => (enrolment[k] ?? 0) > 0 && k !== 'kinder');
  const words = lv.map((k) => LEVEL_SHORT[k] ?? k);
  if (!words.length) return 'Kindergarten';
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} + ${words[words.length - 1].toLowerCase()}` : words[0];
}

const ELECTRICITY_TONE: Record<number, Tone> = { 2: 'good', 3: 'warning', 4: 'serious', 5: 'critical', 6: 'critical' };
const SURGE_TONE: Tone[] = [undefined, 'warning', 'serious', 'critical', 'critical'];

/** "By 2016" -> "≤16", "2019" -> "'19" for the narrow year columns. */
function shortYear(label: string): string {
  if (label.startsWith('By ')) return `≤${label.slice(-2)}`;
  return /^\d{4}$/.test(label) ? `'${label.slice(2)}` : label;
}

export interface BuildingInspectorProps {
  mode: 'overview' | 'details';
  props: Record<string, unknown>;
  gersId: string | null;
  place: string;
  coords: [number, number] | null;
  groundElevation: number | null;
  highlightedPoiId?: string | null;
}

export function BuildingInspector({ mode, props, gersId, place, coords, groundElevation, highlightedPoiId }: BuildingInspectorProps) {
  const { buildingPois, populationSource } = useTwinStore();
  const { byTargetId } = useRecordsState();
  const existingOverlay = gersId ? byTargetId[gersId] ?? null : null;
  const [zonal, setZonal] = useState<BuildingZonalEstimate | null>(null);
  const [hazard, setHazard] = useState<BuildingHazard | null>(null);
  const [population, setPopulation] = useState<BuildingPopulation | null>(null);
  const [populationWp, setPopulationWp] = useState<BuildingPopulation | null>(null);
  const [firstSeen, setFirstSeen] = useState<BuildingFirstSeen | null>(null);
  const [electricity, setElectricity] = useState<BuildingElectrification | null>(null);
  const [socio, setSocio] = useState<BuildingSocio | null>(null);
  const [socioMeta, setSocioMeta] = useState<BuildingSocioMeta | null>(null);
  const [facility, setFacility] = useState<{ school: SchoolCapacity | null; hospital: HospitalCapacity | null } | null>(null);
  const [tripStat, setTripStat] = useState<{ out: number; in: number; hours: number } | null>(null);
  const [bundle, setBundle] = useState<BarangayBundle | null>(null);
  const [poisExpanded, setPoisExpanded] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    setZonal(null);
    setHazard(null);
    setPopulation(null);
    setPopulationWp(null);
    setFirstSeen(null);
    setElectricity(null);
    setSocio(null);
    setFacility(null);
    setPoisExpanded(false);
    setCopiedId(false);
    if (!gersId) return;
    let live = true;
    void loadBuildingZonal(BASE, place).then((t) => live && t && setZonal(lookupBuildingZonal(t, gersId)));
    void loadBuildingPopulation(BASE, 'psa', place).then((t) => live && t && setPopulation(lookupBuildingPopulation(t, gersId)));
    void loadBuildingPopulation(BASE, 'worldpop', place).then((t) => live && t && setPopulationWp(lookupBuildingPopulation(t, gersId)));
    void loadBuildingElectrification(BASE, place).then((t) => live && t && setElectricity(lookupBuildingElectrification(t, gersId)));
    void loadBuildingFirstSeen(BASE, place).then((t) => live && t && setFirstSeen(lookupBuildingFirstSeen(t, gersId)));
    void loadBuildingSocio(BASE, place).then((t) => {
      if (!live || !t) return;
      setSocio(lookupBuildingSocio(t, gersId));
      setSocioMeta(t.meta);
    });
    void loadFacilityCapacity(BASE, place).then((t) => live && t && setFacility(lookupFacility(t, gersId)));
    void loadBuildingHazard(BASE, place).then((t) => live && t && setHazard(lookupBuildingHazard(t, gersId)));
    return () => {
      live = false;
    };
  }, [gersId, place]);

  useEffect(() => {
    let live = true;
    void loadBarangayBundle(BASE, place).then((b) => live && setBundle(b));
    return () => {
      live = false;
    };
  }, [place]);

  // Trips this building has produced / attracted in the running simulation (refreshed every 2 s).
  useEffect(() => {
    setTripStat(null);
    if (!gersId) return;
    const read = () => {
      const sim = getActiveSimulation();
      const bt = sim?.dataset.buildings;
      if (!sim || !bt) return setTripStat(null);
      let idx = gersIndexCache.get(bt);
      if (!idx) {
        idx = buildGersIndex(bt);
        gersIndexCache.set(bt, idx);
      }
      const i = idx.get(gersKey(gersId));
      if (i === undefined) return setTripStat(null);
      const t = sim.getTripTally();
      setTripStat({ out: t.out[i] ?? 0, in: t.in[i] ?? 0, hours: t.simSec / 3600 });
    };
    read();
    const id = window.setInterval(read, 2000);
    return () => window.clearInterval(id);
  }, [gersId]);

  const host = gersId ? buildingPois[gersId] : undefined;
  const pois: BuildingPoiItem[] = host?.pois ?? [];
  const visiblePois = useMemo(() => {
    if (poisExpanded || pois.length <= 3) return pois;
    const first = pois.slice(0, 3);
    const hl = highlightedPoiId ? pois.find((p) => p.osm_id === highlightedPoiId) : undefined;
    return hl && !first.includes(hl) ? [hl, ...pois.slice(0, 2)] : first;
  }, [pois, poisExpanded, highlightedPoiId]);

  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const bclass = typeof props.bclass === 'string' && props.bclass.trim() ? props.bclass : host?.bclass ?? null;
  const height = num(props.effective_height) ?? num(props.height) ?? host?.effective_height ?? null;
  const floors = num(props.num_floors) ?? host?.num_floors ?? null;
  const area = num(props.area_m2) ?? host?.area_m2 ?? null;
  const heightSource = (props.height_source ?? host?.height_source) as string | undefined;
  const floorsUsed = floors ?? (height !== null ? Math.max(1, Math.round(height / 3.2)) : null);
  const valueEst = zonal && area !== null ? estimateBuildingValue(zonal, bclass, area, floorsUsed) : null;

  const habitable = isHabitableBuildingClass(bclass);
  const usePsa = populationSource !== 'worldpop' || !populationWp;
  const mainPop = usePsa ? population : populationWp;
  const otherPop = usePsa ? populationWp : population;
  const residents = habitable ? (mainPop?.residents ?? null) : 0;

  const view = useMemo(
    () => (bundle && population?.barangay ? barangayView(bundle, population.barangay, populationSource) : null),
    [bundle, population?.barangay, populationSource]
  );
  const compareRows = view
    ? buildingVsBarangay(view, {
        residents: population?.residents ?? null,
        height,
        zonal: zonal?.value ?? null,
        commercial: landUseGroup(bclass) === 'commercial',
      })
    : [];

  const handleCopyId = async () => {
    if (!gersId) return;
    try {
      await navigator.clipboard.writeText(gersId);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // clipboard blocked: ignore
    }
  };

  const poiSection = pois.length > 0 && (
    <section className="poi-section" aria-label="Places inside or linked to building">
      <h3 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <Store size={11} />
        Places inside / linked ({pois.length})
      </h3>
      <div className="poi-list">
        {visiblePois.map((poi) => (
          <PoiCard key={poi.osm_id} poi={poi} highlighted={highlightedPoiId === poi.osm_id} buildingCenter={coords} />
        ))}
      </div>
      {pois.length > 3 && (
        <button type="button" className="btn" style={{ width: '100%', justifyContent: 'center', marginTop: 6 }} onClick={() => setPoisExpanded((p) => !p)}>
          {poisExpanded ? 'Show fewer' : `Show all ${pois.length} places`}
        </button>
      )}
    </section>
  );

  if (mode === 'overview') {
    const residentRatio = residents !== null && residents >= 0.5 && view?.residentsPerHome ? residents / view.residentsPerHome : null;
    return (
      <>
        {gersId && (
          <BuildingCrudForm
            mode="overlay"
            place={place}
            barangay={population?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
            targetId={gersId}
            coords={coords}
            baseline={{
              bclass,
              floors: floorsUsed,
              heightM: height,
              footprintM2: area,
              zonalPerM2: zonal?.value ?? null,
            }}
            existingRecord={existingOverlay}
          />
        )}
        <div className="insp-tiles">
          <StatTile
            label={`Residents${usePsa ? '' : ' (WorldPop)'}`}
            value={!habitable ? '0' : residents === null ? '–' : fmtResidents(residents)}
            sub={
              !habitable
                ? 'Non-residential building'
                : residents === null
                  ? 'No estimate for this building'
                  : residentRatio !== null
                    ? `${residentRatio.toFixed(1)}× the barangay's typical home`
                    : otherPop
                      ? `${usePsa ? 'WorldPop' : 'Census-matched'} ${fmtResidents(otherPop.residents)}`
                      : 'Estimate, not a count'
            }
            title="Census-matched: PSA 2020 barangay total spread over homes by floor area. WorldPop: the 100 m cell's people split among its homes."
          />
          <StatTile
            label="Height"
            value={height === null ? '–' : `${height.toFixed(1)} m`}
            sub={[floors !== null ? `${floors} floors` : floorsUsed !== null ? `≈ ${floorsUsed} floors` : null, area !== null ? formatArea(area) : null]
              .filter(Boolean)
              .join(' · ')}
          />
          <StatTile
            label="Est. value"
            value={valueEst ? formatPhp(valueEst.total) : '–'}
            sub={zonal ? `₱${zonal.value.toLocaleString('en-PH')}/m² land` : 'No zonal value here'}
            title="Land (lot area × BIR zonal value) plus structure (floor area × build cost). A rough estimate, not a market price."
          />
          {facility?.school ? (
            <StatTile
              label="Pupils (est.)"
              value={`≈ ${facility.school.total.toLocaleString()}`}
              sub={levelText(facility.school.enrolment)}
              title="The LGU's DepEd enrolment (NOSEPT 2022) split over its schools by level and building size; the school's own roll may differ."
            />
          ) : facility?.hospital ? (
            <StatTile
              label="Hospital beds"
              value={String(facility.hospital.beds)}
              sub={[facility.hospital.level, facility.hospital.ownership].filter(Boolean).join(' · ') || 'Hospital'}
              title={`Beds: ${facility.hospital.beds_source}.`}
            />
          ) : (
            <StatTile
              label="Year built"
              value={firstSeen ? (firstSeen.code === 0 ? 'No signal' : firstSeen.label) : '–'}
              sub={firstSeen ? 'First seen in satellite imagery' : 'No satellite record'}
              title="Google Open Buildings 2.5D Temporal (Sentinel-2, 2016-2023): first year the footprint is built up and stays so."
            />
          )}
        </div>

        <div className="insp-chips">
          {bclass && <span className="insp-chip">{formatClassLabel(bclass)}</span>}
          {electricity && electricity.cls > 0 && (
            <span className={`insp-chip tone-${ELECTRICITY_TONE[electricity.cls] ?? 'none'}`} title="From night-time satellite light (HREA 2020)">
              <span className="insp-chip-dot" aria-hidden="true" />
              {electricity.label}
            </span>
          )}
          {hazard && (
            <span className={`insp-chip tone-${SURGE_TONE[hazard.surgeLevel] ?? 'good'}`} title="Project NOAH storm-surge advisory areas">
              <span className="insp-chip-dot" aria-hidden="true" />
              {hazard.surgeLevel === 0 ? 'Outside surge areas' : hazard.surgeLabel}
            </span>
          )}
          {hazard?.lowLying && (
            <span className="insp-chip tone-warning">
              <span className="insp-chip-dot" aria-hidden="true" />
              Below {hazard.lowLyingM} m elevation
            </span>
          )}
          {heightSource && (
            <span className="insp-chip" title="Where the height comes from">
              Height {heightSource === 'floors' ? 'from floors' : heightSource}
            </span>
          )}
          {(facility?.school || facility?.hospital) && firstSeen && firstSeen.code > 0 && (
            <span className="insp-chip" title="First year seen in satellite imagery (Open Buildings 2.5D Temporal)">
              Built {firstSeen.label}
            </span>
          )}
          {socio && socio.households > 0 && (
            <>
              <span className="insp-chip" title="Residents divided by the LGU's average household size (NOSEPT 2022). An estimate.">
                ≈ {socio.households < 10 ? socio.households.toFixed(1) : Math.round(socio.households)} households
              </span>
              <span
                className={`insp-chip tone-${socio.carShare >= 0.2 ? 'good' : socio.carShare >= 0.05 ? 'warning' : 'none'}`}
                title="Estimated share of households here with a car (LTO 2021 registrations spread by poverty and zonal value)"
              >
                <span className="insp-chip-dot" aria-hidden="true" />
                {pct0(socio.carShare)} own a car
              </span>
              <span className={`insp-chip tone-${POVERTY_TONE(socio.poverty) ?? 'none'}`} title="Likelihood a household here is below the poverty line (PSA 2018 small-area estimate for the LGU, tilted by zonal value)">
                <span className="insp-chip-dot" aria-hidden="true" />
                Poverty likelihood {pct0(socio.poverty)}
              </span>
              <span className={`insp-chip tone-${socio.pipedWater >= 0.5 ? 'good' : 'warning'}`} title="Likelihood of a level-3 piped connection to the house (PHO 2021 LGU share, tilted by density)">
                <span className="insp-chip-dot" aria-hidden="true" />
                Piped water {socio.pipedWater >= 0.5 ? 'likely' : 'unlikely'}
              </span>
            </>
          )}
        </div>

        {socio && socio.households > 0 && (() => {
          const brgyName = population?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : null);
          const bi = brgyName && socioMeta ? socioMeta.barangays.indexOf(brgyName) : -1;
          const brgy = bi >= 0 ? socioMeta?.perBarangay[bi] ?? null : null;
          return (
            <ChartCard
              title={brgy ? 'Households here vs the barangay' : 'Households here by vehicle'}
              note="Estimate from NOSEPT 2022 province and LGU tables (LTO 2021 registrations, PSA 2018 poverty), not a survey of this building."
            >
              <StackBar
                ariaLabel="Share of households by vehicle ownership"
                series={VEHICLE_SERIES}
                colors={[NEUTRAL.other, MODE_COLORS.motorcycle, MODE_COLORS.car]}
                rows={[
                  { label: 'This building', values: [socio.noVehicleShare, socio.motoOnlyShare, socio.carShare] },
                  ...(brgy ? [{ label: brgyName ?? 'Barangay', values: [brgy.noVehicleShare, brgy.motoShare, brgy.carShare] }] : []),
                ]}
              />
            </ChartCard>
          );
        })()}

        {mainPop && mainPop.residents >= 0.5 && (
          <ChartCard title="Residents by age" note="The barangay's age mix applied to this building.">
            <BarList
              ariaLabel="Estimated residents by age band"
              items={mainPop.byAge.map((a) => ({ label: a.label, value: a.count, display: a.count < 10 ? a.count.toFixed(1) : String(Math.round(a.count)) }))}
            />
          </ChartCard>
        )}

        {view?.years && firstSeen && (
          <ChartCard
            title={`Year built, buildings in ${view.name}`}
            note={firstSeen.code > 0 ? <>Highlighted: this building ({firstSeen.label}).</> : 'This building has no satellite signal.'}
          >
            <Columns
              ariaLabel={`Buildings in ${view.name} by year first seen`}
              items={view.years.map((y) => ({ label: shortYear(y.label), value: y.value, display: `${y.value.toLocaleString()} buildings` }))}
              highlight={firstSeen.code > 0 ? firstSeen.code - 1 : undefined}
            />
          </ChartCard>
        )}

        {valueEst && (
          <ChartCard title={`Property value, ${formatPhp(valueEst.total)}`}>
            <StackBar
              ariaLabel="Estimated value: land and structure"
              series={['Land', 'Structure']}
              rows={[{ label: 'Value', values: [valueEst.landValue, valueEst.structureValue] }]}
              format={(v) => formatPhp(v)}
            />
          </ChartCard>
        )}

        {electricity && (electricity.lightscore !== null || view?.electricity) && (
          <ChartCard
            title="Night light"
            note={[
              electricity.nightsLit !== null ? `${Math.round(electricity.nightsLit * 100)}% of 2020 nights lit` : null,
              electricity.distanceToLitM !== null && electricity.distanceToLitM > 0 ? `${(electricity.distanceToLitM / 1000).toFixed(1)} km to a lit area` : null,
              electricity.litSince,
            ]
              .filter(Boolean)
              .join(' · ')}
          >
            {electricity.lightscore !== null && (
              <ScaleMarker
                ariaLabel={`Light score ${electricity.lightscore.toFixed(2)} on a 0 to 1 scale`}
                value={electricity.lightscore}
                marks={[
                  { at: 0.2, label: 'dark' },
                  { at: 0.5, label: 'lit' },
                ]}
              />
            )}
            {view?.electricity && (
              <ShareLines
                ariaLabel={`Share of ${view.name}'s buildings lit each year`}
                years={view.electricity.litShare.map((p) => p.year)}
                series={[
                  { name: view.name, values: view.electricity.litShare.map((p) => p.share) },
                  { name: 'LGU', values: view.electricity.lguLitShare.map((p) => p.share) },
                ]}
              />
            )}
          </ChartCard>
        )}

        {view && compareRows.length > 0 && (
          <ChartCard title={`Compared with ${view.name}`} note="Barangay figures: residents per home, mean height, median zonal value.">
            <CompareBars
              ariaLabel={`This building compared with the typical building in ${view.name}`}
              names={['This building', 'Barangay']}
              rows={compareRows.map((r) => ({
                label: r.label,
                a: r.building,
                b: r.barangay,
                format: (v) => (r.label.startsWith('Zonal') ? `₱${compact(v)}` : `${v < 10 ? v.toFixed(1) : Math.round(v)}${r.unit}`),
              }))}
            />
          </ChartCard>
        )}

        {tripStat && (tripStat.out > 0 || tripStat.in > 0) && (
          <div className="insp-chips">
            <span className="insp-chip">
              Sim trips: {tripStat.out.toLocaleString()} out · {tripStat.in.toLocaleString()} in over {tripStat.hours.toFixed(1)} h
            </span>
          </div>
        )}

        {poiSection}
      </>
    );
  }

  // ---- Details ----
  const entries = Object.entries(props).filter(([, v]) => v !== null && v !== undefined && v !== '');
  const g = landUseGroup(bclass);
  const v = zonal?.valuation;
  return (
    <>
      <DetailSection title="Physical">
        <KvTable
          rows={[
            ['Class', bclass ? formatClassLabel(bclass) : '–'],
            ['Height', height !== null ? `${height.toFixed(1)} m (${heightSource ?? 'unknown source'})` : '–'],
            ['Floors', floors !== null ? String(floors) : floorsUsed !== null ? `≈ ${floorsUsed} (height ÷ 3.2 m)` : '–'],
            ['Footprint', area !== null ? formatArea(area) : '–'],
            ['Floor area (est.)', area !== null && floorsUsed !== null ? formatArea(area * floorsUsed) : '–'],
            ['Ground elevation', groundElevation !== null ? formatElevation(groundElevation) : '–'],
            ['Roof above sea level', groundElevation !== null && height !== null ? `≈ ${(groundElevation + height).toFixed(1)} m` : '–'],
            [
              'Location',
              coords ? (
                <a
                  className="poi-link"
                  href={`https://www.google.com/maps/search/?api=1&query=${coords[1].toFixed(6)},${coords[0].toFixed(6)}`}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {coords[1].toFixed(5)}, {coords[0].toFixed(5)} <ExternalLink size={10} />
                </a>
              ) : (
                '–'
              ),
            ],
          ]}
        />
      </DetailSection>

      {(population || populationWp) && (
        <DetailSection title="Residents (estimates)">
          <KvTable
            rows={[
              ['Barangay', population?.barangay ?? '–'],
              ['Census-matched (PSA 2020)', population ? fmtResidents(population.residents) : '–'],
              ['WorldPop 2020', populationWp ? fmtResidents(populationWp.residents) : '–'],
              ...(view?.residentsPerHome ? [['Barangay residents per home', view.residentsPerHome.toFixed(1)]] : []),
            ]}
          />
          {mainPop && mainPop.residents >= 0.5 && (
            <KvTable columns={['Age', 'Residents']} rows={mainPop.byAge.map((a) => [a.label, a.count < 10 ? a.count.toFixed(1) : String(Math.round(a.count))])} />
          )}
        </DetailSection>
      )}

      {zonal && (
        <DetailSection title="Property value (estimate)">
          <KvTable
            rows={[
              ['Zonal value', `${formatPhpFull(zonal.value)}/m²`],
              ['Matched to', `${zonal.tierLabel}${zonal.street ? ` (${zonal.street})` : ''}`],
              ['Land use group', g],
              ...(valueEst && v
                ? [
                    ['Lot area', `${Math.round(area ?? 0).toLocaleString('en-PH')} m² ÷ ${v.coverage[g]} coverage = ${Math.round(valueEst.lotAreaM2).toLocaleString('en-PH')} m²`],
                    ['Land', `${Math.round(valueEst.lotAreaM2).toLocaleString('en-PH')} m² × ${formatPhpFull(zonal.value)} = ${formatPhpFull(valueEst.landValue)}`],
                    ['Structure', `${Math.round(area ?? 0).toLocaleString('en-PH')} m² × ${valueEst.floors} floors × ${formatPhpFull(v.costPerM2[g])}/m² = ${formatPhpFull(valueEst.structureValue)}`],
                    ['Total', formatPhpFull(valueEst.total)],
                  ]
                : []),
            ]}
          />
          {v && (
            <p className="insp-chart-note">
              {v.note} {v.costSource} Zonal values are BIR tax floors, not market prices.
            </p>
          )}
        </DetailSection>
      )}

      {electricity && (
        <DetailSection title="Electricity (night lights, HREA 2020)">
          <KvTable
            rows={[
              ['Class', electricity.label],
              ['Light score', electricity.lightscore !== null ? electricity.lightscore.toFixed(2) : 'No settlement pixel'],
              ['Nights lit (2020)', electricity.nightsLit !== null ? `${Math.round(electricity.nightsLit * 100)}%` : '–'],
              ['Lit since', electricity.litSince ?? '–'],
              [
                'Distance to a lit area',
                electricity.distanceToLitM === null
                  ? 'Over 25 km'
                  : electricity.distanceToLitM <= 0
                    ? 'Inside a lit area'
                    : `${(electricity.distanceToLitM / 1000).toFixed(1)} km`,
              ],
            ]}
          />
          <p className="insp-chart-note">VIIRS pixels are about 500 m and HREA ends in 2020; homes with a few bulbs or solar can look dark.</p>
        </DetailSection>
      )}

      {facility?.school && (
        <DetailSection title={`School: ${facility.school.name} (estimate)`}>
          <KvTable
            rows={[
              ...Object.entries(facility.school.enrolment).map(([lv, n]) => [
                SCHOOL_LEVEL_LABELS[lv] ?? lv,
                `${(n ?? 0).toLocaleString()} pupils`,
              ]),
              ['Total', `${facility.school.total.toLocaleString()} pupils`],
              ['Buildings on the campus', String(facility.school.buildings.length)],
            ]}
          />
          <p className="insp-chart-note">
            The LGU&apos;s DepEd enrolment (NOSEPT 2022) split over its schools by level and building size; the school&apos;s own
            roll may differ. Sources: {Array.from(new Set(Object.values(facility.school.source))).join('; ')}.
          </p>
        </DetailSection>
      )}

      {facility?.hospital && (
        <DetailSection title={`Hospital: ${facility.hospital.name}`}>
          <KvTable
            rows={[
              ['Level', facility.hospital.level ?? '–'],
              ['Ownership', facility.hospital.ownership ?? '–'],
              ['Beds', String(facility.hospital.beds)],
            ]}
          />
          <p className="insp-chart-note">Beds: {facility.hospital.beds_source}.</p>
        </DetailSection>
      )}

      {socio && socio.households > 0 && (
        <DetailSection title="Households (estimate, NOSEPT 2022)">
          <KvTable
            rows={[
              ['Households', socio.households < 10 ? socio.households.toFixed(1) : String(Math.round(socio.households))],
              ['Cars', socio.cars.toFixed(socio.cars < 1 ? 2 : 1)],
              ['Motorcycles', socio.motorcycles.toFixed(socio.motorcycles < 1 ? 2 : 1)],
              [
                'Households by vehicle',
                `${Math.round(socio.carShare * 100)}% car · ${Math.round(socio.motoOnlyShare * 100)}% motorcycle only · ${Math.round(socio.noVehicleShare * 100)}% none`,
              ],
              ['Likely below the poverty line', `${Math.round(socio.poverty * 100)}%`],
              ['Piped water to the house (level 3)', `${Math.round(socio.pipedWater * 100)}%`],
              ['Basic sanitation', `${Math.round(socio.sanitation * 100)}%`],
            ]}
          />
          <p className="insp-chart-note">
            Modelled, not surveyed: LGU totals from the province&apos;s 2022 socio-economic profile (LTO 2021 registrations, PSA 2018
            poverty, PHO 2021 water and sanitation) spread over homes by residents, BIR zonal value and barangay density.
          </p>
        </DetailSection>
      )}

      {(firstSeen || hazard || tripStat) && (
        <DetailSection title="History, hazard and simulation">
          <KvTable
            rows={[
              ...(firstSeen
                ? [
                    ['First seen (satellite)', firstSeen.code === 0 ? 'No signal in 2023' : firstSeen.label],
                    ['2023 height (satellite)', firstSeen.height2023 !== null ? `${firstSeen.height2023.toFixed(1)} m` : '–'],
                  ]
                : []),
              ...(hazard
                ? [
                    ['Storm surge', hazard.surgeLevel === 0 ? 'Not reached' : hazard.surgeLabel],
                    ['Low-lying', hazard.lowLying ? `Yes, below ${hazard.lowLyingM} m` : 'No'],
                  ]
                : []),
              ...(tripStat ? [['Sim trips out / in', `${tripStat.out.toLocaleString()} / ${tripStat.in.toLocaleString()} (${tripStat.hours.toFixed(1)} sim h)`]] : []),
            ]}
          />
        </DetailSection>
      )}

      {poiSection}

      {gersId && (
        <DetailSection title="Feature ID">
          <div className="insp-id-row">
            <code title={gersId}>{gersId}</code>
            <button type="button" className="btn" onClick={() => void handleCopyId()} aria-label="Copy feature ID">
              {copiedId ? <Check size={13} /> : <Copy size={13} />}
              {copiedId ? 'Copied' : 'Copy'}
            </button>
          </div>
        </DetailSection>
      )}

      <DetailSection title={`All attributes (${entries.length})`}>
        <KvTable rows={entries.map(([k, val]) => [k, formatPropValue(val)])} />
      </DetailSection>
    </>
  );
}
