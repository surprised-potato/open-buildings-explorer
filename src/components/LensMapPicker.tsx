/**
 * Picker for the lens map layer (palette popup): a lens, one of its indicators, and the level to draw it at
 * (barangays, LGUs, districts or utility areas, never below the indicator's native unit; see src/indicators/lensMap.ts).
 */
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { LENSES, type Level, type LensId } from '../indicators/registry';
import {
  DEFAULT_PARTY_CHOICE,
  LENS_MAP_LEVEL_LABELS,
  ensureLensMapProvince,
  isElectionChoice,
  mapIndicators,
  useLensMapProvince,
  lensMapChoice,
  lensMapLevel,
  lensMapLevels,
  parseLensMapChoice,
  parsePartyChoice,
  partyChoice,
  type PartyMode,
} from '../indicators/lensMap';
import { PARTY_MAP_RACES, raceYears, type RaceId } from '../reports/elections';
import { partyRaceLabel } from '../layers/builtins/lensMapLayer';
import { useElections } from './inspector/ElectionPanels';

/** Barangay borders hidden by the election lock, to be shown again when it ends. */
let hidBarangays = false;

/**
 * Election results are counted per LGU, so while the lens map shows them the map is locked to LGUs: barangay borders go
 * off (a click anywhere in an LGU then opens the LGU inspector) and the LGU limit comes on. Leaving restores the borders.
 */
export function useElectionLock() {
  const { toggleLayer, layerState } = useTwinStore();
  return (election: boolean) => {
    if (election) {
      if (layerState['boundaries']?.visible) {
        toggleLayer('boundaries', false);
        hidBarangays = true;
      }
      if (!layerState['lgu-boundary']?.visible) toggleLayer('lgu-boundary', true);
    } else if (hidBarangays) {
      hidBarangays = false;
      toggleLayer('boundaries', true);
    }
  };
}

/** Turn the lens map on with an indicator (or a "party:year:race" choice); the older barangay choropleth would paint
 *  under it, so it goes off. */
export function useShowLensMap() {
  const { setLensMapIndicator, toggleLayer, barangayChoropleth, setBarangayChoropleth } = useTwinStore();
  const lock = useElectionLock();
  return (id: string, level?: Level) => {
    const choice = parsePartyChoice(id) ? id : lensMapChoice(id, level);
    setLensMapIndicator(choice);
    if (barangayChoropleth !== 'off') setBarangayChoropleth('off');
    toggleLayer('lens-map', true);
    lock(isElectionChoice(choice));
  };
}

/** Race and year pickers for the party map (LGUs coloured by the party with the most votes). */
function PartyMapControls({ active, choice, onPick }: { active: boolean; choice: string; onPick: (c: string) => void }) {
  const f = useElections();
  const pc = parsePartyChoice(choice) ?? parsePartyChoice(DEFAULT_PARTY_CHOICE)!;
  if (!f) return <p className="insp-chart-note">Loading election results…</p>;
  const years = raceYears(f, pc.race);
  const pick = (race: RaceId, year: string, mode: PartyMode = pc.mode) => {
    const ys = raceYears(f, race);
    onPick(partyChoice(ys.includes(year) ? year : ys[ys.length - 1], race, mode));
  };
  return (
    <div className={`lens-map-party ${active ? 'active' : ''}`} role="group" aria-label="Colour LGUs by party">
      <button type="button" className={`lens-map-item ${active ? 'active' : ''}`} aria-pressed={active} onClick={() => pick(pc.race, pc.year)}>
        <span>Party or local alliance in each LGU</span>
        <span className="lens-map-item-level">lgus</span>
      </button>
      <div className="lens-map-levels" role="radiogroup" aria-label="Colour by">
        {(['party', 'alliance'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={pc.mode === m}
            className={`lens-chip ${pc.mode === m ? 'active' : ''}`}
            title={m === 'alliance' ? 'UNEGA or ATUN, filed alone or as the local partner on a ticket (LP/UNEGA)' : 'National party; a ticket counts under its national party'}
            onClick={() => pick(pc.race, pc.year, m)}
          >
            {m === 'party' ? 'Party' : 'Local alliance'}
          </button>
        ))}
      </div>
      <div className="lens-map-party-pickers">
        <select className="text-input" aria-label="Race" value={pc.race} onChange={(e) => pick(e.target.value as RaceId, pc.year)}>
          {PARTY_MAP_RACES.filter((r) => raceYears(f, r).length).map((r) => (
            <option key={r} value={r}>
              {partyRaceLabel(r)}
            </option>
          ))}
        </select>
        <select className="text-input" aria-label="Year" value={pc.year} onChange={(e) => pick(pc.race, e.target.value)}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function LensMapPicker() {
  const { lensMapIndicator, layerState, toggleLayer } = useTwinStore();
  const show = useShowLensMap();
  const lock = useElectionLock();
  const on = Boolean(layerState['lens-map']?.visible);
  const party = parsePartyChoice(lensMapIndicator);
  const { indicator: current, level: currentLevel } = parseLensMapChoice(party ? null : lensMapIndicator);
  const [lens, setLens] = useState<LensId>(party ? 'elections' : current.lens);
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
          onClick={() => {
            toggleLayer('lens-map', false);
            lock(false);
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {lens === 'elections' && <PartyMapControls active={on && Boolean(party)} choice={lensMapIndicator} onPick={(c) => show(c)} />}
      <div className="lens-map-picker-list" role="group" aria-label="Indicators">
        {!items.length && <p className="insp-chart-note">Loading every LGU…</p>}
        {items.map((i) => {
          const active = on && !party && i.id === current.id;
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
      {on && !party && current.lens === lens && lensMapLevels(current).length > 1 && (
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
