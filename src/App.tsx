import type maplibregl from 'maplibre-gl';
import { ChevronLeft, ChevronRight, ClipboardCheck, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AddLayerModal } from './components/AddLayerModal';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { BuildingDrawToolbar } from './components/BuildingDrawToolbar';
import { FeatureInspector } from './components/FeatureInspector';
import { MapPalette } from './components/MapPalette';
import { LegendBar } from './components/LegendBar';
import { MeasureControl, type MeasureMode } from './components/MeasureControl';
import { MobileNav } from './components/MobileNav';
import { MobilityPlaybackBar } from './components/MobilityPlaybackBar';
import { QuestionsPanel } from './components/QuestionsPanel';
import { RecordsDrawer } from './components/RecordsDrawer';
import { ReportsPanel } from './components/ReportsPanel';
import { ScenarioPanel } from './components/ScenarioPanel';
import { SpectralViewsDock } from './components/SpectralViewsDock';
import { WaterPanel } from './components/WaterPanel';
import { cancelBuildingDraw, loadRecordsForPlace, setPlaceBuildingMode } from './records/store';
import { getSpectralLens } from './spectral/catalog';
import { toggleSpectralDock, useSpectralState } from './spectral/store';
import { getPlanState, setLive, setPlanViewActive, setTool } from './scenario/store';
import { PlanToolbar } from './components/plan/PlanToolbar';
import { setDamDrawMode, setHydroPickMode } from './watershed/store';
import { TopBar } from './components/TopBar';
import { TwinViewport } from './components/TwinViewport';
import { ViewControl } from './components/ViewControl';
import { TwinStoreProvider, useTwinStore } from './layers/registry';
import { setLaneDetailPlanView } from './layers/builtins/laneDetailLayer';

function TwinWorkspace() {
  const { theme, layerState, activeView, setActiveView, toggleLayer, setMobilityPlaying, setSelectedFeature } =
    useTwinStore();
  const { activeLensId } = useSpectralState();
  const activeSpectralLens = getSpectralLens(activeLensId);
  const mobilityVisible = Boolean(layerState.mobility?.visible);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [layersOpen, setLayersOpen] = useState(false);
  const [questionsOpenMobile, setQuestionsOpenMobile] = useState(true);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [mapInstance, setMapInstance] = useState<maplibregl.Map | null>(null);
  const [measureMode, setMeasureMode] = useState<MeasureMode>('off');
  const [measurePoints, setMeasurePoints] = useState<[number, number][]>([]);
  const [profileHoverCoord, setProfileHoverCoord] = useState<
    [number, number] | null
  >(null);
  const [sitePickMode, setSitePickMode] = useState(false);
  const [siteCenter, setSiteCenter] = useState<[number, number] | null>(null);
  const [siteRadiusM, setSiteRadiusM] = useState<300 | 500 | 1000>(500);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const resolvedTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [theme]);

  // Simulation is the mobility layer: playback follows it, and it starts off on every load.
  useEffect(() => {
    toggleLayer('mobility', false);
  }, [toggleLayer]);
  useEffect(() => {
    setMobilityPlaying(mobilityVisible);
  }, [mobilityVisible, setMobilityPlaying]);
  // the simulation lives in the Traffic view: switching it on from Explore goes there
  const mobilityWasVisible = useRef(mobilityVisible);
  useEffect(() => {
    const turnedOn = mobilityVisible && !mobilityWasVisible.current;
    mobilityWasVisible.current = mobilityVisible;
    if (turnedOn && activeView === 'explore') setActiveView('plan');
  }, [mobilityVisible, activeView, setActiveView]);

  // Plan view: show the road inventory (to pick roads) and the scenario drawing; map tools end with the view.
  useEffect(() => {
    setLaneDetailPlanView(activeView === 'plan');
    setPlanViewActive(activeView === 'plan');
    if (activeView === 'plan') {
      toggleLayer('road-inventory', true);
      toggleLayer('roads', false);
      toggleLayer('scenario', true);
      toggleLayer('lane-detail', true);
      // Traffic is also where the simulation runs: it starts on the scenario network
      toggleLayer('mobility', true);
      setLive(true);
      if (getPlanState().tool === 'none') setTool('select');
    } else {
      if (getPlanState().tool !== 'none') toggleLayer('mobility', false);
      setTool('none');
    }
    if (activeView === 'water') {
      toggleLayer('watershed', true);
    } else {
      setDamDrawMode(false);
      setHydroPickMode(false);
    }
    if (activeView === 'questions') {
      toggleLayer('records-overlay', true);
      void loadRecordsForPlace();
      setLeftCollapsed(false);
      setQuestionsOpenMobile(true);
    } else {
      setPlaceBuildingMode(false);
    }
    if (activeView !== 'questions' && activeView !== 'explore') {
      cancelBuildingDraw();
    }
  }, [activeView, toggleLayer]);

  // Site picking and measuring only make sense next to the Analyze view.
  useEffect(() => {
    if (activeView !== 'analyze') setSitePickMode(false);
  }, [activeView]);

  // Esc closes the building / barangay inspector; 'I' toggles Spectral Vision Info Views.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedFeature(null);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) {
        return;
      }
      if (e.key === 'i' || e.key === 'I') {
        toggleSpectralDock();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSelectedFeature]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const notify = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  const handleMapReady = useCallback((map: maplibregl.Map | null) => {
    mapRef.current = map;
    setMapInstance(map);
  }, []);

  const handleFlyTo = useCallback(
    (camera: {
      center: [number, number];
      zoom?: number;
      pitch?: number;
      bearing?: number;
    }) => {
      const map = mapRef.current;
      if (!map) return;
      map.flyTo({
        center: camera.center,
        zoom: camera.zoom ?? 15.6,
        pitch: camera.pitch ?? 56,
        bearing: camera.bearing ?? -18,
        duration: 1400,
        essential: true,
      });
    },
    []
  );

  const handleFitBounds = useCallback(
    (bbox: [number, number, number, number]) => {
      const map = mapRef.current;
      if (!map) return;
      map.fitBounds(
        [
          [bbox[0], bbox[1]],
          [bbox[2], bbox[3]],
        ],
        {
          padding: { top: 90, bottom: 80, left: 350, right: 360 },
          pitch: 50,
          duration: 1300,
          maxZoom: 16.5,
        }
      );
    },
    []
  );

  const handleAddMeasurePoint = useCallback((coord: [number, number]) => {
    setMeasurePoints((prev) => [...prev, coord]);
  }, []);

  const handleToggleMeasure = useCallback(() => {
    setMeasureMode((prev) => {
      if (prev === 'off') {
        setSitePickMode(false);
        return 'distance';
      }
      setMeasurePoints([]);
      setProfileHoverCoord(null);
      return 'off';
    });
  }, []);

  const handleChangeMeasureMode = useCallback((next: MeasureMode) => {
    setMeasureMode(next);
    setMeasurePoints([]);
    setProfileHoverCoord(null);
  }, []);

  const handleToggleSitePickMode = useCallback((next: boolean) => {
    setSitePickMode(next);
    if (next) {
      setMeasureMode('off');
      setMeasurePoints([]);
      setProfileHoverCoord(null);
    }
  }, []);

  const handlePickSite = useCallback((coord: [number, number]) => {
    setSiteCenter(coord);
    setSitePickMode(false);
  }, []);

  return (
    <main
      className={`twin-shell ${mobilityVisible ? 'has-mobility-bar' : ''} ${
        activeSpectralLens?.dimBasemap ? 'spectral-active' : ''
      }`}
    >
      <TwinViewport
        measureMode={measureMode}
        measurePoints={measurePoints}
        onAddMeasurePoint={handleAddMeasurePoint}
        sitePickMode={sitePickMode}
        siteCenter={siteCenter}
        siteRadiusM={siteRadiusM}
        onPickSite={handlePickSite}
        profileHoverCoord={profileHoverCoord}
        onMapReady={handleMapReady}
        onNotify={notify}
      />

      <TopBar
        measureMode={measureMode}
        onToggleMeasure={handleToggleMeasure}
        onFlyTo={handleFlyTo}
        onFitBounds={handleFitBounds}
        onNotify={notify}
      />

      {/* Left column: icon-only map palette (Spectral + Layers), plus the Questions rail in that view */}
      {activeView !== 'reports' && (
        <div className="hud-left-stack">
          <MapPalette
            onNotify={notify}
            onOpenAddModal={() => setAddModalOpen(true)}
            mobileOpen={layersOpen}
          />
          {activeView === 'questions' && (
            <aside
              className={`hud-left-rail glass-panel ${leftCollapsed ? 'collapsed' : ''} ${
                questionsOpenMobile && !layersOpen ? 'mobile-open' : ''
              }`}
              aria-label="Questions"
            >
              <div className="hud-left-rail-header">
                {!leftCollapsed && (
                  <div className="hud-left-title">
                    <ClipboardCheck size={14} aria-hidden="true" />
                    <span>Questions</span>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-icon btn-ghost mobile-only"
                  onClick={() => setQuestionsOpenMobile(false)}
                  aria-label="Close panel"
                >
                  <X size={16} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost desktop-only"
                  onClick={() => setLeftCollapsed((c) => !c)}
                  aria-label={leftCollapsed ? 'Expand questions' : 'Collapse questions'}
                  title={leftCollapsed ? 'Expand' : 'Collapse'}
                >
                  {leftCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
                </button>
              </div>
              {!leftCollapsed && (
                <div className="hud-left-rail-body">
                  <QuestionsPanel open embedded onClose={() => setActiveView('explore')} onNotify={notify} />
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      {/* Center Stage (Col 2, Row 2): 3D Draw Toolbar (top) & Records Drawer (bottom) */}
      {activeView !== 'reports' && (
        <div className="hud-center-stage">
          <BuildingDrawToolbar
            visible={activeView === 'questions' || activeView === 'explore'}
            onNotify={notify}
          />
          <RecordsDrawer
            onFlyTo={handleFlyTo}
            onSelectRecord={(rec) => {
              setSelectedFeature({
                layerId: 'records-overlay',
                layerName: 'Field & Tax Records',
                id: rec.id,
                coordinates: rec.coords,
                properties: {
                  name: rec.payload.tdn || rec.payload.label || 'Field Record',
                  recordId: rec.id,
                  targetId: rec.targetId ?? '',
                  track: rec.track,
                  entityType: rec.entityType,
                },
              });
            }}
            onNotify={notify}
          />
        </div>
      )}

      {activeView === 'reports' && <ReportsPanel onClose={() => setActiveView('explore')} onFitBounds={handleFitBounds} />}

      {activeView === 'plan' && <PlanToolbar />}
      <div className="hud-right-rail">
        <AnalyticsPanel
          open={activeView === 'analyze' || (mobilityVisible && (activeView === 'explore' || activeView === 'questions'))}
          view={activeView === 'analyze' ? 'analyze' : 'simulate'}
          onClose={() => {
            if (activeView === 'analyze') setActiveView('explore');
            else toggleLayer('mobility', false);
            setSitePickMode(false);
          }}
          sitePickMode={sitePickMode}
          onToggleSitePickMode={handleToggleSitePickMode}
          siteCenter={siteCenter}
          siteRadiusM={siteRadiusM}
          onChangeSiteRadius={setSiteRadiusM}
          onClearSite={() => setSiteCenter(null)}
          onFlyTo={handleFlyTo}
          onFitBounds={handleFitBounds}
        />
        {activeView === 'plan' && (
          <ScenarioPanel onClose={() => setActiveView('explore')} onFitBounds={handleFitBounds} />
        )}
        <WaterPanel
          open={activeView === 'water'}
          onClose={() => setActiveView('explore')}
          onFlyTo={handleFlyTo}
        />
        {activeView !== 'reports' && activeView !== 'water' && (
          <FeatureInspector onFlyTo={handleFlyTo} onFitBounds={handleFitBounds} />
        )}
      </div>

      <MeasureControl
        mode={measureMode}
        points={measurePoints}
        map={mapInstance}
        onChangeMode={handleChangeMeasureMode}
        onUndo={() => setMeasurePoints((prev) => prev.slice(0, -1))}
        onClear={() => {
          setMeasurePoints([]);
          setProfileHoverCoord(null);
        }}
        onClose={() => {
          setMeasureMode('off');
          setMeasurePoints([]);
          setProfileHoverCoord(null);
        }}
        onHoverProfileCoord={setProfileHoverCoord}
      />

      <ViewControl map={mapInstance} />

      <MobileNav
        layersOpen={layersOpen && activeView !== 'reports'}
        onToggleLayers={() => setLayersOpen((v) => !v)}
        onSelectView={() => setLayersOpen(false)}
      />

      {activeSpectralLens ? (
        <SpectralViewsDock onNotify={notify} />
      ) : (
        <LegendBar />
      )}

      <MobilityPlaybackBar />

      <AddLayerModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onNotify={notify}
      />

      {toastMessage && (
        <div className="hud-toast" role="status" aria-live="polite">
          {toastMessage}
        </div>
      )}
    </main>
  );
}

export default function App() {
  return (
    <TwinStoreProvider>
      <TwinWorkspace />
    </TwinStoreProvider>
  );
}
