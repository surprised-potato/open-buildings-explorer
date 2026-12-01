/** Details of a power plant (installed and dependable MW, owner, sources, conflicts) from build_power_plants.py. */
import { ChartCard, KvTable } from './charts';
import { asValue, numProp } from './featureProps';
import { POWER_FUEL_LABELS } from '../../theme/palette';

interface PlantSource {
  name: string;
  date?: string;
  url?: string;
  id?: string;
  installed_mw?: number;
  dependable_mw?: number;
  units?: string[];
}

const mw = (v: number | null) => (v === null ? null : `${v.toLocaleString('en-PH', { maximumFractionDigits: 1 })} MW`);

export function PowerPlantInspector({ props }: { props: Record<string, unknown> }) {
  const installed = numProp(props.installed_mw);
  const dependable = numProp(props.dependable_mw);
  const fuel = typeof props.plant_source === 'string' ? props.plant_source : '';
  const sources = asValue<PlantSource[]>(props.sources, []);
  const conflicts = asValue<string[]>(props.conflicts, []);
  const units = asValue<string[]>(props.units, []);
  const rows: Array<[string, string]> = [];
  if (fuel) rows.push(['Fuel', POWER_FUEL_LABELS[fuel] ?? fuel]);
  if (typeof props.technology === 'string' && props.technology) rows.push(['Technology', props.technology]);
  if (installed !== null) rows.push(['Installed', mw(installed) as string]);
  if (dependable !== null) rows.push(['Dependable', mw(dependable) as string]);
  if (typeof props.owner === 'string' && props.owner) rows.push(['Owner', props.owner]);
  if (typeof props.municipality === 'string' && props.municipality) rows.push(['Municipality', props.municipality]);
  if (typeof props.status === 'string' && props.status) rows.push(['Status', props.status]);
  if (units.length > 1) rows.push(['Units', units.join(', ')]);
  if (rows.length === 0 && sources.length === 0) return null;
  return (
    <>
      {rows.length > 0 && <KvTable rows={rows} />}
      {conflicts.length > 0 && (
        <ChartCard title="Sources disagree">
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)' }}>
            {conflicts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </ChartCard>
      )}
      {sources.length > 0 && (
        <ChartCard title="Sources" note="Installed MW is DOE's figure; dependable MW is what DOE says the plant can deliver.">
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)' }}>
            {sources.map((s) => (
              <li key={`${s.name}${s.id ?? ''}`}>
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.name}
                  </a>
                ) : (
                  s.name
                )}
                {s.date ? `, ${s.date}` : ''}
                {typeof s.installed_mw === 'number' ? ` · ${mw(s.installed_mw)}` : ''}
              </li>
            ))}
          </ul>
        </ChartCard>
      )}
    </>
  );
}

const STATUS_TEXT: Record<string, string> = {
  testing: 'Testing and commissioning',
  construction: 'Under construction',
  proposed: 'Committed or proposed',
};

/** A planned or under-construction project from the DOE committed-projects list. */
export function PowerProjectInspector({ props }: { props: Record<string, unknown> }) {
  const fuel = typeof props.fuel === 'string' ? props.fuel : '';
  const status = typeof props.status === 'string' ? props.status : '';
  const rows: Array<[string, string]> = [];
  if (fuel) rows.push(['Fuel', POWER_FUEL_LABELS[fuel] ?? fuel]);
  const cap = numProp(props.capacity_mw);
  if (cap !== null) rows.push(['Capacity', mw(cap) as string]);
  if (status) rows.push(['Status', STATUS_TEXT[status] ?? status]);
  if (typeof props.owner === 'string' && props.owner) rows.push(['Developer', props.owner]);
  if (typeof props.municipality === 'string' && props.municipality) rows.push(['Municipality', props.municipality]);
  if (typeof props.target_testing === 'string' && props.target_testing) rows.push(['Target testing', props.target_testing]);
  if (typeof props.target_commercial === 'string' && props.target_commercial) rows.push(['Target commercial', props.target_commercial]);
  if (typeof props.remarks === 'string' && props.remarks) rows.push(['Remarks', props.remarks]);
  return (
    <>
      <KvTable rows={rows} />
      <p className="insp-chart-note">DOE committed power projects, {String(props.source_date ?? '')}. The site is {props.location_source === 'osm' ? "an unfinished plant mapped in OpenStreetMap" : 'placed by hand'}.</p>
    </>
  );
}
