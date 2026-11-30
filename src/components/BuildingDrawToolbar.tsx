/**
 * Floating 3D Building Graphical CRUD Toolbar.
 *
 * Lets users Draw new 3D extruded buildings, Edit/reshape existing baseline or
 * custom 3D buildings (drag vertices, insert midpoints, adjust floors/height/class),
 * Split a 3D building into two along a cut line, or Delete/demolish buildings
 * with a single click.
 */
import { Check, Pencil, Pentagon, Scissors, Trash2, Undo2, X } from 'lucide-react';
import { useMemo } from 'react';
import { useTwinStore } from '../layers/registry';
import { ringAreaM2 } from '../records/buildingGeometry';
import {
  cancelBuildingDraw,
  commitDrawnBuilding,
  commitEditedBuilding,
  commitSplitBuilding,
  setBuildingDrawTool,
  setDraftBuildingStyle,
  undoDrawVertex,
  useRecordsState,
  type BuildingDrawTool,
} from '../records/store';

interface BuildingDrawToolbarProps {
  visible: boolean;
  onNotify: (msg: string) => void;
}

const TOOLS: Array<{ id: Exclude<BuildingDrawTool, 'none'>; label: string; hint: string; icon: typeof Pentagon }> = [
  { id: 'draw', label: 'Draw 3D', hint: 'Click 3+ corners on the map to draw a new 3D building', icon: Pentagon },
  { id: 'edit', label: 'Edit', hint: 'Click any 3D building to drag corners, add midpoints, or change height', icon: Pencil },
  { id: 'split', label: 'Split', hint: 'Click a 3D building, then click 2 points across it to split into 2', icon: Scissors },
  { id: 'delete', label: 'Delete', hint: 'Click any 3D building on the map to demolish / hide it', icon: Trash2 },
];

const CLASSES = [
  'residential',
  'commercial',
  'mixed_use',
  'industrial',
  'institutional',
  'healthcare',
  'religious',
];

export function BuildingDrawToolbar({ visible, onNotify }: BuildingDrawToolbarProps) {
  const { toggleLayer, barangayAnalytics } = useTwinStore();
  const { buildingDraw: d } = useRecordsState();

  const draftAreaM2 = useMemo(() => ringAreaM2(d.draftVertices), [d.draftVertices]);
  const splitAreas = useMemo(() => {
    if (!d.splitPreview) return null;
    return [ringAreaM2(d.splitPreview[0]), ringAreaM2(d.splitPreview[1])] as const;
  }, [d.splitPreview]);

  if (!visible) return null;

  const toggleTool = (tool: Exclude<BuildingDrawTool, 'none'>) => {
    if (d.tool === tool) {
      cancelBuildingDraw();
      return;
    }
    toggleLayer('records-overlay', true);
    toggleLayer('buildings', true);
    setBuildingDrawTool(tool);
  };

  const detectNearestBarangay = (): string | undefined => {
    if (d.targetBarangay) return d.targetBarangay;
    const v = d.draftVertices[0];
    if (!v) return undefined;
    const list = barangayAnalytics?.barangays ?? [];
    let best: string | undefined;
    let bestD2 = Infinity;
    for (const b of list) {
      if (!b.centroid) continue;
      const dx = b.centroid[0] - v[0];
      const dy = b.centroid[1] - v[1];
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = b.name;
      }
    }
    return best;
  };

  const handleCommit = async () => {
    if (d.tool === 'draw') {
      const saved = await commitDrawnBuilding(detectNearestBarangay());
      if (saved) onNotify(`Created 3D building (${saved.payload.footprintM2} m², ${saved.payload.actualFloors}F)`);
      else onNotify('Place at least 3 corners (min 4 m²) to save');
    } else if (d.tool === 'edit') {
      const saved = await commitEditedBuilding();
      if (saved) onNotify(`Updated 3D building (${saved.payload.footprintM2} m², ${saved.payload.actualFloors}F)`);
    } else if (d.tool === 'split') {
      const parts = await commitSplitBuilding();
      if (parts) {
        onNotify(
          `Split into 2 buildings (${parts[0].payload.footprintM2} m² & ${parts[1].payload.footprintM2} m²)`
        );
      } else {
        onNotify('Click 2 points across the building to create a valid split');
      }
    }
  };

  const instruction = (() => {
    if (d.tool === 'draw') {
      return d.draftVertices.length < 3
        ? `Click map corners (${d.draftVertices.length}/3+ placed) to draw footprint`
        : `${d.draftVertices.length} corners · ${Math.round(draftAreaM2)} m² — double-click or press Save`;
    }
    if (d.tool === 'edit') {
      return d.draftVertices.length === 0
        ? 'Click any 3D building on the map to reshape its footprint or height'
        : `Drag white corners · Click blue midpoints to add · Right-click corner to remove · ${Math.round(draftAreaM2)} m²`;
    }
    if (d.tool === 'split') {
      if (d.draftVertices.length === 0) return 'Step 1: Click any 3D building on the map to select it for splitting';
      if (d.splitLine.length === 0) return 'Step 2: Click the first point of the cut line across the building';
      if (d.splitLine.length === 1) return 'Step 3: Click the second point across the building to preview the split';
      return splitAreas
        ? `Split preview: Unit A (${Math.round(splitAreas[0])} m²) + Unit B (${Math.round(splitAreas[1])} m²)`
        : 'Cut line did not intersect cleanly — click 2 points crossing opposite sides';
    }
    if (d.tool === 'delete') {
      return 'Click any 3D building on the map to demolish / hide it (reversible in Records Table)';
    }
    return '';
  })();

  const showStyleControls =
    d.tool === 'draw' || (d.tool === 'edit' && d.draftVertices.length >= 3);
  const canCommit =
    (d.tool === 'draw' && d.draftVertices.length >= 3) ||
    (d.tool === 'edit' && d.draftVertices.length >= 3) ||
    (d.tool === 'split' && Boolean(d.splitPreview));

  return (
    <div className="bldg-draw-wrap" aria-label="3D Building Drawing Tools">
      <div className="bldg-draw-bar glass-panel" role="toolbar">
        <span className="bldg-draw-brand">3D Buildings</span>
        {TOOLS.map(({ id, label, hint, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`bldg-tool-btn ${d.tool === id ? 'active' : ''} ${id === 'delete' ? 'danger' : ''}`}
            title={hint}
            onClick={() => toggleTool(id)}
          >
            <Icon size={13} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {d.tool !== 'none' && (
        <div className="bldg-draw-context glass-panel">
          <div className="bldg-draw-hint">{instruction}</div>

          {showStyleControls && (
            <div className="bldg-draw-controls">
              <label>
                <span>Class</span>
                <select
                  value={d.draftClass}
                  onChange={(e) => setDraftBuildingStyle({ draftClass: e.target.value })}
                >
                  {CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {c.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Floors</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={d.draftFloors}
                  onChange={(e) => setDraftBuildingStyle({ draftFloors: Number(e.target.value) || 1 })}
                />
              </label>
              <label>
                <span>Height (m)</span>
                <input
                  type="number"
                  min={2.5}
                  max={250}
                  step={0.5}
                  value={d.draftHeightM}
                  onChange={(e) => setDraftBuildingStyle({ draftHeightM: Number(e.target.value) || 3.2 })}
                />
              </label>
            </div>
          )}

          <div className="bldg-draw-actions">
            {(d.draftVertices.length > 0 || d.splitLine.length > 0) && d.tool !== 'delete' && (
              <button type="button" className="q-btn-xs" onClick={undoDrawVertex} title="Undo last point">
                <Undo2 size={12} /> Undo
              </button>
            )}
            {canCommit && (
              <button type="button" className="bldg-commit-btn" onClick={() => void handleCommit()}>
                <Check size={13} />
                {d.tool === 'split' ? 'Confirm Split' : d.tool === 'edit' ? 'Save Shape' : 'Save 3D Building'}
              </button>
            )}
            <button type="button" className="q-btn-xs" onClick={cancelBuildingDraw}>
              <X size={12} /> Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
