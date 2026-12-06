/** Creates the MapLibre map and deck.gl overlay once, and wires every map event (clicks, hover, cursor, moves, drops). */
import { MapLibreOverlay } from '@deck.gl/maplibre';
import maplibregl, {} from 'maplibre-gl';
import { useEffect } from 'react';
import { BOUNDARIES_CITY_FILL_ID, BOUNDARIES_FILL_ID } from '../../layers/builtins/boundariesLayer';
import { lensClickLevel } from '../../indicators/lensViews';
import { getLensViewState } from '../../indicators/lensViewStore';
import { TERRAIN_SOURCE_ID } from '../../layers/builtins/terrainLayer';
import {
  BUILDINGS_LABELS_LAYER_ID,
  BUILDINGS_SOURCE_ID,
  buildingLayerIds,
  isBuildingLayerId,
  setBuildingState,
} from '../../layers/builtins/buildingsLayer';
import type {
  SelectedFeature,
} from '../../layers/types';
import { pickMapFeature } from '../../utils/mapPick';
import { getPlaceMeta } from '../../utils/place';
import { clickJunctionSign, getPlanState, handlePlanClick, setHoverApproach, setHoverSegment } from '../../scenario/store';
import { LANE_ARROW_LAYER, LANE_PANEL_LAYER, LANE_PLATE_LAYER, LANE_SIGN_LAYER, laneDetailVisible, laneRoadAt, laneRoadSegmentAt } from '../../layers/builtins/laneDetailLayer';

/** How far (px) a click or hover reaches for a deck.gl object: travellers move, so an exact pixel is too strict. */
export const DECK_PICK_RADIUS_PX = 8;
import {
  RECORDS_3D_EXTRUSION_ID,
  RECORDS_CIRCLE_LAYER_ID,
  RECORDS_DRAFT_MIDPOINTS_ID,
  RECORDS_DRAFT_VERTICES_ID,
} from '../../layers/builtins/recordsOverlayLayer';
import { extractPrimaryRing, ringAreaM2 } from '../../records/buildingGeometry';
import {
  addDrawVertex,
  addSplitPoint,
  beginEditBuilding,
  beginSplitBuilding,
  commitDrawnBuilding,
  getRecordsState,
  insertDrawVertex,
  moveDrawVertex,
  quickDeleteBuilding,
  removeDrawVertex,
  setPlacePinSpec,
} from '../../records/store';
import {
  WATERSHED_CANDIDATES_ID,
  WATERSHED_STREAMS_LINE_ID,
} from '../../layers/builtins/watershedLayer';
import {
  addDamAxisPoint,
  getWaterState,
  handleHydroMapClick,
  selectWaterReach,
  setWaterTab,
} from '../../watershed/store';
import {
  ROAD_INV_JUNCTION_ID,
  ROAD_INV_JUNCTION_MINOR_ID,
  ROAD_INV_LINE_ID,
  ROAD_INV_SOURCE_ID,
} from '../../layers/builtins/roadInventoryLayer';
import {
  ensurePmtilesProtocol,
  getBasemapStyle,
} from './basemap';
import {
  BACKGROUND_PICK_LAYERS,
  NO_BACKGROUND_LAYERS,
} from './constants';
import type { ViewportContext } from './context';

export type MapInitContext = Pick<
  ViewportContext,
  | 'applyMapLibreScene'
  | 'buildAllDeckLayers'
  | 'containerRef'
  | 'cursorPendingRef'
  | 'cursorRafRef'
  | 'hoveredBuildingIdRef'
  | 'initialUrlState'
  | 'latestRef'
  | 'mapRef'
  | 'onAddMeasurePoint'
  | 'onMapReady'
  | 'onNotify'
  | 'onPickSite'
  | 'overlayRef'
  | 'pickableLayerMetaRef'
  | 'scheduleGroundRefresh'
  | 'setCursorTelemetry'
  | 'setFollowAgent'
  | 'setSelectedBarangayName'
  | 'setSelectedFeature'
  | 'styleReadyRef'
  | 'syncUrlHash'
>;

export function useMapInit(ctx: MapInitContext): void {
  const {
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
  } = ctx;
  // Initialize MapLibre + MapLibreOverlay once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    ensurePmtilesProtocol();

    const map = new maplibregl.Map({
      container,
      style: getBasemapStyle(latestRef.current.theme),
      center: initialUrlState.center ?? getPlaceMeta().homeView.center,
      zoom: initialUrlState.zoom ?? getPlaceMeta().homeView.zoom,
      pitch: initialUrlState.pitch ?? getPlaceMeta().homeView.pitch,
      bearing: initialUrlState.bearing ?? getPlaceMeta().homeView.bearing,
      maxPitch: 85,
      canvasContextAttributes: { antialias: true },
      attributionControl: {
        compact: true,
        customAttribution:
          'Data © OpenStreetMap contributors (ODbL), Overture Maps, Project NOAH (UP), PSA, WorldPop, ESA WorldCover (CC BY 4.0)',
      },
    });

    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __twinMap?: unknown }).__twinMap = map;
    if (window.matchMedia('(max-width: 720px)').matches) {
      // Start with the credits collapsed behind the (i) button on phones.
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
    }
    // Panning away stops following a traveller; a two-finger pinch or twist (zoom, orbit) does not.
    map.on('dragstart', (e) => {
      const oe = (e as { originalEvent?: Event }).originalEvent;
      if (oe && 'touches' in oe && (oe as TouchEvent).touches.length > 1) return;
      setFollowAgent(false);
    });
    map.on('moveend', scheduleGroundRefresh);
    map.on('sourcedata', (e) => {
      if (e.sourceId?.startsWith(TERRAIN_SOURCE_ID) && e.isSourceLoaded) scheduleGroundRefresh();
    });
    onMapReady(map);

    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

    const overlay = new MapLibreOverlay({
      interleaved: true,
      pickingRadius: DECK_PICK_RADIUS_PX,
      layers: buildAllDeckLayers(),
    });
    overlayRef.current = overlay;
    map.addControl(overlay);

    const handleStyleLoad = () => {
      styleReadyRef.current = true;
      applyMapLibreScene(map);
      overlay.setProps({ layers: buildAllDeckLayers() });
    };

    const handleMoveEnd = () => {
      syncUrlHash(map);
    };

    let draggingVertexIdx: number | null = null;

    const handleMouseDown = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if ((drawSt.tool !== 'edit' && drawSt.tool !== 'draw') || e.originalEvent.button !== 0) return;
      if (!map.getLayer(RECORDS_DRAFT_VERTICES_ID)) return;
      const box: [[number, number], [number, number]] = [
        [e.point.x - 9, e.point.y - 9],
        [e.point.x + 9, e.point.y + 9],
      ];
      const vHits = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_VERTICES_ID] });
      const idx = vHits[0]?.properties?.idx;
      if (typeof idx === 'number') {
        draggingVertexIdx = idx;
        map.dragPan.disable();
        map.getCanvas().style.cursor = 'grabbing';
        e.preventDefault();
      }
    };

    const handleMouseUp = () => {
      if (draggingVertexIdx !== null) {
        draggingVertexIdx = null;
        map.dragPan.enable();
      }
    };

    const handleContextMenu = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if (drawSt.tool !== 'edit' && drawSt.tool !== 'draw') return;
      if (!map.getLayer(RECORDS_DRAFT_VERTICES_ID)) return;
      const box: [[number, number], [number, number]] = [
        [e.point.x - 9, e.point.y - 9],
        [e.point.x + 9, e.point.y + 9],
      ];
      const vHits = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_VERTICES_ID] });
      const idx = vHits[0]?.properties?.idx;
      if (typeof idx === 'number') {
        e.preventDefault();
        removeDrawVertex(idx);
      }
    };

    const handleDblClick = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if (drawSt.tool === 'draw' && drawSt.draftVertices.length >= 3) {
        e.preventDefault();
        void commitDrawnBuilding().then((saved) => {
          if (saved) onNotify(`Created 3D building (${saved.payload.footprintM2} m², ${saved.payload.actualFloors}F)`);
        });
      }
    };

    const handleMouseMove = (e: maplibregl.MapMouseEvent) => {
      if (draggingVertexIdx !== null) {
        moveDrawVertex(draggingVertexIdx, [e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      cursorPendingRef.current = [e.lngLat.lng, e.lngLat.lat];
      // Lane detail: hovering a painted lane arrow shows that approach's lane connections; signs get a pointer.
      if (getPlanState().scenario && map.getLayer(LANE_ARROW_LAYER)) {
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - 6, e.point.y - 6],
          [e.point.x + 6, e.point.y + 6],
        ];
        const arrow = map.queryRenderedFeatures(box, { layers: [LANE_ARROW_LAYER] })[0];
        setHoverApproach(arrow ? Number(arrow.properties?.edge) : null);
        if (getPlanState().tool !== 'road' && getPlanState().tool !== 'none' && map.getLayer(ROAD_INV_LINE_ID) && map.getZoom() >= 15) {
          const road = arrow ? undefined : map.queryRenderedFeatures(box, { layers: [ROAD_INV_LINE_ID] }).find((f) => typeof f.properties?.seg === 'number');
          const drawn = arrow || road ? undefined : laneRoadSegmentAt(map, e.point);
          setHoverSegment(road ? (road.properties!.seg as number) : drawn ?? null);
        }
        const overSign = map.getLayer(LANE_SIGN_LAYER) ? map.queryRenderedFeatures(e.point, { layers: [LANE_SIGN_LAYER, LANE_PANEL_LAYER] }).some((f) => f.properties?.kind === 'sign' || f.properties?.kind === 'mode') : false;
        if (overSign) map.getCanvas().style.cursor = 'pointer';
        else if (map.getCanvas().style.cursor === 'pointer') map.getCanvas().style.cursor = '';
      }
      if (cursorRafRef.current === null) {
        cursorRafRef.current = window.requestAnimationFrame(() => {
          cursorRafRef.current = null;
          const pos = cursorPendingRef.current;
          if (!pos) return;
          const elev = latestRef.current.sampleElevation(pos[0], pos[1]);
          setCursorTelemetry({ lon: pos[0], lat: pos[1], elev });
        });
      }

      const canvas = map.getCanvas();
      const recMove = getRecordsState();
      if (
        latestRef.current.measureMode !== 'off' ||
        latestRef.current.sitePickMode ||
        getPlanState().tool !== 'none' ||
        Boolean(recMove.placePinSpec) ||
        recMove.placeBuildingMode ||
        recMove.buildingDraw.tool !== 'none'
      ) {
        canvas.style.cursor = 'crosshair';
        return;
      }

      let hoveringDeck = false;
      try {
        const deckHit = overlay.pickObject({
          x: e.point.x,
          y: e.point.y,
          radius: DECK_PICK_RADIUS_PX,
        });
        hoveringDeck = Boolean(
          deckHit && (deckHit.object || (deckHit.layer && deckHit.index >= 0))
        );
      } catch {
        hoveringDeck = false;
      }

      const activeLayerIds = pickableLayerMetaRef.current
        .map((m) => m.mapLayerId)
        .filter((id) => Boolean(map.getLayer(id)));

      const picked =
        !hoveringDeck && activeLayerIds.length > 0
          ? pickMapFeature(map, e.point, activeLayerIds, BACKGROUND_PICK_LAYERS)
          : null;

      const hoveredBuilding =
        picked && (isBuildingLayerId(picked.layer?.id) || picked.layer?.id === BUILDINGS_LABELS_LAYER_ID)
          ? picked
          : undefined;
      const nextHoveredId =
        (hoveredBuilding?.properties?.id as string | number | undefined) ??
        hoveredBuilding?.id ??
        null;

      if (hoveredBuildingIdRef.current !== nextHoveredId) {
        if (
          hoveredBuildingIdRef.current !== null &&
          map.getSource(BUILDINGS_SOURCE_ID)
        ) {
          setBuildingState(map, hoveredBuildingIdRef.current, { hover: false });
        }
        hoveredBuildingIdRef.current = nextHoveredId;
        if (nextHoveredId !== null && map.getSource(BUILDINGS_SOURCE_ID)) {
          setBuildingState(map, nextHoveredId, { hover: true });
        }
      }

      const hasInteractiveHit =
        hoveringDeck ||
        (picked !== null && !BACKGROUND_PICK_LAYERS.has(picked.layer?.id ?? '')) ||
        (map.getZoom() >= 15 && laneDetailVisible(map) && laneRoadSegmentAt(map, e.point) !== undefined);
      canvas.style.cursor = hasInteractiveHit ? 'pointer' : '';
    };

    const handleClick = (e: maplibregl.MapMouseEvent) => {
      if (latestRef.current.measureMode !== 'off') {
        onAddMeasurePoint([e.lngLat.lng, e.lngLat.lat]);
        return;
      }

      if (latestRef.current.sitePickMode && onPickSite) {
        onPickSite([e.lngLat.lng, e.lngLat.lat]);
        return;
      }

      // Lane detail: junction signs and the signal panels' mode button edit the scenario's junction.
      if (getPlanState().scenario) {
        const signIds = [LANE_SIGN_LAYER, LANE_PANEL_LAYER].filter((id) => Boolean(map.getLayer(id)));
        const hit = signIds.length
          ? map
              .queryRenderedFeatures(e.point, { layers: signIds })
              .map((f) => f.properties)
              .find((p) => p && (p.kind === 'sign' || p.kind === 'mode'))
          : undefined;
        if (hit && clickJunctionSign(Number(hit.node), Number(hit.edge), hit.kind === 'mode' ? 'mode' : String(hit.sign))) return;
      }

      // Plan view tools: pick roads / junctions, draw a road.
      if (getPlanState().tool !== 'none') {
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - 10, e.point.y - 10],
          [e.point.x + 10, e.point.y + 10],
        ];
        const present = (ids: string[]) => ids.filter((id) => Boolean(map.getLayer(id)));
        const lineIds = present([ROAD_INV_LINE_ID]);
        const junctionIds = present([ROAD_INV_JUNCTION_ID, ROAD_INV_JUNCTION_MINOR_ID]);
        const inventorySeg = lineIds.length
          ? map.queryRenderedFeatures(box, { layers: lineIds }).map((f) => f.properties?.seg).find((v) => typeof v === 'number')
          : undefined;
        // a click on the drawn lanes counts too (they are much wider than the inventory line)
        const seg = inventorySeg ?? (map.getZoom() >= 15 ? laneRoadSegmentAt(map, e.point) : undefined);
        const junctionHit = junctionIds.length
          ? map.queryRenderedFeatures(box, { layers: junctionIds }).find((f) => typeof f.properties?.sim_node === 'number')
          : undefined;
        // the lane-detail junction plate counts as the junction too
        const plateHit = !junctionHit && map.getLayer(LANE_PLATE_LAYER) ? map.queryRenderedFeatures(e.point, { layers: [LANE_PLATE_LAYER] })[0] : undefined;
        const node = junctionHit ? (junctionHit.properties!.sim_node as number) : plateHit ? Number(plateHit.properties?.node) : undefined;
        const additive = Boolean((e.originalEvent as MouseEvent | undefined)?.shiftKey);
        const used = handlePlanClick({ lngLat: [e.lngLat.lng, e.lngLat.lat], segment: seg ?? null, junctionNode: node ?? null, additive });
        if (used && getPlanState().tool !== 'road') {
          // open the inspector on what was picked: its scenario section holds the controls
          const st = getPlanState();
          if (st.pickedNode !== null) {
            const props = junctionHit?.properties ?? { control: 'none', sim_node: st.pickedNode, legs: null };
            setSelectedFeature({
              layerId: 'road-inventory',
              layerName: 'Road Inventory',
              id: `junction-${st.pickedNode}`,
              coordinates: [e.lngLat.lng, e.lngLat.lat],
              properties: { ...props, sim_node: st.pickedNode },
            });
          } else if (st.picked.length && seg !== undefined) {
            const wanted = st.picked.includes(seg) ? seg : st.picked[st.picked.length - 1];
            const line =
              map.queryRenderedFeatures(box, { layers: lineIds }).find((f) => f.properties?.seg === wanted) ??
              // clicked on the drawn lanes, away from the thin inventory line: take the segment's attributes from the tiles
              map.querySourceFeatures(ROAD_INV_SOURCE_ID, { sourceLayer: 'road_inventory', filter: ['==', ['get', 'seg'], wanted] })[0];
            if (line) {
              setSelectedFeature({
                layerId: 'road-inventory',
                layerName: 'Road Inventory',
                id: line.properties!.seg as number,
                coordinates: [e.lngLat.lng, e.lngLat.lat],
                properties: { ...line.properties },
              });
            }
          } else if (!st.picked.length) {
            setSelectedFeature(null);
          }
        }
        if (used) return;
      }

      const recState = getRecordsState();
      const drawSt = recState.buildingDraw;

      // 3D Building Graphical CRUD Tools: Draw, Edit, Split, Delete
      if (drawSt.tool !== 'none') {
        const pickBuildingAtPoint = () => {
          // 1. Check user-drawn / edited 3D buildings first
          if (map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
            const hits3d = map.queryRenderedFeatures(e.point, { layers: [RECORDS_3D_EXTRUSION_ID] });
            const h = hits3d[0];
            if (h && typeof h.properties?.recordId === 'string') {
              const rec = recState.byId[h.properties.recordId];
              if (rec && rec.footprint) {
                return {
                  recordId: rec.id,
                  baselineId: rec.targetId ?? null,
                  ring: rec.footprint,
                  bclass: rec.payload.actualClass,
                  floors: rec.payload.actualFloors,
                  heightM: rec.payload.actualHeightM,
                  barangay: rec.barangay,
                  label: rec.payload.label,
                };
              }
            }
          }
          // 2. Check baseline Overture / OSM 3D buildings
          const bLayers = buildingLayerIds().filter((id) => Boolean(map.getLayer(id)));
          if (bLayers.length > 0) {
            const bHits = map.queryRenderedFeatures(e.point, { layers: bLayers });
            const bh = bHits[0];
            if (bh) {
              const ring = extractPrimaryRing(bh.geometry);
              const bid =
                bh.properties?.id !== undefined && bh.properties?.id !== null
                  ? String(bh.properties.id)
                  : bh.id !== undefined
                    ? String(bh.id)
                    : null;
              if (ring && bid) {
                const p = bh.properties ?? {};
                const h = Number(p.effective_height ?? p.height);
                const fl = Number(p.num_floors);
                let detectedBrgy = typeof p.barangay === 'string' ? p.barangay : undefined;
                if (!detectedBrgy && map.getLayer(BOUNDARIES_FILL_ID)) {
                  const brgyHit = map
                    .queryRenderedFeatures(e.point, { layers: [BOUNDARIES_FILL_ID] })
                    .find((f) => f.properties?.level === 'barangay' && typeof f.properties?.name === 'string');
                  if (brgyHit) detectedBrgy = String(brgyHit.properties.name).trim();
                }
                return {
                  recordId: null,
                  baselineId: bid,
                  ring,
                  bclass: typeof p.bclass === 'string' ? p.bclass : 'residential',
                  floors: Number.isFinite(fl) && fl > 0 ? fl : undefined,
                  heightM: Number.isFinite(h) && h > 0 ? h : undefined,
                  barangay: detectedBrgy,
                  label: typeof p.name === 'string' ? p.name : undefined,
                };
              }
            }
          }
          return null;
        };

        if (drawSt.tool === 'draw') {
          addDrawVertex([e.lngLat.lng, e.lngLat.lat]);
          return;
        }

        if (drawSt.tool === 'edit') {
          if (drawSt.draftVertices.length >= 3 && map.getLayer(RECORDS_DRAFT_MIDPOINTS_ID)) {
            const box: [[number, number], [number, number]] = [
              [e.point.x - 8, e.point.y - 8],
              [e.point.x + 8, e.point.y + 8],
            ];
            const mHit = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_MIDPOINTS_ID] })[0];
            const afterIdx = mHit?.properties?.afterIdx;
            if (typeof afterIdx === 'number') {
              insertDrawVertex(afterIdx, [e.lngLat.lng, e.lngLat.lat]);
              return;
            }
          }
          if (drawSt.draftVertices.length === 0) {
            const picked = pickBuildingAtPoint();
            if (picked) {
              beginEditBuilding(picked);
              onNotify('Drag corners to reshape · Click blue midpoints to add · Press Save Shape');
            } else {
              onNotify('Click directly on a 3D building to edit its shape');
            }
          }
          return;
        }

        if (drawSt.tool === 'split') {
          if (drawSt.draftVertices.length === 0) {
            const picked = pickBuildingAtPoint();
            if (picked) {
              beginSplitBuilding(picked);
              onNotify('Now click 2 points across the building to draw the split line');
            } else {
              onNotify('Click directly on a 3D building to select it for splitting');
            }
          } else {
            addSplitPoint([e.lngLat.lng, e.lngLat.lat]);
          }
          return;
        }

        if (drawSt.tool === 'delete') {
          const picked = pickBuildingAtPoint();
          if (picked) {
            void quickDeleteBuilding({
              recordId: picked.recordId,
              baselineId: picked.baselineId,
              coords: [e.lngLat.lng, e.lngLat.lat],
              barangay: picked.barangay,
              bclass: picked.bclass,
              floors: picked.floors,
              heightM: picked.heightM,
              footprintM2: Math.round(ringAreaM2(picked.ring)),
            }).then(() => {
              onNotify(
                picked.baselineId
                  ? 'Building demolished / hidden (revert anytime in Records Table)'
                  : 'Deleted custom 3D building'
              );
            });
          } else {
            onNotify('Click directly on a 3D building to delete it');
          }
          return;
        }
      }

      if (recState.placePinSpec || recState.placeBuildingMode) {
        const spec = recState.placePinSpec ?? {
          track: 'governance',
          entityType: 'custom_building',
          label: 'New Missing Building',
        };
        let detectedBarangay = '';
        let barangayApprox = false;
        if (map.getLayer(BOUNDARIES_FILL_ID)) {
          const bHits = map.queryRenderedFeatures(e.point, { layers: [BOUNDARIES_FILL_ID] });
          const bHit = bHits.find((f) => f.properties?.level === 'barangay' && typeof f.properties?.name === 'string');
          if (bHit) {
            detectedBarangay = String(bHit.properties.name).trim();
            const bSrc = String(bHit.properties.boundary_source ?? '');
            barangayApprox = bSrc.toLowerCase().includes('approximate');
          }
        }
        if (!detectedBarangay) {
          const list = latestRef.current.barangayAnalytics?.barangays ?? [];
          let bestDist = Infinity;
          for (const b of list) {
            if (!b.centroid) continue;
            const dx = b.centroid[0] - e.lngLat.lng;
            const dy = b.centroid[1] - e.lngLat.lat;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDist) {
              bestDist = d2;
              detectedBarangay = b.name;
              barangayApprox = true;
            }
          }
        }
        setPlacePinSpec(null);
        setSelectedFeature({
          layerId: 'records-overlay',
          layerName: 'Field & Tax Records',
          id: `new-${spec.entityType}`,
          coordinates: [e.lngLat.lng, e.lngLat.lat],
          properties: {
            name: spec.label,
            mode: 'create',
            track: spec.track,
            entityType: spec.entityType,
            barangay: detectedBarangay,
            barangayApprox,
          },
        });
        return;
      }

      if (map.getLayer(RECORDS_CIRCLE_LAYER_ID) || map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
        const recLayers = [RECORDS_CIRCLE_LAYER_ID, RECORDS_3D_EXTRUSION_ID].filter((id) => Boolean(map.getLayer(id)));
        const box: [[number, number], [number, number]] = [
          [e.point.x - 8, e.point.y - 8],
          [e.point.x + 8, e.point.y + 8],
        ];
        const recHits = map.queryRenderedFeatures(box, { layers: recLayers });
        const recHit = recHits[0];
        if (recHit && recHit.properties?.recordId) {
          const coords =
            recHit.geometry.type === 'Point'
              ? ([recHit.geometry.coordinates[0], recHit.geometry.coordinates[1]] as [number, number])
              : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);
          setSelectedFeature({
            layerId: 'records-overlay',
            layerName: 'Field & Tax Records',
            id: String(recHit.properties.recordId),
            coordinates: coords,
            properties: {
              name: String(recHit.properties.label || 'Field Record'),
              recordId: String(recHit.properties.recordId),
              targetId: String(recHit.properties.targetId || ''),
            },
          });
          return;
        }
      }

      const wsState = getWaterState();
      if (wsState.damDrawMode) {
        addDamAxisPoint([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      if (wsState.hydroPickMode) {
        handleHydroMapClick([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      if (wsState.loaded && map.getLayer(WATERSHED_STREAMS_LINE_ID)) {
        const wsLayers = [WATERSHED_CANDIDATES_ID, WATERSHED_STREAMS_LINE_ID].filter((id) => map.getLayer(id));
        if (wsLayers.length > 0) {
          const nearest = pickMapFeature(map, e.point, wsLayers, NO_BACKGROUND_LAYERS);
          const hit =
            nearest && (typeof nearest.properties?.reach_id === 'number' || typeof nearest.properties?.id === 'number')
              ? nearest
              : undefined;
          if (hit) {
            const rid =
              typeof hit.properties?.reach_id === 'number'
                ? hit.properties.reach_id
                : (hit.properties?.id as number);
            selectWaterReach(rid);
            if (wsState.tab === 'screener') setWaterTab('catchment');
            return;
          }
        }
      }

      try {
        const deckHit = overlay.pickObject({
          x: e.point.x,
          y: e.point.y,
          radius: DECK_PICK_RADIUS_PX,
        });
        if (deckHit && (deckHit.object || (deckHit.layer && deckHit.index >= 0))) {
          return;
        }
      } catch {
        // Ignore if deck is mid-transition
      }

      const activeLayerIds = pickableLayerMetaRef.current
        .map((m) => m.mapLayerId)
        .filter((id) => Boolean(map.getLayer(id)));
      // the road drawn by Lane Detail under the cursor (its own layers are not in the pickable list)
      const laneRoad = laneRoadAt(map, e.point);
      const openLaneRoad = () => {
        setSelectedBarangayName(null);
        setSelectedFeature({
          layerId: 'road-inventory',
          layerName: 'Road Inventory',
          id: laneRoad!.seg as number,
          coordinates: [e.lngLat.lng, e.lngLat.lat],
          properties: laneRoad!,
        });
      };

      if (activeLayerIds.length === 0) {
        if (laneRoad) {
          openLaneRoad();
          return;
        }
        setSelectedFeature(null);
        setSelectedBarangayName(null);
        return;
      }

      // Lens level: while a lens view is on (or the lens map shows election results), a click opens only the unit of
      // its level (the LGU, the barangay, or a building), whatever else is under the cursor.
      const snapL = latestRef.current;
      const lockLevel = lensClickLevel(getLensViewState(), Boolean(snapL.layerState['lens-map']?.visible), snapL.lensMapIndicator);
      if (lockLevel === 'building') {
        const buildingLayers = activeLayerIds.filter((id) => isBuildingLayerId(id) || id === BUILDINGS_LABELS_LAYER_ID);
        const b = buildingLayers.length ? pickMapFeature(map, e.point, buildingLayers, NO_BACKGROUND_LAYERS) : null;
        if (!b) {
          setSelectedFeature(null);
          setSelectedBarangayName(null);
          return;
        }
        const bp = (b.properties ?? {}) as Record<string, unknown>;
        setSelectedFeature({
          layerId: 'buildings',
          layerName: '3D Buildings',
          id: (typeof bp.id === 'string' || typeof bp.id === 'number' ? bp.id : undefined) ?? b.id,
          coordinates: [e.lngLat.lng, e.lngLat.lat],
          properties: bp,
        });
        return;
      }
      if (lockLevel === 'barangay' && map.getLayer(BOUNDARIES_FILL_ID)) {
        const b = map
          .queryRenderedFeatures(e.point, { layers: [BOUNDARIES_FILL_ID] })
          .find((f) => f.properties?.level === 'barangay' && typeof f.properties?.name === 'string')?.properties;
        if (b && typeof b.lgu === 'string') {
          const name = String(b.name).trim();
          setSelectedBarangayName(name);
          setSelectedFeature({
            layerId: 'boundaries',
            layerName: 'Barangay Boundaries',
            coordinates: [e.lngLat.lng, e.lngLat.lat],
            properties: { name, level: 'barangay', lgu: b.lgu },
          });
          return;
        }
      }
      if (lockLevel && map.getLayer(BOUNDARIES_CITY_FILL_ID)) {
        const city = map.queryRenderedFeatures(e.point, { layers: [BOUNDARIES_CITY_FILL_ID] })[0]?.properties;
        if (city && typeof city.lgu === 'string') {
          setSelectedBarangayName(null);
          setSelectedFeature({
            layerId: 'lgu-boundary',
            layerName: 'City / Municipal Boundary',
            coordinates: [e.lngLat.lng, e.lngLat.lat],
            properties: { name: typeof city.name === 'string' ? city.name : city.lgu, level: 'city', lgu: city.lgu },
          });
          return;
        }
      }

      // Nearby roads, junctions, streams and points win over the area under the cursor; the barangay
      // fill is chosen only when nothing else is within reach (see utils/mapPick.ts).
      const preferred = pickMapFeature(map, e.point, activeLayerIds, BACKGROUND_PICK_LAYERS);

      // a click on the drawn lanes means that road, unless something else (not a background fill) is nearer
      if (laneRoad && (!preferred || BACKGROUND_PICK_LAYERS.has(preferred.layer?.id ?? ''))) {
        openLaneRoad();
        return;
      }

      if (!preferred) {
        setSelectedFeature(null);
        setSelectedBarangayName(null);
        return;
      }

      const meta = pickableLayerMetaRef.current.find(
        (m) => m.mapLayerId === preferred.layer?.id
      );

      const props = (preferred.properties ?? {}) as Record<string, unknown>;
      const isBuildingOrLabel =
        isBuildingLayerId(preferred.layer?.id) ||
        preferred.layer?.id === BUILDINGS_LABELS_LAYER_ID;
      const featureId =
        (typeof props.id === 'string' || typeof props.id === 'number'
          ? props.id
          : undefined) ?? preferred.id;


      if (
        preferred.layer?.id === BOUNDARIES_FILL_ID &&
        props.level === 'barangay' &&
        typeof props.name === 'string' &&
        props.name.trim()
      ) {
        setSelectedBarangayName(props.name.trim());
      }

      const nextFeature: SelectedFeature = {
        layerId: isBuildingOrLabel
          ? 'buildings'
          : meta?.def.id ?? preferred.layer?.id ?? 'unknown',
        layerName: isBuildingOrLabel
          ? '3D Buildings'
          : meta?.def.name ?? preferred.layer?.id ?? 'Layer',
        id: featureId,
        coordinates: [e.lngLat.lng, e.lngLat.lat],
        properties: props,
      };
      setSelectedFeature(nextFeature);
    };

    map.on('style.load', handleStyleLoad);
    map.on('moveend', handleMoveEnd);
    map.on('mousedown', handleMouseDown);
    map.on('mouseup', handleMouseUp);
    map.on('contextmenu', handleContextMenu);
    map.on('dblclick', handleDblClick);
    map.on('mousemove', handleMouseMove);
    map.on('click', handleClick);

    return () => {
      styleReadyRef.current = false;
      if (cursorRafRef.current !== null) {
        window.cancelAnimationFrame(cursorRafRef.current);
        cursorRafRef.current = null;
      }
      map.off('style.load', handleStyleLoad);
      map.off('moveend', handleMoveEnd);
      map.off('mousedown', handleMouseDown);
      map.off('mouseup', handleMouseUp);
      map.off('contextmenu', handleContextMenu);
      map.off('dblclick', handleDblClick);
      map.off('mousemove', handleMouseMove);
      map.off('click', handleClick);
      onMapReady(null);
      mapRef.current = null;
      overlayRef.current = null;
      map.remove();
    };
  }, [
    applyMapLibreScene,
    buildAllDeckLayers,
    initialUrlState.bearing,
    initialUrlState.center,
    initialUrlState.pitch,
    initialUrlState.zoom,
    onAddMeasurePoint,
    onMapReady,
    onPickSite,
    setSelectedBarangayName,
    setSelectedFeature,
    syncUrlHash,
  ]);
}
