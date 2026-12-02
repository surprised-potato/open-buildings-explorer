/** Modelled jobs and cropland for the barangay and LGU inspectors (scripts/build_barangay_employment.py). */
import { EMPLOYMENT_SECTORS, type BarangayBundle, type BarangayView } from '../../utils/barangayData';
import { ChartCard, DetailSection, KvTable, StackBar, StatTile } from './charts';
import { POP_LABEL } from '../../utils/censusSource';

const n0 = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Math.round(v).toLocaleString('en-PH'));
const n1 = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toLocaleString('en-PH', { maximumFractionDigits: 1, minimumFractionDigits: 1 }));
const pct = (v: number, total: number) => (total > 0 ? `${((100 * v) / total).toFixed(1)}%` : '–');

const MODELLED =
  'Modelled, not counted: PSA Labor Force Survey 2024 totals split with Negros Island Region industry shares (January 2026) and spread by cropland, shore cells and buildings. The range is sampling error only.';

type Jobs = NonNullable<BarangayView['employment']>;

/** Overview card for one barangay: sector mix bar, jobs with range and rank. */
export function BarangayJobsCard({ name, emp }: { name: string; emp: Jobs }) {
  const r = emp.record;
  return (
    <ChartCard
      title="Jobs and cropland (modelled)"
      note={`${n0(r.jobs.total)} jobs${r.jobs_low && r.jobs_high ? `, range ${n0(r.jobs_low.total)}–${n0(r.jobs_high.total)}` : ''} · #${emp.rank?.rank} of ${emp.rank?.of} in the LGU`}
    >
      <StackBar ariaLabel={`Jobs by sector in ${name}`} series={emp.sectors.map((s) => s.label)} rows={[{ label: name, values: emp.sectors.map((s) => s.value) }]} />
      <div className="insp-tiles">
        <StatTile label="Cropland" value={`${n0(r.cropland_ha)} ha`} sub={r.cropland_ha > 0 ? `${n1(r.farm_jobs_per_ha)} farm jobs per ha` : 'no cropland seen from above'} title="ESA WorldCover 2021 class 40. Farm jobs per ha are equal across the barangays of an LGU because jobs are spread by area." />
        <StatTile label="Jobs per resident" value={r.jobs_per_resident === null ? '–' : r.jobs_per_resident.toFixed(2)} sub="Jobs located here ÷ people living here" title="Workplace jobs over residents, so places people commute to are above the LGU average." />
      </div>
    </ChartCard>
  );
}

/** Details section for one barangay: every sector with range, cropland and the method note. */
export function BarangayJobsDetails({ emp }: { emp: Jobs }) {
  const r = emp.record;
  return (
    <DetailSection title="Jobs and cropland (modelled)">
      <KvTable
        columns={['Sector', 'Jobs', 'Low', 'High']}
        rows={[
          ...EMPLOYMENT_SECTORS.map((s) => [s.label, n0(r.jobs[s.key]), n0(r.jobs_low?.[s.key]), n0(r.jobs_high?.[s.key])]),
          ['Total', n0(r.jobs.total), n0(r.jobs_low?.total), n0(r.jobs_high?.total)],
        ]}
      />
      <KvTable
        rows={[
          ['Cropland (WorldCover 2021)', `${n0(r.cropland_ha)} ha`],
          ['Farm jobs per cropland ha', n1(r.farm_jobs_per_ha)],
          ['Fishing shore cells', n0(r.fishing_cells)],
          [`Residents (${POP_LABEL})`, n0(r.population)],
          ['Jobs per resident', r.jobs_per_resident === null ? '–' : r.jobs_per_resident.toFixed(2)],
          ['LGU farm and fishing share', emp.lgu.farmShare === null ? '–' : `${(100 * emp.lgu.farmShare).toFixed(1)}%`],
        ]}
      />
      <p className="insp-chart-note">
        {MODELLED} {emp.splitNote ? `${emp.splitNote.charAt(0).toUpperCase()}${emp.splitNote.slice(1)}.` : ''}
      </p>
    </DetailSection>
  );
}

/** LGU numbers from the barangay employment file. */
export function lguJobs(bundle: BarangayBundle) {
  const e = bundle.employment;
  if (!e) return null;
  const s = e.lgu.sector_jobs;
  const farm = s.agriculture_forestry + s.fishing;
  const ha = e.lgu.cropland_ha ?? Object.values(e.barangays).reduce((t, b) => t + b.cropland_ha, 0);
  return { e, sector: s, jobs: e.lgu.jobs, farm, farmPct: e.lgu.jobs > 0 ? (100 * farm) / e.lgu.jobs : null, ha, range: e.lgu.range ?? null };
}

export function LguJobsTiles({ bundle }: { bundle: BarangayBundle }) {
  const j = lguJobs(bundle);
  if (!j) return null;
  return (
    <div className="insp-tiles">
      <StatTile
        label="Jobs (modelled)"
        value={n0(j.jobs)}
        sub={j.range ? `Range ${n0(j.range.low.jobs)}–${n0(j.range.high.jobs)} · LFS 2024` : 'PSA LFS 2024 totals'}
        title={MODELLED}
      />
      <StatTile label="Farm and fishing jobs" value={j.farmPct === null ? '–' : `${j.farmPct.toFixed(1)}%`} sub={`${n0(j.ha)} ha of cropland`} title="Agriculture, forestry and fishing share of modelled jobs." />
    </div>
  );
}

export function LguJobsDetails({ bundle }: { bundle: BarangayBundle }) {
  const j = lguJobs(bundle);
  if (!j) return null;
  const top = Object.entries(j.e.barangays).sort((a, b) => b[1].jobs.total - a[1].jobs.total).slice(0, 8);
  return (
    <DetailSection title="Jobs and cropland (modelled)">
      <KvTable
        columns={['Sector', 'Jobs', 'Share']}
        rows={[
          ...EMPLOYMENT_SECTORS.map((s) => [s.label, n0(j.sector[s.key]), pct(j.sector[s.key], j.jobs)]),
          ['Total', n0(j.jobs), j.range ? `${n0(j.range.low.jobs)}–${n0(j.range.high.jobs)}` : ''],
        ]}
      />
      <KvTable
        rows={[
          ['Cropland (WorldCover 2021)', `${n0(j.ha)} ha`],
          ['Farm jobs per cropland ha', n1(j.e.lgu.agriculture_forestry_per_cropland_ha)],
          ['Registered-establishment jobs', n0(j.e.lgu.registered_jobs)],
          ['Employed residents (modelled)', n0(j.e.lgu.employed_residents)],
        ]}
      />
      <KvTable columns={['Most jobs', 'Jobs', 'Cropland ha']} rows={top.map(([n, b]) => [n, n0(b.jobs.total), n0(b.cropland_ha)])} />
      <p className="insp-chart-note">{MODELLED} Registered-establishment jobs come from the NOSEPT 2022 business register and cover only a small part of employment.</p>
    </DetailSection>
  );
}
