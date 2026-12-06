import { render } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { MEASURE_ICON_IDS, MeasureIcon, hasMeasureIcon, measureIconPaths } from '../indicators/icons';
import { INDICATORS } from '../indicators/registry';
import { measureOf } from '../indicators/measures';
import { BUILDING_LENSES } from '../indicators/lensViews';

describe('measure icons', () => {
  it('every icon renders, and no two share their drawing', () => {
    const seen = new Map<string, string>();
    for (const id of MEASURE_ICON_IDS) {
      const { container } = render(createElement(MeasureIcon, { id }));
      expect(container.querySelector('svg')!.childElementCount, id).toBeGreaterThan(0);
      const key = measureIconPaths(id).join('|');
      expect(seen.get(key), `${id} looks like ${seen.get(key)}`).toBeUndefined();
      seen.set(key, id);
    }
    expect(new Set(MEASURE_ICON_IDS).size).toBe(MEASURE_ICON_IDS.length);
  });

  it('every static measure and building lens has its own icon', () => {
    for (const ind of INDICATORS) expect(hasMeasureIcon(measureOf(ind.id)!.icon), ind.id).toBe(true);
    for (const b of BUILDING_LENSES) expect(hasMeasureIcon(`b-${b.mode}`), b.mode).toBe(true);
    for (const fam of ['national-candidate', 'mayor-party', 'mayors-won', 'party-map']) expect(hasMeasureIcon(fam)).toBe(true);
  });

  it('an unknown id falls back to a neutral glyph with a title when given', () => {
    const { container } = render(createElement(MeasureIcon, { id: 'nope', title: 'Nothing' }));
    expect(container.querySelector('title')!.textContent).toBe('Nothing');
  });
});
