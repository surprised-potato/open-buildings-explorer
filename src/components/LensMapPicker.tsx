/**
 * Picker for the lens map layer (palette popup): a lens, one of its indicators, and the level to draw it at
 * (barangays, LGUs, districts or utility areas, never below the indicator's native unit; see src/indicators/lensMap.ts).
 */
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { LENSES, type Level, type LensId } from '../indicators/registry';
import { LENS_MAP_LEVEL_LABELS, ensureLensMapProvince, mapIndicators, useLensMapProvince, lensMapChoice, lensMapLevel, lensMapLevels, parseLensMapChoice } from '../indicators/lensMap';

/** Turn the lens map on with an indicator; the older barangay choropleth would paint under it, so it goes off. */
export function useShowLensMap() {
  const { setLensMapIndicator, toggleLayer, barangayChoropleth, setBarangayChoropleth } = useTwinStore();
  return (id: string, level?: Level) => {
    setLensMapIndicator(lensMapChoice(id, level));
    if (barangayChoropleth !== 'off') setBarangayChoropleth('off');
    toggleLayer('lens-map', true);
  };
}

export function LensMapPicker() {
  const { lensMapIndicator, layerState, toggleLayer } = useTwinStore();
  const show = useShowLensMap();
  const on = Boolean(layerState['lens-map']?.visible);
  const { indicator: current, level: currentLevel } = parseLensMapChoice(lensMapIndicator);
  const [lens, setLens] = useState<LensId>(current.lens);
  // Candidate and party indicators are named from the results, so they appear once the province has loaded.
  const loaded = useLensMapProvince();
  const items = mapIndicators().filter((i) => i.lens === lens);
  useEffect(() => {
    if (!loaded && (lens === 'elections' || lens === 'national-vote')) void ensureLensMapProvince().catch(() => undefined);
  }, [lens, loaded]);

  return (
    <div className="lens-map-picker">
      <div className="lens-map-picker-head">
        <select className="text-input" aria-label="Lens" value={lens} onChange={(e) => setLens(e.target.value as LensId)}>
          {LENSES.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`btn btn-icon ${!on ? 'active' : ''}`}
          aria-label="Lens map off"
          aria-pressed={!on}
          title="Hide the lens map"
          onClick={() => toggleLayer('lens-map', false)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="lens-map-picker-list" role="group" aria-label="Indicators">
        {!items.length && <p className="insp-chart-note">Loading every LGU…</p>}
        {items.map((i) => {
          const active = on && i.id === current.id;
          return (
            <button
              key={i.id}
              type="button"
              className={`lens-map-item ${active ? 'active' : ''}`}
              aria-pressed={active}
              onClick={() => show(i.id)}
              title={[i.source, i.note].filter(Boolean).join('\n')}
            >
              <span>{i.label}</span>
              <span className="lens-map-item-level">{(active ? LENS_MAP_LEVEL_LABELS[currentLevel] : LENS_MAP_LEVEL_LABELS[lensMapLevel(i)]).toLowerCase()}</span>
            </button>
          );
        })}
      </div>
      {on && current.lens === lens && lensMapLevels(current).length > 1 && (
        <div className="lens-map-levels" role="radiogroup" aria-label="Draw at">
          {lensMapLevels(current).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={l === currentLevel}
              className={`lens-chip ${l === currentLevel ? 'active' : ''}`}
              onClick={() => show(current.id, l)}
            >
              {LENS_MAP_LEVEL_LABELS[l]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
