// Dispatch engine for one transformer. JavaScript port of edge/neverdark_edge/dispatch.py.
// Order: 1 battery, 2 deferrable loads, 3 soft cap, 4 lifeline floors, 5 residual rotation.

export const LIFELINE_KW = 0.25;
export const SHOP_FLOOR_KW = 0.50;
export const MEDICAL_FLOOR_KW = 0.60;
export const ROTATION_MIN = 15;
export const TURN_GAP_MIN = 60;
export const CAP_STEP_KW = 0.05;
const BISECT_ITERS = 60;

export function floorKw(c) {
  if (c.medical) return MEDICAL_FLOOR_KW;
  return c.kind === "shop" ? SHOP_FLOOR_KW : LIFELINE_KW;
}

export class Battery {
  constructor({ capacityKwh = 120, usableKwh = 96, maxKw = 50, eff = 0.92, reserveFrac = 0.10, socKwh = 96 } = {}) {
    Object.assign(this, { capacityKwh, usableKwh, maxKw, eff, reserveFrac, socKwh });
  }
  get reserveKwh() { return this.usableKwh * this.reserveFrac; }
  availableKw(dtH) { return Math.min(this.maxKw, Math.max(0, this.socKwh - this.reserveKwh) * this.eff / dtH); }
  discharge(kw, dtH) { this.socKwh = Math.max(0, this.socKwh - kw * dtH / this.eff); }
  charge(kw, dtH) {
    const room = Math.max(0, this.usableKwh - this.socKwh);
    kw = dtH > 0 ? Math.min(kw, room / (this.eff * dtH)) : 0;
    this.socKwh += kw * dtH * this.eff;
    return kw;
  }
}

export function removedAt(level, loads, floors) {
  let s = 0;
  for (let i = 0; i < loads.length; i++) s += Math.max(0, loads[i] - Math.max(level, floors[i]));
  return s;
}

export function softCapLevel(loads, floors, needKw) {
  if (needKw <= 1e-9) return [loads.length ? Math.max(...loads) : 0, 0];
  const maxRemoval = removedAt(0, loads, floors);
  if (maxRemoval < needKw) return [0, maxRemoval];
  let lo = 0, hi = Math.max(...loads);
  for (let k = 0; k < BISECT_ITERS; k++) {
    const mid = (lo + hi) / 2;
    if (removedAt(mid, loads, floors) >= needKw) lo = mid; else hi = mid;
  }
  return [lo, removedAt(lo, loads, floors)];
}

export function newRotationState() { return { active: new Map(), lastStart: new Map(), minutesDark: new Map() }; }

const r6 = x => Math.round(x * 1e6) / 1e6;

export function dispatchStep({ connections, loads, deferrables, criticalKw, allocationKw, battery, dtH,
                              rotation = null, stepMin = 1, nowMin = 0, batteryLimitKw = null }) {
  const ids = connections.map(c => c.id);
  const loadList = ids.map(i => Math.max(0, +(loads[i] ?? 0)));
  const floors = connections.map(floorKw);
  const defKw = deferrables.reduce((a, d) => a + d.kw, 0);
  const demand = loadList.reduce((a, b) => a + b, 0) + defKw + criticalKw;
  const need = Math.max(0, demand - allocationKw);
  let remaining = need;

  // 1. battery
  let battKw = 0;
  if (battery && remaining > 0) {
    let limit = battery.availableKw(dtH);
    if (batteryLimitKw !== null && batteryLimitKw !== undefined) limit = Math.min(limit, batteryLimitKw);
    battKw = Math.max(0, Math.min(remaining, limit));
    battery.discharge(battKw, dtH);
    remaining -= battKw;
  }

  // 2. deferrable loads
  const paused = []; let defRemoved = 0;
  for (const d of deferrables) {
    if (remaining <= 1e-9) break;
    const take = Math.min(d.kw, remaining);
    if (take > 0) { paused.push(d.id); defRemoved += take; remaining -= take; }
  }

  // 3 + 4. soft cap above floors, in 50 W steps
  const caps = {}; let capLevel = null; let capped = 0;
  if (remaining > 1e-9) {
    [capLevel, capped] = softCapLevel(loadList, floors, remaining);
    const stepped = Math.floor(capLevel / CAP_STEP_KW + 1e-9) * CAP_STEP_KW;
    if (stepped < capLevel) { capLevel = r6(stepped); capped = removedAt(capLevel, loadList, floors); }
    ids.forEach((id, k) => {
      const cap = Math.max(capLevel, floors[k]);
      if (loadList[k] > cap + 1e-9) caps[id] = r6(cap);
    });
    remaining = Math.max(0, remaining - capped);
  }

  // 5. residual rotation
  const rotated = []; let rotKw = 0;
  if (rotation) {
    for (const [i, left] of [...rotation.active]) {
      if (left - stepMin <= 0) rotation.active.delete(i); else rotation.active.set(i, left - stepMin);
    }
    const served = {};
    ids.forEach((id, k) => { served[id] = Math.min(loadList[k], caps[id] ?? loadList[k]); });
    for (const c of connections) {
      if (rotation.active.has(c.id)) { rotated.push(c.id); rotKw += served[c.id]; remaining -= served[c.id]; }
    }
    if (remaining > 1e-9) {
      const eligible = connections.filter(c => c.kind === "home" && !c.medical && !rotation.active.has(c.id)
        && nowMin - (rotation.lastStart.get(c.id) ?? -1e9) >= TURN_GAP_MIN && served[c.id] > 0);
      eligible.sort((a, b) => ((rotation.minutesDark.get(a.id) ?? 0) - (rotation.minutesDark.get(b.id) ?? 0))
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const c of eligible) {
        if (remaining <= 1e-9) break;
        rotated.push(c.id); rotKw += served[c.id]; remaining -= served[c.id];
        rotation.active.set(c.id, ROTATION_MIN); rotation.lastStart.set(c.id, nowMin);
      }
    }
    for (const i of rotated) rotation.minutesDark.set(i, (rotation.minutesDark.get(i) ?? 0) + stepMin);
  }

  const shortfall = Math.max(0, remaining);
  return {
    demand_kw: demand, allocation_kw: allocationKw, need_kw: need, battery_kw: battKw,
    deferrable_kw: defRemoved, paused, cap_level_kw: capLevel, capped_kw: capped, caps,
    rotated, rotated_kw: rotKw, shortfall_kw: shortfall,
    grid_kw: demand - battKw - defRemoved - capped - rotKw,
  };
}

export function planSplit(targetKw, flex) {
  const total = Object.values(flex).reduce((a, b) => a + b, 0);
  const out = {};
  if (total <= 0) { for (const k in flex) out[k] = 0; return out; }
  const share = Math.min(1, targetKw / total);
  for (const k in flex) out[k] = Math.round(flex[k] * share * 10) / 10;
  return out;
}
