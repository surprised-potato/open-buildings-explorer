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
import { BUILDING_LENSES, LENS_VIEWS, TIER_LEVELS, lensTierLabel, tierChoice, tierOfChoice } from '../indicators/lensViews';
import { getLensViewState, type LensTier } from '../indicators/lensViewStore';
import { setActiveQuestionId } from '../records/store';
import type { BuildingColorMode } from '../layers/types';
import { measuresOf } from '../indicators/measures';
import { MeasureIcon } from '../indicators/icons';
import { ColorBySwitch } from './inspector/LensPanel';
import { buildingPctAttr } from '../layers/builtins/buildingPercentiles';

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
    // Inside a lens view a click opens the unit of the level drawn; otherwise only election results lock it.
    lock(getLensViewState().activeLensId ? tierOfChoice(choice) : electionLockLevel(choice));
  };
}

/** Party map controls: what to colour by, the level (barangays for 2025), the race and the year. */
function PartyMapControls({
  active,
  choice,
  onPick,
  barangayOnly = false,
  lguOnly = false,
}: {
  active: boolean;
  choice: string;
  onPick: (c: string) => void;
  /** The barangay elections lens: 2025 races by barangay only (no year or level choice). */
  barangayOnly?: boolean;
  /** The LGU tier: always by LGU (no level choice). */
  lguOnly?: boolean;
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
      {!barangayOnly && !lguOnly && barangayLevelAvailable(pc) && (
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
export function LensMapPicker({
  lens: fixedLens,
  tier,
  onClose,
}: {
  lens?: LensId;
  /** The palette level: only indicators drawn at that level are listed, and only its levels are offered. */
  tier?: Exclude<LensTier, 'building'>;
  onClose?: () => void;
} = {}) {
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
  const inTier = (l: Level) => !tier || TIER_LEVELS[tier].includes(l);
  const items = mapIndicators().filter((i) => i.lens === lens && i.levels.some(inTier));
  const draw = (id: string) => {
    const c = tier ? tierChoice(id, tier) : id;
    if (!c) return;
    const [ind, level] = c.split('@');
    show(ind, level as Level | undefined);
  };
  useEffect(() => {
    if (!loaded && (lens === 'elections' || lens === 'elections-barangay' || lens === 'national-vote')) void ensureLensMapProvince().catch(() => undefined);
  }, [lens, loaded]);

  return (
    <div className="lens-map-picker">
      <div className="lens-map-picker-head">
        {fixedLens ? (
          <strong className="lens-map-picker-title">
            {tier ? lensTierLabel(LENSES.find((l) => l.id === fixedLens)!, tier) : LENSES.find((l) => l.id === fixedLens)?.label}
            {tier && <small className="lens-map-picker-tier">{tier === 'lgu' ? 'by LGU' : 'by barangay'}</small>}
          </strong>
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
      {lens === 'elections' && (
        <PartyMapControls active={on && Boolean(party) && party!.level === 'lgu'} choice={lensMapIndicator} onPick={(c) => show(c)} lguOnly={tier === 'lgu'} />
      )}
      {lens === 'elections-barangay' && (
        <PartyMapControls active={on && party?.level === 'barangay'} choice={lensMapIndicator} onPick={(c) => show(c)} barangayOnly />
      )}
      <div className="lens-map-picker-list" role="group" aria-label="Indicators">
        {!items.length && <p className="insp-chart-note">Loading every LGU…</p>}
        {measuresOf(items).map((m) => {
          const activeVariant = on && !party ? m.variants.find((v) => v.indicator === current.id) : undefined;
          const active = Boolean(activeVariant);
          const first = INDICATOR_BY_ID.get(m.variants[0].indicator)!;
          const levelOf = (id: string) => {
            const ind = INDICATOR_BY_ID.get(id)!;
            return (tier ? (tierChoice(id, tier)?.split('@')[1] as Level | undefined) : undefined) ?? lensMapLevel(ind);
          };
          return (
            <div key={m.id} className={`lens-measure ${active ? 'active' : ''}`}>
              <button
                type="button"
                className={`lens-map-item ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => draw((activeVariant ?? m.variants[0]).indicator)}
                title={[first.source, first.note].filter(Boolean).join('\n')}
              >
                <MeasureIcon id={m.icon} size={15} />
                <span className="lens-map-item-label">{m.label}</span>
                <span className="lens-map-item-level">{LENS_MAP_LEVEL_LABELS[active ? currentLevel : levelOf(m.variants[0].indicator)].toLowerCase()}</span>
              </button>
              {active && m.variants.length > 1 && !m.family && (
                <div className="lens-map-levels measure-forms" role="radiogroup" aria-label={`${m.label}: form`}>
                  {m.variants.map((v) => (
                    <button key={v.indicator} type="button" role="radio" aria-checked={v.indicator === current.id} className={`lens-chip ${v.indicator === current.id ? 'active' : ''}`} onClick={() => draw(v.indicator)}>
                      {v.label}
                    </button>
                  ))}
                </div>
              )}
              {active && m.family && m.variants.length > 1 && (
                <select className="text-input measure-family" aria-label={m.label} value={current.id} onChange={(e) => draw(e.target.value)}>
                  {m.variants.map((v) => (
                    <option key={v.indicator} value={v.indicator}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>
      {on && !party && current.lens === lens && lens !== 'elections-barangay' && lensMapLevels(current).filter(inTier).length > 1 && (
        <div className="lens-map-levels" role="radiogroup" aria-label="Draw at">
          {lensMapLevels(current).filter(inTier).map((l) => (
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
      {on && (
        <div className="lens-map-colorby">
          <span>Colour by</span>
          <ColorBySwitch disabled={Boolean(party)} note={party ? 'Election results are coloured by party or alliance.' : undefined} />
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

/** Flyout of a building lens: the colouring, its hint, the other building colourings, and the People estimate. */
export function BuildingLensPicker({ mode, onPick, onClose }: { mode: BuildingColorMode; onPick: (m: BuildingColorMode) => void; onClose: () => void }) {
  const { populationSource, setPopulationSource } = useTwinStore();
  const bl = BUILDING_LENSES.find((b) => b.mode === mode) ?? BUILDING_LENSES[0];
  return (
    <div className="lens-map-picker">
      <div className="lens-map-picker-head">
        <strong className="lens-map-picker-title">
          {bl.label}
          <small className="lens-map-picker-tier">buildings</small>
        </strong>
        <button type="button" className="btn btn-icon" aria-label="Leave the lens view" title="Back to the normal view: your earlier layers come back" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <p className="insp-chart-note">{bl.hint} A click on the map opens buildings only.</p>
      <div className="lens-map-colorby">
        <span>Colour by</span>
        <ColorBySwitch
          disabled={!buildingPctAttr(mode)}
          note={buildingPctAttr(mode) ? 'Percentile: each building against every building in the province.' : 'This colouring is by category: no percentile.'}
        />
      </div>
      {mode === 'population' && (
        <div className="lens-map-levels" role="radiogroup" aria-label="Population estimate">
          {(
            [
              ['worldpop', 'WorldPop'],
              ['psa', 'Census-matched'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={populationSource === v} className={`lens-chip ${populationSource === v ? 'active' : ''}`} onClick={() => setPopulationSource(v)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="lens-map-picker-list" role="group" aria-label="Building colourings">
        {BUILDING_LENSES.map((b) => (
          <button key={b.mode} type="button" className={`lens-map-item ${b.mode === mode ? 'active' : ''}`} aria-pressed={b.mode === mode} title={b.hint} onClick={() => onPick(b.mode)}>
            <MeasureIcon id={`b-${b.mode}`} size={15} />
            <span className="lens-map-item-label">{b.label}</span>
            <span className="lens-map-item-level">buildings</span>
          </button>
        ))}
      </div>
    </div>
  );
}
