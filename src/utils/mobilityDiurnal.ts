/** 24-hour demand profile for the mobility simulation: intensity, production->attraction share, phase label. */
import type { MobilityDiurnalState, MobilityPhaseLabel, MobilityPurposeId } from './mobilityTypes';

interface DiurnalKnot {
  hour: number;
  hbw: number;
  hbe: number;
  hbo: number;
}

const DIURNAL_KNOTS: readonly DiurnalKnot[] = [
  { hour: 0.0, hbw: 0.32, hbe: 0.30, hbo: 0.42 },
  { hour: 5.0, hbw: 0.55, hbe: 0.60, hbo: 0.50 },
  { hour: 7.5, hbw: 0.85, hbe: 0.88, hbo: 0.55 },
  { hour: 10.5, hbw: 0.68, hbe: 0.70, hbo: 0.52 },
  { hour: 12.5, hbw: 0.50, hbe: 0.50, hbo: 0.50 },
  { hour: 15.0, hbw: 0.32, hbe: 0.28, hbo: 0.48 },
  { hour: 17.5, hbw: 0.15, hbe: 0.12, hbo: 0.45 },
  { hour: 20.5, hbw: 0.20, hbe: 0.16, hbo: 0.42 },
  { hour: 22.0, hbw: 0.25, hbe: 0.22, hbo: 0.42 },
  { hour: 24.0, hbw: 0.32, hbe: 0.30, hbo: 0.42 },
];

export function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Compute 24-hour Bacolod diurnal demand intensity, production->attraction share,
 * and rush/off-peak phase label.
 */
export function getDiurnalState(timeHours: number): MobilityDiurnalState {
  const h = ((timeHours % 24) + 24) % 24;

  const amPeak = Math.exp(-0.5 * ((h - 7.5) / 1.45) ** 2);
  const midPeak = Math.exp(-0.5 * ((h - 12.5) / 1.8) ** 2);
  const pmPeak = Math.exp(-0.5 * ((h - 17.5) / 1.65) ** 2);
  const intensity = Math.max(
    0.08,
    Math.min(1.0, 0.1 + 0.88 * amPeak + 0.45 * midPeak + 0.85 * pmPeak)
  );

  let k0 = DIURNAL_KNOTS[0];
  let k1 = DIURNAL_KNOTS[DIURNAL_KNOTS.length - 1];
  for (let i = 0; i < DIURNAL_KNOTS.length - 1; i += 1) {
    if (h >= DIURNAL_KNOTS[i].hour && h <= DIURNAL_KNOTS[i + 1].hour) {
      k0 = DIURNAL_KNOTS[i];
      k1 = DIURNAL_KNOTS[i + 1];
      break;
    }
  }
  const span = Math.max(1e-6, k1.hour - k0.hour);
  const w = smoothstep((h - k0.hour) / span);

  const paShare: Record<MobilityPurposeId, number> = {
    hbw: k0.hbw + (k1.hbw - k0.hbw) * w,
    hbe: k0.hbe + (k1.hbe - k0.hbe) * w,
    hbo: k0.hbo + (k1.hbo - k0.hbo) * w,
  };

  let phaseLabel: MobilityPhaseLabel;
  if (h >= 5.5 && h < 10.0) {
    phaseLabel = 'AM Rush';
  } else if (h >= 10.0 && h < 15.5) {
    phaseLabel = 'Midday';
  } else if (h >= 15.5 && h < 20.5) {
    phaseLabel = 'PM Rush';
  } else {
    phaseLabel = 'Night';
  }

  return { intensity, paShare, phaseLabel };
}
