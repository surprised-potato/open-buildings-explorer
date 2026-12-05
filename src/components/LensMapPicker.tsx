/**
 * Picker for the lens map layer (palette popup): a lens, one of its indicators, and the level to draw it at
 * (barangays, LGUs, districts or utility areas, never below the indicator's native unit; see src/indicators/lensMap.ts).
 */
import { ArrowRight, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { INDICATOR_BY_ID, LENSES, type Level, type LensId } from '../indicators/registry';
import {
  DEFAULT_PARTY_CHOICE,
  LENS_MAP_LEVEL_LABELS,
  ensureLensMapProvince,
  electionLockLevel,
  mapIndicators,
  useLensMapProvince,
  lensMapChoice,
  lensMapLevel,
  lensMapLevels,
  parseLensMapChoice,
  parsePartyChoice,
  type PartyChoice,
  type PartyLevel,
} from '../indicators/lensMap';
import { PARTY_MODE_LABELS, PARTY_MODE_TIPS, barangayLevelAvailable, nextPartyChoice } from '../indicators/partyMap';
import { BARANGAY_RACES, BARANGAY_YEAR, MULTI_SEAT, PARTY_MAP_RACES, raceYears, type RaceId } from '../reports/elections';
import { partyRaceLabel } from '../layers/builtins/lensMapLayer';
import { useElections } from './inspector/ElectionPanels';
import { LENS_VIEWS } from '../indicators/lensViews';
import { setActiveQuestionId } from '../records/store';

/** Barangay borders hidden by the election lock, to be shown again when it ends. */
let hidBarangays = false;

/**
 * Election results are counted per LGU (per barangay for 2025), so while the lens map shows them the map is locked to
 * that level. LGU level: barangay borders go off (a click anywhere in an LGU opens the LGU) and the LGU limit comes on.
 * Barangay level: borders stay on (a click opens the barangay). Leaving restores the borders.
 */
export function useElectionLock() {
  const { toggleLayer, layerState } = useTwinStore();
  return (level: PartyLevel | null) => {
    if (level === 'lgu') {
      if (layerState['boundaries']?.visible) {
        toggleLayer('boundaries', false);
        hidBarangays = true;
      }
    } else if (hidBarangays || (level === 'barangay' && !layerState['boundaries']?.visible)) {
      hidBarangays = false;
      toggleLayer('boundaries', true);
    }
    if (level && !layerState['lgu-boundary']?.visible) toggleLayer('lgu-boundary', true);
  };
}

/** Turn the lens map on with an indicator (or a party-map choice); the older barangay choropleth would paint under
 *  it, so it goes off. */
export function useShowLensMap() {
  const { setLensMapIndicator, toggleLayer, barangayChoropleth, setBarangayChoropleth } = useTwinStore();
  const lock = useElectionLock();
  return (id: string, level?: Level) => {
    // The barangay elections lens is always drawn by barangay.
    const barangayLens = INDICATOR_BY_ID.get(id)?.lens === 'elections-barangay';
    const choice = parsePartyChoice(id) ? id : lensMapChoice(id, barangayLens ? 'barangay' : level);
    setLensMapIndicator(choice);
    if (barangayChoropleth !== 'off') setBarangayChoropleth('off');
    toggleLayer('lens-map', true);
    lock(electionLockLevel(choice));
  };
}

/** Party map controls: what to colour by, the level (barangays for 2025), the race and the year. */
function PartyMapControls({
  active,
  choice,
  onPick,
  barangayOnly = false,
}: {
  active: boolean;
  choice: string;
  onPick: (c: string) => void;
  /** The barangay elections lens: 2025 races by barangay only (no year or level choice). */
  barangayOnly?: boolean;
}) {
  const f = useElections();
  const parsed = parsePartyChoice(choice) ?? parsePartyChoice(DEFAULT_PARTY_CHOICE)!;
  const pc: PartyChoice = barangayOnly
    ? { ...parsed, year: BARANGAY_YEAR, level: 'barangay', race: (BARANGAY_RACES as string[]).includes(parsed.race) ? parsed.race : 'mayor' }
    : parsed;
  if (!f) return <p className="insp-chart-note">Loading election results…</p>;
  const years = raceYears(f, pc.race);
  const pick = (patch: Partial<PartyChoice>) =>
    onPick(nextPartyChoice(f, pc, barangayOnly ? { ...patch, year: BARANGAY_YEAR, level: 'barangay' } : patch));
  const races = barangayOnly ? BARANGAY_RACES : PARTY_MAP_RACES.filter((r) => raceYears(f, r).length);
  return (
    <div className={`lens-map-party ${active ? 'active' : ''}`} role="group" aria-label="Colour by election result">
      <button type="button" className={`lens-map-item ${active ? 'active' : ''}`} aria-pressed={active} onClick={() => pick({})}>
        <span>Who led in each {pc.level === 'barangay' ? 'barangay' : 'LGU'}</span>
        <span className="lens-map-item-level">{pc.level === 'barangay' ? 'barangays' : 'lgus'}</span>
      </button>
      <div className="lens-map-levels" role="radiogroup" aria-label="Colour by">
        {(['party', 'alliance', 'share'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={pc.mode === m}
            disabled={m === 'share' && MULTI_SEAT.has(pc.race)}
            className={`lens-chip ${pc.mode === m ? 'active' : ''}`}
            title={PARTY_MODE_TIPS[m]}
            onClick={() => pick({ mode: m })}
          >
            {PARTY_MODE_LABELS[m]}
          </button>
        ))}
      </div>
      <div className="lens-map-party-pickers">
        <select className="text-input" aria-label="Race" value={pc.race} onChange={(e) => pick({ race: e.target.value as RaceId })}>
          {races.map((r) => (
            <option key={r} value={r}>
              {partyRaceLabel(r)}
            </option>
          ))}
        </select>
        {!barangayOnly && (
          <select className="text-input" aria-label="Year" value={pc.year} onChange={(e) => pick({ year: e.target.value })}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        )}
      </div>
      {!barangayOnly && barangayLevelAvailable(pc) && (
        <div className="lens-map-levels" role="radiogroup" aria-label="Draw at">
          {(['lgu', 'barangay'] as const).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={pc.level === l} className={`lens-chip ${pc.level === l ? 'active' : ''}`} onClick={() => pick({ level: l })}>
              {l === 'lgu' ? 'LGUs' : 'Barangays (precinct returns)'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * With `lens` the picker is that lens's flyout in the palette (no lens dropdown; X leaves the lens view through
 * `onClose`); without it, a free-standing picker with its own lens dropdown.
 */
export function LensMapPicker({ lens: fixedLens, onClose }: { lens?: LensId; onClose?: () => void } = {}) {
  const { lensMapIndicator, layerState, toggleLayer, setActiveView } = useTwinStore();
  const show = useShowLensMap();
  const lock = useElectionLock();
  const on = Boolean(layerState['lens-map']?.visible);
  const party = parsePartyChoice(lensMapIndicator);
  const { indicator: current, level: currentLevel } = parseLensMapChoice(party ? null : lensMapIndicator);
  const [ownLens, setLens] = useState<LensId>(party ? (party.level === 'barangay' ? 'elections-barangay' : 'elections') : current.lens);
  const lens = fixedLens ?? ownLens;
  const question = fixedLens ? LENS_VIEWS[fixedLens].question : undefined;
  // Candidate and party indicators are named from the results, so they appear once the province has loaded.
  const loaded = useLensMapProvince();
  const items = mapIndicators().filter((i) => i.lens === lens);
  useEffect(() => {
    if (!loaded && (lens === 'elections' || lens === 'elections-barangay' || lens === 'national-vote')) void ensureLensMapProvince().catch(() => undefined);
  }, [lens, loaded]);

  return (
    <div className="lens-map-picker">
      <div className="lens-map-picker-head">
        {fixedLens ? (
          <strong className="lens-map-picker-title">{LENSES.find((l) => l.id === fixedLens)?.label}</strong>
        ) : (
          <select className="text-input" aria-label="Lens" value={lens} onChange={(e) => setLens(e.target.value as LensId)}>
            {LENSES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={`btn btn-icon ${!on ? 'active' : ''}`}
          aria-label={onClose ? 'Leave the lens view' : 'Lens map off'}
          aria-pressed={!on}
          title={onClose ? 'Back to the normal view: your earlier layers come back' : 'Hide the lens map'}
          onClick={() => {
            if (onClose) return onClose();
            toggleLayer('lens-map', false);
            lock(null);
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {lens === 'elections' && <PartyMapControls active={on && Boolean(party) && party!.level === 'lgu'} choice={lensMapIndicator} onPick={(c) => show(c)} />}
      {lens === 'elections-barangay' && (
        <PartyMapControls active={on && party?.level === 'barangay'} choice={lensMapIndicator} onPick={(c) => show(c)} barangayOnly />
      )}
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
      {on && !party && current.lens === lens && lens !== 'elections-barangay' && lensMapLevels(current).length > 1 && (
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
      {question && (
        <button
          type="button"
          className="lens-map-question"
          onClick={() => {
            setActiveView('questions');
            setActiveQuestionId(question.id);
          }}
        >
          <span>{question.label}</span>
          <ArrowRight size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
