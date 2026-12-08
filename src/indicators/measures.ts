/**
 * Measures: indicators that are one quantity in different forms (a total, a share, a rate per resident or per area)
 * grouped into one entry, so the picker, the inspector and Rankings list "Farm and fishing jobs" once and let you pick
 * Total, Share of jobs or Per ha. Indicators stay as they are (lens-map choices, ranks and CSV use their ids); a
 * measure only groups them. Every indicator belongs to exactly one measure: the ones not listed here are one-form
 * measures, and the election indicators registered when the province loads form one measure per family.
 */
import { INDICATORS, INDICATOR_BY_ID, type Indicator, type LensId } from './registry';

export interface MeasureVariant {
  indicator: string;
  /** Short form label: "Total", "Share of jobs", "Per 1,000 residents". */
  label: string;
}

export interface Measure {
  id: string;
  lens: LensId;
  label: string;
  /** Icon id (src/indicators/icons.tsx). */
  icon: string;
  variants: MeasureVariant[];
  /** A family of election indicators named from the results (pick the race or candidate). */
  family?: boolean;
}

type Def = [id: string, lens: LensId, label: string, variants: Array<[string, string]>];

const MULTI: Def[] = [
  ['population', 'people', 'Residents', [['population', 'Total'], ['pop-density', 'Per km²']]],
  ['new-buildings', 'housing', 'New buildings 2017–2023', [['new-buildings', 'Total'], ['new-buildings-share', 'Share of buildings']]],
  ['value', 'housing', 'Estimated property value', [['value', 'Total'], ['value-per-resident', 'Per resident']]],
  ['smv-com', 'housing', 'Proposed 2028 SMV (Bacolod)', [['smv-com', 'Street rows'], ['smv-subd', 'Subdivisions'], ['smv-change', 'Change since 2017'], ['smv-vs-bir', 'Versus BIR']]],
  ['nonfarm-jobs', 'economy', 'Industry and services jobs', [['nonfarm-jobs', 'Total'], ['nonfarm-share', 'Share of jobs']]],
  ['farm-jobs', 'agriculture', 'Farm and fishing jobs', [['farm-jobs', 'Total'], ['farm-share', 'Share of jobs'], ['farm-jobs-per-ha', 'Per ha of cropland']]],
  ['pupils', 'education', 'School pupils', [['pupils', 'Total'], ['pupils-per-1000', 'Per 1,000 residents']]],
  ['beds', 'health', 'Hospital beds', [['beds', 'Total'], ['beds-per-1000', 'Per 1,000 residents']]],
  ['road-km', 'transport', 'Road length', [['road-km', 'Total'], ['road-density', 'Per km²']]],
  ['dark-people', 'energy', 'People in dark buildings', [['dark-people', 'Total'], ['dark-share', 'Share of residents']]],
  ['electricity', 'energy', 'Electricity use', [['mwh', 'Total'], ['kwh-per-resident', 'Per resident']]],
  ['surge', 'hazards', 'Reached by storm surge', [['surge-residents', 'Residents'], ['surge-value', 'Est. value']]],
  ['votes-cast', 'elections', 'Votes cast for mayor', [['votes-cast', 'Total'], ['turnout-proxy', 'Per 100 adults']]],
];

/** Icon ids of the one-form measures whose id differs from the indicator id. */
const ICON_OF: Record<string, string> = {
  'turnout-2025': 'turnout',
  'mayor-winner-share-2025': 'mayor-winner-share',
  'registered-2025': 'registered',
  'mayor-lost-barangays-2025': 'mayor-lost-barangays',
};

/** Election indicator families registered when the province loads: id prefix → measure. */
const FAMILIES: Array<{ id: string; lens: LensId; label: string; icon: string; test: (id: string) => boolean }> = [
  { id: 'national-candidate', lens: 'national-vote', label: 'Votes for a candidate', icon: 'national-candidate', test: (id) => id.startsWith('vote-') },
  { id: 'mayor-party', lens: 'elections', label: 'Mayor votes by party', icon: 'mayor-party', test: (id) => id.startsWith('mayor-party-') },
  { id: 'mayors-won', lens: 'elections', label: 'Mayoralties won by party', icon: 'mayors-won', test: (id) => id.startsWith('mayors-won-') },
];

const MULTI_BY_INDICATOR = new Map<string, Def>();
for (const d of MULTI) for (const [ind] of d[3]) MULTI_BY_INDICATOR.set(ind, d);

const familyOf = (id: string) => FAMILIES.find((f) => f.test(id)) ?? null;

/** The measure an indicator belongs to. */
export function measureOf(indicatorId: string): Measure | null {
  const d = MULTI_BY_INDICATOR.get(indicatorId);
  if (d) return { id: d[0], lens: d[1], label: d[2], icon: d[0], variants: d[3].map(([indicator, label]) => ({ indicator, label })) };
  const f = familyOf(indicatorId);
  if (f) {
    const variants = INDICATORS.filter((i) => f.test(i.id)).map((i) => ({ indicator: i.id, label: i.label }));
    return { id: f.id, lens: f.lens, label: f.label, icon: f.icon, variants, family: true };
  }
  const ind = INDICATOR_BY_ID.get(indicatorId);
  if (!ind) return null;
  return { id: ind.id, lens: ind.lens, label: ind.label, icon: ICON_OF[ind.id] ?? ind.id, variants: [{ indicator: ind.id, label: ind.label }] };
}

/**
 * The measures of a list of indicators (e.g. a lens's indicators at a level), in the order their first indicator
 * appears, each with only the variants in the list.
 */
export function measuresOf(indicators: Indicator[]): Measure[] {
  const ids = new Set(indicators.map((i) => i.id));
  const out = new Map<string, Measure>();
  for (const ind of indicators) {
    const m = measureOf(ind.id);
    if (!m || out.has(m.id)) continue;
    out.set(m.id, { ...m, variants: m.variants.filter((v) => ids.has(v.indicator)) });
  }
  return [...out.values()];
}

/** Short label of a variant for chips ("Total", "Per km²"); family variants use the indicator label. */
export const variantLabel = (m: Measure, indicatorId: string) => m.variants.find((v) => v.indicator === indicatorId)?.label ?? indicatorId;
