/**
 * Building inspector: key numbers, status chips and small charts in Overview; every value and the
 * property-value computation as tables in Details.
 */
import { Check, Copy, ExternalLink, Pencil, Plus, Scissors, Store, Tag, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTwinStore } from '../../layers/registry';
import { setBuildingLabeled, useLabeledBuildingIds } from '../../layers/mapLabels';
import {
  beginEditBuilding,
  beginSplitBuilding,
  quickDeleteBuilding,
  revertRecord,
  setBuildingDrawTool,
  setPlaceBuildingMode,
} from '../../records/store';
import type { RecordEnvelope } from '../../records/types';
import { Tooltip } from '../Tooltip';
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
import { FLOOR_RULE_TEXT, loadBuildingFloors, lookupBuildingFloors, type BuildingFloors } from '../../utils/buildingFloors';
import {
  isHabitableBuildingClass,
  loadBuildingPopulation,
  lookupBuildingPopulation,
  type BuildingPopulation,
} from '../../utils/buildingPopulation';
import {
  estimateBuildingValue,
  landUseGroup,
  loadBuildingSmv,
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
import { useRecordsState } from '../../records/store';
import { DATA_BASE } from '../../utils/appBase';
import { loadPowerPoints, nearestPower, type NearestPower } from '../../reports/energy';
import { loadPowerUse } from '../../utils/buildingPower';
import { DISTRICTS } from '../../indicators/groupings';
import { useLatestMayor } from './ElectionPanels';
import { POWER_FUEL_LABELS } from '../../theme/palette';
import { POP_LABEL } from '../../utils/censusSource';
import { streetSmv, streetSmvText, useSmvFile } from '../../utils/useStreetSmv';
import { setValuationBasis, useValuationBasis, VALUATION_BASIS_LABEL, type ValuationBasis } from '../../utils/valuationBasis';

const gersIndexCache = new WeakMap<MobilityBuildings, Map<string, number>>();

type Tone = TileProps['tone'];
interface AreaFigures {
  utility?: { id: string; mwh: number; year: number } | null;
}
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
  /** The saved record for a new or edited building (absent for an untouched baseline building). */
  record?: RecordEnvelope | null;
  /** A building about to be placed: the form creates it, there is nothing to show yet. */
  createMode?: boolean;
  barangay?: string;
  onSaved?: (record: RecordEnvelope) => void;
  /** After the building is deleted or reverted. */
  onDeleted?: () => void;
}


interface BuildingActionsProps {
  gersId: string | null;
  record: RecordEnvelope | null;
  props: Record<string, unknown>;
  coords: [number, number] | null;
  barangay?: string;
  bclass: string | null;
  floors: number | null;
  heightM: number | null;
  footprintM2: number | null;
  onDeleted?: () => void;
  enableEditing: () => void;
}

/**
 * Create / edit shape / split / delete for the building on show, as icon buttons. Buildings that have a
 * saved footprint start the tool on that shape at once; baseline buildings ask for a click on the map, since
 * their outline is not carried in the inspector.
 */
function BuildingActions({
  gersId,
  record,
  coords,
  barangay,
  bclass,
  floors,
  heightM,
  footprintM2,
  onDeleted,
  enableEditing,
}: BuildingActionsProps) {
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'revert' | 'delete' | null>(null);
  const footprint = record?.footprint && record.footprint.length >= 4 ? record.footprint : null;
  const isCustom = record?.entityType === 'custom_building';
  const baselineId = record?.targetId ?? gersId;
  // A building you added is deleted. A baseline building is demolished (hidden); if you have edited it you can
  // also undo those edits and get the original back.
  const deleteLabel = isCustom ? 'Delete building' : 'Demolish (hide) building';
  const revertLabel = 'Undo edits';

  useEffect(() => {
    setConfirming(null);
    setNote(null);
  }, [gersId, record?.id]);

  const startShape = (tool: 'edit' | 'split') => {
    enableEditing();
    if (footprint) {
      const ring = footprint.slice(0, -1);
      const input = {
        recordId: record?.id ?? null,
        baselineId: record?.targetId ?? gersId,
        ring,
        bclass: record?.payload.actualClass ?? bclass ?? undefined,
        floors: record?.payload.actualFloors ?? floors ?? undefined,
        heightM: record?.payload.actualHeightM ?? heightM ?? undefined,
        barangay,
        label: record?.payload.label,
      };
      if (tool === 'edit') beginEditBuilding(input);
      else beginSplitBuilding(input);
      setNote(tool === 'edit' ? 'Drag the corners, then Save Shape at the top of the map.' : 'Click two points across the building.');
    } else {
      setBuildingDrawTool(tool);
      setNote(
        record && isCustom
          ? 'This building was placed as a point, so it has no outline. Draw one with the Draw tool.'
          : `Click the building on the map to ${tool === 'edit' ? 'reshape' : 'split'} it.`
      );
    }
  };

  const doConfirmed = async () => {
    const action = confirming;
    setConfirming(null);
    if (action === 'revert' || (action === 'delete' && isCustom)) {
      if (record) await revertRecord(record.id);
    } else if (baselineId && coords) {
      await quickDeleteBuilding({
        baselineId,
        coords,
        barangay,
        bclass: bclass ?? undefined,
        floors: floors ?? undefined,
        heightM: heightM ?? undefined,
        footprintM2: footprintM2 ?? undefined,
      });
    }
    onDeleted?.();
  };

  const btn = (label: string, hint: string, Icon: typeof Pencil, onClick: () => void, danger = false, disabled = false) => (
    <Tooltip content={<><strong>{label}</strong>{hint}</>} side="bottom">
      <button
        type="button"
        className={`insp-action-btn ${danger ? 'danger' : ''}`}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon size={15} aria-hidden="true" />
      </button>
    </Tooltip>
  );

  return (
    <div className="insp-actions" role="toolbar" aria-label="Building actions">
      <div className="insp-actions-row">
        {btn('Edit shape', 'Drag the corners, add midpoints and set height.', Pencil, () => startShape('edit'))}
        {btn('Split', 'Cut this building in two along a line.', Scissors, () => startShape('split'))}
        {btn(
          'Add a building',
          'Click the map to place a new building. You can also use the draw tool in the palette.',
          Plus,
          () => {
            enableEditing();
            setPlaceBuildingMode(true);
            setNote('Click the map where the new building goes.');
          }
        )}
        {record && !isCustom && btn(revertLabel, 'Remove your saved changes and show the original building.', Undo2, () => setConfirming('revert'))}
        {btn(deleteLabel, isCustom ? 'Removes this building you added.' : 'Hides it from the map. You can bring it back from the Records table.', Trash2, () => setConfirming('delete'), true)}
      </div>
      {confirming && (
        <div className="insp-confirm" role="alert">
          <span>{confirming === 'revert' ? revertLabel : deleteLabel}?</span>
          <button type="button" className="btn btn-danger" onClick={() => void doConfirmed()}>
            Yes
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)}>
            Cancel
          </button>
        </div>
      )}
      {note && <p className="insp-actions-note">{note}</p>}
    </div>
  );
}

export function BuildingInspector({
  mode,
  props,
  gersId,
  place,
  coords,
  groundElevation,
  highlightedPoiId,
  record = null,
  createMode = false,
  barangay,
  onSaved,
  onDeleted,
}: BuildingInspectorProps) {
  const { buildingPois, populationSource, toggleLayer } = useTwinStore();
  const { byTargetId } = useRecordsState();
  const existingOverlay = gersId ? byTargetId[gersId] ?? null : null;
  const [zonal, setZonal] = useState<BuildingZonalEstimate | null>(null);
  const [smvEst, setSmvEst] = useState<BuildingZonalEstimate | null>(null);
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
  const [power, setPower] = useState<NearestPower | null>(null);
  const [floorEst, setFloorEst] = useState<BuildingFloors | null>(null);
  /** Figures published for the building's LGU, utility and district (never split onto buildings). */
  const [areaFig, setAreaFig] = useState<AreaFigures | null>(null);
  const [lguPupils, setLguPupils] = useState<number | null>(null);
  const mayor = useLatestMayor(place);

  // Nearest power plant and substation (straight line) from the province power layer.
  useEffect(() => {
    setPower(null);
    if (!coords) return;
    let live = true;
    void loadPowerPoints(DATA_BASE).then((pts) => {
      if (live && pts) setPower(nearestPower(pts, coords[0], coords[1]));
    });
    return () => {
      live = false;
    };
  }, [coords]);

  useEffect(() => {
    setZonal(null);
    setSmvEst(null);
    setFloorEst(null);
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
    void loadBuildingZonal(DATA_BASE, place).then((t) => live && t && setZonal(lookupBuildingZonal(t, gersId)));
    void loadBuildingSmv(DATA_BASE, place).then((t) => live && t && setSmvEst(lookupBuildingZonal(t, gersId)));
    void loadBuildingPopulation(DATA_BASE, 'psa', place).then((t) => live && t && setPopulation(lookupBuildingPopulation(t, gersId)));
    void loadBuildingPopulation(DATA_BASE, 'worldpop', place).then((t) => live && t && setPopulationWp(lookupBuildingPopulation(t, gersId)));
    void loadBuildingElectrification(DATA_BASE, place).then((t) => live && t && setElectricity(lookupBuildingElectrification(t, gersId)));
    void loadBuildingFirstSeen(DATA_BASE, place).then((t) => live && t && setFirstSeen(lookupBuildingFirstSeen(t, gersId)));
    void loadBuildingSocio(DATA_BASE, place).then((t) => {
      if (!live || !t) return;
      setSocio(lookupBuildingSocio(t, gersId));
      setSocioMeta(t.meta);
    });
    void loadFacilityCapacity(DATA_BASE, place).then((t) => {
      if (!live || !t) return;
      setFacility(lookupFacility(t, gersId));
      setLguPupils(Object.values(t.schools).reduce((a, sc) => a + sc.total, 0));
    });
    void loadBuildingHazard(DATA_BASE, place).then((t) => live && t && setHazard(lookupBuildingHazard(t, gersId)));
    void loadBuildingFloors(DATA_BASE, place).then((t) => live && t && setFloorEst(lookupBuildingFloors(t, gersId)));
    void loadPowerUse(DATA_BASE).then((use) => {
      if (!live) return;
      const id = use?.lgus[place]?.utility ?? null;
      const u = id ? use?.utilities[id] : undefined;
      setAreaFig((a) => ({ ...(a ?? {}), utility: id && u ? { id, mwh: u.mwh.reduce((x, y) => x + y, 0), year: u.year } : null }));
    });
    return () => {
      live = false;
    };
  }, [gersId, place]);

  useEffect(() => {
    setAreaFig(null);
    setLguPupils(null);
  }, [place]);

  useEffect(() => {
    let live = true;
    void loadBarangayBundle(DATA_BASE, place).then((b) => live && setBundle(b));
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
  // Original (baseline) values, then your saved edits on top: the whole inspector shows the edited building.
  const savedRecord = record ?? existingOverlay;
  const edit = savedRecord && savedRecord.op !== 'delete' ? savedRecord.payload : null;
  const baseClass = typeof props.bclass === 'string' && props.bclass.trim() ? props.bclass : host?.bclass ?? null;
  const baseHeight = num(props.effective_height) ?? num(props.height) ?? host?.effective_height ?? null;
  const baseFloors = num(props.num_floors) ?? host?.num_floors ?? null;
  const baseArea = num(props.area_m2) ?? host?.area_m2 ?? null;
  // Floors: a mapped count first, then the rule-based estimate (building_floors.bin), then height / 3.2 m.
  const estFloors = baseFloors === null ? floorEst?.floors ?? null : null;
  const baseFloorsUsed = baseFloors ?? estFloors ?? (baseHeight !== null ? Math.max(1, Math.round(baseHeight / 3.2)) : null);

  const bclass = edit?.actualClass ?? baseClass;
  const floors = edit?.actualFloors ?? baseFloors;
  const height = edit?.actualHeightM ?? (edit?.actualFloors != null ? edit.actualFloors * 3.2 : baseHeight);
  const area = edit?.footprintM2 ?? baseArea;
  const heightSource = (edit?.actualHeightM != null || edit?.actualFloors != null
    ? 'edited'
    : (props.height_source ?? host?.height_source)) as string | undefined;
  const heightEditedHere = edit?.actualHeightM != null && edit?.actualFloors == null;
  const floorsUsed = floors ?? (heightEditedHere || estFloors === null ? (height !== null ? Math.max(1, Math.round(height / 3.2)) : null) : estFloors);
  const smvFile = useSmvFile(place);
  // Proposed SMV for this building (building_smv.bin): its street's row for shops, the barangay's subdivision median
  // for houses. The street detail (sub-class, change since 2017) comes from the schedule itself.
  const smvAvail = smvEst && smvEst.value > 0 ? smvEst : null;
  const smvStreet = smvAvail?.street ? streetSmv(smvFile, smvAvail.street, population?.barangay) : null;
  const basisPref = useValuationBasis();
  const basis: ValuationBasis = basisPref === 'smv' && smvAvail ? 'smv' : 'bir';
  const zonalEff = zonal && edit?.smvPerM2 != null ? { ...zonal, value: edit.smvPerM2, tierLabel: 'Your zonal value', street: null } : zonal;
  // The land value the estimate uses: your own value when you entered one, else the chosen basis.
  const landEst = edit?.smvPerM2 != null ? zonalEff : basis === 'smv' ? smvAvail : zonal;
  const valueEst = landEst && area !== null ? estimateBuildingValue(landEst, bclass, area, floorsUsed) : null;
  const valueBir = zonal && area !== null ? estimateBuildingValue(zonal, bclass, area, floorsUsed) : null;
  const valueSmv = smvAvail && area !== null ? estimateBuildingValue(smvAvail, bclass, area, floorsUsed) : null;
  const basisLabel = edit?.smvPerM2 != null ? 'your value' : VALUATION_BASIS_LABEL[basis];
  /** " (edited, was X)" for a field you changed from the original. */
  const wasNote = (changed: boolean, was: string) => (changed ? ` · edited, was ${was}` : '');
  const classEdited = Boolean(edit?.actualClass && edit.actualClass !== baseClass);
  const heightEdited = height !== null && baseHeight !== null && Math.abs(height - baseHeight) > 0.05;
  const floorsEdited = edit?.actualFloors != null && edit.actualFloors !== baseFloorsUsed;
  const areaEdited = edit?.footprintM2 != null && baseArea !== null && Math.abs(edit.footprintM2 - baseArea) > 0.5;
  const zonalEdited = Boolean(zonal && edit?.smvPerM2 != null && edit.smvPerM2 !== zonal.value);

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
        zonal: zonalEff?.value ?? null,
        commercial: landUseGroup(bclass) === 'commercial',
      })
    : [];

  const buildingNameBase =
    (typeof props.name === 'string' && props.name.trim()) || host?.name || null;
  const labeledIds = useLabeledBuildingIds();
  const nameShown = Boolean(gersId && labeledIds.includes(gersId));
  const buildingName =
    (typeof props.name === 'string' && props.name.trim()) ||
    (typeof props.label === 'string' && props.label.trim()) ||
    host?.name ||
    '';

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
        {gersId && buildingName && (
          <label className="insp-label-toggle">
            <span>
              <Tag size={12} aria-hidden="true" /> Show name on map
            </span>
            <input
              type="checkbox"
              switch=""
              checked={nameShown}
              aria-label={`Show the name "${buildingName}" on the map`}
              onChange={(e) => setBuildingLabeled(gersId, e.target.checked)}
            />
          </label>
        )}
        {!createMode && (gersId || record) && (
          <BuildingActions
            gersId={gersId}
            record={record}
            props={props}
            coords={coords}
            barangay={barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
            bclass={bclass}
            floors={floorsUsed}
            heightM={height}
            footprintM2={area}
            onDeleted={onDeleted}
            enableEditing={() => {
              toggleLayer('records-overlay', true);
              toggleLayer('buildings', true);
            }}
          />
        )}
        {(gersId || record || createMode) && (
          <BuildingCrudForm
            mode={createMode ? 'create' : record?.entityType === 'custom_building' ? 'custom' : 'overlay'}
            place={place}
            barangay={barangay ?? population?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
            targetId={gersId}
            coords={coords}
            baseline={{
              name: buildingNameBase,
              bclass: baseClass,
              floors: baseFloorsUsed,
              heightM: baseHeight,
              footprintM2: baseArea,
              zonalPerM2: zonal?.value ?? null,
            }}
            existingRecord={record ?? existingOverlay}
            defaultExpanded={Boolean(record) || createMode}
            onSaved={onSaved}
            onReverted={onDeleted}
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
            title={`Census-matched: this building's share of the barangay's ${POP_LABEL} count, weighted by WorldPop's 100 m grid and the home's floor area (barangay totals equal the census). WorldPop: the 100 m cell's people split among its homes.`}
          />
          <StatTile
            label="Height"
            value={height === null ? '–' : `${height.toFixed(1)} m`}
            sub={[
              floors !== null ? `${floors} floors` : floorsUsed !== null ? `≈ ${floorsUsed} floors` : null,
              area !== null ? formatArea(area) : null,
              heightEdited || floorsEdited || areaEdited ? 'edited' : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
          <StatTile
            label="Est. value"
            value={valueEst ? formatPhp(valueEst.total) : '–'}
            sub={landEst ? `₱${landEst.value.toLocaleString('en-PH')}/m² land · ${basisLabel}${zonalEdited ? ' · edited' : ''}` : 'No zonal value here'}
            title={`Land (lot area × ${basis === 'smv' ? 'proposed 2028 SMV' : 'BIR zonal value'}) plus structure (floor area × build cost). A rough estimate, not a market price.`}
          />
          {facility?.school ? (
            <StatTile
              label="School"
              value={levelText(facility.school.enrolment)}
              sub={lguPupils ? `LGU enrolment ${lguPupils.toLocaleString()} (DepEd)` : 'Enrolment is published per LGU'}
              title="Levels from the school's name. DepEd enrolment is published per LGU (NOSEPT 2022), not per school."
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
            </>
          )}
        </div>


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
          <ChartCard
            title={`Property value, ${formatPhp(valueEst.total)}`}
            note={valueBir && valueSmv ? `Land priced with the ${basisLabel}. SMV values are proposed, not yet adopted.` : undefined}
          >
            {valueBir && valueSmv && edit?.smvPerM2 == null && <ValuationBasisToggle basis={basis} />}
            <StackBar
              ariaLabel="Estimated value: land and structure"
              series={['Land', 'Structure']}
              rows={
                valueBir && valueSmv && edit?.smvPerM2 == null
                  ? [
                      { label: 'BIR zonal', values: [valueBir.landValue, valueBir.structureValue] },
                      { label: 'SMV 2028', values: [valueSmv.landValue, valueSmv.structureValue] },
                    ]
                  : [{ label: 'Value', values: [valueEst.landValue, valueEst.structureValue] }]
              }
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
      {(gersId || record) && (
        <DetailSection title="Edit building record">
          <p className="insp-chart-note" style={{ marginTop: 0 }}>
            Change what the map shows for this building: name, class, floors, height, footprint, zonal value, owner, tax and
            permit status. Calculated figures below (residents, value, hazard) update from your edits. The original is kept,
            so you can always undo.
          </p>
          <BuildingCrudForm
            mode={record?.entityType === 'custom_building' ? 'custom' : 'overlay'}
            place={place}
            barangay={barangay ?? population?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
            targetId={gersId}
            coords={coords}
            baseline={{
              name: buildingNameBase,
              bclass: baseClass,
              floors: baseFloorsUsed,
              heightM: baseHeight,
              footprintM2: baseArea,
              zonalPerM2: zonal?.value ?? null,
            }}
            existingRecord={savedRecord}
            defaultExpanded
            onSaved={onSaved}
            onReverted={onDeleted}
          />
        </DetailSection>
      )}

      <DetailSection title="Physical">
        <KvTable
          rows={[
            ['Class', `${bclass ? formatClassLabel(bclass) : '–'}${wasNote(classEdited, baseClass ? formatClassLabel(baseClass) : '–')}`],
            ['Height', height !== null ? `${height.toFixed(1)} m (${heightSource ?? 'unknown source'})${wasNote(heightEdited, `${baseHeight?.toFixed(1)} m`)}` : '–'],
            ['Floors', `${floors !== null ? String(floors) : floorsUsed !== null ? `≈ ${floorsUsed} (${!heightEditedHere && estFloors !== null && floorEst ? FLOOR_RULE_TEXT[floorEst.rule] ?? floorEst.rule : 'height ÷ 3.2 m'})` : '–'}${wasNote(floorsEdited, String(baseFloorsUsed ?? '–'))}`],
            ['Footprint', `${area !== null ? formatArea(area) : '–'}${wasNote(areaEdited, baseArea !== null ? formatArea(baseArea) : '–')}`],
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
              [`Census-matched (${POP_LABEL})`, population ? fmtResidents(population.residents) : '–'],
              ['WorldPop 2020', populationWp ? fmtResidents(populationWp.residents) : '–'],
              ...(view?.residentsPerHome ? [['Barangay residents per home', view.residentsPerHome.toFixed(1)]] : []),
            ]}
          />
          {mainPop && mainPop.residents >= 0.5 && (
            <KvTable columns={['Age', 'Residents']} rows={mainPop.byAge.map((a) => [a.label, a.count < 10 ? a.count.toFixed(1) : String(Math.round(a.count))])} />
          )}
        </DetailSection>
      )}

      {(zonalEff || smvAvail) && (
        <DetailSection title="Property value (estimate)">
          {zonal && smvAvail && edit?.smvPerM2 == null && <ValuationBasisToggle basis={basis} />}
          <KvTable
            rows={[
              ...(zonalEff
                ? [
                    [
                      edit?.smvPerM2 != null ? 'Your zonal value' : 'BIR zonal value',
                      `${formatPhpFull(zonalEff.value)}/m² · ${zonalEff.tierLabel}${zonalEff.street ? ` (${zonalEff.street})` : ''}`,
                    ],
                  ]
                : []),
              ...(smvAvail
                ? [
                    [
                      'Proposed 2028 SMV',
                      smvStreet
                        ? `${streetSmvText(smvStreet)} · ${smvAvail.tierLabel}`
                        : `${formatPhpFull(smvAvail.value)}/m² · ${smvAvail.tierLabel}${smvAvail.street ? ` (${smvAvail.street})` : ''} (proposed)`,
                    ],
                  ]
                : []),
              ['Land use group', g],
              ...(valueEst && v && landEst
                ? [
                    ['Lot area', `${Math.round(area ?? 0).toLocaleString('en-PH')} m² ÷ ${v.coverage[g]} coverage = ${Math.round(valueEst.lotAreaM2).toLocaleString('en-PH')} m²`],
                    [`Land (${basisLabel})`, `${Math.round(valueEst.lotAreaM2).toLocaleString('en-PH')} m² × ${formatPhpFull(landEst.value)} = ${formatPhpFull(valueEst.landValue)}`],
                    ['Structure', `${Math.round(area ?? 0).toLocaleString('en-PH')} m² × ${valueEst.floors} floors × ${formatPhpFull(v.costPerM2[g])}/m² = ${formatPhpFull(valueEst.structureValue)}`],
                    ['Total', formatPhpFull(valueEst.total)],
                  ]
                : []),
              ...(valueBir && valueSmv && edit?.smvPerM2 == null
                ? [
                    [
                      basis === 'smv' ? 'Total on BIR zonal' : 'Total on SMV 2028',
                      (() => {
                        const other = basis === 'smv' ? valueBir : valueSmv;
                        const pct = ((other.total - (valueEst?.total ?? 0)) / Math.max(1, valueEst?.total ?? 1)) * 100;
                        return `${formatPhpFull(other.total)} (${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%)`;
                      })(),
                    ],
                  ]
                : []),
            ]}
          />
          {v && (
            <p className="insp-chart-note">
              {v.note} {v.costSource} Zonal values are BIR tax floors, not market prices.
              {smvAvail ? ' SMV values are the city\'s proposed 2028 schedule, not yet adopted; houses take their barangay\'s residential subdivision median.' : ''}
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
        <DetailSection title={`School: ${facility.school.name}`}>
          <KvTable
            rows={[
              ['Levels', Object.keys(facility.school.enrolment).map((lv) => SCHOOL_LEVEL_LABELS[lv] ?? lv).join(', ') || '–'],
              ['Buildings on the campus', String(facility.school.buildings.length)],
              ...(lguPupils ? [['LGU enrolment (all schools)', `${lguPupils.toLocaleString()} pupils`]] : []),
            ]}
          />
          <p className="insp-chart-note">
            Levels follow the school&apos;s name. DepEd enrolment is published per LGU (NOSEPT 2022), so no figure is given
            for this school. Sources: {Array.from(new Set(Object.values(facility.school.source))).join('; ')}.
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
        <DetailSection title="Households (estimate)">
          <KvTable rows={[['Households', socio.households < 10 ? socio.households.toFixed(1) : String(Math.round(socio.households))]]} />
          <p className="insp-chart-note">Residents divided by the LGU&apos;s average household size (NOSEPT 2022).</p>
        </DetailSection>
      )}

      {(socioMeta || areaFig?.utility) && (() => {
        const lguName = bundle?.place?.displayName ?? place;
        const district = DISTRICTS.find((g) => g.lgus.includes(place)) ?? null;
        return (
        <DetailSection title="Area figures">
          <KvTable
            columns={['', 'Figure', 'Published for']}
            rows={[
              ...(socioMeta
                ? [
                    ['Below the poverty line', pct0(socioMeta.lgu.poverty_share), `${lguName} (PSA 2018)`],
                    ['Piped water, level 3', pct0(socioMeta.lgu.piped_water_share), `${lguName} (PHO 2021)`],
                    ['Basic sanitation', pct0(socioMeta.lgu.sanitation_share), `${lguName} (PHO 2021)`],
                  ]
                : []),
              ...(areaFig?.utility
                ? [['Electricity sold', `${(areaFig.utility.mwh / 1000).toLocaleString('en-PH', { maximumFractionDigits: 0 })} GWh`, `${areaFig.utility.id} (${areaFig.utility.year})`]]
                : []),
              ...(district ? [['Congressional district', district.name, '']] : []),
              ...(mayor ? [['Mayor elected', mayor, `${lguName} (COMELEC)`]] : []),
            ]}
          />
          <p className="insp-chart-note">
            These are published for the whole LGU or power utility and are not split onto buildings: a single building&apos;s
            poverty, water or electricity use is not known. Vehicle registrations are published for the whole province only.
          </p>
        </DetailSection>
        );
      })()}

      {power && (power.plant || power.substation) && (
        <DetailSection title="Power">
          <KvTable
            rows={[
              ...(power.substation ? [['Nearest substation', `${power.substation.name} · ${power.substation.km.toFixed(1)} km`]] : []),
              ...(power.plant
                ? [['Nearest power plant', `${power.plant.name} (${POWER_FUEL_LABELS[power.plant.fuel] ?? (power.plant.fuel || 'unknown fuel')}${power.plant.mw ? `, ${power.plant.mw.toLocaleString('en-PH', { maximumFractionDigits: 1 })} MW` : ''}) · ${power.plant.km.toFixed(1)} km`]]
                : []),
            ]}
          />
          <p className="insp-chart-note">Straight-line distance to the nearest plant or substation on the Power Grid layer; not the length of a connection.</p>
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

/** BIR zonal / SMV 2028 switch for the land value; shared across buildings (utils/valuationBasis). */
function ValuationBasisToggle({ basis }: { basis: ValuationBasis }) {
  return (
    <div className="segmented-control valuation-basis" role="group" aria-label="Price land with">
      {(['bir', 'smv'] as const).map((b) => (
        <button
          key={b}
          type="button"
          className={`segmented-btn ${basis === b ? 'active' : ''}`}
          aria-pressed={basis === b}
          onClick={() => setValuationBasis(b)}
          title={b === 'bir' ? 'Price land with the BIR zonal value (tax floor, DO 058-2023)' : 'Price land with the proposed 2028 Schedule of Market Values (not yet adopted)'}
        >
          {VALUATION_BASIS_LABEL[b]}
        </button>
      ))}
    </div>
  );
}
