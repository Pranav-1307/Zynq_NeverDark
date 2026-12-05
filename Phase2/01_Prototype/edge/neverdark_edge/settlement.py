"""
Verify and settle after an event: Flex Credits, Automatic Reliability Refund,
fairness statistics and the monthly SMS fairness receipt.
"""
from __future__ import annotations

from .crypto import canonical, sha256_hex

FLEX_CREDIT_PAISE_PER_KWH = 400     # ₹4 per verified kWh moved to solar hours
PROMISED_ZERO_MIN_PER_MONTH = 120   # reliability promise: at most 2 zero-power hours a month
REFUND_PAISE_PER_HOUR = 1000        # ₹10 credited for every hour beyond the promise


def gini(values: list[float]) -> float:
    v = sorted(values)
    n = len(v)
    if n == 0 or sum(v) == 0:
        return 0.0
    cum = sum((i + 1) * x for i, x in enumerate(v))
    return (2 * cum) / (n * sum(v)) - (n + 1) / n


def settle(tallies: dict, shifted_wh: dict, month_zero_min_before: dict | None = None) -> dict:
    """tallies: id -> Tally; shifted_wh: id -> verified Wh moved; returns receipts + summary."""
    month_zero_min_before = month_zero_min_before or {}
    receipts = []
    served_shares = []
    for mid, tl in tallies.items():
        share = 1.0 if tl.demand_wh <= 0 else tl.served_wh / tl.demand_wh
        served_shares.append(share)
        credit = int(round(shifted_wh.get(mid, 0.0) / 1000 * FLEX_CREDIT_PAISE_PER_KWH))
        month_zero = month_zero_min_before.get(mid, 0) + tl.zero_min
        over = max(0, month_zero - PROMISED_ZERO_MIN_PER_MONTH)
        refund = int(round(over / 60 * REFUND_PAISE_PER_HOUR))
        receipts.append({
            "meter": mid, "served_pct": int(round(share * 100)), "zero_min": tl.zero_min,
            "capped_min": tl.capped_min, "flex_credit_paise": credit, "refund_paise": refund,
        })
    homes = [r for r in receipts if r["meter"].startswith("H")]
    summary = {
        "meters": len(receipts),
        "meters_ever_zero": sum(1 for r in receipts if r["zero_min"] > 0),
        "zero_power_meter_minutes": sum(r["zero_min"] for r in receipts),
        "least_served_home_pct": min((r["served_pct"] for r in homes), default=100),
        "median_served_home_pct": sorted(r["served_pct"] for r in homes)[len(homes) // 2] if homes else 100,
        "gini_served_share_x1000": int(round(gini([r["served_pct"] for r in homes]) * 1000)),
        "flex_credits_paise": sum(r["flex_credit_paise"] for r in receipts),
        "refunds_paise": sum(r["refund_paise"] for r in receipts),
        "homes_earning_credits": sum(1 for r in homes if r["flex_credit_paise"] > 0),
    }
    summary["receipts_sha256"] = sha256_hex(canonical(receipts))
    return {"summary": summary, "receipts": receipts}


def receipt_sms(r: dict, dt_id: str, event_label: str) -> str:
    rupees = (r["flex_credit_paise"] + r["refund_paise"]) / 100
    lines = [f"NeverDark {dt_id} | {event_label}"]
    if r["zero_min"] == 0:
        lines.append("Your power never went off.")
    else:
        lines.append(f"Power was off for {r['zero_min']} min (rotation turn).")
    if r["capped_min"]:
        lines.append(f"Saving mode for {r['capped_min']} min; you got {r['served_pct']}% of your usual power.")
    if rupees > 0:
        lines.append(f"Rs {rupees:.2f} credited to your meter.")
    lines.append("Questions? Missed call 1800-XXX-XXXX")
    return " ".join(lines)
