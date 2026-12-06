import { describe, expect, it } from 'vitest';
import { BUILTIN_LAYERS } from '../layers/builtins';
import { computeVoronoiGrid, pricePerM2Rgb } from '../layers/builtins/landValueVoronoiLayer';
import { INDICATOR_BY_ID, LENSES } from '../indicators/registry';
import { mapIndicators, parsePartyChoice } from '../indicators/lensMap';
import {
  BUILDING_LENSES,
  LENS_VIEWS,
  OVERLAY_LAYERS,
  TIER_LEVELS,
  lensClickLevel,
  lensLook,
  lensOfChoice,
  lensesForTier,
  lookLayers,
  sectorForTier,
  tierChoice,
  tierOfChoice,
} from '../indicators/lensViews';
import {
  activateBuildingLens,
  activateLensView,
  exitLensView,
  getLensViewState,
  rememberKey,
  rememberLensChoice,
  toggleLensPalette,
  type PreLensSnapshot,
} from '../indicators/lensViewStore';

describe('lens views (palette lenses)', () => {
  it('gives every lens a view whose default indicator belongs to it and can be mapped', () => {
    const mappable = new Set(mapIndicators().map((i) => i.id));
    for (const lens of LENSES) {
      const v = LENS_VIEWS[lens.id];
      expect(v, lens.id).toBeDefined();
      if (v.defaultIndicator === null) continue;
      if (parsePartyChoice(v.defaultIndicator)) {
        expect(lensOfChoice(v.defaultIndicator)).toBe(lens.id);
        continue;
      }
      expect(INDICATOR_BY_ID.get(v.defaultIndicator)?.lens, lens.id).toBe(lens.id);
      expect(mappable.has(v.defaultIndicator), lens.id).toBe(true);
    }
  });

  it('only names built-in layers, and override indicators belong to their lens', () => {
    const ids = new Set(BUILTIN_LAYERS.map((l) => l.id));
    for (const id of OVERLAY_LAYERS) expect(ids.has(id), id).toBe(true);
    for (const lens of LENSES) {
      const v = LENS_VIEWS[lens.id];
      for (const id of Object.keys(lookLayers('barangay', v))) expect(ids.has(id), `${lens.id} ${id}`).toBe(true);
      for (const ind of Object.keys(v.overrides ?? {})) expect(INDICATOR_BY_ID.get(ind)?.lens).toBe(lens.id);
    }
  });

  it('switches overlays: the lens overlays on, the others off; barangay borders follow the level', () => {
    const energy = lookLayers('barangay', LENS_VIEWS.energy);
    expect(energy['power-grid']).toBe(true);
    expect(energy['hazard-surge']).toBe(false);
    expect(energy.boundaries).toBe(true);
    expect('boundaries' in lookLayers('lgu', LENS_VIEWS.energy)).toBe(false); // left to the LGU lock
    expect(lookLayers('building', LENS_VIEWS.energy).boundaries).toBe(false);
  });

  it('lists each lens at the levels it has indicators for, and splits the election lenses', () => {
    const lgu = lensesForTier('lgu').map((l) => l.id);
    const brgy = lensesForTier('barangay').map((l) => l.id);
    expect(lgu).toEqual(expect.arrayContaining(['education', 'water', 'transport', 'elections', 'national-vote']));
    expect(lgu).not.toContain('elections-barangay');
    expect(brgy).toEqual(expect.arrayContaining(['people', 'energy', 'hazards', 'elections-barangay']));
    expect(brgy).not.toContain('education');
    expect(brgy).not.toContain('elections');
    for (const l of brgy.filter((id) => id !== 'elections-barangay')) {
      expect(INDICATOR_BY_ID.size).toBeGreaterThan(0);
      expect(mapIndicators().some((i) => i.lens === l && i.levels.includes('barangay')), l).toBe(true);
    }
  });

  it('redraws a choice at the level of the tier', () => {
    expect(tierChoice('dark-share', 'barangay')).toBe('dark-share@barangay');
    expect(tierChoice('dark-share@barangay', 'lgu')).toBe('dark-share@lgu');
    expect(tierChoice('mwh', 'lgu')).toBe('mwh@utility');
    expect(tierChoice('road-km', 'barangay')).toBeNull();
    expect(tierChoice(LENS_VIEWS.elections.defaultIndicator!, 'barangay')).toBe(LENS_VIEWS['elections-barangay'].defaultIndicator);
    expect(TIER_LEVELS.lgu).toContain('district');
    expect(tierOfChoice('dark-share@barangay')).toBe('barangay');
    expect(tierOfChoice('mwh@utility')).toBe('lgu');
    expect(tierOfChoice(LENS_VIEWS['elections-barangay'].defaultIndicator)).toBe('barangay');
    expect(sectorForTier({ lens: 'education', building: null }, 'barangay')).toBe(lensesForTier('barangay')[0].id);
    expect(sectorForTier({ lens: 'elections', building: null }, 'barangay')).toBe('elections-barangay');
    expect(sectorForTier({ lens: null, building: 'electricity' }, 'lgu')).toBe('energy');
  });

  it('decides what a click opens from the lens level', () => {
    expect(lensClickLevel({ activeLensId: null, buildingLens: 'electricity' }, false, 'poverty')).toBe('building');
    expect(lensClickLevel({ activeLensId: 'energy', buildingLens: null }, true, 'dark-share@barangay')).toBe('barangay');
    expect(lensClickLevel({ activeLensId: 'energy', buildingLens: null }, true, 'dark-share@lgu')).toBe('lgu');
    expect(lensClickLevel({ activeLensId: null, buildingLens: null }, true, 'poverty')).toBeNull();
    expect(lensClickLevel({ activeLensId: null, buildingLens: null }, true, LENS_VIEWS.elections.defaultIndicator)).toBe('lgu');
  });

  it('building lenses name valid colourings and layers', () => {
    const ids = new Set(BUILTIN_LAYERS.map((l) => l.id));
    const modes = new Set(BUILDING_LENSES.map((b) => b.mode));
    expect(modes.size).toBe(BUILDING_LENSES.length);
    for (const b of BUILDING_LENSES) for (const o of b.overlays) expect(ids.has(o) && OVERLAY_LAYERS.includes(o), `${b.mode} ${o}`).toBe(true);
  });

  it('gives Housing the year-built look for the new-building indicators', () => {
    expect(lensLook('housing', 'value-per-resident').buildings).toBe('landValue');
    expect(lensLook('housing', 'new-buildings-share@lgu')).toMatchObject({ buildings: 'yearBuilt', overlays: ['new-building-sites'] });
  });

  it('finds the lens of a lens-map choice', () => {
    expect(lensOfChoice('dark-share@barangay')).toBe('energy');
    expect(lensOfChoice(LENS_VIEWS.elections.defaultIndicator)).toBe('elections');
    expect(lensOfChoice(LENS_VIEWS['elections-barangay'].defaultIndicator)).toBe('elections-barangay');
    expect(lensOfChoice('nope')).toBeNull();
  });

  it('keeps the snapshot from before the first lens across lens switches and returns it on exit', () => {
    const initial: PreLensSnapshot = {
      layerVisibility: { buildings: true, watershed: false, 'power-grid': false, 'lens-map': false },
      buildingColorMode: 'height',
      barangayChoropleth: 'off',
      roadInventoryColorBy: 'class',
      lensMapIndicator: 'poverty',
    };
    const mid: PreLensSnapshot = { ...initial, buildingColorMode: 'electricity', lensMapIndicator: 'dark-share' };

    expect(getLensViewState().paletteOpen).toBe(true);
    toggleLensPalette();
    expect(getLensViewState().paletteOpen).toBe(false);
    toggleLensPalette();

    activateLensView('energy', initial);
    rememberLensChoice('lgu', 'energy', 'mwh@utility');
    rememberLensChoice('barangay', 'energy', 'dark-share@barangay');
    activateLensView('water', mid);
    expect(getLensViewState().activeLensId).toBe('water');
    expect(getLensViewState().savedSnapshot).toEqual(initial);
    expect(getLensViewState().remembered[rememberKey('lgu', 'energy')]).toBe('mwh@utility');
    expect(getLensViewState().remembered[rememberKey('barangay', 'energy')]).toBe('dark-share@barangay');
    activateBuildingLens('hazard', mid);
    expect(getLensViewState()).toMatchObject({ tier: 'building', activeLensId: null, buildingLens: 'hazard', savedSnapshot: initial });

    expect(exitLensView()).toEqual(initial);
    expect(getLensViewState().activeLensId).toBeNull();
    expect(getLensViewState().buildingLens).toBeNull();
    expect(getLensViewState().savedSnapshot).toBeNull();
  });

  it('tessellates building points into nearest-neighbour Voronoi land value (PHP/m²) cells', () => {
    const seeds = [
      { x: 4, y: 16, value: 800 },
      { x: 28, y: 16, value: 30000 },
    ];
    const { nearestIdx } = computeVoronoiGrid(32, 32, seeds);
    expect(nearestIdx[16 * 32 + 6]).toBe(0);
    expect(nearestIdx[16 * 32 + 26]).toBe(1);
    expect(pricePerM2Rgb(800)).toEqual([13, 148, 136]);
    expect(pricePerM2Rgb(30000)).toEqual([239, 68, 68]);
  });
});
