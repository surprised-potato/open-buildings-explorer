import { describe, expect, it } from 'vitest';
import { bridgeProfile, chainLines, lanePaint } from '../utils/bridgeProfile';

const LON0 = 122.85;
const LAT0 = 10.27;
const KX = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
/** A point `x` metres east of the start. */
const east = (x: number): [number, number] => [LON0 + x / KX, LAT0];

/** A river valley: banks at 10 m and 4 m, dropping to 0 m between 20 m and 80 m along a 100 m span. */
const valley = (lon: number) => {
  const x = (lon - LON0) * KX;
  if (x <= 10) return 10;
  if (x >= 90) return 4;
  return x > 20 && x < 80 ? 0 : x < 50 ? 10 - (x - 10) : 4 - (90 - x) * 0.4;
};

describe('bridge decks over terrain', () => {
  it('runs straight from bank to bank, with the ends on the ground', () => {
    const p = bridgeProfile([east(0), east(100)], 10, (lon) => valley(lon))!;
    expect(p.lengthM).toBeCloseTo(100, 0);
    expect(p.path[0][2]).toBe(10);
    expect(p.path[p.path.length - 1][2]).toBe(4);
    const mid = p.path.find((q) => Math.abs((q[0] - LON0) * KX - 50) < 3)!;
    expect(mid[2]).toBeCloseTo(7, 0); // halfway between 10 and 4
  });

  it('keeps clear of ground that rises between the abutments', () => {
    const hump = (lon: number) => (Math.abs((lon - LON0) * KX - 50) < 10 ? 12 : 0);
    const p = bridgeProfile([east(0), east(100)], 8, hump, { clearanceM: 1.5 })!;
    const top = p.path.find((q) => Math.abs((q[0] - LON0) * KX - 50) < 3)!;
    expect(top[2]).toBeGreaterThanOrEqual(13.5);
  });

  it('stands piers only where the deck is high above the ground, from the ground up to the deck', () => {
    const p = bridgeProfile([east(0), east(100)], 10, (lon) => valley(lon), { pierSpacingM: 25, pierMinM: 2 })!;
    expect(p.piers.length).toBe(3); // at 25, 50 and 75 m, over the valley floor
    for (const pier of p.piers) {
      expect(pier.position[2]).toBe(0);
      expect(pier.height).toBeGreaterThan(2);
    }
    const flat = bridgeProfile([east(0), east(100)], 10, () => 5)!;
    expect(flat.piers).toEqual([]);
  });

  it('puts the railings either side of the deck, a metre up', () => {
    const p = bridgeProfile([east(0), east(40)], 10, () => 0)!;
    const [a, b] = p.rails;
    const dy = (a[2][1] - b[2][1]) * 110_540;
    expect(Math.abs(dy)).toBeCloseTo(10, 1);
    expect(a[2][2]).toBe(1 + p.path[2][2]);
  });

  it('chains the pieces of a bridge into one span, whichever way they run', () => {
    const chains = chainLines([[east(40), east(60)], [east(0), east(20)], [east(40), east(20)]]);
    expect(chains).toHaveLength(1);
    expect(chains[0]).toHaveLength(4);
    expect(chainLines([[east(0), east(10)], [east(50), east(60)]])).toHaveLength(2);
  });

  describe('lane paint', () => {
    // a 100 m span heading east: right of travel is south, so offsets show as latitude
    const deck = bridgeProfile([east(0), east(100)], 14, () => 3)!;
    const offsetM = (line: [number, number, number][]) => (line[0][1] - LAT0) * -110_540; // + = right (south)

    it('puts a yellow centre line between the directions and white edge lines at the kerbs, on top of the deck', () => {
      const p = lanePaint(deck, { carriagewayM: 12, fwd: 2, bwd: 2 });
      expect(p.centre).toHaveLength(1);
      expect(offsetM(p.centre[0])).toBeCloseTo(0, 1);
      expect(p.edges.map(offsetM).sort((a, b) => a - b).map((v) => Math.round(v * 100) / 100)).toEqual([-5.75, 5.75]);
      expect(p.centre[0][0][2]).toBeGreaterThan(3);
      // one dashed line in each direction (between its two lanes), 3 m dashes every 8 m
      const lines = new Set(p.dashes.map((d) => Math.round(offsetM(d))));
      expect([...lines].sort((a, b) => a - b)).toEqual([-3, 3]);
      expect(p.dashes.length).toBe(2 * 13);
      const dash = p.dashes[0];
      expect(Math.abs(dash[dash.length - 1][0] - dash[0][0]) * KX).toBeCloseTo(3, 1);
    });

    it('moves the centre line with uneven lanes, and drops it on a one-way bridge', () => {
      const uneven = lanePaint(deck, { carriagewayM: 9, fwd: 2, bwd: 1 });
      // one lane against the line on the left (3 m), two along it on the right
      expect(offsetM(uneven.centre[0])).toBeCloseTo(-1.5, 1);
      const oneWay = lanePaint(deck, { carriagewayM: 9, fwd: 3, bwd: 0 });
      expect(oneWay.centre).toEqual([]);
      expect(new Set(oneWay.dashes.map((d) => Math.round(offsetM(d) * 10) / 10)).size).toBe(2);
      const single = lanePaint(deck, { carriagewayM: 4, fwd: 1, bwd: 0 });
      expect(single.centre).toEqual([]);
      expect(single.dashes).toEqual([]);
    });
  });
});
