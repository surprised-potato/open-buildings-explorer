/**
 * Which building names float on the map. None by default: the map stays clean, and a building's name is
 * switched on from its inspector. Kept outside the layer state so labelling a building does not rebuild layers.
 */
import { useSyncExternalStore } from 'react';
import type { ExpressionSpecification } from 'maplibre-gl';

let labeled: readonly string[] = [];
const listeners = new Set<() => void>();

function emit(next: readonly string[]): void {
  labeled = next;
  for (const fn of listeners) fn();
}

export function getLabeledBuildingIds(): readonly string[] {
  return labeled;
}

export function useLabeledBuildingIds(): readonly string[] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getLabeledBuildingIds,
    getLabeledBuildingIds
  );
}

export function setBuildingLabeled(id: string, on: boolean): void {
  const has = labeled.includes(id);
  if (on && !has) emit([...labeled, id]);
  else if (!on && has) emit(labeled.filter((x) => x !== id));
}

/** Filter for the building-name symbol layer: only the buildings switched on. */
export function buildingLabelFilter(ids: readonly string[] = labeled): ExpressionSpecification {
  return ['in', ['to-string', ['get', 'id']], ['literal', [...ids]]] as unknown as ExpressionSpecification;
}
