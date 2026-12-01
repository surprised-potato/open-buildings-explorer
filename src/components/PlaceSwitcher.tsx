import { ChevronDown, MapPin, Pin, PinOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTwinStore } from '../layers/registry';
import { PLACE_SLUG, getPlaceMeta, loadPlaceIndex, setActivePlace, type PlaceIndexEntry } from '../utils/place';
import { getRegionTiles } from '../utils/regionTiles';
import { Tooltip } from './Tooltip';
import { DATA_BASE } from '../utils/appBase';

interface PlaceSwitcherProps {
  onFlyTo?: (camera: { center: [number, number]; zoom?: number; pitch?: number; bearing?: number }) => void;
  onNotify?: (message: string) => void;
}

/**
 * Dropdown of the places that have been built (data/places.json). With province-wide tiles, choosing one makes
 * it the active LGU in place and flies there, and a pin locks it so panning no longer changes it. Without them,
 * switching reloads the app on that place.
 */
export function PlaceSwitcher({ onFlyTo, onNotify }: PlaceSwitcherProps = {}) {
  const { placeVersion, followView, setFollowView } = useTwinStore();
  const [places, setPlaces] = useState<PlaceIndexEntry[]>([]);
  const region = Boolean(getRegionTiles());

  useEffect(() => {
    let live = true;
    void loadPlaceIndex(DATA_BASE).then((list) => {
      if (live) setPlaces(list);
    });
    return () => {
      live = false;
    };
  }, []);

  const meta = getPlaceMeta();
  if (places.length < 2) {
    return <h1 className="hud-topbar-title">{meta.displayName}</h1>;
  }
  const sorted = [...places].sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <span className="place-switcher-row" data-place-version={placeVersion}>
      <label className="place-switcher" title="Switch city or municipality">
        <span className="sr-only">City or municipality</span>
        <MapPin size={13} aria-hidden="true" />
        <select
          value={PLACE_SLUG}
          aria-label="City or municipality"
          onChange={(e) => {
            const slug = e.target.value;
            if (!region) {
              // Drop the camera and layer state of the old place; the new one opens at its home view.
              window.location.hash = slug === 'bacolod' ? '' : `place=${slug}`;
              window.location.reload();
              return;
            }
            setActivePlace(DATA_BASE, slug)
              .then((m) => onFlyTo?.(m.homeView))
              .catch((err: Error) => onNotify?.(`Could not open ${slug}: ${err.message}`));
          }}
        >
          {sorted.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.displayName}
            </option>
          ))}
        </select>
        <ChevronDown size={13} aria-hidden="true" className="place-switcher-chevron" />
      </label>
      {region && (
        <Tooltip
          side="bottom"
          content={
            followView ? (
              <>
                <strong>Following the view</strong>
                The LGU in the middle of the map becomes the active one as you pan (its simulation, reports and
                search). Click to keep {meta.displayName}.
              </>
            ) : (
              <>
                <strong>Pinned to {meta.displayName}</strong>
                Panning into other LGUs keeps this one active. Click to follow the view again.
              </>
            )
          }
        >
          <button
            type="button"
            className={`place-pin ${followView ? '' : 'active'}`}
            aria-pressed={!followView}
            aria-label={followView ? `Pin ${meta.displayName}` : 'Follow the view'}
            onClick={() => setFollowView(!followView)}
          >
            {followView ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
          </button>
        </Tooltip>
      )}
    </span>
  );
}
