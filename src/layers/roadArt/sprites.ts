/**
 * Turns the SVG builders into MapLibre images. Every image the lane-detail layers can ask for is listed by
 * `spriteCatalog`, decoded once per theme and added with pixel ratio 2 before the layers are created.
 */
import type maplibregl from 'maplibre-gl';
import {
  arrowHead,
  boxGrid,
  controlSign,
  crossingSign,
  laneArrow,
  laneStrip,
  panelBox,
  roundSign,
  sharkTeeth,
  signalHead,
  traceBox,
  zebra,
  type ArtTheme,
  type Aspect,
} from './svg';

export const MAX_STRIP_LANES = 6;

export const stripId = (fwd: number, bwd: number, theme: ArtTheme) => `la-lanes-${fwd}-${bwd}-${theme[0]}`;
export const arrowId = (mask: number) => `la-arrow-${mask}`;
export const turnSignId = (turn: string, state: 'on' | 'off' | 'na') => `la-sign-${turn}-${state}`;
export const controlSignId = (kind: string) => `la-ctl-${kind}`;
export const headId = (aspect: Aspect, arrow: string | null) => `la-head-${arrow ?? 'all'}-${aspect}`;

/** Every image id and its SVG for one theme. */
export function spriteCatalog(theme: ArtTheme): Array<{ id: string; svg: string }> {
  const out: Array<{ id: string; svg: string }> = [];
  for (let f = 0; f <= MAX_STRIP_LANES; f += 1)
    for (let b = 0; b <= MAX_STRIP_LANES; b += 1) if (f + b > 0) out.push({ id: stripId(f, b, theme), svg: laneStrip(f, b, theme).svg });
  for (let m = 1; m < 16; m += 1) out.push({ id: arrowId(m), svg: laneArrow(m) });
  for (const t of ['left', 'right', 'straight', 'u', 'lanechange', 'blocked', 'redturn'])
    for (const s of ['on', 'off', 'na'] as const) out.push({ id: turnSignId(t, s), svg: roundSign(t, s) });
  for (const s of ['on', 'off', 'na'] as const) out.push({ id: turnSignId('crossing', s), svg: crossingSign(s) });
  for (const k of ['stop', 'allway', 'yield', 'priority', 'signal', 'free'] as const) out.push({ id: controlSignId(k), svg: controlSign(k) });
  for (const a of ['red', 'amber', 'green'] as const)
    for (const arrow of [null, 'left', 'straight', 'right'] as const) out.push({ id: headId(a, arrow), svg: signalHead(a, arrow) });
  out.push({ id: 'la-box', svg: panelBox(null) });
  out.push({ id: 'la-mode', svg: panelBox('CHANGE\nMODE') });
  out.push({ id: 'la-teeth', svg: sharkTeeth() });
  out.push({ id: 'la-zebra', svg: zebra() });
  out.push({ id: 'la-boxgrid', svg: boxGrid() });
  out.push({ id: 'la-head-green', svg: arrowHead('#7fe050') });
  out.push({ id: 'la-head-red', svg: arrowHead('#c0262d') });
  out.push({ id: 'la-head-black', svg: arrowHead('#111827') });
  out.push({ id: 'la-trace', svg: traceBox() });
  return out;
}

function decode(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('lane-detail sprite failed to decode'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

const decoded = new Map<string, Promise<HTMLImageElement>>();

/** Add every lane-detail image for `theme` to the map (images already present are kept). */
export async function ensureSprites(map: maplibregl.Map, theme: ArtTheme): Promise<void> {
  const todo = spriteCatalog(theme).filter((s) => !map.hasImage(s.id));
  const imgs = await Promise.all(
    todo.map((s) => {
      const key = `${s.id}|${s.svg.length}`;
      if (!decoded.has(key)) decoded.set(key, decode(s.svg));
      return decoded.get(key)!.then((img) => ({ id: s.id, img }));
    })
  );
  for (const { id, img } of imgs) if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: 2 });
}
