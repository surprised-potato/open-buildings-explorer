import { MODE_COLORS } from '../../theme/palette';
import type { TwinLayerDefinition } from '../types';

export const mobilityLayer: TwinLayerDefinition = {
  id: 'mobility',
  name: 'Mobility Swarm',
  description:
    'Agent-based Bacolod traveller micro-swarm derived from trafficsim gravity demand and 5-mode routing.',
  category: 'mobility',
  engine: 'deck',
  defaultVisible: true,
  defaultOpacity: 0.95,
  legend: [
    { label: 'Jeepney / bus', color: MODE_COLORS.puv, shape: 'circle' },
    { label: 'Motorcycle', color: MODE_COLORS.motorcycle, shape: 'circle' },
    { label: 'Car', color: MODE_COLORS.car, shape: 'circle' },
    { label: 'Tricycle', color: MODE_COLORS.tricycle, shape: 'circle' },
    { label: 'Walk', color: MODE_COLORS.walk, shape: 'circle' },
  ],
  // Driven directly at 60 FPS via Deck.gl overlayRef in TwinViewport
  buildDeckLayer() {
    return null;
  },
};
