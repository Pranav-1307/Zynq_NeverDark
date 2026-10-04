"""
NeverDark - one-transformer reliability simulation
==================================================
Compares two ways of handling renewable-supply deficits on one distribution
transformer (DT) over a full year at 15-minute resolution:

  BASELINE  : the feeder is tripped for the whole deficit window (today's practice)
  NEVERDARK : "Dim, don't drop" - pre-shift flexible load, discharge the hub
              battery, soft-cap meters, and never go below the lifeline floor.

All inputs are SYNTHETIC planning assumptions (see ASSUMPTIONS below). Replace
them with real DT-meter and smart-meter data from a DISCOM for a field result.

Run:  python neverdark_sim.py            -> results/ folder (CSV + PNG charts)
Deps: numpy, pandas, matplotlib
"""
import os, json
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

# --------------------------------------------------------------------------
# ASSUMPTIONS (edit here)
# --------------------------------------------------------------------------
SEED            = 2026
N_HOMES         = 250
N_SHOPS         = 30
CRITICAL_KW     = 6.0      # clinic fridge, anganwadi, street lights (never capped)
STEP_H          = 0.25     # 15-minute steps
DAYS            = 365
LIFELINE_KW     = 0.25     # protected floor per home
SHOP_FLOOR_KW   = 0.50     # protected floor per shop (livelihood)
DEFERRABLE_FRAC = 0.12     # share of 16:00-22:00 home load that can be moved (pumps, washing, ironing)
FORECAST_HIT    = 0.85     # share of deficit events forecast day-ahead (pre-shift only then)
BATT_KWH        = 96.0     # usable energy (120 kWh nameplate second-life LFP)
BATT_KW         = 50.0     # inverter rating
BATT_EFF        = 0.92     # one-way efficiency
CHARGE_KW       = 25.0     # midday (solar-hour) charging rate
OUTAGES_PER_MO  = 2.0      # real network faults (both strategies lose LV supply)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results")
os.makedirs(OUT, exist_ok=True)

SPD = int(24 / STEP_H)                      # steps per day = 96
T   = DAYS * SPD
hour = (np.arange(T) % SPD) * STEP_H
day  = np.arange(T) // SPD
month = pd.date_range("2025-01-01", periods=DAYS, freq="D").month.values[day]

def gauss(h, mu, sd):
    return np.exp(-0.5 * ((h - mu) / sd) ** 2)

# --------------------------------------------------------------------------
# 1. LOAD PROFILES
# --------------------------------------------------------------------------
def build_loads(rng):
    season = np.where(np.isin(month, [4, 5, 6]), 1.25,          # summer: fans, coolers
             np.where(np.isin(month, [12, 1]), 0.92, 1.0))
    home_shape = 0.15 + 0.22 * gauss(hour, 7.0, 1.2) + 0.42 * gauss(hour, 20.0, 1.6)
    shop_shape = (0.35 * ((hour >= 9) & (hour < 22)) + 1.1 * gauss(hour, 19.5, 1.5))
    hs = rng.lognormal(0, 0.40, N_HOMES); hs /= hs.mean()
    ss = rng.lognormal(0, 0.35, N_SHOPS); ss /= ss.mean()
    homes = (home_shape * season)[None, :] * hs[:, None]
    shops = (shop_shape * season)[None, :] * ss[:, None]
    homes *= rng.normal(1, 0.15, homes.shape).clip(0.5, 1.6)
    shops *= rng.normal(1, 0.12, shops.shape).clip(0.5, 1.6)
    return homes.astype(np.float32), shops.astype(np.float32)

# --------------------------------------------------------------------------
# 2. DEFICIT EVENTS (supply shortfall) and FAULT OUTAGES
# --------------------------------------------------------------------------
def build_events(rng):
    """Returns per-step deficit depth (share of DT demand the DISCOM must remove),
    a per-step 'forecast' flag, and per-step fault flag."""
    depth = np.zeros(T, np.float32); fcast = np.zeros(T, bool); fault = np.zeros(T, bool)
    events = []
    for d in range(DAYS):
        m = month[d * SPD]
        p_eve = 0.30 + (0.12 if m in (4, 5, 6) else 0) + (0.08 if m in (10, 11, 12) else 0)
        if rng.random() < p_eve:                                   # evening ramp shortfall
            start = rng.choice([18.0, 18.5, 19.0, 19.5])
            dur = rng.choice([1.0, 1.5, 2.0, 2.5, 3.0], p=[.15, .25, .3, .2, .1])
            events.append((d, start, dur, rng.uniform(0.20, 0.45), "evening"))
        if m in (6, 7, 8, 10, 11, 12) and rng.random() < 0.10:      # cloudy-afternoon shortfall
            start = rng.choice([13.0, 14.0, 15.0]); dur = rng.choice([1.0, 1.5, 2.0])
            events.append((d, start, dur, rng.uniform(0.15, 0.35), "cloudy"))
        if rng.random() < OUTAGES_PER_MO / 30:                     # network fault
            s = int(d * SPD + rng.integers(0, SPD)); n = int(rng.choice([2, 4, 8, 12, 16]))
            fault[s:s + n] = True
    for d, start, dur, dp, kind in events:
        s = int(d * SPD + start / STEP_H); n = int(dur / STEP_H)
        depth[s:s + n] = np.maximum(depth[s:s + n], dp)
        fcast[s:s + n] = rng.random() < FORECAST_HIT
    depth[fault] = 0.0                                             # a fault overrides
    return depth, fcast, fault, events

# --------------------------------------------------------------------------
# 3. STRATEGIES
# --------------------------------------------------------------------------
def run(homes, shops, depth, fcast, fault, response=0.5, batt_kwh=BATT_KWH, rng=None):
    homes = homes.copy(); shops = shops.copy()
    N = N_HOMES + N_SHOPS
    ev = depth > 0
    raw_demand = homes.sum(0) + shops.sum(0) + CRITICAL_KW
    allocation = raw_demand * (1 - depth)          # what the DISCOM lets this DT draw

    # ---- BASELINE: feeder trip -> every connection at zero for the window
    base_zero = (ev | fault)[None, :].repeat(N, 0)
    base_ens = (raw_demand * STEP_H)[ev].sum()

    # ---- NEVERDARK
    # (a) pre-shift: on forecast event days, responsive homes move deferrable
    #     16:00-22:00 load into the 10:00-15:00 solar window of the same day
    shifted_kw = np.zeros(T, np.float32)
    ev_days = np.unique(day[ev & fcast])
    window = (hour >= 16) & (hour < 22)
    solar = (hour >= 10) & (hour < 15)
    responsive = rng.random(N_HOMES) < response
    for d in ev_days:
        sl = slice(d * SPD, (d + 1) * SPD)
        w = window[sl] & ev[sl]
        if not w.any(): continue
        moved = homes[responsive, sl][:, w] * DEFERRABLE_FRAC
        homes[responsive, sl] = np.where(w[None, :], homes[responsive, sl] * (1 - DEFERRABLE_FRAC), homes[responsive, sl])
        e = moved.sum() * STEP_H
        sidx = np.where(solar[sl])[0]
        homes[responsive, d * SPD + sidx[0]: d * SPD + sidx[-1] + 1] += (moved.sum(1) * STEP_H / (len(sidx) * STEP_H))[:, None]
        shifted_kw[sl][w] = moved.sum(0)

    demand = homes.sum(0) + shops.sum(0) + CRITICAL_KW
    need = np.where(ev, np.maximum(0, demand - allocation), 0)

    # (b) battery: charge at midday, reserve for events; on non-event evenings
    #     shave the DT peak down to 40% state of charge
    soc = batt_kwh; batt = np.zeros(T, np.float32)
    ev_day_flag = np.zeros(DAYS, bool); ev_day_flag[np.unique(day[ev])] = True
    for t in range(T):
        if fault[t]:                                        # Cool & Charge critical circuit
            p = min(CRITICAL_KW, soc * BATT_EFF / STEP_H)
            soc -= p * STEP_H / BATT_EFF; batt[t] = -p; continue   # negative = served critical, off-grid
        if need[t] > 0:
            p = min(BATT_KW, need[t], soc * BATT_EFF / STEP_H)
            soc -= p * STEP_H / BATT_EFF; batt[t] = p
        elif 10 <= hour[t] < 15 and soc < batt_kwh:
            p = min(CHARGE_KW, (batt_kwh - soc) / BATT_EFF / STEP_H)
            soc += p * STEP_H * BATT_EFF; batt[t] = -p
        elif (18 <= hour[t] < 22) and not ev_day_flag[day[t]] and soc > 0.4 * batt_kwh:
            p = min(16.0, (soc - 0.4 * batt_kwh) * BATT_EFF / STEP_H)
            soc -= p * STEP_H / BATT_EFF; batt[t] = p
    batt_ev = np.where(ev, np.maximum(batt, 0), 0)
    need_after = np.maximum(0, need - batt_ev)

    # (c) soft cap: find the single cap level L (>= floors) that removes need_after
    cap_hours = np.zeros(N, np.float32)
    nd_zero = np.zeros((N, T), bool); nd_zero[:, fault] = True
    lifeline_ok = np.ones((N, T), bool)
    curtailed = 0.0; shed_ptr = 0; capped_kw = np.zeros(T, np.float32)
    curt_i = np.zeros(N, np.float64)
    floors = np.r_[np.full(N_HOMES, LIFELINE_KW), np.full(N_SHOPS, SHOP_FLOOR_KW)]
    for t in np.where(need_after > 1e-6)[0]:
        load = np.r_[homes[:, t], shops[:, t]]
        def removed(L): return np.maximum(0, load - np.maximum(L, floors)).sum()
        if removed(0) >= need_after[t]:
            lo, hi = 0.0, float(load.max())
            for _ in range(30):
                mid = (lo + hi) / 2
                (lo, hi) = (mid, hi) if removed(mid) >= need_after[t] else (lo, mid)
            L = lo; r = removed(L); residual = 0.0
        else:
            L = 0.0; r = removed(0); residual = need_after[t] - r
        capped = load > np.maximum(L, floors) + 1e-6
        cap_hours[capped] += STEP_H; curtailed += r * STEP_H; capped_kw[t] = r
        curt_i += np.maximum(0, load - np.maximum(L, floors)) * STEP_H
        if residual > 0:            # floors cannot cover it: rotate homes to zero (fairness pointer)
            k = int(np.ceil(residual / LIFELINE_KW))
            idx = (shed_ptr + np.arange(k)) % N_HOMES; shed_ptr = (shed_ptr + k) % N_HOMES
            nd_zero[idx, t] = True; lifeline_ok[idx, t] = False
            curtailed += min(residual, LIFELINE_KW * k) * STEP_H
            curt_i[idx] += np.minimum(load[idx], np.maximum(L, floors)[idx]) * STEP_H

    ev_hours = ev.sum() * STEP_H
    dem_i = np.r_[homes[:, ev].sum(1), shops[:, ev].sum(1)] * STEP_H
    served_share = 1 - curt_i / np.maximum(dem_i, 1e-9)
    dark_share = nd_zero.mean(0)
    zph_base_ev = base_zero[:, ev].sum(1) * STEP_H
    zph_nd_ev = nd_zero[:, ev].sum(1) * STEP_H
    zph_base_all = base_zero.sum(1) * STEP_H
    zph_nd_all = nd_zero.sum(1) * STEP_H
    med = np.median(cap_hours[:N_HOMES]) if np.median(cap_hours[:N_HOMES]) > 0 else 1
    res = dict(
        deficit_events_hours=float(ev_hours),
        fault_outage_hours=float(fault.sum() * STEP_H),
        zph_deficit_baseline_per_conn_month=float(zph_base_ev.mean() / 12),
        zph_deficit_neverdark_per_conn_month=float(zph_nd_ev.mean() / 12),
        zph_deficit_reduction_pct=float(100 * (1 - zph_nd_ev.mean() / max(zph_base_ev.mean(), 1e-9))),
        zph_all_baseline_per_conn_month=float(zph_base_all.mean() / 12),
        zph_all_neverdark_per_conn_month=float(zph_nd_all.mean() / 12),
        lifeline_availability_pct=float(100 * lifeline_ok[:, ev].mean()),
        critical_load_deficit_availability_pct=100.0,
        critical_outage_hours_served=float((batt[fault] < 0).sum() * STEP_H),
        critical_outage_hours_total=float(fault.sum() * STEP_H),
        ens_baseline_mwh=float(base_ens / 1000),
        ens_neverdark_mwh=float(curtailed / 1000),
        energy_from_shift_mwh=float(shifted_kw[ev].sum() * STEP_H / 1000),
        energy_from_battery_mwh=float(batt_ev.sum() * STEP_H / 1000),
        dt_peak_kw_raw=float(raw_demand.max()),
        dt_peak_kw_neverdark_evening_avg_reduction_pct=float(
            100 * (1 - np.mean([ (demand - np.maximum(batt, 0))[day == d][(hour[day == d] >= 18) & (hour[day == d] < 22)].max()
                                   / raw_demand[day == d][(hour[day == d] >= 18) & (hour[day == d] < 22)].max()
                                   for d in range(DAYS)]))),
        cap_hours_ratio_max_vs_median=float(cap_hours[:N_HOMES].max() / med),
        demand_served_during_deficits_pct=float(100 * (1 - curtailed / max(base_ens - (CRITICAL_KW * STEP_H * ev.sum()), 1e-9))),
        served_share_least_served_home_pct=float(100 * served_share[:N_HOMES].min()),
        served_share_median_home_pct=float(100 * np.median(served_share[:N_HOMES])),
        homes_ever_dark_in_deficit=int((zph_nd_ev[:N_HOMES] > 0).sum()),
        battery_kwh_discharged_per_day=float(np.maximum(batt, 0).sum() * STEP_H / DAYS),
    )
    traces = dict(raw=raw_demand, demand=demand, alloc=allocation, batt=batt, shifted=shifted_kw,
                  capped=capped_kw, dark=dark_share, ev=ev, fault=fault, zph_b=zph_base_ev, zph_n=zph_nd_ev)
    return res, traces

# --------------------------------------------------------------------------
# 4. RUN + CHARTS
# --------------------------------------------------------------------------
INK, MUTED, GRID = "#1f2937", "#6b7280", "#e5e7eb"
C_BASE, C_ND, C_BATT, C_SHIFT, C_CAP = "#9ca3af", "#0f766e", "#2563eb", "#f59e0b", "#7c3aed"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "axes.edgecolor": MUTED,
                     "axes.labelcolor": INK, "xtick.color": MUTED, "ytick.color": MUTED,
                     "axes.spines.top": False, "axes.spines.right": False,
                     "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True})

def main():
    rng = np.random.default_rng(SEED)
    homes, shops = build_loads(rng)
    depth, fcast, fault, events = build_events(rng)
    print(f"Events: {len(events)}  deficit hours: {(depth>0).sum()*STEP_H:.0f}  fault hours: {fault.sum()*STEP_H:.0f}")

    res, tr = run(homes, shops, depth, fcast, fault, response=0.5, rng=np.random.default_rng(1))
    rows = {"medium response (50%)": res}
    for name, r in [("low response (25%)", 0.25), ("high response (75%)", 0.75)]:
        rows[name], _ = run(homes, shops, depth, fcast, fault, response=r, rng=np.random.default_rng(1))
    summary = pd.DataFrame(rows).T
    summary.to_csv(os.path.join(OUT, "results_summary.csv"))
    with open(os.path.join(OUT, "results_medium.json"), "w") as f: json.dump(res, f, indent=2)
    print(summary.T.round(2).to_string())

    # sensitivity: battery size
    sens = []
    for kwh in [0, 25, 50, 75, 96, 125, 150, 200]:
        r, _ = run(homes, shops, depth, fcast, fault, response=0.5, batt_kwh=kwh, rng=np.random.default_rng(1))
        sens.append(dict(battery_kwh=kwh, zph_neverdark=r["zph_deficit_neverdark_per_conn_month"],
                         lifeline_pct=r["lifeline_availability_pct"], ens_mwh=r["ens_neverdark_mwh"]))
    sens = pd.DataFrame(sens); sens.to_csv(os.path.join(OUT, "sensitivity_battery.csv"), index=False)
    print(sens.round(3).to_string())

    # Chart 1 - monthly zero-power hours
    mi = month
    b = pd.Series(np.where(tr["ev"], 1, 0) * STEP_H).groupby(mi).sum().values  # baseline: every conn dark
    nd = pd.Series(np.where(tr["ev"], tr["dark"], 0) * STEP_H).groupby(mi).sum().values
    pd.DataFrame({"month": range(1, 13), "zph_baseline": b, "zph_neverdark": nd}).to_csv(os.path.join(OUT, "monthly_zph.csv"), index=False)
    fig, ax = plt.subplots(figsize=(8, 3.6))
    x = np.arange(12); lab = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"]
    ax.bar(x - 0.2, b, 0.4, color=C_BASE, label="Baseline: feeder trip")
    ax.bar(x + 0.2, nd, 0.4, color=C_ND, label="NeverDark")
    for xi, v in zip(x, nd): ax.text(xi + 0.2, v + 0.3, f"{v:.2f}", ha="center", fontsize=7, color=C_ND)
    ax.set_xticks(x, lab); ax.set_ylabel("Zero-power hours per connection")
    ax.set_title("Zero-power hours during supply-deficit events, by month", loc="left", color=INK, fontsize=12, fontweight="bold")
    ax.legend(frameon=False, loc="upper right")
    fig.tight_layout(); fig.savefig(os.path.join(OUT, "chart_monthly_zph.png"), dpi=200); plt.close(fig)

    # Chart 2 - one bad evening (the deepest evening event)
    evd = max([e for e in events if e[4] == "evening"], key=lambda e: e[3] * e[2])
    d = evd[0]; sl = slice(d * SPD + int(15 / STEP_H), d * SPD + int(23.75 / STEP_H))
    hh = hour[sl]
    fig, ax = plt.subplots(figsize=(8, 3.8))
    ax.plot(hh, tr["raw"][sl], color=C_BASE, lw=2, label="Demand without NeverDark")
    alloc_line = np.where(tr["ev"][sl], tr["alloc"][sl], np.nan)
    ax.plot(hh, alloc_line, color="#dc2626", lw=2, ls="--", label="DISCOM allocation during deficit")
    grid_draw = tr["demand"][sl] - np.maximum(tr["batt"][sl], 0) - tr["capped"][sl]
    ax.fill_between(hh, 0, grid_draw, color=C_ND, alpha=0.25, label="Grid supply drawn (no home dark)")
    top_b = grid_draw + np.maximum(tr["batt"][sl], 0) * tr["ev"][sl]
    ax.fill_between(hh, grid_draw, top_b, color=C_BATT, alpha=0.6, label="Hub battery")
    top_c = top_b + tr["capped"][sl]
    ax.fill_between(hh, top_b, top_c, color=C_CAP, alpha=0.55, label="Soft caps (lights and fans stay on)")
    ax.fill_between(hh, top_c, np.maximum(top_c, tr["raw"][sl]), where=tr["ev"][sl] | (tr["shifted"][sl] > 0), color=C_SHIFT, alpha=0.6, label="Load moved to the afternoon")
    ax.set_xlabel("Hour of day"); ax.set_ylabel("kW at transformer")
    ax.set_title(f"One bad evening: a {evd[3]*100:.0f}% deficit for {evd[2]:.1f} h, met without a trip", loc="left", color=INK, fontsize=12, fontweight="bold")
    ax.legend(frameon=False, fontsize=8, loc="upper left"); ax.set_ylim(0, None)
    fig.tight_layout(); fig.savefig(os.path.join(OUT, "chart_one_evening.png"), dpi=200); plt.close(fig)

    # Chart 3 - battery sensitivity
    fig, ax = plt.subplots(figsize=(8, 3.4))
    ax.plot(sens.battery_kwh, sens.zph_neverdark, marker="o", color=C_ND, lw=2)
    ax.axvline(BATT_KWH, color=MUTED, ls=":", lw=1); ax.text(BATT_KWH + 3, ax.get_ylim()[1] * 0.85, "design point (96 kWh usable)", color=MUTED, fontsize=8)
    ax.set_xlabel("Usable hub battery (kWh)"); ax.set_ylabel("Zero-power h / connection / month")
    ax.set_title("Bigger battery, fewer zero-power hours - with diminishing returns", loc="left", color=INK, fontsize=12, fontweight="bold")
    fig.tight_layout(); fig.savefig(os.path.join(OUT, "chart_battery_sensitivity.png"), dpi=200); plt.close(fig)

    # Chart 4 - where the kW came from (medium run)
    parts = [("Soft caps on meters", res["ens_neverdark_mwh"], C_CAP), ("Load moved to solar hours", res["energy_from_shift_mwh"], C_SHIFT),
             ("Hub battery", res["energy_from_battery_mwh"], C_BATT)]
    fig, ax = plt.subplots(figsize=(8, 2.6))
    for i, (k, v, c) in enumerate(parts):
        ax.barh([i], [v], color=c, height=0.6); ax.text(v + 0.15, i, f"{v:.1f} MWh", va="center", color=INK, fontsize=9)
    ax.set_yticks(range(3), [p[0] for p in parts]); ax.set_xlabel("MWh per year removed from the transformer during deficits")
    ax.grid(axis="y", visible=False); ax.set_xlim(0, max(p[1] for p in parts) * 1.2)
    ax.set_title("Where the DISCOM's flexibility came from over the year", loc="left", color=INK, fontsize=12, fontweight="bold")
    fig.tight_layout(); fig.savefig(os.path.join(OUT, "chart_flex_sources.png"), dpi=200); plt.close(fig)
    print("Charts written to", OUT)

if __name__ == "__main__":
    main()
