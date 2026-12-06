import { describe, expect, it } from 'vitest';
import type maplibregl from 'maplibre-gl';
import { DECK_TOP_GROUP_ID, raiseLayers } from '../layers/layerOrder';

/** A style's layer order with MapLibre's moveLayer semantics (before an id, or to the top). */
function fakeMap(order: string[]) {
  let moves = 0;
  const map = {
    getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
    getLayersOrder: () => [...order],
    moveLayer: (id: string, before?: string) => {
      moves += 1;
      order.splice(order.indexOf(id), 1);
      order.splice(before ? order.indexOf(before) : order.length, 0, id);
    },
  };
  return { map: map as unknown as maplibregl.Map, order, moves: () => moves };
}

describe('raising map layers under the deck.gl vehicles', () => {
  it('puts the layers on top but below the deck.gl group, and leaves them be once there', () => {
    const f = fakeMap(['satellite', 'lane-a', 'buildings', DECK_TOP_GROUP_ID, 'lane-b']);
    raiseLayers(f.map, ['lane-a', 'lane-b', 'lane-missing']);
    expect(f.order).toEqual(['satellite', 'buildings', 'lane-a', 'lane-b', DECK_TOP_GROUP_ID]);
    const n = f.moves();
    raiseLayers(f.map, ['lane-a', 'lane-b']);
    expect(f.moves()).toBe(n); // a scene update several times a second moves nothing
  });

  it('lets two raised sets share the top without moving each other back and forth', () => {
    const f = fakeMap(['satellite', 'lane-a', 'lane-b', 'scen-a', DECK_TOP_GROUP_ID]);
    raiseLayers(f.map, ['lane-a', 'lane-b']);
    raiseLayers(f.map, ['scen-a']);
    const n = f.moves();
    raiseLayers(f.map, ['lane-a', 'lane-b']);
    raiseLayers(f.map, ['scen-a']);
    expect(f.moves()).toBe(n);
    expect(f.order[f.order.length - 1]).toBe(DECK_TOP_GROUP_ID);
  });

  it('raises again when a layer added later covers them, and goes to the very top with no deck.gl group', () => {
    const f = fakeMap(['lane-x1', 'lane-x2', 'roads']);
    raiseLayers(f.map, ['lane-x1', 'lane-x2']);
    expect(f.order).toEqual(['roads', 'lane-x1', 'lane-x2']);
  });
});
