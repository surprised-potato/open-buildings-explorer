# Fine-tuning the building model

This fine-tunes a YOLO11-seg instance-segmentation model on Negros imagery, using the footprints we already have as labels. The result plugs into the barangay scanner (`ml/buildings/scan/`). Each building comes out as its own polygon, so neighbouring roofs no longer merge.

## The easy way

Open the **Training** tab of `npm run ml:scan`:

1. **Training chips.** The default dataset, `negros`, takes 120 chips from each of Metro Bacolod (Bacolod, Talisay, Silay, Bago, Murcia) for urban roofs and Candoni and Sipalay for rural ones. Press **Build / extend chips**. To grow it later, add LGU slugs to the list and press the button again with the same name. Chips already on disk are kept, and stopping and restarting continues where it left off.
2. **Fine-tune.** Pick the dataset, epochs and GPUs. For *Start from*, pick a COCO base for a first run, or **continue** one of your fine-tuned models after adding data. Press **Train**. The per-epoch table fills in as it goes. **Stop**, then **Resume last run**, continues from the last finished epoch.
3. **Models.** A finished run is scored on the test chips automatically. Select any model, including the RAMP ONNX model, and press **Evaluate selected on dataset** to compare them on the same chips. Then press **Use selected for scanning**.

A GPU that is training can't run a scan worker at the same time, and the reverse.

## Command line

```bash
npm run ml:finetune -- chips                                     # "negros": Metro Bacolod + Candoni + Sipalay
npm run ml:finetune -- train --dataset negros --epochs 60 --device 0,1
npm run ml:finetune -- evaluate --model ml/buildings/weights/ramp_XUnet_256.onnx --dataset negros
# later: more LGUs, then continue from the last model
npm run ml:finetune -- chips --name negros --add escalante cauayan
npm run ml:finetune -- train --dataset negros --from ml/buildings/weights/finetuned/<run>.pt --epochs 30
npm run ml:finetune -- chips --pilot                             # the small LGU-held-out pilot set
npm run ml:finetune -- status
npm run ml:scan:run -- --imagery google --model ml/buildings/weights/finetuned/<run>.pt
```

## How the dataset is made

| Step | What happens |
|---|---|
| Imagery | Google satellite at zoom 19 (about 0.29 m/px), in 640 px chips (about 188 m across). Downloads use the scanner's rate limit (about 2 tiles/s, randomized) and its tile cache, so areas used for training are free to scan later. |
| Labels | OSM footprints, plus Google Open Buildings footprints with confidence ≥ 0.75 (`--min-conf`). A Google footprint that duplicates an OSM one is dropped, so OSM wins. Microsoft footprints are not labels. |
| Completeness | A chip is used only when labels cover at least 75% of all Overture buildings in it (`--min-complete`). Otherwise unlabelled real roofs would teach the model "no building". About 10% of chips are empty ground. |
| Order | Chips are downloaded barangay by barangay, nearest first, so neighbours share cached edge tiles. |
| Placement | Chip centres are random label footprints, spread over the barangays (quota per barangay proportional to the square root of its building count) and kept apart so chips barely overlap. Planning is seeded, so a rerun plans the same chips. |
| Split | By barangay: in every LGU, about 15% of barangays are test and 10% val, chosen by a stable hash of the barangay id. Adding LGUs later never moves an existing barangay to another split. Chips of different splits never overlap. Each LGU's chips come from its own seeded generator, so adding LGUs leaves the existing chips unchanged. (The pilot instead holds out whole LGUs: test Valladolid and Sipalay, val Silay.) |

Output goes to `data/buildings/ml/finetune/datasets/<name>/`:
- `images/{train,val,test}/`
- `labels/…` (YOLO segmentation format)
- `data.yaml`
- `config.json`
- `manifest.json`, which records every chip with its label counts and status (kept, no imagery or no labels).

## Training

- **Base model:** Ultralytics `yolo11m-seg.pt` (s and l are also offered). It is downloaded once into `ml/buildings/weights/`.
- **Settings:** 640 px input, batch 16, data loader workers capped at 4 for the pipeline memory limits.
- **Precision:** full precision by default. Mixed precision (`--amp`) made validation losses `NaN` on these GPUs, so validation scores read 0 and the wrong epoch was kept as best.
- **Augmentation:** any rotation, both flips, colour jitter, scale and mosaic.
- **Run folder:** `build/ml_buildings/runs/<run>/` holds Ultralytics' output, including `results.csv`, the plots, and `weights/best.pt` and `last.pt`.
- **Finished model:** `ml/buildings/weights/finetuned/<run>.pt` plus a model card `<run>.json`. The card holds the imagery, zoom, m/px and tile size the scanner needs, the validation scores, and the test scores.

## Scores

`evaluate` runs a model at its own ground resolution on the test chips. Each labelled building can be matched by one detection with IoU ≥ 0.5.

| Score | Meaning |
|---|---|
| precision | matched detections / all detections |
| recall | matched labels / all labels |
| F1 | both combined |
| merged roofs | detections that cover two or more labelled buildings |

When a dataset grows, its test set grows too. Scores are kept per dataset in the model card, so compare models evaluated on the same dataset version (press **Evaluate** to re-score older models).

Labels are only about 75%+ complete, so precision is a lower bound: some "false" detections are real roofs without a label. Use the scores to compare models on the same dataset, not as absolute accuracy.
