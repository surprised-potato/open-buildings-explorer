import { ChevronDown, ChevronUp, ListTree } from 'lucide-react';
import { useMemo, useState } from 'react';
import { getBuildingLegend, getRoadInventoryLegend, getSocioBuildingLegend, getSocioHeatmapLegend } from '../layers/builtins';
import { getChoroplethLegend } from '../layers/builtins/boundariesLayer';
import { getLensMapLegend, getPartyMapLegend } from '../layers/builtins/lensMapLayer';
import { useBarangays2025, useElections } from './inspector/ElectionPanels';
import { lensMapData, parsePartyChoice, useLensMapProvince } from '../indicators/lensMap';
import { CAT, POI_COLORS } from '../theme/palette';
import { useTwinStore } from '../layers/registry';
import type { LegendItem } from '../layers/types';
import { SITE_CATEGORIES } from '../utils/siteSelection';
import { useLensViewState } from '../indicators/lensViewStore';
import { useBuildingPercentiles } from '../layers/builtins/buildingPercentiles';

export function LegendBar() {
  const {
    layers,
    layerState,
    buildingColorMode,
    barangayChoropleth,
    poiCategoryFilter,
    roadInventoryColorBy,
    socioHeatmapMetric,
    lensMapIndicator,
    theme,
    populationSource,
  } = useTwinStore();
  const buildingPct = useBuildingPercentiles();
  const lensProvince = useLensMapProvince();
  const { colorBy } = useLensViewState();
  const partyPc = layerState['lens-map']?.visible ? parsePartyChoice(lensMapIndicator) : null;
  const elections = useElections(Boolean(partyPc));
  const brgy2025 = useBarangays2025(partyPc?.level === 'barangay');

  const groups = useMemo<Array<{ title: string; items: LegendItem[] }>>(() => {
    const result: Array<{ title: string; items: LegendItem[] }> = [];
    const add = (title: string, list: LegendItem[]) => {
      if (list.length) result.push({ title, items: list });
    };

    if (barangayChoropleth !== 'off') {
      add('Barangay choropleth', getChoroplethLegend(barangayChoropleth, theme));
    }

    const buildingsState = layerState.buildings;
    if (buildingsState?.visible !== false) {
      if (poiCategoryFilter !== 'all') {
        const catMeta = SITE_CATEGORIES.find((c) => c.value === poiCategoryFilter);
        add('Buildings', [
          {
            label: `Filtered: ${catMeta?.label ?? poiCategoryFilter}`,
            color: POI_COLORS[poiCategoryFilter] ?? CAT.orange,
            shape: 'swatch',
          },
        ]);
      } else if (layerState['socio-heatmap']?.visible) {
        add('Buildings', getSocioBuildingLegend(socioHeatmapMetric, theme));
      } else {
        add('Buildings', getBuildingLegend(buildingColorMode, theme, populationSource, colorBy));
      }
    }

    for (const layer of layers) {
      if (layer.id === 'buildings') continue;
      const state = layerState[layer.id];
      if (!state?.visible) continue;

      if (layer.id === 'road-inventory') {
        add(layer.name, getRoadInventoryLegend(roadInventoryColorBy, theme));
      } else if (layer.id === 'lens-map') {
        add(
          layer.name,
          parsePartyChoice(lensMapIndicator)
            ? getPartyMapLegend(lensMapIndicator, elections, theme, brgy2025)
            : getLensMapLegend(lensMapData(lensMapIndicator, lensProvince), theme, colorBy)
        );
      } else if (layer.id === 'socio-heatmap') {
        add(layer.name, getSocioHeatmapLegend(socioHeatmapMetric, theme));
      } else if (layer.category === 'custom') {
        const color = state.style?.fillColor ?? layer.defaultStyle?.fillColor ?? '#0ea5e9';
        add('Custom layers', [{ label: layer.name, color, shape: 'swatch' }]);
      } else if (layer.legend && layer.legend.length > 0) {
        add(layer.name, layer.legend);
      }
    }

    return result;
  }, [
    layers,
    layerState,
    buildingColorMode,
    barangayChoropleth,
    poiCategoryFilter,
    roadInventoryColorBy,
    socioHeatmapMetric,
    lensMapIndicator,
    lensProvince,
    colorBy,
    populationSource,
    buildingPct,
    elections,
    brgy2025,
    theme,
  ]);

  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem('twin.legendOpen') === '1';
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOpen((v) => {
      try {
        localStorage.setItem('twin.legendOpen', v ? '0' : '1');
      } catch {
        // storage blocked: the choice just is not remembered
      }
      return !v;
    });

  if (groups.length === 0) return null;
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <aside className={`hud-legend glass-panel legend-grouped ${open ? 'open' : ''}`} aria-label="Map legend">
      <button type="button" className="legend-toggle" onClick={toggle} aria-expanded={open}>
        <ListTree size={13} aria-hidden="true" />
        <span>Legend</span>
        <span className="legend-count">{total}</span>
        {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronUp size={13} aria-hidden="true" />}
      </button>
      {open && (
        <div className="legend-body">
          {groups.map((g) => (
            <section key={g.title} className="legend-group">
              <h4>{g.title}</h4>
              <div className="legend-items">
                {g.items.map((item, idx) => (
                  <div key={`${item.label}-${idx}`} className="legend-item">
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        width: item.shape === 'line' ? '14px' : '10px',
                        height: item.shape === 'line' ? '3px' : '10px',
                        borderRadius: item.shape === 'circle' ? '999px' : item.shape === 'line' ? '2px' : '3px',
                        backgroundColor: item.color,
                        flexShrink: 0,
                      }}
                    />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </aside>
  );
}
