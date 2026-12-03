"""
Write shared test vectors so the browser engine (web/engine.js) is checked
against this Python reference: python -m neverdark_edge.vectors
"""
from __future__ import annotations

import json
import os

from . import scenario as sc
from .crypto import KeyPair, Ledger
from .dispatch import Battery, Connection, Deferrable, RotationState, dispatch_step
from .demo import make_request, run

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "vectors")


def dispatch_cases() -> list[dict]:
    rng = sc.Mulberry32(99)
    cases = []
    for n in range(12):
        size = 6 + n * 3
        conns = []
        for i in range(size):
            kind = "shop" if i % 7 == 6 else "home"
            conns.append({"id": f"M{i:02d}", "kind": kind, "medical": i == 3})
        loads = {c["id"]: round(0.1 + 2.4 * rng.next(), 4) for c in conns}
        defs = [{"id": "EV-BAY", "kw": 3.0}, {"id": "PUMPS", "kw": 1.5}] if n % 2 == 0 else []
        demand = sum(loads.values()) + sum(d["kw"] for d in defs) + 1.0
        alloc = round(demand * (0.95 - 0.07 * n), 4)
        soc = [96.0, 30.0, 10.0, 9.7][n % 4]
        batt_limit = [None, 2.0, 0.5][n % 3]
        cases.append({"connections": conns, "loads": loads, "deferrables": defs, "critical_kw": 1.0,
                      "allocation_kw": alloc, "battery": {"max_kw": 5.0, "usable_kwh": 96.0, "soc_kwh": soc},
                      "battery_limit_kw": batt_limit, "dt_h": 1 / 60})
    for c in cases:
        conns = [Connection(**x) for x in c["connections"]]
        b = Battery(max_kw=c["battery"]["max_kw"], usable_kwh=c["battery"]["usable_kwh"],
                    soc_kwh=c["battery"]["soc_kwh"])
        rot = RotationState()
        r = dispatch_step(conns, c["loads"], [Deferrable(**d) for d in c["deferrables"]], c["critical_kw"],
                          c["allocation_kw"], b, c["dt_h"], rot, now_min=1080,
                          battery_limit_kw=c["battery_limit_kw"])
        c["expected"] = dict(r.to_dict(), soc_after=round(b.soc_kwh, 6))
    return cases


def main():
    os.makedirs(OUT, exist_ok=True)
    discom = KeyPair.from_seed("demo-discom-key-1")
    req = make_request(75, 1080, 1200, 1065)
    req["nonce"] = "0123456789abcdef"
    sig = discom.sign(req)
    tampered = dict(req, reduce_w=req["reduce_w"] + 1000)

    led = Ledger()
    led.append("18:00", "cap_set", {"cap_w": 800, "meters": {"ACCEPTED": 280}})
    led.append("18:10", "cap_set", {"cap_w": 950, "meters": {"ACCEPTED": 280}})
    led.append("20:00", "event_complete", {"id": req["id"], "note": "ಸರಿ / சரி / ठीक"})

    minutes, loads = sc.build(2026)
    scen = {"seed": 2026, "first_home": loads[0][:5], "first_shop": loads[250][300:305],
            "total_at_2000": sum(loads[i][minutes.index(1200)] for i in range(len(loads))),
            "responsive_count_50pct": sum(sc.responsive_homes(2026, 0.5))}

    data = {
        "dispatch": dispatch_cases(),
        "signatures": [
            {"jwk": discom.public_jwk(), "payload": req, "sig": sig, "valid": True},
            {"jwk": discom.public_jwk(), "payload": tampered, "sig": sig, "valid": False},
        ],
        "canonical": {"payload": req, "text": json.dumps(req, sort_keys=True, separators=(",", ":"))},
        "ledger": {"entries": led.entries, "valid": True},
        "scenario": scen,
        "evening_75kw": run(75.0, quiet=True),
    }
    with open(os.path.join(OUT, "vectors.json"), "w") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    print("wrote", os.path.join(OUT, "vectors.json"))


if __name__ == "__main__":
    main()
