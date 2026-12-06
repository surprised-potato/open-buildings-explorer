/**
 * Map palette: a slim, icon-only tool strip for the lenses and map layers. Every name and
 * description lives in a hover tooltip; detailed layer and scene settings open in a flyout.
 */
import {
  BedDouble,
  Building2,
  ClipboardList,
  Construction,
  Droplets,
  Eye,
  FileJson,
  Flag,
  Flame,
  GraduationCap,
  Landmark,
  Layers,
  Lightbulb,
  LightbulbOff,
  Users,
  Map as MapIcon,
  Moon,
  Play,
  Satellite,
  Sun,
  MapPin,
  Mountain,
  MountainSnow,
  Plus,
  RotateCcw,
  Route,
  Signpost,
  SlidersHorizontal,
  Thermometer,
  Spline,
  SquareDashed,
  SquarePlus,
  TrafficCone,
  Triangle,
  Waves,
  X,
  Zap,
  ZapOff,
  Bus,
  type LucideIcon,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { BuildingLensPicker, LensMapPicker } from './LensMapPicker';
import { measureIconComponent, type IconComponent } from '../indicators/icons';
import type { LensId } from '../indicators/registry';
import {
  BUILDING_LENSES,
  LENS_TIERS,
  LENS_VIEWS,
  buildingLensForSector,
  lensTierLabel,
  lensesForTier,
  sectorForTier,
} from '../indicators/lensViews';
import { setLensTier, toggleLensPalette, useLensViewState, type LensTier } from '../indicators/lensViewStore';
import { useLensViewActions } from './useLensViews';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTwinStore } from '../layers/registry';
import type { BasemapTheme, LayerCategory, TwinLayerDefinition } from '../layers/types';
import { SOCIO_HEATMAP_METRICS } from '../layers/builtins/heatMetrics';
import type { SocioHeatmapMetric } from '../layers/types';
import { ROAD_INVENTORY_COLOR_OPTIONS } from '../layers/builtins/roadInventoryLayer';
import type { RoadInventoryColorBy } from '../layers/types';
import { loadRoadInventory } from '../utils/roadInventory';
import { BUILDING_TOOLS, useBuildingTools } from './BuildingDrawToolbar';
import { LayerDock } from './LayerDock';
import { Tooltip } from './Tooltip';

const LAYER_ICONS: Record<string, LucideIcon> = {
  base: MapIcon,
  buildings: Building2,
  boundaries: SquareDashed,
  'lgu-boundary': Flag,
  campuses: GraduationCap,
  'dem-contours': Spline,
  'dem-relief': Mountain,
  'dem-slope': Triangle,
  'hazard-surge': Waves,
  landmarks: MapPin,
  'new-building-sites': SquarePlus,
  'poi-heatmap': Flame,
  'power-grid': Zap,
  'power-projects': Construction,
  'records-overlay': ClipboardList,
  'road-inventory': Route,
  roads: Signpost,
  scenario: TrafficCone,
  terrain: MountainSnow,
  transit: Bus,
  'unelectrified-clusters': ZapOff,
  watershed: Droplets,
};

const CATEGORY_ICONS: Record<LayerCategory, LucideIcon> = {
  base: MapIcon,
  infrastructure: Route,
  civic: Landmark,
  environment: Mountain,
  mobility: Bus,
  sensors: Zap,
  custom: FileJson,
};

/** Mutually exclusive elevation overlays, in click order. The 3D terrain mesh is its own layer. */
const ELEVATION_VIEWS: Array<{ id: string; label: string; hint: string; icon: LucideIcon }> = [
  { id: 'dem-relief', label: 'Relief tint', hint: 'Colour the ground by height: coastal plains to foothills.', icon: Mountain },
  { id: 'dem-slope', label: 'Slope', hint: 'Colour the ground by steepness, flat basins to ridges.', icon: Triangle },
  { id: 'dem-contours', label: 'Contours', hint: 'Contour lines every 5 m with 25 m index labels.', icon: Spline },
];
const TINTS = ['dem-relief', 'dem-slope'];
/** One icon per heatmap metric; the metric table itself (labels, units, colour stops) is in heatMetrics.ts. */
const HEAT_ICONS: Record<SocioHeatmapMetric, LucideIcon> = {
  res: Users,
  dark: LightbulbOff,
  bed: BedDouble,
};
const ELEVATION_LAYERS = ['terrain', ...ELEVATION_VIEWS.map((v) => v.id)];
/** The plain network and the detailed inventory share one Roads icon. */
const ROAD_LAYERS = ['roads', 'road-inventory'];

const BUILT_LAYERS = ['buildings', 'boundaries', 'lgu-boundary', 'base', 'landmarks', 'poi-heatmap', 'new-building-sites'];
const UTILITY_LAYERS = ['power-grid', 'unelectrified-clusters', 'watershed', 'hazard-surge'];
/** Every layer the palette places itself (in a group or a popup); the rest are "Other layers". */
const GROUPED_LAYERS = new Set([
  ...BUILT_LAYERS,
  ...UTILITY_LAYERS,
  ...ELEVATION_LAYERS,
  ...ROAD_LAYERS,
  'transit',
  'scenario',
  'records-overlay',
  'mobility',
  'socio-heatmap',
  'lens-map',
]);

interface PaletteButtonProps {
  icon: LucideIcon | IconComponent;
  tip: ReactNode;
  label: string;
  active?: boolean;
  accent?: string;
  pressed?: boolean;
  expanded?: boolean;
  /** A section header (Lenses, Layers): takes a whole row of the two-column palette. */
  wide?: boolean;
  onClick: () => void;
}

function PaletteButton({ icon: Icon, tip, label, active, accent, pressed, expanded, wide, onClick }: PaletteButtonProps) {
  return (
    <Tooltip content={tip} side="right" className={wide ? 'palette-wide' : undefined}>
      <button
        type="button"
        className={`palette-btn ${accent ? 'tinted' : ''} ${active ? 'active' : ''}`}
        style={accent ? ({ '--palette-accent': accent } as CSSProperties) : undefined}
        aria-label={label}
        aria-pressed={pressed}
        aria-expanded={expanded}
        onClick={onClick}
      >
        <Icon size={17} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

function tipText(title: string, body?: ReactNode) {
  return body ? (
    <>
      <strong>{title}</strong>
      {body}
    </>
  ) : (
    title
  );
}

const THEMES: Array<{ value: BasemapTheme; label: string; hint: string; Icon: LucideIcon }> = [
  { value: 'dark', label: 'Dark', hint: 'Dark street map (CARTO)', Icon: Moon },
  { value: 'light', label: 'Light', hint: 'Light street map (CARTO)', Icon: Sun },
  { value: 'satellite', label: 'Satellite', hint: 'Satellite imagery (Google, Google Hybrid or Esri; pick the source in Layer settings)', Icon: Satellite },
];

interface PalettePopupProps {
  icon: LucideIcon | IconComponent;
  label: string;
  tip: ReactNode;
  active?: boolean;
  accent?: string;
  children: ReactNode;
  /** Controlled: the popup is open (with onOpenChange). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Replaces the plain open/close toggle on click (the popup is still placed beside the icon). */
  onActivate?: () => void;
}

/** A palette icon that opens a small popup beside it (above it on phones). Rendered in a portal because the palette scrolls. */
function PalettePopup({ icon, label, tip, active, accent, children, open: openProp, onOpenChange, onActivate }: PalettePopupProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    const next = typeof v === 'function' ? v(open) : v;
    if (onOpenChange) onOpenChange(next);
    else setOwnOpen(next);
  };
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!ref.current?.contains(t) && !t?.closest('.palette-popup')) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  return (
    <div className="palette-elev" ref={ref}>
      <PaletteButton
        icon={icon}
        label={label}
        tip={open ? null : tip}
        active={active || open}
        accent={accent}
        pressed={accent ? Boolean(active) : undefined}
        expanded={open}
        onClick={() => {
          const r = ref.current?.getBoundingClientRect();
          if (r) {
            const phone = window.innerWidth <= 900;
            setPos(
              phone ? { left: r.left + r.width / 2, top: r.top } : { left: r.right + 10, top: r.top + r.height / 2 }
            );
          }
          if (onActivate) onActivate();
          else setOpen((v) => !v);
        }}
      />
      {open &&
        pos &&
        createPortal(
          <div className="palette-popup glass-panel" role="group" aria-label={label} style={{ left: pos.left, top: pos.top }}>
            {children}
          </div>,
          document.body
        )}
    </div>
  );
}

interface MapPaletteProps {
  onNotify: (msg: string) => void;
  onOpenAddModal: () => void;
  /** Phones: the palette is a strip above the bottom nav, shown only while this is true. */
  mobileOpen: boolean;
}

export function MapPalette({ onNotify, onOpenAddModal, mobileOpen }: MapPaletteProps) {
  const {
    layers,
    layerState,
    toggleLayer,
    terrainEnabled,
    setTerrainEnabled,
    theme,
    setTheme,
    roadInventoryColorBy,
    setRoadInventoryColorBy,
    socioHeatmapMetric,
    setSocioHeatmapMetric,
  } = useTwinStore();
  const [hasInventory, setHasInventory] = useState(false);
  useEffect(() => {
    let live = true;
    void loadRoadInventory()
      .then((f) => live && setHasInventory(Boolean(f)))
      .catch(() => live && setHasInventory(false));
    return () => {
      live = false;
    };
  }, []);
  const { activeView } = useTwinStore();
  const buildingTools = useBuildingTools();
  const { activeLensId, buildingLens, tier, paletteOpen: lensPaletteOpen } = useLensViewState();
  const { enterLens, enterBuildingLens, exitLens } = useLensViewActions(onNotify);
  /** Open flyout: a sector lens id, or "building:<mode>". */
  const [flyoutLens, setFlyoutLens] = useState<string | null>(null);
  const leave = () => {
    setFlyoutLens(null);
    exitLens();
  };
  /** Switch level; with a lens on, open the matching lens at the new level. */
  const pickTier = (t: LensTier) => {
    setFlyoutLens(null);
    if (!activeLensId && !buildingLens) return setLensTier(t);
    if (t === tier) return;
    if (t === 'building') enterBuildingLens(buildingLensForSector(activeLensId));
    else void enterLens(sectorForTier({ lens: activeLensId, building: buildingLens }, t), t);
  };
  const [layersOpen, setLayersOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const lastDayTheme = useRef<Exclude<BasemapTheme, 'night'>>('dark');
  if (theme !== 'night') lastDayTheme.current = theme;

  // Close the settings flyout on Escape.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSettingsOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen]);

  const isVisible = (l: TwinLayerDefinition) => layerState[l.id]?.visible ?? l.defaultVisible;
  // Logical groups, top to bottom: map surface, built environment, roads and mobility, utilities and hazards,
  // field data and editing. Layers not named here (custom uploads, new built-ins) land in "Other layers".
  const layerById = new Map(layers.map((l) => [l.id, l]));
  const layerButtons = (ids: string[]) =>
    ids.map((id) => {
      const layer = layerById.get(id);
      if (!layer) return null;
      const on = isVisible(layer);
      return (
        <PaletteButton
          key={layer.id}
          icon={LAYER_ICONS[layer.id] ?? CATEGORY_ICONS[layer.category]}
          label={`${on ? 'Hide' : 'Show'} ${layer.name}`}
          tip={tipText(layer.name, layer.description)}
          active={on}
          pressed={on}
          onClick={() => toggleLayer(layer.id, !on)}
        />
      );
    });
  const otherLayers = layers.filter((l) => !GROUPED_LAYERS.has(l.id));

  // One Elevation icon opens a small popup of toggles. Relief and slope are both full-ground tints, so
  // turning one on turns the other off; contours are lines and combine with either.
  const elevOn = (id: string) => Boolean(layerState[id]?.visible);
  const anyElevation = ELEVATION_VIEWS.some((v) => elevOn(v.id));
  const setElevation = (id: string, on: boolean) => {
    if (on && TINTS.includes(id)) for (const t of TINTS) if (t !== id) toggleLayer(t, false);
    toggleLayer(id, on);
  };
  const simulating = Boolean(layerState.mobility?.visible);
  const showBuildingTools = activeView === 'questions' || activeView === 'explore';
  // Roads: the detailed inventory replaces the plain network while it is on, so roads are never drawn twice.
  const networkOn = layers.some((l) => l.id === 'roads') && Boolean(layerState.roads?.visible ?? true);
  const inventoryOn = Boolean(layerState['road-inventory']?.visible);
  const roadMode: 'off' | 'network' | 'inventory' = inventoryOn ? 'inventory' : networkOn ? 'network' : 'off';
  const setRoadMode = (mode: 'off' | 'network' | 'inventory') => {
    toggleLayer('roads', mode === 'network');
    toggleLayer('road-inventory', mode === 'inventory');
  };
  // The heatmap and the building colours follow one metric: pick it here, "Off" hides the heatmap.
  const heatLayer = layerById.get('socio-heatmap');
  const heatOn = Boolean(layerState['socio-heatmap']?.visible);
  const heatInfo = SOCIO_HEATMAP_METRICS.find((m) => m.value === socioHeatmapMetric);
  const setHeat = (metric: SocioHeatmapMetric | 'off') => {
    if (metric === 'off') {
      toggleLayer('socio-heatmap', false);
      return;
    }
    setSocioHeatmapMetric(metric);
    toggleLayer('socio-heatmap', true);
  };
  const themeEntry = THEMES.find((t) => t.value === theme);
  const terrainLayer = layers.find((l) => l.id === 'terrain');

  return (
    <div ref={wrapRef} className={`map-palette-wrap ${mobileOpen ? 'mobile-open' : ''}`}>
      <nav className="map-palette glass-panel" aria-label="Map palette">
        {/* Lenses */}
        <PaletteButton
          wide
          icon={Eye}
          label="Lenses"
          tip={tipText(
            'Lenses (I)',
            'Pick a lens to colour the map by one of its indicators, with the buildings and layers that go with it. Normal view brings your earlier layers back.'
          )}
          active={lensPaletteOpen}
          expanded={lensPaletteOpen}
          onClick={toggleLensPalette}
        />
        {lensPaletteOpen && (
          <div className="palette-tiers palette-wide" role="radiogroup" aria-label="Lens level">
            {LENS_TIERS.map((t) => (
              <Tooltip key={t.id} content={tipText(`${t.label} lenses`, t.tip)} side="right">
                <button
                  type="button"
                  role="radio"
                  aria-checked={tier === t.id}
                  className={`palette-tier ${tier === t.id ? 'active' : ''}`}
                  onClick={() => pickTier(t.id)}
                >
                  {t.id === 'lgu' ? 'LGU' : t.id === 'barangay' ? 'Brgy' : 'Bldg'}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        {lensPaletteOpen && tier !== 'building' && (
          <div className="palette-group" role="group" aria-label={`${tier === 'lgu' ? 'LGU' : 'Barangay'} lenses`}>
            {lensesForTier(tier).map((lens) => {
              const on = activeLensId === lens.id;
              const view = LENS_VIEWS[lens.id];
              const label = lensTierLabel(lens, tier);
              return (
                <PalettePopup
                  key={lens.id}
                  icon={view.icon}
                  label={label}
                  tip={tipText(label, lens.description)}
                  accent={view.accent}
                  active={on}
                  open={flyoutLens === lens.id}
                  onOpenChange={(v) => setFlyoutLens(v ? lens.id : null)}
                  onActivate={() => {
                    if (!on) {
                      void enterLens(lens.id as LensId, tier);
                      setFlyoutLens(lens.id);
                    } else setFlyoutLens(flyoutLens === lens.id ? null : lens.id);
                  }}
                >
                  <LensMapPicker lens={lens.id} tier={tier} onClose={leave} />
                </PalettePopup>
              );
            })}
          </div>
        )}
        {lensPaletteOpen && tier === 'building' && (
          <div className="palette-group" role="group" aria-label="Building lenses">
            {BUILDING_LENSES.map((b) => {
              const on = buildingLens === b.mode;
              const key = `building:${b.mode}`;
              return (
                <PalettePopup
                  key={b.mode}
                  icon={measureIconComponent(`b-${b.mode}`)}
                  label={`Buildings: ${b.label}`}
                  tip={tipText(`Buildings: ${b.label}`, b.hint)}
                  accent={b.accent}
                  active={on}
                  open={flyoutLens === key}
                  onOpenChange={(v) => setFlyoutLens(v ? key : null)}
                  onActivate={() => {
                    if (!on) {
                      enterBuildingLens(b.mode);
                      setFlyoutLens(key);
                    } else setFlyoutLens(flyoutLens === key ? null : key);
                  }}
                >
                  <BuildingLensPicker
                    mode={b.mode}
                    onPick={(m) => {
                      enterBuildingLens(m);
                      setFlyoutLens(`building:${m}`);
                    }}
                    onClose={leave}
                  />
                </PalettePopup>
              );
            })}
          </div>
        )}
        {lensPaletteOpen && (activeLensId || buildingLens) && (
          <PaletteButton
            icon={RotateCcw}
            label="Normal view"
            tip={tipText('Normal view', 'Leave the lens and bring back your earlier layers and building colours.')}
            onClick={leave}
          />
        )}

        <div className="palette-sep" />

        {/* Layers */}
        <PaletteButton
          wide
          icon={Layers}
          label="Layers"
          tip={tipText('Layers', 'Click a layer icon to show or hide it. Hover for what it shows.')}
          active={layersOpen}
          expanded={layersOpen}
          onClick={() => setLayersOpen((v) => !v)}
        />
        {layersOpen && (
          <>
            <div className="palette-group" role="group" aria-label="Map surface">
            <PalettePopup
              icon={themeEntry?.Icon ?? Moon}
              label="Basemap"
              tip={tipText('Basemap', `Now: ${themeEntry?.label ?? 'Night lights'}. Dark, light or satellite.`)}
            >
              {THEMES.map(({ value, label, hint, Icon }) => (
                <Tooltip key={value} content={tipText(label, hint)} side="right">
                  <button
                    type="button"
                    className={`palette-btn ${theme === value ? 'active' : ''}`}
                    aria-label={`${label} basemap`}
                    aria-pressed={theme === value}
                    onClick={() => setTheme(value)}
                  >
                    <Icon size={17} aria-hidden="true" />
                  </button>
                </Tooltip>
              ))}
            </PalettePopup>
            <PaletteButton
              icon={Lightbulb}
              label="Night lights"
              tip={tipText(
                'Night lights basemap',
                `NASA Black Marble 2016 with HREA 2020 settlement lights. Turn off to go back to the ${lastDayTheme.current} basemap.`
              )}
              active={theme === 'night'}
              pressed={theme === 'night'}
              onClick={() => setTheme(theme === 'night' ? lastDayTheme.current : 'night')}
            />
            {terrainLayer && (
              <PaletteButton
                icon={MountainSnow}
                label="3D terrain"
                tip={tipText(
                  '3D terrain',
                  'Raise the map on the 30 m elevation model, with hillshade. Exaggeration and the elevation model are in Layer settings.'
                )}
                active={terrainEnabled}
                pressed={terrainEnabled}
                onClick={() => setTerrainEnabled(!terrainEnabled)}
              />
            )}
            <PalettePopup
              icon={Mountain}
              label="Elevation views"
              tip={tipText('Elevation views', 'Relief tint, slope and contour lines.')}
              active={anyElevation}
            >
              {ELEVATION_VIEWS.map((v) => {
                const on = elevOn(v.id);
                return (
                  <Tooltip key={v.id} content={v.hint} side="right">
                    <button
                      type="button"
                      className={`palette-toggle ${on ? 'active' : ''}`}
                      role="switch"
                      aria-checked={on}
                      aria-label={v.label}
                      onClick={() => setElevation(v.id, !on)}
                    >
                      <v.icon size={16} aria-hidden="true" />
                      <span className="palette-toggle-track" aria-hidden="true">
                        <i />
                      </span>
                    </button>
                  </Tooltip>
                );
              })}
            </PalettePopup>
            </div>
            <div className="palette-sep palette-sep-thin" />
            <div className="palette-group" role="group" aria-label="Built environment">
              {layerButtons(BUILT_LAYERS)}
              {heatLayer && (
                <PalettePopup
                  icon={Thermometer}
                  label="Heatmap"
                  tip={tipText(
                    'Heatmap',
                    heatOn && heatInfo
                      ? `Showing ${heatInfo.label.toLowerCase()}: a density map, and every building coloured by its own value.`
                      : 'Pick a household, facility or electricity measure to draw as a heatmap and as building colours.'
                  )}
                  active={heatOn}
                >
                  <Tooltip content={tipText('Heatmap off', 'Hide the heatmap and go back to the building colour mode.')} side="right">
                    <button
                      type="button"
                      className={`palette-btn ${!heatOn ? 'active' : ''}`}
                      aria-label="Heatmap off"
                      aria-pressed={!heatOn}
                      onClick={() => setHeat('off')}
                    >
                      <X size={17} aria-hidden="true" />
                    </button>
                  </Tooltip>
                  {SOCIO_HEATMAP_METRICS.map((m) => {
                    const Icon = HEAT_ICONS[m.value];
                    const on = heatOn && socioHeatmapMetric === m.value;
                    return (
                      <Tooltip key={m.value} content={tipText(m.label, m.unit)} side="right">
                        <button
                          type="button"
                          className={`palette-btn ${on ? 'active' : ''}`}
                          aria-label={m.label}
                          aria-pressed={on}
                          onClick={() => setHeat(m.value)}
                        >
                          <Icon size={17} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    );
                  })}
                </PalettePopup>
              )}
            </div>
            <div className="palette-sep palette-sep-thin" />
            <div className="palette-group" role="group" aria-label="Roads and mobility">
            {layers.some((l) => l.id === 'roads') && (
              <PalettePopup
                icon={Route}
                label="Roads"
                tip={tipText(
                  'Roads',
                  roadMode === 'inventory'
                    ? 'Showing the road inventory: every segment with lanes, speed, surface and jurisdiction.'
                    : roadMode === 'network'
                      ? 'Showing the road network by hierarchy.'
                      : 'Roads are hidden.'
                )}
                active={roadMode !== 'off'}
              >
                {(
                  [
                    ['off', 'Hide roads', 'No road lines.', X],
                    ['network', 'Road network', 'Roads coloured by hierarchy: trunk, secondary, local.', Signpost],
                    ...(hasInventory || inventoryOn
                      ? [['inventory', 'Road inventory', 'Every segment with lanes, speed, surface, jurisdiction and bridges. Click a road for its details.', ClipboardList]]
                      : []),
                  ] as Array<['off' | 'network' | 'inventory', string, string, LucideIcon]>
                ).map(([mode, label, hint, Icon]) => (
                  <Tooltip key={mode} content={tipText(label, hint)} side="right">
                    <button
                      type="button"
                      className={`palette-btn ${roadMode === mode ? 'active' : ''}`}
                      aria-label={label}
                      aria-pressed={roadMode === mode}
                      onClick={() => setRoadMode(mode)}
                    >
                      <Icon size={17} aria-hidden="true" />
                    </button>
                  </Tooltip>
                ))}
                {roadMode === 'inventory' && (
                  <>
                    <div className="palette-sep palette-sep-thin" />
                    <select
                      className="select-input palette-select"
                      aria-label="Colour roads by"
                      value={roadInventoryColorBy}
                      onChange={(e) => setRoadInventoryColorBy(e.target.value as RoadInventoryColorBy)}
                    >
                      {ROAD_INVENTORY_COLOR_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </PalettePopup>
            )}
              {layerButtons(['transit', 'scenario'])}
            <PaletteButton
              icon={Play}
              label={`${simulating ? 'Stop' : 'Start'} traffic simulation`}
              tip={tipText(
                'Traffic simulation',
                'Run the live traffic and mobility simulation. It works alongside any view, so you can watch a Plan scenario while you edit it.'
              )}
              active={simulating}
              pressed={simulating}
              onClick={() => toggleLayer('mobility', !simulating)}
            />
            </div>
            <div className="palette-sep palette-sep-thin" />
            <div className="palette-group" role="group" aria-label="Utilities and hazards">
              {layerButtons(UTILITY_LAYERS)}
            </div>
            <div className="palette-sep palette-sep-thin" />
            <div className="palette-group" role="group" aria-label="Field data and editing">
              {layerButtons(['records-overlay'])}
            {showBuildingTools && (
              <PalettePopup
                icon={Building2}
                label="3D building tools"
                tip={tipText('3D building tools', 'Draw, edit, split or delete 3D buildings.')}
                active={buildingTools.tool !== 'none'}
              >
                {BUILDING_TOOLS.map(({ id, label, hint, icon: Icon }) => (
                  <Tooltip key={id} content={tipText(label, hint)} side="right">
                    <button
                      type="button"
                      className={`palette-btn ${buildingTools.tool === id ? 'active' : ''} ${id === 'delete' ? 'danger' : ''}`}
                      aria-label={label}
                      aria-pressed={buildingTools.tool === id}
                      onClick={() => buildingTools.toggleTool(id)}
                    >
                      <Icon size={17} aria-hidden="true" />
                    </button>
                  </Tooltip>
                ))}
              </PalettePopup>
            )}
            </div>
            {otherLayers.length > 0 && (
              <>
                <div className="palette-sep palette-sep-thin" />
                <div className="palette-group" role="group" aria-label="Other layers">
                  {layerButtons(otherLayers.map((l) => l.id))}
                </div>
              </>
            )}
          </>
        )}

        <div className="palette-sep" />

        <PaletteButton
          icon={SlidersHorizontal}
          label="Layer settings"
          tip={tipText(
            'Layer settings',
            'Building colours, terrain, sun, satellite imagery, and per-layer opacity and filters.'
          )}
          active={settingsOpen}
          expanded={settingsOpen}
          onClick={() => setSettingsOpen((v) => !v)}
        />
        <PaletteButton
          icon={Plus}
          label="Add layer"
          tip={tipText('Add layer', 'Load a GeoJSON or PMTiles file as a new map layer.')}
          onClick={onOpenAddModal}
        />
      </nav>

      {settingsOpen && (
        <aside className="palette-flyout glass-panel" aria-label="Layer settings">
          <div className="palette-flyout-head">
            <SlidersHorizontal size={14} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <strong>Layer settings</strong>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={() => setSettingsOpen(false)}
              aria-label="Close layer settings"
            >
              <X size={15} />
            </button>
          </div>
          <LayerDock embedded onOpenAddModal={onOpenAddModal} />
        </aside>
      )}
    </div>
  );
}
