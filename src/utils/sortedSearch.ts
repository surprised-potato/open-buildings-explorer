/** Binary searches over monotone arrays used by the mobility simulation's samplers. */

/** First index whose cumulative weight is >= u (u in [0, cdf[last]]). */
export function binarySearchCdf(cdf: Float64Array, u: number): number {
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cdf[mid] < u) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Segment index within [start, end) of a polyline's cumulative length fractions that contains u. */
export function binarySearchCumFrac(
  ptCumFrac: Float32Array,
  start: number,
  end: number,
  u: number
): number {
  const count = end - start;
  if (count <= 2) return start;
  if (count <= 8) {
    for (let i = start; i < end - 2; i += 1) {
      if (u <= ptCumFrac[i + 1]) return i;
    }
    return end - 2;
  }
  let lo = start;
  let hi = end - 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ptCumFrac[mid + 1] < u) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}
