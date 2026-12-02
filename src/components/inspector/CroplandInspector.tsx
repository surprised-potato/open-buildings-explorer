/** Inspector for the cropland layer: one 250 m cropland cell or one fishing anchor, with its modelled jobs. */
import { KvTable } from './charts';

const n0 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v).toLocaleString('en-PH') : '—');

export function CroplandInspector({ props }: { props: Record<string, unknown> }) {
  const fishing = props.kind === 'fishing';
  const rows: Array<[string, string]> = [
    ['Type', fishing ? 'Fishing anchor (shore cell)' : 'Cropland cell (250 m)'],
    ['Barangay', String(props.barangay ?? '')],
  ];
  if (!fishing) rows.push(['Cropland', `${Number(props.ha ?? 0).toFixed(2)} ha`]);
  rows.push([fishing ? 'Fishing jobs (modelled)' : 'Farm jobs (modelled)', n0(props.jobs)]);
  if (props.jobs_low !== null && props.jobs_low !== undefined) {
    rows.push(['Range (95%, sampling error)', `${n0(props.jobs_low)} – ${n0(props.jobs_high)}`]);
  }
  return (
    <>
      <KvTable rows={rows} />
      <p className="insp-chart-note">
        Modelled, not counted. ESA WorldCover 2021 cropland; jobs are PSA Labor Force Survey 2024 totals split by the
        Negros Island Region industry shares (January 2026) and spread by cropland area
        {fishing ? ' (fishing: by shore cells)' : ''}. Persons employed, including part-time and seasonal work.
        Method: docs/employment-methodology.md.
      </p>
    </>
  );
}
