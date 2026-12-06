/** All deck.gl layers drawn over the map: mobility travellers and routes, signals, congestion, site / measure overlays. */
import {
  ColumnLayer,
  IconLayer,
  LineLayer,
  PathLayer,
  ScatterplotLayer,
} from '@deck.gl/layers';
import { bridgeProfile, bridgesFor, carriagewayM, chainLines, deckWidthM, lanePaint, laneSpec, offsetFrame, type BridgeProfile, type LanePaint } from '../../utils/bridgeProfile';
import { decodeSegment, loadRoadInventory, type RoadBridgeCollection, type RoadBridgeFeature } from '../../utils/roadInventory';
import { ASPHALT, DECK } from '../../layers/roadArt/svg';
import type {
  LayerStateEntry,
} from '../../layers/types';
import type {
  SignalApproachHighlightItem,
  SignalCountdownArcRenderItem,
  SignalHeadRenderItem,
  SignalJunctionRenderItem,
  SignalStopBarRenderItem,
} from '../../utils/junctionSignals';
import type {
  CongestedEdgeSegment,
} from '../../utils/mobilityTypes';
import { PLACE_SLUG } from '../../utils/place';
import {
  getRecordsState,
} from '../../records/store';
import { buildAgentFeatureProps } from './agentFeature';
import { buildMeasureDeckLayers } from './measureLayers';
import { TRAFFIC_LIGHT_ICON_MAPPING, TRAFFIC_LIGHT_SPRITE_SVG } from './trafficLightSprite';
import {
  LOS_RGB,
} from './constants';
import type { ViewportContext } from './context';

export type BuildDeckLayersContext = Pick<
  ViewportContext,
  | 'latestRef'
  | 'mapRef'
  | 'mobilityFrameTickRef'
  | 'mobilitySimsRef'
  | 'mobilityVisibleSlugsRef'
  | 'selectedAgentRef'
  | 'setFollowAgent'
  | 'setSelectedAgentRoute'
  | 'setSelectedFeature'
  | 'setTripBuildingHighlights'
>;

const filterMemo = new WeakMap<object, Map<string, unknown[]>>();

/** Filter that returns the same array while the source array is unchanged, so deck.gl sees stable layer data. */
function memoFilter<T>(source: T[], key: string, keep: (item: T) => boolean): T[] {
  let byKey = filterMemo.get(source);
  if (!byKey) {
    byKey = new Map();
    filterMemo.set(source, byKey);
  }
  let out = byKey.get(key) as T[] | undefined;
  if (!out) {
    out = source.filter(keep);
    byKey.set(key, out);
  }
  return out;
}

/** Road layers a bridge deck belongs to: the decks show over 3D terrain while one of them is on. */
const BRIDGE_ROAD_LAYERS = ['roads', 'road-inventory', 'lane-detail'];
/** Closest zoom-out at which the decks are drawn. */
export const BRIDGE_3D_MIN_ZOOM = 14;

/** Lane paint is drawn from this zoom (the dashes are a few metres long). */
export const BRIDGE_PAINT_MIN_ZOOM = 16;

interface DeckItem {
  f: RoadBridgeFeature;
  width: number;
  p: BridgeProfile;
  paint: LanePaint;
}
type PaintLine = { path: [number, number, number][] };
let bridgeMemo: {
  key: unknown[];
  items: DeckItem[];
  piers: Array<{ position: [number, number, number]; height: number }>;
  white: PaintLine[];
  yellow: PaintLine[];
  /** The carriageway in asphalt on the concrete deck (the concrete shows as kerbs either side). */
  asphalt: Array<PaintLine & { width: number }>;
  at: number;
  incomplete: boolean;
} | null = null;

/** Deck profiles of every span, recomputed when the spans, terrain or exaggeration change (or the DEM was not loaded yet). */
function bridgeDecks3d(fc: RoadBridgeCollection, exaggeration: number, sample: (lon: number, lat: number) => number | null) {
  const key = [fc, exaggeration, sample];
  const now = performance.now();
  if (bridgeMemo && bridgeMemo.key.every((k, i) => k === key[i]) && !(bridgeMemo.incomplete && now - bridgeMemo.at > 1500)) return bridgeMemo;
  let incomplete = false;
  const ground = (lon: number, lat: number) => {
    const e = sample(lon, lat);
    if (e === null) incomplete = true;
    return (e ?? 0) * exaggeration;
  };
  const items: DeckItem[] = [];
  for (const f of fc.features) {
    const width = deckWidthM(f);
    for (const line of chainLines(f.geometry.coordinates)) {
      const p = bridgeProfile(line, width, ground);
      if (p) items.push({ f, width, p, paint: lanePaint(p, laneSpec(f)) });
    }
  }
  bridgeMemo = {
    key,
    items,
    piers: items.flatMap((d) => d.p.piers),
    white: items.flatMap((d) => [...d.paint.edges, ...d.paint.dashes].map((path) => ({ path }))),
    yellow: items.flatMap((d) => d.paint.centre.map((path) => ({ path }))),
    asphalt: items.map((d) => ({ path: offsetFrame(d.p.frame, 0, 0.04), width: carriagewayM(d.f) })),
    at: now,
    incomplete,
  };
  return bridgeMemo;
}

export function buildDeckLayers(ctx: BuildDeckLayersContext) {
  const {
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
  } = ctx;
  const snap = latestRef.current;
  const deckLayers = snap.layers
    .filter((layer) => layer.engine === 'deck' && layer.buildDeckLayer)
    .flatMap((layer) => {
      const entry: LayerStateEntry = snap.layerState[layer.id] ?? {
        visible: layer.defaultVisible,
        opacity: layer.defaultOpacity,
        style: layer.defaultStyle,
      };
      const built = layer.buildDeckLayer?.({
        visible: entry.visible,
        opacity: entry.opacity,
        theme: snap.theme,
        buildingColorMode: snap.buildingColorMode,
        sunHour: snap.sunHour,
        terrainEnabled: snap.terrainEnabled,
        terrainExaggeration: snap.terrainExaggeration,
        sampleElevation: snap.sampleElevation,
        style: entry.style ?? layer.defaultStyle,
        selectedFeature: snap.selectedFeature,
        onSelectFeature: (feature) => {
          const recSt = getRecordsState();
          if (
            latestRef.current.measureMode === 'off' &&
            !latestRef.current.sitePickMode &&
            !recSt.placePinSpec &&
            !recSt.placeBuildingMode &&
            recSt.buildingDraw.tool === 'none'
          ) {
            setSelectedFeature(feature);
          }
        },
      });
      if (!built) return [];
      return Array.isArray(built) ? built : [built];
    });

  const getGroundZ = (lon: number, lat: number): number => {
    if (!snap.terrainEnabled) return 0;
    const e = snap.sampleElevation(lon, lat);
    return e !== null ? e * snap.terrainExaggeration : 0;
  };

  const overlayLayers = [];

  // Bridges over 3D terrain: the draped road dips into the valley, so each span gets a raised deck, railings
  // and piers (the road layers leave the bridge out underneath while terrain is on).
  const bridgeZoom = mapRef.current?.getZoom() ?? 0;
  if (snap.terrainEnabled && bridgeZoom >= BRIDGE_3D_MIN_ZOOM && BRIDGE_ROAD_LAYERS.some((id) => snap.layerState[id]?.visible)) {
    const fc = bridgesFor(PLACE_SLUG);
    if (fc && fc.features.length) {
      const { items, piers, white, yellow, asphalt } = bridgeDecks3d(fc, snap.terrainExaggeration, snap.sampleElevation);
      const concrete = hexRgb(DECK[snap.theme === 'light' ? 'light' : 'dark']);
      const pick = (f: RoadBridgeFeature | undefined) => {
        const seg = f?.properties.segments[0];
        if (seg === undefined) return false;
        void loadRoadInventory().then((file) => {
          const row = file ? decodeSegment(file, seg) : null;
          if (!row) return;
          const { lon, lat, ...rest } = row;
          setSelectedFeature({ layerId: 'road-inventory', layerName: 'Road Inventory', id: seg, coordinates: [lon, lat], properties: rest as unknown as Record<string, unknown> });
        });
        return true;
      };
      overlayLayers.push(
        new ColumnLayer<{ position: [number, number, number]; height: number }>({
          id: 'bridge-3d-piers',
          data: piers,
          diskResolution: 10,
          radius: 0.7,
          extruded: true,
          getPosition: (d) => d.position,
          getElevation: (d) => d.height,
          getFillColor: [...concrete.map((c) => Math.round(c * 0.8)), 255] as [number, number, number, number],
          material: { ambient: 0.5, diffuse: 0.6 },
          pickable: false,
        }),
        new PathLayer<DeckItem>({
          id: 'bridge-3d-deck',
          data: items,
          getPath: (d) => d.p.path,
          getWidth: (d) => d.width,
          widthUnits: 'meters',
          widthMinPixels: 2,
          jointRounded: true,
          billboard: false,
          getColor: [...concrete, 255] as [number, number, number, number],
          pickable: true,
          onClick: (info) => pick((info.object as DeckItem | undefined)?.f),
        }),
        ...(bridgeZoom >= BRIDGE_PAINT_MIN_ZOOM
          ? [
              new PathLayer<PaintLine & { width: number }>({
                id: 'bridge-3d-asphalt',
                data: asphalt,
                getPath: (d) => d.path,
                getWidth: (d) => d.width,
                widthUnits: 'meters',
                billboard: false,
                getColor: [...hexRgb(ASPHALT[snap.theme === 'light' ? 'light' : 'dark']), 255] as [number, number, number, number],
                pickable: false,
              }),
              new PathLayer<PaintLine>({
                id: 'bridge-3d-paint-white',
                data: white,
                getPath: (d) => d.path,
                getWidth: 0.15,
                widthUnits: 'meters',
                widthMinPixels: 1,
                billboard: false,
                getColor: [248, 250, 252, 235],
                pickable: false,
              }),
              new PathLayer<PaintLine>({
                id: 'bridge-3d-paint-centre',
                data: yellow,
                getPath: (d) => d.path,
                getWidth: 0.15,
                widthUnits: 'meters',
                widthMinPixels: 1,
                billboard: false,
                getColor: [250, 204, 21, 255],
                pickable: false,
              }),
            ]
          : []),
        new PathLayer<{ path: [number, number, number][] }>({
          id: 'bridge-3d-rails',
          data: items.flatMap((d) => d.p.rails.map((path) => ({ path }))),
          getPath: (d) => d.path,
          getWidth: 0.35,
          widthUnits: 'meters',
          widthMinPixels: 1,
          billboard: false,
          getColor: snap.theme === 'light' ? [241, 245, 249, 255] : [215, 220, 227, 255],
          pickable: false,
        })
      );
    }
  }

  if (snap.siteCenter) {
    const [sLon, sLat] = snap.siteCenter;
    const sZ = getGroundZ(sLon, sLat) + 3;
    overlayLayers.push(
      new ScatterplotLayer({
        id: 'site-catchment-ring',
        data: [{ position: [sLon, sLat, sZ] }],
        getPosition: (d: { position: [number, number, number] }) => d.position,
        getRadius: snap.siteRadiusM,
        radiusUnits: 'meters',
        filled: true,
        stroked: true,
        getFillColor: [16, 185, 129, 40],
        getLineColor: [52, 211, 153, 235],
        lineWidthMinPixels: 2,
        pickable: false,
      }),
      new ScatterplotLayer({
        id: 'site-catchment-pin',
        data: [{ position: [sLon, sLat, sZ + 2] }],
        getPosition: (d: { position: [number, number, number] }) => d.position,
        getRadius: 7,
        radiusUnits: 'pixels',
        filled: true,
        stroked: true,
        getFillColor: [16, 185, 129, 255],
        getLineColor: [255, 255, 255, 255],
        lineWidthMinPixels: 2,
        pickable: false,
      })
    );
  }

  if (snap.profileHoverCoord) {
    const [hLon, hLat] = snap.profileHoverCoord;
    const hZ = getGroundZ(hLon, hLat) + 6;
    overlayLayers.push(
      new ScatterplotLayer({
        id: 'profile-hover-marker',
        data: [{ position: [hLon, hLat, hZ] }],
        getPosition: (d: { position: [number, number, number] }) => d.position,
        getRadius: 8,
        radiusUnits: 'pixels',
        filled: true,
        stroked: true,
        getFillColor: [253, 224, 71, 255],
        getLineColor: [15, 23, 42, 255],
        lineWidthMinPixels: 2,
        pickable: false,
      })
    );
  }

  const mobilityLayers = [];
  const mobilityEntry = snap.layerState.mobility;
  const mobilityVisible = Boolean(mobilityEntry?.visible);
  const mobilityOpacity = mobilityEntry?.opacity ?? 0.95;

  if (mobilityVisible) {
    const zoom = mapRef.current?.getZoom() ?? 13.5;
    // the lane-detail layer draws signal panels and stop lines from zoom 16; the 3D sprites step aside there
    const laneDetailSignals = Boolean(snap.layerState['lane-detail']?.visible) && zoom >= 16;
    const isStreetZoom = zoom >= 14.3;
    const tick = mobilityFrameTickRef.current;
    const selJunctionSlug =
      (snap.selectedFeature?.properties?.lguSlug as string | undefined) ?? PLACE_SLUG;

    for (const slug of mobilityVisibleSlugsRef.current) {
      const entry = mobilitySimsRef.current.get(slug);
      if (!entry) continue;
      const sim = entry.sim;

      if (
        snap.mobilityShowCongestedRoads &&
        snap.mobilityCongestionEnabled &&
        entry.congestedRoads.length > 0
      ) {
        const jammed = memoFilter(entry.congestedRoads, 'jammed', (d) => d.vc >= 0.85);
        if (jammed.length > 0) {
          mobilityLayers.push(
            new PathLayer<CongestedEdgeSegment>({
              id: `mobility-congested-glow-${slug}`,
              data: jammed,
              getPath: (d) => d.path,
              getColor: (d): [number, number, number, number] =>
                d.vc >= 1.25
                  ? [...LOS_RGB.severe, 70]
                  : d.vc >= 1.05
                    ? [...LOS_RGB.critical, 68]
                    : [...LOS_RGB.serious, 55],
              getWidth: (d) =>
                (3.5 + Math.min(7, Math.sqrt(Math.max(1, d.pcu)) * 0.55)) * 2.1,
              widthUnits: 'pixels',
              capRounded: true,
              jointRounded: true,
              pickable: false,
              opacity: mobilityOpacity,
            })
          );
        }
        mobilityLayers.push(
          new PathLayer<CongestedEdgeSegment>({
            id: `mobility-congested-roads-${slug}`,
            data: entry.congestedRoads,
            getPath: (d) => d.path,
            getColor: (d): [number, number, number, number] =>
              // Level of service in the shared status colours: B-C good, D warning, E serious, F critical, F+ severe.
              d.vc >= 1.25
                ? [...LOS_RGB.severe, 235]
                : d.vc >= 1.05
                  ? [...LOS_RGB.critical, 230]
                  : d.vc >= 0.85
                    ? [...LOS_RGB.serious, 210]
                    : d.vc >= 0.6
                      ? [...LOS_RGB.warning, 165]
                      : [...LOS_RGB.good, 115],
            getWidth: (d) =>
              1.6 + Math.min(5.5, Math.sqrt(Math.max(1, d.pcu)) * 0.48) + Math.min(2, d.vc),
            widthUnits: 'pixels',
            capRounded: true,
            jointRounded: true,
            pickable: false,
            opacity: mobilityOpacity,
          })
        );
      }

      const slice = sim.getRenderSlice();
      if (slice.count > 0) {
        const handleAgentClick = (info: { index?: number }) => {
          const cur = latestRef.current;
          if (cur.measureMode !== 'off' || cur.sitePickMode) return false;
          const activeSim = mobilitySimsRef.current.get(slug)?.sim;
          if (
            !activeSim ||
            typeof info.index !== 'number' ||
            info.index < 0
          ) {
            return false;
          }
          const agentInfo = activeSim.getAgentInfo(
            info.index,
            cur.terrainEnabled,
            cur.terrainExaggeration,
            cur.mobilityCongestionEnabled
          );
          if (!agentInfo) return false;

          setSelectedAgentRoute(agentInfo.routePath);
          setTripBuildingHighlights(
            agentInfo.originBuilding?.id ?? null,
            agentInfo.destBuilding?.id ?? null
          );
          selectedAgentRef.current = {
            slug,
            index: agentInfo.agentId,
            serial: agentInfo.tripSerial,
            origin: agentInfo.originCoords,
            dest: agentInfo.destCoords,
          };
          setSelectedFeature({
            layerId: 'mobility',
            layerName: 'Mobility Traveller',
            id: agentInfo.agentId,
            coordinates: agentInfo.coordinates,
            properties: buildAgentFeatureProps(agentInfo, false),
          });
          return true;
        };

        if (isStreetZoom) {
          mobilityLayers.push(
            new LineLayer({
              id: `mobility-swarm-capsules-${slug}`,
              data: {
                length: slice.count,
                attributes: {
                  getSourcePosition: { value: slice.tailPositions, size: 3 },
                  getTargetPosition: { value: slice.positions, size: 3 },
                  getColor: { value: slice.colors, size: 4, normalized: true },
                  getWidth: { value: slice.widths, size: 1 },
                },
              },
              widthUnits: 'meters',
              widthMinPixels: 2.0,
              widthMaxPixels: 14.0,
              opacity: mobilityOpacity,
              pickable: true,
              autoHighlight: true,
              highlightColor: [255, 255, 255, 220],
              updateTriggers: {
                getSourcePosition: tick,
                getTargetPosition: tick,
                getColor: tick,
                getWidth: tick,
              },
              onClick: handleAgentClick,
            })
          );
          if (slice.brakeCount > 0) {
            mobilityLayers.push(
              new ScatterplotLayer({
                id: `mobility-brake-lights-${slug}`,
                data: {
                  length: slice.brakeCount,
                  attributes: {
                    getPosition: { value: slice.brakePositions, size: 3 },
                  },
                },
                getFillColor: [...LOS_RGB.critical, 235],
                getRadius: 1.0,
                radiusUnits: 'meters',
                radiusMinPixels: 1.8,
                radiusMaxPixels: 4.5,
                opacity: mobilityOpacity,
                pickable: false,
                updateTriggers: {
                  getPosition: tick,
                },
              })
            );
          }
        } else {
          mobilityLayers.push(
            new ScatterplotLayer({
              id: `mobility-swarm-dots-${slug}`,
              data: {
                length: slice.count,
                attributes: {
                  getPosition: { value: slice.positions, size: 3 },
                  getFillColor: { value: slice.colors, size: 4, normalized: true },
                  getRadius: { value: slice.radii, size: 1 },
                },
              },
              radiusUnits: 'pixels',
              radiusMinPixels: 1.6,
              radiusMaxPixels: 5.5,
              opacity: mobilityOpacity,
              pickable: true,
              autoHighlight: true,
              highlightColor: [255, 255, 255, 220],
              updateTriggers: {
                getPosition: tick,
                getFillColor: tick,
                getRadius: tick,
              },
              onClick: handleAgentClick,
            })
          );
        }
      }

      if (snap.mobilitySignalsEnabled && snap.mobilityShowSignals) {
        const sigItems = sim.getSignalRenderItems(
          snap.terrainEnabled,
          snap.terrainExaggeration
        );
        const selJunctionId =
          snap.selectedFeature?.layerId === 'junction-signal' && selJunctionSlug === slug
            ? Number(snap.selectedFeature.id)
            : -1;

        if (selJunctionId >= 0) {
          const selApproaches = sim.getSelectedJunctionApproaches(
            selJunctionId,
            snap.terrainEnabled,
            snap.terrainExaggeration
          );
          if (selApproaches.length > 0) {
            mobilityLayers.push(
              new PathLayer<SignalApproachHighlightItem>({
                id: `mobility-signal-approaches-${slug}`,
                data: selApproaches,
                getPath: (d) => d.path,
                getColor: (d) => d.color,
                getWidth: 5,
                widthUnits: 'pixels',
                capRounded: true,
                jointRounded: true,
                pickable: false,
                opacity: mobilityOpacity,
              })
            );
          }
        }

        const queuedJunctions = memoFilter(sigItems.junctions, 'queued', (j) => j.enabled && j.queuePcu > 2);
        if (queuedJunctions.length > 0) {
          mobilityLayers.push(
            new ScatterplotLayer<SignalJunctionRenderItem>({
              id: `mobility-signal-queue-halos-${slug}`,
              data: queuedJunctions,
              getPosition: (d) => d.position,
              getFillColor: (d) =>
                d.queuePcu >= 20 ? [...LOS_RGB.critical, 52] : [...LOS_RGB.warning, 44],
              getLineColor: (d) =>
                d.queuePcu >= 20 ? [...LOS_RGB.critical, 175] : [...LOS_RGB.warning, 145],
              getRadius: (d) => Math.min(42, 10 + Math.sqrt(d.queuePcu) * 4.5),
              radiusUnits: 'meters',
              radiusMinPixels: 8,
              radiusMaxPixels: 28,
              stroked: true,
              lineWidthUnits: 'pixels',
              getLineWidth: 1.5,
              opacity: mobilityOpacity,
              pickable: false,
            })
          );
        }

        const handleJunctionPick = (junctionId: number) => {
          const cur = latestRef.current;
          if (cur.measureMode !== 'off' || cur.sitePickMode) return false;
          const activeSim = mobilitySimsRef.current.get(slug)?.sim;
          if (!activeSim) return false;
          const jSnap = activeSim.getJunctionSnapshot(junctionId);
          if (!jSnap) return false;
          selectedAgentRef.current = null;
          setSelectedAgentRoute(null);
          setFollowAgent(false);
          setSelectedFeature({
            layerId: 'junction-signal',
            layerName: 'Signalized Junction',
            id: jSnap.id,
            coordinates: [jSnap.lon, jSnap.lat],
            properties: { ...(jSnap as unknown as Record<string, unknown>), lguSlug: slug },
          });
          return true;
        };

        if (zoom >= 13.5 && !laneDetailSignals && sigItems.stopBars.length > 0) {
          mobilityLayers.push(
            new PathLayer<SignalStopBarRenderItem>({
              id: `mobility-signal-stopbars-${slug}`,
              data: sigItems.stopBars,
              getPath: (d) => d.path,
              getColor: (d) => d.color,
              getWidth: 1.4,
              widthUnits: 'meters',
              widthMinPixels: 2.5,
              widthMaxPixels: 6.5,
              capRounded: true,
              opacity: mobilityOpacity,
              pickable: false,
            })
          );
        }

        if (zoom >= 13.5 && !laneDetailSignals && sigItems.heads.length > 0) {
          mobilityLayers.push(
            new IconLayer<SignalHeadRenderItem>({
              id: `mobility-signal-sprites-${slug}`,
              data: sigItems.heads,
              iconAtlas: TRAFFIC_LIGHT_SPRITE_SVG,
              iconMapping: TRAFFIC_LIGHT_ICON_MAPPING,
              getIcon: (d) => d.aspect,
              getPosition: (d) => d.position,
              getSize: zoom >= 15.8 ? 30 : zoom >= 14.5 ? 24 : 18,
              sizeUnits: 'pixels',
              billboard: true,
              opacity: mobilityOpacity,
              pickable: true,
              onClick: (info) => {
                const item = info.object as SignalHeadRenderItem | undefined;
                return item ? handleJunctionPick(item.junctionId) : false;
              },
            })
          );
        } else if (!laneDetailSignals && sigItems.heads.length > 0) {
          mobilityLayers.push(
            new ScatterplotLayer<SignalHeadRenderItem>({
              id: `mobility-signal-heads-${slug}`,
              data: sigItems.heads,
              getPosition: (d) => d.position,
              getFillColor: (d) => d.color,
              getLineColor: [15, 23, 42, 230],
              getRadius: 3.5,
              radiusUnits: 'pixels',
              radiusMinPixels: 2.5,
              radiusMaxPixels: 5,
              stroked: true,
              lineWidthUnits: 'pixels',
              getLineWidth: 1,
              opacity: mobilityOpacity,
              pickable: false,
            })
          );
        }

        const visibleArcs =
          zoom >= 14.2
            ? sigItems.countdownArcs
            : selJunctionId >= 0
              ? memoFilter(sigItems.countdownArcs, `arcs:${selJunctionId}`, (a) => a.junctionId === selJunctionId)
              : [];
        if (visibleArcs.length > 0) {
          mobilityLayers.push(
            new PathLayer<SignalCountdownArcRenderItem>({
              id: `mobility-signal-countdowns-${slug}`,
              data: visibleArcs,
              getPath: (d) => d.path,
              getColor: (d) => d.color,
              getWidth: 2.5,
              widthUnits: 'pixels',
              capRounded: true,
              jointRounded: true,
              opacity: mobilityOpacity,
              pickable: false,
            })
          );
        }

        if (sigItems.junctions.length > 0) {
          mobilityLayers.push(
            new ScatterplotLayer<SignalJunctionRenderItem>({
              id: `mobility-signal-junctions-${slug}`,
              data: sigItems.junctions,
              getPosition: (d) => d.position,
              getFillColor: (d) =>
                d.junctionId === selJunctionId
                  ? [56, 189, 248, 220]
                  : d.enabled
                    ? [15, 23, 42, 185]
                    : [100, 116, 139, 130],
              getLineColor: (d) =>
                d.junctionId === selJunctionId
                  ? [255, 255, 255, 255]
                  : d.enabled
                    ? [226, 232, 240, 210]
                    : [148, 163, 184, 150],
              getRadius: (d) => (d.junctionId === selJunctionId ? 8 : 5.5),
              radiusUnits: 'pixels',
              stroked: true,
              lineWidthUnits: 'pixels',
              getLineWidth: (d) => (d.junctionId === selJunctionId ? 2.5 : 1.5),
              opacity: mobilityOpacity,
              pickable: true,
              autoHighlight: true,
              highlightColor: [56, 189, 248, 220],
              onClick: (info) => {
                const item = info.object as SignalJunctionRenderItem | undefined;
                return item ? handleJunctionPick(item.junctionId) : false;
              },
            })
          );
        }
      }
    }
  }

  const selAgent = selectedAgentRef.current;
  const selAgentSim = selAgent ? mobilitySimsRef.current.get(selAgent.slug)?.sim : undefined;
  if (mobilityVisible && selAgent && selAgentSim) {
    const pos = selAgentSim.getAgentPosition(selAgent.index, selAgent.serial);
    mobilityLayers.push(
      new ScatterplotLayer({
        id: 'selected-agent-endpoints',
        data: [
          { p: selAgent.origin, c: [74, 222, 128, 255] },
          { p: selAgent.dest, c: [248, 113, 113, 255] },
        ],
        getPosition: (d: { p: [number, number] }) => [d.p[0], d.p[1], getGroundZ(d.p[0], d.p[1]) + 4],
        getFillColor: (d: { c: number[] }) => d.c as [number, number, number, number],
        getLineColor: [255, 255, 255, 255],
        getRadius: 7,
        radiusUnits: 'pixels',
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
        pickable: false,
      })
    );
    if (pos) {
      mobilityLayers.push(
        new ScatterplotLayer({
          id: 'selected-agent-ring',
          data: [{ p: pos }],
          getPosition: (d: { p: [number, number, number] }) => d.p,
          getRadius: 12,
          radiusUnits: 'pixels',
          stroked: true,
          filled: false,
          lineWidthUnits: 'pixels',
          getLineWidth: 3,
          getLineColor: [255, 255, 255, 255],
          pickable: false,
          updateTriggers: { getPosition: mobilityFrameTickRef.current },
        })
      );
    }
  }

  if (mobilityVisible && snap.selectedAgentRoute && snap.selectedAgentRoute.length >= 2) {
    mobilityLayers.push(
      new PathLayer({
        id: 'selected-agent-route-glow',
        data: [{ path: snap.selectedAgentRoute }],
        getPath: (d: { path: [number, number, number][] }) => d.path,
        getColor: [56, 189, 248, 95],
        getWidth: 9,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        pickable: false,
      }),
      new PathLayer({
        id: 'selected-agent-route',
        data: [{ path: snap.selectedAgentRoute }],
        getPath: (d: { path: [number, number, number][] }) => d.path,
        getColor: [251, 191, 36, 245],
        getWidth: 4,
        widthUnits: 'pixels',
        capRounded: true,
        jointRounded: true,
        pickable: false,
      })
    );
  }

  return [
    ...deckLayers,
    ...mobilityLayers,
    ...overlayLayers,
    ...buildMeasureDeckLayers(snap.measureMode, snap.measurePoints, getGroundZ),
  ];
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
