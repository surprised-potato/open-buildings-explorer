"""Train the learned building-class model from every place's evidenced buildings.

Run `pipeline.py --all --only osm --force` first: each place's classifier dumps `build/<slug>/class_features.npz`
(features for every building, and the evidenced class group where there is real evidence). This script pools them,
cross-validates by whole place (so the score is for towns the model has never seen), and writes the model:

    overrides/building_class_model.json          flattened forest, applied by enrich_osm_buildings.py
    overrides/building_class_model_report.json   cross-validated precision and recall

Needs scikit-learn: `uv sync --extra train`.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import building_class_model as bcm  # noqa: E402

BUILD = bcm.REPO_ROOT / "build"
REPORT_PATH = bcm.MODEL_PATH.with_name("building_class_model_report.json")


def load_all() -> tuple[np.ndarray, np.ndarray, np.ndarray, list[str]]:
    xs, ys, gs, slugs = [], [], [], []
    for f in sorted(BUILD.glob("*/class_features.npz")):
        d = np.load(f)
        if list(d["features"]) != bcm.FEATURES:
            raise SystemExit(f"{f} has a different feature set; rerun the osm stage")
        slugs.append(f.parent.name)
        xs.append(d["X"])
        ys.append(d["y"])
        gs.append(np.full(len(d["y"]), len(slugs) - 1))
    return np.concatenate(xs), np.concatenate(ys), np.concatenate(gs), slugs


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--trees", type=int, default=60)
    ap.add_argument("--max-leaf-nodes", type=int, default=300)
    ap.add_argument("--max-train", type=int, default=120_000, help="cap on training rows per fit (stratified subsample)")
    ap.add_argument("--folds", type=int, default=5)
    args = ap.parse_args()

    from sklearn.ensemble import RandomForestClassifier
    from sklearn.model_selection import GroupKFold

    X, y, g, slugs = load_all()
    lab = y >= 0
    Xl, yl, gl = X[lab].astype(np.float64), y[lab].astype(int), g[lab]
    print(f"{len(slugs)} places, {len(X):,} buildings, {len(yl):,} with evidence: "
          f"{dict(zip(bcm.GROUPS, np.bincount(yl, minlength=len(bcm.GROUPS)).tolist()))}")

    def fit(Xt: np.ndarray, yt: np.ndarray) -> RandomForestClassifier:
        if len(yt) > args.max_train:
            rng = np.random.default_rng(7)
            pick = rng.choice(len(yt), args.max_train, replace=False)
            Xt, yt = Xt[pick], yt[pick]
        rf = RandomForestClassifier(
            n_estimators=args.trees, max_leaf_nodes=args.max_leaf_nodes, min_samples_leaf=5,
            class_weight="balanced_subsample", n_jobs=-1, random_state=7,
        )
        return rf.fit(Xt, yt)

    # Leave-places-out: every fold's test places are unseen by the model that scores them.
    proba = np.zeros((len(yl), len(bcm.GROUPS)))
    for tr, te in GroupKFold(n_splits=min(args.folds, len(set(gl)))).split(Xl, yl, gl):
        rf = fit(Xl[tr], yl[tr])
        proba[np.ix_(te, rf.classes_)] = rf.predict_proba(Xl[te])
    top = proba.argmax(axis=1)
    conf = proba.max(axis=1)

    report: dict = {"generated_at": datetime.now(timezone.utc).isoformat(), "places": len(slugs), "labelled": int(len(yl)), "groups": {}}
    print(f"\n{'group':<14}{'n':>8}  recall@0.5   precision at p>= 0.5 / 0.6 / 0.7 / 0.85   coverage at 0.6")
    for gi, name in enumerate(bcm.GROUPS):
        n = int((yl == gi).sum())
        row: dict = {"n": n}
        precs = []
        for t in (0.5, 0.6, 0.7, 0.85):
            sel = (top == gi) & (conf >= t)
            precs.append(float((yl[sel] == gi).mean()) if sel.sum() else None)
        rec = float(((top == gi) & (conf >= 0.5) & (yl == gi)).sum() / max(n, 1))
        cov = float(((top == gi) & (conf >= 0.6) & (yl == gi)).sum() / max(n, 1))
        row.update(recall_at_0_5=round(rec, 3), precision={str(t): (None if p is None else round(p, 3)) for t, p in zip((0.5, 0.6, 0.7, 0.85), precs)})
        report["groups"][name] = row
        print(f"{name:<14}{n:>8}  {rec:>9.2f}   " + "  ".join("  n/a " if p is None else f"{p:>6.2f}" for p in precs) + f"   {cov:>10.2f}")
    acc = float((top == yl).mean())
    report["accuracy"] = round(acc, 4)
    print(f"\nleave-places-out accuracy {acc:.3f} (a 'always residential' guess scores {float((yl == 0).mean()):.3f})")

    rf = fit(Xl, yl)
    model = bcm.forest_to_json(rf, {"trained_at": report["generated_at"], "places": slugs, "accuracy": report["accuracy"]})
    bcm.MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    bcm.MODEL_PATH.write_text(json.dumps(model, separators=(",", ":")) + "\n", encoding="utf-8")
    REPORT_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {bcm.MODEL_PATH} ({bcm.MODEL_PATH.stat().st_size / 1e6:.1f} MB) and {REPORT_PATH.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
