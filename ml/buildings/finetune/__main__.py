"""Command line for fine-tuning the building model.

    npm run ml:finetune -- chips                            # "negros": Metro Bacolod + Candoni + Sipalay, 120 each
    npm run ml:finetune -- chips --name negros --add escalante cauayan    # grow it later
    npm run ml:finetune -- train --dataset negros           # 60 epochs on both GPUs
    npm run ml:finetune -- train --dataset negros --from ml/buildings/weights/finetuned/<run>.pt   # fine-tune further
    npm run ml:finetune -- chips --pilot                    # the small LGU-held-out pilot set
    npm run ml:finetune -- resume RUN
    npm run ml:finetune -- evaluate --model ml/buildings/weights/ramp_XUnet_256.onnx --dataset pilot
    npm run ml:finetune -- status

The scan window's Training tab runs the same commands.
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import sys
from pathlib import Path

from ml.buildings.scan import state


def cmd_chips(args) -> int:
    from ml.buildings.finetune.chips import build_dataset, default_config, load_config, starter_config
    from ml.buildings.scan.runner import ImageryOptions

    name = args.name or ("pilot" if args.pilot else "negros")
    cfg = load_config(name)
    if cfg is not None:  # continue / extend an existing dataset
        if cfg.split_by == "barangay":
            for lgu in [*(args.lgus or []), *(args.add or [])]:
                if lgu not in cfg.lgus:
                    cfg.lgus.append(lgu)
        elif args.add:
            print("--add works on datasets split by barangay; this one holds out whole LGUs", file=sys.stderr)
            return 2
        if args.per_lgu:
            cfg.per_lgu = args.per_lgu
    elif args.pilot or args.test or args.val:
        cfg = default_config(name, pilot=args.pilot, test=args.test, val=args.val, per_lgu=args.per_lgu)
    else:
        cfg = starter_config(name, lgus=[*(args.lgus or []), *(args.add or [])] or None, per_lgu=args.per_lgu)
    if args.min_complete is not None:
        cfg.min_complete = args.min_complete
    if args.min_conf is not None:
        cfg.min_conf = args.min_conf
    if cfg.split_by == "barangay":
        print(f"dataset {name}: {len(cfg.lgus)} LGUs ({', '.join(cfg.lgus)}), {cfg.per_lgu} chips each, "
              f"split by barangay (~{cfg.test_frac:.0%} test, ~{cfg.val_frac:.0%} val); imagery {cfg.imagery} z{cfg.zoom}")
    else:
        print(f"dataset {name}: train {len(cfg.train)} LGUs, val {cfg.val}, test {cfg.test}; "
              f"{cfg.per_lgu} chips per training LGU; imagery {cfg.imagery} z{cfg.zoom}")
    s = build_dataset(cfg, imagery_opts=ImageryOptions(cfg.imagery, rps=args.rps, jitter=args.jitter))
    print(json.dumps(s, indent=2))
    return 0


def cmd_train(args) -> int:
    from ml.buildings.finetune.train import train

    epochs = 40 if args.pilot and args.epochs is None else (args.epochs or 60)
    device = args.device or ("0" if args.pilot else "0,1")
    out = train(args.dataset, run=args.run, base=args.start_from or args.base, epochs=epochs, batch=args.batch, device=device,
                amp=args.amp, evaluate_after=not args.no_eval)
    return 0 if out else 1


def cmd_resume(args) -> int:
    from ml.buildings.finetune.train import RUNS_DIR, train

    info = json.loads((RUNS_DIR / args.run / "run.json").read_text(encoding="utf-8"))
    out = train(info["dataset"], run=args.run, device=args.device or info.get("device", "0,1"), resume=True)
    return 0 if out else 1


def cmd_evaluate(args) -> int:
    from ml.buildings.finetune.evaluate import evaluate_and_record

    evaluate_and_record(Path(args.model), args.dataset, split=args.split, gpu=None if args.cpu else args.gpu)
    return 0


def cmd_status(args) -> int:
    from ml.buildings.finetune.chips import list_datasets
    from ml.buildings.finetune.train import list_models

    conn = state.connect()
    print("datasets:")
    for d in list_datasets():
        print(f"  {d['name']:12} train {d['train']:5} ({d['train_buildings']:,} buildings)  val {d['val']:4}  "
              f"test {d['test']:4}")
    print("models:")
    for m in list_models():
        t = m.get("last_test") or {}
        score = f"test F1 {t['f1']:.3f} P {t['precision']:.2f} R {t['recall']:.2f} merged {t['merged_rate']:.1%}" if t else "not evaluated"
        print(f"  {m['name']:40} {score}")
    print("recent jobs:")
    for j in state.jobs(conn, limit=8):
        print(f"  #{j['id']} {j['kind']:6} {j['name']:30} {j['state']:8} {j['done'] or 0}/{j['total'] or '?'}  "
              f"{j['message'] or ''}")
    return 0


def cmd_stop(args) -> int:
    conn = state.connect()
    for j in state.jobs(conn):
        if j["id"] == args.job and j["alive"]:
            state.job_request_stop(conn, j["id"])
            if j["kind"] != "chips":  # training/eval: signal the whole process group (DDP children too)
                try:
                    os.killpg(os.getpgid(j["pid"]), signal.SIGTERM)
                except ProcessLookupError:
                    pass
            print(f"stopping job #{j['id']}")
            return 0
    print(f"job #{args.job} is not running", file=sys.stderr)
    return 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m ml.buildings.finetune", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("chips", help="build (or continue building) a chip dataset")
    p.add_argument("--name", help="dataset name (default negros); an existing name is continued / extended")
    p.add_argument("--lgus", nargs="+", help="LGUs of a new dataset (default: Metro Bacolod + Candoni + Sipalay)")
    p.add_argument("--add", nargs="+", help="LGUs to add to an existing dataset")
    p.add_argument("--pilot", action="store_true", help="small dataset (~240 chips): Bacolod, Bago, Talisay + 1 val + 2 test LGUs")
    p.add_argument("--per-lgu", type=int)
    p.add_argument("--test", nargs="+", help="hold out whole LGUs for testing instead of splitting by barangay")
    p.add_argument("--val", nargs="+", help="hold out whole LGUs for validation instead of splitting by barangay")
    p.add_argument("--min-complete", type=float, help="share of a chip's buildings that must be labelled (0.75)")
    p.add_argument("--min-conf", type=float, help="Google footprint confidence for a label (0.75)")
    p.add_argument("--rps", type=float)
    p.add_argument("--jitter", type=float)
    p.set_defaults(fn=cmd_chips)

    p = sub.add_parser("train", help="fine-tune YOLO11-seg on a dataset")
    p.add_argument("--dataset", required=True)
    p.add_argument("--run")
    p.add_argument("--base", default="yolo11m-seg.pt", help="yolo11s-seg.pt / yolo11m-seg.pt / yolo11l-seg.pt")
    p.add_argument("--from", dest="start_from", help="continue from an earlier fine-tuned model (.pt) instead of --base")
    p.add_argument("--epochs", type=int)
    p.add_argument("--batch", type=int, default=16)
    p.add_argument("--device", help="'0,1' (both GPUs), '0' or '1'")
    p.add_argument("--pilot", action="store_true", help="40 epochs on GPU 0")
    p.add_argument("--amp", action="store_true", help="mixed precision (faster, but gave NaN validation here)")
    p.add_argument("--no-eval", action="store_true")
    p.set_defaults(fn=cmd_train)

    p = sub.add_parser("resume", help="continue a stopped training run")
    p.add_argument("run")
    p.add_argument("--device")
    p.set_defaults(fn=cmd_resume)

    p = sub.add_parser("evaluate", help="score a model (.onnx or .pt) on a dataset's test chips")
    p.add_argument("--model", required=True)
    p.add_argument("--dataset", required=True)
    p.add_argument("--split", default="test")
    p.add_argument("--gpu", type=int, default=0)
    p.add_argument("--cpu", action="store_true")
    p.set_defaults(fn=cmd_evaluate)

    p = sub.add_parser("status")
    p.set_defaults(fn=cmd_status)

    p = sub.add_parser("stop", help="stop a running job by id (see status)")
    p.add_argument("job", type=int)
    p.set_defaults(fn=cmd_stop)

    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
