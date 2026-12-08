"""Scan progress kept in SQLite, shared by the worker (project venv) and the GTK window (system Python).

Standard library only. One row per barangay of every place in the region registry, so "scanned / total"
is right before anything has run. Workers claim queued rows one at a time; the window only reads, queues
and raises stop flags.
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from pathlib import Path
from typing import Any, Iterable

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DB = REPO_ROOT / "data" / "buildings" / "ml" / "scan" / "state.sqlite"
SCAN_DIR = DEFAULT_DB.parent
REGION_JSON = REPO_ROOT / "regions" / "negros-occidental.json"
PUBLIC_DATA = REPO_ROOT / "public" / "data"

STALE_AFTER_S = 120.0  # a running row whose worker has not beaten for this long goes back to the queue

STATUSES = ("pending", "queued", "running", "done", "failed")

SCHEMA = """
CREATE TABLE IF NOT EXISTS barangays (
    place TEXT NOT NULL,
    brgy_id TEXT NOT NULL,
    name TEXT NOT NULL,
    psgc TEXT,
    area_km2 REAL,
    status TEXT NOT NULL DEFAULT 'pending',
    queued_at REAL,
    tiles_total INTEGER,
    tiles_done INTEGER,
    tiles_skipped INTEGER,
    baseline_count INTEGER,
    published_count INTEGER,
    detected INTEGER,
    matched INTEGER,
    new_candidates INTEGER,
    unconfirmed INTEGER,
    new_area_m2 REAL,
    model TEXT,
    imagery TEXT,
    worker_gpu INTEGER,
    started_at REAL,
    finished_at REAL,
    heartbeat REAL,
    error TEXT,
    out_path TEXT,
    PRIMARY KEY (place, brgy_id)
);
CREATE INDEX IF NOT EXISTS barangays_status ON barangays(status, queued_at);
CREATE TABLE IF NOT EXISTS workers (
    gpu INTEGER PRIMARY KEY,
    pid INTEGER,
    imagery TEXT,
    state TEXT,
    started_at REAL,
    heartbeat REAL,
    current_place TEXT,
    current_brgy TEXT,
    stop_requested INTEGER NOT NULL DEFAULT 0,
    message TEXT
);
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,            -- chips / train / eval
    name TEXT NOT NULL,            -- dataset or run name
    pid INTEGER,
    gpus TEXT,                     -- e.g. "0,1"; empty for CPU/network-only jobs
    state TEXT NOT NULL,           -- running / done / failed / stopped
    started_at REAL,
    heartbeat REAL,
    finished_at REAL,
    done INTEGER,
    total INTEGER,
    kept INTEGER,
    skipped INTEGER,
    stop_requested INTEGER NOT NULL DEFAULT 0,
    message TEXT
);
CREATE TABLE IF NOT EXISTS candidates (
    place TEXT NOT NULL,
    brgy_id TEXT NOT NULL,
    cand_id TEXT NOT NULL,
    area_m2 REAL,
    score REAL,
    lon REAL,
    lat REAL,
    review TEXT,
    PRIMARY KEY (place, brgy_id, cand_id)
);
"""


def connect(db_path: Path | str = DEFAULT_DB) -> sqlite3.Connection:
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.executescript(SCHEMA)
    return conn


# ---------------------------------------------------------------------------------------------- seeding


def boundaries_path(place: str) -> Path:
    return PUBLIC_DATA / place / "boundaries.geojson"


def load_barangay_features(place: str) -> list[dict[str, Any]]:
    path = boundaries_path(place)
    if not path.exists():
        return []
    with path.open("r", encoding="utf-8") as f:
        fc = json.load(f)
    return [ft for ft in fc.get("features", []) if (ft.get("properties") or {}).get("level") == "barangay"]


def region_places(region_json: Path = REGION_JSON) -> list[dict[str, Any]]:
    with Path(region_json).open("r", encoding="utf-8") as f:
        reg = json.load(f)
    return list(reg.get("places", []))


def seed(conn: sqlite3.Connection, region_json: Path = REGION_JSON, places: Iterable[str] | None = None) -> int:
    """Add every barangay of the region (or of `places`) as pending; refresh names and published counts.

    Existing scan results are left alone. Returns the number of barangay rows now known for those places.
    """
    wanted = set(places) if places else None
    n = 0
    with transaction(conn):
        for entry in region_places(region_json):
            slug = entry["slug"]
            if wanted is not None and slug not in wanted:
                continue
            for ft in load_barangay_features(slug):
                p = ft["properties"]
                conn.execute(
                    """
                    INSERT INTO barangays (place, brgy_id, name, psgc, area_km2, published_count, status)
                    VALUES (?, ?, ?, ?, ?, ?, 'pending')
                    ON CONFLICT(place, brgy_id) DO UPDATE SET
                        name = excluded.name, psgc = excluded.psgc, area_km2 = excluded.area_km2,
                        published_count = excluded.published_count
                    """,
                    (
                        slug,
                        str(p["id"]),
                        str(p.get("name") or p["id"]),
                        p.get("psgc_code"),
                        p.get("area_km2"),
                        p.get("building_count"),
                    ),
                )
                n += 1
    return n


class transaction:
    """`with transaction(conn):` runs the block in BEGIN IMMEDIATE ... COMMIT (autocommit connection)."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn = conn

    def __enter__(self) -> sqlite3.Connection:
        self.conn.execute("BEGIN IMMEDIATE")
        return self.conn

    def __exit__(self, exc_type: Any, *_: Any) -> None:
        self.conn.execute("ROLLBACK" if exc_type else "COMMIT")


# ---------------------------------------------------------------------------------------------- queueing


def queue(
    conn: sqlite3.Connection,
    *,
    place: str | None = None,
    brgy_ids: Iterable[str] | None = None,
    rescan: bool = False,
) -> int:
    """Queue barangays. Without `rescan` only pending/failed rows are queued; with it, done rows too.

    `place=None, brgy_ids=None` queues the whole region. Running rows are never touched.
    """
    allowed = ("pending", "failed", "done") if rescan else ("pending", "failed")
    marks = ",".join("?" for _ in allowed)
    sql = f"UPDATE barangays SET status='queued', queued_at=?, error=NULL WHERE status IN ({marks})"
    args: list[Any] = [time.time(), *allowed]
    if place is not None:
        sql += " AND place=?"
        args.append(place)
    ids = list(brgy_ids) if brgy_ids is not None else None
    if ids is not None:
        if not ids:
            return 0
        sql += f" AND brgy_id IN ({','.join('?' for _ in ids)})"
        args.extend(ids)
    with transaction(conn):
        return conn.execute(sql, args).rowcount


def unqueue(conn: sqlite3.Connection, *, place: str | None = None, brgy_ids: Iterable[str] | None = None) -> int:
    """Take queued rows back to pending (or to done when they already have results)."""
    sql = (
        "UPDATE barangays SET status = CASE WHEN finished_at IS NOT NULL AND error IS NULL THEN 'done' "
        "ELSE 'pending' END, queued_at=NULL WHERE status='queued'"
    )
    args: list[Any] = []
    if place is not None:
        sql += " AND place=?"
        args.append(place)
    if brgy_ids is not None:
        ids = list(brgy_ids)
        if not ids:
            return 0
        sql += f" AND brgy_id IN ({','.join('?' for _ in ids)})"
        args.extend(ids)
    with transaction(conn):
        return conn.execute(sql, args).rowcount


def requeue_stale(conn: sqlite3.Connection, max_age_s: float = STALE_AFTER_S, now: float | None = None) -> int:
    """Running rows whose heartbeat stopped (worker crashed or was killed) go back to the queue."""
    now = time.time() if now is None else now
    with transaction(conn):
        return conn.execute(
            "UPDATE barangays SET status='queued', worker_gpu=NULL "
            "WHERE status='running' AND (heartbeat IS NULL OR heartbeat < ?)",
            (now - max_age_s,),
        ).rowcount


def claim_next(conn: sqlite3.Connection, gpu: int, imagery: str, model: str) -> sqlite3.Row | None:
    """Atomically take the oldest queued barangay and mark it running for this worker."""
    now = time.time()
    with transaction(conn):
        row = conn.execute(
            "SELECT place, brgy_id FROM barangays WHERE status='queued' "
            "ORDER BY queued_at, place, name LIMIT 1"
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            """
            UPDATE barangays SET status='running', worker_gpu=?, started_at=?, heartbeat=?, finished_at=NULL,
                tiles_total=NULL, tiles_done=0, tiles_skipped=0, error=NULL, imagery=?, model=?
            WHERE place=? AND brgy_id=?
            """,
            (gpu, now, now, imagery, model, row["place"], row["brgy_id"]),
        )
        conn.execute(
            "UPDATE workers SET current_place=?, current_brgy=?, heartbeat=? WHERE gpu=?",
            (row["place"], row["brgy_id"], now, gpu),
        )
        return conn.execute(
            "SELECT * FROM barangays WHERE place=? AND brgy_id=?", (row["place"], row["brgy_id"])
        ).fetchone()


def set_progress(
    conn: sqlite3.Connection,
    place: str,
    brgy_id: str,
    *,
    tiles_total: int | None = None,
    tiles_done: int | None = None,
    tiles_skipped: int | None = None,
    gpu: int | None = None,
) -> None:
    now = time.time()
    sets = ["heartbeat=?"]
    args: list[Any] = [now]
    for col, val in (("tiles_total", tiles_total), ("tiles_done", tiles_done), ("tiles_skipped", tiles_skipped)):
        if val is not None:
            sets.append(f"{col}=?")
            args.append(val)
    args += [place, brgy_id]
    conn.execute(f"UPDATE barangays SET {', '.join(sets)} WHERE place=? AND brgy_id=?", args)
    if gpu is not None:
        conn.execute("UPDATE workers SET heartbeat=? WHERE gpu=?", (now, gpu))


def finish(
    conn: sqlite3.Connection,
    place: str,
    brgy_id: str,
    *,
    baseline_count: int,
    detected: int,
    matched: int,
    new_candidates: int,
    unconfirmed: int,
    new_area_m2: float,
    out_path: str,
    candidates: list[dict[str, Any]],
) -> None:
    now = time.time()
    with transaction(conn):
        conn.execute(
            """
            UPDATE barangays SET status='done', finished_at=?, heartbeat=?, baseline_count=?, detected=?,
                matched=?, new_candidates=?, unconfirmed=?, new_area_m2=?, out_path=?, error=NULL
            WHERE place=? AND brgy_id=?
            """,
            (now, now, baseline_count, detected, matched, new_candidates, unconfirmed, new_area_m2, out_path,
             place, brgy_id),
        )
        # Keep reviews of candidates that survive a re-scan; drop the rest.
        old = {
            r["cand_id"]: r["review"]
            for r in conn.execute(
                "SELECT cand_id, review FROM candidates WHERE place=? AND brgy_id=?", (place, brgy_id)
            )
        }
        conn.execute("DELETE FROM candidates WHERE place=? AND brgy_id=?", (place, brgy_id))
        conn.executemany(
            "INSERT INTO candidates (place, brgy_id, cand_id, area_m2, score, lon, lat, review) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (place, brgy_id, c["cand_id"], c["area_m2"], c.get("score"), c["lon"], c["lat"],
                 old.get(c["cand_id"]))
                for c in candidates
            ],
        )


def fail(conn: sqlite3.Connection, place: str, brgy_id: str, error: str) -> None:
    now = time.time()
    conn.execute(
        "UPDATE barangays SET status='failed', error=?, finished_at=?, heartbeat=? WHERE place=? AND brgy_id=?",
        (error[:500], now, now, place, brgy_id),
    )


def release(conn: sqlite3.Connection, place: str, brgy_id: str) -> None:
    """A stop arrived mid-barangay: put it back at the front of the queue."""
    conn.execute(
        "UPDATE barangays SET status='queued', worker_gpu=NULL, tiles_done=0, tiles_skipped=0, queued_at=0 "
        "WHERE place=? AND brgy_id=?",
        (place, brgy_id),
    )


def set_review(conn: sqlite3.Connection, place: str, brgy_id: str, cand_id: str, review: str | None) -> None:
    conn.execute(
        "UPDATE candidates SET review=? WHERE place=? AND brgy_id=? AND cand_id=?",
        (review, place, brgy_id, cand_id),
    )


# ---------------------------------------------------------------------------------------------- workers


def register_worker(conn: sqlite3.Connection, gpu: int, pid: int, imagery: str) -> None:
    now = time.time()
    conn.execute(
        """
        INSERT INTO workers (gpu, pid, imagery, state, started_at, heartbeat, stop_requested, message)
        VALUES (?, ?, ?, 'running', ?, ?, 0, NULL)
        ON CONFLICT(gpu) DO UPDATE SET pid=excluded.pid, imagery=excluded.imagery, state='running',
            started_at=excluded.started_at, heartbeat=excluded.heartbeat, stop_requested=0, message=NULL,
            current_place=NULL, current_brgy=NULL
        """,
        (gpu, pid, imagery, now, now),
    )


def worker_message(conn: sqlite3.Connection, gpu: int, message: str | None, state: str | None = None) -> None:
    if state is None:
        conn.execute("UPDATE workers SET message=?, heartbeat=? WHERE gpu=?", (message, time.time(), gpu))
    else:
        conn.execute(
            "UPDATE workers SET message=?, state=?, heartbeat=? WHERE gpu=?", (message, state, time.time(), gpu)
        )


def unregister_worker(conn: sqlite3.Connection, gpu: int, message: str | None = None) -> None:
    conn.execute(
        "UPDATE workers SET state='stopped', pid=NULL, current_place=NULL, current_brgy=NULL, "
        "stop_requested=0, message=?, heartbeat=? WHERE gpu=?",
        (message, time.time(), gpu),
    )


def request_stop(conn: sqlite3.Connection, gpu: int) -> None:
    conn.execute("UPDATE workers SET stop_requested=1 WHERE gpu=?", (gpu,))


def stop_requested(conn: sqlite3.Connection, gpu: int) -> bool:
    row = conn.execute("SELECT stop_requested FROM workers WHERE gpu=?", (gpu,)).fetchone()
    return bool(row and row["stop_requested"])


def pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def workers(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    out = []
    for r in conn.execute("SELECT * FROM workers ORDER BY gpu"):
        d = dict(r)
        d["alive"] = d["state"] == "running" and pid_alive(d["pid"])
        out.append(d)
    return out


# ---------------------------------------------------------------------------------------------- jobs
# Chip building, training and evaluation runs, so the window can show them and keep a GPU from being
# used by a scan worker and a training run at once.


def job_start(conn: sqlite3.Connection, kind: str, name: str, *, pid: int, gpus: str = "",
              total: int | None = None, message: str | None = None) -> int:
    now = time.time()
    cur = conn.execute(
        "INSERT INTO jobs (kind, name, pid, gpus, state, started_at, heartbeat, done, total, kept, skipped, message) "
        "VALUES (?, ?, ?, ?, 'running', ?, ?, 0, ?, 0, 0, ?)",
        (kind, name, pid, gpus, now, now, total, message),
    )
    return int(cur.lastrowid)


def job_update(conn: sqlite3.Connection, job_id: int, **fields: Any) -> None:
    allowed = {"done", "total", "kept", "skipped", "message", "pid", "gpus"}
    sets, args = ["heartbeat=?"], [time.time()]
    for k, v in fields.items():
        if k not in allowed:
            raise KeyError(k)
        sets.append(f"{k}=?")
        args.append(v)
    args.append(job_id)
    conn.execute(f"UPDATE jobs SET {', '.join(sets)} WHERE id=?", args)


def job_finish(conn: sqlite3.Connection, job_id: int, state_: str, message: str | None = None) -> None:
    now = time.time()
    conn.execute(
        "UPDATE jobs SET state=?, message=COALESCE(?, message), finished_at=?, heartbeat=? WHERE id=?",
        (state_, message, now, now, job_id),
    )


def job_request_stop(conn: sqlite3.Connection, job_id: int) -> None:
    conn.execute("UPDATE jobs SET stop_requested=1 WHERE id=?", (job_id,))


def job_stop_requested(conn: sqlite3.Connection, job_id: int) -> bool:
    row = conn.execute("SELECT stop_requested FROM jobs WHERE id=?", (job_id,)).fetchone()
    return bool(row and row["stop_requested"])


def jobs(conn: sqlite3.Connection, kind: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
    """Newest first. A 'running' job whose process is gone is reported as 'died'."""
    sql = "SELECT * FROM jobs" + (" WHERE kind=?" if kind else "") + " ORDER BY id DESC LIMIT ?"
    rows = conn.execute(sql, ((kind, limit) if kind else (limit,))).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["alive"] = d["state"] == "running" and pid_alive(d["pid"])
        if d["state"] == "running" and not d["alive"]:
            d["state"] = "died"
        out.append(d)
    return out


def busy_gpus(conn: sqlite3.Connection) -> dict[int, str]:
    """GPU -> what is using it (a scan worker or a running job)."""
    busy: dict[int, str] = {}
    for w in workers(conn):
        if w["alive"]:
            busy[int(w["gpu"])] = "scan worker"
    for j in jobs(conn):
        if j["alive"] and j["gpus"]:
            for g in str(j["gpus"]).split(","):
                if g.strip().isdigit():
                    busy[int(g)] = f"{j['kind']} {j['name']}"
    return busy


# ---------------------------------------------------------------------------------------------- reporting


def summary(conn: sqlite3.Connection) -> dict[str, Any]:
    r = conn.execute(
        """
        SELECT COUNT(*) AS total,
               SUM(status='done') AS done, SUM(status='queued') AS queued, SUM(status='running') AS running,
               SUM(status='failed') AS failed, SUM(status='pending') AS pending,
               SUM(CASE WHEN status='done' THEN baseline_count END) AS baseline,
               SUM(CASE WHEN status='done' THEN published_count END) AS published,
               SUM(CASE WHEN status='done' THEN detected END) AS detected,
               SUM(CASE WHEN status='done' THEN matched END) AS matched,
               SUM(CASE WHEN status='done' THEN new_candidates END) AS new_candidates,
               SUM(CASE WHEN status='done' THEN tiles_total END) AS tiles_done_total,
               SUM(CASE WHEN status='done' THEN finished_at - started_at END) AS seconds_done,
               SUM(CASE WHEN status='done' THEN area_km2 END) AS km2_done,
               SUM(CASE WHEN status IN ('queued','running') THEN area_km2 END) AS km2_left
        FROM barangays
        """
    ).fetchone()
    d = {k: (r[k] or 0) for k in r.keys()}
    d["sec_per_km2"] = d["seconds_done"] / d["km2_done"] if d["km2_done"] else None
    d["sec_per_tile"] = d["seconds_done"] / d["tiles_done_total"] if d["tiles_done_total"] else None
    return d


def place_rows(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT place, COUNT(*) AS total, SUM(status='done') AS done, SUM(status='running') AS running,
               SUM(status='queued') AS queued, SUM(status='failed') AS failed,
               SUM(published_count) AS published_all,
               SUM(CASE WHEN status='done' THEN baseline_count END) AS baseline,
               SUM(CASE WHEN status='done' THEN published_count END) AS published,
               SUM(CASE WHEN status='done' THEN detected END) AS detected,
               SUM(CASE WHEN status='done' THEN matched END) AS matched,
               SUM(CASE WHEN status='done' THEN new_candidates END) AS new_candidates
        FROM barangays GROUP BY place ORDER BY place
        """
    ).fetchall()
    return [dict(r) for r in rows]


def barangay_rows(conn: sqlite3.Connection, place: str | None = None) -> list[dict[str, Any]]:
    if place is None:
        rows = conn.execute("SELECT * FROM barangays ORDER BY place, name").fetchall()
    else:
        rows = conn.execute("SELECT * FROM barangays WHERE place=? ORDER BY name", (place,)).fetchall()
    return [dict(r) for r in rows]
