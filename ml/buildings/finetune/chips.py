"""Build a YOLO segmentation dataset of Negros imagery chips labelled with our footprints.

Chips are 640 px squares at zoom 19 (about 188 m), centred on randomly picked label footprints, spread over
each LGU's barangays, plus a share of empty chips. A chip is used only when its labels cover at least 75% of the
buildings in it, so roofs without a label don't teach the model "no building". Train, val and test are
split by LGU, so no place appears in two of them.

Planning is seeded, so running the same command again plans the same chips and skips those already on disk.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import random
import signal
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import shapely
from PIL import Image
from shapely import STRtree
from shapely.geometry import box, shape
from shapely.ops import unary_union

from ml.buildings.finetune.labels import Footprints, completeness, label_mask, load_footprints
from ml.buildings.scan import state
from ml.buildings.scan.runner import ImageryOptions, build_imagery
from ml.power_grid.build_chips import _polygon_to_yolo_seg
from ml.power_grid.geo_utils import WindowSpec, meters_per_pixel
from ml.power_grid.imagery import TileBlocked

REPO_ROOT = state.REPO_ROOT
FINETUNE_DIR = REPO_ROOT / "data" / "buildings" / "ml" / "finetune"
DATASETS_DIR = FINETUNE_DIR / "datasets"

ZOOM = 19
CHIP_PX = 640
DEFAULT_TEST = ["valladolid", "sipalay"]
DEFAULT_VAL = ["silay", "kabankalan"]
PILOT_TRAIN = ["bacolod", "bago", "talisay"]
# Metro Bacolod for urban roofs, Candoni and Sipalay for rural ones.
STARTER_LGUS = ["bacolod", "talisay", "silay", "bago", "murcia", "candoni", "sipalay"]


@dataclass
class ChipPlan:
    stem: str
    split: str
    place: str
    barangay: str
    lon: float
    lat: float
    negative: bool
    n_labels: int
    n_all: int
    status: str = "planned"  # planned / kept / no_imagery / no_labels


@dataclass
class DatasetConfig:
    """Two ways to split:

    - split_by="barangay" (default for new datasets): every LGU in `lgus` contributes chips to train, val and
      test; each barangay goes wholly to one split (about 15% test, 10% val), chosen by a stable hash, so
      adding LGUs later never moves an existing barangay to another split.
    - split_by="lgu": whole LGUs are held out (`train`, `val`, `test` lists), as in the pilot.
    """

    name: str
    train: list[str] = field(default_factory=list)
    val: list[str] = field(default_factory=list)
    test: list[str] = field(default_factory=list)
    split_by: str = "lgu"
    lgus: list[str] = field(default_factory=list)
    test_frac: float = 0.15
    val_frac: float = 0.10
    per_lgu: int = 200
    per_lgu_holdout: int | None = None  # chips per val/test LGU (default: same as per_lgu)
    neg_frac: float = 0.1
    min_complete: float = 0.75
    min_conf: float = 0.75
    imagery: str = "google"
    zoom: int = ZOOM
    chip_px: int = CHIP_PX
    seed: int = 42

    @property
    def root(self) -> Path:
        return DATASETS_DIR / self.name

    def split_of(self, place: str) -> str | None:
        """Split of a whole LGU (lgu mode only)."""
        for split in ("test", "val", "train"):
            if place in getattr(self, split):
                return split
        return None

    def places(self) -> list[str]:
        if self.split_by == "barangay":
            return list(self.lgus)
        return [*self.train, *self.val, *self.test]


def barangay_splits(place: str, brgy_ids: list[str], test_frac: float, val_frac: float) -> dict[str, str]:
    """Stable barangay -> split for one LGU: barangays ordered by a hash of their id, the first ~test_frac
    to test and the next ~val_frac to val (at least one each when the LGU has 3+ barangays)."""
    order = sorted(brgy_ids, key=lambda b: hashlib.sha1(f"{place}/{b}".encode()).hexdigest())
    n = len(order)
    n_test = max(1, round(n * test_frac)) if n >= 3 else 0
    n_val = max(1, round(n * val_frac)) if n >= 3 else 0
    out = {}
    for i, b in enumerate(order):
        out[b] = "test" if i < n_test else ("val" if i < n_test + n_val else "train")
    return out


def load_config(name: str) -> DatasetConfig | None:
    path = DATASETS_DIR / name / "config.json"
    if not path.exists():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    known = {f for f in DatasetConfig.__dataclass_fields__}
    return DatasetConfig(**{k: v for k, v in data.items() if k in known})


def starter_config(name: str, lgus: list[str] | None = None, per_lgu: int | None = None) -> DatasetConfig:
    return DatasetConfig(name=name, split_by="barangay", lgus=list(lgus or STARTER_LGUS), per_lgu=per_lgu or 120)


def default_config(name: str, *, pilot: bool = False, test=None, val=None, per_lgu=None) -> DatasetConfig:
    test = list(test or DEFAULT_TEST)
    val = list(val or DEFAULT_VAL)
    if pilot:
        return DatasetConfig(name=name, train=PILOT_TRAIN, val=val[:1], test=test,
                             per_lgu=per_lgu or 60, per_lgu_holdout=30)
    held = set(test) | set(val)
    train = [p["slug"] for p in state.region_places() if p["slug"] not in held]
    return DatasetConfig(name=name, train=train, val=val, test=test, per_lgu=per_lgu or 200)


def check_split(cfg: DatasetConfig) -> None:
    if cfg.split_by == "barangay":
        if len(set(cfg.lgus)) != len(cfg.lgus):
            raise ValueError("an LGU is listed twice")
        return
    sets = {k: set(getattr(cfg, k)) for k in ("train", "val", "test")}
    for a, b in (("train", "val"), ("train", "test"), ("val", "test")):
        both = sets[a] & sets[b]
        if both:
            raise ValueError(f"LGU(s) in both {a} and {b}: {sorted(both)}")


# ---------------------------------------------------------------------------------------------- planning


def chip_half_deg(lat: float, zoom: int, chip_px: int) -> tuple[float, float]:
    half_m = chip_px * meters_per_pixel(lat, zoom) / 2.0
    return half_m / (111_320.0 * math.cos(math.radians(lat))), half_m / 110_570.0


def count_in_chip(fp: Footprints, labels: np.ndarray, lon: float, lat: float, hx: float, hy: float) -> tuple[int, int]:
    """(label footprints, all footprints) whose centroid is inside the chip."""
    inside = (np.abs(fp.cx - lon) <= hx) & (np.abs(fp.cy - lat) <= hy)
    return int((inside & labels).sum()), int(inside.sum())


def plan_place(cfg: DatasetConfig, place: str, fp: Footprints, labels: np.ndarray, rng: random.Random) -> tuple[list[ChipPlan], dict[str, int]]:
    feats = state.load_barangay_features(place)
    brgys = [(str(f["properties"]["name"]), shape(f["geometry"])) for f in feats]
    brgys = [(n, g if g.is_valid else g.buffer(0)) for n, g in brgys]
    if cfg.split_by == "barangay":
        by_id = barangay_splits(place, [str(f["properties"]["id"]) for f in feats], cfg.test_frac, cfg.val_frac)
        brgy_split = {str(f["properties"]["name"]): by_id[str(f["properties"]["id"])] for f in feats}
        n_target = cfg.per_lgu
    else:
        lgu_split = cfg.split_of(place)
        assert lgu_split
        brgy_split = {n: lgu_split for n, _ in brgys}
        n_target = cfg.per_lgu if lgu_split == "train" else (cfg.per_lgu_holdout or cfg.per_lgu)
    n_neg = int(round(n_target * cfg.neg_frac))
    n_pos = n_target - n_neg
    lat0 = float(np.nanmean(fp.cy)) if len(fp) else 10.4
    hx, hy = chip_half_deg(lat0, cfg.zoom, cfg.chip_px)
    # Centres at least 0.7 chip apart within a split; chips of different splits may not overlap at all.
    sep_same, sep_other = 1.4, 2.05  # in half-chip units
    plans: list[ChipPlan] = []
    stats = {"incomplete": 0, "too_close": 0}
    centres: list[tuple[float, float, str]] = []

    def far_enough(lon: float, lat: float, split: str) -> bool:
        for x, y, sp in centres:
            sep = sep_same if sp == split else sep_other
            if abs(lon - x) <= sep * hx and abs(lat - y) <= sep * hy:
                return False
        return True

    # positives: quota per barangay ~ sqrt(label count)
    lab_idx = np.flatnonzero(labels)
    per_brgy: list[tuple[str, np.ndarray]] = []
    for name, poly in brgys:
        shapely.prepare(poly)
        inside = shapely.contains_xy(poly, fp.cx[lab_idx], fp.cy[lab_idx])
        per_brgy.append((name, lab_idx[inside]))
    weights = np.array([math.sqrt(len(ix)) for _, ix in per_brgy], dtype=float)
    if weights.sum() > 0:
        quotas = np.floor(weights / weights.sum() * n_pos).astype(int)
        for i in np.argsort(-weights)[: n_pos - quotas.sum()]:
            quotas[i] += 1
        for (name, ix), quota in zip(per_brgy, quotas):
            pool = list(ix)
            rng.shuffle(pool)
            got = 0
            for j in pool[: max(quota * 25, 50)]:
                if got >= quota:
                    break
                lon, lat = float(fp.cx[j]), float(fp.cy[j])
                split = brgy_split[name]
                if not far_enough(lon, lat, split):
                    stats["too_close"] += 1
                    continue
                n_lab, n_all = count_in_chip(fp, labels, lon, lat, hx, hy)
                if completeness(n_lab, n_all) < cfg.min_complete:
                    stats["incomplete"] += 1
                    continue
                centres.append((lon, lat, split))
                plans.append(ChipPlan(f"{place}_{len(plans):04d}", split, place, name, lon, lat, False, n_lab, n_all))
                got += 1

    # negatives: random points in barangays with no building in the chip at all
    tries = 0
    neg = 0
    while neg < n_neg and tries < n_neg * 60 and brgys:
        tries += 1
        name, poly = brgys[rng.randrange(len(brgys))]
        minx, miny, maxx, maxy = poly.bounds
        lon, lat = rng.uniform(minx, maxx), rng.uniform(miny, maxy)
        split = brgy_split[name]
        if not shapely.contains_xy(poly, lon, lat) or not far_enough(lon, lat, split):
            continue
        n_lab, n_all = count_in_chip(fp, labels, lon, lat, hx, hy)
        if n_all:
            continue
        centres.append((lon, lat, split))
        plans.append(ChipPlan(f"{place}_{len(plans):04d}", split, place, name, lon, lat, True, 0, 0))
        neg += 1
    return plans, stats


def place_bbox(place: str) -> tuple[float, float, float, float]:
    geoms = [shape(f["geometry"]) for f in state.load_barangay_features(place)]
    if not geoms:
        raise ValueError(f"{place}: no barangays in {state.boundaries_path(place)}")
    return tuple(unary_union(geoms).bounds)  # type: ignore[return-value]


# ---------------------------------------------------------------------------------------------- writing


def write_data_yaml(root: Path) -> Path:
    path = root / "data.yaml"
    path.write_text(
        f"path: {root.resolve()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n  0: building\n",
        encoding="utf-8",
    )
    return path


def chip_paths(root: Path, plan: ChipPlan) -> tuple[Path, Path]:
    return root / "images" / plan.split / f"{plan.stem}.jpg", root / "labels" / plan.split / f"{plan.stem}.txt"


def label_lines(spec: WindowSpec, tree: STRtree, geoms: np.ndarray) -> list[str]:
    lines: list[str] = []
    for i in tree.query(box(*spec.bounds_lonlat()), predicate="intersects"):
        lines.extend(_polygon_to_yolo_seg(geoms[int(i)], spec))
    return lines


def build_dataset(cfg: DatasetConfig, *, imagery_opts: ImageryOptions | None = None,
                  log=print, db_path: Path = state.DEFAULT_DB) -> dict[str, Any]:
    check_split(cfg)
    root = cfg.root
    for split in ("train", "val", "test"):
        (root / "images" / split).mkdir(parents=True, exist_ok=True)
        (root / "labels" / split).mkdir(parents=True, exist_ok=True)
    (root / "config.json").write_text(json.dumps(asdict(cfg), indent=2), encoding="utf-8")
    write_data_yaml(root)

    conn = state.connect(db_path)
    job = state.job_start(conn, "chips", cfg.name, pid=os.getpid(), message="planning chips…")
    stop = {"flag": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(flag=True))
    signal.signal(signal.SIGINT, lambda *_: stop.update(flag=True))

    def should_stop() -> bool:
        return stop["flag"] or state.job_stop_requested(conn, job)

    manifest: list[ChipPlan] = []
    plan_stats: dict[str, dict[str, int]] = {}
    try:
        imagery = build_imagery(imagery_opts or ImageryOptions(cfg.imagery))
        # Pass 1: plan every place (so the total is known up front).
        for place in cfg.places():
            fp = load_footprints(place_bbox(place))
            labels = label_mask(fp, cfg.min_conf)
            # A generator per LGU, so adding LGUs later leaves every existing LGU's chips unchanged.
            plans, stats = plan_place(cfg, place, fp, labels, random.Random(f"{cfg.seed}:{place}"))
            manifest.extend(plans)
            plan_stats[place] = {"footprints": len(fp), "labels": int(labels.sum()), "chips": len(plans), **stats}
            log(f"planned {place}: {len(plans)} chips from {int(labels.sum()):,} labels / {len(fp):,} footprints "
                f"({stats['incomplete']} spots skipped as incomplete)")
            state.job_update(conn, job, total=len(manifest), message=f"planned {place}")
            if should_stop():
                raise InterruptedError
        _write_manifest(root, cfg, manifest, plan_stats)

        # Pass 2: fetch imagery and write labels, one place at a time.
        done = kept = skipped = 0
        t0 = time.monotonic()
        for place in cfg.places():
            # Nearby chips one after another: neighbours share edge tiles, which then come from the cache.
            todo = sorted((p for p in manifest if p.place == place),
                          key=lambda p: (p.barangay, round(p.lat, 3), p.lon))
            fp = load_footprints(place_bbox(place))
            lab = fp.geoms[label_mask(fp, cfg.min_conf)]
            tree = STRtree(lab)
            for plan in todo:
                if should_stop():
                    raise InterruptedError
                img_path, lbl_path = chip_paths(root, plan)
                if img_path.exists() and lbl_path.exists():
                    plan.status = "kept"
                else:
                    spec = WindowSpec(plan.lon, plan.lat, zoom=cfg.zoom, size_px=cfg.chip_px)
                    rgb = imagery.provider.fetch_window_rgb(spec)
                    if rgb is None:
                        plan.status = "no_imagery"
                    else:
                        lines = label_lines(spec, tree, lab)
                        if not lines and not plan.negative:
                            plan.status = "no_labels"
                        else:
                            Image.fromarray(rgb).save(img_path, format="JPEG", quality=92)
                            lbl_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
                            plan.status = "kept"
                done += 1
                kept += plan.status == "kept"
                skipped += plan.status != "kept"
                rate = done / max(1e-6, time.monotonic() - t0)
                state.job_update(
                    conn, job, done=done, kept=kept, skipped=skipped,
                    message=f"{place}: {plan.stem} · {imagery.provider.fetched:,} tiles downloaded · "
                            f"{rate * 60:.1f} chips/min",
                )
            _write_manifest(root, cfg, manifest, plan_stats)
            log(f"{place}: chips done ({kept} kept, {skipped} skipped so far)")
    except InterruptedError:
        _write_manifest(root, cfg, manifest, plan_stats)
        state.job_finish(conn, job, "stopped", "stopped; run again to continue where it left off")
        log("stopped")
        return summarize(root)
    except TileBlocked as e:
        _write_manifest(root, cfg, manifest, plan_stats)
        state.job_finish(conn, job, "failed", f"rate-limited by the tile server: {e}")
        log(f"tile server refused us: {e}")
        raise
    except Exception as e:  # noqa: BLE001
        state.job_finish(conn, job, "failed", f"{type(e).__name__}: {e}")
        raise
    s = summarize(root)
    state.job_finish(conn, job, "done", f"{s['train']} train / {s['val']} val / {s['test']} test chips")
    return s


def _write_manifest(root: Path, cfg: DatasetConfig, plans: list[ChipPlan], stats: dict) -> None:
    data = {"config": asdict(cfg), "plan_stats": stats, "chips": [asdict(p) for p in plans]}
    tmp = root / "manifest.json.tmp"
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(root / "manifest.json")


def summarize(root: Path) -> dict[str, Any]:
    out: dict[str, Any] = {"name": root.name, "path": str(root)}
    for split in ("train", "val", "test"):
        imgs = list((root / "images" / split).glob("*.jpg"))
        n_inst = 0
        for p in imgs:
            lbl = root / "labels" / split / f"{p.stem}.txt"
            if lbl.exists():
                n_inst += sum(1 for line in lbl.read_text().splitlines() if line.strip())
        out[split] = len(imgs)
        out[f"{split}_buildings"] = n_inst
    return out


def list_datasets() -> list[dict[str, Any]]:
    if not DATASETS_DIR.exists():
        return []
    return [summarize(p) for p in sorted(DATASETS_DIR.iterdir()) if (p / "data.yaml").exists()]
