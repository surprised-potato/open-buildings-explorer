"""Per-building binary tables shared by the pipeline and the app (src/utils/buildingTable.ts reads them).

Layout: a 16-byte header ``<4I`` = (magic, version, n, extra), then n 16-byte GERS UUIDs sorted bytewise,
then the value columns. ``extra`` is per-table (a scale, a base year, a street count, ...). Each table has a
``.json`` sidecar with its metadata.

Every magic number lives here so writers and readers can't drift apart.
"""

from __future__ import annotations

import struct
import uuid
from pathlib import Path
from typing import Iterable

import numpy as np

# Building tables (one row per building, sorted GERS ids)
MAGIC_BPOP = 0x504F5042  # 'BPOP' building_population(.worldpop).bin
MAGIC_BZVL = 0x4C565A42  # 'BZVL' building_zonal.bin
MAGIC_BHZD = 0x44485A42  # 'BZHD' building_hazard.bin
MAGIC_BSOC = 0x434F5342  # 'BSOC' building_socio.bin
MAGIC_BELE = 0x454C4542  # 'BELE' building_electrification.bin
MAGIC_BFSN = 0x4E534642  # 'BFSN' building_first_seen.bin
MAGIC_BFLR = 0x524C4642  # 'BFLR' building_floors.bin (u8 floors, u8 rule id)
MAGIC_BPWR = 0x52575042  # 'BPWR' building_power.bin (f32 weight, u8 sales class, u8 flags)
# Mobility network files (not sorted-id tables, listed so every magic is in one place)
MAGIC_BMOB = 0x424D4F42  # 'BMOB' mobility network
MAGIC_BBLD = 0x444C4242  # 'BBLD' mobility buildings

HEADER = struct.Struct("<4I")


def gers_bytes(gers_id: str) -> bytes:
    """The 16 raw bytes of a GERS UUID string."""
    return uuid.UUID(str(gers_id)).bytes


def gers_str(raw: bytes) -> str:
    """Canonical hyphenated UUID for 16 raw bytes (the building tiles' feature id)."""
    return str(uuid.UUID(bytes=bytes(raw)))


def sorted_order(ids: Iterable[str]) -> list[int]:
    """Row order that sorts the given GERS ids bytewise (the order every table is written in)."""
    keyed = [(gers_bytes(g), i) for i, g in enumerate(ids)]
    keyed.sort()
    return [i for _, i in keyed]


def pack_header(magic: int, n: int, extra: int = 0, version: int = 1) -> bytes:
    return HEADER.pack(magic, version, n, extra)


def read_header(buf: bytes, magic: int) -> tuple[int, int, int] | None:
    """(version, n, extra), or None when the magic does not match."""
    m, version, n, extra = HEADER.unpack_from(buf, 0)
    return (version, n, extra) if m == magic else None


def read_sorted_table(
    path: Path, magic: int, dtype: str, column_offset: int = 0
) -> tuple[np.ndarray, np.ndarray] | None:
    """(ids as (n,16) u1, one value column) from a sorted-id table; None when absent or the magic differs.

    ``column_offset`` is the byte offset of the wanted column after the ids (0 = the first column).
    """
    if not path.exists():
        return None
    buf = path.read_bytes()
    head = read_header(buf, magic)
    if head is None:
        return None
    _, n, _ = head
    ids = np.frombuffer(buf, dtype="u1", count=16 * n, offset=16).reshape(n, 16)
    vals = np.frombuffer(buf, dtype=dtype, count=n, offset=16 + 16 * n + column_offset)
    return ids, vals


def floors_by_id(path: Path) -> dict[str, int]:
    """GERS id -> estimated floors from building_floors.bin (scripts/estimate_building_floors.py); {} when the table is absent."""
    t = read_sorted_table(path, MAGIC_BFLR, "u1")
    if t is None:
        return {}
    ids, vals = t
    return {gers_str(ids[i].tobytes()): int(vals[i]) for i in range(len(ids))}


def lookup(table: tuple[np.ndarray, np.ndarray] | None, keys: np.ndarray, missing: float = 0.0) -> np.ndarray:
    """Values for keys ((N,16) u1 or (N,) V16) from a sorted table; ``missing`` where absent."""
    out = np.full(len(keys), missing, dtype=np.float64)
    if table is None or not len(keys):
        return out
    ids, vals = table
    if not len(ids):
        return out
    tv = np.ascontiguousarray(ids).view("V16").ravel()
    kv = np.ascontiguousarray(keys).view("V16").ravel()
    pos = np.clip(np.searchsorted(tv, kv), 0, len(tv) - 1)
    hit = tv[pos] == kv
    out[hit] = vals[pos[hit]]
    return out
