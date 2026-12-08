/** Inspector for the road inventory layer: one road segment, or one junction. */
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { KvTable } from './charts';
import { usePlanState } from '../../scenario/store';
import { JunctionInspector } from '../plan/JunctionInspector';
import { RoadEditor } from '../plan/RoadEditor';
import { LiveJunction, LiveRoad } from '../plan/LiveInspect';
import { getActiveSimulation } from '../../utils/mobilitySim';
import {
  JURISDICTION_LABEL,
  SOURCE_LABEL,
  loadEdgeInventoryLink,
  loadRoadInventory,
  roadClassLabel,
  type AttrSource,
  type RoadBridge,
} from '../../utils/roadInventory';
import { JUNCTION_CONTROL_COLORS, STATUS, roadClassColor } from '../../theme/palette';
import { streetSmv, streetSmvText, useSmvFile } from '../../utils/useStreetSmv';

const SOURCE_BADGE: Record<AttrSource, string> = {
  osm: 'badge badge-measured',
  derived: 'badge badge-floors',
  default: 'badge badge-estimated',
};

function SourceBadge({ src }: { src: unknown }) {
  const s = (typeof src === 'string' && src in SOURCE_LABEL ? src : 'default') as AttrSource;
  return (
    <span className={SOURCE_BADGE[s]} style={{ marginLeft: 6, fontSize: 9.5, padding: '1px 5px' }}>
      {SOURCE_LABEL[s]}
    </span>
  );
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function directionLabel(oneway: number): string {
  if (oneway === 1) return 'One-way (as drawn)';
  if (oneway === -1) return 'One-way (against drawing)';
  return 'Two-way';
}

interface LiveLoad {
  edges: number;
  vc: number;
  pcu: number;
  speedRatio: number;
}

/** Live V/C and load on the simulation edges of a segment, refreshed while a simulation runs. */
function useLiveLoad(seg: number | null): LiveLoad | null {
  const [load, setLoad] = useState<LiveLoad | null>(null);
  useEffect(() => {
    if (seg === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    void loadEdgeInventoryLink().then((link) => {
      if (cancelled || !link) return;
      const edges = link.segmentEdges(seg);
      const tick = () => {
        const sim = getActiveSimulation();
        if (!sim || edges.length === 0) {
          setLoad(null);
          return;
        }
        const l = sim.getEdgeLoad();
        let vc = 0;
        let pcu = 0;
        let sr = 1;
        for (const e of edges) {
          vc = Math.max(vc, l.vc[e] ?? 0);
          pcu += l.pcu[e] ?? 0;
          sr = Math.min(sr, l.speedRatio[e] ?? 1);
        }
        setLoad({ edges: edges.length, vc, pcu, speedRatio: sr });
      };
      tick();
      timer = setInterval(tick, 1000);
    });
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [seg]);
  return load;
}

function vcColor(vc: number): string {
  if (vc >= 1) return STATUS.critical;
  if (vc >= 0.85) return STATUS.serious;
  if (vc >= 0.6) return STATUS.warning;
  return STATUS.good;
}

/** MKJI 1997 / PKJI side-friction classes: roadside activity that slows traffic. */
const FRICTION_LABEL: Record<string, string> = {
  VL: 'Very low',
  L: 'Low',
  M: 'Medium (shops, stops)',
  H: 'High (dense frontage, jeepney stops)',
  VH: 'Very high (market street)',
};

type RoadTab = 'overview' | 'details' | 'live' | 'scenario';
/** The tab last picked, so moving from road to road keeps the same view. */
let lastTab: RoadTab | null = null;

/** Overview / Details / Scenario tabs, styled like the barangay and building inspectors' tabs. */
function Tabs({ tabs, tab, onTab }: { tabs: RoadTab[]; tab: RoadTab; onTab: (t: RoadTab) => void }) {
  const label: Record<RoadTab, string> = { overview: 'Overview', details: 'Details', live: 'Live', scenario: 'Scenario' };
  return (
    <div className="insp-tabs segmented-control" role="tablist" aria-label="Road inspector view" style={{ marginBottom: 8 }}>
      {tabs.map((t) => (
        <button key={t} type="button" role="tab" aria-selected={tab === t} className={`segmented-btn ${tab === t ? 'active' : ''}`} onClick={() => onTab(t)}>
          {label[t]}
        </button>
      ))}
    </div>
  );
}

/** The bridges (OSM or inferred) on inventory segment `seg`, from road_inventory.json. */
function useSegmentBridges(seg: number | null): RoadBridge[] {
  const [list, setList] = useState<RoadBridge[]>([]);
  useEffect(() => {
    setList([]);
    if (seg === null) return;
    let alive = true;
    void loadRoadInventory().then((f) => {
      if (alive && f) setList(f.bridges.filter((b) => b.segments.includes(seg)));
    });
    return () => {
      alive = false;
    };
  }, [seg]);
  return list;
}

/** "Lupit River bridge · inferred from a river crossing · ~24 m" */
function bridgeLine(b: RoadBridge): string {
  const over = b.waterway ? ` over ${b.waterway_name || `a ${b.waterway}`}` : '';
  const how = b.src === 'inferred' ? ` · inferred (no OSM bridge tag), span estimated ~${Math.round(b.length_m)} m` : ` · ${Math.round(b.length_m)} m`;
  return `${b.name || 'Unnamed'}${over}${how}`;
}

export function RoadInspector({ props }: { props: Record<string, unknown> }) {
  const isJunction = typeof props.control === 'string';
  const seg = isJunction ? null : num(props.seg);
  const live = useLiveLoad(seg);
  const segBridges = useSegmentBridges(seg);
  const plan = usePlanState();
  const smvFile = useSmvFile();
  const smv = streetSmv(smvFile, isJunction ? null : str(props.name), str(props.brgy));
  // Plan view: the scenario controls for what was clicked
  const planOn = plan.viewActive && plan.scenario !== null && plan.base !== null;
  const canEdit = planOn && (isJunction ? num(props.sim_node) !== null : seg !== null && num(props.sim) !== 0);
  const inSim = isJunction ? num(props.sim_node) !== null : seg !== null && num(props.sim) !== 0;
  const running = inSim && getActiveSimulation() !== null;
  const tabs: RoadTab[] = [
    'overview',
    ...(isJunction ? [] : (['details'] as RoadTab[])),
    ...(running ? (['live'] as RoadTab[]) : []),
    ...(canEdit ? (['scenario'] as RoadTab[]) : []),
  ];
  const [picked, setPicked] = useState<RoadTab | null>(null);
  const wanted = picked ?? lastTab ?? (canEdit ? 'scenario' : 'overview');
  const tab: RoadTab = tabs.includes(wanted) ? wanted : canEdit ? 'scenario' : 'overview';
  const onTab = (t: RoadTab) => {
    lastTab = t;
    setPicked(t);
  };
  const planSection = !planOn ? null : isJunction ? (
    num(props.sim_node) !== null ? <JunctionInspector st={plan} node={num(props.sim_node)} /> : null
  ) : seg !== null && num(props.sim) !== 0 ? (
    <RoadEditor st={plan} segs={plan.picked.includes(seg) ? plan.picked : [seg]} />
  ) : null;

  if (isJunction) {
    const control = str(props.control);
    const legs = num(props.legs);
    const simNode = num(props.sim_node);
    const osmNode = num(props.osm_node);
    return (
      <section className="insp-road" aria-label="Junction">
        {tabs.length > 1 && <Tabs tabs={tabs} tab={tab} onTab={onTab} />}
        {tab === 'live' && num(props.sim_node) !== null && <LiveJunction node={num(props.sim_node)!} />}
        {tab === 'scenario' ? (
          planSection
        ) : tab === 'live' ? null : (
          <>
            <KvTable
              rows={[
                [
                  'Control',
                  <span key="c">
                    <span style={{ color: JUNCTION_CONTROL_COLORS[control] ?? undefined, fontWeight: 600 }}>
                      {control === 'none' ? 'Uncontrolled' : control === 'signal' ? 'Traffic signal' : 'Roundabout'}
                    </span>
                    <SourceBadge src={props.control_src} />
                  </span>,
                ],
                ['Legs', legs ?? '—'],
                ['Highest road', roadClassLabel(str(props.top_class) || 'residential')],
                ['Simulation node', simNode ?? 'Not in the simulation network'],
                [
                  'OSM node',
                  osmNode !== null ? (
                    <a key="o" href={`https://www.openstreetmap.org/node/${osmNode}`} target="_blank" rel="noreferrer">
                      {osmNode} <ExternalLink size={10} />
                    </a>
                  ) : (
                    '—'
                  ),
                ],
              ]}
            />
            {control === 'none' && (
              <p className="insp-chart-note">
                No stop or give-way signs are mapped in OSM here, so "uncontrolled" may simply mean "not surveyed".
              </p>
            )}
          </>
        )}
      </section>
    );
  }

  const hw = str(props.hw) || 'residential';
  const lanes = num(props.lanes);
  const lanesDir = num(props.lanes_dir);
  const oneway = num(props.oneway) ?? 0;
  const capDir = num(props.cap_dir);
  const lengthM = num(props.length_m);
  const width = num(props.width_m);
  const speed = num(props.speed_kmh);
  const paved = num(props.paved);
  const conf = num(props.conf) ?? 0;
  const bridge = num(props.bridge) === 1;
  const tunnel = num(props.tunnel) === 1;
  const way = num(props.way);
  const surface = str(props.surface);
  // Tracks and service roads (sim = 0) are listed but not driven on by the simulation; older tiles have no column.
  const simulated = num(props.sim) !== 0;
  const lanesFwd = num(props.lanes_fwd);
  const lanesBwd = num(props.lanes_bwd);
  const friction = str(props.friction);
  const capFwd = num(props.cap_fwd);
  const capBwd = num(props.cap_bwd);
  const satFlow = num(props.sat_flow_ln);
  const laneWidth = num(props.lane_width_m);
  const subtype = str(props.subtype);

  const rows: Array<Array<React.ReactNode>> = [
    [
      'Class',
      <span key="cl" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <span style={{ width: 14, height: 3, borderRadius: 2, background: roadClassColor(hw) }} aria-hidden="true" />
        {roadClassLabel(hw)}
        {subtype ? ` · ${subtype.replace(/_/g, ' ').replace(/^grade(\d)$/, 'grade $1')}` : ''}
        {str(props.ref) ? ` · route ${str(props.ref)}` : ''}
      </span>,
    ],
    [
      'Jurisdiction',
      <span key="j">
        {JURISDICTION_LABEL[str(props.juris)] ?? '—'}
        <SourceBadge src={props.juris_src} />
      </span>,
    ],
    ['Direction', directionLabel(oneway)],
    [
      'Lanes',
      <span key="l">
        {lanesFwd !== null && lanesBwd !== null
          ? `${lanesFwd}${lanesBwd ? ` + ${lanesBwd}` : ''}${num(props.center_turn) ? ' + centre turn' : ''}${oneway ? ' (one-way)' : ''}`
          : `${lanes ?? '—'}${simulated && lanesDir !== null ? ` (sim uses ${lanesDir} per direction)` : ''}`}
        {laneWidth !== null ? ` · ${laneWidth.toFixed(2)} m each` : ''}
        <SourceBadge src={props.lanes_src} />
      </span>,
    ],
    [
      'Speed limit',
      <span key="s">
        {speed !== null ? `${Math.round(speed)} km/h` : '—'}
        <SourceBadge src={props.speed_src} />
      </span>,
    ],
    [
      'Surface',
      <span key="su">
        {surface === 'unknown' ? 'Unknown' : surface.replace(/_/g, ' ')}
        {paved === 1 && surface !== 'paved' ? ' (paved)' : paved === 0 ? ' (unpaved)' : ''}
        <SourceBadge src={props.surface_src} />
      </span>,
    ],
    [
      'Width',
      <span key="w">
        {width !== null ? `${width.toFixed(1)} m` : '—'}
        <SourceBadge src={props.width_src} />
      </span>,
    ],
    ['Length', lengthM !== null ? (lengthM >= 1000 ? `${(lengthM / 1000).toFixed(2)} km` : `${Math.round(lengthM)} m`) : '—'],
    simulated
      ? [
          'Capacity',
          capFwd !== null && capBwd !== null
            ? `${[capFwd, capBwd].filter((c) => c > 0).map((c) => Math.round(c).toLocaleString()).join(' / ')} pcu/h per direction`
            : capDir !== null
              ? `${Math.round(capDir).toLocaleString()} veh/h per direction`
              : '—',
        ]
      : ['Simulation', 'Not in the traffic simulation (inventory only)'],
  ];
  if (friction) rows.push(['Side friction', `${FRICTION_LABEL[friction] ?? friction}${str(props.area) ? ` · ${str(props.area)} road` : ''}`]);
  if (simulated && satFlow !== null) rows.push(['Signal saturation flow', `${Math.round(satFlow).toLocaleString()} pcu/h of green per lane`]);
  if (str(props.turn_fwd) || str(props.turn_bwd))
    rows.push(['Turn lanes', [str(props.turn_fwd), str(props.turn_bwd)].filter(Boolean).join(' · ').replace(/\|/g, ' | ')]);
  if (str(props.access)) rows.push(['Access', str(props.access)]);
  if (segBridges.length > 0) {
    for (const b of segBridges) rows.push([b.src === 'inferred' ? 'Bridge (inferred)' : 'Bridge', bridgeLine(b)]);
  } else if (bridge || tunnel) {
    rows.push([
      bridge ? 'Bridge' : 'Tunnel',
      `${str(props.bridge_name) || 'Unnamed'}${num(props.layer) ? ` · layer ${num(props.layer)}` : ''}`,
    ]);
  }
  if (num(props.culvert) === 1) rows.push(['Water crossing', 'Culvert (the road crosses a stream, drain or culverted waterway)']);
  if (str(props.sidewalk)) rows.push(['Sidewalk', str(props.sidewalk)]);
  if (str(props.lit)) rows.push(['Street lights', str(props.lit)]);
  if (str(props.brgy)) rows.push(['Barangay', str(props.brgy)]);
  if (smv) rows.push(['Market value, proposed 2028', streetSmvText(smv)]);
  rows.push([
    'Data',
    <span key="d">
      {conf} of 4 key attributes tagged in OSM
      {way !== null && (
        <>
          {' · '}
          <a href={`https://www.openstreetmap.org/way/${way}`} target="_blank" rel="noreferrer">
            way {way} <ExternalLink size={10} />
          </a>
        </>
      )}
    </span>,
  ]);

  const overviewRows = rows.slice(0, 9);
  const detailRows = rows.slice(9);
  return (
    <section className="insp-road" aria-label="Road segment">
      <Tabs tabs={tabs} tab={tab} onTab={onTab} />
      {tab === 'scenario' && planSection}
      {tab === 'live' && seg !== null && <LiveRoad seg={seg} link={plan.link} />}
      {tab === 'details' && <KvTable rows={detailRows} />}
      {tab === 'overview' && live && (
        <div className="metrics-grid" style={{ marginBottom: 8 }}>
          <div className="metric-box">
            <div className="metric-label">Live V/C</div>
            <div className="metric-value" style={{ color: vcColor(live.vc) }}>
              {live.vc.toFixed(2)}
            </div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Speed vs free flow</div>
            <div className="metric-value">{Math.round(live.speedRatio * 100)}%</div>
          </div>
        </div>
      )}
      {tab === 'overview' && <KvTable rows={overviewRows} />}
    </section>
  );
}
