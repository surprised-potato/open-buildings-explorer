"""Command line for the barangay building scanner.

    uv run --extra ml python -m ml.buildings.scan seed
    uv run --extra ml python -m ml.buildings.scan queue --place valladolid [--barangay ID ...] [--rescan]
    uv run --extra ml python -m ml.buildings.scan queue --all
    uv run --extra ml python -m ml.buildings.scan run --gpu 0 [--imagery esri|google|xyz|geotiff]
    uv run --extra ml python -m ml.buildings.scan status
    uv run --extra ml python -m ml.buildings.scan stop --gpu 0
    uv run --extra ml python -m ml.buildings.scan export --place valladolid

The GTK window (tools/building-scan/scan_window.py) drives the same commands.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from ml.buildings.scan import state

DEFAULT_MODEL = state.REPO_ROOT / "ml" / "buildings" / "weights" / "buildings.onnx"


def _conn(args):
    conn = state.connect(args.db)
    if conn.execute("SELECT COUNT(*) FROM barangays").fetchone()[0] == 0:
        n = state.seed(conn)
        print(f"seeded {n} barangays")
    return conn


def cmd_seed(args) -> int:
    conn = state.connect(args.db)
    n = state.seed(conn, places=args.place or None)
    print(f"{n} barangays known")
    return 0


def cmd_queue(args) -> int:
    conn = _conn(args)
    if not (args.all or args.place):
        print("give --place SLUG or --all", file=sys.stderr)
        return 2
    n = state.queue(conn, place=args.place, brgy_ids=args.barangay or None, rescan=args.rescan)
    print(f"queued {n} barangays")
    return 0


def cmd_run(args) -> int:
    from ml.buildings.scan.detectors import make_detector
    from ml.buildings.scan.runner import ImageryOptions, run_worker

    def factory(gpu: int):
        if args.model.suffix == ".pt":  # fine-tuned YOLO-seg: settings come from its model card
            return make_detector(args.model, gpu=None if args.cpu else gpu, threshold=args.threshold)
        return make_detector(
            args.model,
            gpu=None if args.cpu else gpu,
            threshold=args.threshold,
            resolution_cm=args.resolution_cm,
            tile_px=args.tile_px,
            overlap_pct=args.overlap_pct,
            building_class=args.building_class,
        )

    opts = ImageryOptions(
        imagery=args.imagery,
        xyz_url=args.xyz_url,
        geotiffs=[Path(p) for p in (args.geotiff or [])],
        max_zoom=args.max_zoom,
        rps=args.rps,
        jitter=args.jitter,
    )
    return run_worker(
        gpu=args.gpu,
        detector_factory=factory,
        imagery_opts=opts,
        min_area_m2=args.min_area,
        idle_wait_s=args.idle_wait,
        db_path=args.db,
    )


def cmd_status(args) -> int:
    conn = _conn(args)
    s = state.summary(conn)
    print(
        f"scanned {s['done']}/{s['total']} barangays  (queued {s['queued']}, running {s['running']}, "
        f"failed {s['failed']})"
    )
    if s["done"]:
        pct = 100.0 * s["new_candidates"] / s["baseline"] if s["baseline"] else 0.0
        print(
            f"scanned area: baseline {s['baseline']}, detected {s['detected']}, matched {s['matched']}, "
            f"new {s['new_candidates']} (+{pct:.1f}%)"
        )
    for w in state.workers(conn):
        print(f"GPU {w['gpu']}: {'running' if w['alive'] else 'stopped'} {w['current_place'] or ''} "
              f"{w['current_brgy'] or ''} {w['message'] or ''}")
    print()
    print(f"{'place':24} {'scanned':>9} {'baseline':>9} {'detected':>9} {'new':>7}")
    for r in state.place_rows(conn):
        print(
            f"{r['place']:24} {r['done'] or 0:>4}/{r['total']:<4} {r['baseline'] or 0:>9} "
            f"{r['detected'] or 0:>9} {r['new_candidates'] or 0:>7}"
        )
    return 0


def cmd_stop(args) -> int:
    conn = _conn(args)
    state.request_stop(conn, args.gpu)
    print(f"stop requested for GPU {args.gpu}; it finishes the current tile and exits")
    return 0


def cmd_export(args) -> int:
    from ml.buildings.scan.runner import export_place

    out, n = export_place(args.place, db_path=args.db)
    print(f"wrote {n} candidates to {out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m ml.buildings.scan", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", type=Path, default=state.DEFAULT_DB)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("seed", help="add every barangay of the region to the state DB")
    p.add_argument("--place", action="append")
    p.set_defaults(fn=cmd_seed)

    p = sub.add_parser("queue", help="queue barangays for scanning")
    p.add_argument("--place")
    p.add_argument("--barangay", action="append", help="barangay id from boundaries.geojson (repeatable)")
    p.add_argument("--all", action="store_true", help="the whole region")
    p.add_argument("--rescan", action="store_true", help="also re-queue barangays already scanned")
    p.set_defaults(fn=cmd_queue)

    p = sub.add_parser("run", help="run a worker until the queue is empty or a stop is requested")
    p.add_argument("--gpu", type=int, default=0)
    p.add_argument("--cpu", action="store_true", help="run the model on the CPU")
    p.add_argument("--model", type=Path, default=DEFAULT_MODEL, help=".onnx (Deepness) or .pt (fine-tuned YOLO-seg)")
    p.add_argument("--resolution-cm", type=float, help="override the model's cm/px")
    p.add_argument("--tile-px", type=int)
    p.add_argument("--overlap-pct", type=float)
    p.add_argument("--threshold", type=float)
    p.add_argument("--building-class", help="class name or index of buildings in a multi-class model")
    p.add_argument("--imagery", choices=["esri", "google", "xyz", "geotiff"], default="esri")
    p.add_argument("--xyz-url")
    p.add_argument("--geotiff", nargs="+")
    p.add_argument("--max-zoom", type=int)
    p.add_argument("--rps", type=float, help="average tile requests per second")
    p.add_argument("--jitter", type=float, help="random spread of each request delay, 0..0.95")
    p.add_argument("--min-area", type=float, default=15.0, help="smallest footprint kept, m²")
    p.add_argument("--idle-wait", type=float, default=0.0, help="poll this often for new work instead of exiting")
    p.set_defaults(fn=cmd_run)

    p = sub.add_parser("status", help="print progress")
    p.set_defaults(fn=cmd_status)

    p = sub.add_parser("stop", help="ask a worker to stop after its current tile")
    p.add_argument("--gpu", type=int, default=0)
    p.set_defaults(fn=cmd_stop)

    p = sub.add_parser("export", help="write a place's new candidates to public/data/<slug>/candidate_buildings.geojson")
    p.add_argument("--place", required=True)
    p.set_defaults(fn=cmd_export)

    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
