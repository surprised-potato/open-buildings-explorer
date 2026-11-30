import { describe, expect, it } from 'vitest';
import { BUILTIN_LAYERS } from '../layers/builtins';
import { computeVoronoiGrid, pricePerM2Rgb } from '../layers/builtins/landValueVoronoiLayer';
import { SPECTRAL_LENSES, getSpectralLens } from '../spectral/catalog';
import {
  activateSpectralLens,
  exitSpectralView,
  getSpectralState,
  toggleSpectralDock,
  type PreSpectralSnapshot,
} from '../spectral/store';

describe('Spectral Vision (Info Views)', () => {
  it('registers all 10 lenses with valid builtin layer IDs', () => {
    expect(SPECTRAL_LENSES).toHaveLength(10);
    const validIds = new Set(BUILTIN_LAYERS.map((l) => l.id));
    for (const lens of SPECTRAL_LENSES) {
      expect(getSpectralLens(lens.id)?.label).toBe(lens.label);
      for (const id of [...lens.preset.enableLayers, ...lens.preset.disableLayers]) {
        expect(validIds.has(id)).toBe(true);
      }
    }
  });

  it('preserves the original pre-spectral snapshot across lens switches and restores on exit', () => {
    const initial: PreSpectralSnapshot = {
      layerVisibility: { buildings: true, watershed: false, 'power-grid': false },
      buildingColorMode: 'height',
      barangayChoropleth: 'off',
      roadInventoryColorBy: 'class',
    };
    const mid: PreSpectralSnapshot = {
      layerVisibility: { buildings: true, watershed: false, 'power-grid': true },
      buildingColorMode: 'electricity',
      barangayChoropleth: 'off',
      roadInventoryColorBy: 'class',
    };

    // The palette's lens group starts expanded; the toggle collapses it.
    expect(getSpectralState().dockOpen).toBe(true);
    toggleSpectralDock();
    expect(getSpectralState().dockOpen).toBe(false);
    toggleSpectralDock();

    activateSpectralLens('electricity', initial);
    expect(getSpectralState().activeLensId).toBe('electricity');

    // Hop to a second lens: savedSnapshot must remain the original pre-spectral state
    activateSpectralLens('water', mid);
    expect(getSpectralState().activeLensId).toBe('water');
    expect(getSpectralState().savedSnapshot).toEqual(initial);

    const restored = exitSpectralView();
    expect(restored).toEqual(initial);
    expect(getSpectralState().activeLensId).toBeNull();
    expect(getSpectralState().savedSnapshot).toBeNull();
  });

  it('tessellates building points into nearest-neighbor Voronoi land value (PHP/m²) cells', () => {
    const seeds = [
      { x: 4, y: 16, value: 800 },
      { x: 28, y: 16, value: 30000 },
    ];
    const { nearestIdx } = computeVoronoiGrid(32, 32, seeds);
    // Left half belongs to seed 0 (800 PHP/m²), right half belongs to seed 1 (30,000 PHP/m²)
    expect(nearestIdx[16 * 32 + 6]).toBe(0);
    expect(nearestIdx[16 * 32 + 26]).toBe(1);
    expect(pricePerM2Rgb(800)).toEqual([13, 148, 136]); // teal
    expect(pricePerM2Rgb(30000)).toEqual([239, 68, 68]); // prime crimson
  });
});
