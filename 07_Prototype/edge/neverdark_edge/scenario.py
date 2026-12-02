"""
Synthetic but realistic evening for transformer DT-114 (250 homes, 30 shops).

The random generator (mulberry32) and every formula here are mirrored line
for line in web/scenario.js, so the Python edge controller and the browser
prototype run on identical minute-by-minute loads.
"""
from __future__ import annotations

import math

from .dispatch import Connection, Deferrable

N_HOMES = 250
N_SHOPS = 30
CRITICAL_KW = 6.0
START_MIN = 13 * 60          # 13:00
END_MIN = 23 * 60            # 23:00
MEDICAL_HOMES = (17, 58, 103, 166, 211)   # Medical Priority Pass holders
EV_BAY_KW = 9.0              # e-rickshaw bay, 3 points x 3 kW still charging in the evening
PUMPS_KW = 6.0               # opted-in water pumps


class Mulberry32:
    def __init__(self, seed: int):
        self.a = seed & 0xFFFFFFFF

    def next(self) -> float:
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.a
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    def normal(self) -> float:
        u = max(self.next(), 1e-12)
        v = self.next()
        return math.sqrt(-2 * math.log(u)) * math.cos(2 * math.pi * v)


def _imul(a: int, b: int) -> int:
    return (a * b) & 0xFFFFFFFF


def gauss(h: float, mu: float, sd: float) -> float:
    z = (h - mu) / sd
    return math.exp(-0.5 * z * z)


def connections() -> list[Connection]:
    cs = []
    for i in range(N_HOMES):
        cs.append(Connection(id=f"H{i + 1:03d}", kind="home", medical=i in MEDICAL_HOMES))
    for j in range(N_SHOPS):
        cs.append(Connection(id=f"S{j + 1:02d}", kind="shop"))
    return cs


def build(seed: int = 2026, season: float = 1.0):
    """Returns (minutes, loads[conn][minute] in kW, scale factors)."""
    rng = Mulberry32(seed)
    scale = []
    for _ in range(N_HOMES):
        scale.append(math.exp(0.40 * rng.normal()))
    m = sum(scale) / N_HOMES
    scale = [s / m for s in scale]
    sscale = []
    for _ in range(N_SHOPS):
        sscale.append(math.exp(0.35 * rng.normal()))
    m = sum(sscale) / N_SHOPS
    sscale = [s / m for s in sscale]

    minutes = list(range(START_MIN, END_MIN))
    loads: list[list[float]] = []
    for i in range(N_HOMES):
        row = []
        noise = 1.0
        for t in minutes:
            h = t / 60
            shape = 0.15 + 0.22 * gauss(h, 7.0, 1.2) + 0.42 * gauss(h, 20.0, 1.6)
            if t % 15 == 0:      # appliances switch every quarter hour or so
                noise = min(1.6, max(0.5, 1 + 0.15 * rng.normal()))
            row.append(shape * season * scale[i] * noise)
        loads.append(row)
    for j in range(N_SHOPS):
        row = []
        noise = 1.0
        for t in minutes:
            h = t / 60
            shape = (0.35 if 9 <= h < 22 else 0.0) + 1.1 * gauss(h, 19.5, 1.5)
            if t % 15 == 0:
                noise = min(1.6, max(0.5, 1 + 0.12 * rng.normal()))
            row.append(shape * season * sscale[j] * noise)
        loads.append(row)
    return minutes, loads


def deferrables_at(t: int, paused_ok: bool = True) -> list[Deferrable]:
    h = t / 60
    out = []
    if 16 <= h < 22:
        out.append(Deferrable("EV-BAY", EV_BAY_KW))
    if 17 <= h < 21:
        out.append(Deferrable("PUMPS", PUMPS_KW))
    return out


def pre_shift(loads: list[list[float]], minutes: list[int], responsive: list[bool],
              win: tuple[int, int], frac: float = 0.30) -> list[float]:
    """Responsive homes move `frac` of their load in the event window into
    13:30-16:00 (the day-ahead "grid weather" advice). Returns Wh shifted per home."""
    shifted_wh = [0.0] * len(loads)
    solar = [k for k, t in enumerate(minutes) if 13 * 60 + 30 <= t < 16 * 60]
    for i, ok in enumerate(responsive):
        if not ok:
            continue
        moved = 0.0
        for k, t in enumerate(minutes):
            if win[0] <= t < win[1]:
                d = loads[i][k] * frac
                loads[i][k] = loads[i][k] - d
                moved += d / 60          # kWh
        add = moved * 60 / len(solar)    # kW spread over the solar window
        for k in solar:
            loads[i][k] = loads[i][k] + add
        shifted_wh[i] = moved * 1000
    return shifted_wh


def responsive_homes(seed: int, share: float) -> list[bool]:
    rng = Mulberry32(seed ^ 0x5EED)
    return [rng.next() < share for _ in range(N_HOMES)] + [False] * N_SHOPS
