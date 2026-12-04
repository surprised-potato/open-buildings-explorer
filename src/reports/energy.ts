/**
 * Energy planning from the power layer (public/data/_region/power_grid.geojson, built by scripts/build_power_grid.py and
 * scripts/build_power_plants.py): installed capacity by fuel and LGU, residents per MW, and the distance from a site to the
 * nearest plant and substation.
 */
import { POWER_FUEL_COLORS, POWER_FUEL_LABELS } from '../theme/palette';
import type { ReportChart } from './charts';
import type { ReportOutput, ReportSection } from './types';
import type { ScopeData } from './units';
import { loadPowerUse, type PowerUse } from '../utils/buildingPower';

export interface PowerPlantRow {
  id: string;
  name: string;
  fuel: string;
  installedMw: number | null;
  dependableMw: number | null;
  owner: string;
  lgu: string | null;
  municipality: string;
  source: string;
  technology: string;
  status: string;
  lon: number;
  lat: number;
}

export interface PowerPoints {
  plants: PowerPlantRow[];
  substations: Array<{ name: string; lon: number; lat: number }>;
  /** Estimated electricity use by LGU, class and barangay (_region/power_use.json); absent until it loads or is built. */
  use?: PowerUse | null;
}

type Geometry = { type: string; coordinates: unknown };

/** A representative point: the point itself, or the middle of the first ring's extent. */
function pointOf(g: Geometry): [number, number] | null {
  if (g.type === 'Point') return g.coordinates as [number, number];
  const ring = (g.type === 'Polygon' ? (g.coordinates as number[][][])[0] : g.type === 'MultiPolygon' ? (g.coordinates as number[][][][])[0]?.[0] : null) ?? null;
  if (!ring?.length) return null;
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Plants and substations out of a power_grid.geojson FeatureCollection (centroid markers and ML features left out). */
export function powerPointsFrom(fc: { features: Array<{ geometry: Geometry; properties: Record<string, unknown> }> }): PowerPoints {
  const plants: PowerPlantRow[] = [];
  const substations: PowerPoints['substations'] = [];
  for (const f of fc.features) {
    const p = f.properties;
    if (p.marker_only || !f.geometry) continue;
    const c = pointOf(f.geometry);
    if (!c) continue;
    if (p.kind === 'plant') {
      plants.push({
        id: String(p.id), name: String(p.name ?? ''), fuel: String(p.plant_source ?? ''), installedMw: num(p.installed_mw),
        dependableMw: num(p.dependable_mw), owner: String(p.owner ?? ''), lgu: typeof p.lgu === 'string' ? p.lgu : null,
        municipality: String(p.municipality ?? ''), source: String(p.source ?? ''), technology: String(p.technology ?? ''),
        status: String(p.status ?? 'operational'), lon: c[0], lat: c[1],
      });
    } else if (p.kind === 'substation') {
      substations.push({ name: String(p.name ?? ''), lon: c[0], lat: c[1] });
    }
  }
  return { plants, substations };
}

const cache = new Map<string, Promise<PowerPoints | null>>();

export function loadPowerPoints(base: string): Promise<PowerPoints | null> {
  let p = cache.get(base);
  if (!p) {
    p = Promise.all([
      fetch(`${base}data/_region/power_grid.geojson`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      loadPowerUse(base),
    ]).then(([fc, use]) => (fc ? { ...powerPointsFrom(fc), use } : null));
    cache.set(base, p);
  }
  return p;
}

function distanceKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const k = Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot((lon1 - lon2) * k, lat1 - lat2) * 111.32;
}

export interface NearestPower {
  plant: { name: string; fuel: string; mw: number | null; km: number } | null;
  substation: { name: string; km: number } | null;
}

/** Nearest operating plant and substation to a point, in km (straight line). */
export function nearestPower(points: PowerPoints, lon: number, lat: number): NearestPower {
  let plant: NearestPower['plant'] = null;
  for (const p of points.plants) {
    const km = distanceKm(lon, lat, p.lon, p.lat);
    if (!plant || km < plant.km) plant = { name: p.name || 'Unnamed plant', fuel: p.fuel, mw: p.installedMw, km };
  }
  let substation: NearestPower['substation'] = null;
  for (const s of points.substations) {
    const km = distanceKm(lon, lat, s.lon, s.lat);
    if (!substation || km < substation.km) substation = { name: s.name || 'Unnamed substation', km };
  }
  return { plant, substation };
}

// ---------------------------------------------------------------- report

const fmt = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toLocaleString('en-PH', { maximumFractionDigits: digits });
const sum = (xs: Array<number | null>) => xs.reduce<number>((s, v) => s + (v ?? 0), 0);
const isCogen = (p: PowerPlantRow) => p.fuel === 'biomass' && /bagasse/i.test(p.technology);

function byFuel(rows: PowerPlantRow[]): Array<{ label: string; value: number }> {
  const m = new Map<string, number>();
  for (const p of rows) m.set(p.fuel || 'other', (m.get(p.fuel || 'other') ?? 0) + (p.installedMw ?? 0));
  return [...m.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([f, v]) => ({ label: POWER_FUEL_LABELS[f] ?? f, value: Math.round(v * 10) / 10 }));
}

export function energyReport(power: PowerPoints | null | undefined, data: ScopeData): ReportOutput {
  const s = data.subject;
  if (power === undefined) {
    return {
      title: `Energy · ${s.name}`,
      subtitle: 'Loading the power plant data…',
      sections: [
        {
          heading: 'Generation capacity',
          tiles: [{ label: 'Installed', value: '…' }, { label: 'Dependable', value: '…' }, { label: 'Sugar-mill cogeneration', value: '…' }],
          note: 'Loading the province power plants…',
        },
      ],
      caveats: [],
    };
  }
  if (!power) {
    return {
      title: 'Energy', subtitle: 'Power data unavailable',
      sections: [{ heading: 'Not built', note: 'Run npm run data:power to build public/data/_region/power_grid.geojson.' }], caveats: [],
    };
  }
  const slug = s.level === 'province' ? null : data.scope.lgu ?? null;
  const inLgus = power.plants.filter((p) => p.lgu);
  const rows = slug ? inLgus.filter((p) => p.lgu === slug) : inLgus;
  const withMw = rows.filter((p) => p.installedMw !== null);
  const installed = sum(withMw.map((p) => p.installedMw));
  const dependable = sum(withMw.map((p) => p.dependableMw));
  const cogen = sum(rows.filter(isCogen).map((p) => p.installedMw));
  const solar = sum(rows.filter((p) => p.fuel === 'solar').map((p) => p.installedMw));
  const people = s.facts.population;
  const sections: ReportSection[] = [
    {
      heading: 'Generation capacity',
      tiles: [
        { label: 'Installed', value: `${fmt(installed, 1)} MW`, sub: `${withMw.length} plants with a capacity figure` },
        { label: 'Dependable', value: dependable > 0 ? `${fmt(dependable, 1)} MW` : '–', sub: dependable > 0 ? `${fmt((100 * dependable) / Math.max(installed, 1))}% of installed (DOE)` : 'DOE figure not available' },
        { label: 'Sugar-mill cogeneration', value: `${fmt(cogen, 1)} MW`, sub: installed > 0 ? `${fmt((100 * cogen) / installed)}% of installed` : undefined },
        { label: 'Solar', value: `${fmt(solar, 1)} MW`, sub: installed > 0 ? `${fmt((100 * solar) / installed)}% of installed` : undefined },
        { label: 'Residents per MW', value: installed > 0 ? fmt(people / installed) : '–', sub: 'Installed capacity here; the grid is shared across LGUs' },
      ],
      charts: [{ kind: 'bar', title: 'Installed MW by fuel', items: byFuel(rows) } as ReportChart],
    },
  ];
  if (!slug) {
    const kids = data.children;
    sections.push({
      heading: 'By LGU',
      table: {
        columns: ['LGU', 'Plants', 'Installed MW', 'Dependable MW', 'Biomass MW', 'Solar MW', 'Residents per MW'],
        rows: kids.map((k) => {
          const ps = inLgus.filter((p) => p.lgu === k.id);
          const inst = sum(ps.map((p) => p.installedMw));
          return [k.name, ps.length, fmt(inst, 1), fmt(sum(ps.map((p) => p.dependableMw)), 1),
                  fmt(sum(ps.filter((p) => p.fuel === 'biomass').map((p) => p.installedMw)), 1),
                  fmt(sum(ps.filter((p) => p.fuel === 'solar').map((p) => p.installedMw)), 1), inst > 0 ? fmt(k.facts.population / inst) : '–'];
        }),
        rowIds: kids.map((k) => k.id),
      },
    });
  }
  const use = power.use;
  if (use) {
    const classNames = ['Residential', 'Commercial', 'Industrial', 'Public'];
    const sumMwh = (v: number[] | undefined) => (v ?? []).reduce((a, b) => a + b, 0);
    const brgyMwh = s.level === 'barangay' && slug ? use.lgus[slug]?.perBarangayMwh?.[s.name] : undefined;
    const lguUse = slug ? use.lgus[slug] : undefined;
    const mwhByClass = brgyMwh ?? (slug ? lguUse?.mwh : [0, 1, 2, 3].map((c) => Object.values(use.lgus).reduce((a, l) => a + (l.mwh[c] ?? 0), 0)));
    const total = sumMwh(mwhByClass);
    if (total > 0) {
      sections.push({
        heading: 'Electricity demand (estimated)',
        tiles: [
          { label: 'Use per year', value: `${fmt(total)} MWh`, sub: `${use.referenceYear ?? ''} sales spread over buildings` },
          { label: 'Per resident', value: people > 0 ? `${fmt((total * 1000) / people)} kWh` : '–', sub: 'All classes, including industry' },
          ...[0, 1, 2, 3].filter((c) => (mwhByClass?.[c] ?? 0) > 0).map((c) => ({ label: classNames[c], value: `${fmt(mwhByClass![c])} MWh`, sub: `${fmt((100 * mwhByClass![c]) / total)}%` })),
        ],
        charts: [{ kind: 'bar', title: 'MWh per year by customer class', items: [0, 1, 2, 3].map((c) => ({ label: classNames[c], value: Math.round(mwhByClass?.[c] ?? 0) })).filter((i) => i.value > 0) } as ReportChart],
        note: lguUse?.utility ? `Served by ${lguUse.utility}.` : undefined,
      });
      if (!slug) {
        sections.push({
          heading: 'Electricity demand by LGU (estimated)',
          table: {
            columns: ['LGU', 'Utility', 'MWh per year', 'kWh per resident', 'Residential %', 'Commercial %', 'Industrial %'],
            rows: data.children.map((k) => {
              const l = use.lgus[k.id];
              const t = sumMwh(l?.mwh);
              const share = (c: number) => (t > 0 ? fmt((100 * (l?.mwh[c] ?? 0)) / t) : '–');
              return [k.name, l?.utility ?? '–', fmt(t), k.facts.population > 0 && t > 0 ? fmt((t * 1000) / k.facts.population) : '–', share(0), share(1) , share(2)];
            }),
            rowIds: data.children.map((k) => k.id),
          },
        });
      } else if (s.level === 'lgu' && lguUse?.perBarangayMwh) {
        const per = lguUse.perBarangayMwh;
        sections.push({
          heading: 'Electricity demand by barangay (estimated)',
          table: {
            columns: ['Barangay', 'MWh per year', 'kWh per resident'],
            rows: data.children.map((k) => {
              const t = sumMwh(per[k.name]);
              return [k.name, fmt(t), k.facts.population > 0 && t > 0 ? fmt((t * 1000) / k.facts.population) : '–'];
            }),
            rowIds: data.children.map((k) => k.id),
          },
        });
      }
    }
  }
  sections.push({
    heading: slug ? `Plants in ${s.lguName ?? s.name}` : 'Largest plants',
    table: {
      columns: ['Plant', 'Fuel', 'Installed MW', 'Dependable MW', 'Owner', 'Source'],
      rows: [...rows].sort((a, b) => (b.installedMw ?? 0) - (a.installedMw ?? 0)).slice(0, slug ? 40 : 15).map((p) => [
        p.name || '(unnamed)', POWER_FUEL_LABELS[p.fuel] ?? (p.fuel || '–'), fmt(p.installedMw, 1), fmt(p.dependableMw, 1), p.owner || '–',
        p.source === 'doe' ? 'DOE 2024' : 'OpenStreetMap']),
    },
  });
  const unknown = rows.filter((p) => p.installedMw === null).length;
  return {
    title: `Energy · ${s.name}`,
    subtitle: `${fmt(installed, 0)} MW installed in ${withMw.length} plants${unknown ? `, ${unknown} more without a capacity figure` : ''}`,
    sections,
    caveats: [
      'Capacity is the DOE grid-connected list of 31 May 2024 (installed and dependable MW) joined to OpenStreetMap plants; WRI Global Power Plant Database v1.3 (CC BY 4.0) gives a second figure where sources disagree (see each plant in the inspector).',
      'Plants are counted in the LGU their site falls in. Plants outside the 32 LGUs (Negros Oriental, Panay, Cebu) are left out. Output is capacity, not generation; the Visayas grid is shared, so residents per MW is only a rough sense of local capacity.',
      'Planned and under-construction projects are on their own map layer (Power Projects), not in these totals.',
      ...(use ? ['Electricity demand is modelled, not metered: each utility\'s reported sales by customer class (NEPC 2024 from its 2025-2034 PSPP; NOCECO 2021 from NOSEPT 2022; NONECO\'s 2021 total with its 2024 class shares, assumed) are spread over its buildings by residents, floor area and building type. Street lights, water systems and other non-building lines are left out, and sugar mills are partly self-supplied.'] : []),
    ],
  };
}

export const FUEL_COLOR = (fuel: string): string => POWER_FUEL_COLORS[fuel] ?? '#94a3b8';
