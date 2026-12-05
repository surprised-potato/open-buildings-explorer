import { describe, expect, it } from 'vitest';
import { BUILTIN_LAYERS } from '../layers/builtins';
import { computeVoronoiGrid, pricePerM2Rgb } from '../layers/builtins/landValueVoronoiLayer';
import { INDICATOR_BY_ID, LENSES } from '../indicators/registry';
import { mapIndicators, parsePartyChoice } from '../indicators/lensMap';
import { LENS_VIEWS, OVERLAY_LAYERS, lensLook, lensOfChoice, lookLayers } from '../indicators/lensViews';
import {
  activateLensView,
  exitLensView,
  getLensViewState,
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
      for (const id of Object.keys(lookLayers(lens.id, v))) expect(ids.has(id), `${lens.id} ${id}`).toBe(true);
      for (const ind of Object.keys(v.overrides ?? {})) expect(INDICATOR_BY_ID.get(ind)?.lens).toBe(lens.id);
    }
  });

  it('switches overlays: the lens overlays on, the others off; election lenses leave barangay borders to the lock', () => {
    const energy = lookLayers('energy', LENS_VIEWS.energy);
    expect(energy['power-grid']).toBe(true);
    expect(energy['hazard-surge']).toBe(false);
    expect(energy.boundaries).toBe(true);
    expect('boundaries' in lookLayers('elections', LENS_VIEWS.elections)).toBe(false);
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
    rememberLensChoice('energy', 'mwh@lgu');
    activateLensView('water', mid);
    expect(getLensViewState().activeLensId).toBe('water');
    expect(getLensViewState().savedSnapshot).toEqual(initial);
    expect(getLensViewState().remembered.energy).toBe('mwh@lgu');

    expect(exitLensView()).toEqual(initial);
    expect(getLensViewState().activeLensId).toBeNull();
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
