// Synthetic evening for DT-114. Mirrors edge/neverdark_edge/scenario.py line for line,
// so the browser and the Python edge controller run on identical loads.

export const N_HOMES = 250;
export const N_SHOPS = 30;
export const CRITICAL_KW = 6.0;
export const START_MIN = 13 * 60;
export const END_MIN = 23 * 60;
export const MEDICAL_HOMES = [17, 58, 103, 166, 211];
export const EV_BAY_KW = 9.0;
export const PUMPS_KW = 6.0;

export class Mulberry32 {
  constructor(seed) { this.a = seed >>> 0; }
  next() {
    this.a = (this.a + 0x6D2B79F5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ ((t + Math.imul(t ^ (t >>> 7), t | 61)) >>> 0)) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  normal() {
    const u = Math.max(this.next(), 1e-12);
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

export function gauss(h, mu, sd) { const z = (h - mu) / sd; return Math.exp(-0.5 * z * z); }

const pad = (n, w) => String(n).padStart(w, "0");

export function connections() {
  const cs = [];
  for (let i = 0; i < N_HOMES; i++) cs.push({ id: `H${pad(i + 1, 3)}`, kind: "home", medical: MEDICAL_HOMES.includes(i) });
  for (let j = 0; j < N_SHOPS; j++) cs.push({ id: `S${pad(j + 1, 2)}`, kind: "shop", medical: false });
  return cs;
}

export function build(seed = 2026, season = 1.0) {
  const rng = new Mulberry32(seed);
  let scale = [];
  for (let i = 0; i < N_HOMES; i++) scale.push(Math.exp(0.40 * rng.normal()));
  let m = scale.reduce((a, b) => a + b, 0) / N_HOMES;
  scale = scale.map(s => s / m);
  let sscale = [];
  for (let j = 0; j < N_SHOPS; j++) sscale.push(Math.exp(0.35 * rng.normal()));
  m = sscale.reduce((a, b) => a + b, 0) / N_SHOPS;
  sscale = sscale.map(s => s / m);

  const minutes = [];
  for (let t = START_MIN; t < END_MIN; t++) minutes.push(t);
  const loads = [];
  for (let i = 0; i < N_HOMES; i++) {
    const row = new Array(minutes.length);
    let noise = 1.0;
    minutes.forEach((t, k) => {
      const h = t / 60;
      const shape = 0.15 + 0.22 * gauss(h, 7.0, 1.2) + 0.42 * gauss(h, 20.0, 1.6);
      if (t % 15 === 0) noise = Math.min(1.6, Math.max(0.5, 1 + 0.15 * rng.normal()));
      row[k] = shape * season * scale[i] * noise;
    });
    loads.push(row);
  }
  for (let j = 0; j < N_SHOPS; j++) {
    const row = new Array(minutes.length);
    let noise = 1.0;
    minutes.forEach((t, k) => {
      const h = t / 60;
      const shape = ((9 <= h && h < 22) ? 0.35 : 0.0) + 1.1 * gauss(h, 19.5, 1.5);
      if (t % 15 === 0) noise = Math.min(1.6, Math.max(0.5, 1 + 0.12 * rng.normal()));
      row[k] = shape * season * sscale[j] * noise;
    });
    loads.push(row);
  }
  return { minutes, loads };
}

export function deferrablesAt(t) {
  const h = t / 60, out = [];
  if (16 <= h && h < 22) out.push({ id: "EV-BAY", kw: EV_BAY_KW });
  if (17 <= h && h < 21) out.push({ id: "PUMPS", kw: PUMPS_KW });
  return out;
}

export function preShift(loads, minutes, responsive, win, frac = 0.30) {
  const shiftedWh = new Array(loads.length).fill(0);
  const solar = [];
  minutes.forEach((t, k) => { if (13 * 60 + 30 <= t && t < 16 * 60) solar.push(k); });
  responsive.forEach((ok, i) => {
    if (!ok) return;
    let moved = 0;
    minutes.forEach((t, k) => {
      if (win[0] <= t && t < win[1]) {
        const d = loads[i][k] * frac;
        loads[i][k] = loads[i][k] - d;
        moved += d / 60;
      }
    });
    const add = moved * 60 / solar.length;
    for (const k of solar) loads[i][k] = loads[i][k] + add;
    shiftedWh[i] = moved * 1000;
  });
  return shiftedWh;
}

export function responsiveHomes(seed, share) {
  const rng = new Mulberry32((seed ^ 0x5EED) >>> 0);
  const out = [];
  for (let i = 0; i < N_HOMES; i++) out.push(rng.next() < share);
  for (let j = 0; j < N_SHOPS; j++) out.push(false);
  return out;
}
