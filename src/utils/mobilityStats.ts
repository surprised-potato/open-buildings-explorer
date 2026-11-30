import type { MobilitySimStats } from './mobilityTypes';

/** Combine per-LGU simulation stats into a single viewport summary. */
export function aggregateMobilityStats(statsList: MobilitySimStats[]): MobilitySimStats {
  if (statsList.length === 1) return statsList[0];
  const modeCounts = { puv: 0, motorcycle: 0, car: 0, tricycle: 0, walk: 0 };
  const modeTravellers = { puv: 0, motorcycle: 0, car: 0, tricycle: 0, walk: 0 };
  const purposeCounts = { hbw: 0, hbe: 0, hbo: 0 };
  const selectedBarangayPurposes = { hbw: 0, hbe: 0, hbo: 0 };

  let activeAgents = 0;
  let targetAgents = 0;
  let totalTravellers = 0;
  let stepMs = 0;
  let spawnsPerStep = 0;
  let congestedEdgeCount = 0;
  let peakVcRatio = 0;
  let signalizedJunctionCount = 0;
  let queuedAgentsAtSignals = 0;
  let selectedBarangayOutbound = 0;
  let selectedBarangayInbound = 0;
  let loaded = false;
  let wAvgTripMin = 0;
  let wAvgTripKm = 0;
  let wIntraZoneShare = 0;
  let wAvgSpeedRatio = 0;
  let wTravelTimeIndex = 0;
  let wAvgSignalDelaySec = 0;

  for (const s of statsList) {
    const w = s.activeAgents;
    activeAgents += w;
    targetAgents += s.targetAgents;
    totalTravellers += s.totalTravellers;
    stepMs += s.stepMs;
    spawnsPerStep += s.spawnsPerStep;
    congestedEdgeCount += s.congestedEdgeCount;
    if (s.peakVcRatio > peakVcRatio) peakVcRatio = s.peakVcRatio;
    signalizedJunctionCount += s.signalizedJunctionCount;
    queuedAgentsAtSignals += s.queuedAgentsAtSignals;
    selectedBarangayOutbound += s.selectedBarangayOutbound;
    selectedBarangayInbound += s.selectedBarangayInbound;
    if (s.loaded) loaded = true;

    wAvgTripMin += s.avgTripMin * w;
    wAvgTripKm += s.avgTripKm * w;
    wIntraZoneShare += s.intraZoneShare * w;
    wAvgSpeedRatio += s.avgSpeedRatio * w;
    wTravelTimeIndex += s.travelTimeIndex * w;
    wAvgSignalDelaySec += s.avgSignalDelaySec * w;

    for (const k of ['puv', 'motorcycle', 'car', 'tricycle', 'walk'] as const) {
      modeCounts[k] += s.modeCounts[k];
      modeTravellers[k] += s.modeTravellers[k];
    }
    for (const k of ['hbw', 'hbe', 'hbo'] as const) {
      purposeCounts[k] += s.purposeCounts[k];
      selectedBarangayPurposes[k] += s.selectedBarangayPurposes[k];
    }
  }

  const denom = activeAgents > 0 ? activeAgents : 1;
  const fallbackN = statsList.length || 1;
  return {
    activeAgents,
    targetAgents,
    totalTravellers,
    phaseLabel: statsList[0]?.phaseLabel ?? 'Night',
    modeCounts,
    modeTravellers,
    purposeCounts,
    avgTripMin: activeAgents > 0 ? wAvgTripMin / denom : statsList.reduce((a, b) => a + b.avgTripMin, 0) / fallbackN,
    avgTripKm: activeAgents > 0 ? wAvgTripKm / denom : statsList.reduce((a, b) => a + b.avgTripKm, 0) / fallbackN,
    stepMs,
    spawnsPerStep,
    intraZoneShare: activeAgents > 0 ? wIntraZoneShare / denom : 0,
    avgSpeedRatio: activeAgents > 0 ? wAvgSpeedRatio / denom : 1,
    travelTimeIndex: activeAgents > 0 ? wTravelTimeIndex / denom : 1,
    congestedEdgeCount,
    peakVcRatio,
    signalizedJunctionCount,
    queuedAgentsAtSignals,
    avgSignalDelaySec: activeAgents > 0 ? wAvgSignalDelaySec / denom : 0,
    selectedBarangayOutbound,
    selectedBarangayInbound,
    selectedBarangayPurposes,
    loaded,
  };
}
