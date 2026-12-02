import type { TwinLayerDefinition } from '../types';
import { baseLayer } from './baseLayer';
import { boundariesLayer, lguBoundaryLayer } from './boundariesLayer';
import { buildingsLayer, getBuildingLegend } from './buildingsLayer';
import { contoursLayer } from './contoursLayer';
import { demReliefLayer } from './demReliefLayer';
import { demSlopeLayer } from './demSlopeLayer';
import { hazardSurgeLayer } from './hazardSurgeLayer';
import { landmarksLayer, placeLandmarks } from './landmarksLayer';
import { lensMapLayer } from './lensMapLayer';
import { mobilityLayer } from './mobilityLayer';
import { newBuildingsLayer } from './newBuildingsLayer';
import { campusesLayer } from './campusesLayer';
import { croplandLayer } from './croplandLayer';
import { powerProjectsLayer } from './powerProjectsLayer';
import { poiHeatmapLayer } from './poiHeatmapLayer';
import { powerGridLayer } from './powerGridLayer';
import { recordsOverlayLayer } from './recordsOverlayLayer';
import { roadsLayer } from './roadsLayer';
import { getRoadInventoryLegend, roadInventoryLayer } from './roadInventoryLayer';
import { laneDetailLayer } from './laneDetailLayer';
import { scenarioLayer } from './scenarioLayer';
import { getSocioHeatmapLegend, socioHeatmapLayer } from './socioHeatmapLayer';
import { getSocioBuildingLegend } from './heatMetrics';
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
  croplandLayer,
  contoursLayer,
  roadsLayer,
  roadInventoryLayer,
  transitLayer,
  powerGridLayer,
  unelectrifiedLayer,
  boundariesLayer,
  lguBoundaryLayer,
  lensMapLayer,
  poiHeatmapLayer,
  socioHeatmapLayer,
  buildingsLayer,
  newBuildingsLayer,
  campusesLayer,
  powerProjectsLayer,
  recordsOverlayLayer,
  landmarksLayer,
  mobilityLayer,
  laneDetailLayer,
  scenarioLayer,
];

export {
  placeLandmarks,
  baseLayer,
  boundariesLayer,
  lguBoundaryLayer,
  buildingsLayer,
  contoursLayer,
  demReliefLayer,
  demSlopeLayer,
  getBuildingLegend,
  hazardSurgeLayer,
  landmarksLayer,
  mobilityLayer,
  newBuildingsLayer,
  campusesLayer,
  croplandLayer,
  powerProjectsLayer,
  poiHeatmapLayer,
  powerGridLayer,
  recordsOverlayLayer,
  roadsLayer,
  roadInventoryLayer,
  getRoadInventoryLegend,
  socioHeatmapLayer,
  getSocioHeatmapLegend,
  getSocioBuildingLegend,
  terrainLayer,
  transitLayer,
  unelectrifiedLayer,
  watershedLayer,
};
