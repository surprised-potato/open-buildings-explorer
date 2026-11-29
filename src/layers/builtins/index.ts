import type { TwinLayerDefinition } from '../types';
import { baseLayer } from './baseLayer';
import { boundariesLayer } from './boundariesLayer';
import { buildingsLayer, getBuildingLegend } from './buildingsLayer';
import { contoursLayer } from './contoursLayer';
import { demReliefLayer } from './demReliefLayer';
import { demSlopeLayer } from './demSlopeLayer';
import { hazardSurgeLayer } from './hazardSurgeLayer';
import { landmarksLayer, placeLandmarks } from './landmarksLayer';
import { mobilityLayer } from './mobilityLayer';
import { newBuildingsLayer } from './newBuildingsLayer';
import { poiHeatmapLayer } from './poiHeatmapLayer';
import { powerGridLayer } from './powerGridLayer';
import { roadsLayer } from './roadsLayer';
import { getRoadInventoryLegend, roadInventoryLayer } from './roadInventoryLayer';
import { scenarioLayer } from './scenarioLayer';
import { terrainLayer } from './terrainLayer';
import { transitLayer } from './transitLayer';
import { unelectrifiedLayer } from './unelectrifiedLayer';
import { watershedLayer } from './watershedLayer';

export const BUILTIN_LAYERS: TwinLayerDefinition[] = [
  baseLayer,
  terrainLayer,
  demReliefLayer,
  demSlopeLayer,
  watershedLayer,
  hazardSurgeLayer,
  contoursLayer,
  roadsLayer,
  roadInventoryLayer,
  transitLayer,
  powerGridLayer,
  unelectrifiedLayer,
  boundariesLayer,
  poiHeatmapLayer,
  buildingsLayer,
  newBuildingsLayer,
  landmarksLayer,
  mobilityLayer,
  scenarioLayer,
];

export {
  placeLandmarks,
  baseLayer,
  boundariesLayer,
  buildingsLayer,
  contoursLayer,
  demReliefLayer,
  demSlopeLayer,
  getBuildingLegend,
  hazardSurgeLayer,
  landmarksLayer,
  mobilityLayer,
  newBuildingsLayer,
  poiHeatmapLayer,
  powerGridLayer,
  roadsLayer,
  roadInventoryLayer,
  getRoadInventoryLegend,
  terrainLayer,
  transitLayer,
  unelectrifiedLayer,
  watershedLayer,
};
