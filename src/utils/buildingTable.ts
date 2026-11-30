/**
 * Shared plumbing for the per-building binary tables (building_population.bin, building_socio.bin, …).
 *
 * Every table has the same shape: a 16-byte header, then `n` 16-byte GERS UUIDs sorted bytewise, then
 * one or more value columns. A `<name>.json` sidecar holds the metadata. These helpers cover the parts
 * that were previously copy-pasted into each loader: UUID <-> bytes, the sorted-id binary search, and
 * fetching the bin + json pair once per LGU.
 */

import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';

/** 16 raw bytes of a GERS UUID, or null when it is not a 32-hex-digit id. */
export function uuidBytes(id: string): Uint8Array | null {
  const hex = id.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return null;
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" for entry i of a sorted id column (the building tiles' feature id). */
export function uuidAt(ids: Uint8Array, i: number): string {
  let hex = '';
  const o = i * 16;
  for (let k = 0; k < 16; k += 1) hex += ids[o + k].toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Index of `key` (16 bytes) in a column of `n` sorted 16-byte ids, or -1. */
export function findUuidBytes(ids: Uint8Array, n: number, key: Uint8Array): number {
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const o = mid * 16;
    let cmp = 0;
    for (let i = 0; i < 16 && cmp === 0; i += 1) cmp = ids[o + i] - key[i];
    if (cmp === 0) return mid;
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Index of a GERS id in a column of `n` sorted 16-byte ids, or -1 (also for malformed ids). */
export function findUuid(ids: Uint8Array, n: number, gersId: string): number {
  const key = uuidBytes(gersId);
  return key ? findUuidBytes(ids, n, key) : -1;
}

/** The common table header: magic in word 0, row count in word 2. Throws on a magic mismatch. */
export function readTableHeader(buf: ArrayBuffer, magic: number, fileName: string): number {
  const head = new Uint32Array(buf, 0, 4);
  if (head[0] !== magic) throw new Error(`Bad ${fileName} magic`);
  return head[2];
}

/**
 * Loader factory for a bin + json table pair under the LGU's data folder. The returned function fetches
 * once per (variant, LGU) — LRU-capped by cachedByPlace — and resolves null when either file is absent
 * or fails to parse.
 */
export function makeTableLoader<M, T>(
  binFile: string,
  jsonFile: string,
  parse: (buf: ArrayBuffer, meta: M) => T
): (base: string, slug?: string) => Promise<T | null> {
  const cache = new Map<string, Promise<T | null>>();
  return (base: string, slug: string = PLACE_SLUG) =>
    cachedByPlace(cache, `${binFile}:${slug}`, async () => {
      try {
        const [b, j] = await Promise.all([
          fetch(`${base}${placeFile(binFile, slug)}`),
          fetch(`${base}${placeFile(jsonFile, slug)}`),
        ]);
        if (!b.ok || !j.ok) return null;
        return parse(await b.arrayBuffer(), (await j.json()) as M);
      } catch {
        return null;
      }
    });
}
