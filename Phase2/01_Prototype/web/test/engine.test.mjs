// Cross-checks the browser engine against the Python reference (vectors/vectors.json).
// Run: node --test Phase2/01_Prototype/web/test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { Battery, dispatchStep, newRotationState } from "../js/engine.js";
import { KeyPair, Ledger, canonical, verify } from "../js/crypto.js";
import * as sc from "../js/scenario.js";
import { runEvening, EdgeController, makeRequest } from "../js/controller.js";
import { MeterFirmware } from "../js/firmware.js";

const here = dirname(fileURLToPath(import.meta.url));
const V = JSON.parse(readFileSync(join(here, "../../vectors/vectors.json"), "utf8"));
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test("dispatch matches Python on every vector", () => {
  for (const [n, c] of V.dispatch.entries()) {
    const b = new Battery({ maxKw: c.battery.max_kw, usableKwh: c.battery.usable_kwh, socKwh: c.battery.soc_kwh });
    const r = dispatchStep({ connections: c.connections, loads: c.loads, deferrables: c.deferrables,
      criticalKw: c.critical_kw, allocationKw: c.allocation_kw, battery: b, dtH: c.dt_h,
      rotation: newRotationState(), nowMin: 1080, batteryLimitKw: c.battery_limit_kw });
    const e = c.expected;
    for (const k of ["need_kw", "battery_kw", "deferrable_kw", "capped_kw", "rotated_kw", "shortfall_kw", "grid_kw"])
      assert.ok(close(r[k], e[k], 1e-5), `case ${n} ${k}: js ${r[k]} vs py ${e[k]}`);
    assert.deepEqual(r.paused, e.paused, `case ${n} paused`);
    assert.deepEqual(r.rotated, e.rotated, `case ${n} rotated`);
    assert.equal(r.cap_level_kw === null, e.cap_level_kw === null, `case ${n} cap null`);
    if (e.cap_level_kw !== null) assert.ok(close(r.cap_level_kw, e.cap_level_kw, 1e-5), `case ${n} cap level`);
    assert.deepEqual(Object.keys(r.caps).sort(), Object.keys(e.caps).sort(), `case ${n} capped meters`);
    assert.ok(close(b.socKwh, e.soc_after, 1e-5), `case ${n} soc`);
  }
});

test("canonical JSON is byte-identical to Python", () => {
  assert.equal(canonical(V.canonical.payload), V.canonical.text);
  assert.throws(() => canonical({ x: 0.5 }));
});

test("Python signatures verify in JavaScript, tampering does not", async () => {
  for (const s of V.signatures) assert.equal(await verify(s.jwk, s.payload, s.sig), s.valid);
});

test("Python hash chain verifies in JavaScript and detects edits", async () => {
  assert.deepEqual(await Ledger.verifyChain(V.ledger.entries), { ok: true, bad: null });
  const bad = structuredClone(V.ledger.entries); bad[1].data.cap_w = 250;
  assert.deepEqual(await Ledger.verifyChain(bad), { ok: false, bad: 1 });
});

test("scenario generator is identical to Python", () => {
  const { minutes, loads } = sc.build(2026);
  V.scenario.first_home.forEach((v, i) => assert.ok(close(loads[0][i], v, 1e-12)));
  V.scenario.first_shop.forEach((v, i) => assert.ok(close(loads[250][300 + i], v, 1e-12)));
  const k = minutes.indexOf(1200);
  assert.ok(close(loads.reduce((a, r) => a + r[k], 0), V.scenario.total_at_2000, 1e-9));
  assert.equal(sc.responsiveHomes(2026, 0.5).filter(Boolean).length, V.scenario.responsive_count_50pct);
});

test("full 75 kW evening matches the Python edge controller", async () => {
  const keys = { discom: await KeyPair.generate("d"), sakhi: await KeyPair.generate("s"), edge: await KeyPair.generate("e") };
  const { summary } = await runEvening({ keys, reduceKw: 75 });
  const py = V.evening_75kw;
  assert.equal(summary.neverdark.zero_power_connection_hours, py.neverdark.zero_power_connection_hours);
  assert.equal(summary.neverdark.lowest_cap_w, py.neverdark.lowest_cap_w);
  assert.equal(summary.neverdark.max_meters_capped_at_once, py.neverdark.max_meters_capped_at_once);
  for (const k of Object.keys(py.neverdark.avg_kw)) assert.ok(close(summary.neverdark.avg_kw[k], py.neverdark.avg_kw[k], 0.11), k);
  assert.equal(summary.settlement.least_served_home_pct, py.settlement.least_served_home_pct);
  assert.equal(summary.settlement.flex_credits_paise, py.settlement.flex_credits_paise);
  assert.equal(summary.settlement.receipts_sha256, py.settlement.receipts_sha256);
  assert.equal(summary.ledger.chain_valid, true);
  assert.equal(summary.ledger.entries, py.ledger.entries);
});

test("security: single key, rogue key, below-lifeline and replay are all refused", async () => {
  const discom = await KeyPair.generate("d"), sakhi = await KeyPair.generate("s"), edge = await KeyPair.generate("e"), rogue = await KeyPair.generate("r");
  const ctl = new EdgeController({ dtId: "DT-114", ratingKw: 250, connections: sc.connections(), battery: new Battery(),
    discomPub: discom.publicJwk(), sakhiPub: sakhi.publicJwk(), edgeKey: edge });
  const req = makeRequest(60, 1080, 1200, 1065);
  assert.ok((await ctl.receive(req, { discom: await discom.sign(req) }, 1065)).length);
  assert.ok((await ctl.receive(req, { discom: await discom.sign(req), sakhi: await rogue.sign(req) }, 1065)).length);
  assert.deepEqual(await ctl.receive(req, { discom: await discom.sign(req), sakhi: await sakhi.sign(req) }, 1065), []);
  assert.ok((await ctl.receive(req, { discom: await discom.sign(req), sakhi: await sakhi.sign(req) }, 1066)).some(p => p.includes("replay")));
  const m = new MeterFirmware("H001", 250, edge.publicJwk());
  const zero = { type: "group_cap", dt: "DT-114", seq: 1, cap_w: 0, from_min: 1080, until_min: 1200, event: "x" };
  assert.deepEqual(await m.receive(zero, await edge.sign(zero), 1080), [false, "REJECTED_BELOW_LIFELINE"]);
  const forged = { ...zero, seq: 2, cap_w: 800 };
  assert.deepEqual(await m.receive(forged, await rogue.sign(forged), 1080), [false, "REJECTED_SIGNATURE"]);
});
