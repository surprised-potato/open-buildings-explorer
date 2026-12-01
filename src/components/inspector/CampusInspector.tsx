/** Inspector for the campuses layer: one verified (OSM) campus or auto-detected candidate. */
import { ChartCard, KvTable } from './charts';

const CATEGORY_LABEL: Record<string, string> = {
  school: 'School',
  higher_ed: 'College / university',
  mall: 'Mall / department store',
  sugar_mill: 'Sugar mill / mill site',
  hospital: 'Hospital',
};
const STATUS_LABEL: Record<string, string> = {
  verified: 'Verified: outline mapped in OpenStreetMap',
  reviewed: 'Candidate accepted by review',
  candidate: 'Candidate: auto-detected, needs a human check',
};

/** Province-wide vector tiles store lists and objects as JSON text; the per-LGU GeoJSON keeps them as is. */
function asValue<T>(v: unknown, fallback: T): T {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return (v ?? fallback) as T;
}

export function CampusInspector({ props }: { props: Record<string, unknown> }) {
  const category = String(props.category ?? '');
  const status = String(props.status ?? '');
  const score = typeof props.score === 'number' ? props.score : Number(props.score);
  const alternatives = asValue<Array<{ name: string; score: number }>>(props.name_alternatives, []);
  const evidence = asValue<string[]>(props.evidence, []);
  const osmIds = asValue<string[]>(props.osm_ids, []);
  const features = asValue<Record<string, unknown>>(props.features, {});
  const rows: Array<[string, string]> = [
    ['Type', CATEGORY_LABEL[category] ?? category],
    ['Status', STATUS_LABEL[status] ?? status],
    ['Buildings inside', Number(props.n_buildings ?? 0).toLocaleString('en-PH')],
  ];
  if (status !== 'verified' && Number.isFinite(score)) rows.push(['Detection score', score.toFixed(2)]);
  if (props.name_source) rows.push(['Name from', `${String(props.name_source).replace('_', ' ')} (${String(props.name_confidence ?? '')} confidence)`]);
  if (features.open_ratio !== undefined) rows.push(['Open space', `${Math.round(Number(features.open_ratio) * 100)}%`]);
  if (features.footprint_m2 !== undefined) rows.push(['Building footprint', `${Number(features.footprint_m2).toLocaleString('en-PH')} m²`]);

  return (
    <>
      <KvTable rows={rows.map(([k, v]) => [k, v])} />
      {alternatives.length > 1 && (
        <ChartCard title="Other likely names" note="From the names of the buildings and POIs inside; higher score = more support.">
          <KvTable rows={alternatives.slice(1).map((a) => [a.name, a.score.toFixed(1)])} columns={['Name', 'Votes']} />
        </ChartCard>
      )}
      {evidence.length > 0 && (
        <ChartCard title="Why it is a campus">
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)' }}>
            {evidence.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </ChartCard>
      )}
      {osmIds.length > 0 && (
        <p className="insp-chart-note">
          OSM:{' '}
          {osmIds.slice(0, 4).map((id, i) => (
            <span key={id}>
              {i > 0 && ', '}
              <a href={`https://www.openstreetmap.org/${id}`} target="_blank" rel="noreferrer">
                {id}
              </a>
            </span>
          ))}
          {osmIds.length > 4 && ` +${osmIds.length - 4} more`}
        </p>
      )}
    </>
  );
}
