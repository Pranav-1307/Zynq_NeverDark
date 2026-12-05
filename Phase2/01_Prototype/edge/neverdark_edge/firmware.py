"""
Prepaid smart-meter firmware emulator: the last line of defence.

Whatever the cloud or the edge controller says, the meter itself enforces:
  * only group cap commands signed by its paired edge controller are accepted
  * a cap below the universal 250 W lifeline is rejected outright
  * a cap below this meter's own (higher) floor is raised to that floor
  * a cap can last at most MAX_WINDOW_MIN; after `until` the meter returns to normal
  * commands are processed in order; replays of an old sequence number are rejected
  * a residual-rotation turn (supply at zero) lasts at most 15 minutes, a meter
    takes at most one turn per hour, and Medical Priority meters refuse turns

So the worst a compromised server can do is dim homes, never black them out.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .crypto import verify

LIFELINE_W = 250
MAX_WINDOW_MIN = 240
TURN_MAX_MIN = 15
TURN_GAP_MIN = 60


@dataclass
class MeterFirmware:
    meter_id: str
    floor_w: int
    edge_pub_jwk: dict
    cap_w: int | None = None
    cap_until: int | None = None       # minute of day
    medical: bool = False
    turn_until: int | None = None
    last_turn_start: int | None = None
    last_seq: int = -1
    log: list[dict] = field(default_factory=list)

    def receive(self, cmd: dict, sig: str, now_min: int) -> tuple[bool, str]:
        """cmd = {type:'group_cap', dt, seq, cap_w, from_min, until_min, event}"""
        reason = self._check(cmd, sig, now_min)
        if reason != "ACCEPTED":
            self.log.append({"t": now_min, "seq": cmd.get("seq"), "result": reason})
            return False, reason
        self.last_seq = cmd["seq"]
        if cmd["type"] == "rotation_turn":
            self.turn_until = cmd["until_min"]
            self.last_turn_start = now_min
            self.log.append({"t": now_min, "seq": cmd["seq"], "result": "TURN_STARTED"})
            return True, "TURN_STARTED"
        cap = cmd["cap_w"]
        if cap is None:
            self.cap_w, self.cap_until = None, None
            result = "RELEASED"
        else:
            self.cap_w = max(int(cap), self.floor_w)
            self.cap_until = cmd["until_min"]
            result = "ACCEPTED" if self.cap_w == cap else "RAISED_TO_FLOOR"
        self.log.append({"t": now_min, "seq": cmd["seq"], "result": result, "cap_w": self.cap_w})
        return True, result

    def _check(self, cmd: dict, sig: str, now_min: int) -> str:
        if cmd.get("type") not in ("group_cap", "rotation_turn"):
            return "REJECTED_TYPE"
        if not verify(self.edge_pub_jwk, cmd, sig):
            return "REJECTED_SIGNATURE"
        if cmd["seq"] <= self.last_seq:
            return "REJECTED_REPLAY"
        if cmd["type"] == "rotation_turn":
            if self.meter_id not in cmd.get("meters", []):
                return "REJECTED_NOT_ADDRESSED"
            if self.medical:
                return "REJECTED_MEDICAL_PRIORITY"
            if cmd["until_min"] - now_min > TURN_MAX_MIN:
                return "REJECTED_TURN_TOO_LONG"
            if self.last_turn_start is not None and now_min - self.last_turn_start < TURN_GAP_MIN:
                return "REJECTED_TURN_TOO_SOON"
            return "ACCEPTED"
        cap = cmd.get("cap_w")
        if cap is not None:
            if cap < LIFELINE_W:
                return "REJECTED_BELOW_LIFELINE"
            if cmd["until_min"] - max(cmd["from_min"], now_min) > MAX_WINDOW_MIN:
                return "REJECTED_WINDOW"
            if cmd["until_min"] <= now_min:
                return "REJECTED_EXPIRED"
        return "ACCEPTED"

    def effective_cap_w(self, now_min: int) -> int | None:
        if self.cap_w is not None and self.cap_until is not None and now_min >= self.cap_until:
            self.cap_w, self.cap_until = None, None      # window over: back to normal by itself
        return self.cap_w

    def served_kw(self, demand_kw: float, now_min: int) -> float:
        if self.turn_until is not None:
            if now_min < self.turn_until:
                return 0.0
            self.turn_until = None
        cap = self.effective_cap_w(now_min)
        return demand_kw if cap is None else min(demand_kw, cap / 1000)
