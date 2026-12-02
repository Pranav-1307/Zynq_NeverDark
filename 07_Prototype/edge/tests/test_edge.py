import copy
import json
import os

import pytest

from neverdark_edge import scenario as sc
from neverdark_edge.controller import EdgeController
from neverdark_edge.crypto import KeyPair, Ledger, canonical, verify
from neverdark_edge.demo import make_request, run
from neverdark_edge.dispatch import (
    LIFELINE_KW, Battery, Connection, Deferrable, RotationState, dispatch_step, plan_split,
    removed_at, soft_cap_level,
)
from neverdark_edge.firmware import MeterFirmware
from neverdark_edge.forecast import backtest
from neverdark_edge.settlement import gini, settle

DISCOM = KeyPair.from_seed("t-discom")
SAKHI = KeyPair.from_seed("t-sakhi")
EDGE = KeyPair.from_seed("t-edge")
ROGUE = KeyPair.from_seed("t-rogue")


def homes(n, medical=()):
    return [Connection(f"H{i}", "home", i in medical) for i in range(n)]


# ----------------------------------------------------------------- dispatch order
def test_battery_is_used_first():
    cs = homes(4)
    loads = {c.id: 1.0 for c in cs}
    r = dispatch_step(cs, loads, [Deferrable("EV", 2.0)], 0.0, 4.0, Battery(max_kw=5), 1 / 60)
    assert r.battery_kw == pytest.approx(2.0)
    assert r.deferrable_kw == 0 and r.capped_kw == 0 and r.cap_level_kw is None


def test_deferrable_before_caps():
    cs = homes(4)
    loads = {c.id: 1.0 for c in cs}
    r = dispatch_step(cs, loads, [Deferrable("EV", 2.0)], 0.0, 3.0, Battery(max_kw=1), 1 / 60)
    assert r.battery_kw == pytest.approx(1.0)
    assert r.deferrable_kw == pytest.approx(2.0)
    assert r.capped_kw == 0


def test_soft_cap_is_common_and_respects_floors():
    cs = homes(3) + [Connection("S0", "shop")]
    loads = {"H0": 2.0, "H1": 1.0, "H2": 0.3, "S0": 1.5}
    r = dispatch_step(cs, loads, [], 0.0, 3.0, None, 1 / 60)     # need 1.8 kW from caps
    assert r.capped_kw >= 1.8 - 1e-6
    assert r.shortfall_kw == 0
    for mid, cap in r.caps.items():
        floor = 0.5 if mid.startswith("S") else LIFELINE_KW
        assert cap >= floor - 1e-9
    assert "H2" not in r.caps                    # a small user is not touched
    assert abs((r.cap_level_kw / 0.05) - round(r.cap_level_kw / 0.05)) < 1e-6   # 50 W steps


def test_soft_cap_level_is_highest_feasible():
    loads = [3.0, 2.0, 1.0, 0.5]
    floors = [0.25] * 4
    L, removed = soft_cap_level(loads, floors, 2.0)
    assert removed == pytest.approx(2.0, abs=1e-6)
    assert removed_at(L + 0.01, loads, floors) < 2.0


def test_lifeline_never_breached_without_rotation():
    cs = homes(10)
    loads = {c.id: 1.0 for c in cs}
    r = dispatch_step(cs, loads, [], 0.0, 0.5, None, 1 / 60)     # impossible: would need < floor
    assert all(v >= LIFELINE_KW for v in r.caps.values())
    assert r.shortfall_kw > 0 and r.rotated == []


def test_rotation_is_fair_and_spares_medical():
    cs = homes(10, medical=(0,))
    loads = {c.id: 1.0 for c in cs}
    rot = RotationState()
    dark_minutes = {c.id: 0 for c in cs}
    for t in range(120):
        r = dispatch_step(cs, loads, [], 0.0, 1.9, None, 1 / 60, rot, step_min=1, now_min=1080 + t)
        for i in r.rotated:
            dark_minutes[i] += 1
    assert dark_minutes["H0"] == 0                         # Medical Priority Pass
    others = [v for k, v in dark_minutes.items() if k != "H0"]
    assert max(others) - min(others) <= 15                 # at most one turn apart


def test_rotation_turns_are_15_minutes_and_spaced():
    cs = homes(10)
    loads = {c.id: 1.0 for c in cs}
    rot = RotationState()
    starts = {}
    for t in range(180):
        dispatch_step(cs, loads, [], 0.0, 2.2, None, 1 / 60, rot, now_min=t)
        for i, s in rot.last_start.items():
            starts.setdefault(i, set()).add(s)
    for i, s in starts.items():
        s = sorted(s)
        assert all(b - a >= 60 for a, b in zip(s, s[1:])), (i, s)


def test_plan_split_proportional():
    s = plan_split(60, {"DT-1": 40, "DT-2": 20, "DT-3": 60})
    assert sum(s.values()) == pytest.approx(60)
    assert s["DT-3"] == pytest.approx(30)


# --------------------------------------------------------------------- crypto
def test_signature_roundtrip_and_tamper():
    p = {"a": 1, "b": "x"}
    sig = DISCOM.sign(p)
    assert verify(DISCOM.public_jwk(), p, sig)
    assert not verify(DISCOM.public_jwk(), {"a": 2, "b": "x"}, sig)
    assert not verify(ROGUE.public_jwk(), p, sig)
    assert not verify(DISCOM.public_jwk(), p, "garbage")


def test_canonical_rejects_fractional_numbers():
    assert canonical({"b": 2.0, "a": 1}) == b'{"a":1,"b":2}'
    with pytest.raises(ValueError):
        canonical({"x": 0.5})


def test_ledger_detects_tampering():
    led = Ledger()
    for i in range(5):
        led.append(f"18:0{i}", "cap_set", {"cap_w": 800 + 50 * i})
    assert Ledger.verify_chain(led.entries) == (True, None)
    bad = copy.deepcopy(led.entries)
    bad[2]["data"]["cap_w"] = 250
    assert Ledger.verify_chain(bad) == (False, 2)
    bad = copy.deepcopy(led.entries)
    del bad[1]
    assert Ledger.verify_chain(bad)[0] is False


# ------------------------------------------------------------------- firmware
def cap_cmd(seq, cap, frm=1080, until=1200):
    return {"type": "group_cap", "dt": "DT-1", "seq": seq, "cap_w": cap, "from_min": frm,
            "until_min": until, "event": "E1"}


def test_firmware_floor_and_signatures():
    m = MeterFirmware("H1", 250, EDGE.public_jwk())
    ok, why = m.receive(cap_cmd(1, 0), EDGE.sign(cap_cmd(1, 0)), 1080)
    assert not ok and why == "REJECTED_BELOW_LIFELINE"
    ok, why = m.receive(cap_cmd(2, 800), ROGUE.sign(cap_cmd(2, 800)), 1080)
    assert not ok and why == "REJECTED_SIGNATURE"
    ok, why = m.receive(cap_cmd(3, 800), EDGE.sign(cap_cmd(3, 800)), 1080)
    assert ok and m.served_kw(2.0, 1081) == pytest.approx(0.8)
    ok, why = m.receive(cap_cmd(3, 900), EDGE.sign(cap_cmd(3, 900)), 1082)
    assert why == "REJECTED_REPLAY"
    assert m.served_kw(2.0, 1200) == pytest.approx(2.0)          # window over: back to normal


def test_firmware_window_limit_and_shop_floor():
    shop = MeterFirmware("S1", 500, EDGE.public_jwk())
    c = cap_cmd(1, 300)
    ok, why = shop.receive(c, EDGE.sign(c), 1080)
    assert ok and why == "RAISED_TO_FLOOR" and shop.cap_w == 500
    long = cap_cmd(2, 800, 1080, 1080 + 300)
    ok, why = shop.receive(long, EDGE.sign(long), 1080)
    assert why == "REJECTED_WINDOW"


def test_firmware_rotation_rules():
    med = MeterFirmware("H9", 600, EDGE.public_jwk(), medical=True)
    turn = {"type": "rotation_turn", "dt": "DT-1", "seq": 1, "meters": ["H9"], "until_min": 1095, "event": "E"}
    assert med.receive(turn, EDGE.sign(turn), 1080) == (False, "REJECTED_MEDICAL_PRIORITY")
    h = MeterFirmware("H9", 250, EDGE.public_jwk())
    assert h.receive(turn, EDGE.sign(turn), 1080) == (True, "TURN_STARTED")
    assert h.served_kw(1.0, 1090) == 0 and h.served_kw(1.0, 1095) == 1.0
    again = dict(turn, seq=2, until_min=1110)
    assert h.receive(again, EDGE.sign(again), 1100) == (False, "REJECTED_TURN_TOO_SOON")
    longer = dict(turn, seq=3, until_min=1200)
    assert h.receive(longer, EDGE.sign(longer), 1160) == (False, "REJECTED_TURN_TOO_LONG")


# ----------------------------------------------------------------- controller
def controller():
    return EdgeController("DT-114", 250.0, sc.connections(), Battery(), DISCOM.public_jwk(),
                          SAKHI.public_jwk(), EDGE)


def test_two_keys_required():
    c = controller()
    req = make_request(60, 1080, 1200, 1065)
    assert c.receive(req, {"discom": DISCOM.sign(req)}, 1065)
    assert c.armed is None
    assert c.receive(req, {"discom": DISCOM.sign(req), "sakhi": ROGUE.sign(req)}, 1066)
    assert c.receive(req, {"discom": DISCOM.sign(req), "sakhi": SAKHI.sign(req)}, 1067) == []
    assert c.armed["id"] == req["id"]


def test_policy_refusals():
    c = controller()
    def signed(r):
        return {"discom": DISCOM.sign(r), "sakhi": SAKHI.sign(r)}
    low = dict(make_request(60, 1080, 1200, 1065), floor_w=100)
    assert any("lifeline" in p for p in c.receive(low, signed(low), 1065))
    big = make_request(200, 1080, 1200, 1065)
    assert any("rating" in p for p in c.receive(big, signed(big), 1065))
    long = make_request(60, 1080, 1080 + 300, 1065)
    assert any("window" in p for p in c.receive(long, signed(long), 1065))
    ok = make_request(60, 1080, 1200, 1065)
    assert c.receive(ok, signed(ok), 1065) == []
    assert any("replay" in p for p in c.receive(ok, signed(ok), 1066))
    for n in range(2):
        r = make_request(60, 1300, 1320, 1065)
        c.receive(r, signed(r), 1065)
    r = make_request(60, 1300, 1320, 1065)
    assert any("rate limit" in p for p in c.receive(r, signed(r), 1065))
    entries = c.ledger.entries
    assert Ledger.verify_chain(entries)[0]
    assert sum(e["kind"] == "request_refused" for e in entries) >= 4


# ----------------------------------------------------------------- end to end
def test_worked_example_no_home_goes_dark():
    s = run(75.0, quiet=True)
    nd = s["neverdark"]
    assert s["baseline_feeder_trip"]["zero_power_connection_hours"] == 560
    assert nd["zero_power_connection_hours"] == 0
    assert nd["max_shortfall_kw"] == 0
    assert nd["lowest_cap_w"] >= 250
    assert s["ledger"]["chain_valid"]
    total = sum(nd["avg_kw"].values())
    assert total == pytest.approx(75, abs=4)
    assert 35 <= nd["avg_kw"]["battery"] <= 50


def test_deep_deficit_still_beats_feeder_trip():
    s = run(140.0, quiet=True)
    assert s["neverdark"]["zero_power_connection_hours"] < 0.2 * 560
    assert s["settlement"]["meters_ever_zero"] < 280


def test_cloud_loss_mid_event_changes_nothing():
    a = run(75.0, quiet=True)
    b = run(75.0, cloud_loss_at=19 * 60, quiet=True)
    assert a["neverdark"] == b["neverdark"]


def test_settlement_and_gini():
    assert gini([1, 1, 1, 1]) == pytest.approx(0)
    assert gini([0, 0, 0, 10]) > 0.7
    s = run(75.0, quiet=True)["settlement"]
    assert s["flex_credits_paise"] > 0 and s["refunds_paise"] == 0


def test_forecast_is_reasonable():
    r = backtest()
    assert r["mape_evening_pct"] < 10
    assert r["tomorrow_risk"]["colour"] in ("red", "amber", "green")


def test_vectors_file_matches_reference():
    path = os.path.join(os.path.dirname(__file__), "..", "..", "vectors", "vectors.json")
    data = json.load(open(path))
    s = run(75.0, quiet=True)
    assert data["evening_75kw"]["neverdark"] == s["neverdark"]
