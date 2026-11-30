/** deck.gl layers for the distance / area measuring tool, draped on the terrain. */
import { PathLayer, PolygonLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import {
  computePathLengthMeters,
  computePolygonAreaSqMeters,
  formatArea,
  formatDistance,
} from '../../utils/geometry';
import type { MeasureMode } from '../MeasureControl';

function computePolygonCentroid(points: [number, number][]): [number, number] {
  if (points.length === 0) return [0, 0];
  let sumLon = 0;
  let sumLat = 0;
  for (const [lon, lat] of points) {
    sumLon += lon;
    sumLat += lat;
  }
  return [sumLon / points.length, sumLat / points.length];
}

export function buildMeasureDeckLayers(
  mode: MeasureMode,
  points: [number, number][],
  getGroundZ: (lon: number, lat: number) => number
) {
  if (mode === 'off' || points.length === 0) return [];

  const result = [];
  const liftPath = points.map(
    ([lon, lat]): [number, number, number] => [lon, lat, getGroundZ(lon, lat) + 2]
  );

  if (mode === 'distance' && points.length >= 2) {
    result.push(
      new PathLayer({
        id: 'measure-path',
        data: [{ path: liftPath }],
        getPath: (d: { path: [number, number, number][] }) => d.path,
        getColor: [56, 189, 248, 240],
        getWidth: 4,
        widthUnits: 'pixels',
        pickable: false,
      })
    );

    const last = points[points.length - 1];
    result.push(
      new TextLayer({
        id: 'measure-distance-label',
        data: [
          {
            position: [last[0], last[1], getGroundZ(last[0], last[1]) + 14],
            text: formatDistance(computePathLengthMeters(points)),
          },
        ],
        getPosition: (d: { position: [number, number, number] }) => d.position,
        getText: (d: { text: string }) => d.text,
        getSize: 13,
        sizeUnits: 'pixels',
        getPixelOffset: [0, -18],
        getColor: [248, 250, 252, 255],
        background: true,
        getBackgroundColor: [15, 23, 42, 220],
        backgroundPadding: [6, 3],
        characterSet: 'auto',
        fontFamily: 'JetBrains Mono, monospace',
        fontWeight: 700,
      })
    );
  }

  if (mode === 'area') {
    if (points.length === 2) {
      result.push(
        new PathLayer({
          id: 'measure-area-edge',
          data: [{ path: liftPath }],
          getPath: (d: { path: [number, number, number][] }) => d.path,
          getColor: [251, 191, 36, 235],
          getWidth: 3,
          widthUnits: 'pixels',
        })
      );
    } else if (points.length >= 3) {
      result.push(
        new PolygonLayer({
          id: 'measure-area-poly',
          data: [{ contour: liftPath }],
          getPolygon: (d: { contour: [number, number, number][] }) => d.contour,
          filled: true,
          stroked: true,
          getFillColor: [251, 191, 36, 72],
          getLineColor: [251, 191, 36, 240],
          getLineWidth: 3,
          lineWidthUnits: 'pixels',
        })
      );

      const center = computePolygonCentroid(points);
      result.push(
        new TextLayer({
          id: 'measure-area-label',
          data: [
            {
              position: [
                center[0],
                center[1],
                getGroundZ(center[0], center[1]) + 14,
              ],
              text: formatArea(computePolygonAreaSqMeters(points)),
            },
          ],
          getPosition: (d: { position: [number, number, number] }) => d.position,
          getText: (d: { text: string }) => d.text,
          getSize: 13,
          sizeUnits: 'pixels',
          getColor: [254, 243, 199, 255],
          background: true,
          getBackgroundColor: [15, 23, 42, 220],
          backgroundPadding: [6, 3],
          characterSet: 'auto',
          fontFamily: 'JetBrains Mono, monospace',
          fontWeight: 700,
        })
      );
    }
  }

  result.push(
    new ScatterplotLayer({
      id: 'measure-vertices',
      data: points.map((p, idx) => ({
        position: [p[0], p[1], getGroundZ(p[0], p[1]) + 4],
        idx,
      })),
      getPosition: (d: { position: [number, number, number] }) => d.position,
      getRadius: 6,
      radiusUnits: 'pixels',
      stroked: true,
      getFillColor: [255, 255, 255, 255],
      getLineColor: mode === 'area' ? [251, 191, 36, 255] : [56, 189, 248, 255],
      lineWidthMinPixels: 2,
    })
  );

  return result;
}
