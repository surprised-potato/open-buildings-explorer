/** Keep at most this many LGUs' tables per loader; each is 1-3 MB, fetched when a building there is clicked. */
export const PLACE_CACHE_LIMIT = 6;

/**
 * Promise cache keyed by LGU (or LGU + variant), oldest first out. Re-using a key moves it to the back, so the
 * LGUs clicked most recently stay loaded.
 */
export function cachedByPlace<T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (p) {
    cache.delete(key);
  } else {
    p = make();
  }
  cache.set(key, p);
  while (cache.size > PLACE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
  }
  return p;
}
