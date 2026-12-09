import maplibregl, {} from 'maplibre-gl';
import { useLensViewState } from '../indicators/lensViewStore';
import { loadBuildingPercentiles, useBuildingPercentiles } from '../layers/builtins/buildingPercentiles';
import { Mountain } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { buildingLabelFilter, useLabeledBuildingIds } from '../layers/mapLabels';
import { POWER_GRID_SOURCE_ID } from '../layers/builtins/powerGridLayer';
import {
  BUILDINGS_LABELS_LAYER_ID,
  BUILDINGS_SOURCE_ID,
  setBuildingState,
} from '../layers/builtins/buildingsLayer';
import { createGeoJsonLayerDef } from '../layers/customVectorLoader';
import { useTwinStore } from '../layers/registry';
import type {
  TwinLayerDefinition,
} from '../layers/types';
import { formatElevation } from '../utils/demSampler';
import { useSatelliteSource } from '../utils/satelliteSource';
import {
  MobilitySimulation,
  setActiveSimulation,
} from '../utils/mobilitySim';
import type {
  MobilitySimParams,
} from '../utils/mobilityTypes';
import { decodeUrlState, encodeUrlState } from '../utils/urlState';
import { regionFile } from '../utils/regionTiles';
import { FOLLOW_DEBOUNCE_MS, FOLLOW_MIN_ZOOM, lguAt, loadLguOutlines } from '../utils/activePlace';
import { PLACE_SLUG, getPlaceMeta, setActivePlace } from '../utils/place';
import { idAt, loadBuildingPopulation, residentsAt } from '../utils/buildingPopulation';
import { electrificationIdAt, loadBuildingElectrification } from '../utils/buildingElectrification';
import { loadBuildingSmv, loadBuildingZonal, zonalIdAt, zonalValueAt } from '../utils/buildingZonal';
import { hazardCodeAt, hazardIdAt, loadBuildingHazard } from '../utils/buildingHazard';
import {
  clearLandValueVoronoi,
  updateLandValueVoronoi,
} from '../layers/builtins/landValueVoronoiLayer';
import { firstSeenIdAt, loadBuildingFirstSeen } from '../utils/buildingFirstSeen';
import { getPlanState, liveScenario, subscribePlan } from '../scenario/store';
import { applySignalTimings } from '../scenario/applyScenario';
import { updateScenarioOverlay } from '../layers/builtins/scenarioLayer';
import { noteLiveSwap } from '../scenario/liveLog';
import {
  updateRecordsOverlay,
  updateSelectedRecordHighlight,
} from '../layers/builtins/recordsOverlayLayer';
import {
  getRecordsState,
  subscribeRecords,
} from '../records/store';
import {
  updateWatershedOverlay,
} from '../layers/builtins/watershedLayer';
import {
  getWaterState,
  subscribeWater,
} from '../watershed/store';
import {
  useViewportRefs,
  type LatestSnapshot,
  type TwinViewportProps,
} from './viewport/context';
import { BRIDGE_3D_MIN_ZOOM, BRIDGE_PAINT_MIN_ZOOM, buildDeckLayers } from './viewport/deckLayers';
import { onBridgesLoaded } from '../utils/bridgeProfile';
import { useMapInit } from './viewport/useMapInit';
import { useBasemapTheme } from './viewport/useBasemapTheme';
import { useMobilityAnimation, useMobilityLoader, useMobilityPausedRefresh, useMobilityTimeSync } from './viewport/useMobilitySims';
import {
  PLACE_SCOPED_LAYERS,
  PLACE_SCOPED_SOURCES,
  attachHomeVehicles,
} from './viewport/constants';
import { DATA_BASE } from '../utils/appBase';
import { paintInChunks, setMainBuildingState, useBuildingTablePaint } from './viewport/buildingFeatureState';
import {
  computeSunLightAndSky,
} from './viewport/basemap';


export function TwinViewport({
  measureMode,
  measurePoints,
  onAddMeasurePoint,
  sitePickMode = false,
  siteCenter = null,
  siteRadiusM = 500,
  onPickSite,
  profileHoverCoord = null,
  onMapReady,
  onNotify,
}: TwinViewportProps) {
  const {
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    lensMapIndicator,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    sunHour,
    selectedFeature,
    setSelectedFeature,
    demManifest,
    sampleElevation,
    googleMapsApiKey,
    initialUrlState,
    registerLayer,
    mobilityPlaying,
    placeVersion,
    followView,
    mobilityTimeHours,
    setMobilityTimeHours,
    mobilitySpeed,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityGravityLambda,
    mobilityAttrBlend,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    setMobilityStats,
    selectedAgentRoute,
    setSelectedAgentRoute,
    followAgent,
    setFollowAgent,
  } = useTwinStore();
  const satelliteSource = useSatelliteSource();

  const {
    containerRef,
    mapRef,
    selectedAgentRef,
    overlayRef,
    styleReadyRef,
    prevStyleKeyRef,
    hoveredBuildingIdRef,
    prevSelectedBuildingIdRef,
    prevCatMatchIdsRef,
    cursorRafRef,
    cursorPendingRef,
    pickableLayerMetaRef,
    tripBuildingIdsRef,
    groundTimerRef,
    mobilitySimsRef,
    mobilityVisibleSlugsRef,
    mobilitySimLiveVersionRef,
    mobilityLoadingSlugsRef,
    mobilityFailedSlugsRef,
    mobilityAbortControllersRef,
    mobilityFrameTickRef,
    mobilitySimTimeRef,
    mobilityLastSyncedTimeRef,
    mobilityLastUiSyncMsRef,
    mobilityLastRibbonMsRef,
  } = useViewportRefs(theme, mobilityTimeHours);



  // While following a traveller, the wheel and pinch zoom around the screen centre (the traveller), not the cursor.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const opts = followAgent ? { around: 'center' as const } : undefined;
    if (map.scrollZoom.isEnabled()) map.scrollZoom.enable(opts);
    if (map.touchZoomRotate.isEnabled()) map.touchZoomRotate.enable(opts);
  }, [followAgent]);

  // Building colour modes backed by per-building tables: each pushes one feature-state key onto the building
  // tiles. Province-wide region tiles carry these values as attributes, so no per-building loop is needed there.
  const perLguTiles = !regionFile('buildings');
  // "People": estimated residents 'res' (building_population.bin, or the WorldPop-only estimate).
  useBuildingTablePaint(
    mapRef,
    buildingColorMode === 'population' && perLguTiles,
    () => loadBuildingPopulation(DATA_BASE, populationSource),
    (map, t, i) => setMainBuildingState(map, idAt(t, i), { res: residentsAt(t, i) }),
    [populationSource, theme]
  );
  // "Year built": first year seen in Open Buildings 2.5D Temporal 'fy' (building_first_seen.bin).
  useBuildingTablePaint(
    mapRef,
    buildingColorMode === 'yearBuilt' && perLguTiles,
    () => loadBuildingFirstSeen(DATA_BASE),
    (map, t, i) => setMainBuildingState(map, firstSeenIdAt(t, i), { fy: t.code[i] }),
    [theme]
  );
  // "Electricity": night-light electrification class 'el' (building_electrification.bin, HREA 2020).
  useBuildingTablePaint(
    mapRef,
    buildingColorMode === 'electricity' && perLguTiles,
    () => loadBuildingElectrification(DATA_BASE),
    (map, t, i) => setMainBuildingState(map, electrificationIdAt(t, i), { el: t.cls[i] }),
    [theme]
  );
  // "SMV 2028": proposed SMV per m² 'sv' (building_smv.bin; only places with an SMV, so other LGUs stay clay).
  useBuildingTablePaint(
    mapRef,
    buildingColorMode === 'smv',
    () => loadBuildingSmv(DATA_BASE),
    (map, t, i) => {
      const v = zonalValueAt(t, i);
      if (v > 0) setBuildingState(map, zonalIdAt(t, i), { sv: v });
    },
    [theme, placeVersion]
  );
  // "Hazards & DRRM": storm surge / low-lying exposure 'hz' (building_hazard.bin), on every building source.
  useBuildingTablePaint(
    mapRef,
    buildingColorMode === 'hazard',
    () => loadBuildingHazard(DATA_BASE),
    (map, t, i) => {
      const code = hazardCodeAt(t, i);
      if (code > 0) setBuildingState(map, hazardIdAt(t, i), { hz: code });
    },
    [theme, placeVersion]
  );

  // Building names: only the ones switched on from the inspector (see layers/mapLabels).
  const labeledBuildingIds = useLabeledBuildingIds();
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer(BUILDINGS_LABELS_LAYER_ID)) map.setFilter(BUILDINGS_LABELS_LAYER_ID, buildingLabelFilter(labeledBuildingIds));
  }, [labeledBuildingIds]);

  // "Land Value & RPT" colour mode: per-building BIR zonal price/m² (building_zonal.bin) as feature-state 'zv'
  // plus a live building-seeded Voronoi land surface underneath the 3D buildings.
  useEffect(() => {
    const map = mapRef.current;
    if (buildingColorMode !== 'landValue') {
      if (map) clearLandValueVoronoi(map);
      return;
    }
    let cancelled = false;
    const baseUrl = DATA_BASE;

    const refreshVoronoi = () => {
      const m = mapRef.current;
      if (!m || cancelled) return;
      void updateLandValueVoronoi(
        m,
        latestRef.current.barangayAnalytics?.barangays ?? [],
        baseUrl
      );
    };

    void loadBuildingZonal(baseUrl).then((table) => {
      if (!table || cancelled) return;
      paintInChunks(
        mapRef,
        table.n,
        (m, i) => setBuildingState(m, zonalIdAt(table, i), { zv: zonalValueAt(table, i) }),
        () => cancelled
      );
      refreshVoronoi();
    });

    let debounceTimer: number | null = null;
    const onMove = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        refreshVoronoi();
      }, 140);
    };

    if (map) {
      map.on('moveend', onMove);
      refreshVoronoi();
    }

    return () => {
      cancelled = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (map) {
        map.off('moveend', onMove);
        clearLandValueVoronoi(map);
      }
    };
  }, [buildingColorMode, theme, placeVersion]);


  /**
   * Sample the terrain MapLibre actually draws at the road vertices in and around the view, so mobility
   * particles and route lines sit on the visible ground instead of on a separate elevation estimate.
   * Debounced: runs after moves, terrain tile loads, and terrain / exaggeration changes.
   */
  const scheduleGroundRefresh = useCallback(() => {
    if (groundTimerRef.current !== null) window.clearTimeout(groundTimerRef.current);
    groundTimerRef.current = window.setTimeout(() => {
      groundTimerRef.current = null;
      const map = mapRef.current;
      const snap = latestRef.current;
      if (!map || !snap.terrainEnabled) return;
      const terrain = (map as unknown as {
        terrain?: { getElevationForLngLatZoom(lnglat: maplibregl.LngLat, zoom: number): number } | null;
      }).terrain;
      if (!terrain) return;
      const b = map.getBounds();
      const padX = (b.getEast() - b.getWest()) * 0.25;
      const padY = (b.getNorth() - b.getSouth()) * 0.25;
      const sampleElev = (lon: number, lat: number) =>
        terrain.getElevationForLngLatZoom(new maplibregl.LngLat(lon, lat), 13);
      const bounds: [number, number, number, number] = [
        b.getWest() - padX,
        b.getSouth() - padY,
        b.getEast() + padX,
        b.getNorth() + padY,
      ];
      // Zoom 13 = the terrain tiles' max zoom; MapLibre falls back to the loaded parent tile when needed.
      for (const entry of mobilitySimsRef.current.values()) {
        entry.sim.updateGroundHeights(sampleElev, snap.terrainExaggeration, bounds);
      }
    }, 250);
  }, []);

  useEffect(() => {
    scheduleGroundRefresh();
  }, [terrainEnabled, terrainExaggeration, demSource, scheduleGroundRefresh]);
  const [mobilityLoadedTick, setMobilityLoadedTick] = useState(0);

  const [dragOver, setDragOver] = useState(false);
  const [cursorTelemetry, setCursorTelemetry] = useState<{
    lon: number;
    lat: number;
    elev: number | null;
  } | null>(null);

  // Latest state refs for imperative MapLibre event handlers
  const snapshot: LatestSnapshot = {
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    lensMapIndicator,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    sunHour,
    selectedFeature,
    demManifest,
    sampleElevation,
    measureMode,
    measurePoints,
    sitePickMode,
    siteCenter,
    siteRadiusM,
    profileHoverCoord,
    mobilityPlaying,
    mobilityTimeHours,
    mobilitySpeed,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityGravityLambda,
    mobilityAttrBlend,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    selectedAgentRoute,
    followAgent,
  };
  const latestRef = useRef(snapshot);
  latestRef.current = snapshot;

  /** Colour the followed traveller's origin (green) and destination (red) buildings. */
  const setTripBuildingHighlights = useCallback(
    (origin: string | null, dest: string | null) => {
      const map = mapRef.current;
      const prev = tripBuildingIdsRef.current;
      tripBuildingIdsRef.current = { origin, dest };
      if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) return;
      const apply = (id: string | null, key: 'tripOrigin' | 'tripDest', on: boolean) => {
        if (!id) return;
        setBuildingState(map, id, { [key]: on });
      };
      apply(prev.origin, 'tripOrigin', false);
      apply(prev.dest, 'tripDest', false);
      apply(origin, 'tripOrigin', true);
      apply(dest, 'tripDest', true);
    },
    []
  );

  const syncBuildingFeatureStates = useCallback((map: maplibregl.Map) => {
    const selectedRecordId =
      latestRef.current.selectedFeature?.layerId === 'records-overlay'
        ? String(
            latestRef.current.selectedFeature.properties?.recordId ??
              latestRef.current.selectedFeature.id ??
              ''
          )
        : null;
    updateSelectedRecordHighlight(map, selectedRecordId || null);

    if (!map.getSource(BUILDINGS_SOURCE_ID)) return;

    const currentSelectedId =
      latestRef.current.selectedFeature?.layerId === 'buildings'
        ? latestRef.current.selectedFeature.id ?? null
        : null;

    if (
      prevSelectedBuildingIdRef.current !== null &&
      prevSelectedBuildingIdRef.current !== currentSelectedId
    ) {
      setBuildingState(map, prevSelectedBuildingIdRef.current, { selected: false });
    }

    if (currentSelectedId !== null) {
      setBuildingState(map, currentSelectedId, { selected: true });
    }
    prevSelectedBuildingIdRef.current = currentSelectedId;

    if (hoveredBuildingIdRef.current !== null) {
      setBuildingState(map, hoveredBuildingIdRef.current, { hover: true });
    }

    for (const prevId of prevCatMatchIdsRef.current) {
      setBuildingState(map, prevId, { catMatch: false });
    }

    const activeCat = latestRef.current.poiCategoryFilter;
    const nextMatchedIds: string[] = [];
    if (activeCat && activeCat !== 'all') {
      for (const rec of Object.values(latestRef.current.buildingPois)) {
        if (rec.pois?.some((p) => p.category === activeCat)) {
          nextMatchedIds.push(rec.id);
          setBuildingState(map, rec.id, { catMatch: true });
        }
      }
    }
    prevCatMatchIdsRef.current = nextMatchedIds;
  }, []);

  const buildAllDeckLayers = useCallback(
    () =>
      buildDeckLayers({
        latestRef,
        mapRef,
        mobilityFrameTickRef,
        mobilitySimsRef,
        mobilityVisibleSlugsRef,
        selectedAgentRef,
        setFollowAgent,
        setSelectedAgentRoute,
        setSelectedFeature,
        setTripBuildingHighlights,
      }),
    [setSelectedAgentRoute, setSelectedFeature]
  );

  const applyMapLibreScene = useCallback(
    (map: maplibregl.Map) => {
      if (!styleReadyRef.current) return;
      const snap = latestRef.current;
      const nextPickable: Array<{ mapLayerId: string; def: TwinLayerDefinition }> =
        [];

      for (const layer of snap.layers) {
        if (layer.engine !== 'maplibre' || !layer.maplibre) continue;
        const entry = snap.layerState[layer.id] ?? {
          visible: layer.defaultVisible,
          opacity: layer.defaultOpacity,
          style: layer.defaultStyle,
        };
        const returnedIds = layer.maplibre({
          map,
          visible: entry.visible,
          opacity: entry.opacity,
          theme: snap.theme,
          buildingColorMode: snap.buildingColorMode,
          populationSource: snap.populationSource,
          buildingConfidenceFilter: snap.buildingConfidenceFilter,
          powerGridFilters: snap.powerGridFilters,
          roadInventoryColorBy: snap.roadInventoryColorBy,
          socioHeatmapMetric: snap.socioHeatmapMetric,
          socioHeatmapActive: Boolean(snap.layerState['socio-heatmap']?.visible),
          lensMapIndicator: snap.lensMapIndicator,
          barangayChoropleth: snap.barangayChoropleth,
          selectedBarangayName: snap.selectedBarangayName,
          poiCategoryFilter: snap.poiCategoryFilter,
          buildingPois: snap.buildingPois,
          terrainEnabled: snap.terrainEnabled,
          terrainExaggeration: snap.terrainExaggeration,
          demSource: snap.demSource,
          demManifest: snap.demManifest,
          style: entry.style ?? layer.defaultStyle,
          selectedFeature: snap.selectedFeature,
          hoveredFeatureId: hoveredBuildingIdRef.current,
        });

        const ids = Array.isArray(returnedIds)
          ? returnedIds
          : layer.pickableLayerIds ?? [];
        for (const mapLayerId of ids) {
          nextPickable.push({ mapLayerId, def: layer });
        }
      }

      pickableLayerMetaRef.current = nextPickable;

      const { light, sky } = computeSunLightAndSky(snap.sunHour, snap.theme);
      try {
        map.setLight(light);
      } catch {
        // Ignore if style rejects light update during transition
      }
      try {
        map.setSky(sky as never);
      } catch {
        // Ignore if style does not support sky
      }

      syncBuildingFeatureStates(map);
    },
    [syncBuildingFeatureStates]
  );

  const syncUrlHash = useCallback((map: maplibregl.Map) => {
    const snap = latestRef.current;
    const center = map.getCenter();
    const hiddenLayers = snap.layers
      .filter((l) => {
        const st = snap.layerState[l.id];
        return st ? !st.visible : !l.defaultVisible;
      })
      .map((l) => l.id);

    const hash = encodeUrlState({
      center: [center.lng, center.lat],
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing(),
      theme: snap.theme,
      colorMode: snap.buildingColorMode,
      populationSource: snap.populationSource,
      demSource: snap.demSource,
      terrainEnabled: snap.terrainEnabled,
      terrainExaggeration: snap.terrainExaggeration,
      sunHour: snap.sunHour,
      hiddenLayers,
      view: decodeUrlState(window.location.hash).view,
      place: PLACE_SLUG,
    });

    // Keep the Reports deep link (owned by ReportsPanel) when the camera rewrites the hash.
    const reports = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('reports');
    const withReports = reports ? `${hash || '#'}${hash ? '&' : ''}reports=${encodeURIComponent(reports)}` : hash;
    const nextUrl = withReports || window.location.pathname + window.location.search;
    window.history.replaceState(null, '', nextUrl);
  }, []);

  useMapInit({
    applyMapLibreScene,
    buildAllDeckLayers,
    containerRef,
    cursorPendingRef,
    cursorRafRef,
    hoveredBuildingIdRef,
    initialUrlState,
    latestRef,
    mapRef,
    onAddMeasurePoint,
    onMapReady,
    onNotify,
    onPickSite,
    overlayRef,
    pickableLayerMetaRef,
    scheduleGroundRefresh,
    setCursorTelemetry,
    setFollowAgent,
    setSelectedBarangayName,
    setSelectedFeature,
    styleReadyRef,
    syncUrlHash,
  });

  useBasemapTheme({
    googleMapsApiKey,
    mapRef,
    onNotify,
    prevStyleKeyRef,
    satelliteSource,
    styleReadyRef,
    theme,
  });

  // Percentile | Value switch and the province-wide building cut points (building colour by percentile).
  const { colorBy } = useLensViewState();
  const buildingPct = useBuildingPercentiles();
  useEffect(() => {
    void loadBuildingPercentiles();
  }, []);

  // Re-apply MapLibre layer visibility, styles, terrain, sun light, and selection
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (styleReadyRef.current) {
      applyMapLibreScene(map);
    }
    syncUrlHash(map);
  }, [
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    lensMapIndicator,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    demManifest,
    sunHour,
    selectedFeature,
    colorBy,
    buildingPct,
    applyMapLibreScene,
    syncUrlHash,
  ]);

  // Sync interleaved deck.gl layers and live measure geometry
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.setProps({ layers: buildAllDeckLayers() });
  }, [
    layers,
    layerState,
    theme,
    buildingColorMode,
    buildingConfidenceFilter,
    terrainEnabled,
    terrainExaggeration,
    demManifest,
    sunHour,
    selectedFeature,
    selectedAgentRoute,
    measureMode,
    measurePoints,
    siteCenter,
    siteRadiusM,
    profileHoverCoord,
    mobilityLoadedTick,
    buildAllDeckLayers,
  ]);

  useEffect(() => {
    const onPowerGridUpdated = () => {
      const map = mapRef.current;
      if (!map) return;
      const src = map.getSource(POWER_GRID_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (src) {
        const base = DATA_BASE;
        src.setData(`${base}data/_region/power_grid.geojson?t=${Date.now()}`);
      }
    };
    window.addEventListener('twin:power-grid-updated', onPowerGridUpdated);
    return () => window.removeEventListener('twin:power-grid-updated', onPowerGridUpdated);
  }, []);

  useEffect(() => {
    if (selectedFeature?.layerId !== 'mobility') {
      selectedAgentRef.current = null;
      setTripBuildingHighlights(null, null);
    }
  }, [selectedFeature, setTripBuildingHighlights]);

  const mobilityVisible = Boolean(layerState.mobility?.visible);
  const mobilityOpacity = layerState.mobility?.opacity ?? 0.95;

  // Active LGU switched (place switcher or following the view): update the active simulation pointer and
  // per-LGU map images. Cached LGU simulations stay alive so panning with traffic sim on is seamless.
  const placeVersionSeenRef = useRef(placeVersion);
  useEffect(() => {
    if (placeVersion === placeVersionSeenRef.current) return;
    placeVersionSeenRef.current = placeVersion;
    const activeEntry = mobilitySimsRef.current.get(PLACE_SLUG);
    setActiveSimulation(activeEntry?.sim ?? null, true);
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
    const map = mapRef.current;
    if (!map) return;
    for (const id of PLACE_SCOPED_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of PLACE_SCOPED_SOURCES) if (map.getSource(id)) map.removeSource(id);
    if (styleReadyRef.current) applyMapLibreScene(map);
    syncUrlHash(map);
  }, [placeVersion, buildAllDeckLayers, applyMapLibreScene, syncUrlHash]);

  // Bridge decks over 3D terrain (deckLayers): redraw when a place's bridge spans arrive, and when the zoom crosses
  // the level the decks start at (the overlay is not otherwise rebuilt on camera moves).
  useEffect(() => {
    const map = mapRef.current;
    const redraw = () => overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
    const off = onBridgesLoaded(redraw);
    if (!map) return off;
    // 0: no decks, 1: decks, 2: decks with lane paint
    const band = () => (map.getZoom() >= BRIDGE_PAINT_MIN_ZOOM ? 2 : map.getZoom() >= BRIDGE_3D_MIN_ZOOM ? 1 : 0);
    let last = band();
    const onZoom = () => {
      const now = band();
      if (now !== last && latestRef.current.terrainEnabled) redraw();
      last = now;
    };
    map.on('zoomend', onZoom);
    return () => {
      off();
      map.off('zoomend', onZoom);
    };
  }, [buildAllDeckLayers]);

  // Province-wide tiles: after the map settles, make the LGU at the centre of the view the active one (its
  // simulation, reports and search). Not when zoomed far out, and not while a simulation is playing on screen.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followView) return;
    const base = DATA_BASE;
    const outlines = loadLguOutlines(base);
    if (!outlines) return;
    let timer: number | null = null;
    const check = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const snap = latestRef.current;
        if (map.getZoom() < FOLLOW_MIN_ZOOM) return;
        if (snap.layerState.mobility?.visible && snap.mobilityPlaying) return;
        void outlines.then((list) => {
          const c = map.getCenter();
          const slug = lguAt(list, c.lng, c.lat);
          if (slug && slug !== PLACE_SLUG) {
            setActivePlace(base, slug).catch((err: Error) => onNotify(`Could not switch to ${slug}: ${err.message}`));
          }
        });
      }, FOLLOW_DEBOUNCE_MS);
    };
    map.on('moveend', check);
    return () => {
      map.off('moveend', check);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [followView, onNotify]);

  // Helper to build MobilitySimParams for a specific LGU slug
  const buildMobilityParams = useCallback((slug: string): MobilitySimParams => {
    const snap = latestRef.current;
    return {
      targetAgents: snap.mobilityAgentCount,
      betaScale: snap.mobilityBetaScale,
      enabledModes: snap.mobilityEnabledModes,
      selectedBarangayName: slug === PLACE_SLUG ? snap.selectedBarangayName : null,
      barangayFilter: snap.mobilityBarangayFilter,
      terrainEnabled: snap.terrainEnabled,
      terrainExaggeration: snap.terrainExaggeration,
      opacity: snap.layerState.mobility?.opacity ?? 0.95,
      congestionEnabled: snap.mobilityCongestionEnabled,
      congestionLoadScale: snap.mobilityCongestionLoad,
      signalsEnabled: snap.mobilitySignalsEnabled,
      signalControlMode: snap.mobilitySignalControlMode,
      gravityLambdaKm: snap.mobilityGravityLambda,
      attrBlend: snap.mobilityAttrBlend,
      colorMode: snap.mobilityColorMode,
    };
  }, []);

  useMobilityLoader({
    buildAllDeckLayers,
    buildMobilityParams,
    latestRef,
    mapRef,
    mobilityAbortControllersRef,
    mobilityFailedSlugsRef,
    mobilityFrameTickRef,
    mobilityLoadingSlugsRef,
    mobilitySimLiveVersionRef,
    mobilitySimTimeRef,
    mobilitySimsRef,
    mobilityVisible,
    mobilityVisibleSlugsRef,
    onNotify,
    overlayRef,
    placeVersion,
    scheduleGroundRefresh,
    setMobilityLoadedTick,
    setMobilityStats,
  });

  useMobilityTimeSync({
    buildAllDeckLayers,
    buildMobilityParams,
    latestRef,
    mobilityFrameTickRef,
    mobilityLastSyncedTimeRef,
    mobilityOpacity,
    mobilitySimTimeRef,
    mobilitySimsRef,
    mobilityTimeHours,
    mobilityVisible,
    mobilityVisibleSlugsRef,
    overlayRef,
    setMobilityStats,
  });

  useMobilityPausedRefresh({
    buildAllDeckLayers,
    latestRef,
    mobilityAgentCount,
    mobilityBarangayFilter,
    mobilityBetaScale,
    mobilityColorMode,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityEnabledModes,
    mobilityFrameTickRef,
    mobilityLoadedTick,
    mobilityOpacity,
    mobilityPlaying,
    mobilityShowCongestedRoads,
    mobilityShowSignals,
    mobilitySignalControlMode,
    mobilitySignalsEnabled,
    mobilitySimTimeRef,
    mobilitySimsRef,
    mobilityVisible,
    mobilityVisibleSlugsRef,
    overlayRef,
    selectedBarangayName,
    setMobilityStats,
    terrainEnabled,
    terrainExaggeration,
  });

  useMobilityAnimation({
    buildAllDeckLayers,
    buildMobilityParams,
    latestRef,
    mapRef,
    mobilityFrameTickRef,
    mobilityLastRibbonMsRef,
    mobilityLastSyncedTimeRef,
    mobilityLastUiSyncMsRef,
    mobilityLoadedTick,
    mobilityPlaying,
    mobilitySimTimeRef,
    mobilitySimsRef,
    mobilityVisible,
    mobilityVisibleSlugsRef,
    overlayRef,
    selectedAgentRef,
    setFollowAgent,
    setMobilityStats,
    setMobilityTimeHours,
    setSelectedFeature,
  });

  // Plan view: redraw the scenario overlay when it changes, and swap the simulation onto the scenario
  // network (or back to today's) when "run in Simulate" changes.
  useEffect(() => {
    let overlaySeen = getPlanState().overlayVersion;
    let focusSeen = getPlanState().focus?.seq ?? 0;
    return subscribePlan(() => {
      const st = getPlanState();
      const map = mapRef.current;
      if (map && st.focus && st.focus.seq !== focusSeen) {
        focusSeen = st.focus.seq;
        map.easeTo({ center: [st.focus.lon, st.focus.lat], zoom: Math.max(map.getZoom(), st.focus.zoom), duration: 700 });
      }
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateScenarioOverlay(map);
      }
      const entry = mobilitySimsRef.current.get(PLACE_SLUG);
      if (!entry || st.liveVersion === mobilitySimLiveVersionRef.current) return;
      mobilitySimLiveVersionRef.current = st.liveVersion;
      const live = liveScenario();
      const ds = live?.dataset ?? entry.baseDataset;
      if (ds === entry.dataset) return;
      const wasScenario = entry.dataset !== entry.baseDataset;
      entry.dataset = ds;
      // the edited network takes over the running simulation: travellers keep their trips and positions,
      // those whose way on was closed are re-planned (edits only append roads, so routes stay valid)
      const sim = new MobilitySimulation(ds);
      const swap = sim.adoptFrom(entry.sim);
      if (live?.signalTimings.length) applySignalTimings(sim, live.signalTimings);
      attachHomeVehicles(sim, ds);
      if (mobilityVisibleSlugsRef.current.includes(PLACE_SLUG)) sim.setLive(true);
      entry.sim.setLive(false);
      entry.sim = sim;
      setActiveSimulation(sim, true);
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
      noteLiveSwap(sim.getSimHours(), swap);
      if (Boolean(live) !== wasScenario) onNotify(live ? `Simulating scenario “${st.scenario?.name ?? ''}”` : 'Simulating today’s network');
      else if (swap.rerouted || swap.dropped) onNotify(`Re-planned ${swap.rerouted} traveller${swap.rerouted === 1 ? '' : 's'} around the change${swap.dropped ? ` (${swap.dropped} could not reach their destination)` : ''}`);
    });
  }, [buildAllDeckLayers, onNotify]);

  // Water view: redraw watershed overlays (candidates, upstream catchment, dam axis, reservoir) on store updates
  useEffect(() => {
    let overlaySeen = getWaterState().overlayVersion;
    return subscribeWater(() => {
      const st = getWaterState();
      const map = mapRef.current;
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateWatershedOverlay(map);
      }
      if (map) {
        map.getCanvas().style.cursor = st.damDrawMode || st.hydroPickMode ? 'crosshair' : '';
      }
    });
  }, []);

  // Governance CRUD: redraw records overlay pins & sync crosshair cursor for placeBuildingMode
  useEffect(() => {
    let overlaySeen = getRecordsState().overlayVersion;
    return subscribeRecords(() => {
      const st = getRecordsState();
      const map = mapRef.current;
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateRecordsOverlay(map);
      }
      if (map && (st.placePinSpec || st.placeBuildingMode || st.buildingDraw.tool !== 'none')) {
        map.getCanvas().style.cursor = 'crosshair';
      } else if (map && !getWaterState().damDrawMode && !getWaterState().hydroPickMode) {
        map.getCanvas().style.cursor = '';
      }
    });
  }, []);

  // Keep cursor synchronized with measure and site-pick modes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor =
      measureMode !== 'off' || sitePickMode ? 'crosshair' : '';
  }, [measureMode, sitePickMode]);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      setDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(geo)?json$/i.test(file.name)) {
      onNotify('Drop a .geojson or .json file to mount it on the map');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as GeoJSON.GeoJSON;
      const name = file.name.replace(/\.(geo)?json$/i, '') || 'Dropped GeoJSON';
      const def = createGeoJsonLayerDef({ name, geojson: parsed });
      registerLayer(def);
      onNotify(`Mounted "${name}"`);
    } catch {
      onNotify(`Could not parse "${file.name}" as GeoJSON`);
    }
  };

  return (
    <div
      className={`twin-viewport ${dragOver ? 'drop-active' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
    >
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
        aria-label={`${getPlaceMeta().displayName} 3D Digital Twin Map`}
      />
      {cursorTelemetry && (
        <div
          className="hud-cursor-telemetry glass-panel"
          aria-live="off"
          title="Cursor coordinates & Copernicus GLO-30 ground elevation"
        >
          <Mountain size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span>
            {cursorTelemetry.lat.toFixed(4)}° N, {cursorTelemetry.lon.toFixed(4)}° E
          </span>
          <span className="telemetry-sep" aria-hidden="true">
            ·
          </span>
          <strong style={{ color: 'var(--text-primary)' }}>
            {formatElevation(cursorTelemetry.elev)}
          </strong>
        </div>
      )}
    </div>
  );
}
