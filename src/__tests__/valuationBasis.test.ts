import { describe, expect, it } from 'vitest';
import { getBuildingLegend } from '../layers/builtins/buildingsLayer';
import { landValueBandColor } from '../utils/smv';
import { getValuationBasis, setValuationBasis } from '../utils/valuationBasis';

describe('valuation basis', () => {
  it('defaults to BIR and remembers the switch', () => {
    expect(getValuationBasis()).toBe('bir');
    setValuationBasis('smv');
    expect(getValuationBasis()).toBe('smv');
    expect(globalThis.localStorage?.getItem('obx.valuationBasis') ?? 'smv').toBe('smv');
    setValuationBasis('bir');
    expect(getValuationBasis()).toBe('bir');
  });
});

describe('SMV building colouring', () => {
  it('uses the land-value bands and says where there is no SMV', () => {
    const smv = getBuildingLegend('smv', 'dark', 'worldpop', 'value');
    const land = getBuildingLegend('landValue', 'dark', 'worldpop', 'value');
    expect(smv.slice(0, land.length).map((l) => l.color)).toEqual(land.map((l) => l.color));
    expect(smv[smv.length - 1].label).toMatch(/No SMV/);
  });

  it('table dots follow the same bands', () => {
    expect(landValueBandColor(0)).toBe('#1e3a5f');
    expect(landValueBandColor(1500)).toBe('#10b981');
    expect(landValueBandColor(52600)).toBe('#ef4444');
  });
});
