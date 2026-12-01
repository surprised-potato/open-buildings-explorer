/** Where the app is served from (Vite `base`: '/' in dev, the repo path on GitHub Pages). */
export const APP_BASE: string = import.meta.env?.BASE_URL ?? '/';

const REMOTE_DATA = (import.meta.env?.VITE_DATA_BASE as string | undefined)?.trim();

/**
 * Where the generated data (data/<place>/..., data/_region/...) is served from. By default next to the app (APP_BASE);
 * set VITE_DATA_BASE to an absolute URL such as https://<bucket>.r2.dev/ to serve it from object storage
 * (scripts/publish_data.py uploads there). Always ends with a slash. Every data URL starts here.
 */
export const DATA_BASE: string = REMOTE_DATA ? (REMOTE_DATA.endsWith('/') ? REMOTE_DATA : `${REMOTE_DATA}/`) : APP_BASE;

/** Absolute form of DATA_BASE, for pmtiles:// sources and other URLs the browser resolves outside fetch(). */
export function dataOriginAndBase(): string {
  if (REMOTE_DATA) return DATA_BASE;
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:5173';
  return `${origin}${DATA_BASE}`;
}
