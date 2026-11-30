import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Layers,
  Lightbulb,
  Mountain,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { POWER_GRID_FILTER_OPTIONS } from '../layers/builtins/powerGridLayer';
import { ROAD_INVENTORY_COLOR_OPTIONS } from '../layers/builtins/roadInventoryLayer';
import { SOCIO_HEATMAP_METRICS } from '../layers/builtins/socioHeatmapLayer';
import { Tooltip } from './Tooltip';
import { OpacityScrubber } from './OpacityScrubber';
import type {
  BasemapTheme,
  BuildingClassConfidenceFilter,
  BuildingColorMode,
  DemSource,
  PopulationSource,
  LayerCategory,
  RoadInventoryColorBy,
  SocioHeatmapMetric,
  TwinLayerDefinition,
} from '../layers/types';
import { SATELLITE_SOURCES, setSatelliteSource, useSatelliteSource } from '../utils/satelliteSource';

declare module 'react' {
  interface InputHTMLAttributes<T> {
    switch?: string | boolean;
  }
}

interface LayerDockProps {
  onOpenAddModal: () => void;
  /** Phones: the dock is a bottom sheet that is shown only while this is true. */
  mobileOpen?: boolean;
  onMobileClose?: () => void;
  /** When true, renders directly inside the unified Left Rail without its own outer aside/header. */
  embedded?: boolean;
}

const CATEGORY_LABELS: Record<LayerCategory, string> = {
  base: 'Base & Urban Form',
  infrastructure: 'Infrastructure',
  civic: 'Civic & Heritage',
  environment: 'Environment & Terrain',
  mobility: 'Mobility',
  sensors: 'Sensors',
  custom: 'Custom Overlays',
};

const CATEGORY_ORDER: LayerCategory[] = [
  'base',
  'infrastructure',
  'civic',
  'environment',
  'mobility',
  'sensors',
  'custom',
];

const COLOR_MODES: Array<{ value: BuildingColorMode; label: string; hint: string }> = [
  { value: 'height', label: 'Height', hint: 'Colour buildings by height, from low-rise blue to high-rise red.' },
  {
    value: 'source',
    label: 'Source',
    hint: 'Where each height comes from: measured, from a floor count, or estimated from class and size.',
  },
  { value: 'class', label: 'Class', hint: 'Building use: residential, commercial, civic, industrial and more.' },
  { value: 'clay', label: 'Clay', hint: 'One neutral colour, for looking at form and shadows.' },
  {
    value: 'population',
    label: 'People',
    hint: 'Estimated residents per building. Pick the estimate below: census-matched or WorldPop.',
  },
  {
    value: 'yearBuilt',
    label: 'Year built',
    hint: 'First year the building shows up in satellite imagery (Open Buildings 2.5D, 2016-2023).',
  },
  {
    value: 'electricity',
    label: 'Electricity',
    hint: 'Likely electricity access from night-time satellite light (HREA, 2020). Red = dark and over 1 km from any lit area; a place to check, not a fact.',
  },
  {
    value: 'vehicles',
    label: 'Vehicles',
    hint: 'Estimated share of households with a car: LTO 2021 registrations spread by LGU poverty rates and BIR zonal values (NOSEPT 2022). An estimate, not a count.',
  },
  {
    value: 'poverty',
    label: 'Poverty',
    hint: 'Estimated likelihood a household is below the poverty line: PSA 2018 small-area poverty by LGU, tilted by BIR zonal value inside the LGU. An estimate, not a count.',
  },
];

const POPULATION_SOURCES: Array<{ value: PopulationSource; label: string; hint: string }> = [
  {
    value: 'worldpop',
    label: 'WorldPop',
    hint: "Default: WorldPop 2020 (100 m grid) people in each cell split among that cell's homes. More reliable spatially when barangay borders are approximate.",
  },
  {
    value: 'psa',
    label: 'Census-matched',
    hint: 'PSA 2020 census total of each barangay spread over its homes by floor area. Use when you need barangay sums to match the official census.',
  },
];

const DEM_SOURCES: Array<{ value: DemSource; label: string; kind: 'DSM' | 'DTM'; hint: string }> = [
  {
    value: 'copernicus',
    label: 'GLO-30',
    kind: 'DSM',
    hint: 'Copernicus GLO-30 (30 m DSM): includes buildings and tree canopy (TanDEM-X 2011–2015). Open licence.',
  },
  {
    value: 'fabdem',
    label: 'FABDEM',
    kind: 'DTM',
    hint: 'FABDEM v1-2 (30 m bare-earth DTM): Copernicus GLO-30 with forest canopy and buildings removed via ML (Univ. of Bristol, CC BY-NC-SA).',
  },
  {
    value: 'gedtm30',
    label: 'GEDTM-30',
    kind: 'DTM',
    hint: 'GEDTM-30 (30 m bare-earth ensemble DTM): calibrated against ICESat-2 & GEDI lidar ground shots (OpenGeoHub, CC BY 4.0).',
  },
];

const CONFIDENCE_FILTERS: Array<{
  value: BuildingClassConfidenceFilter;
  label: string;
  hint: string;
}> = [
  { value: 'all', label: 'All', hint: 'Colour every building by its class, including classes that were only inferred.' },
  {
    value: 'hide_inferred',
    label: 'No Inferred',
    hint: 'Grey out buildings whose class was only inferred, not backed by map data.',
  },
  { value: 'verified_only', label: 'Verified', hint: 'Grey out everything except classes confirmed by map tags or verified places.' },
];

function formatSunHour(hour: number): string {
  const wholeHours = Math.floor(hour);
  const mins = Math.round((hour - wholeHours) * 60);
  const hh = String(wholeHours).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

interface RangeSliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (value: number) => void;
}

function RangeSlider({
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: RangeSliderProps) {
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

export function LayerDock({
  onOpenAddModal,
  mobileOpen = false,
  onMobileClose,
  embedded = false,
}: LayerDockProps) {
  const {
    layers,
    layerState,
    buildingColorMode,
    setBuildingColorMode,
    populationSource,
    setPopulationSource,
    demSource,
    setDemSource,
    demVariants,
    buildingConfidenceFilter,
    setBuildingConfidenceFilter,
    powerGridFilters,
    setPowerGridFilter,
    setAllPowerGridFilters,
    roadInventoryColorBy,
    setRoadInventoryColorBy,
    socioHeatmapMetric,
    setSocioHeatmapMetric,
    terrainEnabled,
    setTerrainEnabled,
    terrainExaggeration,
    setTerrainExaggeration,
    sunHour,
    setSunHour,
    googleMapsApiKey,
    setGoogleMapsApiKey,
    theme,
    setTheme,
    toggleLayer,
    setOpacity,
    updateLayerStyle,
    unregisterLayer,
  } = useTwinStore();

  // The basemap to return to when night lights are turned off.
  const lastDayTheme = useRef<Exclude<BasemapTheme, 'night'>>('dark');
  if (theme !== 'night') lastDayTheme.current = theme;

  const [collapsed, setCollapsed] = useState(false);
  const [expandedStyleIds, setExpandedStyleIds] = useState<Record<string, boolean>>({});
  const [keyDraft, setKeyDraft] = useState(googleMapsApiKey);
  const satelliteSource = useSatelliteSource();
  const [layerQuery, setLayerQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  const toggleStyleEditor = (layerId: string) => {
    setExpandedStyleIds((prev) => ({ ...prev, [layerId]: !prev[layerId] }));
  };

  const toggleCategory = (cat: string) => {
    setCollapsedCats((prev) => ({ ...prev, [cat]: !prev[cat] }));
  };

  // The mobility layer is driven by the Simulate view, not the layer list.
  const qNorm = layerQuery.trim().toLowerCase();
  const grouped = CATEGORY_ORDER.filter((category) => category !== 'mobility')
    .map((category) => {
      const allInCat = layers.filter((layer) => layer.category === category);
      const activeCount = allInCat.filter(
        (l) => (layerState[l.id]?.visible ?? l.defaultVisible)
      ).length;
      const items = allInCat.filter((layer) => {
        if (activeOnly && !(layerState[layer.id]?.visible ?? layer.defaultVisible)) return false;
        if (!qNorm) return true;
        return (
          layer.name.toLowerCase().includes(qNorm) ||
          (layer.description ?? '').toLowerCase().includes(qNorm) ||
          category.toLowerCase().includes(qNorm)
        );
      });
      return {
        category,
        label: CATEGORY_LABELS[category],
        items,
        activeCount,
        totalCount: allInCat.length,
      };
    })
    .filter((group) => group.items.length > 0);

  const dockBody = (
    <div className="hud-dock-body scrollable-panel">
      {/* Layer Search & Active Filter */}
      <div className="layer-search-bar">
        <div className="layer-search-input">
          <Search size={13} />
          <input
            type="text"
            value={layerQuery}
            onChange={(e) => setLayerQuery(e.target.value)}
            placeholder="Filter layers…"
            aria-label="Filter map layers"
          />
          {layerQuery && (
            <button type="button" className="icon-btn" onClick={() => setLayerQuery('')} aria-label="Clear filter">
              <X size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          className={`q-btn-xs ${activeOnly ? 'active' : ''}`}
          onClick={() => setActiveOnly((v) => !v)}
          title="Show only active layers"
        >
          Active
        </button>
      </div>

      {/* Building Color Mode */}
          <section>
            <h3 className="section-label">Building Color Mode</h3>
            <div
              className="segmented-control"
              style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2 }}
              role="group"
              aria-label="Building color mode"
            >
              {COLOR_MODES.map((item) => (
                <Tooltip key={item.value} content={item.hint} style={{ display: 'flex' }}>
                  <button
                    type="button"
                    className={`segmented-btn ${
                      buildingColorMode === item.value ? 'active' : ''
                    }`}
                    style={{ flex: 1, whiteSpace: 'nowrap' }}
                    onClick={() => setBuildingColorMode(item.value)}
                    aria-pressed={buildingColorMode === item.value}
                  >
                    {item.label}
                  </button>
                </Tooltip>
              ))}
            </div>

            {(buildingColorMode === 'population' || buildingColorMode === 'electricity') && (
              <div style={{ marginTop: 8 }}>
                <div className="control-row" style={{ marginBottom: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Population estimate</span>
                </div>
                <div
                  className="segmented-control"
                  style={{ width: '100%' }}
                  role="group"
                  aria-label="Population estimate"
                >
                  {POPULATION_SOURCES.map((item) => (
                    <Tooltip key={item.value} content={item.hint} style={{ flex: 1, display: 'flex' }}>
                      <button
                        type="button"
                        className={`segmented-btn ${populationSource === item.value ? 'active' : ''}`}
                        style={{ flex: 1, fontSize: 11 }}
                        onClick={() => setPopulationSource(item.value)}
                        aria-pressed={populationSource === item.value}
                      >
                        {item.label}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>
            )}

            {buildingColorMode === 'class' && (
              <div style={{ marginTop: 8 }}>
                <div className="control-row" style={{ marginBottom: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    Class Confidence
                  </span>
                </div>
                <div
                  className="segmented-control"
                  style={{ width: '100%' }}
                  role="group"
                  aria-label="Building class confidence filter"
                >
                  {CONFIDENCE_FILTERS.map((item) => (
                    <Tooltip key={item.value} content={item.hint} style={{ flex: 1, display: 'flex' }}>
                      <button
                        type="button"
                        className={`segmented-btn ${
                          buildingConfidenceFilter === item.value ? 'active' : ''
                        }`}
                        style={{ flex: 1, fontSize: 11 }}
                        onClick={() => setBuildingConfidenceFilter(item.value)}
                        aria-pressed={buildingConfidenceFilter === item.value}
                      >
                        {item.label}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 3D Terrain & Sun Lighting */}
          <section className="layer-card">
            <div className="layer-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Mountain size={14} style={{ color: 'var(--accent)' }} />
                <span className="layer-title">3D Terrain</span>
              </div>
              <input
                type="checkbox"
                switch=""
                checked={terrainEnabled}
                aria-label="Toggle 3D Terrain"
                onChange={(e) => setTerrainEnabled(e.target.checked)}
              />
            </div>

            <div className="control-row">
              <span>Exaggeration</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                {terrainExaggeration.toFixed(1)}×
              </span>
            </div>
            <RangeSlider
              value={terrainExaggeration}
              min={0}
              max={3}
              step={0.1}
              ariaLabel="Terrain exaggeration"
              onChange={setTerrainExaggeration}
            />

            <div style={{ marginTop: 6 }}>
              <div className="control-row" style={{ marginBottom: 4 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Elevation Model (DEM)
                </span>
                <span className="pill">
                  {DEM_SOURCES.find((d) => d.value === demSource)?.kind ?? 'DSM'}
                </span>
              </div>
              <div
                className="segmented-control"
                style={{ width: '100%' }}
                role="group"
                aria-label="Elevation model source"
              >
                {DEM_SOURCES.map((item) => {
                  const available =
                    item.value === 'copernicus' || Boolean(demVariants[item.value]?.terrarium);
                  return (
                    <Tooltip
                      key={item.value}
                      content={
                        available
                          ? item.hint
                          : `${item.hint} (Loading or data not built yet.)`
                      }
                      style={{ flex: 1, display: 'flex' }}
                    >
                      <button
                        type="button"
                        className={`segmented-btn ${demSource === item.value ? 'active' : ''}`}
                        style={{ flex: 1, fontSize: 11, opacity: available ? 1 : 0.45 }}
                        disabled={!available}
                        onClick={() => setDemSource(item.value)}
                        aria-pressed={demSource === item.value}
                      >
                        {item.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.35 }}>
                {demSource === 'copernicus'
                  ? '30 m surface model (includes buildings & canopy)'
                  : demSource === 'fabdem'
                    ? '30 m bare-earth DTM (trees & buildings removed)'
                    : '30 m bare-earth ensemble DTM (ICESat-2 / GEDI)'}
              </div>
            </div>

            <div
              className="layer-row"
              style={{ marginTop: 4, paddingTop: 6, borderTop: '1px dashed var(--border-subtle)' }}
            >
              <Tooltip
                content={
                  <>
                    <strong>Night lights basemap</strong>
                    NASA Black Marble 2016 (about 500 m), with HREA 2020 settlement lights (30 m) over Negros
                    Occidental. Turn off to go back to the{' '}
                    {lastDayTheme.current} basemap.
                  </>
                }
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'help' }}>
                  <Lightbulb size={14} style={{ color: 'var(--warning)' }} />
                  <span className="layer-title">Night Lights</span>
                </span>
              </Tooltip>
              <input
                type="checkbox"
                switch=""
                checked={theme === 'night'}
                aria-label="Toggle night lights basemap"
                onChange={(e) => setTheme(e.target.checked ? 'night' : lastDayTheme.current)}
              />
            </div>

            <div
              className="control-row"
              style={{ marginTop: 4, paddingTop: 6, borderTop: '1px dashed var(--border-subtle)' }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Sun size={13} style={{ color: 'var(--warning)' }} />
                Sun Time
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                {formatSunHour(sunHour)}
              </span>
            </div>
            <RangeSlider
              value={sunHour}
              min={6}
              max={19}
              step={0.25}
              ariaLabel="Sun time of day"
              onChange={setSunHour}
            />

            <div
              style={{
                marginTop: 6,
                paddingTop: 8,
                borderTop: '1px dashed var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div className="control-row">
                <Tooltip content="Imagery for the Satellite basemap. Google loads Google's satellite tiles directly (no key needed); with a Google Map Tiles API key below, Google uses the official API instead.">
                  <span style={{ cursor: 'help' }}>Satellite Imagery</span>
                </Tooltip>
                <span className="pill">
                  {satelliteSource === 'esri'
                    ? 'Esri (z18 max)'
                    : satelliteSource === 'google-hybrid'
                      ? 'Google Hybrid'
                      : googleMapsApiKey.trim()
                        ? 'Google 2D Tiles API'
                        : 'Google (z20 max)'}
                </span>
              </div>
              <div className="segmented-control" role="group" aria-label="Satellite imagery source">
                {SATELLITE_SOURCES.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    className={`segmented-btn ${satelliteSource === o.value ? 'active' : ''}`}
                    aria-pressed={satelliteSource === o.value}
                    title={o.hint}
                    onClick={() => {
                      setSatelliteSource(o.value);
                      if (theme !== 'satellite') setTheme('satellite');
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  type="password"
                  className="text-input"
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  placeholder="Google Map Tiles API key"
                  aria-label="Google Map Tiles API key"
                  style={{ flex: 1, minWidth: 0, height: 28, fontSize: 11 }}
                />
                <button
                  type="button"
                  className="btn"
                  style={{ height: 28, padding: '0 8px', fontSize: 11 }}
                  onClick={() => setGoogleMapsApiKey(keyDraft.trim())}
                >
                  Save
                </button>
                {googleMapsApiKey.trim() && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ height: 28, padding: '0 6px', fontSize: 11 }}
                    onClick={() => {
                      setKeyDraft('');
                      setGoogleMapsApiKey('');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Layer Groups (Collapsible Accordions) */}
          {grouped.map((group) => {
            const isCatCollapsed = !qNorm && !activeOnly && Boolean(collapsedCats[group.category]);
            return (
              <section key={group.category} className="layer-group">
                <button
                  type="button"
                  className="layer-group-toggle"
                  onClick={() => toggleCategory(group.category)}
                  aria-expanded={!isCatCollapsed}
                >
                  <span className="layer-group-title">
                    {isCatCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span className="section-label" style={{ margin: 0 }}>{group.label}</span>
                  </span>
                  <span className="layer-group-count">
                    {group.activeCount}/{group.totalCount}
                  </span>
                </button>
                {!isCatCollapsed &&
                  group.items.map((layer: TwinLayerDefinition) => {
                const entry = layerState[layer.id] ?? {
                  visible: layer.defaultVisible,
                  opacity: layer.defaultOpacity,
                  style: layer.defaultStyle,
                };
                const styleExpanded = Boolean(expandedStyleIds[layer.id]);
                const activeStyle = entry.style ?? layer.defaultStyle;

                return (
                  <div key={layer.id} className="layer-card">
                    <div className="layer-row">
                      <Tooltip
                        content={
                          layer.description ? (
                            <>
                              <strong>{layer.name}</strong>
                              {layer.description}
                            </>
                          ) : null
                        }
                        style={{ flex: 1 }}
                      >
                        <div className="layer-title" style={{ cursor: layer.description ? 'help' : undefined }}>
                          {layer.name}
                        </div>
                      </Tooltip>
                      {entry.visible && (
                        <Tooltip
                          side="right"
                          content={
                            <>
                              <strong>Opacity</strong>
                              Drag sideways (hold Shift for finer steps), scroll, or use the arrow keys. Double-click
                              to reset to {Math.round(layer.defaultOpacity * 100)}%.
                            </>
                          }
                        >
                          <OpacityScrubber
                            value={entry.opacity}
                            defaultValue={layer.defaultOpacity}
                            label={`${layer.name} opacity`}
                            onChange={(val) => setOpacity(layer.id, val)}
                          />
                        </Tooltip>
                      )}
                      <input
                        type="checkbox"
                        switch=""
                        checked={entry.visible}
                        aria-label={`Toggle ${layer.name}`}
                        onChange={(e) => toggleLayer(layer.id, e.target.checked)}
                      />
                    </div>

                    {entry.visible && (
                      <>

                        {layer.id === 'road-inventory' && (
                          <div
                            style={{
                              marginTop: 6,
                              paddingTop: 6,
                              borderTop: '1px dashed var(--border-subtle)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                            }}
                          >
                            <label htmlFor="road-inventory-color-by" style={{ color: 'var(--text-secondary)' }}>
                              Colour by
                            </label>
                            <select
                              id="road-inventory-color-by"
                              className="select-input"
                              value={roadInventoryColorBy}
                              onChange={(e) => setRoadInventoryColorBy(e.target.value as RoadInventoryColorBy)}
                              style={{ flex: 1, minWidth: 0, fontSize: 11 }}
                            >
                              {ROAD_INVENTORY_COLOR_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {layer.id === 'socio-heatmap' && (
                          <div
                            style={{
                              marginTop: 6,
                              paddingTop: 6,
                              borderTop: '1px dashed var(--border-subtle)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                            }}
                          >
                            <label htmlFor="socio-heatmap-metric" style={{ color: 'var(--text-secondary)' }}>
                              Show
                            </label>
                            <select
                              id="socio-heatmap-metric"
                              className="select-input"
                              value={socioHeatmapMetric}
                              onChange={(e) => setSocioHeatmapMetric(e.target.value as SocioHeatmapMetric)}
                              style={{ flex: 1, minWidth: 0, fontSize: 11 }}
                            >
                              {SOCIO_HEATMAP_METRICS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {layer.id === 'power-grid' && (
                          <div
                            style={{
                              marginTop: 6,
                              paddingTop: 6,
                              borderTop: '1px dashed var(--border-subtle)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 5,
                            }}
                          >
                            <div className="control-row">
                              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                Filter Features
                              </span>
                              <span style={{ display: 'inline-flex', gap: 6, fontSize: 10.5 }}>
                                <button
                                  type="button"
                                  className="btn-ghost"
                                  style={{ padding: '0 4px', fontSize: 10.5, borderRadius: 4 }}
                                  onClick={() => setAllPowerGridFilters(true)}
                                >
                                  All
                                </button>
                                <button
                                  type="button"
                                  className="btn-ghost"
                                  style={{ padding: '0 4px', fontSize: 10.5, borderRadius: 4 }}
                                  onClick={() => setAllPowerGridFilters(false)}
                                >
                                  None
                                </button>
                              </span>
                            </div>
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 1fr',
                                gap: '4px 8px',
                              }}
                              role="group"
                              aria-label="Power grid feature filters"
                            >
                              {POWER_GRID_FILTER_OPTIONS.map((opt) => (
                                <label
                                  key={opt.key}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    fontSize: 11,
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    userSelect: 'none',
                                    minWidth: 0,
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={powerGridFilters[opt.key]}
                                    onChange={(e) =>
                                      setPowerGridFilter(opt.key, e.target.checked)
                                    }
                                    style={{ accentColor: opt.color, margin: 0, cursor: 'pointer' }}
                                  />
                                  <span
                                    style={{
                                      width: 7,
                                      height: 7,
                                      borderRadius: '50%',
                                      backgroundColor: opt.color,
                                      flexShrink: 0,
                                    }}
                                    aria-hidden="true"
                                  />
                                  <span
                                    style={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                    title={opt.label}
                                  >
                                    {opt.label}
                                  </span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {layer.removable && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          paddingTop: 2,
                        }}
                      >
                        <button
                          type="button"
                          className="btn"
                          style={{ height: 26, fontSize: 11 }}
                          onClick={() => toggleStyleEditor(layer.id)}
                          aria-expanded={styleExpanded}
                        >
                          <SlidersHorizontal size={12} />
                          Style
                          {styleExpanded ? (
                            <ChevronUp size={12} />
                          ) : (
                            <ChevronDown size={12} />
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-icon"
                          style={{ width: 26, height: 26 }}
                          onClick={() => unregisterLayer(layer.id)}
                          aria-label={`Remove ${layer.name}`}
                          title="Remove layer"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}

                    {layer.removable && styleExpanded && activeStyle && (
                      <div className="layer-style-editor">
                        <div className="control-row">
                          <label htmlFor={`fill-${layer.id}`}>Fill Color</label>
                          <input
                            id={`fill-${layer.id}`}
                            type="color"
                            value={activeStyle.fillColor}
                            onChange={(e) =>
                              updateLayerStyle(layer.id, {
                                fillColor: e.target.value,
                                lineColor: e.target.value,
                              })
                            }
                            style={{
                              width: 34,
                              height: 24,
                              padding: 0,
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 'var(--radius-xs)',
                              background: 'transparent',
                              cursor: 'pointer',
                            }}
                          />
                        </div>

                        <div className="control-row">
                          <span>Line Width</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                            {activeStyle.lineWidth.toFixed(1)} px
                          </span>
                        </div>
                        <RangeSlider
                          value={activeStyle.lineWidth}
                          min={0.5}
                          max={8}
                          step={0.5}
                          ariaLabel={`${layer.name} line width`}
                          onChange={(val) =>
                            updateLayerStyle(layer.id, { lineWidth: val })
                          }
                        />

                        <div className="control-row">
                          <span>3D Extruded</span>
                          <input
                            type="checkbox"
                            switch=""
                            checked={activeStyle.extruded}
                            aria-label={`Extrude ${layer.name}`}
                            onChange={(e) =>
                              updateLayerStyle(layer.id, {
                                extruded: e.target.checked,
                              })
                            }
                          />
                        </div>

                        {activeStyle.extruded && (
                          <>
                            <label
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                              }}
                            >
                              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                Elevation Property
                              </span>
                              <select
                                className="select-input"
                                value={activeStyle.elevationProperty ?? ''}
                                onChange={(e) =>
                                  updateLayerStyle(layer.id, {
                                    elevationProperty: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">Uniform (10 m × scale)</option>
                                {(layer.numericProperties ?? []).map((prop) => (
                                  <option key={prop} value={prop}>
                                    {prop}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <div className="control-row">
                              <span>Elevation Scale</span>
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                                {activeStyle.elevationScale.toFixed(1)}×
                              </span>
                            </div>
                            <RangeSlider
                              value={activeStyle.elevationScale}
                              min={0.5}
                              max={20}
                              step={0.5}
                              ariaLabel={`${layer.name} elevation scale`}
                              onChange={(val) =>
                                updateLayerStyle(layer.id, { elevationScale: val })
                              }
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
            );
          })}

          <button
            type="button"
            className="btn btn-primary"
            onClick={onOpenAddModal}
            style={{ width: '100%', justifyContent: 'center', marginTop: 2 }}
          >
            <Plus size={14} />
            Add GeoJSON / PMTiles
          </button>
    </div>
  );

  if (embedded) return dockBody;

  return (
    <aside
      className={`hud-dock glass-panel ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
      aria-label="Layers and environment controls"
    >
      <div className="hud-dock-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Layers size={15} style={{ color: 'var(--accent)' }} />
          {!collapsed && (
            <span style={{ fontWeight: 700, fontSize: 13 }}>
              Layers &amp; Scene
            </span>
          )}
        </div>
        <button
          type="button"
          className="btn btn-icon btn-ghost mobile-only"
          onClick={onMobileClose}
          aria-label="Close layers"
        >
          <X size={16} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost desktop-only"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand layer dock' : 'Collapse layer dock'}
          title={collapsed ? 'Expand' : 'Collapse'}
        >
          {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
        </button>
      </div>
      {!collapsed && dockBody}
    </aside>
  );
}
