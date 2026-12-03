"""
Edge controller for one distribution transformer.

Runs on the transformer pole. It accepts a flex request only when both keys
have signed it and it passes local policy, then "arms" the plan and executes
it minute by minute even if the cloud link is lost. Every decision goes into
the hash-chained ledger, and caps reach the meters as signed group commands.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .crypto import KeyPair, Ledger, verify
from .dispatch import Battery, Connection, Deferrable, RotationState, dispatch_step
from .firmware import LIFELINE_W, MAX_WINDOW_MIN, MeterFirmware

MAX_REDUCE_FRAC = 0.60        # of transformer rating
MAX_REQUESTS_PER_DAY = 3
CAP_RELAX_W = 150
CHARGE_KW = 25.0              # midday solar-hour charging
CHARGE_WINDOW = (10 * 60, 15 * 60 + 30)


def hhmm(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


@dataclass
class Tally:
    demand_wh: float = 0.0
    served_wh: float = 0.0
    zero_min: int = 0          # minutes with load but zero supply during deficit events
    capped_min: int = 0


@dataclass
class EdgeController:
    dt_id: str
    rating_kw: float
    connections: list[Connection]
    battery: Battery
    discom_pub: dict
    sakhi_pub: dict
    edge_key: KeyPair
    ledger: Ledger = field(default_factory=Ledger)
    meters: dict[str, MeterFirmware] = field(default_factory=dict)
    armed: dict | None = None
    seen_nonces: set = field(default_factory=set)
    requests_today: int = 0
    seq: int = 0
    cap_w: int | None = None
    rotation: RotationState = field(default_factory=RotationState)
    tallies: dict[str, Tally] = field(default_factory=dict)
    trace: list[dict] = field(default_factory=list)
    cloud_online: bool = True

    def __post_init__(self):
        pub = self.edge_key.public_jwk()
        for c in self.connections:
            self.meters[c.id] = MeterFirmware(c.id, int(round(c.floor_kw * 1000)), pub, medical=c.medical)
            self.tallies[c.id] = Tally()

    # ------------------------------------------------------------------ policy
    def check_request(self, req: dict, sigs: dict, now_min: int) -> list[str]:
        """Empty list = accepted. Otherwise the reasons it was refused."""
        problems = []
        if req.get("type") != "flex_request":
            problems.append("not a flex request")
        if req.get("dt") != self.dt_id:
            problems.append(f"addressed to {req.get('dt')}, not {self.dt_id}")
        if not verify(self.discom_pub, req, sigs.get("discom", "")):
            problems.append("key 1 (DISCOM) signature missing or invalid")
        if not verify(self.sakhi_pub, req, sigs.get("sakhi", "")):
            problems.append("key 2 (Energy Sakhi) signature missing or invalid")
        if req.get("floor_w", 0) < LIFELINE_W:
            problems.append(f"floor {req.get('floor_w')} W is below the {LIFELINE_W} W lifeline")
        if req.get("reduce_w", 0) > MAX_REDUCE_FRAC * self.rating_kw * 1000:
            problems.append(f"reduction above {int(MAX_REDUCE_FRAC * 100)}% of transformer rating")
        dur = req.get("until_min", 0) - req.get("from_min", 0)
        if dur <= 0 or dur > MAX_WINDOW_MIN:
            problems.append(f"window must be 1-{MAX_WINDOW_MIN} minutes")
        if req.get("until_min", 0) <= now_min:
            problems.append("window already over")
        if req.get("nonce") in self.seen_nonces:
            problems.append("replayed request (nonce already used)")
        if self.requests_today >= MAX_REQUESTS_PER_DAY:
            problems.append(f"rate limit: {MAX_REQUESTS_PER_DAY} requests per transformer per day")
        return problems

    def receive(self, req: dict, sigs: dict, now_min: int) -> list[str]:
        problems = self.check_request(req, sigs, now_min)
        if problems:
            waiting = problems == ["key 2 (Energy Sakhi) signature missing or invalid"] and "sakhi" not in sigs
            self.ledger.append(hhmm(now_min), "awaiting_cosign" if waiting else "request_refused",
                               {"id": req.get("id", "?"), "reasons": problems})
            return problems
        self.seen_nonces.add(req["nonce"])
        self.requests_today += 1
        self.armed = dict(req)
        self.ledger.append(hhmm(now_min), "plan_armed", {
            "id": req["id"], "reduce_w": req["reduce_w"], "from": hhmm(req["from_min"]),
            "until": hhmm(req["until_min"]), "floor_w": req["floor_w"],
            "sig_discom": sigs["discom"][:16], "sig_sakhi": sigs["sakhi"][:16]})
        return []

    # --------------------------------------------------------------- execution
    def _send(self, now_min: int, cmd: dict) -> dict:
        self.seq += 1
        cmd = dict(cmd, seq=self.seq, dt=self.dt_id)
        sig = self.edge_key.sign(cmd)
        results: dict[str, int] = {}
        for m in self.meters.values():
            if cmd["type"] == "rotation_turn" and m.meter_id not in cmd["meters"]:
                continue
            _, r = m.receive(cmd, sig, now_min)
            results[r] = results.get(r, 0) + 1
        return results

    def in_event(self, t: int) -> bool:
        return self.armed is not None and self.armed["from_min"] <= t < self.armed["until_min"]

    def step(self, t: int, loads: dict[str, float], deferrables: list[Deferrable],
             critical_kw: float, forecast_kw: float) -> dict:
        dt_h = 1 / 60
        ev = self.in_event(t)
        if ev:
            alloc = max(0.0, forecast_kw - self.armed["reduce_w"] / 1000)
            remaining_h = (self.armed["until_min"] - t) / 60
            avail = max(0.0, self.battery.soc_kwh - self.battery.reserve_kwh)
            batt_limit = avail * self.battery.eff / remaining_h
            res = dispatch_step(self.connections, loads, deferrables, critical_kw, alloc,
                                self.battery, dt_h, self.rotation, step_min=1, now_min=t,
                                battery_limit_kw=batt_limit)
            new_cap = None if res.cap_level_kw is None else int(round(res.cap_level_kw * 1000))
            if new_cap is not None and new_cap < LIFELINE_W:
                new_cap = LIFELINE_W          # never ask meters for less than the lifeline
            # hysteresis: tighten at once, relax only in steps of CAP_RELAX_W, to avoid relay chatter
            if (new_cap is not None and self.cap_w is not None
                    and self.cap_w < new_cap < self.cap_w + CAP_RELAX_W):
                new_cap = self.cap_w
            if new_cap != self.cap_w:
                out = self._send(t, {"type": "group_cap", "cap_w": new_cap, "from_min": t,
                                     "until_min": self.armed["until_min"], "event": self.armed["id"]})
                self.ledger.append(hhmm(t), "cap_set" if new_cap else "cap_released",
                                   {"cap_w": new_cap, "meters": out, "need_w": int(res.need_kw * 1000)})
                self.cap_w = new_cap
            new_turns = [i for i in res.rotated if self.rotation.last_start.get(i) == t]
            if new_turns:
                out = self._send(t, {"type": "rotation_turn", "meters": new_turns,
                                     "until_min": t + 15, "event": self.armed["id"]})
                self.ledger.append(hhmm(t), "rotation_turn", {"meters": new_turns, "results": out})
        else:
            if self.armed is not None and t >= self.armed["until_min"]:
                if self.cap_w is not None:
                    out = self._send(t, {"type": "group_cap", "cap_w": None, "from_min": t,
                                         "until_min": t, "event": self.armed["id"]})
                    self.ledger.append(hhmm(t), "cap_released", {"cap_w": None, "meters": out, "need_w": 0})
                    self.cap_w = None
                self.ledger.append(hhmm(t), "event_complete", {"id": self.armed["id"]})
                self.armed = None
            charged = 0.0
            if CHARGE_WINDOW[0] <= t < CHARGE_WINDOW[1]:
                charged = self.battery.charge(CHARGE_KW, dt_h)
            res = None

        # meters apply what they were told (firmware decides, not the controller)
        served_total = 0.0
        cut_by_caps = 0.0
        zero = capped = 0
        for c in self.connections:
            load = loads[c.id]
            m = self.meters[c.id]
            served = m.served_kw(load, t)
            tl = self.tallies[c.id]
            if ev:
                tl.demand_wh += load * 1000 * dt_h
                tl.served_wh += served * 1000 * dt_h
                if load > 0 and served <= 0:
                    tl.zero_min += 1
                    zero += 1
                elif served < load - 1e-9:
                    tl.capped_min += 1
                    capped += 1
                    cut_by_caps += load - served
            served_total += served
        row = {
            "t": t, "event": ev, "forecast_kw": forecast_kw,
            "homes_load_kw": sum(loads.values()),
            "served_kw": served_total,
            "battery_kw": res.battery_kw if res else -charged,
            "deferrable_kw": res.deferrable_kw if res else 0.0,
            "capped_kw": cut_by_caps,
            "rotated_kw": res.rotated_kw if res else 0.0,
            "allocation_kw": res.allocation_kw if res else None,
            "cap_w": self.cap_w, "soc_kwh": self.battery.soc_kwh,
            "meters_zero": zero, "meters_capped": capped,
            "shortfall_kw": res.shortfall_kw if res else 0.0,
        }
        self.trace.append(row)
        return row
