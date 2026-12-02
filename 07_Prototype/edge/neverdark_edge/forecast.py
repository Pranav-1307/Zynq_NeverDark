"""
Day-ahead forecast of a transformer's evening load and of the deficit risk.

A small, explainable model that runs on a laptop: ordinary least squares on
hour-of-day harmonics, temperature, cloud cover and day type, trained on the
transformer meter's own history. It is deliberately simple so a DISCOM
engineer can audit it; the interface (fit / predict / risk) stays the same if
it is later swapped for gradient boosting or a DISCOM's existing forecaster.

History here is synthetic (see make_history); replace it with 15-minute DT
meter data and IMD weather to use it for real.
"""
from __future__ import annotations

import math

import numpy as np

STEPS = 96                       # 15-minute steps per day


def _features(hour: np.ndarray, temp: np.ndarray, cloud: np.ndarray, weekend: np.ndarray) -> np.ndarray:
    cols = [np.ones_like(hour)]
    for k in (1, 2, 3, 4):
        cols += [np.sin(2 * math.pi * k * hour / 24), np.cos(2 * math.pi * k * hour / 24)]
    evening = ((hour >= 17) & (hour < 23)).astype(float)
    cols += [temp, temp * evening, cloud, weekend, weekend * evening]
    return np.stack(cols, axis=1)


def make_history(days: int = 120, seed: int = 7):
    """Synthetic DT-114 history with weather: returns dict of arrays (days*96)."""
    rng = np.random.default_rng(seed)
    hour = np.tile(np.arange(STEPS) * 0.25, days)
    day = np.repeat(np.arange(days), STEPS)
    temp_day = 30 + 4 * np.sin(2 * math.pi * np.arange(days) / 365) + rng.normal(0, 1.5, days)
    cloud_day = np.clip(rng.beta(1.6, 3.0, days), 0, 1)
    weekend_day = (np.arange(days) % 7 >= 5).astype(float)
    temp = temp_day[day] + 3 * np.sin(2 * math.pi * (hour - 9) / 24)
    cloud = cloud_day[day]
    weekend = weekend_day[day]
    base = 40 + 45 * np.exp(-0.5 * ((hour - 7) / 1.2) ** 2) + 120 * np.exp(-0.5 * ((hour - 20) / 1.6) ** 2)
    load = base * (1 + 0.025 * (temp - 30)) * (1 + 0.06 * weekend) + 8 * cloud + rng.normal(0, 6, hour.size)
    return {"hour": hour, "temp": temp, "cloud": cloud, "weekend": weekend, "load": load, "day": day}


class LoadForecaster:
    def __init__(self):
        self.coef: np.ndarray | None = None
        self.resid_sd: float = 0.0

    def fit(self, hour, temp, cloud, weekend, load):
        X = _features(hour, temp, cloud, weekend)
        self.coef, *_ = np.linalg.lstsq(X, load, rcond=None)
        self.resid_sd = float(np.std(load - X @ self.coef))
        return self

    def predict(self, hour, temp, cloud, weekend):
        return _features(hour, temp, cloud, weekend) @ self.coef


def solar_share(hour: np.ndarray, cloud: float) -> np.ndarray:
    """Share of the state's supply coming from solar at each hour (stylised)."""
    sun = np.clip(np.sin(math.pi * (hour - 6) / 12), 0, None)
    return 0.32 * sun * (1 - 0.7 * cloud)


def deficit_risk(evening_peak_kw: float, rating_kw: float, cloud: float, state_margin_pct: float) -> dict:
    """Combine the state's evening supply margin with this transformer's stress
    into the colour sent in the day-ahead 'grid weather' SMS."""
    stress = evening_peak_kw / rating_kw
    score = 0.55 * max(0.0, (5 - state_margin_pct) / 10) + 0.30 * cloud + 0.15 * max(0.0, stress - 0.7) / 0.3
    colour = "red" if score >= 0.45 else "amber" if score >= 0.25 else "green"
    return {"score": round(score, 3), "colour": colour, "stress": round(stress, 3)}


def backtest(days: int = 120, test_days: int = 21) -> dict:
    h = make_history(days)
    train = h["day"] < days - test_days
    m = LoadForecaster().fit(h["hour"][train], h["temp"][train], h["cloud"][train],
                             h["weekend"][train], h["load"][train])
    test = ~train
    pred = m.predict(h["hour"][test], h["temp"][test], h["cloud"][test], h["weekend"][test])
    actual = h["load"][test]
    mape = float(np.mean(np.abs(pred - actual) / np.maximum(actual, 1)) * 100)
    ev = (h["hour"][test] >= 17) & (h["hour"][test] < 23)
    mape_ev = float(np.mean(np.abs(pred[ev] - actual[ev]) / actual[ev]) * 100)
    # day-ahead forecast for the demo evening (next day), cloudy and warm
    hour = np.arange(STEPS) * 0.25
    temp = 31 + 3 * np.sin(2 * math.pi * (hour - 9) / 24)
    tomorrow = m.predict(hour, temp, np.full(STEPS, 0.6), np.zeros(STEPS))
    peak = float(tomorrow[(hour >= 17) & (hour < 23)].max())
    return {
        "mape_all_pct": round(mape, 2), "mape_evening_pct": round(mape_ev, 2),
        "train_days": days - test_days, "test_days": test_days,
        "resid_sd_kw": round(m.resid_sd, 2),
        "tomorrow_kw": [round(float(x), 1) for x in tomorrow],
        "tomorrow_band_kw": round(1.64 * m.resid_sd, 1),
        "tomorrow_evening_peak_kw": round(peak, 1),
        "tomorrow_risk": deficit_risk(peak, 250.0, 0.6, state_margin_pct=-3.0),
    }


if __name__ == "__main__":
    import json
    r = backtest()
    print(json.dumps({k: v for k, v in r.items() if k != "tomorrow_kw"}, indent=2))
