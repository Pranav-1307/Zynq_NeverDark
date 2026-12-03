"""
End-to-end run of one supply-deficit evening on DT-114, from the command line.

    python -m neverdark_edge.demo                 # 75 kW deficit, 18:00-20:00
    python -m neverdark_edge.demo --reduce 120    # a much deeper deficit
    python -m neverdark_edge.demo --cloud-loss    # cloud link drops mid-event

Writes out/run_summary.json, out/ledger.json, out/trace.csv and out/receipts.json.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import secrets

from . import scenario as sc
from .controller import EdgeController, hhmm
from .crypto import KeyPair, Ledger
from .dispatch import Battery
from .settlement import receipt_sms, settle

DATE = "2026-12-02"


def make_request(reduce_kw: float, start: int, end: int, issued: int, n: int = 1) -> dict:
    return {
        "type": "flex_request", "id": f"FR-{DATE.replace('-', '')}-DT114-{n}", "dt": "DT-114",
        "date": DATE, "reduce_w": int(round(reduce_kw * 1000)), "from_min": start, "until_min": end,
        "floor_w": 250, "allow_rotation": True, "issued_at_min": issued, "nonce": secrets.token_hex(8),
    }


def run(reduce_kw: float = 75.0, start: int = 18 * 60, end: int = 20 * 60, responsive_share: float = 0.5,
        cloud_loss_at: int | None = None, seed: int = 2026, quiet: bool = False) -> dict:
    discom = KeyPair.from_seed("demo-discom-key-1", "DISCOM")
    sakhi = KeyPair.from_seed("demo-sakhi-key-2", "Energy Sakhi")
    edge = KeyPair.from_seed("demo-edge-dt114", "Edge DT-114")

    conns = sc.connections()
    minutes, loads = sc.build(seed)
    forecast = [sum(loads[i][k] for i in range(len(conns))) +
                sum(d.kw for d in sc.deferrables_at(t)) + sc.CRITICAL_KW
                for k, t in enumerate(minutes)]
    responsive = sc.responsive_homes(seed, responsive_share)
    shifted_wh = sc.pre_shift(loads, minutes, responsive, (start, end))

    ctl = EdgeController("DT-114", 250.0, conns, Battery(soc_kwh=40.0), discom.public_jwk(),
                         sakhi.public_jwk(), edge)
    led: Ledger = ctl.ledger
    led.append("13:30", "advisory_sent", {"sms": sum(1 for c in conns if c.kind == "home"),
                                          "text": "grid_weather_red_evening"})

    req = make_request(reduce_kw, start, end, start - 15)
    sigs = {"discom": discom.sign(req)}
    led.append(hhmm(start - 15), "request_received", {"id": req["id"], "reduce_w": req["reduce_w"], "keys": 1})
    refused = ctl.receive(req, sigs, start - 15)            # key 2 missing -> refused, not armed
    sigs["sakhi"] = sakhi.sign(req)
    accepted = ctl.receive(req, sigs, start - 10)
    assert refused and not accepted, (refused, accepted)

    for k, t in enumerate(minutes):
        if cloud_loss_at is not None and t == cloud_loss_at:
            ctl.cloud_online = False
            led.append(hhmm(t), "cloud_link_lost", {"armed_plan_continues": True})
        row_loads = {c.id: loads[i][k] for i, c in enumerate(conns)}
        ctl.step(t, row_loads, sc.deferrables_at(t), sc.CRITICAL_KW, forecast[k])

    shifted = {c.id: shifted_wh[i] for i, c in enumerate(conns)}
    st = settle(ctl.tallies, shifted)
    led.append(hhmm(end + 5), "settlement", {k: v for k, v in st["summary"].items()})
    ok, bad = Ledger.verify_chain(led.entries)

    ev_rows = [r for r in ctl.trace if r["event"]]
    n = len(conns)
    win = end - start
    summary = {
        "transformer": "DT-114", "connections": n, "deficit_kw": reduce_kw,
        "window": f"{hhmm(start)}-{hhmm(end)}",
        "baseline_feeder_trip": {"meters_dark": n, "zero_power_connection_hours": n * win / 60},
        "neverdark": {
            "zero_power_connection_hours": round(sum(r["meters_zero"] for r in ev_rows) / 60, 2),
            "max_meters_zero_at_once": max(r["meters_zero"] for r in ev_rows),
            "max_meters_capped_at_once": max(r["meters_capped"] for r in ev_rows),
            "lowest_cap_w": min((r["cap_w"] for r in ev_rows if r["cap_w"]), default=None),
            "energy_from_battery_kwh": round(sum(r["battery_kw"] for r in ev_rows) / 60, 1),
            "energy_from_deferrable_kwh": round(sum(r["deferrable_kw"] for r in ev_rows) / 60, 1),
            "energy_from_caps_kwh": round(sum(r["capped_kw"] for r in ev_rows) / 60, 1),
            "energy_from_rotation_kwh": round(sum(r["rotated_kw"] for r in ev_rows) / 60, 1),
            "energy_preshifted_kwh": round(sum(shifted_wh) / 1000, 1),
            "avg_kw": {
                "preshift": round(sum(shifted_wh) / 1000 / (win / 60), 1),
                "battery": round(sum(r["battery_kw"] for r in ev_rows) / len(ev_rows), 1),
                "deferrable": round(sum(r["deferrable_kw"] for r in ev_rows) / len(ev_rows), 1),
                "caps": round(sum(r["capped_kw"] for r in ev_rows) / len(ev_rows), 1),
            },
            "max_shortfall_kw": round(max(r["shortfall_kw"] for r in ev_rows), 3),
            "battery_soc_end_kwh": round(ev_rows[-1]["soc_kwh"], 1),
        },
        "settlement": st["summary"],
        "ledger": {"entries": len(led.entries), "chain_valid": ok, "head": led.head},
        "key_2_missing_refused_with": refused,
    }
    if not quiet:
        out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "out")
        os.makedirs(out, exist_ok=True)
        with open(os.path.join(out, "run_summary.json"), "w") as f:
            json.dump(summary, f, indent=2)
        with open(os.path.join(out, "ledger.json"), "w") as f:
            json.dump(led.entries, f, indent=1, ensure_ascii=False)
        with open(os.path.join(out, "receipts.json"), "w") as f:
            json.dump(st["receipts"], f, indent=1)
        with open(os.path.join(out, "trace.csv"), "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(ctl.trace[0].keys()))
            w.writeheader()
            w.writerows(ctl.trace)
        nd = summary["neverdark"]
        print(f"DT-114 | {reduce_kw:.0f} kW deficit {summary['window']} | {n} connections")
        print(f"  Feeder trip : {n} meters dark, {n * win / 60:.0f} zero-power connection-hours")
        print(f"  NeverDark   : {nd['zero_power_connection_hours']} zero-power connection-hours, "
              f"max {nd['max_meters_capped_at_once']} meters in saving mode, lowest cap {nd['lowest_cap_w']} W")
        print(f"  Covered by  : pre-shift {nd['avg_kw']['preshift']} kW, battery {nd['avg_kw']['battery']} kW, "
              f"deferrable {nd['avg_kw']['deferrable']} kW, soft caps {nd['avg_kw']['caps']} kW (averages)")
        print(f"  Settlement  : Rs {st['summary']['flex_credits_paise'] / 100:.0f} Flex Credits to "
              f"{st['summary']['homes_earning_credits']} homes; least-served home got "
              f"{st['summary']['least_served_home_pct']}% of its demand")
        print(f"  Ledger      : {len(led.entries)} entries, chain valid = {ok}")
        sample = next(r for r in st["receipts"] if r["capped_min"] > 0) if any(
            r["capped_min"] for r in st["receipts"]) else st["receipts"][0]
        print("  Sample SMS  :", receipt_sms(sample, "DT-114", f"{DATE} evening"))
        print("  Outputs in", out)
    return summary


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--reduce", type=float, default=75.0, help="kW the DISCOM asks DT-114 to shed")
    p.add_argument("--start", default="18:00")
    p.add_argument("--end", default="20:00")
    p.add_argument("--response", type=float, default=0.5, help="share of homes that follow the advisory")
    p.add_argument("--cloud-loss", action="store_true", help="drop the cloud link at the event midpoint")
    a = p.parse_args()
    s = int(a.start[:2]) * 60 + int(a.start[3:])
    e = int(a.end[:2]) * 60 + int(a.end[3:])
    run(a.reduce, s, e, a.response, cloud_loss_at=(s + e) // 2 if a.cloud_loss else None)


if __name__ == "__main__":
    main()
