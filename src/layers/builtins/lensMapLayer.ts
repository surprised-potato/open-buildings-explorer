import type maplibregl from 'maplibre-gl';
import type { ExpressionSpecification } from 'maplibre-gl';
import type { BasemapTheme, LegendItem, TwinLayerDefinition } from '../types';
import { NEUTRAL, seqSteps } from '../../theme/palette';
import {
  ensureLensMapProvince,
  lensMapColorExpression,
  lensMapData,
  lensMapLegendLabels,
  type LensMapData,
} from '../../indicators/lensMap';
import { BOUNDARIES_BARANGAY_CASING_ID, BOUNDARIES_SOURCE_ID, getBoundariesUrl } from './boundariesLayer';

/**
 * Lens map: the indicator picked in the palette (src/indicators/lensMap.ts) as a fill under the barangay and LGU
 * borders. The values need every LGU's files; until they load the fill is empty, then it is painted directly.
 */

export const LENS_MAP_BARANGAY_FILL_ID = 'lens-map-barangay-fill';
export const LENS_MAP_LGU_FILL_ID = 'lens-map-lgu-fill';

export const lensMapRamp = (theme: BasemapTheme) => seqSteps(5, theme);

export function getLensMapLegend(data: LensMapData | null, theme: BasemapTheme): LegendItem[] {
  if (!data) return [{ label: 'Loading every LGU…', color: NEUTRAL.none(theme), shape: 'swatch' }];
  const ramp = lensMapRamp(theme);
  const dir = data.indicator.direction === 1 ? ' (higher is better)' : data.indicator.direction === -1 ? ' (higher is worse)' : '';
  const by = data.level === 'district' ? ' by district' : data.level === 'utility' ? ' by utility area' : '';
  return [
    ...lensMapLegendLabels(data).map((label, i) => ({ label: i === 0 ? `${data.indicator.label}${by}${dir}: ${label.toLowerCase()}` : label, color: ramp[i], shape: 'swatch' as const })),
    { label: 'No value', color: NEUTRAL.noData(theme), shape: 'swatch' },
  ];
}

interface Paint {
  visible: boolean;
  opacity: number;
  theme: BasemapTheme;
  indicator: string | undefined;
}

let latest: (Paint & { map: maplibregl.Map }) | null = null;

function paint({ map, visible, opacity, theme, indicator }: Paint & { map: maplibregl.Map }) {
  const data = lensMapData(indicator);
  const none = NEUTRAL.noData(theme);
  const color = (data ? lensMapColorExpression(data, lensMapRamp(theme), none) : none) as ExpressionSpecification | string;
  for (const [id, level] of [
    [LENS_MAP_BARANGAY_FILL_ID, 'barangay'],
    [LENS_MAP_LGU_FILL_ID, 'lgu'],
  ] as const) {
    if (!map.getLayer(id)) continue;
    const on = visible && Boolean(data) && (data!.level === 'barangay') === (level === 'barangay');
    map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on) {
      map.setPaintProperty(id, 'fill-color', color);
      map.setPaintProperty(id, 'fill-opacity', 0.78 * opacity);
    }
  }
}

export const lensMapLayer: TwinLayerDefinition = {
  id: 'lens-map',
  name: 'Lens Map',
  description:
    'Barangays or LGUs coloured by any lens indicator (people, housing, economy, farming, schools, health, transport, ' +
    'energy, water, hazards). Pick the indicator in the palette or from an inspector\'s Lenses tab.',
  category: 'civic',
  engine: 'maplibre',
  defaultVisible: false,
  defaultOpacity: 0.85,
  legend: [],
  maplibre(ctx) {
    const { map, visible, opacity, theme, lensMapIndicator } = ctx;
    if (!map.getSource(BOUNDARIES_SOURCE_ID)) {
      map.addSource(BOUNDARIES_SOURCE_ID, { type: 'geojson', data: getBoundariesUrl(), generateId: true });
    }
    // Under the barangay casing so borders and labels stay on top.
    const before = map.getLayer(BOUNDARIES_BARANGAY_CASING_ID) ? BOUNDARIES_BARANGAY_CASING_ID : undefined;
    for (const [id, level] of [
      [LENS_MAP_LGU_FILL_ID, 'city'],
      [LENS_MAP_BARANGAY_FILL_ID, 'barangay'],
    ] as const) {
      if (!map.getLayer(id)) {
        map.addLayer(
          {
            id,
            type: 'fill',
            source: BOUNDARIES_SOURCE_ID,
            filter: ['==', ['get', 'level'], level],
            layout: { visibility: 'none' },
            paint: { 'fill-color': NEUTRAL.none(theme), 'fill-opacity': 0 },
          },
          before
        );
      }
    }
    latest = { map, visible, opacity, theme, indicator: lensMapIndicator };
    paint(latest);
    if (visible && !lensMapData(lensMapIndicator)) {
      void ensureLensMapProvince().then(
        () => latest && latest.map === map && paint(latest),
        () => undefined
      );
    }
    return [];
  },
};
