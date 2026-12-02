import { MapPin } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getActiveSimulation, getAutoAgentCount, getPreferredMovementModel, setAutoAgentCount, setPreferredMovementModel } from '../utils/mobilitySim';
import { useTwinStore } from '../layers/registry';
import {
  MOBILITY_MODE_HEX,
  MOBILITY_PURPOSE_LABELS,
  type MobilityBarangayFilter,
  type MobilityColorMode,
  type MobilityModeId,
  type MobilityPurposeId,
  type SignalControlMode,
} from '../utils/mobilityTypes';
import { CAT, PURPOSE_COLORS } from '../theme/palette';
import { POP_LABEL } from '../utils/censusSource';

const MODE_CHIP_ITEMS: Array<{
  id: MobilityModeId;
  label: string;
  color: string;
  title: string;
}> = [
  {
    id: 'puv',
    label: 'Jeepney/Bus',
    color: MOBILITY_MODE_HEX.puv,
    title: '15–20 passengers per vehicle · 2.0 PCU · Shared carriageway',
  },
  {
    id: 'motorcycle',
    label: 'Motorcycle',
    color: MOBILITY_MODE_HEX.motorcycle,
    title: '1–2 riders · 0.4 PCU · Lane-filtering (65% delay)',
  },
  {
    id: 'car',
    label: 'Car',
    color: MOBILITY_MODE_HEX.car,
    title: '1–3 passengers · 1.0 PCU · Shared carriageway',
  },
  {
    id: 'tricycle',
    label: 'Tricycle',
    color: MOBILITY_MODE_HEX.tricycle,
    title: '1–4 passengers · 0.6 PCU · Arterial ban >55 km/h',
  },
  {
    id: 'walk',
    label: 'Walk',
    color: MOBILITY_MODE_HEX.walk,
    title: 'Separate sidewalk · 0 PCU · Uncongested 4.5 km/h',
  },
];

const COLOR_MODE_OPTIONS: Array<{ value: MobilityColorMode; label: string }> = [
  { value: 'mode', label: 'Mode' },
  { value: 'speed', label: 'Traffic Speed' },
];

const SIGNAL_MODE_OPTIONS: Array<{ value: SignalControlMode; label: string }> = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'adaptive', label: 'Adaptive' },
];

const BARANGAY_FLOW_OPTIONS: Array<{
  value: MobilityBarangayFilter;
  label: string;
}> = [
  { value: 'all', label: 'All' },
  { value: 'from', label: 'From' },
  { value: 'to', label: 'To' },
  { value: 'both', label: 'Both' },
];

const PURPOSE_ITEMS: Array<{
  id: MobilityPurposeId;
  color: string;
}> = [
  { id: 'hbw', color: PURPOSE_COLORS.hbw },
  { id: 'hbe', color: PURPOSE_COLORS.hbe },
  { id: 'hbo', color: PURPOSE_COLORS.hbo },
];

interface MobilityRangeSliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (value: number) => void;
}

function MobilityRangeSlider({
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: MobilityRangeSliderProps) {
  const ref = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty('--control-value', String(value));
    el.style.setProperty('--attr-min', String(min));
    el.style.setProperty('--attr-max', String(max));
  }, [value, min, max]);

  return (
    <input
      ref={ref}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => {
        const next = Number(e.target.value);
        e.currentTarget.style.setProperty('--control-value', String(next));
        e.currentTarget.style.setProperty('--attr-min', String(min));
        e.currentTarget.style.setProperty('--attr-max', String(max));
        onChange(next);
      }}
    />
  );
}

export function MobilityTabPanel({
  onFitBounds,
}: {
  onFitBounds?: (bbox: [number, number, number, number]) => void;
}) {
  const {
    selectedBarangayName,
    setSelectedBarangayName,
    barangayAnalytics,
    barangays,
    mobilityAgentCount,
    setMobilityAgentCount,
    mobilityEnabledModes,
    toggleMobilityMode,
    mobilityBarangayFilter,
    setMobilityBarangayFilter,
    mobilityCongestionEnabled,
    setMobilityCongestionEnabled,
    mobilityCongestionLoad,
    setMobilityCongestionLoad,
    mobilityColorMode,
    setMobilityColorMode,
    mobilityShowCongestedRoads,
    setMobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    setMobilitySignalsEnabled,
    mobilitySignalControlMode,
    setMobilitySignalControlMode,
    mobilityShowSignals,
    setMobilityShowSignals,
    mobilityStats,
  } = useTwinStore();
  const [autoAgents, setAutoAgents] = useState(() => getAutoAgentCount());

  const totalTravellers = mobilityStats.totalTravellers || mobilityStats.activeAgents;
  const totalModeTravellers = MODE_CHIP_ITEMS.reduce(
    (sum, item) => sum + (mobilityStats.modeTravellers?.[item.id] ?? mobilityStats.modeCounts[item.id] ?? 0),
    0
  );
  const selectedZone = useMemo(
    () =>
      selectedBarangayName
        ? getActiveSimulation()?.dataset.meta.zones.find((z) => z.name === selectedBarangayName) ?? null
        : null,
    [selectedBarangayName, mobilityStats.loaded]
  );
  const totalSelectedPurposes = PURPOSE_ITEMS.reduce(
    (sum, item) => sum + (mobilityStats.selectedBarangayPurposes?.[item.id] ?? 0),
    0
  );
  const totalPurposeAgents = PURPOSE_ITEMS.reduce(
    (sum, item) => sum + (mobilityStats.purposeCounts[item.id] ?? 0),
    0
  );
  const tti = mobilityStats.travelTimeIndex ?? 1.0;
  const speedRatio = mobilityStats.avgSpeedRatio ?? 1.0;
  const losGrade =
    !mobilityCongestionEnabled || speedRatio >= 0.85
      ? 'A'
      : speedRatio >= 0.7
        ? 'B'
        : speedRatio >= 0.55
          ? 'C'
          : speedRatio >= 0.4
            ? 'D'
            : speedRatio >= 0.3
              ? 'E'
              : 'F';
  const ttiColor =
    !mobilityCongestionEnabled || tti < 1.1
      ? 'var(--success)'
      : tti < 1.35
        ? 'var(--warning)'
        : 'var(--danger)';

  const [telemetryHistory, setTelemetryHistory] = useState<
    Array<{ tti: number; queued: number }>
  >([]);

  useEffect(() => {
    if (!mobilityStats.loaded) return;
    setTelemetryHistory((prev) => {
      const next = [
        ...prev,
        {
          tti: mobilityStats.travelTimeIndex ?? 1.0,
          queued: mobilityStats.queuedAgentsAtSignals ?? 0,
        },
      ];
      return next.length > 48 ? next.slice(next.length - 48) : next;
    });
  }, [mobilityStats]);

  const sparklinePaths = useMemo(() => {
    if (telemetryHistory.length < 2) return null;
    const w = 220;
    const h = 34;
    const maxTti = Math.max(1.5, ...telemetryHistory.map((p) => p.tti));
    const maxQ = Math.max(10, ...telemetryHistory.map((p) => p.queued));
    const n = telemetryHistory.length - 1;
    const ttiPts = telemetryHistory
      .map((p, i) => {
        const x = (i / n) * w;
        const y = h - 3 - ((Math.max(1, p.tti) - 1) / Math.max(0.1, maxTti - 1)) * (h - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const qPts = telemetryHistory
      .map((p, i) => {
        const x = (i / n) * w;
        const y = h - 3 - (p.queued / maxQ) * (h - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    return { ttiPts, qPts, w, h };
  }, [telemetryHistory]);

  return (
    <>
      <section className="metrics-grid">
        <div className="metric-box">
          <div className="metric-label">Travellers Moved</div>
          <div className="metric-value" style={{ fontSize: 13 }}>
            {totalTravellers.toLocaleString()}
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                color: 'var(--text-muted)',
              }}
            >
              {' '}
              ({mobilityStats.activeAgents.toLocaleString()} units)
            </span>
          </div>
        </div>

        <div className="metric-box">
          <div className="metric-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Traffic Delay (TTI)</span>
            {mobilityStats.loaded && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '1px 4px',
                  borderRadius: 4,
                  background: 'rgba(148, 163, 184, 0.16)',
                  color: ttiColor,
                }}
              >
                LoS {losGrade}
              </span>
            )}
          </div>
          <div className="metric-value" style={{ fontSize: 13, color: ttiColor }}>
            {mobilityStats.loaded ? `${tti.toFixed(2)}×` : '—'}
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                color: 'var(--text-muted)',
              }}
            >
              {' '}
              · {mobilityStats.avgTripMin > 0 ? `${mobilityStats.avgTripMin.toFixed(1)}m` : ''}
            </span>
          </div>
        </div>

        <div className="metric-box">
          <div className="metric-label">Jammed Links</div>
          <div className="metric-value" style={{ fontSize: 13 }}>
            {mobilityCongestionEnabled ? mobilityStats.congestedEdgeCount.toLocaleString() : '0'}
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                color: 'var(--text-muted)',
              }}
            >
              {' '}
              V/C≥0.85
            </span>
          </div>
        </div>

        <div className="metric-box">
          <div className="metric-label">Peak Link V/C</div>
          <div className="metric-value" style={{ fontSize: 13 }}>
            {mobilityCongestionEnabled ? `${mobilityStats.peakVcRatio.toFixed(2)}` : 'Free-flow'}
          </div>
        </div>

        {selectedBarangayName && (
          <div className="metric-box" style={{ gridColumn: '1 / -1' }}>
            <div className="metric-label">{selectedBarangayName} Out/In</div>
            <div className="metric-value" style={{ fontSize: 13 }}>
              {mobilityStats.selectedBarangayOutbound.toLocaleString()}
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  color: 'var(--text-muted)',
                }}
              >
                {' '}
                / {mobilityStats.selectedBarangayInbound.toLocaleString()}
              </span>
            </div>
          </div>
        )}
      </section>

      <section className="layer-card">
        <div className="layer-row">
          <span style={{ fontWeight: 600, fontSize: 12 }}>
            Road Congestion (BPR)
          </span>
          <input
            type="checkbox"
            switch=""
            checked={mobilityCongestionEnabled}
            aria-label="Toggle road congestion physics"
            onChange={(e) => setMobilityCongestionEnabled(e.target.checked)}
          />
        </div>

        <div className="layer-row">
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Show Congested Roads
          </span>
          <input
            type="checkbox"
            switch=""
            checked={mobilityShowCongestedRoads}
            disabled={!mobilityCongestionEnabled}
            aria-label="Toggle congested road ribbons"
            onChange={(e) => setMobilityShowCongestedRoads(e.target.checked)}
          />
        </div>

        <LaneModelToggle disabled={!mobilityCongestionEnabled} />

        <div className="control-row" style={{ marginTop: 2 }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Color By</span>
          <div className="segmented-control" role="group" aria-label="Particle color mode">
            {COLOR_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`segmented-btn ${mobilityColorMode === opt.value ? 'active' : ''}`}
                aria-pressed={mobilityColorMode === opt.value}
                onClick={() => setMobilityColorMode(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div
          className="control-row"
          style={{
            marginTop: 4,
            paddingTop: 8,
            borderTop: '1px dashed var(--border-subtle)',
          }}
        >
          <span style={{ fontWeight: 600 }}>Traffic Demand Load</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
            {mobilityCongestionLoad.toFixed(1)}×
          </span>
        </div>
        <MobilityRangeSlider
          value={mobilityCongestionLoad}
          min={0.5}
          max={2.0}
          step={0.1}
          ariaLabel="Traffic demand load scale"
          onChange={setMobilityCongestionLoad}
        />
        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
          Jeepney = 15–20 pax (2.0 PCU) · Walk = separate sidewalk (0 PCU)
        </span>
      </section>

      <section className="layer-card">
        <div className="layer-row">
          <span style={{ fontWeight: 600, fontSize: 12 }}>
            Junction Signals (N-Way)
          </span>
          <input
            type="checkbox"
            switch=""
            checked={mobilitySignalsEnabled}
            aria-label="Toggle N-way junction signals"
            onChange={(e) => setMobilitySignalsEnabled(e.target.checked)}
          />
        </div>

        <div className="layer-row">
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Show Signal Heads
          </span>
          <input
            type="checkbox"
            switch=""
            checked={mobilityShowSignals}
            disabled={!mobilitySignalsEnabled}
            aria-label="Toggle signal head markers on map"
            onChange={(e) => setMobilityShowSignals(e.target.checked)}
          />
        </div>

        <div className="control-row" style={{ marginTop: 2 }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Timing</span>
          <div className="segmented-control" role="group" aria-label="Signal timing mode">
            {SIGNAL_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={!mobilitySignalsEnabled}
                className={`segmented-btn ${mobilitySignalControlMode === opt.value ? 'active' : ''}`}
                aria-pressed={mobilitySignalControlMode === opt.value}
                onClick={() => setMobilitySignalControlMode(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 6,
            marginTop: 6,
            paddingTop: 6,
            borderTop: '1px dashed var(--border-subtle)',
            fontSize: 11,
          }}
        >
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>Junctions</div>
            <div style={{ fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {mobilitySignalsEnabled ? mobilityStats.signalizedJunctionCount : 0}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>At Red</div>
            <div style={{ fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {mobilitySignalsEnabled ? mobilityStats.queuedAgentsAtSignals : 0}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>Avg Delay</div>
            <div style={{ fontWeight: 600, fontFamily: 'var(--font-mono)' }}>
              {mobilitySignalsEnabled ? `${mobilityStats.avgSignalDelaySec.toFixed(0)}s` : '0s'}
            </div>
          </div>
        </div>

        {sparklinePaths && (
          <div style={{ marginTop: 4 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 9.5,
                color: 'var(--text-muted)',
                marginBottom: 2,
              }}
            >
              <span style={{ color: CAT.blue }}>— TTI Trend</span>
              <span style={{ color: CAT.red }}>— Red-Light Queue</span>
            </div>
            <svg
              viewBox={`0 0 ${sparklinePaths.w} ${sparklinePaths.h}`}
              width="100%"
              height={34}
              role="img"
              aria-label="Live traffic delay and red-light queue trend"
              style={{
                display: 'block',
                background: 'rgba(15, 23, 42, 0.35)',
                borderRadius: 6,
                border: '1px solid var(--border-subtle)',
              }}
            >
              <polyline
                fill="none"
                stroke={CAT.red}
                strokeWidth="1.4"
                strokeOpacity="0.85"
                points={sparklinePaths.qPts}
              />
              <polyline
                fill="none"
                stroke={CAT.blue}
                strokeWidth="1.6"
                points={sparklinePaths.ttiPts}
              />
            </svg>
          </div>
        )}

        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
          Click any junction marker on the map to inspect N-way phases or edit timing.
        </span>
      </section>

      <section className="layer-card">
        <h3 className="section-label" style={{ margin: 0 }}>
          Mode Filter Chips (Person Share)
        </h3>
        <div className="choropleth-pills" role="group" aria-label="Travel mode filters">
          {MODE_CHIP_ITEMS.map((item) => {
            const enabled = Boolean(mobilityEnabledModes[item.id]);
            const paxCount =
              mobilityStats.modeTravellers?.[item.id] ?? mobilityStats.modeCounts[item.id] ?? 0;
            const sharePct =
              totalModeTravellers > 0
                ? Math.round((paxCount / totalModeTravellers) * 100)
                : 0;

            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                className={`pill pill-btn mobility-mode-chip ${
                  enabled ? 'active-pill' : ''
                }`}
                aria-pressed={enabled}
                onClick={() => toggleMobilityMode(item.id)}
                style={!enabled ? { opacity: 0.55 } : undefined}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    backgroundColor: item.color,
                    border:
                      item.id === 'walk'
                        ? '1px solid var(--border-strong)'
                        : undefined,
                    flexShrink: 0,
                  }}
                />
                <span>{item.label}</span>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10.5,
                    opacity: 0.9,
                  }}
                >
                  {sharePct}%
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="layer-card">
        <div className="control-row">
          <span style={{ fontWeight: 600 }}>Agent Swarm Scale</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
            {autoAgents ? mobilityStats.targetAgents.toLocaleString() : mobilityAgentCount.toLocaleString()}
          </span>
        </div>
        <div className="layer-row">
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Automatic (from the travel model)</span>
          <input
            type="checkbox"
            switch=""
            checked={autoAgents}
            aria-label="Size the agent swarm from the travel model"
            onChange={(e) => {
              setAutoAgents(e.target.checked);
              setAutoAgentCount(e.target.checked);
            }}
          />
        </div>
        {!autoAgents && (
          <MobilityRangeSlider
            value={mobilityAgentCount}
            min={2000}
            max={60000}
            step={1000}
            ariaLabel="Agent swarm scale"
            onChange={setMobilityAgentCount}
          />
        )}

        <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: '6px 0 0' }}>
          Trips come from the province travel model (four-step: trip generation by age, gravity distribution,
          nested-logit mode choice, hourly profiles), including commuters entering and leaving at the town&apos;s
          boundary roads.{' '}
          {autoAgents
            ? 'Automatic: about one agent per real vehicle or walker on the road (trips per hour times trip time), so a city gets many more agents than a small town and the count follows the hour. Capped at 60,000; above that each agent stands for more vehicles.'
            : 'The agent count sets the sample size at the morning peak; other hours follow the model.'}
        </p>

        <div className="metrics-grid" style={{ marginTop: 8 }}>
          <div className="metric-box">
            <div className="metric-label">Mean Trip Length</div>
            <div className="metric-value" style={{ fontSize: 12.5 }}>
              {mobilityStats.avgTripKm > 0 ? `${mobilityStats.avgTripKm.toFixed(1)} km` : '—'}
            </div>
            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              From the travel model's matrices
            </div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Sim Cost</div>
            <div className="metric-value" style={{ fontSize: 12.5 }}>
              {mobilityStats.stepMs > 0 ? `${mobilityStats.stepMs.toFixed(1)} ms/step` : '—'}
            </div>
            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              {mobilityStats.spawnsPerStep} new trips this step
            </div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Within One Barangay</div>
            <div className="metric-value" style={{ fontSize: 12.5 }}>
              {mobilityStats.activeAgents > 0
                ? `${(mobilityStats.intraZoneShare * 100).toFixed(0)}%`
                : '—'}
            </div>
          </div>
        </div>
      </section>

      <section className="layer-card">
        <div className="control-row">
          <h3 className="section-label" style={{ margin: 0 }}>
            Barangay O/D Flow Filter
          </h3>
          {selectedBarangayName && (
            <span
              className="pill active-pill"
              style={{
                fontSize: 10.5,
                maxWidth: 150,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              title={selectedBarangayName}
            >
              <MapPin size={10} style={{ flexShrink: 0 }} />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {selectedBarangayName}
              </span>
            </span>
          )}
        </div>

        <select
          className="text-input"
          style={{ width: '100%', marginBottom: 8 }}
          aria-label="Barangay for origin-destination filter"
          value={selectedBarangayName ?? ''}
          onChange={(e) => {
            const name = e.target.value || null;
            setSelectedBarangayName(name);
            // Choosing a barangay should have an immediate effect: default to showing both directions.
            if (name && mobilityBarangayFilter === 'all') setMobilityBarangayFilter('both');
            const b = name ? barangays.find((x) => x.name === name) : undefined;
            if (b && onFitBounds) onFitBounds(b.bbox);
            if (!name) setMobilityBarangayFilter('all');
          }}
        >
          <option value="">Choose a barangay…</option>
          {(barangayAnalytics?.barangays ?? [])
            .map((b) => b.name)
            .sort((a, b) => a.localeCompare(b))
            .map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
        </select>

        <div
          className="segmented-control"
          style={{ width: '100%' }}
          role="group"
          aria-label="Barangay origin-destination flow filter"
        >
          {BARANGAY_FLOW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={!selectedBarangayName}
              className={`segmented-btn ${
                mobilityBarangayFilter === opt.value ? 'active' : ''
              }`}
              style={{ flex: 1 }}
              aria-pressed={mobilityBarangayFilter === opt.value}
              onClick={() => setMobilityBarangayFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {(!selectedBarangayName || mobilityBarangayFilter !== 'all') && (
          <p
            style={{
              margin: 0,
              fontSize: 11,
              color: 'var(--text-muted)',
              lineHeight: 1.35,
            }}
          >
            {selectedBarangayName
              ? 'Orange dots leave this barangay, cyan dots arrive, yellow stay inside it; all other trips are hidden. Choose All to show everything.'
              : 'Pick a barangay above (or click one on the map). Orange dots leave it, cyan dots arrive, yellow stay inside it; everything else hides.'}
          </p>
        )}
      </section>

      <section className="layer-card">
        <div className="control-row">
          <h3 className="section-label" style={{ margin: 0 }}>
            Trip Purpose Breakdown
          </h3>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              color: 'var(--text-muted)',
            }}
          >
            {totalPurposeAgents.toLocaleString()}
          </span>
        </div>

        <div className="stacked-bar" aria-hidden="true">
          {PURPOSE_ITEMS.map((item) => {
            const count = mobilityStats.purposeCounts[item.id] ?? 0;
            const widthPct =
              totalPurposeAgents > 0 ? (count / totalPurposeAgents) * 100 : 0;
            return (
              <span
                key={item.id}
                style={{
                  width: `${widthPct}%`,
                  background: item.color,
                }}
                title={`${MOBILITY_PURPOSE_LABELS[item.id]}: ${count.toLocaleString()}`}
              />
            );
          })}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {PURPOSE_ITEMS.map((item) => {
            const count = mobilityStats.purposeCounts[item.id] ?? 0;
            const sharePct =
              totalPurposeAgents > 0
                ? Math.round((count / totalPurposeAgents) * 100)
                : 0;
            return (
              <div key={item.id} className="control-row" style={{ fontSize: 11.5 }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      backgroundColor: item.color,
                      flexShrink: 0,
                    }}
                  />
                  <span>{MOBILITY_PURPOSE_LABELS[item.id]}</span>
                </span>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    color: 'var(--text-primary)',
                  }}
                >
                  {count.toLocaleString()}{' '}
                  <span style={{ color: 'var(--text-muted)' }}>({sharePct}%)</span>
                </span>
              </div>
            );
          })}
        </div>

        {selectedBarangayName && (
          <div className="purpose-local">
            <div className="control-row">
              <h4 className="section-label" style={{ margin: 0 }}>
                Residents of {selectedBarangayName}
              </h4>
              {selectedZone?.area_type && (
                <span className="pill" title="Area type from the barangay classifier">
                  {selectedZone.area_type.label}
                </span>
              )}
            </div>
            {PURPOSE_ITEMS.map((item) => {
              const live = mobilityStats.selectedBarangayPurposes?.[item.id] ?? 0;
              // A few trips say little: show the live share only once the sample is meaningful.
              const liveSharePct = totalSelectedPurposes >= 20 ? Math.round((live / totalSelectedPurposes) * 100) : null;
              const expected = selectedZone?.purpose_mix?.[item.id];
              const cityPct =
                totalPurposeAgents > 0
                  ? Math.round(((mobilityStats.purposeCounts[item.id] ?? 0) / totalPurposeAgents) * 100)
                  : null;
              return (
                <div key={item.id} className="control-row" style={{ fontSize: 11.5 }}>
                  <span>{MOBILITY_PURPOSE_LABELS[item.id]}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                    {expected !== undefined ? `${Math.round(expected * 100)}%` : '–'}
                    <span style={{ color: 'var(--text-muted)' }}>
                      {' '}expected · now {liveSharePct === null ? '–' : `${liveSharePct}%`} · city {cityPct ?? '–'}%
                    </span>
                  </span>
                </div>
              );
            })}
            <p style={{ margin: 0, fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.35 }}>
              Expected mix comes from residents&apos; age ({POP_LABEL}) and Cebu household survey trip rates; the
              age-to-purpose split is an assumption.
            </p>
          </div>
        )}
      </section>
    </>
  );
}

/**
 * Lane-level vehicles (IDM car-following, lane changes, motorcycles filtering, give-way, jeepney stops) or the
 * simpler single-file queue model. Fast-forward always uses the queue model.
 */
function LaneModelToggle({ disabled }: { disabled: boolean }) {
  const [lane, setLane] = useState(() => getPreferredMovementModel() === 'lane');
  return (
    <>
      <div className="layer-row">
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Lane-level vehicles</span>
        <input
          type="checkbox"
          switch=""
          checked={lane}
          disabled={disabled}
          aria-label="Toggle lane-level vehicle movement"
          onChange={(e) => {
            setLane(e.target.checked);
            setPreferredMovementModel(e.target.checked ? 'lane' : 'queue');
          }}
        />
      </div>
      <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '2px 0 6px' }}>
        {lane
          ? 'Vehicles follow each other in lanes, change lanes for turns, motorcycles filter between cars, side streets give way and jeepneys stop at the kerb. Above about 4 simulated seconds per frame the simple queue model takes over.'
          : 'Vehicles move single file with speeds from a congestion curve.'}
      </p>
    </>
  );
}
