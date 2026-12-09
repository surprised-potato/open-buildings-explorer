/**
 * Hand-drawn icons for every lens measure and building lens: 24×24 stroke drawings (1.75 px, round caps,
 * currentColor), one per subcategory and all different, used as the icon-only column headers in ranking tables, the
 * inspector's measure strip and the palette pickers. Ids are measure ids (src/indicators/measures.ts) and building
 * lens ids ("b-" + colouring).
 */
import type { ComponentType } from 'react';

type El =
  | ['p', string]
  | ['c', number, number, number]
  | ['r', number, number, number, number, number?]
  | ['l', number, number, number, number]
  | ['dot', number, number];

const ICONS: Record<string, El[]> = {
  // ---------------------------------------------------------------- people
  population: [['c', 8, 7, 2.5], ['p', 'M3.5 19v-1.5a4.5 4.5 0 0 1 9 0V19'], ['c', 16.5, 8.5, 2], ['p', 'M14 19v-1a3.5 3.5 0 0 1 7 0v1']],
  growth: [['c', 6, 7, 2], ['p', 'M2.5 18v-1a3.5 3.5 0 0 1 7 0v1'], ['p', 'M12 17l4-5 3 2.5L22 9'], ['p', 'M19 9h3v3']],
  children: [['c', 9, 6.5, 2.2], ['p', 'M9 9.5v5m0 0l-2.5 4.5M9 14.5l2.5 4.5M6 11.5h6'], ['c', 17.5, 16.5, 2.5], ['p', 'M15.8 14.8l3.4 3.4']],
  seniors: [['c', 10, 5.5, 2], ['p', 'M10 8v6l-2.5 6M10 14l2 6M10 10l4 2'], ['p', 'M16 12.5v7.5M16 12.5a1.5 1.5 0 0 1 3 0']],
  dependency: [['c', 9, 5, 2], ['p', 'M9 7.5v7l-2 5.5M9 14.5l2 5.5'], ['c', 15.5, 9.5, 1.6], ['p', 'M9 10.5l4.5 2.5 2-1.5'], ['p', 'M14.5 13v3.5']],
  households: [['p', 'M3.5 11L12 4l8.5 7'], ['p', 'M5.5 9.5V20h13V9.5'], ['c', 10, 13.5, 1.3], ['c', 14, 13.5, 1.3], ['p', 'M8.5 18a1.5 1.5 0 0 1 3 0M12.5 18a1.5 1.5 0 0 1 3 0']],
  poverty: [['p', 'M4 8.5h14a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z'], ['p', 'M4 8.5l11-4 1.5 4'], ['p', 'M16 14.2h4'], ['p', 'M8 13.5l3 3m0-3l-3 3']],
  // ---------------------------------------------------------------- housing
  buildings: [['r', 3, 10, 6, 10], ['r', 9, 5, 7, 15], ['r', 16, 12, 5, 8], ['p', 'M11.5 9h2M11.5 12.5h2M11.5 16h2']],
  'new-buildings': [['r', 4, 9, 9, 11], ['p', 'M7 13h3M7 16.5h3'], ['p', 'M18 3.5v6M15 6.5h6'], ['p', 'M16 12.5l1.2 1.2']],
  'floor-per-resident': [['r', 3, 4, 18, 16, 1], ['p', 'M3 12h7v8M14 4v5h7'], ['c', 16, 14, 1.4], ['p', 'M13.8 19a2.2 2.2 0 0 1 4.4 0']],
  value: [['p', 'M3 11.5L10.5 5l7.5 6.5'], ['p', 'M5 10v9h11v-9'], ['p', 'M15.5 15.5l3.5-3.5h2.5V14.5l-3.5 3.5z'], ['dot', 19.8, 13.7]],
  // a price tag on a street line: the proposed schedule of market values
  'smv-com': [['p', 'M3 20.5h18'], ['p', 'M3 17h4M10 17h4M17 17h4'], ['p', 'M5 4.5h7.5l6 6-6.5 6.5-7-7z'], ['c', 8.6, 8, 1.1]],
  // ---------------------------------------------------------------- economy
  'nonfarm-jobs': [['r', 3, 8, 13, 10, 1.5], ['p', 'M7 8V6a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 12 6v2'], ['c', 18, 16, 2.2], ['p', 'M18 12.5v1.3M18 18.2v1.3M14.5 16h1.3M20.2 16h1.3']],
  'jobs-per-resident': [['c', 7, 6.5, 2.3], ['p', 'M3 19.5v-1.5a4 4 0 0 1 8 0v1.5'], ['r', 13, 11, 8, 6.5, 1], ['p', 'M15.5 11v-1.5h3V11']],
  'pois-per-1000': [['p', 'M12 21s-6.5-6-6.5-11A6.5 6.5 0 0 1 18.5 10c0 5-6.5 11-6.5 11z'], ['p', 'M8.5 9.5h7l-.8-2.5H9.3z'], ['p', 'M9.5 9.5v2.5h5V9.5']],
  'commercial-buildings': [['p', 'M3.5 9l1.5-4.5h14L20.5 9'], ['p', 'M3.5 9a2.2 2.2 0 0 0 4.3 0 2.2 2.2 0 0 0 4.3 0 2.2 2.2 0 0 0 4.3 0 2.2 2.2 0 0 0 4.1 0'], ['p', 'M5 11.5V20h14v-8.5'], ['r', 10, 14.5, 4, 5.5]],
  // ---------------------------------------------------------------- agriculture
  cropland: [['p', 'M2.5 19.5L9 9.5h6l6.5 10z'], ['p', 'M10.5 9.5L8 19.5M13.5 9.5l2.5 10M12 9.5v10'], ['p', 'M17 6.5a2.5 2.5 0 1 1 0-.01'], ['p', 'M17 3v1M20 6.5h1']],
  'farm-jobs': [['p', 'M9 21V9'], ['p', 'M9 9c-2.5 0-3.5-2-3.5-4 2.5 0 3.5 2 3.5 4zM9 9c2.5 0 3.5-2 3.5-4C10 5 9 7 9 9zM9 13.5c-2.5 0-3.5-2-3.5-4 2.5 0 3.5 2 3.5 4zM9 13.5c2.5 0 3.5-2 3.5-4-2.5 0-3.5 2-3.5 4z'], ['p', 'M18 4v10.5a2.5 2.5 0 0 1-5 0V13']],
  // ---------------------------------------------------------------- education, health
  pupils: [['p', 'M2.5 9L12 5l9.5 4-9.5 4z'], ['p', 'M6.5 11v4.5c0 1.5 2.5 3 5.5 3s5.5-1.5 5.5-3V11'], ['p', 'M21.5 9v5']],
  beds: [['p', 'M3 6v13M3 15h18v4M3 12.5h18'], ['p', 'M21 12.5V11a2 2 0 0 0-2-2h-7v3.5'], ['c', 7, 10, 1.6], ['p', 'M16 4v4M14 6h4']],
  // ---------------------------------------------------------------- transport
  'road-km': [['p', 'M8 21L10.5 3M16 21L13.5 3'], ['p', 'M12 5v2M12 10v2.5M12 16v3']],
  'major-road-km': [['p', 'M4 21l3-11M20 21l-3-11M12 21v-11'], ['p', 'M8.5 3.5h7v2.5c0 1.7-1.5 3-3.5 3.5-2-.5-3.5-1.8-3.5-3.5z']],
  bridges: [['p', 'M2 13h20'], ['p', 'M4 13a8 6 0 0 1 16 0'], ['p', 'M8 13V9.2M12 13V7M16 13V9.2'], ['p', 'M2.5 17.5c1.5 1 3 1 4.5 0s3-1 4.5 0 3 1 4.5 0 3-1 4.5 0']],
  'cars-per-1000': [['p', 'M4 15.5v-3l2-4.5h12l2 4.5v3'], ['r', 3, 12.5, 18, 4, 1.5], ['c', 7.5, 17.5, 1.5], ['c', 16.5, 17.5, 1.5]],
  'motorcycles-per-1000': [['c', 5.5, 16, 3], ['c', 18.5, 16, 3], ['p', 'M5.5 16l4-6h4l5 6M13.5 10l-1.5-3.5h3'], ['p', 'M9.5 10l2.5 6h3']],
  'trips-out-share': [['r', 3, 5, 10, 14, 2], ['p', 'M9 12h12M17.5 8.5L21 12l-3.5 3.5']],
  'trips-in': [['r', 11, 5, 10, 14, 2], ['p', 'M2 8l7 4M2 16l7-4M2 12h7'], ['p', 'M7 10.2l2 1.8-2 1.8']],
  // ---------------------------------------------------------------- energy, water
  'dark-people': [['p', 'M9 18h6M10 21h4'], ['p', 'M9 15.5c0-1.5-3-3-3-6.5a6 6 0 0 1 12 0c0 3.5-3 5-3 6.5z'], ['l', 4, 3, 20, 19]],
  electricity: [['p', 'M9 3v4M15 3v4'], ['p', 'M6.5 7h11v3a5.5 5.5 0 0 1-11 0z'], ['p', 'M12.5 9.5l-2 3h3l-2 3'], ['p', 'M12 15.5V21']],
  'piped-water': [['p', 'M3 7h9a3 3 0 0 1 3 3v2'], ['p', 'M3 4v6M8 4h-3'], ['p', 'M13 12h4'], ['p', 'M15 15.5s-2.5 3-2.5 4.5a2.5 2.5 0 0 0 5 0c0-1.5-2.5-4.5-2.5-4.5z']],
  sanitation: [['p', 'M6 3h5v8H6z'], ['p', 'M4 11h15a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6z'], ['p', 'M9 17l-1 4h7l-1-4']],
  // ---------------------------------------------------------------- hazards
  surge: [['p', 'M6 12V8l5-4 5 4v4'], ['p', 'M2 14c2.5-2 5-2 7.5 0s5 2 7.5 0 3-1.5 5-1.5'], ['p', 'M2 18.5c2.5-2 5-2 7.5 0s5 2 7.5 0 3-1.5 5-1.5']],
  'low-lying': [['p', 'M2 9h20'], ['p', 'M2 9h2M7 9h2M12 9h2M17 9h2'], ['p', 'M2 20l5-7 4 4 3-3 8 6z']],
  'tree-cover': [['p', 'M12 21v-6'], ['p', 'M12 15a5 5 0 0 1-4.5-7.3A4 4 0 0 1 12 3a4 4 0 0 1 4.5 4.7A5 5 0 0 1 12 15z'], ['p', 'M12 11l2.5-2M12 13l-2.5-2']],
  // ---------------------------------------------------------------- elections
  'votes-cast': [['r', 4, 12, 16, 8, 1], ['p', 'M8 12V5.5h8V12'], ['p', 'M10 8.5l1.5 1.5L14 7'], ['p', 'M7 15.5h10']],
  'votes-change': [['r', 3, 4, 10, 14, 1], ['p', 'M6 8h4M6 11h4M6 14h2.5'], ['p', 'M18 4v7M15.5 6.5L18 4l2.5 2.5M18 13v7M15.5 17.5L18 20l2.5-2.5']],
  'mayor-margin': [['p', 'M12 4v16M8 20h8'], ['p', 'M4 7h16'], ['p', 'M4 7l-2.5 6a2.5 2.5 0 0 0 5 0zM20 7l-2.5 5a2.5 2.5 0 0 0 5 0z'], ['c', 12, 4, 1]],
  uncontested: [['c', 12, 6, 2.3], ['p', 'M8 15v-1.5a4 4 0 0 1 8 0V15'], ['r', 4, 15, 16, 5, 1], ['p', 'M10.5 17.5h3']],
  'independent-share': [['p', 'M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.4L12 15.5l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z'], ['p', 'M5 21h14']],
  'mayor-lost-barangays': [['p', 'M3 6l5-2 8 2 5-2v14l-5 2-8-2-5 2z'], ['p', 'M8 4v14M16 6v14'], ['p', 'M10 9.5l4 4M14 9.5l-4 4']],
  'mayor-party': [['c', 12, 9, 5], ['c', 12, 9, 2], ['p', 'M9 13.5L7 21l5-2.5 5 2.5-2-7.5']],
  'mayors-won': [['p', 'M3.5 8l4 4L12 5l4.5 7 4-4-2 10h-13z'], ['p', 'M5.5 21h13'], ['dot', 12, 14.5]],
  turnout: [['c', 6, 6.5, 2], ['c', 12, 6.5, 2], ['c', 18, 6.5, 2], ['p', 'M3 15v-2a3 3 0 0 1 6 0v2M9 15v-2a3 3 0 0 1 6 0v2M15 15v-2a3 3 0 0 1 6 0v2'], ['p', 'M3 19h18']],
  'mayor-winner-share': [['p', 'M12 3a9 9 0 1 0 9 9h-9z'], ['p', 'M15 3.5A9 9 0 0 1 20.5 9H15z'], ['p', 'M7 12l2 2 3.5-3.5']],
  registered: [['r', 3, 5, 18, 14, 2], ['c', 8.5, 11, 2], ['p', 'M5.5 16.5a3 3 0 0 1 6 0'], ['p', 'M14 10.5l1.5 1.5 3-3M14 15.5h4']],
  'party-map': [['p', 'M3 7l5-2 8 2 5-2v13l-5 2-8-2-5 2z'], ['p', 'M11 15V8l5 2-5 2']],
  'national-candidate': [['p', 'M6 21V12h12v9'], ['p', 'M4 21h16'], ['p', 'M12 2.5l1.3 2.7 3 .4-2.2 2.1.5 3L12 9.3l-2.6 1.4.5-3-2.2-2.1 3-.4z']],
  // ---------------------------------------------------------------- building lenses
  'b-height': [['r', 4, 10, 4, 10], ['r', 10, 4, 4, 16], ['p', 'M18 4v16M16.5 4h3M16.5 20h3M18 8h1.5M18 12h1.5M18 16h1.5']],
  'b-class': [['r', 3.5, 13, 7, 7, 1], ['c', 17, 16.5, 3.5], ['p', 'M12 3.5l4.5 7.5h-9z']],
  'b-population': [['p', 'M3 11l9-7 9 7'], ['p', 'M5 9.5V20h14V9.5'], ['c', 12, 12, 1.8], ['p', 'M9 19a3 3 0 0 1 6 0']],
  'b-yearBuilt': [['r', 3, 5, 18, 16, 2], ['p', 'M3 10h18M8 3v4M16 3v4'], ['p', 'M9 21v-6.5l3-2 3 2V21']],
  'b-electricity': [['p', 'M3 11l9-7 9 7'], ['p', 'M5 9.5V20h14V9.5'], ['p', 'M13 10l-3 4.5h4l-3 4.5']],
  'b-landValue': [['p', 'M2.5 17l4.5-3h14l-4.5 3z'], ['c', 9, 8, 2.5], ['c', 15, 7, 2.5], ['p', 'M9 7v2M15 6v2']],
  'b-smv': [['p', 'M2.5 17l4.5-3h14l-4.5 3z'], ['r', 7, 5, 10, 7, 1], ['p', 'M10 8.5h4M12 7v3']],
  'b-hazard': [['p', 'M12 3l9.5 16.5h-19z'], ['p', 'M12 9v5'], ['dot', 12, 16.8], ['p', 'M5 22h14']],
  'b-services': [['p', 'M4 21V7l8-4 8 4v14z'], ['p', 'M12 8.5v5M9.5 11h5'], ['p', 'M9 21v-4h6v4']],
  'b-source': [['p', 'M3.5 6c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5-2.7 2.5-6 2.5-6-1.1-6-2.5z'], ['p', 'M3.5 6v10c0 1.4 2.7 2.5 6 2.5M15.5 6v4M3.5 11c0 1.4 2.7 2.5 6 2.5'], ['p', 'M19 12v9M17.5 12h3M17.5 21h3M19 15h1.5M19 18h1.5']],
};

const FALLBACK: El[] = [['c', 12, 12, 8], ['dot', 12, 12]];

export const MEASURE_ICON_IDS: readonly string[] = Object.keys(ICONS);

/** Serialized element data of an icon (for tests). */
export const measureIconPaths = (id: string): string[] => (ICONS[id] ?? FALLBACK).map((e) => e.join(' '));

export const hasMeasureIcon = (id: string) => id in ICONS;

export function MeasureIcon({ id, size = 16, title }: { id: string; size?: number; title?: string }) {
  const els = ICONS[id] ?? FALLBACK;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      className="measure-icon"
    >
      {title && <title>{title}</title>}
      {els.map((e, i) => {
        switch (e[0]) {
          case 'p':
            return <path key={i} d={e[1]} />;
          case 'c':
            return <circle key={i} cx={e[1]} cy={e[2]} r={e[3]} />;
          case 'r':
            return <rect key={i} x={e[1]} y={e[2]} width={e[3]} height={e[4]} rx={e[5] ?? 0.5} />;
          case 'l':
            return <line key={i} x1={e[1]} y1={e[2]} x2={e[3]} y2={e[4]} />;
          case 'dot':
            return <circle key={i} cx={e[1]} cy={e[2]} r={0.9} fill="currentColor" stroke="none" />;
          default:
            return null;
        }
      })}
    </svg>
  );
}

/** An icon as a component taking `size` (fits where a lucide icon is expected, e.g. the palette buttons). */
export type IconComponent = ComponentType<{ size?: number | string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
const COMPONENTS = new Map<string, IconComponent>();
export function measureIconComponent(id: string): IconComponent {
  let c = COMPONENTS.get(id);
  if (!c) {
    const Comp: IconComponent = ({ size = 16 }) => <MeasureIcon id={id} size={Number(size)} />;
    Comp.displayName = `MeasureIcon(${id})`;
    COMPONENTS.set(id, Comp);
    c = Comp;
  }
  return c;
}
