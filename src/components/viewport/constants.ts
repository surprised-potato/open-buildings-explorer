/** Module-level constants and helpers shared by TwinViewport and its split-out pieces. */
import { BOUNDARIES_CITY_FILL_ID, BOUNDARIES_FILL_ID } from '../../layers/builtins/boundariesLayer';
import { DEM_RELIEF_LAYER_ID, DEM_RELIEF_SOURCE_ID } from '../../layers/builtins/demReliefLayer';
import { DEM_SLOPE_LAYER_ID, DEM_SLOPE_SOURCE_ID } from '../../layers/builtins/demSlopeLayer';
import {
  CONTOURS_LABEL_LAYER_ID,
  CONTOURS_MAJOR_LAYER_ID,
  CONTOURS_MINOR_LAYER_ID,
  CONTOURS_SOURCE_ID,
} from '../../layers/builtins/contoursLayer';
import {
  MobilitySimulation,
} from '../../utils/mobilitySim';
import type {
  MobilityDataset,
} from '../../utils/mobilityTypes';
import { loadBuildingSocio, vehicleHomeWeights } from '../../utils/buildingSocio';
import { STATUS, hexToRgb } from '../../theme/palette';
import {
  ROAD_INV_BRIDGE_ID,
  ROAD_INV_JUNCTION_ID,
  ROAD_INV_JUNCTION_MINOR_ID,
  ROAD_INV_JUNCTION_SOURCE_ID,
  ROAD_INV_LINE_ID,
  ROAD_INV_MINOR_ID,
  ROAD_INV_SELECTED_ID,
  ROAD_INV_SOURCE_ID,
  ROAD_INV_BRIDGE_INFERRED_ID,
  ROAD_INV_BRIDGE_SOURCE_ID,
} from '../../layers/builtins/roadInventoryLayer';
import { DATA_BASE } from '../../utils/appBase';

/** Map layers and sources drawn from the active LGU's own files; removed and re-added when it changes. */
export const PLACE_SCOPED_LAYERS = [
  DEM_RELIEF_LAYER_ID,
  DEM_SLOPE_LAYER_ID,
  CONTOURS_LABEL_LAYER_ID,
  CONTOURS_MAJOR_LAYER_ID,
  CONTOURS_MINOR_LAYER_ID,
  ROAD_INV_BRIDGE_ID,
  ROAD_INV_BRIDGE_INFERRED_ID,
  ROAD_INV_MINOR_ID,
  ROAD_INV_LINE_ID,
  ROAD_INV_SELECTED_ID,
  ROAD_INV_JUNCTION_MINOR_ID,
  ROAD_INV_JUNCTION_ID,
];
export const PLACE_SCOPED_SOURCES = [
  DEM_RELIEF_SOURCE_ID,
  DEM_SLOPE_SOURCE_ID,
  CONTOURS_SOURCE_ID,
  ROAD_INV_SOURCE_ID,
  ROAD_INV_JUNCTION_SOURCE_ID,
  ROAD_INV_BRIDGE_SOURCE_ID,
];
/** Congestion and queue colours: the shared status palette as RGB for deck.gl. */
export const LOS_RGB = {
  good: hexToRgb(STATUS.good),
  warning: hexToRgb(STATUS.warning),
  serious: hexToRgb(STATUS.serious),
  critical: hexToRgb(STATUS.critical),
  severe: hexToRgb(STATUS.severe),
};
/** Share of the gap to a followed traveller closed each frame (smooth tracking, quick catch-up after a gesture). */
export const FOLLOW_GLIDE = 0.3;
/** Area layers a click selects only when no road, junction, stream or other feature is within reach. */
export const BACKGROUND_PICK_LAYERS: ReadonlySet<string> = new Set([BOUNDARIES_FILL_ID, BOUNDARIES_CITY_FILL_ID]);
export const NO_BACKGROUND_LAYERS: ReadonlySet<string> = new Set();

/** Car and motorcycle trips start from vehicle-owning homes (building_socio.bin); skipped when it is absent. */
export function attachHomeVehicles(sim: MobilitySimulation, ds: MobilityDataset): void {
  const b = ds.buildings;
  if (!b?.gersIds) return;
  void loadBuildingSocio(DATA_BASE).then((t) => {
    if (t && b.gersIds) sim.setHomeVehicleWeights(vehicleHomeWeights(t, b.gersIds, b.count));
  });
}
