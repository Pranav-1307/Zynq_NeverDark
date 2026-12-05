"""
Dispatch engine for one distribution transformer (DT).

Given what the DISCOM lets this transformer draw right now (the allocation),
it decides how to close the gap in the fixed, published order:

    1. Hub battery          (keeps a reserve for the critical circuit)
    2. Deferrable loads     (e-rickshaw bay, opted-in pumps) are paused
    3. Soft cap             (one common kW limit for every meter, lowered step by step)
    4. Lifeline floor       (250 W per home, 500 W per shop, more for medical priority)
    5. Residual rotation    (only if still short: 15-minute turns, fairest first)

The same algorithm is implemented in JavaScript for the web prototype
(Phase2/01_Prototype/web/engine.js). tests/test_vectors.py and web/test/engine.test.mjs
check that both give the same answer on shared test vectors.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

LIFELINE_KW = 0.25
SHOP_FLOOR_KW = 0.50
MEDICAL_FLOOR_KW = 0.60
ROTATION_MIN = 15
TURN_GAP_MIN = 60
CAP_STEP_KW = 0.05
BISECT_ITERS = 60


@dataclass
class Connection:
    id: str
    kind: str = "home"            # "home" | "shop"
    medical: bool = False          # Medical Priority Pass

    @property
    def floor_kw(self) -> float:
        if self.medical:
            return MEDICAL_FLOOR_KW
        return SHOP_FLOOR_KW if self.kind == "shop" else LIFELINE_KW


@dataclass
class Deferrable:
    id: str
    kw: float                      # present draw that can be paused


@dataclass
class Battery:
    capacity_kwh: float = 120.0
    usable_kwh: float = 96.0
    max_kw: float = 50.0
    eff: float = 0.92
    reserve_frac: float = 0.10     # of usable energy, kept for the critical circuit
    soc_kwh: float = 96.0

    @property
    def reserve_kwh(self) -> float:
        return self.usable_kwh * self.reserve_frac

    def available_kw(self, dt_h: float) -> float:
        energy = max(0.0, self.soc_kwh - self.reserve_kwh)
        return min(self.max_kw, energy * self.eff / dt_h)

    def discharge(self, kw: float, dt_h: float) -> None:
        self.soc_kwh = max(0.0, self.soc_kwh - kw * dt_h / self.eff)

    def charge(self, kw: float, dt_h: float) -> float:
        room = max(0.0, self.usable_kwh - self.soc_kwh)
        kw = min(kw, room / (self.eff * dt_h)) if dt_h > 0 else 0.0
        self.soc_kwh += kw * dt_h * self.eff
        return kw


def removed_at(level: float, loads: list[float], floors: list[float]) -> float:
    """kW removed if every meter is capped at max(level, its floor)."""
    return sum(max(0.0, l - max(level, f)) for l, f in zip(loads, floors))


def soft_cap_level(loads: list[float], floors: list[float], need_kw: float) -> tuple[float, float]:
    """Highest common cap level L that removes at least need_kw.

    Returns (L, removed_kw). If even capping everyone at their floor is not
    enough, returns (0.0, removed_at_floors) and the caller must rotate.
    """
    if need_kw <= 1e-9:
        return (max(loads) if loads else 0.0, 0.0)
    max_removal = removed_at(0.0, loads, floors)
    if max_removal < need_kw:
        return 0.0, max_removal
    lo, hi = 0.0, max(loads)
    for _ in range(BISECT_ITERS):
        mid = (lo + hi) / 2
        if removed_at(mid, loads, floors) >= need_kw:
            lo = mid
        else:
            hi = mid
    return lo, removed_at(lo, loads, floors)


@dataclass
class StepResult:
    demand_kw: float
    allocation_kw: float
    need_kw: float
    battery_kw: float
    deferrable_kw: float
    paused: list[str]
    cap_level_kw: float | None          # None = no cap active
    capped_kw: float
    caps: dict[str, float]              # meter id -> cap kW (only for meters whose load exceeds it)
    rotated: list[str]                  # meters at zero this step
    rotated_kw: float
    shortfall_kw: float                 # anything still uncovered (should be 0)
    grid_kw: float                      # what the DT actually draws

    def to_dict(self) -> dict:
        return {k: (round(v, 6) if isinstance(v, float) else v) for k, v in self.__dict__.items()}


@dataclass
class RotationState:
    """Who is in a residual-rotation turn, and the fairness ledger."""
    active: dict[str, int] = field(default_factory=dict)      # id -> minutes left in turn
    last_start: dict[str, int] = field(default_factory=dict)  # id -> minute its last turn began
    minutes_dark: dict[str, int] = field(default_factory=dict)


def dispatch_step(
    connections: list[Connection],
    loads: dict[str, float],
    deferrables: list[Deferrable],
    critical_kw: float,
    allocation_kw: float,
    battery: Battery | None,
    dt_h: float,
    rotation: RotationState | None = None,
    step_min: int = 1,
    now_min: int = 0,
    battery_limit_kw: float | None = None,
) -> StepResult:
    """One control step at the transformer. Mutates battery and rotation state."""
    ids = [c.id for c in connections]
    load_list = [max(0.0, float(loads.get(i, 0.0))) for i in ids]
    floors = [c.floor_kw for c in connections]
    def_kw = sum(d.kw for d in deferrables)
    demand = sum(load_list) + def_kw + critical_kw
    need = max(0.0, demand - allocation_kw)
    remaining = need

    # 1. battery
    batt_kw = 0.0
    if battery is not None and remaining > 0:
        limit = battery.available_kw(dt_h)
        if battery_limit_kw is not None:
            limit = min(limit, battery_limit_kw)
        batt_kw = max(0.0, min(remaining, limit))
        battery.discharge(batt_kw, dt_h)
        remaining -= batt_kw

    # 2. deferrable loads, in published order, partially if adjustable
    paused, def_removed = [], 0.0
    for d in deferrables:
        if remaining <= 1e-9:
            break
        take = min(d.kw, remaining)
        if take > 0:
            paused.append(d.id)
            def_removed += take
            remaining -= take

    # 3 + 4. soft cap above the floors
    caps: dict[str, float] = {}
    cap_level = None
    capped = 0.0
    if remaining > 1e-9:
        cap_level, capped = soft_cap_level(load_list, floors, remaining)
        # meters are re-set in 50 W steps, so round the level down to a step
        stepped = math.floor(cap_level / CAP_STEP_KW + 1e-9) * CAP_STEP_KW
        if stepped < cap_level:
            cap_level = round(stepped, 6)
            capped = removed_at(cap_level, load_list, floors)
        for i, l, f in zip(ids, load_list, floors):
            cap = max(cap_level, f)
            if l > cap + 1e-9:
                caps[i] = round(cap, 6)
        remaining = max(0.0, remaining - capped)

    # 5. residual rotation (homes only, never medical), fairest-first.
    #    A turn, once started, runs its full ROTATION_MIN (the meter holds it),
    #    and no home starts a new turn within TURN_GAP_MIN of its last one.
    rotated, rot_kw = [], 0.0
    if rotation is not None:
        for i in list(rotation.active):
            rotation.active[i] -= step_min
            if rotation.active[i] <= 0:
                del rotation.active[i]
        served = {c.id: min(l, caps.get(c.id, l)) for c, l in zip(connections, load_list)}
        for c in connections:
            if c.id in rotation.active:
                rotated.append(c.id)
                rot_kw += served[c.id]
                remaining -= served[c.id]
        if remaining > 1e-9:
            eligible = sorted(
                (c for c in connections
                 if c.kind == "home" and not c.medical and c.id not in rotation.active
                 and now_min - rotation.last_start.get(c.id, -10**9) >= TURN_GAP_MIN
                 and served[c.id] > 0),
                key=lambda c: (rotation.minutes_dark.get(c.id, 0), c.id),
            )
            for c in eligible:
                if remaining <= 1e-9:
                    break
                rotated.append(c.id)
                rot_kw += served[c.id]
                remaining -= served[c.id]
                rotation.active[c.id] = ROTATION_MIN
                rotation.last_start[c.id] = now_min
        for i in rotated:
            rotation.minutes_dark[i] = rotation.minutes_dark.get(i, 0) + step_min

    shortfall = max(0.0, remaining)
    grid = demand - batt_kw - def_removed - capped - rot_kw
    return StepResult(
        demand_kw=demand, allocation_kw=allocation_kw, need_kw=need,
        battery_kw=batt_kw, deferrable_kw=def_removed, paused=paused,
        cap_level_kw=cap_level, capped_kw=capped, caps=caps,
        rotated=rotated, rotated_kw=rot_kw, shortfall_kw=shortfall, grid_kw=grid,
    )


def plan_split(target_kw: float, flex: dict[str, float]) -> dict[str, float]:
    """DISCOM side: split a feeder-level reduction across transformers in
    proportion to the flexibility each one has available (capped at it)."""
    total = sum(flex.values())
    if total <= 0:
        return {k: 0.0 for k in flex}
    share = min(1.0, target_kw / total)
    return {k: round(v * share, 1) for k, v in flex.items()}

