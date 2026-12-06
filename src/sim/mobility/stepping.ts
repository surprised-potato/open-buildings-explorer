/**
 * Mobility simulation, layer 5 of 6: Advancing the clock: the queue and lane movement models, and refreshing visuals while paused.
 * Layers stack by inheritance (state -> network -> demand -> kinematics -> stepping -> MobilitySimulation);
 * shared state is `protected` so every layer sees it while outside code only sees the public API.
 */
import {
  SIGNAL_GREEN,
} from '../../utils/junctionSignals';
import {
  type MobilityDiurnalState,
  type MobilitySimParams,
  type MobilitySimStats,
} from '../../utils/mobilityTypes';
import {
  AUTO_MIN_AGENTS,
  CONGESTION_EVERY_N_STEPS,
  DEADLOCK_RELEASE_SEC,
  MAJOR_APPROACH_ZONE_M,
  MAX_AGENTS,
  MINOR_YIELD_PATIENCE_SEC,
  MIN_BUMPER_GAP_M,
  MODE_LENGTH_M,
  MAX_TREES_PER_STEP,
  ROUTE_TREE_CYCLE_SEC,
  ROUTE_VARIANTS,
  ROLE_INDEX,
  STOP_LINE_SETBACK_M,
  UNSIGNALIZED_BOX_HEADWAY_SEC,
} from './constants';
import { LANE_MAX_DT_SEC, getAutoAgentCount } from './settings';

/** Largest congestion slow-down while the queue model holds queues explicitly (car-following on). */
const QUEUED_MULT_CAP = 1.5;
import { MobilitySimKinematics } from './kinematics';

export abstract class MobilitySimStepping extends MobilitySimKinematics {
  /** Advance motorised vehicles with the lane engine; respawn finished trips in place. */
  /**
   * The congestion slow-down a vehicle moves with in the queue model. With car-following on, queues are held
   * explicitly (behind the vehicle ahead, at stop lines and give-way lines), so the slow-down, which counts the
   * queued vehicles as load, is capped: otherwise a queue would also drain at an eighth of its speed once it
   * may go, and keep growing until the road locks up.
   */
  protected queueEdgeMult(m: number, eid: number, congestionEnabled: boolean, carFollowing: boolean): number {
    const mult = this.getEffectiveEdgeMult(m, eid, congestionEnabled);
    return carFollowing ? Math.min(mult, QUEUED_MULT_CAP) : mult;
  }

  /**
   * Grow the swarm into new slots at once. With `gentle` (the automatic count, which drifts all day) shrink it
   * gently: travellers above the target keep going until they arrive (then retire, see nextTrip), and the drawn
   * count drops as the top slots empty. Cutting the count straight away hid travellers mid-trip, and growing it
   * again gave their slots new trips, so a followed traveller blinked out or ended early whenever the count
   * wobbled. Without it (a count the user set) the cut is immediate.
   */
  protected resizeSwarm(desired: number, diurnal: MobilityDiurnalState, betaScale: number, congestionEnabled: boolean, gentle: boolean): void {
    this.drawTarget = desired;
    if (desired > this.activeDrawCount) {
      for (let i = this.activeDrawCount; i < desired; i += 1) {
        this.spawnAgent(i, diurnal, betaScale, true, congestionEnabled);
      }
      this.activeDrawCount = desired;
    } else if (!gentle) {
      for (let i = desired; i < this.activeDrawCount; i += 1) {
        this.agentActive[i] = 0;
        this.agentRoutes[i] = null;
        this.laneValid[i] = 0;
      }
      this.activeDrawCount = desired;
    } else {
      let n = this.activeDrawCount;
      while (n > desired && !this.agentActive[n - 1]) n -= 1;
      this.activeDrawCount = n;
    }
    for (let i = 0; i < desired; i += 1) {
      if (!this.agentActive[i]) this.spawnAgent(i, diurnal, betaScale, true, congestionEnabled);
    }
  }

  /** A trip ended: the slot starts a new one, or retires if the swarm is shrinking below it. */
  protected nextTrip(slot: number, diurnal: MobilityDiurnalState, betaScale: number, congestionEnabled: boolean): void {
    if (slot >= this.drawTarget) {
      this.agentActive[slot] = 0;
      this.agentRoutes[slot] = null;
      return;
    }
    this.spawnAgent(slot, diurnal, betaScale, false, congestionEnabled);
  }

  protected runLaneEngine(
    dtSimSec: number,
    diurnal: MobilityDiurnalState,
    params: MobilitySimParams,
    signalsEnabled: boolean,
    signalControlMode: MobilitySimParams['signalControlMode'],
    congestionEnabled: boolean
  ): void {
    const eng = this.ensureLaneEngine();
    const n = this.activeDrawCount;
    eng.scale = this.laneVehicleScale(n);
    for (let i = 0; i < n; i += 1) {
      if (!this.laneValid[i]) this.placeInLane(i, signalsEnabled);
      this.laneCursor0[i] = this.agentEdgeCursor[i];
      this.laneElapsed0[i] = this.agentEdgeElapsedSec[i];
    }
    for (let i = n; i < eng.capacity && i < n + 512; i += 1) if (eng.active[i]) eng.remove(i);
    const sig = this.laneSig!;
    sig.enabled = signalsEnabled;
    const mode = signalControlMode ?? 'adaptive';
    // In-thread the engine advances the signal clocks every substep; with a worker, once per frame here,
    // from the queues in the worker's last snapshot.
    if (!eng.stepsSignals) this.signals.step(dtSimSec, mode, eng.edgeQueuePcu, signalsEnabled);
    const finished = eng.advance(dtSimSec, n, signalsEnabled ? sig : null, (h, q) => this.signals.step(h, mode, q, signalsEnabled));
    for (let i = 0; i < n; i += 1) {
      if (this.agentActive[i] && this.agentMode[i] !== 0) this.syncFromLane(i, signalsEnabled);
    }
    let finishedRoad = 0;
    for (const slot of finished) {
      if (slot >= n) continue;
      finishedRoad += 1;
      this.agentWaitingAtSignal[slot] = 0;
      this.agentBlockedSec[slot] = 0;
      this.nextTrip(slot, diurnal, params.betaScale, congestionEnabled);
      this.agentEdgeCursor[slot] = 0;
      this.agentEdgeElapsedSec[slot] = 0;
      this.placeInLane(slot, signalsEnabled);
    }
    this.edgeQueuePcu.set(eng.edgeQueuePcu);
    // Simulated road-vehicle trips completed per hour (smoothed over about five simulated minutes)
    const rate = (finishedRoad / dtSimSec) * 3600;
    const a = 1 - Math.exp(-dtSimSec / 300);
    this.laneCompletionsPerHour = this.laneCompletionsPerHour > 0 ? this.laneCompletionsPerHour + a * (rate - this.laneCompletionsPerHour) : 0;
  }

  /**
   * Advance all active agents by `dtRealSec * simSpeed` simulated seconds
   * without any per-frame heap allocations in steady state.
   */
  step(
    dtRealSec: number,
    simSpeed: number,
    timeHours: number,
    params: MobilitySimParams
  ): MobilitySimStats {
    const perfStart = performance.now();
    const spawnsStart = this.spawnCounter;
    const diurnal = this.diurnalFor(timeHours);
    this.lastDiurnal = diurnal;
    this.simHours = timeHours;
    const congestionEnabled = params.congestionEnabled ?? true;

    const dtSimSec = Math.max(0, dtRealSec) * Math.max(0, simSpeed);
    const auto = this.live && getAutoAgentCount() && this.getOdSampler() !== null;
    const targetAgents = auto
      ? this.autoTargetAgents(timeHours, dtSimSec)
      : Math.max(0, Math.min(MAX_AGENTS, Math.round(params.targetAgents)));
    const desiredActive = auto
      ? targetAgents
      : Math.max(0, Math.min(MAX_AGENTS, Math.round(targetAgents * diurnal.intensity)));
    this.resizeSwarm(desiredActive, diurnal, params.betaScale, congestionEnabled, Boolean(auto));

    this.lastDtRealSec = Math.max(1 / 120, Math.min(0.1, dtRealSec > 0 ? dtRealSec : 1 / 60));
    const signalsEnabled = params.signalsEnabled ?? true;
    const signalControlMode = params.signalControlMode ?? 'adaptive';
    const highSpeedBlend = dtSimSec > 8 ? Math.min(1, (dtSimSec - 8) / 16) : 0;
    this.lastHighSpeedBlend = highSpeedBlend;

    const useLane =
      this.movementModel === 'lane' && dtSimSec > 0 && dtSimSec <= LANE_MAX_DT_SEC && congestionEnabled && this.dataset.nEdges > 0;
    if (!useLane) this.laneValid.fill(0);
    // In lane mode the engine advances the signal clocks every substep (see runLaneEngine).
    if (!useLane) {
      // Advance junction signal clocks using queues observed in the previous step, then clear
      // per-edge queue accumulators so this step measures fresh waiting queues.
      this.signals.step(dtSimSec, signalControlMode, this.edgeQueuePcu, signalsEnabled);
    }
    this.edgeQueuePcu.fill(0);
    this.edgeDischargedFirst.fill(0);
    this.brakeCount = 0;

    this.tallySimSec += dtSimSec;
    // The all-edge BPR/EMA pass is the costly part: run it every few steps with the
    // accumulated simulated time so the smoothing stays correct.
    this.congAccumDtSec += dtSimSec;
    this.congStepCounter += 1;
    if (
      this.congStepCounter % CONGESTION_EVERY_N_STEPS === 1 ||
      !this.hasCongestionInit ||
      !(params.congestionEnabled ?? true)
    ) {
      this.lastCongestion = this.updateCongestionField(
        this.congAccumDtSec,
        diurnal.intensity,
        params
      );
      this.congAccumDtSec = 0;
    }
    if ((params.congestionEnabled ?? true) && this.dataset.nZones > 0) {
      // re-solve route trees on live times, paced by simulated time (a full cycle every ROUTE_TREE_CYCLE_SEC)
      const slots = this.dataset.nZones * ROUTE_VARIANTS;
      this.treeRefreshAccum = Math.min(MAX_TREES_PER_STEP, this.treeRefreshAccum + (dtSimSec / ROUTE_TREE_CYCLE_SEC) * slots);
      for (let k = 0; k < MAX_TREES_PER_STEP && this.treeRefreshAccum >= 1; k += 1) {
        this.refreshRoutingTree();
        this.treeRefreshAccum -= 1;
      }
    }
    const { congestedEdgeCount, peakVcRatio } = this.lastCongestion;

    const nEdges = this.dataset.nEdges;
    const selectedZoneIdx = this.resolveZoneIndex(params.selectedBarangayName);

    // Monotonic 1D per-edge car-following, signal stop-line, and unsignalized intersection
    // right-of-way pre-pass (zero-alloc).
    if (useLane) this.runLaneEngine(dtSimSec, diurnal, params, signalsEnabled, signalControlMode, congestionEnabled);
    this.laneRan = useLane;
    const useCarFollowing = dtSimSec > 0 && highSpeedBlend < 0.99 && !useLane;
    if (useCarFollowing) {
      const nNodes = this.dataset.nNodes;
      for (let n = 0; n < nNodes; n += 1) {
        if (this.nodeBoxCooldownSec[n] > 0) {
          this.nodeBoxCooldownSec[n] = Math.max(0, this.nodeBoxCooldownSec[n] - dtSimSec);
        }
      }
      this.nodeMajorApproaching.fill(0);
      this.edgeEntryBlockedNext.fill(0);

      let occupiedCount = 0;
      const edgeLenKm = this.dataset.edgeLenKm;
      const edgeDst = this.dataset.edgeDst;
      for (let i = 0; i < this.activeDrawCount; i += 1) {
        this.agentMaxDistM[i] = Infinity;
        this.agentBlockedBySig[i] = 0;
        if (!this.agentActive[i]) continue;
        const m = this.agentMode[i];
        if (!this.modeCongests[m]) continue;
        const route = this.agentRoutes[i];
        if (!route || route.length === 0) continue;
        const cursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
        const eid = route[cursor];
        if (eid >= nEdges) continue;
        if (this.edgeHead[eid] === -1) {
          this.occupiedEdges[occupiedCount] = eid;
          occupiedCount += 1;
        }
        this.agentNextOnEdge[i] = this.edgeHead[eid];
        this.edgeHead[eid] = i;

        // Track moving major-road vehicles approaching an unsignalized junction for yield checks.
        if (
          this.edgeIsMajorApproach[eid] === 1 &&
          this.agentWaitingAtSignal[i] === 0 &&
          cursor + 1 < route.length
        ) {
          const dst = edgeDst[eid];
          if (dst < nNodes && this.nodeInDegree[dst] >= 2) {
            const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
            const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[i] / freeDur));
            const remM = (1 - u) * Math.max(1, edgeLenKm[eid] * 1000);
            if (remM <= MAJOR_APPROACH_ZONE_M) {
              const k = this.nodeMajorApproaching[dst];
              if (k < 2) {
                this.nodeMajorEdge[2 * dst + k] = eid;
                this.nodeMajorNext[2 * dst + k] = route[cursor + 1];
              }
              if (k < 3) this.nodeMajorApproaching[dst] = k + 1;
            }
          }
        }
      }

      for (let o = 0; o < occupiedCount; o += 1) {
        const eid = this.occupiedEdges[o];
        const edgeLenM = Math.max(1, edgeLenKm[eid] * 1000);
        const dstNode = edgeDst[eid];
        let k = 0;
        let cur = this.edgeHead[eid];
        this.edgeHead[eid] = -1;
        while (cur !== -1) {
          const m = this.agentMode[cur];
          const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
          const u = Math.max(0, Math.min(1, this.agentEdgeElapsedSec[cur] / freeDur));
          this.agentPosMScratch[cur] = u * edgeLenM;
          this.edgeAgentsScratch[k] = cur;
          k += 1;
          cur = this.agentNextOnEdge[cur];
        }

        // Insertion sort descending by position along edge (leader first, followers behind).
        for (let a = 1; a < k; a += 1) {
          const keyAgent = this.edgeAgentsScratch[a];
          const keyPos = this.agentPosMScratch[keyAgent];
          let b = a - 1;
          while (
            b >= 0 &&
            (this.agentPosMScratch[this.edgeAgentsScratch[b]] < keyPos ||
              (this.agentPosMScratch[this.edgeAgentsScratch[b]] === keyPos &&
                this.edgeAgentsScratch[b] > keyAgent))
          ) {
            this.edgeAgentsScratch[b + 1] = this.edgeAgentsScratch[b];
            b -= 1;
          }
          this.edgeAgentsScratch[b + 1] = keyAgent;
        }

        const isSignalControlled = signalsEnabled && this.signals.edgeJunctionIdx[eid] >= 0;
        const isSignalRed =
          isSignalControlled && this.signals.edgeSignalState[eid] !== SIGNAL_GREEN;
        const isUnsignalizedJunction =
          !isSignalControlled && dstNode < nNodes && this.nodeInDegree[dstNode] >= 2;
        const stopLineM = Math.max(0.5, edgeLenM - STOP_LINE_SETBACK_M);
        const edgeLanesQ = Math.max(1, Math.min(4, this.dataset.edgeLanes?.[eid] || 1));

        let prevFinalM = Infinity;
        let prevMode = 3;
        let prevStoppedAtSig = false;

        for (let idx = 0; idx < k; idx += 1) {
          const a = this.edgeAgentsScratch[idx];
          const m = this.agentMode[a];
          const curM = this.agentPosMScratch[a];
          const freeDur = this.effectiveEdgeFreeDur(m, eid, signalsEnabled);
          const mult = this.queueEdgeMult(m, eid, congestionEnabled, true);
          const desiredM = curM + ((dtSimSec / mult) / freeDur) * edgeLenM;
          const route = this.agentRoutes[a]!;
          const cursor = this.agentEdgeCursor[a];
          const hasNext = cursor + 1 < route.length;
          const waitSec = this.agentBlockedSec[a];

          let capM = Infinity;
          let stoppedAtSig = false;

          if (idx === 0) {
            if (isSignalRed && hasNext) {
              capM = stopLineM;
              if (desiredM >= stopLineM - 0.5) {
                stoppedAtSig = true;
              }
            } else if (
              hasNext &&
              route[cursor + 1] < nEdges &&
              this.edgeEntryBlocked[route[cursor + 1]] === 1 &&
              waitSec < DEADLOCK_RELEASE_SEC
            ) {
              capM = stopLineM;
              if (desiredM >= stopLineM - 0.5) {
                stoppedAtSig = true;
              }
            } else if (isUnsignalizedJunction && hasNext) {
              // give way only to movements that cross or join this one (not to the other half of the
              // road, or the other carriageway where a divided road splits)
              const nxt = route[cursor + 1];
              const geo = this.junctionGeometry();
              const nMaj = this.nodeMajorApproaching[dstNode];
              let majorConflict = nMaj > 2;
              for (let q = 0; q < nMaj && q < 2 && !majorConflict; q += 1) {
                majorConflict = geo.conflicts(eid, nxt, this.nodeMajorEdge[2 * dstNode + q], this.nodeMajorNext[2 * dstNode + q]);
              }
              const mustYieldToMajor =
                this.edgeIsMajorApproach[eid] === 0 &&
                majorConflict &&
                waitSec < MINOR_YIELD_PATIENCE_SEC;
              const served = this.nodeLastServedEdge[dstNode];
              const servedNext = this.nodeLastServedNext[dstNode];
              const boxBusy =
                this.nodeBoxCooldownSec[dstNode] > 0 &&
                (served < 0 || served === eid || servedNext < 0 || geo.conflicts(eid, nxt, served, servedNext)) &&
                waitSec < MINOR_YIELD_PATIENCE_SEC;
              if (mustYieldToMajor || boxBusy) {
                capM = stopLineM;
                if (desiredM >= stopLineM - 0.5) {
                  stoppedAtSig = true;
                }
              }
            }
          } else {
            // vehicles queue side by side in the approach's lanes, so each lane stores and discharges its share
            const minGapM =
              (0.5 * ((MODE_LENGTH_M[prevMode] ?? 4.5) + (MODE_LENGTH_M[m] ?? 4.5)) + MIN_BUMPER_GAP_M) / edgeLanesQ;
            capM = prevFinalM - minGapM;
            if (desiredM >= capM - 0.5 && prevStoppedAtSig) {
              stoppedAtSig = true;
            }
          }

          // Strictly monotonic: never push a vehicle backward; if already past capM, hold steady.
          const clampedCapM = capM < curM ? curM : capM;
          const finalM = Math.min(desiredM, clampedCapM);

          this.agentMaxDistM[a] = clampedCapM;
          this.agentBlockedBySig[a] = stoppedAtSig ? 1 : 0;

          prevFinalM = finalM;
          prevMode = m;
          prevStoppedAtSig = stoppedAtSig;
        }

        // Spillback / entry-clearance flag written to double buffer so empty edges always unblock.
        this.edgeEntryBlockedNext[eid] = prevFinalM < 6.0 ? 1 : 0;
      }

      this.edgeEntryBlocked.set(this.edgeEntryBlockedNext);
    } else {
      this.edgeEntryBlocked.fill(0);
      this.nodeBoxCooldownSec.fill(0);
    }

    let activeCount = 0;
    let totalTravellers = 0;
    let tripMinSum = 0;
    let tripKmSum = 0;
    let intraCount = 0;
    let motoMultSum = 0;
    let motoAgentCount = 0;
    let queuedAgentsAtSignals = 0;
    let outCount = 0;
    let selHbw = 0;
    let selHbe = 0;
    let selHbo = 0;
    let inCount = 0;
    let cWalk = 0;
    let cMoto = 0;
    let cTrike = 0;
    let cCar = 0;
    let cPuv = 0;
    let tWalk = 0;
    let tMoto = 0;
    let tTrike = 0;
    let tCar = 0;
    let tPuv = 0;
    let pHbw = 0;
    let pHbe = 0;
    let pHbo = 0;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      let route = this.agentRoutes[i];
      if (!this.agentActive[i] || !route || route.length === 0) {
        this.colors[i * 4 + 3] = 0;
        this.radii[i] = 0;
        continue;
      }

      if (useLane && this.agentMode[i] !== 0) {
        if (this.agentWaitingAtSignal[i]) queuedAgentsAtSignals += 1;
      } else if (dtSimSec > 0) {
        const modeIdx = this.agentMode[i];
        let cursor = this.agentEdgeCursor[i];
        let edgeElapsed = this.agentEdgeElapsedSec[i];
        let remRealDt = dtSimSec;
        let finished = false;
        let freeConsumed = 0;
        let waitingAtSig = 0;
        const canGateSignal =
          signalsEnabled &&
          highSpeedBlend < 0.99 &&
          this.modeCongests[modeIdx] === 1;
        const agentPcu = this.modePcu[modeIdx] * this.lastSampleScale;

        while (cursor < route.length && remRealDt > 0) {
          const eid = route[cursor];
          const freeDur = this.effectiveEdgeFreeDur(modeIdx, eid, signalsEnabled);
          const mult = this.queueEdgeMult(modeIdx, eid, congestionEnabled, useCarFollowing);
          const edgeLenM = eid < nEdges ? Math.max(1, this.dataset.edgeLenKm[eid] * 1000) : 50;

          // Apply per-edge car-following & signal stop-line ceiling on the starting edge.
          if (useCarFollowing && cursor === this.agentEdgeCursor[i] && this.modeCongests[modeIdx] === 1) {
            const maxDistM = this.agentMaxDistM[i];
            if (maxDistM < edgeLenM) {
              const curM = Math.max(0, Math.min(edgeLenM, (edgeElapsed / freeDur) * edgeLenM));
              const freeAdvance = remRealDt / mult;
              const desiredM = curM + (freeAdvance / freeDur) * edgeLenM;
              const nextM = Math.max(curM, Math.min(desiredM, maxDistM));
              const nextElapsed = (nextM / edgeLenM) * freeDur;
              freeConsumed += Math.max(0, nextElapsed - edgeElapsed);
              edgeElapsed = nextElapsed;
              if (this.agentBlockedBySig[i] === 1) {
                waitingAtSig = 1;
                this.edgeQueuePcu[eid] += agentPcu;
                this.agentBlockedSec[i] += dtSimSec;
              } else if (nextM - curM < 0.05) {
                this.agentBlockedSec[i] += dtSimSec;
              } else {
                this.agentBlockedSec[i] = 0;
              }
              remRealDt = 0;
              break;
            }
          }

          const remFreeNeeded = Math.max(0, freeDur - edgeElapsed);
          const freeAdvance = remRealDt / mult;

          if (freeAdvance < remFreeNeeded) {
            edgeElapsed += freeAdvance;
            freeConsumed += freeAdvance;
            this.agentBlockedSec[i] = 0;
            remRealDt = 0;
            break;
          }

          // Stop-line gating when crossing a signalized junction (e.g. green saturation cap
          // or entering a second edge in the same step).
          if (
            canGateSignal &&
            cursor + 1 < route.length &&
            eid < nEdges &&
            this.signals.edgeJunctionIdx[eid] >= 0
          ) {
            const aspect = this.signals.edgeSignalState[eid];
            const stopU = Math.max(0.05, 1 - STOP_LINE_SETBACK_M / edgeLenM);
            if (aspect !== SIGNAL_GREEN) {
              const targetElapsed = Math.max(edgeElapsed, freeDur * stopU);
              freeConsumed += Math.max(0, targetElapsed - edgeElapsed);
              edgeElapsed = targetElapsed;
              waitingAtSig = 1;
              this.edgeQueuePcu[eid] += agentPcu;
              this.agentBlockedSec[i] += dtSimSec;
              remRealDt = 0;
              break;
            }
            const budget = this.signals.edgeDischargeBudget[eid];
            if (budget < agentPcu && this.edgeDischargedFirst[eid] !== 0) {
              const targetElapsed = Math.max(edgeElapsed, freeDur * stopU);
              freeConsumed += Math.max(0, targetElapsed - edgeElapsed);
              edgeElapsed = targetElapsed;
              waitingAtSig = 1;
              this.edgeQueuePcu[eid] += agentPcu;
              this.agentBlockedSec[i] += dtSimSec;
              remRealDt = 0;
              break;
            }
            this.signals.edgeDischargeBudget[eid] = Math.max(0, budget - agentPcu);
            this.edgeDischargedFirst[eid] = 1;
          } else if (
            useCarFollowing &&
            this.modeCongests[modeIdx] === 1 &&
            cursor + 1 < route.length &&
            eid < nEdges
          ) {
            const dst = this.dataset.edgeDst[eid];
            if (dst < this.dataset.nNodes && this.nodeInDegree[dst] >= 2) {
              this.nodeBoxCooldownSec[dst] = UNSIGNALIZED_BOX_HEADWAY_SEC;
              this.nodeLastServedEdge[dst] = eid;
              this.nodeLastServedNext[dst] = route[cursor + 1];
            }
          }

          this.agentBlockedSec[i] = 0;
          remRealDt -= remFreeNeeded * mult;
          freeConsumed += remFreeNeeded;
          edgeElapsed = 0;
          cursor += 1;
          if (cursor >= route.length) {
            finished = true;
            break;
          }
        }

        if (finished) {
          this.agentWaitingAtSignal[i] = 0;
          this.agentBlockedSec[i] = 0;
          this.nextTrip(i, diurnal, params.betaScale, congestionEnabled);
          route = this.agentRoutes[i];
          if (!this.agentActive[i] || !route || route.length === 0) {
            this.colors[i * 4 + 3] = 0;
            this.radii[i] = 0;
            continue;
          }
        } else {
          this.agentWaitingAtSignal[i] = waitingAtSig;
          if (waitingAtSig) queuedAgentsAtSignals += 1;
          this.agentEdgeCursor[i] = cursor;
          this.agentEdgeElapsedSec[i] = edgeElapsed;
          this.agentTotalElapsedSec[i] = Math.min(
            this.agentTotalDurSec[i],
            this.agentTotalElapsedSec[i] + freeConsumed
          );
        }
      } else if (this.agentWaitingAtSignal[i]) {
        queuedAgentsAtSignals += 1;
      }

      this.writeAgentPositionAndVisuals(i, params, selectedZoneIdx);

      const m = this.agentMode[i];
      const pax = Math.max(1, this.agentPassengers[i] || 1);
      const activeCursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      const effMult = this.getEffectiveEdgeMult(
        m,
        route[activeCursor],
        congestionEnabled
      );

      activeCount += 1;
      totalTravellers += pax;
      tripMinSum += (this.agentTotalDurSec[i] * effMult) / 60;
      tripKmSum += this.agentTotalDistKm[i];
      if (this.agentOrigZone[i] === this.agentDestZone[i]) intraCount += 1;

      if (this.modeCongests[m]) {
        motoMultSum += effMult;
        motoAgentCount += 1;
      }

      if (m === 0) {
        cWalk += 1;
        tWalk += pax;
      } else if (m === 1) {
        cMoto += 1;
        tMoto += pax;
      } else if (m === 2) {
        cTrike += 1;
        tTrike += pax;
      } else if (m === 3) {
        cCar += 1;
        tCar += pax;
      } else {
        cPuv += 1;
        tPuv += pax;
      }

      const p = this.agentPurpose[i];
      if (p === 0) pHbw += 1;
      else if (p === 1) pHbe += 1;
      else pHbo += 1;

      if (selectedZoneIdx >= 0) {
        if (this.agentOrigZone[i] === selectedZoneIdx) outCount += 1;
        // Purpose mix by where the traveller lives: the home end of the trip, outbound or return.
        const homeZone =
          this.agentOrigRole[i] === ROLE_INDEX.home ? this.agentOrigZone[i] : this.agentDestZone[i];
        if (homeZone === selectedZoneIdx) {
          const pp = this.agentPurpose[i];
          if (pp === 0) selHbw += 1;
          else if (pp === 1) selHbe += 1;
          else selHbo += 1;
        }
        if (this.agentDestZone[i] === selectedZoneIdx) inCount += 1;
      }
    }

    this.prevTotalTravellers = totalTravellers;
    const travelTimeIndex = motoAgentCount > 0 ? motoMultSum / motoAgentCount : 1.0;
    const avgSignalDelaySec = signalsEnabled ? this.computeAvgSignalDelaySec() : 0;

    this.lastStats = {
      activeAgents: activeCount,
      targetAgents,
      totalTravellers,
      phaseLabel: diurnal.phaseLabel,
      modeCounts: {
        walk: cWalk,
        motorcycle: cMoto,
        tricycle: cTrike,
        car: cCar,
        puv: cPuv,
      },
      modeTravellers: {
        walk: tWalk,
        motorcycle: tMoto,
        tricycle: tTrike,
        car: tCar,
        puv: tPuv,
      },
      purposeCounts: {
        hbw: pHbw,
        hbe: pHbe,
        hbo: pHbo,
      },
      avgTripMin: activeCount > 0 ? tripMinSum / activeCount : 0,
      avgTripKm: activeCount > 0 ? tripKmSum / activeCount : 0,
      stepMs: 0,
      spawnsPerStep: 0,
      intraZoneShare: activeCount > 0 ? intraCount / activeCount : 0,
      avgSpeedRatio: 1.0 / Math.max(1.0, travelTimeIndex),
      travelTimeIndex,
      congestedEdgeCount,
      peakVcRatio,
      signalizedJunctionCount: signalsEnabled ? this.signals.getEnabledCount() : 0,
      queuedAgentsAtSignals: signalsEnabled ? queuedAgentsAtSignals : 0,
      avgSignalDelaySec,
      selectedBarangayOutbound: outCount,
      selectedBarangayPurposes: { hbw: selHbw, hbe: selHbe, hbo: selHbo },
      selectedBarangayInbound: inCount,
      loaded: true,
    };

    this.lastStats.stepMs = performance.now() - perfStart;
    this.lastStats.spawnsPerStep = this.spawnCounter - spawnsStart;
    return this.lastStats;
  }

  /**
   * Re-evaluate colors, radii, elevations, and stats without advancing simulation time.
   */
  refreshVisuals(
    params: MobilitySimParams,
    timeHours?: number
  ): MobilitySimStats {
    if (timeHours !== undefined) {
      this.lastDiurnal = this.diurnalFor(timeHours);
    }
    const congestionEnabled = params.congestionEnabled ?? true;
    // the automatic count keeps its last value (step() glides it); otherwise the user's count for this hour
    const auto = this.live && getAutoAgentCount() && this.getOdSampler() !== null && this.lastAutoTarget > 0;
    const targetAgents = Math.max(0, Math.min(MAX_AGENTS, Math.round(params.targetAgents)));
    const desiredActive = auto
      ? Math.max(AUTO_MIN_AGENTS, Math.min(MAX_AGENTS, Math.round(this.lastAutoTarget)))
      : Math.max(0, Math.min(MAX_AGENTS, Math.round(targetAgents * this.lastDiurnal.intensity)));
    this.resizeSwarm(desiredActive, this.lastDiurnal, params.betaScale, congestionEnabled, Boolean(auto));

    const signalsEnabled = params.signalsEnabled ?? true;
    const signalControlMode = params.signalControlMode ?? 'adaptive';
    this.signals.step(0, signalControlMode, this.edgeQueuePcu, signalsEnabled);
    if (!signalsEnabled) {
      this.agentWaitingAtSignal.fill(0);
      this.edgeQueuePcu.fill(0);
    }
    this.brakeCount = 0;

    const { congestedEdgeCount, peakVcRatio } = this.updateCongestionField(
      0,
      this.lastDiurnal.intensity,
      params
    );

    const selectedZoneIdx = this.resolveZoneIndex(params.selectedBarangayName);

    let activeCount = 0;
    let totalTravellers = 0;
    let tripMinSum = 0;
    let tripKmSum = 0;
    let intraCount = 0;
    let motoMultSum = 0;
    let motoAgentCount = 0;
    let outCount = 0;
    let selHbw = 0;
    let selHbe = 0;
    let selHbo = 0;
    let inCount = 0;
    let cWalk = 0;
    let cMoto = 0;
    let cTrike = 0;
    let cCar = 0;
    let cPuv = 0;
    let tWalk = 0;
    let tMoto = 0;
    let tTrike = 0;
    let tCar = 0;
    let tPuv = 0;
    let pHbw = 0;
    let pHbe = 0;
    let pHbo = 0;

    for (let i = 0; i < this.activeDrawCount; i += 1) {
      const route = this.agentRoutes[i];
      if (!this.agentActive[i] || !route || route.length === 0) {
        this.colors[i * 4 + 3] = 0;
        this.radii[i] = 0;
        continue;
      }
      this.writeAgentPositionAndVisuals(i, params, selectedZoneIdx);

      const m = this.agentMode[i];
      const pax = Math.max(1, this.agentPassengers[i] || 1);
      const activeCursor = Math.min(route.length - 1, this.agentEdgeCursor[i]);
      const effMult = this.getEffectiveEdgeMult(
        m,
        route[activeCursor],
        congestionEnabled
      );

      activeCount += 1;
      totalTravellers += pax;
      tripMinSum += (this.agentTotalDurSec[i] * effMult) / 60;
      tripKmSum += this.agentTotalDistKm[i];
      if (this.agentOrigZone[i] === this.agentDestZone[i]) intraCount += 1;

      if (this.modeCongests[m]) {
        motoMultSum += effMult;
        motoAgentCount += 1;
      }

      if (m === 0) {
        cWalk += 1;
        tWalk += pax;
      } else if (m === 1) {
        cMoto += 1;
        tMoto += pax;
      } else if (m === 2) {
        cTrike += 1;
        tTrike += pax;
      } else if (m === 3) {
        cCar += 1;
        tCar += pax;
      } else {
        cPuv += 1;
        tPuv += pax;
      }

      const p = this.agentPurpose[i];
      if (p === 0) pHbw += 1;
      else if (p === 1) pHbe += 1;
      else pHbo += 1;

      if (selectedZoneIdx >= 0) {
        if (this.agentOrigZone[i] === selectedZoneIdx) outCount += 1;
        // Purpose mix by where the traveller lives: the home end of the trip, outbound or return.
        const homeZone =
          this.agentOrigRole[i] === ROLE_INDEX.home ? this.agentOrigZone[i] : this.agentDestZone[i];
        if (homeZone === selectedZoneIdx) {
          const pp = this.agentPurpose[i];
          if (pp === 0) selHbw += 1;
          else if (pp === 1) selHbe += 1;
          else selHbo += 1;
        }
        if (this.agentDestZone[i] === selectedZoneIdx) inCount += 1;
      }
    }

    this.prevTotalTravellers = totalTravellers;
    const travelTimeIndex = motoAgentCount > 0 ? motoMultSum / motoAgentCount : 1.0;

    this.lastStats = {
      activeAgents: activeCount,
      targetAgents,
      totalTravellers,
      phaseLabel: this.lastDiurnal.phaseLabel,
      modeCounts: {
        walk: cWalk,
        motorcycle: cMoto,
        tricycle: cTrike,
        car: cCar,
        puv: cPuv,
      },
      modeTravellers: {
        walk: tWalk,
        motorcycle: tMoto,
        tricycle: tTrike,
        car: tCar,
        puv: tPuv,
      },
      purposeCounts: {
        hbw: pHbw,
        hbe: pHbe,
        hbo: pHbo,
      },
      avgTripMin: activeCount > 0 ? tripMinSum / activeCount : 0,
      avgTripKm: activeCount > 0 ? tripKmSum / activeCount : 0,
      stepMs: 0,
      spawnsPerStep: 0,
      intraZoneShare: activeCount > 0 ? intraCount / activeCount : 0,
      avgSpeedRatio: 1.0 / Math.max(1.0, travelTimeIndex),
      travelTimeIndex,
      congestedEdgeCount,
      peakVcRatio,
      signalizedJunctionCount: signalsEnabled ? this.signals.getEnabledCount() : 0,
      queuedAgentsAtSignals: signalsEnabled ? this.countQueuedAgents() : 0,
      avgSignalDelaySec: signalsEnabled ? this.computeAvgSignalDelaySec() : 0,
      selectedBarangayOutbound: outCount,
      selectedBarangayPurposes: { hbw: selHbw, hbe: selHbe, hbo: selHbo },
      selectedBarangayInbound: inCount,
      loaded: true,
    };

    return this.lastStats;
  }
}
