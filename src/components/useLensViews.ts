/**
 * Entering and leaving lens views (src/indicators/lensViews.ts) at the LGU, barangay or building level, and keeping
 * the buildings and overlays in step with the indicator drawn on the lens map.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useTwinStore } from '../layers/registry';
import { INDICATOR_BY_ID, type LensId } from '../indicators/registry';
import { ensureLensMapProvince, mapIndicators } from '../indicators/lensMap';
import {
  BUILDING_LENSES,
  LENS_VIEWS,
  TIER_LEVELS,
  lensLook,
  lensOfChoice,
  lookLayers,
  tierChoice,
  tierOfChoice,
  type LensLook,
} from '../indicators/lensViews';
import {
  activateBuildingLens,
  activateLensView,
  exitLensView,
  getLensViewState,
  rememberKey,
  rememberLensChoice,
  useLensViewState,
  type LensTier,
  type PreLensSnapshot,
} from '../indicators/lensViewStore';
import type { BuildingColorMode } from '../layers/types';
import { useElectionLock, useShowLensMap } from './LensMapPicker';

type MapTier = Exclude<LensTier, 'building'>;

/** A lens's first mappable indicator at a tier, latest election year first (national results are listed from 2010). */
const yearOf = (label: string) => Number(/\b(20\d\d)\b/.exec(label)?.[1] ?? 0);
const firstIndicator = (lens: LensId, tier: MapTier) =>
  mapIndicators()
    .filter((i) => i.lens === lens && i.levels.some((l) => TIER_LEVELS[tier].includes(l)))
    .sort((a, b) => yearOf(b.label) - yearOf(a.label))[0]?.id ?? null;

function useApplyLook() {
  const { toggleLayer, setBuildingColorMode, setRoadInventoryColorBy } = useTwinStore();
  return useCallback(
    (tier: LensTier, look: LensLook) => {
      setBuildingColorMode(look.buildings);
      if (look.roadColorBy) setRoadInventoryColorBy(look.roadColorBy);
      for (const [id, on] of Object.entries(lookLayers(tier, look))) toggleLayer(id, on);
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

  const snapshot = useCallback((): PreLensSnapshot => {
    const layerVisibility: Record<string, boolean> = {};
    for (const l of layers) layerVisibility[l.id] = layerState[l.id]?.visible ?? l.defaultVisible;
    return { layerVisibility, buildingColorMode, barangayChoropleth, roadInventoryColorBy, lensMapIndicator };
  }, [layers, layerState, buildingColorMode, barangayChoropleth, roadInventoryColorBy, lensMapIndicator]);

  /** Open a sector lens at the LGU or barangay level, optionally on a given indicator (a lens-map choice). */
  const enterLens = useCallback(
    async (id: LensId, tier: MapTier = 'lgu', given?: string) => {
      const pick = (c: string | null | undefined) => (c ? tierChoice(c, tier) : null);
      let choice =
        pick(given) ?? pick(getLensViewState().remembered[rememberKey(tier, id)]) ?? pick(LENS_VIEWS[id].defaultIndicator) ?? pick(firstIndicator(id, tier));
      if (!choice) {
        // National results are named from the loaded province.
        await ensureLensMapProvince().catch(() => undefined);
        choice = pick(firstIndicator(id, tier));
      }
      activateLensView(id, snapshot(), tier);
      applyLook(tier, lensLook(id, choice));
      if (choice) {
        const [ind, level] = choice.split('@');
        show(choice.includes(':') ? choice : ind, choice.includes(':') ? undefined : (level as never));
      }
      onNotify?.(`Lens: ${INDICATOR_BY_ID.get((choice ?? '').split('@')[0])?.label ?? id}`);
    },
    [snapshot, applyLook, show, onNotify]
  );

  /** Open a building lens: colour the buildings, lens map off; a click then opens only buildings. */
  const enterBuildingLens = useCallback(
    (mode: BuildingColorMode) => {
      const bl = BUILDING_LENSES.find((b) => b.mode === mode) ?? BUILDING_LENSES[0];
      activateBuildingLens(bl.mode, snapshot());
      lock(null);
      toggleLayer('lens-map', false);
      applyLook('building', { buildings: bl.mode, overlays: bl.overlays });
      onNotify?.(`Buildings: ${bl.label}`);
    },
    [snapshot, lock, toggleLayer, applyLook, onNotify]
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

  return { enterLens, enterBuildingLens, exitLens };
}

/**
 * While a sector lens is on: remember the indicator drawn in it, change the buildings and overlays when the indicator
 * has its own look (Housing's new-building indicators), and follow the lens map into another lens or level when
 * something else (Rankings, an inspector link) draws one. Mount once.
 */
export function useLensViewSync() {
  const { lensMapIndicator } = useTwinStore();
  const { activeLensId, tier } = useLensViewState();
  const applyLook = useApplyLook();
  const applied = useRef('');

  useEffect(() => {
    if (!activeLensId || tier === 'building') {
      applied.current = '';
      return;
    }
    const lens = lensOfChoice(lensMapIndicator) ?? activeLensId;
    const t = tierOfChoice(lensMapIndicator);
    if (lens !== activeLensId || t !== tier) activateLensView(lens, getLensViewState().savedSnapshot!, t);
    rememberLensChoice(t, lens, lensMapIndicator);
    const look = lensLook(lens, lensMapIndicator);
    const key = `${t}:${lens}:${JSON.stringify(look)}`;
    // The look is applied when entering the lens; here only when it changes, so overlays you toggle by hand stay.
    if (applied.current && applied.current !== key) applyLook(t, look);
    applied.current = key;
  }, [activeLensId, tier, lensMapIndicator, applyLook]);
}
