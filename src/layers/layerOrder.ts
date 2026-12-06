/**
 * Keeping MapLibre layers on top of the map without covering deck.gl. The interleaved deck.gl overlay draws its
 * layers (vehicles, signals, a selected traveller's route) from a custom layer group at the end of the style;
 * a layer moved to the very top lands above that group and hides them until the overlay moves its group back.
 * Re-raising on every scene update (several times a second while a traveller is selected) made them flicker.
 */
import type maplibregl from 'maplibre-gl';

/** The interleaved deck.gl overlay's group for layers with no `beforeId`. */
export const DECK_TOP_GROUP_ID = 'deck-maplibre-layer-group-last';

/** Layers that raiseLayers keeps on top; they may sit above one another. */
const raised = new Set<string>();

function layerOrder(map: maplibregl.Map): string[] {
  const m = map as unknown as { getLayersOrder?: () => string[] };
  return m.getLayersOrder ? m.getLayersOrder() : map.getStyle().layers.map((l) => l.id);
}

/**
 * Put `ids` (bottom to top) on top of the map, just below the deck.gl group. Does nothing when they already are:
 * in this order, below the group, with only other raised layers above or among them.
 */
export function raiseLayers(map: maplibregl.Map, ids: readonly string[]): void {
  for (const id of ids) raised.add(id);
  const present = ids.filter((id) => map.getLayer(id));
  if (present.length === 0) return;
  const order = layerOrder(map);
  const deckAt = order.indexOf(DECK_TOP_GROUP_ID);
  const end = deckAt >= 0 ? deckAt : order.length;
  const start = order.indexOf(present[0]);
  if (start >= 0 && start < end) {
    let k = 0;
    let ok = true;
    for (let i = start; i < end && ok; i += 1) {
      const id = order[i];
      if (k < present.length && id === present[k]) k += 1;
      else if (!raised.has(id)) ok = false;
    }
    if (ok && k === present.length) return;
  }
  const before = deckAt >= 0 ? DECK_TOP_GROUP_ID : undefined;
  for (const id of present) map.moveLayer(id, before);
}
