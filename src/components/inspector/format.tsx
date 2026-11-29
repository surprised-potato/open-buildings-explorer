/** Formatting helpers and the place card shared by the inspectors. */
import { ExternalLink } from 'lucide-react';
import type { BuildingPoiItem } from '../../layers/types';
import { getPlaceMeta } from '../../utils/place';
import { POI_COLORS, STATUS } from '../../theme/palette';
export function fmtResidents(r: number): string {
  if (r < 0.5) return 'None (est.)';
  return `≈ ${r < 10 ? r.toFixed(1) : Math.round(r)}`;
}

/** Place categories: the shared palette (same hue as the matching building class). */
export const CATEGORY_COLORS: Record<string, string> = POI_COLORS;

export function formatPhp(v: number): string {
  if (v >= 1e9) return `₱${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `₱${(v / 1e6).toFixed(1)}M`;
  return `₱${Math.round(v / 1e3).toLocaleString('en-PH')}K`;
}

export function formatPhpFull(v: number): string {
  return `₱${Math.round(v).toLocaleString('en-PH')}`;
}

export function formatClassLabel(bclass: string): string {
  if (bclass === 'mixed_use') return 'Mixed-Use';
  return bclass
    .split('_')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

export function formatHeightSourceBadge(source: unknown): {
  label: string;
  className: string;
} | null {
  if (source === 'measured') {
    return { label: 'Measured', className: 'badge badge-measured' };
  }
  if (source === 'floors') {
    return { label: 'From Floors', className: 'badge badge-floors' };
  }
  if (source === 'estimated') {
    return { label: 'Estimated', className: 'badge badge-estimated' };
  }
  return null;
}

export function formatClassSourceBadge(source: unknown): {
  label: string;
  className: string;
} | null {
  if (source === 'osm_poi_inside') {
    return { label: 'OSM POI (Inside)', className: 'badge badge-osm-poi' };
  }
  if (source === 'osm_poi_nearest') {
    return { label: 'OSM POI (Nearest)', className: 'badge badge-osm-poi' };
  }
  if (source === 'overture_poi_inside') {
    return { label: 'Overture Place (Inside)', className: 'badge badge-overture-poi' };
  }
  if (source === 'overture_poi_nearest') {
    return { label: 'Overture Place (Nearest)', className: 'badge badge-overture-poi' };
  }
  if (source === 'foursquare_poi_inside') {
    return { label: 'Foursquare (Inside)', className: 'badge badge-foursquare-poi' };
  }
  if (source === 'foursquare_poi_nearest') {
    return { label: 'Foursquare (Nearest)', className: 'badge badge-foursquare-poi' };
  }
  if (source === 'osm_landuse') {
    return { label: 'OSM Land Use', className: 'badge badge-landuse' };
  }
  if (source === 'osm_compound') {
    return { label: 'OSM Compound', className: 'badge badge-osm-poi' };
  }
  if (source === 'name_keyword') {
    return { label: 'Building Name', className: 'badge badge-osm-poi' };
  }
  if (source === 'morph_arterial') {
    return { label: 'Inferred · Arterial', className: 'badge badge-inferred' };
  }
  if (source === 'morph_industrial') {
    return { label: 'Inferred · Industrial', className: 'badge badge-inferred' };
  }
  if (source === 'morph_residential') {
    return { label: 'Inferred · Residential', className: 'badge badge-inferred' };
  }
  if (source === 'morph_rural') {
    return { label: 'Inferred · Rural home', className: 'badge badge-inferred' };
  }
  if (source === 'morph_ancillary') {
    return { label: 'Inferred · Outbuilding', className: 'badge badge-inferred' };
  }
  if (source === 'ml_class') {
    return { label: 'Model estimate', className: 'badge badge-inferred' };
  }
  if (source === 'overture') {
    return { label: 'Overture', className: 'badge badge-floors' };
  }
  return null;
}

export function formatClassConfidenceBadge(confidence: unknown): {
  label: string;
  className: string;
} | null {
  if (confidence === 'verified') {
    return { label: 'Verified', className: 'badge badge-confidence-verified' };
  }
  if (confidence === 'medium') {
    return { label: 'Medium', className: 'badge badge-confidence-medium' };
  }
  if (confidence === 'inferred') {
    return { label: 'Inferred', className: 'badge badge-confidence-inferred' };
  }
  return null;
}

export function formatPoiSourcePill(
  source?: string,
  confidence?: number | null
): string {
  if (source === 'foursquare') {
    return typeof confidence === 'number'
      ? `Foursquare · ${Math.round(confidence * 100)}%`
      : 'Foursquare';
  }
  if (source === 'overture') {
    return typeof confidence === 'number'
      ? `Overture · ${Math.round(confidence * 100)}%`
      : 'Overture';
  }
  return 'OSM';
}

export function formatPropValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function PoiCard({
  poi,
  highlighted,
  buildingCenter,
}: {
  poi: BuildingPoiItem;
  highlighted: boolean;
  buildingCenter?: [number, number] | null;
}) {
  const catColor = CATEGORY_COLORS[poi.category] ?? CATEGORY_COLORS.other;
  const displayName = poi.name?.trim() || `${poi.poi_key}=${poi.poi_value}`;
  const matchLabel =
    poi.match_method === 'inside'
      ? 'Inside'
      : `Nearest · ${poi.match_distance_m.toFixed(1)}m`;

  const metaParts: string[] = [];
  if (poi.brand && poi.brand !== poi.name) metaParts.push(poi.brand);
  if (poi.cuisine) metaParts.push(poi.cuisine.replace(/;/g, ', '));
  if (poi.addr_street) metaParts.push(poi.addr_street);
  if (poi.phone) metaParts.push(poi.phone);

  const safeWebsite =
    poi.website && /^https?:\/\//i.test(poi.website) ? poi.website : null;

  const googleMapsUrl = poi.name?.trim()
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${poi.name.trim()} ${getPlaceMeta().displayName}`)}`
    : buildingCenter
      ? `https://www.google.com/maps/search/?api=1&query=${buildingCenter[1].toFixed(6)},${buildingCenter[0].toFixed(6)}`
      : null;

  return (
    <div className={`poi-card ${highlighted ? 'highlighted' : ''}`}>
      <div className="poi-card-header">
        <span className="poi-card-name">{displayName}</span>
        <span
          className={`badge ${
            poi.match_method === 'inside' ? 'badge-measured' : 'badge-osm-poi'
          }`}
        >
          {matchLabel}
        </span>
      </div>

      <div className="poi-card-tags">
        <span
          className="poi-cat-pill"
          style={{
            borderColor: catColor,
            color: catColor,
          }}
        >
          <span
            className="poi-cat-dot"
            style={{ backgroundColor: catColor }}
            aria-hidden="true"
          />
          {poi.category}
        </span>
        <code className="poi-tag">
          {poi.poi_key}={poi.poi_value}
        </code>
        <span
          className="poi-source-pill"
          title={poi.updated ? `Updated ${poi.updated}` : undefined}
        >
          {formatPoiSourcePill(poi.source, poi.confidence)}
          {poi.updated ? ` · ${poi.updated.slice(0, 7)}` : ''}
        </span>
        {poi.trust === 'unverified' && (
          <span
            className="poi-source-pill"
            style={{ borderColor: STATUS.warning, color: STATUS.warning }}
            title={`Location may be wrong. Votes: ${(poi.votes ?? []).join(', ')} (street/barangay vs pin, duplicate phone elsewhere, source)`}
          >
            Location unverified
          </span>
        )}
        {poi.trust === 'verified' && (
          <span
            className="poi-source-pill"
            title={`Votes: ${(poi.votes ?? []).join(', ')}`}
          >
            ✓ Verified
          </span>
        )}
      </div>

      {(metaParts.length > 0 || safeWebsite || googleMapsUrl) && (
        <div className="poi-card-meta">
          {metaParts.length > 0 && <span>{metaParts.join(' · ')}</span>}
          {safeWebsite && (
            <a
              href={safeWebsite}
              target="_blank"
              rel="noreferrer noopener"
              className="poi-link"
            >
              Website <ExternalLink size={10} />
            </a>
          )}
          {googleMapsUrl && (
            <a
              href={googleMapsUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="poi-link"
              title="Spot-check this place in Google Maps"
            >
              Google Maps <ExternalLink size={10} />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
