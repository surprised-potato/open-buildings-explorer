/**
 * Pushing per-building values (population, year built, electrification, …) onto the building tiles as
 * MapLibre feature state, a few thousand per animation frame so the map stays responsive.
 */
import type maplibregl from 'maplibre-gl';
import { useEffect, type DependencyList, type MutableRefObject } from 'react';
import { BUILDINGS_SOURCE_ID } from '../../layers/builtins/buildingsLayer';

const CHUNK = 6000;
/** Retry delay while the map or building tiles are not ready yet (first load with a colour mode in the URL). */
const NOT_READY_RETRY_MS = 300;

/** Call `apply(map, i)` for i in [0, n), CHUNK per frame, until done or `isCancelled()`. */
export function paintInChunks(
  mapRef: MutableRefObject<maplibregl.Map | null>,
  n: number,
  apply: (map: maplibregl.Map, i: number) => void,
  isCancelled: () => boolean
): void {
  let i = 0;
  const step = () => {
    if (isCancelled()) return;
    const map = mapRef.current;
    if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
      window.setTimeout(step, NOT_READY_RETRY_MS);
      return;
    }
    const end = Math.min(n, i + CHUNK);
    for (; i < end; i += 1) apply(map, i);
    if (i < n) requestAnimationFrame(step);
  };
  step();
}

/** Feature state on the main building source (the per-LGU tiles). */
export function setMainBuildingState(map: maplibregl.Map, id: string, state: Record<string, unknown>): void {
  map.setFeatureState({ source: BUILDINGS_SOURCE_ID, sourceLayer: 'buildings', id }, state);
}

/**
 * While `active`, load a per-building table and paint it onto the buildings. Re-runs when `deps` change;
 * a run in flight is abandoned when they do.
 */
export function useBuildingTablePaint<T extends { n: number }>(
  mapRef: MutableRefObject<maplibregl.Map | null>,
  active: boolean,
  load: () => Promise<T | null>,
  apply: (map: maplibregl.Map, table: T, i: number) => void,
  deps: DependencyList
): void {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void load().then((table) => {
      if (!table || cancelled) return;
      paintInChunks(mapRef, table.n, (map, i) => apply(map, table, i), () => cancelled);
    });
    return () => {
      cancelled = true;
    };
    // `load` and `apply` are inline closures; the caller's deps say when to repaint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ...deps]);
}
