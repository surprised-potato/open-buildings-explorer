import type maplibregl from 'maplibre-gl';
import type { ExpressionSpecification } from 'maplibre-gl';
import type { BasemapTheme, LegendItem, TwinLayerDefinition } from '../types';
import { NEUTRAL, seqSteps } from '../../theme/palette';
import {
  ensureLensMapProvince,
  lensMapColorExpression,
  lensMapData,
  lensMapLegendLabels,
  parsePartyChoice,
  rampColor,
  type ColorBy,
  type LensMapData,
} from '../../indicators/lensMap';
import { getLensViewState, subscribeLensView } from '../../indicators/lensViewStore';
import { loadBarangays2025, loadElections, loadedBarangays2025, loadedElections, type Barangays2025File, type ElectionsFile } from '../../reports/elections';
import { partyMapColorExpression, partyMapData, partyMapLegendRows } from '../../indicators/partyMap';
import { DATA_BASE } from '../../utils/appBase';
import { BOUNDARIES_BARANGAY_CASING_ID, BOUNDARIES_SOURCE_ID, getBoundariesUrl } from './boundariesLayer';

/**
 * Lens map: the indicator picked in the palette (src/indicators/lensMap.ts) as a fill under the barangay and LGU
 * borders. The values need every LGU's files; until they load the fill is empty, then it is painted directly.
 */

export const LENS_MAP_BARANGAY_FILL_ID = 'lens-map-barangay-fill';
export const LENS_MAP_LGU_FILL_ID = 'lens-map-lgu-fill';

export const lensMapRamp = (theme: BasemapTheme) => seqSteps(5, theme);

export function getLensMapLegend(data: LensMapData | null, theme: BasemapTheme, colorBy: ColorBy = getLensViewState().colorBy): LegendItem[] {
  if (!data) return [{ label: 'Loading every LGU…', color: NEUTRAL.none(theme), shape: 'swatch' }];
  const ramp = lensMapRamp(theme);
  const dir = data.indicator.direction === 1 ? ' (higher is better)' : data.indicator.direction === -1 ? ' (higher is worse)' : '';
  const by = data.level === 'district' ? ' by district' : data.level === 'utility' ? ' by utility area' : '';
  const mode = colorBy === 'value' ? (data.domain?.log ? ', by value (log scale)' : ', by value') : ', by percentile';
  const colors = colorBy === 'value' ? [0, 0.25, 0.5, 0.75, 1].map((t) => rampColor(ramp, t)) : ramp;
  return [
    ...lensMapLegendLabels(data, colorBy).map((label, i) => ({
      label: i === 0 ? `${data.indicator.label}${by}${dir}${mode}: ${label}` : label,
      color: colors[i],
      shape: 'swatch' as const,
    })),
    { label: 'No value', color: NEUTRAL.noData(theme), shape: 'swatch' },
  ];
}

const RACE_LABEL: Record<string, string> = {
  mayor: 'Mayor', 'vice-mayor': 'Vice mayor', councilor: 'Councilors', governor: 'Governor', 'vice-governor': 'Vice governor',
  'board-member': 'Provincial board', house: 'House', president: 'President', 'vice-president': 'Vice president', senator: 'Senators',
};
export const partyRaceLabel = (race: string) => RACE_LABEL[race] ?? race;

const MODE_HEAD: Record<string, string> = {
  party: 'party with the most votes',
  alliance: 'local alliance (filed alone, on a ticket, or as reported)',
  share: "winner's share of the votes",
};

/** Legend for the party map: categories (or share classes) with the number of LGUs or barangays in each. */
export function getPartyMapLegend(choice: string | undefined, f: ElectionsFile | null, theme: BasemapTheme, bf: Barangays2025File | null = loadedBarangays2025()): LegendItem[] {
  const pc = parsePartyChoice(choice);
  if (!pc) return [];
  const d = partyMapData(choice, f, bf);
  if (!d) return [{ label: 'Loading election results…', color: NEUTRAL.none(theme), shape: 'swatch' }];
  const by = pc.level === 'barangay' ? 'each barangay' : 'each LGU';
  const head = `${partyRaceLabel(pc.race)} ${pc.year}, ${MODE_HEAD[pc.mode]} in ${by}`;
  const rows = partyMapLegendRows(d, lensMapRamp(theme), NEUTRAL.none(theme));
  return [
    ...rows.map(([label, color], i) => ({ label: i === 0 ? `${head}: ${label}` : label, color, shape: 'swatch' as const })),
    { label: 'Not counted here', color: NEUTRAL.noData(theme), shape: 'swatch' },
  ];
}

interface Paint {
  visible: boolean;
  opacity: number;
  theme: BasemapTheme;
  indicator: string | undefined;
}

let latest: (Paint & { map: maplibregl.Map }) | null = null;
// Repaint when the Percentile | Value switch changes.
let lastColorBy = getLensViewState().colorBy;
subscribeLensView(() => {
  const c = getLensViewState().colorBy;
  if (c === lastColorBy) return;
  lastColorBy = c;
  if (latest) paint(latest);
});

function paint({ map, visible, opacity, theme, indicator }: Paint & { map: maplibregl.Map }) {
  const none = NEUTRAL.noData(theme);
  const pc = parsePartyChoice(indicator);
  if (pc) {
    const d = partyMapData(indicator, loadedElections(), loadedBarangays2025());
    const color = (d ? partyMapColorExpression(d, lensMapRamp(theme), NEUTRAL.none(theme), none) : none) as ExpressionSpecification | string;
    for (const id of [LENS_MAP_BARANGAY_FILL_ID, LENS_MAP_LGU_FILL_ID]) {
      if (!map.getLayer(id)) continue;
      const on = visible && Boolean(d) && (id === LENS_MAP_BARANGAY_FILL_ID) === (pc.level === 'barangay');
      map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      if (on) {
        map.setPaintProperty(id, 'fill-color', color);
        map.setPaintProperty(id, 'fill-opacity', 0.78 * opacity);
      }
    }
    return;
  }
  const data = lensMapData(indicator);
  const color = (data ? lensMapColorExpression(data, lensMapRamp(theme), none, getLensViewState().colorBy) : none) as ExpressionSpecification | string;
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
    const pcNow = parsePartyChoice(lensMapIndicator);
    if (visible && pcNow) {
      const need: Array<Promise<unknown>> = [];
      if (!loadedElections()) need.push(loadElections(DATA_BASE));
      if (pcNow.level === 'barangay' && !loadedBarangays2025()) need.push(loadBarangays2025(DATA_BASE));
      if (need.length) void Promise.all(need).then(() => latest && latest.map === map && paint(latest), () => undefined);
    } else if (visible && !lensMapData(lensMapIndicator)) {
      void ensureLensMapProvince().then(
        () => latest && latest.map === map && paint(latest),
        () => undefined
      );
    }
    return [];
  },
};
