/**
 * SVG builders for the lane-detail drawing (TM:PE-style): lane strips used as line patterns, painted lane
 * arrows, junction restriction / priority signs, signal heads and small patterns. Every function returns an
 * SVG string; sprites.ts turns them into map images (pixel ratio 2). Pure, so they can be snapshot-tested.
 */

export type ArtTheme = 'light' | 'dark';

/** Pixels per lane across a lane strip (the strip is stretched to the real road width on the map). */
export const LANE_PX = 32;
/** Lane width the strip assumes, metres (only sets the dash period's aspect ratio). */
export const STRIP_LANE_M = 3.2;
/** Lane line: 3 m painted, 6 m gap. */
export const DASH_M = 3;
export const GAP_M = 6;

/**
 * Whether the top row of a line-pattern image lies on the left of the line's direction in MapLibre.
 * The strip puts the opposing lanes at the top when this is true.
 */
export const PATTERN_TOP_IS_LEFT = true;

export const ASPHALT: Record<ArtTheme, string> = { light: '#6b7280', dark: '#3b4350' };
/** Bridge deck concrete (the kerbs showing either side of the lanes) and its railing. */
export const DECK: Record<ArtTheme, string> = { light: '#d4d7dc', dark: '#a3a9b3' };
export const RAIL: Record<ArtTheme, string> = { light: '#f1f5f9', dark: '#d7dce3' };
const LINE_WHITE = '#f8fafc';
const LINE_YELLOW = '#facc15';

const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

/**
 * Cross-section tile of a carriageway: `bwd` opposing lanes, a yellow centre line, `fwd` lanes in the line's
 * direction, white edge lines and dashed white lines between lanes of one direction. Repeats along the road.
 */
export function laneStrip(fwd: number, bwd: number, theme: ArtTheme): { svg: string; width: number; height: number } {
  const n = Math.max(1, fwd + bwd);
  const h = n * LANE_PX;
  const w = Math.round(((DASH_M + GAP_M) / STRIP_LANE_M) * LANE_PX);
  const dash = Math.round((DASH_M / (DASH_M + GAP_M)) * w);
  // rows from the top: opposing lanes first when the top is the left side
  const topLanes = PATTERN_TOP_IS_LEFT ? bwd : fwd;
  const parts = [`<rect width="${w}" height="${h}" fill="${ASPHALT[theme]}"/>`];
  parts.push(`<rect x="0" y="1" width="${w}" height="2" fill="${LINE_WHITE}" opacity="0.9"/>`);
  parts.push(`<rect x="0" y="${h - 3}" width="${w}" height="2" fill="${LINE_WHITE}" opacity="0.9"/>`);
  for (let k = 1; k < n; k += 1) {
    const y = k * LANE_PX;
    if (k === topLanes && fwd > 0 && bwd > 0) {
      parts.push(`<rect x="0" y="${y - 2}" width="${w}" height="4" fill="${LINE_YELLOW}"/>`);
    } else {
      parts.push(`<rect x="0" y="${y - 1}" width="${dash}" height="2" fill="${LINE_WHITE}"/>`);
    }
  }
  return { svg: svg(w, h, parts.join('')), width: w, height: h };
}

// ------------------------------------------------------------------ painted lane arrows

/** Turn bits of an arrow glyph. */
export const ARROW_STRAIGHT = 1;
export const ARROW_RIGHT = 2;
export const ARROW_LEFT = 4;
export const ARROW_U = 8;
/** Arrow image size (pixel ratio 2): 2.8 m x 6 m painted. */
export const ARROW_W = 56;
export const ARROW_H = 120;
/** Image pixels (at icon-size 1, pixel ratio 2) per metre of painted arrow. */
export const ARROW_PX_PER_M = 10;

/** A painted arrow pointing up (the direction of travel) with the turns in `mask`. */
export function laneArrow(mask: number): string {
  const s = `stroke="${LINE_WHITE}" stroke-width="7" fill="none" stroke-linejoin="round"`;
  const f = `fill="${LINE_WHITE}"`;
  const p: string[] = [`<path d="M28 118 L28 70" ${s}/>`];
  if (mask & ARROW_STRAIGHT) p.push(`<path d="M28 72 L28 20" ${s}/>`, `<polygon points="28,3 16,23 40,23" ${f}/>`);
  if (mask & ARROW_RIGHT) p.push(`<path d="M28 74 Q28 46 42 46" ${s}/>`, `<polygon points="55,46 41,35 41,57" ${f}/>`);
  if (mask & ARROW_LEFT) p.push(`<path d="M28 74 Q28 46 14 46" ${s}/>`, `<polygon points="1,46 15,35 15,57" ${f}/>`);
  if (mask & ARROW_U) p.push(`<path d="M28 74 L28 44 Q28 30 17 30 Q7 30 7 44 L7 70" ${s}/>`, `<polygon points="7,84 -1,68 15,68" ${f}/>`);
  return svg(ARROW_W, ARROW_H, `<g opacity="0.92">${p.join('')}</g>`);
}

// ------------------------------------------------------------------ signs

export const SIGN_PX = 96;
const GREEN_RING = '#4cc52f';
const RED_RING = '#d32020';
const GREY_RING = '#9ca3af';

export type SignState = 'on' | 'off' | 'na';

/** Black pictograms on a 96 px sign face. */
const PICTO: Record<string, string> = {
  left: '<path d="M58 72 L58 46 Q58 36 48 36 L34 36" stroke="#111" stroke-width="9" fill="none"/><polygon points="22,36 38,24 38,48" fill="#111"/>',
  right: '<path d="M38 72 L38 46 Q38 36 48 36 L62 36" stroke="#111" stroke-width="9" fill="none"/><polygon points="74,36 58,24 58,48" fill="#111"/>',
  straight: '<path d="M48 76 L48 34" stroke="#111" stroke-width="9" fill="none"/><polygon points="48,20 35,38 61,38" fill="#111"/>',
  u: '<path d="M58 76 L58 40 Q58 26 46 26 Q34 26 34 40 L34 54" stroke="#111" stroke-width="9" fill="none"/><polygon points="34,68 22,50 46,50" fill="#111"/>',
  lanechange:
    '<path d="M36 78 L36 62 L60 38 L60 30" stroke="#111" stroke-width="7" fill="none"/><path d="M60 78 L60 62 L36 38 L36 30" stroke="#111" stroke-width="7" fill="none"/><polygon points="36,18 26,32 46,32" fill="#111"/><polygon points="60,18 50,32 70,32" fill="#111"/>',
  blocked:
    '<rect x="30" y="56" width="22" height="16" rx="3" fill="#111"/><rect x="42" y="64" width="22" height="16" rx="3" fill="#111"/><path d="M48 24 L48 48" stroke="#111" stroke-width="5"/><polygon points="48,54 41,44 55,44" fill="#111"/><rect x="40" y="18" width="16" height="10" rx="2" fill="#111"/>',
  redturn:
    '<circle cx="34" cy="36" r="9" fill="#d32020"/><path d="M44 76 L44 52 Q44 42 54 42 L62 42" stroke="#111" stroke-width="8" fill="none"/><polygon points="74,42 60,31 60,53" fill="#111"/>',
  signal:
    '<rect x="36" y="16" width="24" height="64" rx="6" fill="#111"/><circle cx="48" cy="30" r="7" fill="#ef4444"/><circle cx="48" cy="48" r="7" fill="#f59e0b"/><circle cx="48" cy="66" r="7" fill="#22c55e"/>',
};

/** A round TM:PE-style restriction sign: green ring = allowed, red ring with a bar = banned, grey = not modelled. */
export function roundSign(picto: string, state: SignState): string {
  const ring = state === 'on' ? GREEN_RING : state === 'off' ? RED_RING : GREY_RING;
  const bar = state === 'off' ? `<line x1="22" y1="22" x2="74" y2="74" stroke="${RED_RING}" stroke-width="9"/>` : '';
  const op = state === 'na' ? ' opacity="0.55"' : '';
  return svg(
    SIGN_PX,
    SIGN_PX,
    `<g${op}><circle cx="48" cy="48" r="45" fill="#ffffff" stroke="#1f2937" stroke-opacity="0.35" stroke-width="2"/><circle cx="48" cy="48" r="38" fill="#ffffff" stroke="${ring}" stroke-width="10"/>${PICTO[picto] ?? ''}${bar}</g>`
  );
}

/** Blue square pedestrian-crossing sign; greyed with a red bar when crossing is not allowed. */
export function crossingSign(state: SignState): string {
  const off = state !== 'on';
  const body =
    `<rect x="6" y="6" width="84" height="84" rx="6" fill="${off ? '#64748b' : '#1d3f9e'}" stroke="#ffffff" stroke-width="4"/>` +
    '<polygon points="48,16 82,78 14,78" fill="#ffffff"/>' +
    '<circle cx="50" cy="38" r="5" fill="#111"/><path d="M49 45 L45 60 L52 66 L50 76 M45 60 L38 72 M48 50 L58 56 M48 50 L40 56" stroke="#111" stroke-width="4" fill="none"/>' +
    '<rect x="24" y="72" width="6" height="4" fill="#111"/><rect x="36" y="72" width="6" height="4" fill="#111"/><rect x="54" y="72" width="6" height="4" fill="#111"/><rect x="66" y="72" width="6" height="4" fill="#111"/>';
  const bar = off ? `<line x1="10" y1="86" x2="86" y2="10" stroke="${RED_RING}" stroke-width="9"/>` : '';
  return svg(SIGN_PX, SIGN_PX, `<g${state === 'na' ? ' opacity="0.55"' : ''}>${body}${bar}</g>`);
}

/** Control signs: stop octagon, all-way stop, give-way triangle, priority-road diamond, signal, no control. */
export function controlSign(kind: 'stop' | 'allway' | 'yield' | 'priority' | 'signal' | 'free'): string {
  if (kind === 'stop' || kind === 'allway') {
    const pts = Array.from({ length: 8 }, (_, i) => {
      const a = ((i + 0.5) * Math.PI) / 4;
      return `${(48 + 44 * Math.cos(a)).toFixed(1)},${(48 + 44 * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
    const sub = kind === 'allway' ? '<text x="48" y="72" font-family="Arial, sans-serif" font-size="13" font-weight="700" fill="#fff" text-anchor="middle">ALL WAY</text>' : '';
    return svg(
      SIGN_PX,
      SIGN_PX,
      `<polygon points="${pts}" fill="#c81e1e" stroke="#ffffff" stroke-width="5"/><text x="48" y="${kind === 'allway' ? 54 : 58}" font-family="Arial, sans-serif" font-size="25" font-weight="800" fill="#fff" text-anchor="middle">STOP</text>${sub}`
    );
  }
  if (kind === 'yield') {
    return svg(SIGN_PX, SIGN_PX, '<polygon points="4,10 92,10 48,88" fill="#ffffff" stroke="#c81e1e" stroke-width="10" stroke-linejoin="round"/>');
  }
  if (kind === 'priority') {
    return svg(SIGN_PX, SIGN_PX, '<polygon points="48,3 93,48 48,93 3,48" fill="#ffffff" stroke="#1f2937" stroke-width="3"/><polygon points="48,18 78,48 48,78 18,48" fill="#facc15"/>');
  }
  if (kind === 'signal') return roundSign('signal', 'on').replace(GREEN_RING, '#1f2937');
  return svg(
    SIGN_PX,
    SIGN_PX,
    '<polygon points="48,6 92,86 4,86" fill="#ffffff" stroke="#c81e1e" stroke-width="8" stroke-linejoin="round"/><path d="M34 46 L62 74 M62 46 L34 74" stroke="#111" stroke-width="8"/>'
  );
}

// ------------------------------------------------------------------ signal heads and panel

export type Aspect = 'red' | 'amber' | 'green';
export const HEAD_W = 40;
export const HEAD_H = 104;

const lamp = (cy: number, color: string, lit: boolean, arrow: string | null) => {
  if (!lit) return `<circle cx="20" cy="${cy}" r="11" fill="${color}" opacity="0.18"/>`;
  const glow = `<circle cx="20" cy="${cy}" r="15" fill="${color}" opacity="0.35"/>`;
  if (!arrow) return `${glow}<circle cx="20" cy="${cy}" r="11" fill="${color}"/>`;
  return `${glow}<circle cx="20" cy="${cy}" r="11" fill="#0b1220"/><g transform="translate(${20 - 11},${cy - 11}) scale(0.229)" fill="${color}">${arrow}</g>`;
};

/** 96 px arrow glyphs for arrow lamps (filled). */
const LAMP_ARROW: Record<string, string> = {
  left: '<polygon points="8,48 40,20 40,38 88,38 88,58 40,58 40,76"/>',
  straight: '<polygon points="48,6 76,40 58,40 58,90 38,90 38,40 20,40"/>',
  right: '<polygon points="88,48 56,20 56,38 8,38 8,58 56,58 56,76"/>',
};

/** A vehicle signal head: three lamps, the `aspect` one lit; `arrow` makes the lit lamp an arrow (split mode). */
export function signalHead(aspect: Aspect, arrow: 'left' | 'straight' | 'right' | null = null): string {
  const a = arrow ? LAMP_ARROW[arrow] : null;
  return svg(
    HEAD_W,
    HEAD_H,
    `<rect x="2" y="2" width="36" height="100" rx="8" fill="#0b1220" stroke="#475569" stroke-width="2"/>` +
      lamp(22, '#ef4444', aspect === 'red', a) +
      lamp(52, '#f59e0b', aspect === 'amber', a) +
      lamp(82, '#22c55e', aspect === 'green', a)
  );
}

/** Dark box behind the counter text, and the "change mode" button (TM:PE manual traffic lights). */
export function panelBox(label: string | null): string {
  const text = label
    ? label
        .split('\n')
        .map((l, i, all) => `<text x="40" y="${29 + (i - (all.length - 1) / 2) * 17}" font-family="Arial, sans-serif" font-size="15" font-weight="700" fill="#e2e8f0" text-anchor="middle">${l}</text>`)
        .join('')
    : '';
  return svg(80, 48, `<rect x="2" y="2" width="76" height="44" rx="6" fill="#0b1220" fill-opacity="0.92" stroke="#475569" stroke-width="2"/>${text}`);
}

// ------------------------------------------------------------------ patterns and markers

/** Give-way "shark teeth": white triangles pointing at the approaching traffic (line pattern, across the lanes). */
export function sharkTeeth(): string {
  return svg(24, 24, '<polygon points="2,22 22,22 12,2" fill="#f8fafc"/>');
}

/** Zebra crossing stripes (line pattern drawn across the road). */
export function zebra(): string {
  return svg(20, 40, '<rect x="0" y="0" width="10" height="40" fill="#f8fafc" opacity="0.92"/>');
}

/** Orange box-junction grid for the selected junction (fill pattern). */
export function boxGrid(): string {
  return svg(
    32,
    32,
    '<path d="M0 0 L32 32 M32 0 L0 32 M-16 16 L16 48 M16 -16 L48 16 M16 48 L48 16 M-16 16 L16 -16" stroke="#f97316" stroke-width="2" opacity="0.85"/>'
  );
}

/** Arrowhead for reachability lines and lane connections, pointing up. */
export function arrowHead(color: string): string {
  return svg(32, 32, `<polygon points="16,2 30,28 16,22 2,28" fill="${color}" stroke="#0b1220" stroke-width="1.5" stroke-opacity="0.6"/>`);
}

/** Yellow numbered box marking a followed vehicle's position at a sampled time. */
export function traceBox(): string {
  return svg(44, 28, '<rect x="2" y="2" width="40" height="24" rx="4" fill="#facc15" stroke="#0b1220" stroke-width="2.5"/>');
}
