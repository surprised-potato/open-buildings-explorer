/** Mobility simulation lifecycle on the map: loading LGU simulations in view, syncing the clock, refreshing while paused, and the animation loop. */
import { useEffect } from 'react';
import { loadMobilityDataset } from '../../utils/mobilityLoader';
import {
  MobilitySimulation,
  aggregateMobilityStats,
  getActiveSimulation,
  setActiveSimulation,
} from '../../utils/mobilitySim';
import type {
  MobilitySimStats,
} from '../../utils/mobilityTypes';
import { lgusInBounds, loadLguOutlines } from '../../utils/activePlace';
import { PLACE_SLUG } from '../../utils/place';
import { getPlanState, liveScenario } from '../../scenario/store';
import { applySignalTimings } from '../../scenario/applyScenario';
import { buildAgentFeatureProps } from './agentFeature';
import { DATA_BASE } from '../../utils/appBase';
import {
  FOLLOW_GLIDE,
  attachHomeVehicles,
} from './constants';
import type { ViewportContext } from './context';
import { laneDetailTick, setLaneDetailExtras } from '../../layers/builtins/laneDetailLayer';
import { sampleLive } from '../../scenario/liveLog';
import {
  MAX_CACHED_SIM_LGUS,
  MAX_VISIBLE_SIM_LGUS,
} from './context';

export type MobilityLoaderContext = Pick<
  ViewportContext,
  | 'buildAllDeckLayers'
  | 'buildMobilityParams'
  | 'latestRef'
  | 'mapRef'
  | 'mobilityAbortControllersRef'
  | 'mobilityFailedSlugsRef'
  | 'mobilityFrameTickRef'
  | 'mobilityLoadingSlugsRef'
  | 'mobilitySimLiveVersionRef'
  | 'mobilitySimTimeRef'
  | 'mobilitySimsRef'
  | 'mobilityVisible'
  | 'mobilityVisibleSlugsRef'
  | 'onNotify'
  | 'overlayRef'
  | 'placeVersion'
  | 'scheduleGroundRefresh'
  | 'setMobilityLoadedTick'
  | 'setMobilityStats'
>;

export function useMobilityLoader(ctx: MobilityLoaderContext): void {
  const {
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
  } = ctx;
  // Lazily fetch and simulate all LGUs currently in view when the mobility layer is visible
  useEffect(() => {
    if (!mobilityVisible) {
      for (const ctrl of mobilityAbortControllersRef.current.values()) ctrl.abort();
      mobilityAbortControllersRef.current.clear();
      mobilityLoadingSlugsRef.current.clear();
      for (const entry of mobilitySimsRef.current.values()) entry.sim.setLive(false);
      return;
    }

    const base = DATA_BASE;
    const outlinesPromise = loadLguOutlines(base);
    let disposed = false;

    const refreshVisibleStatsAndLayers = () => {
      const snap = latestRef.current;
      const statsList: MobilitySimStats[] = [];
      for (const slug of mobilityVisibleSlugsRef.current) {
        const entry = mobilitySimsRef.current.get(slug);
        if (!entry) continue;
        statsList.push(entry.sim.refreshVisuals(buildMobilityParams(slug), mobilitySimTimeRef.current));
        entry.congestedRoads =
          snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
            ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
            : [];
      }
      mobilityFrameTickRef.current += 1;
      if (statsList.length > 0) setMobilityStats(aggregateMobilityStats(statsList));
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
      // the neighbouring LGUs in view get their lanes and signal panels drawn too
      const map = mapRef.current;
      if (map) {
        const extras = mobilityVisibleSlugsRef.current
          .filter((slug) => slug !== PLACE_SLUG)
          .map((slug) => mobilitySimsRef.current.get(slug))
          .filter((e): e is NonNullable<typeof e> => Boolean(e))
          .map((e) => ({ ds: e.dataset, sim: e.sim }));
        setLaneDetailExtras(map, extras);
      }
    };

    const syncVisibleLgus = async () => {
      if (disposed) return;
      const map = mapRef.current;
      let nextSlugs: string[] = [PLACE_SLUG];
      if (map && outlinesPromise) {
        const list = await outlinesPromise;
        if (disposed) return;
        if (list.length > 0) {
          const b = map.getBounds();
          const c = map.getCenter();
          const inView = lgusInBounds(
            list,
            [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
            [c.lng, c.lat],
            MAX_VISIBLE_SIM_LGUS
          );
          if (inView.length > 0) nextSlugs = inView;
        }
      }

      const prevSlugs = mobilityVisibleSlugsRef.current;
      mobilityVisibleSlugsRef.current = nextSlugs;
      const nextSet = new Set(nextSlugs);
      const now = performance.now();

      // Abort fetches for LGUs that left the viewport
      for (const [slug, ctrl] of mobilityAbortControllersRef.current.entries()) {
        if (!nextSet.has(slug)) {
          ctrl.abort();
          mobilityAbortControllersRef.current.delete(slug);
          mobilityLoadingSlugsRef.current.delete(slug);
        }
      }

      // Pause workers for off-screen LGUs and evict oldest beyond cache limit
      for (const [slug, entry] of mobilitySimsRef.current.entries()) {
        if (nextSet.has(slug)) {
          entry.lastUsedMs = now;
          entry.sim.setLive(true);
        } else {
          entry.sim.setLive(false);
        }
      }
      if (mobilitySimsRef.current.size > MAX_CACHED_SIM_LGUS) {
        const offscreen = Array.from(mobilitySimsRef.current.values())
          .filter((e) => !nextSet.has(e.slug))
          .sort((a, b) => a.lastUsedMs - b.lastUsedMs);
        while (mobilitySimsRef.current.size > MAX_CACHED_SIM_LGUS && offscreen.length > 0) {
          const victim = offscreen.shift()!;
          victim.sim.setLive(false);
          mobilitySimsRef.current.delete(victim.slug);
        }
      }

      // Ensure activeSimulation points to PLACE_SLUG's sim (or primary visible sim)
      const primaryEntry =
        mobilitySimsRef.current.get(PLACE_SLUG) ??
        mobilitySimsRef.current.get(nextSlugs[0]);
      if (primaryEntry && getActiveSimulation() !== primaryEntry.sim) {
        setActiveSimulation(primaryEntry.sim, true);
      }

      let changed =
        prevSlugs.length !== nextSlugs.length ||
        prevSlugs.some((s, i) => s !== nextSlugs[i]);

      if (changed) {
        refreshVisibleStatsAndLayers();
        setMobilityLoadedTick((t) => t + 1);
      }

      // Fetch any visible LGUs not yet loaded
      for (const slug of nextSlugs) {
        if (
          mobilitySimsRef.current.has(slug) ||
          mobilityLoadingSlugsRef.current.has(slug) ||
          mobilityFailedSlugsRef.current.has(slug)
        ) {
          continue;
        }
        mobilityLoadingSlugsRef.current.add(slug);
        const controller = new AbortController();
        mobilityAbortControllersRef.current.set(slug, controller);

        loadMobilityDataset(base, controller.signal, slug)
          .then((dataset) => {
            if (disposed || controller.signal.aborted) return;
            const live = slug === PLACE_SLUG ? liveScenario() : null;
            const simDataset = live?.dataset ?? dataset;
            const sim = new MobilitySimulation(simDataset);
            if (live?.signalTimings.length) applySignalTimings(sim, live.signalTimings);
            attachHomeVehicles(sim, simDataset);
            if (slug === PLACE_SLUG) mobilitySimLiveVersionRef.current = getPlanState().liveVersion;

            const isVisibleNow = mobilityVisibleSlugsRef.current.includes(slug);
            if (isVisibleNow) sim.setLive(true);

            mobilitySimsRef.current.set(slug, {
              slug,
              baseDataset: dataset,
              dataset: simDataset,
              sim,
              congestedRoads: [],
              lastUsedMs: performance.now(),
            });

            if (slug === PLACE_SLUG || !getActiveSimulation()) {
              setActiveSimulation(sim, true);
            }
            scheduleGroundRefresh();

            if (import.meta.env.DEV && slug === PLACE_SLUG) {
              (window as unknown as { __twinDebug?: unknown }).__twinDebug = {
                sim,
                getMap: () => mapRef.current,
              };
            }

            if (isVisibleNow) {
              refreshVisibleStatsAndLayers();
              setMobilityLoadedTick((t) => t + 1);
            }
          })
          .catch((err) => {
            if (disposed || controller.signal.aborted) return;
            mobilityFailedSlugsRef.current.add(slug);
            if (slug === PLACE_SLUG || mobilitySimsRef.current.size === 0) {
              const msg = err instanceof Error ? err.message : 'Network unavailable';
              onNotify(`Mobility swarm data unavailable (${msg})`);
            }
          })
          .finally(() => {
            mobilityLoadingSlugsRef.current.delete(slug);
            mobilityAbortControllersRef.current.delete(slug);
          });
      }
    };

    void syncVisibleLgus();

    const map = mapRef.current;
    let moveTimer: number | null = null;
    const onMoveThrottled = () => {
      if (moveTimer !== null) return;
      moveTimer = window.setTimeout(() => {
        moveTimer = null;
        void syncVisibleLgus();
      }, 250);
    };
    const onMoveEnd = () => {
      if (moveTimer !== null) {
        window.clearTimeout(moveTimer);
        moveTimer = null;
      }
      void syncVisibleLgus();
    };

    if (map) {
      map.on('move', onMoveThrottled);
      map.on('moveend', onMoveEnd);
    }

    return () => {
      disposed = true;
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      if (map) {
        map.off('move', onMoveThrottled);
        map.off('moveend', onMoveEnd);
      }
      for (const ctrl of mobilityAbortControllersRef.current.values()) ctrl.abort();
      mobilityAbortControllersRef.current.clear();
      mobilityLoadingSlugsRef.current.clear();
    };
  }, [mobilityVisible, buildAllDeckLayers, buildMobilityParams, onNotify, scheduleGroundRefresh, setMobilityStats, placeVersion]);
}

export type MobilityTimeSyncContext = Pick<
  ViewportContext,
  | 'buildAllDeckLayers'
  | 'buildMobilityParams'
  | 'latestRef'
  | 'mobilityFrameTickRef'
  | 'mobilityLastSyncedTimeRef'
  | 'mobilityOpacity'
  | 'mobilitySimTimeRef'
  | 'mobilitySimsRef'
  | 'mobilityTimeHours'
  | 'mobilityVisible'
  | 'mobilityVisibleSlugsRef'
  | 'overlayRef'
  | 'setMobilityStats'
>;

export function useMobilityTimeSync(ctx: MobilityTimeSyncContext): void {
  const {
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
  } = ctx;
  // Sync external time scrub (from slider) into simulation clock and refresh visuals
  useEffect(() => {
    if (Math.abs(mobilityTimeHours - mobilityLastSyncedTimeRef.current) <= 1e-5) {
      return;
    }
    mobilitySimTimeRef.current = mobilityTimeHours;
    mobilityLastSyncedTimeRef.current = mobilityTimeHours;

    if (!mobilityVisible) return;
    const snap = latestRef.current;
    const statsList: MobilitySimStats[] = [];
    for (const slug of mobilityVisibleSlugsRef.current) {
      const entry = mobilitySimsRef.current.get(slug);
      if (!entry) continue;
      statsList.push(entry.sim.refreshVisuals(buildMobilityParams(slug), mobilityTimeHours));
      entry.congestedRoads =
        snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
          ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
          : [];
    }
    if (statsList.length === 0) return;
    mobilityFrameTickRef.current += 1;
    setMobilityStats(aggregateMobilityStats(statsList));
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
  }, [
    mobilityTimeHours,
    mobilityVisible,
    mobilityOpacity,
    buildAllDeckLayers,
    buildMobilityParams,
    setMobilityStats,
  ]);
}

export type MobilityPausedRefreshContext = Pick<
  ViewportContext,
  | 'buildAllDeckLayers'
  | 'latestRef'
  | 'mobilityAgentCount'
  | 'mobilityBarangayFilter'
  | 'mobilityBetaScale'
  | 'mobilityColorMode'
  | 'mobilityCongestionEnabled'
  | 'mobilityCongestionLoad'
  | 'mobilityEnabledModes'
  | 'mobilityFrameTickRef'
  | 'mobilityLoadedTick'
  | 'mobilityOpacity'
  | 'mobilityPlaying'
  | 'mobilityShowCongestedRoads'
  | 'mobilityShowSignals'
  | 'mobilitySignalControlMode'
  | 'mobilitySignalsEnabled'
  | 'mobilitySimTimeRef'
  | 'mobilitySimsRef'
  | 'mobilityVisible'
  | 'mobilityVisibleSlugsRef'
  | 'overlayRef'
  | 'selectedBarangayName'
  | 'setMobilityStats'
  | 'terrainEnabled'
  | 'terrainExaggeration'
>;

export function useMobilityPausedRefresh(ctx: MobilityPausedRefreshContext): void {
  const {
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
  } = ctx;
  // Refresh visuals immediately when filter/style/terrain parameters change while paused
  useEffect(() => {
    if (!mobilityVisible || mobilityPlaying) return;

    const statsList: MobilitySimStats[] = [];
    for (const slug of mobilityVisibleSlugsRef.current) {
      const entry = mobilitySimsRef.current.get(slug);
      if (!entry) continue;
      statsList.push(
        entry.sim.refreshVisuals(
          {
            targetAgents: mobilityAgentCount,
            betaScale: mobilityBetaScale,
            enabledModes: mobilityEnabledModes,
            selectedBarangayName: slug === PLACE_SLUG ? selectedBarangayName : null,
            barangayFilter: mobilityBarangayFilter,
            terrainEnabled,
            terrainExaggeration,
            opacity: mobilityOpacity,
            congestionEnabled: mobilityCongestionEnabled,
            congestionLoadScale: mobilityCongestionLoad,
            signalsEnabled: mobilitySignalsEnabled,
            signalControlMode: mobilitySignalControlMode,
            gravityLambdaKm: latestRef.current.mobilityGravityLambda,
            attrBlend: latestRef.current.mobilityAttrBlend,
            colorMode: mobilityColorMode,
          },
          mobilitySimTimeRef.current
        )
      );
      entry.congestedRoads =
        mobilityShowCongestedRoads && mobilityCongestionEnabled
          ? entry.sim.getCongestedEdges(terrainEnabled, terrainExaggeration)
          : [];
    }
    if (statsList.length === 0) return;
    mobilityFrameTickRef.current += 1;
    setMobilityStats(aggregateMobilityStats(statsList));
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
  }, [
    mobilityVisible,
    mobilityPlaying,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    selectedBarangayName,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    terrainEnabled,
    terrainExaggeration,
    mobilityOpacity,
    mobilityLoadedTick,
    buildAllDeckLayers,
    setMobilityStats,
  ]);
}

export type MobilityAnimationContext = Pick<
  ViewportContext,
  | 'buildAllDeckLayers'
  | 'buildMobilityParams'
  | 'latestRef'
  | 'mapRef'
  | 'mobilityFrameTickRef'
  | 'mobilityLastRibbonMsRef'
  | 'mobilityLastSyncedTimeRef'
  | 'mobilityLastUiSyncMsRef'
  | 'mobilityLoadedTick'
  | 'mobilityPlaying'
  | 'mobilitySimTimeRef'
  | 'mobilitySimsRef'
  | 'mobilityVisible'
  | 'mobilityVisibleSlugsRef'
  | 'overlayRef'
  | 'selectedAgentRef'
  | 'setFollowAgent'
  | 'setMobilityStats'
  | 'setMobilityTimeHours'
  | 'setSelectedFeature'
>;

export function useMobilityAnimation(ctx: MobilityAnimationContext): void {
  const {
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
  } = ctx;
  // Drive 60 FPS mobility animation loop when visible and playing
  useEffect(() => {
    const hasLoadedVisible = mobilityVisibleSlugsRef.current.some((s) =>
      mobilitySimsRef.current.has(s)
    );
    if (!mobilityVisible || !mobilityPlaying || !hasLoadedVisible) {
      return;
    }

    let rafId = 0;
    let lastFrameMs = performance.now();
    mobilityLastUiSyncMsRef.current = lastFrameMs;
    mobilityLastRibbonMsRef.current = lastFrameMs;

    const tick = (now: number) => {
      const dtRealSec = Math.min(0.1, Math.max(0, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const snap = latestRef.current;
      const nextHours =
        (mobilitySimTimeRef.current + (dtRealSec * snap.mobilitySpeed) / 3600) % 24;
      mobilitySimTimeRef.current = nextHours;

      const statsList: MobilitySimStats[] = [];
      const refreshRibbon = now - mobilityLastRibbonMsRef.current >= 500;
      if (refreshRibbon) mobilityLastRibbonMsRef.current = now;

      for (const slug of mobilityVisibleSlugsRef.current) {
        const entry = mobilitySimsRef.current.get(slug);
        if (!entry) continue;
        statsList.push(
          entry.sim.step(dtRealSec, snap.mobilitySpeed, nextHours, buildMobilityParams(slug))
        );
        if (refreshRibbon) {
          entry.congestedRoads =
            snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
              ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
              : [];
        }
      }

      if (statsList.length === 0) return;

      const selAgent = selectedAgentRef.current;
      const selAgentSim = selAgent ? mobilitySimsRef.current.get(selAgent.slug)?.sim : undefined;
      let agentArrived = false;
      if (selAgent && selAgentSim) {
        const pos = selAgentSim.getAgentPosition(selAgent.index, selAgent.serial);
        if (!pos) {
          agentArrived = true;
        } else if (snap.followAgent) {
          // Leave the camera alone while the user zooms or orbits (jumpTo would cancel the gesture), then glide
          // back onto the traveller instead of snapping.
          const map = mapRef.current;
          if (map && !map.isMoving()) {
            const c = map.getCenter();
            const k = FOLLOW_GLIDE;
            map.jumpTo({ center: [c.lng + (pos[0] - c.lng) * k, c.lat + (pos[1] - c.lat) * k] });
          }
        }
      }

      if (mapRef.current) {
        const active = getActiveSimulation();
        laneDetailTick(mapRef.current, active, selAgent && selAgentSim === active ? { index: selAgent.index, serial: selAgent.serial } : null);
        if (active) sampleLive(active.getSimHours(), active.getStats());
      }

      mobilityFrameTickRef.current += 1;
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });

      if (selAgent && agentArrived) {
        // Trip finished: freeze the card at 100 %, stop following, keep route + endpoints.
        selectedAgentRef.current = null;
        setFollowAgent(false);
        const last = latestRef.current.selectedFeature;
        if (last && last.layerId === 'mobility') {
          setSelectedFeature({
            ...last,
            properties: {
              ...last.properties,
              arrived: true,
              progress_pct: 100,
              eta_min: 0,
              speed_kmh: 0,
              remaining_km: 0,
              travelled_km: last.properties?.distance_km ?? 0,
            },
          });
        }
      }

      if (now - mobilityLastUiSyncMsRef.current >= 250) {
        if (selectedAgentRef.current) {
          const liveSel = selectedAgentRef.current;
          const liveSim = mobilitySimsRef.current.get(liveSel.slug)?.sim;
          const liveInfo = liveSim?.getAgentInfo(
            liveSel.index,
            snap.terrainEnabled,
            snap.terrainExaggeration,
            snap.mobilityCongestionEnabled,
            liveSel.serial
          );
          const lastFeature = latestRef.current.selectedFeature;
          if (liveInfo && lastFeature && lastFeature.layerId === 'mobility') {
            setSelectedFeature({
              ...lastFeature,
              coordinates: liveInfo.coordinates,
              properties: buildAgentFeatureProps(liveInfo, false),
            });
          }
        } else {
          const lastFeature = latestRef.current.selectedFeature;
          if (lastFeature && lastFeature.layerId === 'junction-signal') {
            const jSlug = (lastFeature.properties?.lguSlug as string | undefined) ?? PLACE_SLUG;
            const jSnap = mobilitySimsRef.current
              .get(jSlug)
              ?.sim.getJunctionSnapshot(Number(lastFeature.id));
            if (jSnap) {
              setSelectedFeature({
                ...lastFeature,
                properties: { ...(jSnap as unknown as Record<string, unknown>), lguSlug: jSlug },
              });
            }
          }
        }
        mobilityLastUiSyncMsRef.current = now;
        mobilityLastSyncedTimeRef.current = nextHours;
        setMobilityTimeHours(nextHours);
        setMobilityStats(aggregateMobilityStats(statsList));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    mobilityVisible,
    mobilityPlaying,
    mobilityLoadedTick,
    buildAllDeckLayers,
    buildMobilityParams,
    setMobilityTimeHours,
    setMobilityStats,
  ]);
}
