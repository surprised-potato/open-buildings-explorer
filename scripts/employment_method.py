"""Pure functions for the employment estimate: RLP bridge, control-constrained raking, digit reconstruction.

See docs/employment-methodology.md. No I/O here so the maths can be tested on its own.
"""

from __future__ import annotations

from typing import Mapping, Sequence


def rlp(gdp_share: Mapping[str, float], employment_share: Mapping[str, float]) -> dict[str, float]:
    """Relative labour productivity per sector: output share / employment share (1.0 = average worker)."""
    out: dict[str, float] = {}
    for s, g in gdp_share.items():
        e = employment_share[s]
        if e <= 0:
            raise ValueError(f"employment share for {s} must be positive")
        out[s] = g / e
    return out


def shares(values: Mapping[str, float]) -> dict[str, float]:
    total = sum(values.values())
    if total <= 0:
        raise ValueError("shares need a positive total")
    return {k: v / total for k, v in values.items()}


def employment_shares_from_gdp(gdp_share: Mapping[str, float], rlp_by_sector: Mapping[str, float]) -> dict[str, float]:
    """Bridge when the local employment mix is unknown: e_s proportional to g_s / RLP_s."""
    return shares({s: g / rlp_by_sector[s] for s, g in gdp_share.items()})


def rake(seed: Sequence[Sequence[float]], row_totals: Sequence[float], col_totals: Sequence[float],
         tol: float = 1e-9, max_iter: int = 1000) -> list[list[float]]:
    """Iterative proportional fitting of a non-negative seed matrix to row and column totals.

    Row and column totals must have the same sum (within 1e-6 relative); a row or column with zero seed mass and a
    positive target is an error because the target cannot be met.
    """
    r = [float(x) for x in row_totals]
    c = [float(x) for x in col_totals]
    if abs(sum(r) - sum(c)) > 1e-6 * max(1.0, sum(r)):
        raise ValueError(f"margins disagree: rows {sum(r)} vs columns {sum(c)}")
    m = [[float(v) for v in row] for row in seed]
    if any(v < 0 for row in m for v in row):
        raise ValueError("seed must be non-negative")
    for i, row in enumerate(m):
        if sum(row) == 0 and r[i] > 0:
            raise ValueError(f"row {i} has no seed mass but target {r[i]}")
    for j in range(len(c)):
        if sum(row[j] for row in m) == 0 and c[j] > 0:
            raise ValueError(f"column {j} has no seed mass but target {c[j]}")
    for _ in range(max_iter):
        for i, row in enumerate(m):
            s = sum(row)
            if s > 0:
                f = r[i] / s
                m[i] = [v * f for v in row]
        for j in range(len(c)):
            s = sum(row[j] for row in m)
            if s > 0:
                f = c[j] / s
                for row in m:
                    row[j] *= f
        err = max(
            max(abs(sum(row) - r[i]) for i, row in enumerate(m)),
            max(abs(sum(row[j] for row in m) - c[j]) for j in range(len(c))),
        )
        if err <= tol * max(1.0, sum(r)):
            return m
    raise RuntimeError("raking did not converge")


def reconstruct_missing(total: int, others: Sequence[int]) -> int:
    """Value of the one component that is unreadable in a printed total (e.g. '147,841,G35')."""
    value = total - sum(others)
    if value < 0:
        raise ValueError("components exceed the printed total")
    return value


def digits_agree(printed: str, value: int) -> bool:
    """True if every readable digit of a glitched number (non-digits ignored per position) matches value."""
    clean = printed.replace(",", "")
    s = str(value)
    return len(clean) == len(s) and all(not a.isdigit() or a == b for a, b in zip(clean, s))
