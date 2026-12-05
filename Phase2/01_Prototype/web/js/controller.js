// Edge controller + settlement + full-evening run. Port of controller.py, settlement.py and demo.py.

import * as sc from "./scenario.js";
import { Battery, dispatchStep, floorKw, newRotationState } from "./engine.js";
import { Ledger, canonical, sha256Hex, verify } from "./crypto.js";
import { LIFELINE_W, MAX_WINDOW_MIN, MeterFirmware } from "./firmware.js";

export const MAX_REDUCE_FRAC = 0.60;
export const MAX_REQUESTS_PER_DAY = 3;
export const CAP_RELAX_W = 150;
export const CHARGE_KW = 25.0;
export const CHARGE_WINDOW = [10 * 60, 15 * 60 + 30];
export const FLEX_CREDIT_PAISE_PER_KWH = 400;
export const PROMISED_ZERO_MIN_PER_MONTH = 120;
export const REFUND_PAISE_PER_HOUR = 1000;

export const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export class EdgeController {
  constructor({ dtId, ratingKw, connections, battery, discomPub, sakhiPub, edgeKey }) {
    Object.assign(this, { dtId, ratingKw, connections, battery, discomPub, sakhiPub, edgeKey });
    this.ledger = new Ledger(); this.meters = {}; this.armed = null; this.seenNonces = new Set();
    this.requestsToday = 0; this.seq = 0; this.capW = null; this.rotation = newRotationState();
    this.tallies = {}; this.trace = []; this.cloudOnline = true;
    for (const c of connections) {
      this.meters[c.id] = new MeterFirmware(c.id, Math.round(floorKw(c) * 1000), edgeKey.publicJwk(), c.medical);
      this.tallies[c.id] = { demand_wh: 0, served_wh: 0, zero_min: 0, capped_min: 0 };
    }
  }

  async checkRequest(req, sigs, nowMin) {
    const p = [];
    if (req.type !== "flex_request") p.push("not a flex request");
    if (req.dt !== this.dtId) p.push(`addressed to ${req.dt}, not ${this.dtId}`);
    if (!(await verify(this.discomPub, req, sigs.discom || ""))) p.push("key 1 (DISCOM) signature missing or invalid");
    if (!(await verify(this.sakhiPub, req, sigs.sakhi || ""))) p.push("key 2 (Energy Sakhi) signature missing or invalid");
    if ((req.floor_w ?? 0) < LIFELINE_W) p.push(`floor ${req.floor_w} W is below the ${LIFELINE_W} W lifeline`);
    if ((req.reduce_w ?? 0) > MAX_REDUCE_FRAC * this.ratingKw * 1000) p.push(`reduction above ${MAX_REDUCE_FRAC * 100}% of transformer rating`);
    const dur = (req.until_min ?? 0) - (req.from_min ?? 0);
    if (dur <= 0 || dur > MAX_WINDOW_MIN) p.push(`window must be 1-${MAX_WINDOW_MIN} minutes`);
    if ((req.until_min ?? 0) <= nowMin) p.push("window already over");
    if (this.seenNonces.has(req.nonce)) p.push("replayed request (nonce already used)");
    if (this.requestsToday >= MAX_REQUESTS_PER_DAY) p.push(`rate limit: ${MAX_REQUESTS_PER_DAY} requests per transformer per day`);
    return p;
  }

  async receive(req, sigs, nowMin) {
    const problems = await this.checkRequest(req, sigs, nowMin);
    if (problems.length) {
      const waiting = problems.length === 1 && problems[0].startsWith("key 2") && !("sakhi" in sigs);
      await this.ledger.append(hhmm(nowMin), waiting ? "awaiting_cosign" : "request_refused", { id: req.id ?? "?", reasons: problems });
      return problems;
    }
    this.seenNonces.add(req.nonce); this.requestsToday += 1; this.armed = { ...req };
    await this.ledger.append(hhmm(nowMin), "plan_armed", {
      id: req.id, reduce_w: req.reduce_w, from: hhmm(req.from_min), until: hhmm(req.until_min), floor_w: req.floor_w,
      sig_discom: sigs.discom.slice(0, 16), sig_sakhi: sigs.sakhi.slice(0, 16),
    });
    return [];
  }

  async send(nowMin, cmd) {
    this.seq += 1;
    cmd = { ...cmd, seq: this.seq, dt: this.dtId };
    const sig = await this.edgeKey.sign(cmd);
    // every real meter verifies the broadcast itself; the emulator checks it once and shares the result
    const valid = await verify(this.edgeKey.publicJwk(), cmd, sig);
    const results = {};
    for (const m of Object.values(this.meters)) {
      if (cmd.type === "rotation_turn" && !cmd.meters.includes(m.meterId)) continue;
      const [, r] = await m.receive(cmd, sig, nowMin, valid);
      results[r] = (results[r] || 0) + 1;
    }
    return { results, cmd, sig };
  }

  inEvent(t) { return this.armed !== null && this.armed.from_min <= t && t < this.armed.until_min; }

  async step(t, loads, deferrables, criticalKw, forecastKw) {
    const dtH = 1 / 60;
    const ev = this.inEvent(t);
    let res = null, charged = 0;
    if (ev) {
      const alloc = Math.max(0, forecastKw - this.armed.reduce_w / 1000);
      const remainingH = (this.armed.until_min - t) / 60;
      const avail = Math.max(0, this.battery.socKwh - this.battery.reserveKwh);
      const battLimit = avail * this.battery.eff / remainingH;
      res = dispatchStep({ connections: this.connections, loads, deferrables, criticalKw, allocationKw: alloc,
        battery: this.battery, dtH, rotation: this.rotation, stepMin: 1, nowMin: t, batteryLimitKw: battLimit });
      let newCap = res.cap_level_kw === null ? null : Math.round(res.cap_level_kw * 1000);
      if (newCap !== null && newCap < LIFELINE_W) newCap = LIFELINE_W;
      if (newCap !== null && this.capW !== null && this.capW < newCap && newCap < this.capW + CAP_RELAX_W) newCap = this.capW;
      if (newCap !== this.capW) {
        const out = await this.send(t, { type: "group_cap", cap_w: newCap, from_min: t, until_min: this.armed.until_min, event: this.armed.id });
        await this.ledger.append(hhmm(t), newCap ? "cap_set" : "cap_released", { cap_w: newCap, meters: out.results, need_w: Math.round(res.need_kw * 1000) });
        this.capW = newCap;
      }
      const newTurns = res.rotated.filter(i => this.rotation.lastStart.get(i) === t);
      if (newTurns.length) {
        const out = await this.send(t, { type: "rotation_turn", meters: newTurns, until_min: t + 15, event: this.armed.id });
        await this.ledger.append(hhmm(t), "rotation_turn", { meters: newTurns, results: out.results });
      }
    } else {
      if (this.armed !== null && t >= this.armed.until_min) {
        if (this.capW !== null) {
          const out = await this.send(t, { type: "group_cap", cap_w: null, from_min: t, until_min: t, event: this.armed.id });
          await this.ledger.append(hhmm(t), "cap_released", { cap_w: null, meters: out.results, need_w: 0 });
          this.capW = null;
        }
        await this.ledger.append(hhmm(t), "event_complete", { id: this.armed.id });
        this.armed = null;
      }
      if (CHARGE_WINDOW[0] <= t && t < CHARGE_WINDOW[1]) charged = this.battery.charge(CHARGE_KW, dtH);
    }

    let servedTotal = 0, cut = 0, zero = 0, capped = 0;
    const states = new Uint8Array(this.connections.length);   // 0 normal, 1 saving mode, 2 zero
    const served = new Float32Array(this.connections.length);
    this.connections.forEach((c, k) => {
      const load = loads[c.id];
      const s = this.meters[c.id].servedKw(load, t);
      served[k] = s;
      const tl = this.tallies[c.id];
      if (ev) {
        tl.demand_wh += load * 1000 * dtH; tl.served_wh += s * 1000 * dtH;
        if (load > 0 && s <= 0) { tl.zero_min += 1; zero += 1; states[k] = 2; }
        else if (s < load - 1e-9) { tl.capped_min += 1; capped += 1; cut += load - s; states[k] = 1; }
      }
      servedTotal += s;
    });
    const row = {
      t, event: ev, forecast_kw: forecastKw, homes_load_kw: Object.values(loads).reduce((a, b) => a + b, 0),
      served_kw: servedTotal, battery_kw: res ? res.battery_kw : -charged, deferrable_kw: res ? res.deferrable_kw : 0,
      capped_kw: cut, rotated_kw: res ? res.rotated_kw : 0, allocation_kw: res ? res.allocation_kw : null,
      cap_w: this.capW, soc_kwh: this.battery.socKwh, meters_zero: zero, meters_capped: capped,
      shortfall_kw: res ? res.shortfall_kw : 0,
    };
    this.trace.push(row);
    return { row, states, served };
  }
}

export function gini(values) {
  const v = [...values].sort((a, b) => a - b); const n = v.length; const s = v.reduce((a, b) => a + b, 0);
  if (!n || !s) return 0;
  let cum = 0; v.forEach((x, i) => { cum += (i + 1) * x; });
  return (2 * cum) / (n * s) - (n + 1) / n;
}

export async function settle(tallies, shiftedWh, monthZeroBefore = {}) {
  const receipts = [];
  for (const [mid, tl] of Object.entries(tallies)) {
    const share = tl.demand_wh <= 0 ? 1 : tl.served_wh / tl.demand_wh;
    const credit = Math.round((shiftedWh[mid] || 0) / 1000 * FLEX_CREDIT_PAISE_PER_KWH);
    const monthZero = (monthZeroBefore[mid] || 0) + tl.zero_min;
    const over = Math.max(0, monthZero - PROMISED_ZERO_MIN_PER_MONTH);
    receipts.push({ meter: mid, served_pct: Math.round(share * 100), zero_min: tl.zero_min, capped_min: tl.capped_min,
      flex_credit_paise: credit, refund_paise: Math.round(over / 60 * REFUND_PAISE_PER_HOUR) });
  }
  const homes = receipts.filter(r => r.meter.startsWith("H"));
  const pcts = homes.map(r => r.served_pct).sort((a, b) => a - b);
  const summary = {
    meters: receipts.length,
    meters_ever_zero: receipts.filter(r => r.zero_min > 0).length,
    zero_power_meter_minutes: receipts.reduce((a, r) => a + r.zero_min, 0),
    least_served_home_pct: pcts.length ? pcts[0] : 100,
    median_served_home_pct: pcts.length ? pcts[Math.floor(pcts.length / 2)] : 100,
    gini_served_share_x1000: Math.round(gini(homes.map(r => r.served_pct)) * 1000),
    flex_credits_paise: receipts.reduce((a, r) => a + r.flex_credit_paise, 0),
    refunds_paise: receipts.reduce((a, r) => a + r.refund_paise, 0),
    homes_earning_credits: homes.filter(r => r.flex_credit_paise > 0).length,
  };
  summary.receipts_sha256 = await sha256Hex(canonical(receipts));
  return { summary, receipts };
}

export function receiptSms(r, dtId, label) {
  const rupees = (r.flex_credit_paise + r.refund_paise) / 100;
  const lines = [`NeverDark ${dtId} | ${label}`];
  lines.push(r.zero_min === 0 ? "Your power never went off." : `Power was off for ${r.zero_min} min (rotation turn).`);
  if (r.capped_min) lines.push(`Saving mode for ${r.capped_min} min; you got ${r.served_pct}% of your usual power.`);
  if (rupees > 0) lines.push(`Rs ${rupees.toFixed(2)} credited to your meter.`);
  lines.push("Questions? Missed call 1800-XXX-XXXX");
  return lines.join(" ");
}

export function makeRequest(reduceKw, start, end, issued, n = 1, date = "2026-12-02") {
  const nonce = [...globalThis.crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, "0")).join("");
  return { type: "flex_request", id: `FR-${date.replaceAll("-", "")}-DT114-${n}`, dt: "DT-114", date,
    reduce_w: Math.round(reduceKw * 1000), from_min: start, until_min: end, floor_w: 250, allow_rotation: true,
    issued_at_min: issued, nonce };
}

// Full evening, like `python -m neverdark_edge.demo`. keys = {discom, sakhi, edge} KeyPairs.
export async function runEvening({ keys, reduceKw = 75, start = 18 * 60, end = 20 * 60, responsiveShare = 0.5,
                                   seed = 2026, withBattery = true, cloudLossAt = null, onProgress = null,
                                   request = null, sigs: givenSigs = null }) {
  const conns = sc.connections();
  const { minutes, loads } = sc.build(seed);
  const forecast = minutes.map((t, k) => {
    let s = 0; for (let i = 0; i < conns.length; i++) s += loads[i][k];
    return s + sc.deferrablesAt(t).reduce((a, d) => a + d.kw, 0) + sc.CRITICAL_KW;
  });
  const responsive = sc.responsiveHomes(seed, responsiveShare);
  const shiftedWh = sc.preShift(loads, minutes, responsive, [start, end]);
  const battery = withBattery ? new Battery({ socKwh: 40 }) : new Battery({ usableKwh: 0, socKwh: 0, maxKw: 0 });
  const ctl = new EdgeController({ dtId: "DT-114", ratingKw: 250, connections: conns, battery,
    discomPub: keys.discom.publicJwk(), sakhiPub: keys.sakhi.publicJwk(), edgeKey: keys.edge });
  const led = ctl.ledger;
  await led.append("13:30", "advisory_sent", { sms: conns.filter(c => c.kind === "home").length, text: "grid_weather_red_evening" });
  const req = request ?? makeRequest(reduceKw, start, end, start - 15);
  const sigs = { discom: givenSigs?.discom ?? await keys.discom.sign(req) };
  await led.append(hhmm(start - 15), "request_received", { id: req.id, reduce_w: req.reduce_w, keys: 1 });
  const refused = await ctl.receive(req, sigs, start - 15);
  sigs.sakhi = givenSigs?.sakhi ?? await keys.sakhi.sign(req);
  const accepted = await ctl.receive(req, sigs, start - 10);

  const states = [], served = [];
  for (let k = 0; k < minutes.length; k++) {
    const t = minutes[k];
    if (cloudLossAt !== null && t === cloudLossAt) {
      ctl.cloudOnline = false;
      await led.append(hhmm(t), "cloud_link_lost", { armed_plan_continues: true });
    }
    const rowLoads = {}; conns.forEach((c, i) => { rowLoads[c.id] = loads[i][k]; });
    const out = await ctl.step(t, rowLoads, sc.deferrablesAt(t), sc.CRITICAL_KW, forecast[k]);
    states.push(out.states); served.push(out.served);
    if (onProgress && k % 60 === 0) onProgress(k / minutes.length);
  }
  const shifted = {}; conns.forEach((c, i) => { shifted[c.id] = shiftedWh[i]; });
  const st = await settle(ctl.tallies, shifted);
  await led.append(hhmm(end + 5), "settlement", { ...st.summary });
  const chain = await Ledger.verifyChain(led.entries);

  const evRows = ctl.trace.filter(r => r.event);
  const n = conns.length, win = end - start;
  const r1 = x => Math.round(x * 10) / 10;
  const avg = key => r1(evRows.reduce((a, r) => a + r[key], 0) / evRows.length);
  const sum60 = key => r1(evRows.reduce((a, r) => a + r[key], 0) / 60);
  const totalShift = shiftedWh.reduce((a, b) => a + b, 0);
  const summary = {
    transformer: "DT-114", connections: n, deficit_kw: reduceKw, window: `${hhmm(start)}-${hhmm(end)}`,
    baseline_feeder_trip: { meters_dark: n, zero_power_connection_hours: n * win / 60 },
    neverdark: {
      zero_power_connection_hours: Math.round(evRows.reduce((a, r) => a + r.meters_zero, 0) / 60 * 100) / 100,
      max_meters_zero_at_once: Math.max(...evRows.map(r => r.meters_zero)),
      max_meters_capped_at_once: Math.max(...evRows.map(r => r.meters_capped)),
      lowest_cap_w: evRows.some(r => r.cap_w) ? Math.min(...evRows.filter(r => r.cap_w).map(r => r.cap_w)) : null,
      energy_from_battery_kwh: sum60("battery_kw"), energy_from_deferrable_kwh: sum60("deferrable_kw"),
      energy_from_caps_kwh: sum60("capped_kw"), energy_from_rotation_kwh: sum60("rotated_kw"),
      energy_preshifted_kwh: r1(totalShift / 1000),
      avg_kw: { preshift: r1(totalShift / 1000 / (win / 60)), battery: avg("battery_kw"), deferrable: avg("deferrable_kw"), caps: avg("capped_kw") },
      max_shortfall_kw: Math.round(Math.max(...evRows.map(r => r.shortfall_kw)) * 1000) / 1000,
      battery_soc_end_kwh: r1(evRows[evRows.length - 1].soc_kwh),
    },
    settlement: st.summary,
    ledger: { entries: led.entries.length, chain_valid: chain.ok, head: led.head },
    key_2_missing_refused_with: refused,
  };
  return { summary, ctl, conns, minutes, forecast, loads, states, served, receipts: st.receipts, shiftedWh, responsive, req, sigs, accepted };
}
