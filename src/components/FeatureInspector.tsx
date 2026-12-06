import { getActiveSimulation } from '../utils/mobilitySim';

import {
  ArrowRight,
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  MapPin,
  Mountain,
  Navigation,
  Store,
  Users,
  X,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Tooltip } from './Tooltip';
import { useTwinStore } from '../layers/registry';
import type { BuildingPoiItem } from '../layers/types';
import { formatElevation } from '../utils/demSampler';
import { formatArea } from '../utils/geometry';
import { MOBILITY_MODE_HEX, type MobilityModeId } from '../utils/mobilityTypes';
import type { JunctionSnapshot } from '../utils/junctionSignals';
import { PLACE_SLUG, getPlaceMeta } from '../utils/place';
import { CAT, HIGHLIGHT, NEUTRAL, STATUS } from '../theme/palette';
import {
  PoiCard,
  formatClassConfidenceBadge,
  formatClassLabel,
  formatClassSourceBadge,
  formatHeightSourceBadge,
  formatPropValue,
} from './inspector/format';
import { BuildingInspector } from './inspector/BuildingInspector';
import { TrackRecordForm } from './inspector/TrackRecordForm';
import { BarangayInspector } from './inspector/BarangayInspector';
import { LguInspector } from './inspector/LguInspector';
import { LensPanel } from './inspector/LensPanel';
import { BarangayElectionInspector, ElectionInspector } from './inspector/ElectionInspector';
import { isElectionChoice, parsePartyChoice, partyChoice } from '../indicators/lensMap';
import { lensClickLevel, tierChoice } from '../indicators/lensViews';
import { useLensViewState } from '../indicators/lensViewStore';
import { useShowLensMap } from './LensMapPicker';
import { RoadInspector } from './inspector/RoadInspector';
import { CampusInspector } from './inspector/CampusInspector';
import { CroplandInspector } from './inspector/CroplandInspector';
import { PowerPlantInspector, PowerProjectInspector } from './inspector/PowerPlantInspector';
import { useRecordsState } from '../records/store';
import type { EntityType, RecordTrack } from '../records/types';
import { roadClassLabel } from '../utils/roadInventory';


interface FeatureInspectorProps {
  onFlyTo?: (camera: {
    center: [number, number];
    zoom?: number;
    pitch?: number;
    bearing?: number;
  }) => void;
  onFitBounds?: (bbox: [number, number, number, number]) => void;
}

const INSPECTOR_MODE_KEY = 'twin.inspectorMode';
type InspectorMode = 'overview' | 'lenses' | 'details';

export function FeatureInspector({ onFlyTo, onFitBounds }: FeatureInspectorProps = {}) {
  const {
    selectedFeature,
    setSelectedFeature,
    setSelectedBarangayName,
    setSelectedAgentRoute,
    followAgent,
    setFollowAgent,
    sampleElevation,
    buildingPois,
    layerState,
    selectedBarangayName,
    lensMapIndicator,
  } = useTwinStore();
  const { byId: recordsById } = useRecordsState();
  const showLensMap = useShowLensMap();
  const lensMapOn = Boolean(layerState['lens-map']?.visible);
  const lensView = useLensViewState();
  const [copiedId, setCopiedId] = useState(false);
  const [poisExpanded, setPoisExpanded] = useState(false);
  const [curationBusy, setCurationBusy] = useState(false);
  const [curationStatus, setCurationStatus] = useState<string | null>(null);
  const [inspectorMode, setInspectorModeState] = useState<InspectorMode>(() => {
    try {
      const m = window.localStorage.getItem(INSPECTOR_MODE_KEY);
      return m === 'details' || m === 'lenses' ? m : 'overview';
    } catch {
      return 'overview';
    }
  });
  const setInspectorMode = (m: InspectorMode) => {
    setInspectorModeState(m);
    try {
      window.localStorage.setItem(INSPECTOR_MODE_KEY, m);
    } catch {
      // storage blocked: keep the choice for this session only
    }
  };

  useEffect(() => {
    setCopiedId(false);
    setPoisExpanded(false);
    setCurationBusy(false);
    setCurationStatus(null);
  }, [selectedFeature]);

  useEffect(() => {
    if (selectedFeature?.layerId !== 'mobility') {
      setSelectedAgentRoute(null);
      setFollowAgent(false);
    }
  }, [selectedFeature, setSelectedAgentRoute, setFollowAgent]);

  const props = selectedFeature?.properties ?? {};
  const gersId =
    props.id !== undefined && props.id !== null
      ? String(props.id)
      : selectedFeature?.id !== undefined
        ? String(selectedFeature.id)
        : null;

  const isBuildingFeature = selectedFeature?.layerId === 'buildings';
  const isRecordOverlay = selectedFeature?.layerId === 'records-overlay';
  // New and edited buildings (and the "place a building" form) get the full building inspector too.
  const overlayRecord =
    isRecordOverlay && typeof props.recordId === 'string' ? recordsById[props.recordId] ?? null : null;
  const overlayEntity = overlayRecord?.entityType ?? (typeof props.entityType === 'string' ? props.entityType : '');
  const overlayTrack = overlayRecord?.track ?? (typeof props.track === 'string' ? props.track : 'governance');
  const isBuildingRecord =
    isRecordOverlay &&
    overlayTrack === 'governance' &&
    (overlayEntity === 'custom_building' || overlayEntity === 'building_assessment');
  // Props carry the building as it was before your edits (the inspector applies the saved edits on top and
  // shows "was X" for what you changed). A building you added has no original, so its own values stand in.
  const buildingRecordProps: Record<string, unknown> = (() => {
    if (!isBuildingRecord) return props;
    const pl = overlayRecord?.payload;
    const snap = overlayRecord?.baselineSnapshot;
    const pick = <T,>(a: T | undefined, b: T | undefined): T | undefined => a ?? b;
    const height = pick(snap?.actualHeightM, pl?.actualHeightM);
    const floors = pick(snap?.actualFloors, pl?.actualFloors);
    const area = pick(snap?.footprintM2, pl?.footprintM2);
    return {
      ...props,
      ...(overlayRecord && overlayRecord.entityType === 'custom_building' ? { name: pl?.label || pl?.tdn || props.name } : {}),
      bclass: pick(snap?.actualClass, pl?.actualClass) ?? props.bclass,
      ...(height ? { effective_height: height } : {}),
      ...(floors ? { num_floors: floors } : {}),
      ...(area ? { area_m2: area } : {}),
      barangay: overlayRecord?.barangay ?? props.barangay,
    };
  })();
  // Province-wide tiles tag each building with its LGU; its data tables are loaded from there.
  const buildingPlace = typeof props.lgu === 'string' && props.lgu ? props.lgu : PLACE_SLUG;
  const isBarangay = selectedFeature?.layerId === 'boundaries' && props.level === 'barangay';
  // The LGU inspector: reached from the LGU boundary line, and only while that layer is shown.
  const isLgu = selectedFeature?.layerId === 'lgu-boundary';
  const lguLayerOn = Boolean(layerState['lgu-boundary']?.visible);
  const lguPlace = typeof props.lgu === 'string' && props.lgu ? props.lgu : PLACE_SLUG;
  // Lenses exist for LGUs and barangays only; buildings show their overview while that tab is remembered.
  const buildingMode = inspectorMode === 'lenses' ? 'overview' : inspectorMode;
  const shownMode: InspectorMode = isBarangay || isLgu ? inspectorMode : buildingMode;
  /** Cycle between the two panels: the LGU, and the barangay that is highlighted on the map. */
  const selectLgu = (place: string, name?: string) =>
    setSelectedFeature({
      layerId: 'lgu-boundary',
      layerName: 'City / Municipal Boundary',
      coordinates: selectedFeature?.coordinates,
      properties: { name: name ?? (place === PLACE_SLUG ? getPlaceMeta().displayName : place), level: 'city', lgu: place },
    });
  const selectBarangay = (name: string, place: string) => {
    setSelectedBarangayName(name);
    setSelectedFeature({
      layerId: 'boundaries',
      layerName: 'Barangay Boundaries',
      coordinates: selectedFeature?.coordinates,
      properties: { name, level: 'barangay', lgu: place },
    });
  };
  const barangayName = typeof props.name === 'string' ? props.name.trim() : '';
  const barangayPlace = typeof props.lgu === 'string' && props.lgu ? props.lgu : PLACE_SLUG;
  // Lens level: while a lens view is on (or the lens map shows election results), the inspector is locked to the level
  // the map is drawn at: the LGU or the barangay. Election results open their election inspectors; any other lens opens
  // the Lenses tab on that lens.
  const clickLevel = lensClickLevel(lensView, lensMapOn, lensMapIndicator);
  const lockLevel = clickLevel === 'lgu' || clickLevel === 'barangay' ? clickLevel : null;
  const electionLock = lockLevel !== null && isElectionChoice(lensMapIndicator);
  const lensLock = lockLevel !== null && !electionLock && lensView.activeLensId !== null;
  const lockToLgu = lockLevel === 'lgu' && isBarangay ? barangayPlace : null;
  /** Draw an indicator from the Lenses tab: at the lens view's level while one is on. */
  const showOnMap = (id: string) => {
    const c = lensLock ? tierChoice(id, lockLevel) : null;
    if (c) showLensMap(c.split('@')[0], c.split('@')[1] as never);
    else showLensMap(id);
  };
  const selectionKey = selectedFeature ? `${selectedFeature.layerId}:${String(props.lgu ?? '')}:${String(props.name ?? '')}` : '';
  useEffect(() => {
    if (lensLock && (isBarangay || isLgu) && inspectorMode !== 'lenses') setInspectorMode('lenses');
    // Open the lens table whenever a unit is picked under a lens view.
  }, [lensLock, selectionKey]);
  /** From the LGU election inspector: open a barangay with the map drawn by barangay for the same 2025 race. */
  const openElectionBarangay = (name: string) => {
    const pc = parsePartyChoice(lensMapIndicator);
    showLensMap(partyChoice('2025', pc?.race ?? 'mayor', pc?.mode ?? 'party', 'barangay'));
    selectBarangay(name, lguPlace);
  };
  useEffect(() => {
    if (lockToLgu) {
      setSelectedBarangayName(null);
      selectLgu(lockToLgu);
    }
    // selectLgu is rebuilt every render; the lock only needs to fire when a barangay is selected under it.
  }, [lockToLgu]);

  const hostRecord =
    selectedFeature?.layerId === 'buildings' && gersId
      ? buildingPois[gersId]
      : undefined;

  const attachedPois = useMemo<BuildingPoiItem[]>(() => {
    return hostRecord?.pois ?? [];
  }, [hostRecord]);

  const visiblePois = useMemo<BuildingPoiItem[]>(() => {
    if (poisExpanded || attachedPois.length <= 4) {
      return attachedPois;
    }
    const baseSlice = attachedPois.slice(0, 4);
    const highlightedId = selectedFeature?.highlightedPoiId;
    if (!highlightedId) return baseSlice;
    const match = attachedPois.find((p) => p.osm_id === highlightedId);
    if (!match || baseSlice.some((p) => p.osm_id === highlightedId)) {
      return baseSlice;
    }
    return [match, ...attachedPois.slice(0, 3)];
  }, [attachedPois, poisExpanded, selectedFeature?.highlightedPoiId]);

  if (!selectedFeature) return null;

  const isMobility = selectedFeature.layerId === 'mobility';
  const isJunctionSignal = selectedFeature.layerId === 'junction-signal';
  const junctionSnap = isJunctionSignal
    ? (props as unknown as JunctionSnapshot)
    : null;
  const mobilityOrigin =
    typeof props.origin_barangay === 'string' ? props.origin_barangay : '—';
  const mobilityDest =
    typeof props.dest_barangay === 'string' ? props.dest_barangay : '—';
  const mobilityMode =
    typeof props.mode === 'string' ? (props.mode as MobilityModeId) : null;
  const mobilityModeLabel =
    typeof props.mode_label === 'string'
      ? props.mode_label
      : mobilityMode ?? '—';
  const mobilityPurposeLabel =
    typeof props.purpose_label === 'string'
      ? props.purpose_label
      : typeof props.purpose === 'string'
        ? props.purpose.toUpperCase()
        : '—';
  const mobilitySpeedKmh =
    typeof props.speed_kmh === 'number' ? props.speed_kmh : null;
  const mobilityFreeSpeedKmh =
    typeof props.free_flow_speed_kmh === 'number'
      ? props.free_flow_speed_kmh
      : null;
  const mobilityPassengers =
    typeof props.passengers === 'number' ? props.passengers : 1;
  const mobilityPcu = typeof props.pcu === 'number' ? props.pcu : 0;
  const mobilityLinkVc =
    typeof props.current_link_vc === 'number' ? props.current_link_vc : 0;
  const mobilityChannel =
    props.channel === 'sidewalk' ? 'Sidewalk' : 'Carriageway';
  const mobilityDistanceKm =
    typeof props.distance_km === 'number' ? props.distance_km : null;
  const mobilityDurationMin =
    typeof props.duration_min === 'number' ? props.duration_min : null;
  const mobilityProgressPct =
    typeof props.progress_pct === 'number'
      ? Math.max(0, Math.min(100, props.progress_pct))
      : null;
  const mobilityEtaMin =
    typeof props.eta_min === 'number' ? props.eta_min : null;
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  const mobilityArrived = props.arrived === true;
  const mobilitySampleScale = num(props.sample_scale);
  const mobilityRepresented = num(props.represented_travellers);
  const mobilityDepartHours = num(props.depart_hours);
  const mobilityElapsedMin = num(props.elapsed_min);
  const mobilityDelayMin = num(props.delay_min);
  const mobilityTravelledKm = num(props.travelled_km);
  const mobilityRemainingKm = num(props.remaining_km);
  const mobilityLinkIndex = num(props.link_index);
  const mobilityLinkCount = num(props.link_count);
  const formatClock = (h: number | null): string => {
    if (h === null) return '—';
    const total = Math.round(h * 60) % 1440;
    const hh = Math.floor(total / 60);
    const mm = total % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };
  const roleLabel = (role: unknown): string =>
    role === 'home'
      ? 'Home'
      : role === 'work'
        ? 'Workplace'
        : role === 'school'
          ? 'School'
          : role === 'other'
            ? 'Errand / leisure'
            : '';
  const endpointBuilding = (prefix: 'origin' | 'dest') => {
    const cls = props[`${prefix}_bldg_class`];
    if (typeof cls !== 'string') return null;
    const name = props[`${prefix}_bldg_name`];
    const area = num(props[`${prefix}_bldg_area_m2`]);
    const access = num(props[`${prefix}_bldg_access_m`]);
    return {
      title:
        typeof name === 'string' && name
          ? name
          : `${cls === 'unknown' ? 'Unclassified' : formatClassLabel(cls)} building`,
      subtitle: [
        typeof name === 'string' && name ? formatClassLabel(cls) : null,
        area !== null ? `${Math.round(area).toLocaleString()} m² footprint` : null,
        access !== null ? `${Math.round(access)} m to road` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      role: roleLabel(props[`${prefix}_bldg_role`]),
      lon: num(props[`${prefix}_bldg_lon`]),
      lat: num(props[`${prefix}_bldg_lat`]),
    };
  };
  const originBldg = endpointBuilding('origin');
  const destBldg = endpointBuilding('dest');
  const mobilityModeColor = mobilityMode
    ? MOBILITY_MODE_HEX[mobilityMode] ?? CAT.blue
    : CAT.blue;

  const bclassLabel =
    typeof props.bclass === 'string' && props.bclass.trim()
      ? props.bclass
      : hostRecord?.bclass ?? null;

  const isPowerGrid = selectedFeature.layerId === 'power-grid';
  const isRoadInventory = selectedFeature.layerId === 'road-inventory';
  const roadFallbackTitle = isRoadInventory
    ? typeof props.control === 'string'
      ? props.control === 'signal'
        ? 'Signalised junction'
        : props.control === 'roundabout'
          ? 'Roundabout'
          : 'Junction'
      : `Unnamed ${roadClassLabel(typeof props.hw === 'string' ? props.hw : 'residential').toLowerCase()} road`
    : null;
  const powerKind = typeof props.kind === 'string' ? props.kind : null;
  const powerVoltageKv = typeof props.voltage_kv === 'number' ? props.voltage_kv : null;
  const powerOperator = typeof props.operator === 'string' && props.operator.trim() ? props.operator : null;
  const powerSource = typeof props.source === 'string' ? props.source : null;
  const powerConfidence = typeof props.confidence === 'string' ? props.confidence : null;
  const powerLengthKm = typeof props.length_km === 'number' ? props.length_km : null;
  const powerOutputMw = typeof props.output_mw === 'string' && props.output_mw.trim() ? props.output_mw : null;
  const powerPlantSource = typeof props.plant_source === 'string' && props.plant_source.trim() ? props.plant_source : null;

  const powerFallbackTitle = isPowerGrid
    ? `${powerVoltageKv ? `${powerVoltageKv} kV ` : ''}${
        powerKind === 'minor_line'
          ? 'Distribution Line'
          : powerKind === 'cable'
            ? 'Power Cable'
            : powerKind === 'line'
              ? 'Transmission Line'
              : powerKind
                ? formatClassLabel(powerKind)
                : 'Power Feature'
      }`
    : null;

  const rawTitle =
    (isMobility
      ? `Traveller #${selectedFeature.id ?? '—'}`
      : null) ||
    (typeof props.name === 'string' && props.name.trim()) ||
    hostRecord?.name ||
    (typeof props.title === 'string' && props.title.trim()) ||
    powerFallbackTitle ||
    roadFallbackTitle ||
    (bclassLabel && bclassLabel !== 'unknown'
      ? `${formatClassLabel(bclassLabel)} Building`
      : null) ||
    (typeof props.rclass === 'string' && `${props.rclass} road`) ||
    (selectedFeature.id !== undefined
      ? `Feature ${selectedFeature.id}`
      : 'Selected Feature');

  const effectiveHeight =
    typeof props.effective_height === 'number'
      ? props.effective_height
      : typeof props.height === 'number'
        ? props.height
        : hostRecord?.effective_height ?? null;

  const numFloors =
    typeof props.num_floors === 'number'
      ? props.num_floors
      : hostRecord?.num_floors ?? null;
  const areaM2 =
    typeof props.area_m2 === 'number'
      ? props.area_m2
      : hostRecord?.area_m2 ?? null;
  const provenance = formatHeightSourceBadge(
    props.height_source ?? hostRecord?.height_source
  );
  const classBadge = formatClassSourceBadge(
    props.class_source ?? hostRecord?.class_source
  );
  const classConfidenceBadge = formatClassConfidenceBadge(
    props.class_confidence ?? hostRecord?.class_confidence
  );

  const poiCount =
    attachedPois.length > 0
      ? attachedPois.length
      : typeof props.poi_count === 'number' && props.poi_count > 0
        ? props.poi_count
        : null;

  const inspectCoords: [number, number] | null = selectedFeature.coordinates
    ? selectedFeature.coordinates
    : hostRecord?.center
      ? hostRecord.center
      : typeof props.longitude === 'number' && typeof props.latitude === 'number'
        ? [props.longitude, props.latitude]
        : null;

  const groundElevation = inspectCoords
    ? sampleElevation(inspectCoords[0], inspectCoords[1])
    : null;

  const coordsLabel = inspectCoords
    ? `${inspectCoords[1].toFixed(5)}, ${inspectCoords[0].toFixed(5)}`
    : null;

  const entries = Object.entries(props).filter(
    ([, val]) => val !== null && val !== undefined && val !== ''
  );

  const handleCopyId = async () => {
    if (!gersId) return;
    try {
      await navigator.clipboard.writeText(gersId);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

  const handleCuratePower = async (action: 'approve' | 'reject') => {
    if (!gersId || curationBusy) return;
    setCurationBusy(true);
    setCurationStatus(null);
    try {
      const res = await fetch('/__dev/power-curation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: gersId, action }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        result?: { message?: string };
      };
      if (!res.ok || !data.ok) {
        setCurationStatus(data.error || 'Curation failed');
      } else {
        window.dispatchEvent(new CustomEvent('twin:power-grid-updated'));
        if (action === 'reject') {
          setSelectedFeature(null);
          return;
        }
        setCurationStatus(data.result?.message ?? 'Promoted to power_manual.geojson');
      }
    } catch (err) {
      setCurationStatus(String(err));
    } finally {
      setCurationBusy(false);
    }
  };

  return (
    <aside
      className="hud-inspector glass-panel"
      aria-label="Feature inspector"
    >
      <header className="hud-inspector-header">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="pill">{selectedFeature.layerName}</span>
            {provenance && (
              <span className={provenance.className}>{provenance.label}</span>
            )}
            {classBadge && (
              <span className={classBadge.className}>{classBadge.label}</span>
            )}
            {classConfidenceBadge && (
              <span className={classConfidenceBadge.className}>
                {classConfidenceBadge.label}
              </span>
            )}
          </div>
          <h2
            style={{
              margin: 0,
              fontSize: 15,
              fontWeight: 700,
              color: 'var(--text-primary)',
              wordBreak: 'break-word',
            }}
          >
            {rawTitle}
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 2, flexShrink: 0 }}>
        {selectedFeature.layerId === 'mobility' && selectedFeature.coordinates && onFlyTo && !mobilityArrived && (
          <Tooltip side="bottom" content="Zoom to this traveller and follow it" style={{ display: 'flex' }}>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              aria-label="Zoom to traveller"
              onClick={() => {
                const coords = selectedFeature.coordinates;
                if (!coords) return;
                onFlyTo({ center: [coords[0], coords[1]], zoom: 17.5, pitch: 60 });
                setFollowAgent(true);
              }}
            >
              <ZoomIn size={15} />
            </button>
          </Tooltip>
        )}
        {isBuildingFeature && selectedFeature.coordinates && onFlyTo && (
          <Tooltip side="bottom" content="Zoom to this building" style={{ display: 'flex' }}>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              aria-label="Zoom to building"
              onClick={() => {
                const coords = selectedFeature.coordinates;
                if (!coords) return;
                // Fit the zoom to the footprint: about zoom 18.5 for a house, down to 16.5 for a mall or campus.
                const area = Number(props.area_m2 ?? hostRecord?.area_m2);
                const zoom =
                  Number.isFinite(area) && area > 0
                    ? Math.max(16.5, Math.min(18.5, 20.2 - Math.log2(Math.sqrt(area)) * 0.55))
                    : 18;
                onFlyTo({ center: [coords[0], coords[1]], zoom, pitch: 55 });
              }}
            >
              <ZoomIn size={15} />
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={() => {
            if (selectedFeature.layerId === 'boundaries' || selectedFeature.layerId === 'lgu-boundary') {
              setSelectedBarangayName(null);
            }
            if (selectedFeature.layerId === 'mobility') {
              setSelectedAgentRoute(null);
              setFollowAgent(false);
            }
            setSelectedFeature(null);
          }}
          aria-label="Close feature inspector"
          title="Close"
        >
          <X size={15} />
        </button>
        </div>
      </header>

      <div className="hud-inspector-body scrollable-panel">
        {(isBarangay || isLgu) && lguLayerOn && !lockLevel && (
          <div className="insp-tabs segmented-control" role="tablist" aria-label="Inspect the LGU or a barangay">
            <button
              type="button"
              role="tab"
              aria-selected={isLgu}
              className={`segmented-btn ${isLgu ? 'active' : ''}`}
              onClick={() => !isLgu && selectLgu(barangayPlace)}
            >
              LGU
            </button>
            <Tooltip content={isLgu && !selectedBarangayName ? 'Click a barangay on the map first.' : null} side="bottom" style={{ flex: 1, display: 'flex' }}>
              <button
                type="button"
                role="tab"
                aria-selected={isBarangay}
                className={`segmented-btn ${isBarangay ? 'active' : ''}`}
                disabled={isLgu && !selectedBarangayName}
                style={{ flex: 1 }}
                onClick={() => isLgu && selectedBarangayName && selectBarangay(selectedBarangayName, lguPlace)}
              >
                Barangay{selectedBarangayName ? `: ${selectedBarangayName}` : ''}
              </button>
            </Tooltip>
          </div>
        )}
        {(isBuildingFeature || isBarangay || isLgu || isBuildingRecord) && !(electionLock && (isLgu || isBarangay)) && (
          <div className="insp-tabs segmented-control" role="tablist" aria-label="Inspector view">
            {((isBarangay || isLgu) ? (['overview', 'lenses', 'details'] as const) : (['overview', 'details'] as const)).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={shownMode === m}
                className={`segmented-btn ${shownMode === m ? 'active' : ''}`}
                onClick={() => setInspectorMode(m)}
              >
                {m === 'overview' ? 'Overview' : m === 'lenses' ? 'Lenses' : 'Details'}
              </button>
            ))}
          </div>
        )}
        {selectedFeature.layerId === 'records-overlay' && (
          (() => {
            const recordId = typeof props.recordId === 'string' ? props.recordId : null;
            const existing = recordId ? recordsById[recordId] ?? null : null;
            const track: RecordTrack =
              existing?.track ?? (typeof props.track === 'string' ? (props.track as RecordTrack) : 'governance');
            const entityType: EntityType =
              existing?.entityType ??
              (typeof props.entityType === 'string' ? (props.entityType as EntityType) : 'custom_building');
            const isCreate = props.mode === 'create' || (!existing && !props.targetId);

            if (track !== 'governance') {
              return (
                <TrackRecordForm
                  mode={isCreate ? 'create' : 'edit'}
                  track={track}
                  entityType={entityType}
                  place={existing?.place ?? PLACE_SLUG}
                  defaultBarangay={existing?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
                  barangayApprox={Boolean(props.barangayApprox)}
                  coords={inspectCoords ?? existing?.coords ?? null}
                  existingRecord={existing}
                  onSaved={(saved) => {
                    setSelectedFeature({
                      layerId: 'records-overlay',
                      layerName: 'Field & Tax Records',
                      id: saved.id,
                      coordinates: saved.coords ?? inspectCoords ?? undefined,
                      properties: {
                        name: saved.payload.label || 'Field Record',
                        recordId: saved.id,
                        track: saved.track,
                        entityType: saved.entityType,
                      },
                    });
                  }}
                  onDeleted={() => setSelectedFeature(null)}
                />
              );
            }

            const reselect = (saved: { id: string; coords?: [number, number]; targetId?: string | null; payload: { tdn?: string; label?: string } }) =>
              setSelectedFeature({
                layerId: 'records-overlay',
                layerName: 'Field & Tax Records',
                id: saved.id,
                coordinates: saved.coords ?? inspectCoords ?? undefined,
                properties: {
                  name: saved.payload.tdn || saved.payload.label || 'Field Record',
                  recordId: saved.id,
                  targetId: saved.targetId ?? '',
                },
              });
            return (
              <BuildingInspector
                mode={buildingMode}
                props={buildingRecordProps}
                gersId={existing?.targetId ?? (typeof props.targetId === 'string' && props.targetId ? props.targetId : null)}
                place={existing?.place ?? PLACE_SLUG}
                coords={inspectCoords ?? existing?.coords ?? null}
                groundElevation={groundElevation}
                record={existing}
                createMode={isCreate}
                barangay={existing?.barangay ?? (typeof props.barangay === 'string' ? props.barangay : undefined)}
                onSaved={reselect}
                onDeleted={() => setSelectedFeature(null)}
              />
            );
          })()
        )}
        {isBuildingFeature && (
          <BuildingInspector
            mode={buildingMode}
            props={props}
            gersId={gersId}
            place={buildingPlace}
            coords={inspectCoords}
            groundElevation={groundElevation}
            highlightedPoiId={selectedFeature.highlightedPoiId}
          />
        )}
        {isLgu && lguLayerOn && electionLock && (
          <ElectionInspector
            slug={lguPlace}
            name={typeof props.name === 'string' && props.name ? props.name : lguPlace}
            choice={lensMapIndicator}
            onPick={(c) => showLensMap(c)}
            onSelectBarangay={openElectionBarangay}
          />
        )}
        {isBarangay && barangayName && electionLock && lockLevel === 'barangay' && (
          <BarangayElectionInspector
            slug={barangayPlace}
            barangay={barangayName}
            choice={lensMapIndicator}
            onPick={(c) => showLensMap(c)}
            onSelectLgu={(lguName) => {
              const pc = parsePartyChoice(lensMapIndicator);
              if (pc) showLensMap(partyChoice(pc.year, pc.race, pc.mode, 'lgu'));
              setSelectedBarangayName(null);
              selectLgu(barangayPlace, lguName);
            }}
          />
        )}
        {isBarangay && barangayName && !electionLock && inspectorMode === 'lenses' && (
          <LensPanel
            scope={{ level: 'barangay', lgu: barangayPlace, barangay: barangayName }}
            lens={lensLock ? lensView.activeLensId! : undefined}
            onShowOnMap={showOnMap}
            mapped={lensMapOn ? lensMapIndicator.split('@')[0] : null}
            onSelectUnit={(u) => u.lgu && selectBarangay(u.name, u.lgu)}
          />
        )}
        {isBarangay && barangayName && !electionLock && inspectorMode !== 'lenses' && (
          <BarangayInspector mode={inspectorMode} name={barangayName} place={barangayPlace} onFitBounds={onFitBounds} />
        )}
        {isLgu && lguLayerOn && !electionLock && inspectorMode === 'lenses' && (
          <LensPanel
            scope={{ level: 'lgu', lgu: lguPlace }}
            lens={lensLock ? lensView.activeLensId! : undefined}
            onShowOnMap={showOnMap}
            mapped={lensMapOn ? lensMapIndicator.split('@')[0] : null}
            onSelectUnit={(u) => u.lgu && selectLgu(u.lgu, u.name)}
          />
        )}
        {isLgu && lguLayerOn && !electionLock && inspectorMode !== 'lenses' && (
          <LguInspector
            mode={inspectorMode}
            place={lguPlace}
            onFitBounds={onFitBounds}
            onSelectBarangay={(name) => selectBarangay(name, lguPlace)}
          />
        )}
        {isLgu && !lguLayerOn && (
          <p className="insp-chart-note">Turn the City / Municipal Boundary layer back on to see the LGU inspector.</p>
        )}
        {isJunctionSignal && junctionSnap && (
          <section
            className="analytics-detail-card"
            aria-label="Signalized Junction"
            style={{ display: 'grid', gap: 10 }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill" style={{ fontWeight: 600 }}>
                  {junctionSnap.legCount}-Way Junction
                </span>
                <span
                  className="pill"
                  style={{
                    fontSize: 10.5,
                    color: junctionSnap.source === 'osm' ? CAT.blue : CAT.violet,
                  }}
                >
                  {junctionSnap.source === 'osm' ? 'OSM Signal' : 'Inferred Arterial'}
                </span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                <span>Active</span>
                <input
                  type="checkbox"
                  switch=""
                  checked={junctionSnap.enabled}
                  aria-label="Enable or disable this junction signal"
                  onChange={(e) => {
                    const sim = getActiveSimulation();
                    if (!sim) return;
                    sim.setJunctionOverride(junctionSnap.id, { enabled: e.target.checked });
                    const updated = sim.getJunctionSnapshot(junctionSnap.id);
                    if (updated) {
                      setSelectedFeature({
                        ...selectedFeature,
                        properties: updated as unknown as Record<string, unknown>,
                      });
                    }
                  }}
                />
              </label>
            </div>

            <div className="metrics-grid">
              <div className="metric-box">
                <div className="metric-label">Current Aspect</div>
                <div
                  className="metric-value"
                  style={{
                    fontSize: 13,
                    color: !junctionSnap.enabled
                      ? 'var(--text-muted)'
                      : junctionSnap.activeAspect === 'green'
                        ? STATUS.good
                        : junctionSnap.activeAspect === 'amber'
                          ? STATUS.warning
                          : STATUS.critical,
                  }}
                >
                  {junctionSnap.enabled
                    ? `${junctionSnap.activeAspect.toUpperCase()} · ${junctionSnap.phaseRemainingSec.toFixed(1)}s`
                    : 'DISABLED'}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Total Queue</div>
                <div className="metric-value" style={{ fontSize: 13 }}>
                  {junctionSnap.totalQueuePcu.toFixed(1)} PCU
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gap: 6 }}>
              <div className="section-label" style={{ margin: 0 }}>
                N-Way Phases ({junctionSnap.controlMode === 'adaptive' ? 'Adaptive' : 'Fixed-Time'})
              </div>
              {junctionSnap.phases.map((ph) => {
                const dotColor = !junctionSnap.enabled
                  ? NEUTRAL.outside
                  : ph.aspect === 'green'
                    ? STATUS.good
                    : ph.aspect === 'amber'
                      ? STATUS.warning
                      : STATUS.critical;
                return (
                  <div
                    key={ph.index}
                    className="metric-box"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 8px',
                      borderLeft: `3px solid ${dotColor}`,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>
                        Phase {ph.index + 1} · {ph.compassLabel}
                      </span>
                      <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        Green {ph.fixedGreenSec}s (min {ph.minGreenSec}s / max {ph.maxGreenSec}s)
                      </span>
                    </div>
                    <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                      <div style={{ color: dotColor, fontWeight: 700 }}>
                        {junctionSnap.enabled ? ph.aspect.toUpperCase() : 'OFF'}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        {ph.queuePcu.toFixed(1)} PCU
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'grid', gap: 4 }}>
              <div className="control-row">
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>Cycle Length</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                  {junctionSnap.cycleSec}s
                </span>
              </div>
              <input
                type="range"
                min={40}
                max={180}
                step={5}
                value={junctionSnap.cycleSec}
                disabled={!junctionSnap.enabled}
                aria-label="Junction signal cycle length in seconds"
                onChange={(e) => {
                  const sim = getActiveSimulation();
                  if (!sim) return;
                  sim.setJunctionOverride(junctionSnap.id, {
                    cycleSec: Number(e.target.value),
                  });
                  const updated = sim.getJunctionSnapshot(junctionSnap.id);
                  if (updated) {
                    setSelectedFeature({
                      ...selectedFeature,
                      properties: updated as unknown as Record<string, unknown>,
                    });
                  }
                }}
              />
            </div>

            {junctionSnap.hasOverride && (
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: 11.5 }}
                onClick={() => {
                  const sim = getActiveSimulation();
                  if (!sim) return;
                  sim.resetJunctionOverride(junctionSnap.id);
                  const updated = sim.getJunctionSnapshot(junctionSnap.id);
                  if (updated) {
                    setSelectedFeature({
                      ...selectedFeature,
                      properties: updated as unknown as Record<string, unknown>,
                    });
                  }
                }}
              >
                Reset to Default Timing
              </button>
            )}
          </section>
        )}

        {isMobility && (
          <section
            className="analytics-detail-card mobility-traveller-card"
            aria-label="Mobility Traveller"
          >
            <div className="mobility-traveller-route">
              <span className="mobility-traveller-zone">{mobilityOrigin}</span>
              <ArrowRight
                size={13}
                style={{ color: 'var(--accent)', flexShrink: 0 }}
                aria-hidden="true"
              />
              <span className="mobility-traveller-zone">{mobilityDest}</span>
            </div>

            {(originBldg || destBldg) && (
              <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                {[
                  { key: 'from', label: 'From', color: HIGHLIGHT.tripOrigin, b: originBldg },
                  { key: 'to', label: 'To', color: HIGHLIGHT.tripDest, b: destBldg },
                ].map(
                  ({ key, label, color, b }) =>
                    b && (
                      <button
                        key={key}
                        type="button"
                        className="metric-box"
                        style={{
                          borderLeft: `3px solid ${color}`,
                          textAlign: 'left',
                          cursor: b.lon !== null && b.lat !== null && onFlyTo ? 'pointer' : 'default',
                          width: '100%',
                          font: 'inherit',
                          color: 'inherit',
                        }}
                        disabled={b.lon === null || b.lat === null || !onFlyTo}
                        title="Fly to this building"
                        aria-label={`Fly to ${label.toLowerCase()} building: ${b.title}`}
                        onClick={() => {
                          if (b.lon === null || b.lat === null || !onFlyTo) return;
                          setFollowAgent(false);
                          onFlyTo({ center: [b.lon, b.lat], zoom: 17.8, pitch: 55 });
                        }}
                      >
                        <div className="metric-label">
                          {label} · {b.role}
                        </div>
                        <div
                          className="metric-value"
                          style={{ fontSize: 12.5, wordBreak: 'break-word' }}
                        >
                          {b.title}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                          {b.subtitle}
                        </div>
                      </button>
                    )
                )}
              </div>
            )}

            <div className="mobility-traveller-badges">
              <span
                className="pill"
                style={{
                  borderColor: mobilityModeColor,
                  color: mobilityModeColor,
                  fontWeight: 600,
                }}
              >
                <span
                  className="poi-cat-dot"
                  style={{ backgroundColor: mobilityModeColor }}
                  aria-hidden="true"
                />
                {mobilityModeLabel}
              </span>
              <span className="pill">
                <Navigation size={10} style={{ color: 'var(--accent)' }} />
                {mobilityPurposeLabel}
              </span>
              <span className="pill">
                {mobilityPassengers} {mobilityMode === 'walk' ? 'pedestrian' : 'pax'} ·{' '}
                {mobilityChannel} ({mobilityPcu.toFixed(1)} PCU)
              </span>
            </div>

            <div className="metrics-grid" style={{ marginTop: 8 }}>
              <div className="metric-box">
                <div className="metric-label">Live / Free Speed</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {mobilitySpeedKmh !== null ? `${mobilitySpeedKmh.toFixed(1)}` : '—'}
                  {mobilityFreeSpeedKmh !== null && (
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 500 }}>
                      {' '}
                      / {mobilityFreeSpeedKmh.toFixed(1)} km/h
                    </span>
                  )}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Road Status</div>
                <div
                  className="metric-value"
                  style={{
                    fontSize: 12.5,
                    color:
                      mobilityMode === 'walk'
                        ? 'var(--info)'
                        : mobilityLinkVc >= 0.85
                          ? 'var(--danger)'
                          : mobilityLinkVc >= 0.55
                            ? 'var(--warning)'
                            : 'var(--success)',
                  }}
                >
                  {mobilityMode === 'walk'
                    ? 'Sidewalk (0 PCU)'
                    : mobilityLinkVc >= 0.85
                      ? `Jam (V/C ${mobilityLinkVc.toFixed(2)})`
                      : mobilityLinkVc >= 0.55
                        ? `Busy (V/C ${mobilityLinkVc.toFixed(2)})`
                        : `Clear (${mobilityLinkVc.toFixed(2)})`}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Route</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {mobilityDistanceKm !== null ? `${mobilityDistanceKm.toFixed(2)} km` : '—'}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">ETA / Total</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {mobilityEtaMin !== null ? `${mobilityEtaMin.toFixed(1)} min` : '—'}
                  {mobilityDurationMin !== null && (
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 500 }}>
                      {' '}
                      / {mobilityDurationMin.toFixed(1)}m
                    </span>
                  )}
                </div>
              </div>
            </div>

            {mobilityProgressPct !== null && (
              <div style={{ marginTop: 8 }}>
                <div className="control-row" style={{ marginBottom: 4 }}>
                  <span>Trip Progress</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                    {mobilityProgressPct.toFixed(0)}%
                  </span>
                </div>
                <div
                  className="mobility-progress-track"
                  role="progressbar"
                  aria-valuenow={Math.round(mobilityProgressPct)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="mobility-progress-fill"
                    style={{
                      width: `${mobilityProgressPct}%`,
                      backgroundColor: mobilityModeColor,
                    }}
                  />
                </div>
              </div>
            )}

            {mobilityArrived && (
              <div
                className="pill"
                style={{
                  marginTop: 8,
                  color: 'var(--success)',
                  borderColor: 'var(--success)',
                  whiteSpace: 'normal',
                  height: 'auto',
                  lineHeight: 1.35,
                  borderRadius: 8,
                  padding: '4px 8px',
                }}
              >
                Arrived at {mobilityDest}. Trip complete; this dot now starts a new trip.
              </div>
            )}

            {!mobilityArrived && (
              <button
                type="button"
                className={`btn ${followAgent ? 'btn-primary active' : ''}`}
                style={{ marginTop: 8, width: '100%' }}
                onClick={() => setFollowAgent(!followAgent)}
                aria-pressed={followAgent}
              >
                <Crosshair size={13} aria-hidden="true" />
                {followAgent ? 'Following · scroll to zoom, right-drag to orbit, drag to stop' : 'Follow this traveller'}
              </button>
            )}

            <div className="metrics-grid" style={{ marginTop: 8 }}>
              <div className="metric-box">
                <div className="metric-label">Departed / Elapsed</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {formatClock(mobilityDepartHours)}
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 500 }}>
                    {' '}
                    · {mobilityElapsedMin !== null ? `${mobilityElapsedMin.toFixed(1)} min` : '—'}
                  </span>
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Delay vs Free-flow</div>
                <div
                  className="metric-value"
                  style={{
                    fontSize: 12.5,
                    color:
                      mobilityDelayMin !== null && mobilityDelayMin >= 3
                        ? 'var(--danger)'
                        : 'var(--text-primary)',
                  }}
                >
                  {mobilityDelayMin !== null ? `+${mobilityDelayMin.toFixed(1)} min` : '—'}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Travelled / Left</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {mobilityTravelledKm !== null ? `${mobilityTravelledKm.toFixed(2)} km` : '—'}
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 500 }}>
                    {' '}
                    / {mobilityRemainingKm !== null ? `${mobilityRemainingKm.toFixed(2)} km` : '—'}
                  </span>
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Road Link</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {mobilityLinkIndex !== null && mobilityLinkCount !== null
                    ? `${mobilityLinkIndex} of ${mobilityLinkCount}`
                    : '—'}
                </div>
              </div>
            </div>

            <div
              className="metric-box"
              style={{ marginTop: 8 }}
              title="Each simulated dot is a sample of real traffic. The scale is the ratio of the assumed concurrent city travellers to simulated travellers."
            >
              <div className="metric-label">
                <Users size={11} aria-hidden="true" /> Represents
              </div>
              <div className="metric-value" style={{ fontSize: 12.5 }}>
                ≈ {mobilityRepresented !== null ? Math.round(mobilityRepresented).toLocaleString() : '—'}{' '}
                real {mobilityMode === 'walk' ? 'pedestrians' : 'travellers'}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                {mobilityPassengers} on board
                {mobilityMode === 'walk' ? '' : ` × ${mobilitySampleScale !== null ? mobilitySampleScale.toFixed(2) : '—'} vehicles per dot`}
                {' '}· one trip, {mobilityPurposeLabel}
              </div>
            </div>
          </section>
        )}

        {isRoadInventory && <RoadInspector props={props} />}

        {selectedFeature.layerId === 'campuses' && <CampusInspector props={props} />}

        {selectedFeature.layerId === 'cropland' && <CroplandInspector props={props} />}

        {isPowerGrid && powerKind === 'plant' && <PowerPlantInspector props={props} />}

        {selectedFeature.layerId === 'power-projects' && <PowerProjectInspector props={props} />}

        {!isMobility && !isBuildingFeature && !isBarangay && !isLgu && !isRoadInventory && selectedFeature.layerId !== 'campuses' &&
          selectedFeature.layerId !== 'cropland' &&
          (effectiveHeight !== null ||
          numFloors !== null ||
          areaM2 !== null ||
          groundElevation !== null ||
          coordsLabel !== null ||
          bclassLabel !== null ||
          poiCount !== null ||
          isPowerGrid) && (
          <div className="metrics-grid">
            {isPowerGrid && powerKind !== null && (
              <div className="metric-box">
                <div className="metric-label">Power Type</div>
                <div className="metric-value" style={{ fontSize: 13 }}>
                  {formatClassLabel(powerKind)}
                </div>
              </div>
            )}
            {isPowerGrid && powerVoltageKv !== null && (
              <div className="metric-box">
                <div className="metric-label">Voltage</div>
                <div className="metric-value" style={{ fontSize: 13 }}>
                  {powerVoltageKv} kV
                </div>
              </div>
            )}
            {isPowerGrid && powerOperator !== null && (
              <div className="metric-box">
                <div className="metric-label">Operator</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {powerOperator}
                </div>
              </div>
            )}
            {isPowerGrid && powerLengthKm !== null && (
              <div className="metric-box">
                <div className="metric-label">Segment Length</div>
                <div className="metric-value" style={{ fontSize: 13 }}>
                  {powerLengthKm.toFixed(2)} km
                </div>
              </div>
            )}
            {isPowerGrid && powerKind !== 'plant' && (powerPlantSource !== null || powerOutputMw !== null) && (
              <div className="metric-box">
                <div className="metric-label">Generation</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {[powerPlantSource ? formatClassLabel(powerPlantSource) : null, powerOutputMw]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            )}
            {isPowerGrid && (powerSource !== null || powerConfidence !== null) && (
              <div className="metric-box">
                <div className="metric-label">Source / Confidence</div>
                <div className="metric-value" style={{ fontSize: 12.5 }}>
                  {[powerSource?.toUpperCase(), powerConfidence ? formatClassLabel(powerConfidence) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            )}
            {bclassLabel !== null && (
              <div className="metric-box">
                <div className="metric-label">Class</div>
                <div className="metric-value" style={{ fontSize: 13 }}>
                  {formatClassLabel(bclassLabel)}
                </div>
              </div>
            )}
            {poiCount !== null && (
              <div className="metric-box">
                <div className="metric-label">Linked Places</div>
                <div className="metric-value">{poiCount}</div>
              </div>
            )}
            {effectiveHeight !== null && (
              <div className="metric-box">
                <div className="metric-label">Height</div>
                <div className="metric-value">{effectiveHeight.toFixed(1)} m</div>
              </div>
            )}
            {groundElevation !== null && (
              <div className="metric-box">
                <div className="metric-label">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Mountain size={10} /> Ground Elev.
                  </span>
                </div>
                <div className="metric-value">
                  {formatElevation(groundElevation)}
                </div>
                {effectiveHeight !== null && (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      fontFamily: 'var(--font-mono)',
                      marginTop: 2,
                    }}
                  >
                    Roof ≈ {(groundElevation + effectiveHeight).toFixed(1)} m ASL
                  </div>
                )}
              </div>
            )}
            {numFloors !== null && (
              <div className="metric-box">
                <div className="metric-label">Floors</div>
                <div className="metric-value">{numFloors}</div>
              </div>
            )}
            {areaM2 !== null && (
              <div className="metric-box">
                <div className="metric-label">Footprint</div>
                <div className="metric-value">{formatArea(areaM2)}</div>
              </div>
            )}
            {coordsLabel !== null && inspectCoords !== null && (
              <div className="metric-box">
                <div className="metric-label">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <MapPin size={10} /> Lat, Lon
                  </span>
                </div>
                <div className="metric-value" style={{ fontSize: 11.5 }}>
                  {coordsLabel}
                </div>
                <div style={{ marginTop: 3 }}>
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${inspectCoords[1].toFixed(6)},${inspectCoords[0].toFixed(6)}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="poi-link"
                    title="Open this coordinate in Google Maps"
                  >
                    Open in Google Maps <ExternalLink size={10} />
                  </a>
                </div>
              </div>
            )}
          </div>
        )}

        {!isBuildingFeature && attachedPois.length > 0 && (
          <section className="poi-section" aria-label="Places inside or linked to building">
            <h3 className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Store size={11} />
              Places Inside / Linked ({attachedPois.length})
            </h3>
            <div className="poi-list">
              {visiblePois.map((poi) => (
                <PoiCard
                  key={poi.osm_id}
                  poi={poi}
                  highlighted={selectedFeature.highlightedPoiId === poi.osm_id}
                  buildingCenter={inspectCoords}
                />
              ))}
            </div>
            {attachedPois.length > 4 && (
              <button
                type="button"
                className="btn"
                style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}
                onClick={() => setPoisExpanded((prev) => !prev)}
              >
                {poisExpanded
                  ? 'Show fewer'
                  : `Show all ${attachedPois.length} places`}
              </button>
            )}
          </section>
        )}

        {import.meta.env?.DEV &&
          isPowerGrid &&
          gersId &&
          (powerConfidence === 'inferred' || (powerSource && powerSource.startsWith('ml'))) && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '8px 9px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="metric-label">ML Detection Review (Dev)</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1, justifyContent: 'center' }}
                  disabled={curationBusy}
                  onClick={() => void handleCuratePower('approve')}
                >
                  <Check size={13} />
                  Approve
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ flex: 1, justifyContent: 'center' }}
                  disabled={curationBusy}
                  onClick={() => void handleCuratePower('reject')}
                >
                  <X size={13} />
                  Reject FP
                </button>
              </div>
              {curationStatus && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {curationStatus}
                </div>
              )}
            </div>
          )}

        {!isMobility && !isBuildingFeature && !isBarangay && !isLgu && !isRecordOverlay && gersId && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 9px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div className="metric-label">Overture / Feature ID</div>
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={gersId}
              >
                {gersId}
              </div>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => void handleCopyId()}
              aria-label="Copy feature ID"
            >
              {copiedId ? <Check size={13} /> : <Copy size={13} />}
              {copiedId ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}

        {!isBuildingFeature && !isBarangay && !isLgu && !isRecordOverlay && <div>
          <h3 className="section-label">Attributes ({entries.length})</h3>
          {entries.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
              No properties reported for this feature.
            </p>
          ) : (
            <table className="kv-table">
              <tbody>
                {entries.map(([key, value]) => (
                  <tr key={key}>
                    <th scope="row">{key}</th>
                    <td>{formatPropValue(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>}
      </div>
    </aside>
  );
}
