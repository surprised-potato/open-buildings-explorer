/**
 * Entering and leaving lens views (src/indicators/lensViews.ts), and keeping the buildings and overlays in step with
 * the indicator drawn on the lens map.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useTwinStore } from '../layers/registry';
import { INDICATOR_BY_ID, type LensId } from '../indicators/registry';
import { ensureLensMapProvince, mapIndicators } from '../indicators/lensMap';
import { LENS_VIEWS, lensLook, lensOfChoice, lookLayers, type LensLook } from '../indicators/lensViews';
import {
  activateLensView,
  exitLensView,
  getLensViewState,
  rememberLensChoice,
  useLensViewState,
} from '../indicators/lensViewStore';
import { useElectionLock, useShowLensMap } from './LensMapPicker';

/** A lens's first mappable indicator, latest election year first (national results are listed from 2010). */
const yearOf = (label: string) => Number(/\b(20\d\d)\b/.exec(label)?.[1] ?? 0);
const firstIndicator = (lens: LensId) =>
  mapIndicators()
    .filter((i) => i.lens === lens)
    .sort((a, b) => yearOf(b.label) - yearOf(a.label))[0]?.id ?? null;

function useApplyLook() {
  const { toggleLayer, setBuildingColorMode, setRoadInventoryColorBy } = useTwinStore();
  return useCallback(
    (lens: LensId, look: LensLook) => {
      setBuildingColorMode(look.buildings);
      if (look.roadColorBy) setRoadInventoryColorBy(look.roadColorBy);
      for (const [id, on] of Object.entries(lookLayers(lens, look))) toggleLayer(id, on);
    },
    [toggleLayer, setBuildingColorMode, setRoadInventoryColorBy]
  );
}

export function useLensViewActions(onNotify?: (msg: string) => void) {
  const store = useTwinStore();
  const { layers, layerState, buildingColorMode, barangayChoropleth, roadInventoryColorBy, lensMapIndicator } = store;
  const { toggleLayer, setBuildingColorMode, setBarangayChoropleth, setRoadInventoryColorBy, setLensMapIndicator } = store;
  const show = useShowLensMap();
  const lock = useElectionLock();
  const applyLook = useApplyLook();

  const enterLens = useCallback(
    async (id: LensId) => {
      const layerVisibility: Record<string, boolean> = {};
      for (const l of layers) layerVisibility[l.id] = layerState[l.id]?.visible ?? l.defaultVisible;
      const snapshot = { layerVisibility, buildingColorMode, barangayChoropleth, roadInventoryColorBy, lensMapIndicator };
      let choice = getLensViewState().remembered[id] ?? LENS_VIEWS[id].defaultIndicator ?? firstIndicator(id);
      if (!choice) {
        // National results are named from the loaded province.
        await ensureLensMapProvince().catch(() => undefined);
        choice = firstIndicator(id);
      }
      activateLensView(id, snapshot);
      applyLook(id, lensLook(id, choice));
      if (choice) show(choice);
      onNotify?.(`Lens: ${INDICATOR_BY_ID.get((choice ?? '').split('@')[0])?.label ?? id}`);
    },
    [layers, layerState, buildingColorMode, barangayChoropleth, roadInventoryColorBy, lensMapIndicator, applyLook, show, onNotify]
  );

  const exitLens = useCallback(() => {
    const snap = exitLensView();
    lock(null);
    if (snap) {
      setBuildingColorMode(snap.buildingColorMode);
      setBarangayChoropleth(snap.barangayChoropleth);
      setRoadInventoryColorBy(snap.roadInventoryColorBy);
      setLensMapIndicator(snap.lensMapIndicator);
      for (const [id, vis] of Object.entries(snap.layerVisibility)) toggleLayer(id, vis);
    } else {
      toggleLayer('lens-map', false);
    }
    onNotify?.('Back to the normal view');
  }, [lock, setBuildingColorMode, setBarangayChoropleth, setRoadInventoryColorBy, setLensMapIndicator, toggleLayer, onNotify]);

  return { enterLens, exitLens };
}

/**
 * While a lens view is on: remember the indicator drawn in it, change the buildings and overlays when the indicator
 * has its own look (Housing's new-building indicators), and follow the lens map into another lens when something
 * else (rankings, an inspector link) draws one of its indicators. Mount once.
 */
export function useLensViewSync() {
  const { lensMapIndicator } = useTwinStore();
  const { activeLensId } = useLensViewState();
  const applyLook = useApplyLook();
  const applied = useRef('');

  useEffect(() => {
    if (!activeLensId) {
      applied.current = '';
      return;
    }
    const lens = lensOfChoice(lensMapIndicator) ?? activeLensId;
    if (lens !== activeLensId) activateLensView(lens, getLensViewState().savedSnapshot!);
    rememberLensChoice(lens, lensMapIndicator);
    const look = lensLook(lens, lensMapIndicator);
    const key = `${lens}:${JSON.stringify(look)}`;
    // The look is applied when entering the lens; here only when it changes, so overlays you toggle by hand stay.
    if (applied.current && applied.current !== key) applyLook(lens, look);
    applied.current = key;
  }, [activeLensId, lensMapIndicator, applyLook]);
}
