/** Four-state traffic light sprite atlas (red / amber / green / off) for the deck.gl signal head IconLayer. */

export const TRAFFIC_LIGHT_SPRITE_SVG = (() => {
  const lamp = (cx: number, cy: number, color: string, lit: boolean, glowId: string) =>
    lit
      ? `<circle cx="${cx}" cy="${cy}" r="11" fill="url(#${glowId})" opacity="0.85"/><circle cx="${cx}" cy="${cy}" r="6.8" fill="${color}" stroke="#ffffff" stroke-opacity="0.65" stroke-width="1"/>`
      : `<circle cx="${cx}" cy="${cy}" r="6.2" fill="${color}" opacity="0.22"/>`;

  const housing = (xOff: number, active: 'red' | 'amber' | 'green' | 'off') => {
    const cx = xOff + 32;
    return [
      `<rect x="${cx - 2.2}" y="74" width="4.4" height="18" rx="1.5" fill="#475569" stroke="#0f172a" stroke-width="1"/>`,
      `<rect x="${cx - 13}" y="8" width="26" height="68" rx="7" fill="#0f172a" stroke="#64748b" stroke-width="2"/>`,
      lamp(cx, 23, '#ef4444', active === 'red', 'glowR'),
      lamp(cx, 42, '#f59e0b', active === 'amber', 'glowA'),
      lamp(cx, 61, '#10b981', active === 'green', 'glowG'),
    ].join('');
  };

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="96" viewBox="0 0 256 96">
    <defs>
      <radialGradient id="glowR"><stop offset="0%" stop-color="#ff6b6b" stop-opacity="1"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>
      <radialGradient id="glowA"><stop offset="0%" stop-color="#fde047" stop-opacity="1"/><stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/></radialGradient>
      <radialGradient id="glowG"><stop offset="0%" stop-color="#6ee7b7" stop-opacity="1"/><stop offset="100%" stop-color="#10b981" stop-opacity="0"/></radialGradient>
    </defs>
    ${housing(0, 'red')}
    ${housing(64, 'amber')}
    ${housing(128, 'green')}
    ${housing(192, 'off')}
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
})();

export const TRAFFIC_LIGHT_ICON_MAPPING = {
  red: { x: 0, y: 0, width: 64, height: 96, anchorY: 92 },
  amber: { x: 64, y: 0, width: 64, height: 96, anchorY: 92 },
  green: { x: 128, y: 0, width: 64, height: 96, anchorY: 92 },
  off: { x: 192, y: 0, width: 64, height: 96, anchorY: 92 },
};
