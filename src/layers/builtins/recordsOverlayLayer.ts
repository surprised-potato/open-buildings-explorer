/**
 * MapLibre GeoJSON overlay layer rendering:
 *  1. Saved user-encoded 3D buildings (fill-extrusion with custom footprints & heights)
 *  2. Live 3D Draw / Edit / Split previews, cut lines, midpoints & draggable vertex handles
 *  3. Point markers for verified/flagged/delinquent/business/DRRM/infra records
 */
import type maplibregl from 'maplibre-gl';
import { closeRing, ringMidpoints } from '../../records/buildingGeometry';
import { getHiddenBaselineBuildingIds, getRecordsState } from '../../records/store';
import { resolveBuildingAssessment } from '../../records/rptCalculator';
import { CAT, HIGHLIGHT } from '../../theme/palette';
import { syncHiddenBaselineBuildings } from './buildingsLayer';
import type { LegendItem, TwinLayerDefinition } from '../types';

export const RECORDS_SOURCE_ID = 'records-overlay-source';
export const RECORDS_HALO_LAYER_ID = 'records-overlay-halo';
export const RECORDS_CIRCLE_LAYER_ID = 'records-overlay-circle';
export const RECORDS_LABEL_LAYER_ID = 'records-overlay-label';

export const RECORDS_3D_SOURCE_ID = 'records-3d-buildings-source';
export const RECORDS_3D_EXTRUSION_ID = 'records-3d-buildings-extrusion';

export const RECORDS_DRAFT_SOURCE_ID = 'records-draw-draft-source';
export const RECORDS_DRAFT_EXTRUSION_ID = 'records-draw-draft-extrusion';
export const RECORDS_DRAFT_LINE_ID = 'records-draw-draft-line';
export const RECORDS_DRAFT_SPLIT_LINE_ID = 'records-draw-split-line';
export const RECORDS_DRAFT_MIDPOINTS_ID = 'records-draw-midpoints';
export const RECORDS_DRAFT_VERTICES_ID = 'records-draw-vertices';

const LAYER_IDS = [
  RECORDS_3D_EXTRUSION_ID,
  RECORDS_DRAFT_EXTRUSION_ID,
  RECORDS_DRAFT_LINE_ID,
  RECORDS_DRAFT_SPLIT_LINE_ID,
  RECORDS_DRAFT_MIDPOINTS_ID,
  RECORDS_DRAFT_VERTICES_ID,
  RECORDS_HALO_LAYER_ID,
  RECORDS_CIRCLE_LAYER_ID,
  RECORDS_LABEL_LAYER_ID,
];

export const RECORDS_COLORS = {
  verified: '#10b981',
  draft: '#f59e0b',
  flagged: '#ef4444',
  demolished: '#64748b',
  custom: '#06b6d4',
} as const;

export const RECORDS_LEGEND: LegendItem[] = [
  { label: 'Verified (Current)', color: RECORDS_COLORS.verified, shape: 'circle' },
  { label: 'Draft / Unregistered', color: RECORDS_COLORS.draft, shape: 'circle' },
  { label: 'Flagged / Delinquent / Unpermitted', color: RECORDS_COLORS.flagged, shape: 'circle' },
  { label: 'New / Edited 3D Building', color: RECORDS_COLORS.custom, shape: 'swatch' },
  { label: 'Demolished', color: RECORDS_COLORS.demolished, shape: 'circle' },
];

function classColor(bclass: string | undefined): string {
  const c = (bclass ?? '').toLowerCase();
  if (['commercial', 'retail', 'supermarket', 'hotel', 'resort'].includes(c)) return CAT.orange;
  if (c === 'mixed_use') return CAT.magenta;
  if (['industrial', 'warehouse', 'factory'].includes(c)) return CAT.yellow;
  if (['institutional', 'government', 'civic', 'educational', 'school'].includes(c)) return CAT.aqua;
  if (['healthcare', 'hospital', 'clinic'].includes(c)) return CAT.red;
  if (['religious', 'church'].includes(c)) return CAT.green;
  return CAT.blue;
}

export function buildRecordsGeoJson(): GeoJSON.FeatureCollection {
  const { records, rptConfig } = getRecordsState();
  const features: GeoJSON.Feature[] = [];

  for (const r of records) {
    if (!r.coords || r.coords.length !== 2) continue;
    const base = r.baselineSnapshot ?? {};
    const resolved = resolveBuildingAssessment(
      {
        bclass: base.actualClass,
        floors: base.actualFloors,
        heightM: base.actualHeightM,
        footprintM2: base.footprintM2,
        zonalPerM2: base.smvPerM2,
      },
      r,
      rptConfig
    );

    let tone: keyof typeof RECORDS_COLORS = 'draft';
    if (r.op === 'delete' || r.payload.occupancyStatus === 'demolished') {
      tone = 'demolished';
    } else if (
      r.status === 'flagged' ||
      r.payload.rptStatus === 'delinquent' ||
      r.payload.permitStatus === 'unpermitted'
    ) {
      tone = 'flagged';
    } else if (r.entityType === 'custom_building' && r.status !== 'verified') {
      tone = 'custom';
    } else if (r.status === 'verified') {
      tone = 'verified';
    } else {
      tone = 'draft';
    }

    const label =
      r.payload.tdn ||
      r.payload.businessName ||
      r.payload.label ||
      (r.entityType === 'custom_building' ? 'New Bldg' : resolved.badge);

    features.push({
      type: 'Feature',
      id: r.id,
      geometry: {
        type: 'Point',
        coordinates: r.coords,
      },
      properties: {
        recordId: r.id,
        targetId: r.targetId ?? '',
        track: r.track,
        entityType: r.entityType,
        op: r.op,
        status: r.status,
        badge: resolved.badge,
        tone,
        label,
        tdn: r.payload.tdn ?? '',
        ownerName: r.payload.ownerName ?? '',
        barangay: r.barangay ?? '',
        rptStatus: r.payload.rptStatus ?? '',
        permitStatus: r.payload.permitStatus ?? '',
        actualClass: resolved.effective.bclass,
        annualRptPhp: Math.round(resolved.encodedRpt.annualRptPhp),
      },
    });
  }

  return { type: 'FeatureCollection', features };
}

export function buildRecords3DGeoJson(): GeoJSON.FeatureCollection {
  const { records, buildingDraw } = getRecordsState();
  const features: GeoJSON.Feature[] = [];

  for (const r of records) {
    if (!r.footprint || r.footprint.length < 4) continue;
    if (r.op === 'delete' || r.payload.occupancyStatus === 'demolished') continue;
    // Hide the saved version while actively editing or splitting this exact record so the live draft stands in.
    if (
      (buildingDraw.tool === 'edit' || buildingDraw.tool === 'split') &&
      buildingDraw.targetRecordId === r.id
    ) {
      continue;
    }
    const heightM =
      r.payload.actualHeightM && r.payload.actualHeightM > 0
        ? r.payload.actualHeightM
        : Math.max(1, r.payload.actualFloors ?? 2) * 3.2;

    features.push({
      type: 'Feature',
      id: r.id,
      geometry: {
        type: 'Polygon',
        coordinates: [closeRing(r.footprint)],
      },
      properties: {
        recordId: r.id,
        targetId: r.targetId ?? '',
        label: r.payload.label || r.payload.tdn || '3D Building',
        bclass: r.payload.actualClass ?? 'residential',
        floors: r.payload.actualFloors ?? Math.max(1, Math.round(heightM / 3.2)),
        height: heightM,
        color: classColor(r.payload.actualClass),
        barangay: r.barangay ?? '',
      },
    });
  }

  return { type: 'FeatureCollection', features };
}

export function buildDraftDrawGeoJson(): GeoJSON.FeatureCollection {
  const { buildingDraw: d } = getRecordsState();
  const features: GeoJSON.Feature[] = [];
  if (d.tool === 'none' || d.tool === 'delete') {
    return { type: 'FeatureCollection', features };
  }

  // Split preview: two color-coded 3D halves
  if (d.tool === 'split' && d.splitPreview) {
    const [ringA, ringB] = d.splitPreview;
    features.push(
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [closeRing(ringA)] },
        properties: { kind: 'draft-poly', color: '#10b981', height: d.draftHeightM },
      },
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [closeRing(ringB)] },
        properties: { kind: 'draft-poly', color: '#06b6d4', height: d.draftHeightM },
      }
    );
  } else if (d.draftVertices.length >= 3) {
    const closed = closeRing(d.draftVertices);
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [closed] },
      properties: {
        kind: 'draft-poly',
        color: d.tool === 'split' ? '#f59e0b' : '#22d3ee',
        height: d.draftHeightM,
      },
    });
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: closed },
      properties: { kind: 'draft-outline' },
    });
  } else if (d.draftVertices.length === 2) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: d.draftVertices },
      properties: { kind: 'draft-outline' },
    });
  }

  // Vertex handles (draw & edit)
  if (d.tool === 'draw' || d.tool === 'edit') {
    d.draftVertices.forEach((coord, idx) => {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coord },
        properties: { kind: 'vertex', idx },
      });
    });
  }

  // Edge midpoints (edit mode only: click to insert corner)
  if (d.tool === 'edit' && d.draftVertices.length >= 3) {
    for (const m of ringMidpoints(d.draftVertices)) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: m.coord },
        properties: { kind: 'midpoint', afterIdx: m.afterIdx },
      });
    }
  }

  // Split cut line & endpoints
  if (d.tool === 'split' && d.splitLine.length > 0) {
    d.splitLine.forEach((coord, idx) => {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coord },
        properties: { kind: 'vertex', idx },
      });
    });
    if (d.splitLine.length === 2) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: d.splitLine },
        properties: { kind: 'split-line' },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

export function updateRecordsOverlay(map: maplibregl.Map): void {
  const src = map.getSource(RECORDS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  src?.setData(buildRecordsGeoJson());
  const src3d = map.getSource(RECORDS_3D_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  src3d?.setData(buildRecords3DGeoJson());
  const srcDraft = map.getSource(RECORDS_DRAFT_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
  srcDraft?.setData(buildDraftDrawGeoJson());

  // Also hide any baseline building currently being edited/split or saved as deleted/reshaped.
  const hidden = new Set(getHiddenBaselineBuildingIds());
  const { buildingDraw } = getRecordsState();
  if ((buildingDraw.tool === 'edit' || buildingDraw.tool === 'split') && buildingDraw.targetBaselineId) {
    hidden.add(buildingDraw.targetBaselineId);
  }
  syncHiddenBaselineBuildings(map, [...hidden]);
}

/** Highlight the currently selected custom / split / edited 3D building and pin. */
export function updateSelectedRecordHighlight(map: maplibregl.Map, selectedRecordId: string | null): void {
  const id = selectedRecordId ?? '';
  if (map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
    map.setPaintProperty(RECORDS_3D_EXTRUSION_ID, 'fill-extrusion-color', [
      'case',
      ['==', ['get', 'recordId'], id],
      HIGHLIGHT.selected,
      ['get', 'color'],
    ]);
  }
  if (map.getLayer(RECORDS_CIRCLE_LAYER_ID)) {
    map.setPaintProperty(RECORDS_CIRCLE_LAYER_ID, 'circle-stroke-width', [
      'case',
      ['==', ['get', 'recordId'], id],
      3.5,
      2,
    ]);
  }
}

const colorMatch: maplibregl.ExpressionSpecification = [
  'match',
  ['get', 'tone'],
  'verified',
  RECORDS_COLORS.verified,
  'flagged',
  RECORDS_COLORS.flagged,
  'demolished',
  RECORDS_COLORS.demolished,
  'custom',
  RECORDS_COLORS.custom,
  RECORDS_COLORS.draft,
];

export const recordsOverlayLayer: TwinLayerDefinition = {
  id: 'records-overlay',
  name: 'Field & 3D CRUD Buildings',
  description: 'User-drawn, edited, and split 3D buildings plus field verification, RPT, Business, DRRM, and Infra pins.',
  category: 'infrastructure',
  engine: 'maplibre',
  defaultVisible: true,
  defaultOpacity: 1,
  legend: RECORDS_LEGEND,
  maplibre(ctx) {
    const { map, visible, opacity, theme } = ctx;
    if (!visible && !map.getSource(RECORDS_SOURCE_ID)) return [];

    if (!map.getSource(RECORDS_3D_SOURCE_ID)) {
      map.addSource(RECORDS_3D_SOURCE_ID, { type: 'geojson', data: buildRecords3DGeoJson() });
    }
    if (!map.getSource(RECORDS_DRAFT_SOURCE_ID)) {
      map.addSource(RECORDS_DRAFT_SOURCE_ID, { type: 'geojson', data: buildDraftDrawGeoJson() });
    }
    if (!map.getSource(RECORDS_SOURCE_ID)) {
      map.addSource(RECORDS_SOURCE_ID, { type: 'geojson', data: buildRecordsGeoJson() });
    }

    updateRecordsOverlay(map);

    const visibility = visible ? 'visible' : 'none';
    const stroke = theme === 'light' ? '#ffffff' : '#0b1220';

    if (!map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
      map.addLayer({
        id: RECORDS_3D_EXTRUSION_ID,
        type: 'fill-extrusion',
        source: RECORDS_3D_SOURCE_ID,
        layout: { visibility },
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.92 * opacity,
          'fill-extrusion-vertical-gradient': true,
        },
      });

      map.addLayer({
        id: RECORDS_DRAFT_EXTRUSION_ID,
        type: 'fill-extrusion',
        source: RECORDS_DRAFT_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'draft-poly'],
        layout: { visibility },
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.72,
          'fill-extrusion-vertical-gradient': true,
        },
      });

      map.addLayer({
        id: RECORDS_DRAFT_LINE_ID,
        type: 'line',
        source: RECORDS_DRAFT_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'draft-outline'],
        layout: { visibility },
        paint: {
          'line-color': '#22d3ee',
          'line-width': 2.5,
        },
      });

      map.addLayer({
        id: RECORDS_DRAFT_SPLIT_LINE_ID,
        type: 'line',
        source: RECORDS_DRAFT_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'split-line'],
        layout: { visibility },
        paint: {
          'line-color': '#f97316',
          'line-width': 3,
          'line-dasharray': [2, 1.5],
        },
      });

      map.addLayer({
        id: RECORDS_DRAFT_MIDPOINTS_ID,
        type: 'circle',
        source: RECORDS_DRAFT_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'midpoint'],
        layout: { visibility },
        paint: {
          'circle-radius': 5,
          'circle-color': '#38bdf8',
          'circle-opacity': 0.75,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      });

      map.addLayer({
        id: RECORDS_DRAFT_VERTICES_ID,
        type: 'circle',
        source: RECORDS_DRAFT_SOURCE_ID,
        filter: ['==', ['get', 'kind'], 'vertex'],
        layout: { visibility },
        paint: {
          'circle-radius': 7,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#06b6d4',
          'circle-stroke-width': 2.5,
        },
      });

      map.addLayer({
        id: RECORDS_HALO_LAYER_ID,
        type: 'circle',
        source: RECORDS_SOURCE_ID,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 7, 15, 13, 18, 17],
          'circle-color': colorMatch,
          'circle-opacity': 0.22 * opacity,
        },
        layout: { visibility },
      });

      map.addLayer({
        id: RECORDS_CIRCLE_LAYER_ID,
        type: 'circle',
        source: RECORDS_SOURCE_ID,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 7, 18, 9],
          'circle-color': colorMatch,
          'circle-stroke-color': stroke,
          'circle-stroke-width': 2,
          'circle-opacity': opacity,
        },
        layout: { visibility },
      });

      map.addLayer({
        id: RECORDS_LABEL_LAYER_ID,
        type: 'symbol',
        source: RECORDS_SOURCE_ID,
        minzoom: 14.2,
        layout: {
          visibility,
          'text-field': ['get', 'label'],
          'text-size': 11,
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-max-width': 12,
        },
        paint: {
          'text-color': theme === 'light' ? '#0f172a' : '#f8fafc',
          'text-halo-color': theme === 'light' ? 'rgba(255,255,255,0.9)' : 'rgba(11,18,32,0.9)',
          'text-halo-width': 1.5,
          'text-opacity': opacity,
        },
      });
    } else {
      for (const id of LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility);
      }
      if (map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
        map.setPaintProperty(RECORDS_3D_EXTRUSION_ID, 'fill-extrusion-opacity', 0.92 * opacity);
      }
      if (map.getLayer(RECORDS_HALO_LAYER_ID)) {
        map.setPaintProperty(RECORDS_HALO_LAYER_ID, 'circle-opacity', 0.22 * opacity);
      }
      if (map.getLayer(RECORDS_CIRCLE_LAYER_ID)) {
        map.setPaintProperty(RECORDS_CIRCLE_LAYER_ID, 'circle-opacity', opacity);
        map.setPaintProperty(RECORDS_CIRCLE_LAYER_ID, 'circle-stroke-color', stroke);
      }
    }

    const selectedRecordId =
      ctx.selectedFeature?.layerId === 'records-overlay'
        ? String(ctx.selectedFeature.properties?.recordId ?? ctx.selectedFeature.id ?? '')
        : null;
    updateSelectedRecordHighlight(map, selectedRecordId || null);

    return LAYER_IDS;
  },
};
