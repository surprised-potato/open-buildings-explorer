import { describe, expect, it } from 'vitest';
import { getBuildingLegend } from '../layers/builtins/buildingsLayer';
import { CAT, CAT_ORDER, NEUTRAL, SEQ_BLUE, STATUS, electricityColors, semanticColor, seqSteps, seriesColors } from '../theme/palette';

describe('shared palette', () => {
  it('orders the magnitude ramp for the surface', () => {
    const dark = seqSteps(5, 'dark');
    const light = seqSteps(5, 'light');
    expect(dark[0]).toBe(SEQ_BLUE[5]); // low = dark step on a dark map
    expect(dark[4]).toBe(SEQ_BLUE[0]); // high = brightest
    expect(light[0]).toBe(SEQ_BLUE[1]);
    expect(light[4]).toBe(SEQ_BLUE[6]);
    expect(dark).not.toContain(SEQ_BLUE[6]); // never the step that vanishes into the surface
  });

  it('gives a label the same colour wherever it appears', () => {
    expect(semanticColor('Residential')).toBe(CAT.blue);
    expect(semanticColor('Home–Work')).toBe(semanticColor('Work'));
    expect(semanticColor('Likely electrified')).toBe(STATUS.good);
    expect(semanticColor('Reached by 2-3 m surge')).toBe(semanticColor('Surge 2-3 m'));
    // A filtered-out slice must not shift the others' colours.
    const all = seriesColors(['Residential', 'Commercial', 'Industrial']);
    const some = seriesColors(['Residential', 'Industrial']);
    expect(some).toEqual([all[0], all[2]]);
  });

  it('fills unnamed series from free slots, Other in grey', () => {
    const c = seriesColors(['Residential', 'Alpha', 'Other']);
    expect(c[0]).toBe(CAT.blue);
    expect(c[1]).not.toBe(CAT.blue);
    expect(CAT_ORDER).toContain(c[1]);
    expect(c[2]).toBe(NEUTRAL.other);
  });

  it('uses the same colours in the map legend and the inspector', () => {
    const legend = getBuildingLegend('electricity', 'dark');
    const el = electricityColors('dark');
    expect(legend.find((l) => l.label === 'Likely electrified')?.color).toBe(el[2]);
    expect(legend.find((l) => l.label.startsWith('Unelectrified, remote'))?.color).toBe(el[5]);
    expect(getBuildingLegend('class').find((l) => l.label === 'Residential')?.color).toBe(semanticColor('Residential'));
  });
});
