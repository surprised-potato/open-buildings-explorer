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
  type LensMapData,
} from '../../indicators/lensMap';
import { NO_ALLIANCE, allianceColor, allianceMap, allianceName, loadElections, loadedElections, partyBucket, partyColor, partyMap, partyName, PARTY_INDEPENDENT, PARTY_ORDER, PARTY_OTHER, type ElectionsFile } from '../../reports/elections';
import { DATA_BASE } from '../../utils/appBase';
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

const RACE_LABEL: Record<string, string> = {
  mayor: 'Mayor', 'vice-mayor': 'Vice mayor', councilor: 'Councilors', governor: 'Governor', 'vice-governor': 'Vice governor',
  'board-member': 'Provincial board', house: 'House', president: 'President', 'vice-president': 'Vice president', senator: 'Senators',
};
export const partyRaceLabel = (race: string) => RACE_LABEL[race] ?? race;

/** Legend for the party map: each party bucket present, with its number of LGUs, in the fixed party order. */
export function getPartyMapLegend(choice: string | undefined, f: ElectionsFile | null, theme: BasemapTheme): LegendItem[] {
  const pc = parsePartyChoice(choice);
  if (!pc) return [];
  if (!f) return [{ label: 'Loading election results…', color: NEUTRAL.none(theme), shape: 'swatch' }];
  if (pc.mode === 'alliance') {
    const counts = new Map<string, number>();
    for (const a of allianceMap(f, pc.year, pc.race).values()) counts.set(a, (counts.get(a) ?? 0) + 1);
    const order = [...counts.keys()].sort((a, b) => (a === NO_ALLIANCE ? 1 : b === NO_ALLIANCE ? -1 : (counts.get(b) ?? 0) - (counts.get(a) ?? 0)));
    const head = `${partyRaceLabel(pc.race)} ${pc.year}, local alliance (alone or on a ticket)`;
    return [
      ...order.map((a, i) => {
        const n = counts.get(a)!;
        return { label: `${i === 0 ? `${head}: ` : ''}${allianceName(a)} (${n} LGU${n === 1 ? '' : 's'})`, color: allianceColor(a, NEUTRAL.none(theme)), shape: 'swatch' as const };
      }),
      { label: 'Not counted here', color: NEUTRAL.noData(theme), shape: 'swatch' },
    ];
  }
  const counts = new Map<string, number>();
  for (const p of partyMap(f, pc.year, pc.race).values()) counts.set(partyBucket(p), (counts.get(partyBucket(p)) ?? 0) + 1);
  const order = [...PARTY_ORDER, PARTY_INDEPENDENT, PARTY_OTHER].filter((b) => counts.has(b));
  const head = `${partyRaceLabel(pc.race)} ${pc.year}, party with the most votes in each LGU`;
  return [
    ...order.map((b, i) => {
      const name = b === PARTY_OTHER ? 'Other parties' : partyName(b);
      const n = counts.get(b)!;
      return { label: `${i === 0 ? `${head}: ` : ''}${name} (${n} LGU${n === 1 ? '' : 's'})`, color: partyColor(b), shape: 'swatch' as const };
    }),
    { label: 'Not counted here', color: NEUTRAL.noData(theme), shape: 'swatch' },
  ];
}

function partyColorExpression(choice: string | undefined, none: string, theme: BasemapTheme): unknown {
  const pc = parsePartyChoice(choice);
  const f = loadedElections();
  if (!pc || !f) return none;
  const pairs: unknown[] = [];
  if (pc.mode === 'alliance') for (const [slug, a] of allianceMap(f, pc.year, pc.race)) pairs.push(slug, allianceColor(a, NEUTRAL.none(theme)));
  else for (const [slug, p] of partyMap(f, pc.year, pc.race)) pairs.push(slug, partyColor(p));
  return pairs.length ? ['match', ['get', 'lgu'], ...pairs, none] : none;
}

interface Paint {
  visible: boolean;
  opacity: number;
  theme: BasemapTheme;
  indicator: string | undefined;
}

let latest: (Paint & { map: maplibregl.Map }) | null = null;

function paint({ map, visible, opacity, theme, indicator }: Paint & { map: maplibregl.Map }) {
  const none = NEUTRAL.noData(theme);
  if (parsePartyChoice(indicator)) {
    const color = partyColorExpression(indicator, none, theme) as ExpressionSpecification | string;
    for (const id of [LENS_MAP_BARANGAY_FILL_ID, LENS_MAP_LGU_FILL_ID]) {
      if (!map.getLayer(id)) continue;
      const on = visible && id === LENS_MAP_LGU_FILL_ID && Boolean(loadedElections());
      map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      if (on) {
        map.setPaintProperty(id, 'fill-color', color);
        map.setPaintProperty(id, 'fill-opacity', 0.78 * opacity);
      }
    }
    return;
  }
  const data = lensMapData(indicator);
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
    if (visible && parsePartyChoice(lensMapIndicator)) {
      if (!loadedElections()) {
        void loadElections(DATA_BASE).then(() => latest && latest.map === map && paint(latest), () => undefined);
      }
    } else if (visible && !lensMapData(lensMapIndicator)) {
      void ensureLensMapProvince().then(
        () => latest && latest.map === map && paint(latest),
        () => undefined
      );
    }
    return [];
  },
};
