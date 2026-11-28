# NGCP Tower & Substation Detection Pipeline (`ml/power_grid/`)

Dual-scale computer vision + geometric corridor graph reconstruction wired directly into `public/data/_region/power_grid.geojson`.

## Architecture

1. **Geographic Holdout Labels (`extract_ph_labels.py`)**:
   - Extracts `35,927` towers, `808` substation polygons, and targeted look-alike hard negatives (`man_made=mast/water_tower`, solar plants, warehouses) from `data/osm/geofabrik/philippines-*.osm.pbf`.
   - **Zero spatial leakage**: Train = Luzon/Mindanao/E. Visayas, Val = Panay/Cebu, Holdout = Negros Island.
2. **Dual-Scale YOLO11 Models (`build_chips.py` + `train.py`)**:
   - **Substations (`YOLO11m-seg`, z17 `~1.19 m/px`, `640x640`)** → outputs simplified yard `Polygons`.
   - **HV Lattice Towers (`YOLO11m`, z18 `~0.59 m/px`, `640x640`)** → outputs `Point` centroids (`24 m × 24 m` box).
3. **Guided 2-Stage Scan & Honest CV-Only Corridor Linker (`infer_and_link.py` + `corridor_linker.py`)**:
   - **Stage 1**: Road/built-up corridor z17 scan for substations (skipping ocean & closed mountain forest via ESA WorldCover).
   - **Stage 2**: Wavefront z18 tower tracking seeded from substations, power plants, and dangling OSM line ends.
   - **Stage 3**: Collinear graph reconstruction (`65–560 m` span window + `960 m` 1-skip midpoint bridge, `< 25°` turn tolerance, chord pruning). Emits **only** CV-backed lines to `data/power/sources/ml_power_v1.geojson` (`confidence: "inferred"` → rendered dashed).
4. **1-Click Active-Learning Curation (`FeatureInspector` + `curate_detection.py`)**:
   - In `npm run dev`, click any dashed/inferred ML power feature on the map and click **✓ Approve** (promotes to `overrides/_region/power_manual.geojson`) or **✕ Reject False Positive** (adds to `overrides/_region/power_suppress.json` + logs to `data/power/ml/hard_negatives_feedback.json` for Round-2 retraining).

## Quickstart Commands

```bash
# 1. Extract nationwide PH train/val/test labels (~15 s, already run)
npm run ml:labels

# 2A. Fast Pilot Run (~25 min end-to-end on Bacolod)
uv run python ml/power_grid/build_chips.py --pilot --xyz-url "https://YOUR_TILE_ENDPOINT/{z}/{x}/{y}.jpg"
uv run python ml/power_grid/train.py --pilot
uv run python ml/power_grid/infer_and_link.py --place bacolod --xyz-url "https://YOUR_TILE_ENDPOINT/{z}/{x}/{y}.jpg"

# 2B. Full Province Training & Negros Scan (or pass --geotiff /path/to/ortho.tif)
uv run python ml/power_grid/build_chips.py --xyz-url "https://YOUR_TILE_ENDPOINT/{z}/{x}/{y}.jpg"
uv run python ml/power_grid/train.py
uv run python ml/power_grid/infer_and_link.py --xyz-url "https://YOUR_TILE_ENDPOINT/{z}/{x}/{y}.jpg"
```
