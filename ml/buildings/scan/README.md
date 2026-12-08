# Barangay building scanner

This scans each barangay with a building-segmentation model and counts what it finds against the buildings we already have (Overture: Google Open Buildings + OSM + Microsoft). Detections with no known building under them become **new candidates** to review.

This is the headless version of what the Deepness QGIS plugin does by hand. It uses the same ONNX models, tiles the barangay polygon itself, and reads imagery straight from a tile server or from local GeoTIFFs.

## Set up once

1. Install the Python dependencies: `uv sync --extra ml --inexact`. This adds `onnxruntime-gpu`.
2. Put a Deepness building model at `ml/buildings/weights/buildings.onnx`. That folder is gitignored. You can pick another file in the window or pass `--model`.
   - **Buildings Segmentation (RampDataset)** from the [Deepness Model ZOO](https://qgis-plugin-deepness.readthedocs.io/en/latest/main/model_zoo/MODEL_ZOO.html) is the default choice: 256 px tiles at 50 cm/px (its metadata; the zoo page says 40), trained on RAMP's global building labels.
   - The landcover.ai model also has a building class, but it was trained on Poland only. To use it, pass `--building-class building`.
   - The model's resolution, tile size, overlap and threshold are read from its ONNX metadata. Override them with `--resolution-cm`, `--tile-px`, `--overlap-pct` and `--threshold`.
3. Optionally, add the desktop launcher with `tools/building-scan/install.sh`.

## Use

```bash
npm run ml:scan                 # the GTK window: queue, start/stop workers, watch counts
```

In the window:
1. Select LGUs or barangays and press **Queue selected**.
2. Pick the imagery source.
3. Press **Start** on GPU 0, and on GPU 1 if you want a second worker.

Workers keep running if you close the window. Reopen it at any time to watch them. **Stop** lets the worker finish its current tile and puts the barangay it was on back at the front of the queue. Double-click a scanned barangay, or use **Open in QGIS**, to review the barangay outline and its detections (`status` is `new` or `matched`) over imagery.

The same thing from the command line:

```bash
uv run --extra ml python -m ml.buildings.scan queue --place valladolid
uv run --extra ml python -m ml.buildings.scan run --gpu 0 --imagery esri
uv run --extra ml python -m ml.buildings.scan status
uv run --extra ml python -m ml.buildings.scan export --place valladolid   # → public/data/valladolid/candidate_buildings.geojson
```

## How a barangay is scanned

1. **Zoom.** The barangay polygon comes from `public/data/<slug>/boundaries.geojson`. The scan zoom is the lowest one at least as sharp as the model's resolution, capped by the source's maximum zoom.
2. **Tiling.** The polygon is covered with windows that overlap by the model's overlap setting. Each window is fetched, resized to the model's input size and segmented.
3. **Footprints.** Pieces from overlapping windows are unioned, so a roof cut by a seam becomes one footprint. Footprints are kept when their centroid is inside the barangay and they are at least 15 m² (`--min-area`).
4. **Baseline.** The baseline is the Overture buildings (`data/overture/negros-occidental/buildings-building.parquet`) whose centroid is in the barangay. That is the same rule as `building_count` in `barangay_analytics.json`, which the window shows as *Published*.
5. **Comparison.** A detection is *matched* when its IoU with a known building is at least 0.2, or when 30% of its own area lies on one. Everything else is a *new candidate*.

Results are written to:
- `data/buildings/ml/scan/<place>/<barangay id>.geojson` for each barangay.
- `data/buildings/ml/scan/state.sqlite` for counts and progress, which the window reads.
- `data/buildings/ml/scan/worker-<gpu>.log` for each worker's log.

## Imagery

| `--imagery` | Source | Max zoom | Requests |
|---|---|---|---|
| `esri` (default) | Esri World Imagery | 18 | 8 tiles/s |
| `google` | Google satellite (`lyrs=s`, the app's basemap without labels) | 20 | about 2 tiles/s, each delay randomized ±50%, and a 5–20 s pause between barangays |
| `xyz` | any `--xyz-url` template | 19 | 4 tiles/s |
| `geotiff` | local orthophotos or drone imagery (`--geotiff a.tif b.tif`) | 21 | — |

- Tiles are cached under `data/buildings/ml/tile_cache*`, so a tile is only downloaded once.
- If a server answers 403 or 429, the barangay is marked `failed: rate-limited` and the worker stops instead of retrying.
- Web imagery terms limit using tiles to derive data, so keep candidates internal until someone has reviewed them.
