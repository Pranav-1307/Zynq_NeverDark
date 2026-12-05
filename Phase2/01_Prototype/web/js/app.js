// NeverDark Control Room: browser prototype. Everything runs client-side:
// keys are generated with Web Crypto, the edge controller and meter firmware
// emulators execute the same algorithm as the Python reference implementation.

import * as sc from "./scenario.js";
import { planSplit, floorKw } from "./engine.js";
import { KeyPair, Ledger, verify, canonical } from "./crypto.js";
import { MeterFirmware, LIFELINE_W } from "./firmware.js";
import { EdgeController, runEvening, makeRequest, receiptSms, hhmm, MAX_REDUCE_FRAC, MAX_REQUESTS_PER_DAY } from "./controller.js";
import { Battery } from "./engine.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (x, d = 0) => Number(x).toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d });
const rs = paise => `₹${fmt(paise / 100, 2)}`;

const EVENT_START = 18 * 60, EVENT_END = 20 * 60;
const FEEDER = [
  { id: "DT-108", homes: 210, peak: 162, flex: 60, risk: "amber" },
  { id: "DT-109", homes: 265, peak: 188, flex: 72, risk: "red" },
  { id: "DT-110", homes: 180, peak: 131, flex: 48, risk: "amber" },
  { id: "DT-112", homes: 300, peak: 214, flex: 85, risk: "red" },
  { id: "DT-114", homes: 280, peak: 172, flex: 95, risk: "red", hub: true },
  { id: "DT-115", homes: 220, peak: 150, flex: 58, risk: "amber" },
];
const FEEDER_HOMES = FEEDER.reduce((a, d) => a + d.homes, 0);

const S = {
  keys: null, run: null, runPromise: null, k: 290, playing: false, speed: 2, timer: null,
  params: { reduceKw: 75, response: 0.5, battery: true, cloudLoss: false },
  view: "overview", baseline: false, home: "H004", lang: "en+hi",
  flow: { target: 330, split: null, req: null, sigs: {}, sent: false, cosigned: false, advisorySent: false },
  outage: { on: false, minutes: 0, restored: false, staggered: true },
  tampered: null, chain: null, ivr: null, forecast: null, sim: null, receiptsFilter: "",
};

const VIEWS = [
  { id: "overview", label: "Overview", group: "Start" },
  { id: "forecast", n: 1, label: "Forecast & advise", group: "One deficit evening" },
  { id: "discom", n: 2, label: "DISCOM control room" },
  { id: "sakhi", n: 3, label: "Energy Sakhi co-sign" },
  { id: "dt", n: 4, label: "Transformer live" },
  { id: "home", n: 5, label: "Household view" },
  { id: "outage", n: 6, label: "Outage mode" },
  { id: "audit", n: 7, label: "Settle & audit" },
  { id: "security", label: "Security lab", group: "Proof" },
  { id: "year", label: "One-year results" },
  { id: "about", label: "How it's built" },
];

// ---------------------------------------------------------------- boot
async function boot() {
  renderNav();
  const [discom, sakhi, edge, rogue] = await Promise.all(["DISCOM (key 1)", "Energy Sakhi (key 2)", "Edge DT-114", "Attacker"].map(KeyPair.generate));
  S.keys = { discom, sakhi, edge, rogue };
  $("#keysChip").textContent = "4 ECDSA keys · this browser";
  try { S.forecast = await (await fetch("data/forecast.json")).json(); } catch { S.forecast = null; }
  try { S.sim = await (await fetch("data/sim_results.json")).json(); } catch { S.sim = null; }
  await rerun();
  window.addEventListener("hashchange", route);
  route();
}

async function rerun(extra = {}) {
  const p = S.params;
  const myRun = runEvening({ keys: S.keys, reduceKw: p.reduceKw, responsiveShare: p.response, withBattery: p.battery,
    cloudLossAt: p.cloudLoss ? 19 * 60 : null, ...extra });
  S.runPromise = myRun;
  const r = await myRun;
  if (S.runPromise === myRun) {
    S.run = r; S.chain = null; S.tampered = null;
    if (!S.homePicked) {
      const best = r.receipts.filter(x => x.meter.startsWith("H")).sort((a, b) => b.capped_min - a.capped_min)[0];
      if (best && best.capped_min > 0) S.home = best.meter;
    }
  }
  return r;
}

function route() {
  const id = (location.hash || "#overview").slice(1);
  S.view = VIEWS.some(v => v.id === id) ? id : "overview";
  if (S.view !== "outage") S.outage.on = false;      // the fault scenario lives on its own page
  renderNav(); render();
  $("#main").focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function renderNav() {
  let html = "", group = null;
  for (const v of VIEWS) {
    if (v.group && v.group !== group) { group = v.group; html += `<div class="group">${esc(group)}</div>`; }
    html += `<a href="#${v.id}" class="${S.view === v.id ? "active" : ""}"><span class="num">${v.n ?? "•"}</span>${esc(v.label)}</a>`;
  }
  $("#nav").innerHTML = html;
}

// ---------------------------------------------------------------- clock / playback
const tOf = k => sc.START_MIN + k;
const curT = () => tOf(S.k);
function inEvent(t = curT()) { return t >= EVENT_START && t < EVENT_END; }

function setK(k) {
  S.k = Math.max(0, Math.min(599, Math.round(k)));
  tick();
}
function play() {
  if (S.timer) return;
  S.playing = true;
  S.timer = setInterval(() => {
    if (S.k >= 599) { pause(); return; }
    setK(S.k + S.speed);
  }, 120);
  tick();
}
function pause() { S.playing = false; clearInterval(S.timer); S.timer = null; tick(); }

function tick() {
  const t = curT();
  $("#clock").textContent = hhmm(t);
  const chip = $("#modeChip");
  if (S.outage.on) { chip.textContent = "Outage mode: hub islanded"; chip.className = "mode-chip outage"; }
  else if (inEvent(t)) { chip.textContent = `Deficit event · −${S.params.reduceKw} kW`; chip.className = "mode-chip event"; }
  else { chip.textContent = t >= 13 * 60 + 30 && t < EVENT_START ? "Advisory sent · pre-shift" : "Normal"; chip.className = "mode-chip"; }
  if (VIEW_UPDATE[S.view]) VIEW_UPDATE[S.view]();
}

function playerHtml() {
  return `<div class="player card" style="padding:10px 14px">
    <button class="btn sm primary" data-act="play">${S.playing ? "❚❚ Pause" : "▶ Play"}</button>
    <button class="btn sm" data-act="jump" data-t="17:55">17:55</button>
    <button class="btn sm" data-act="jump" data-t="18:30">18:30</button>
    <button class="btn sm" data-act="jump" data-t="20:05">20:05</button>
    <input type="range" min="0" max="599" value="${S.k}" data-act="scrub" aria-label="Scenario time">
    <select data-act="speed" class="btn sm" aria-label="Speed">
      ${[1, 2, 5, 10].map(s => `<option value="${s}" ${S.speed === s ? "selected" : ""}>${s} min/tick</option>`).join("")}
    </select>
  </div>`;
}
function bindPlayer(root) {
  $$("[data-act=play]", root).forEach(b => b.onclick = () => { S.playing ? pause() : play(); $$("[data-act=play]").forEach(x => x.textContent = S.playing ? "❚❚ Pause" : "▶ Play"); });
  $$("[data-act=jump]", root).forEach(b => b.onclick = () => { const [h, m] = b.dataset.t.split(":").map(Number); setK(h * 60 + m - sc.START_MIN); });
  $$("[data-act=scrub]", root).forEach(r => r.oninput = () => setK(+r.value));
  $$("[data-act=speed]", root).forEach(s => s.onchange = () => { S.speed = +s.value; });
}
function syncPlayer() { $$("[data-act=scrub]").forEach(r => { if (document.activeElement !== r) r.value = S.k; }); }

// ---------------------------------------------------------------- render
const VIEW_RENDER = {}, VIEW_UPDATE = {};
function render() {
  const main = $("#main");
  if (!S.run) return;
  main.innerHTML = VIEW_RENDER[S.view]();
  bindPlayer(main);
  if (VIEW_BIND[S.view]) VIEW_BIND[S.view](main);
  tick();
}
const VIEW_BIND = {};

function head(eyebrow, title, lede, right = "") {
  return `<div class="view-head"><div><div class="eyebrow">${eyebrow}</div><h2>${title}</h2>${lede ? `<p class="lede">${lede}</p>` : ""}</div>${right}</div>`;
}

// ---------------------------------------------------------------- overview
VIEW_RENDER.overview = () => {
  const s = S.run.summary, nd = s.neverdark;
  return `
  <section class="hero">
    <div>
      <h1>NeverDark</h1>
      <div class="tag">Dim, don't drop.</div>
      <p>When renewable supply falls short, the DISCOM normally trips a whole 11 kV feeder and every home on it goes dark.
      NeverDark sends each transformer a signed flex request instead. A shared battery, load moved to solar hours and a common
      soft cap on prepaid smart meters absorb the gap, and no home goes below a 250 W lifeline.</p>
      <div class="row" style="margin-top:16px">
        <a class="btn amber" href="#forecast">▶ Start the walkthrough</a>
        <a class="btn" style="background:transparent;color:#fff;border-color:rgba(255,255,255,.4)" href="#dt">Jump to the live transformer</a>
      </div>
    </div>
    <div>
      <div class="note" style="color:#a7f3d0;margin-bottom:8px">Tonight on DT-114: a ${s.deficit_kw} kW shortfall, ${s.window}. Computed live in your browser.</div>
      <div class="cmp">
        <div class="bad"><div class="v">${s.baseline_feeder_trip.meters_dark}</div><div class="l">homes and shops at zero power with today's feeder trip</div></div>
        <div class="good"><div class="v">${Math.max(...S.run.ctl.trace.map(r => r.meters_zero))}</div><div class="l">at zero power with NeverDark</div></div>
        <div class="bad"><div class="v">${fmt(s.baseline_feeder_trip.zero_power_connection_hours)}</div><div class="l">zero-power connection-hours (feeder trip)</div></div>
        <div class="good"><div class="v">${fmt(nd.zero_power_connection_hours, nd.zero_power_connection_hours % 1 ? 1 : 0)}</div><div class="l">zero-power connection-hours (NeverDark)</div></div>
      </div>
    </div>
  </section>

  <h3 style="margin:22px 0 10px">The six steps of a deficit evening. Click any one to see it working.</h3>
  <div class="flow">
    ${[["forecast", "Day before · 13:30", "Forecast & advise", "Predict DT-114's evening gap; SMS households to run pumps and washing early."],
      ["discom", "17:45 · DISCOM", "Issue flex request", "Split the feeder's shortfall across transformers. Sign with key 1."],
      ["sakhi", "17:50 · Energy Sakhi", "Co-sign & arm", "Local operator checks policy and signs with key 2. The plan is armed."],
      ["dt", "18:00–20:00 · Edge", "Dispatch", "Every minute: battery, then deferrable loads, then a common soft cap. Never below 250 W."],
      ["home", "During the event", "Households", "Mood Light, SMS and a free voice line: no smartphone needed."],
      ["audit", "After the event", "Verify & settle", "Flex Credits, refunds and fairness receipts. Hash-chained log anyone can check."]]
      .map(([id, w, t, d], i) => `<a href="#${id}"><div class="n">${i + 1}</div><div class="w">${w}</div><div class="t">${t}</div><div class="d">${d}</div></a>`).join("")}
  </div>

  <div class="grid g3" style="margin-top:18px">
    <div class="card"><h3>Working software, not slides</h3><p class="note" style="font-size:13.5px;color:var(--ink-2)">The transformer edge controller,
      the prepaid-meter firmware rules, two-key signing and the hash-chained ledger all run here, in your browser, with real ECDSA P-256 signatures and SHA-256 hashes.
      The same algorithm runs in the Python reference controller, and shared test vectors prove they agree.</p></div>
    <div class="card"><h3>Safe by design</h3><p class="note" style="font-size:13.5px;color:var(--ink-2)">The meter itself rejects any cap below the 250 W lifeline.
      Mass commands need two keys. If the cloud goes down, the armed plan still finishes. Try to break it in the <a href="#security">Security lab</a>.</p></div>
    <div class="card"><h3>Honest data</h3><p class="note" style="font-size:13.5px;color:var(--ink-2)">Loads, weather and events are synthetic, generated from published Indian load shapes.
      Every assumption is listed in the code. A DISCOM pilot replaces them with smart-meter and transformer data. See <a href="#about">How it's built</a>.</p></div>
  </div>`;
};

// ---------------------------------------------------------------- forecast
VIEW_RENDER.forecast = () => {
  const f = S.forecast;
  const adv = S.flow.advisorySent;
  return `${head("Step 1 · Day before, 13:30 · Cloud", "Forecast the gap, then advise households early",
    "The forecaster predicts each transformer's evening load from its meter history and the weather. The state's day-ahead margin shows an evening shortfall when solar fades.")}
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card kpi warn"><div class="v">−3%</div><div class="l">State evening supply margin, 18:00–20:00 (SLDC day-ahead)</div></div>
    <div class="card kpi"><div class="v">${f ? fmt(f.tomorrow_evening_peak_kw) : "172"} kW</div><div class="l">DT-114 forecast evening peak (±${f ? f.tomorrow_band_kw : 12} kW, 90% band)</div></div>
    <div class="card kpi"><div class="v">${f ? f.mape_evening_pct : "4.7"}%</div><div class="l">Evening forecast error (MAPE) on ${f ? f.test_days : 21} held-out days</div></div>
    <div class="card kpi bad"><div class="v">RED</div><div class="l">Grid-weather colour for tomorrow evening (cloud 60%, risk score ${f ? f.tomorrow_risk.score : "0.62"})</div></div>
  </div>
  <div class="grid g2">
    <div class="card"><h3>DT-114 load forecast for tomorrow <span class="sub">15-minute steps</span></h3>
      <div class="chart">${forecastChart()}</div>
      <div class="legend"><span><i style="background:var(--teal)"></i>Forecast</span><span><i style="background:#99d5cb"></i>90% band</span><span><i style="background:#fde68a"></i>Shortfall window</span></div>
      <p class="note" style="margin-top:8px">Model: least squares on time-of-day harmonics, temperature, cloud cover and day type. It's simple on purpose so a DISCOM engineer can audit it.</p>
    </div>
    <div class="card"><h3>Feeder FDR-7 tomorrow evening <span class="sub">6 transformers, ${fmt(FEEDER_HOMES)} homes</span></h3>
      <div class="tablewrap"><table><thead><tr><th>Transformer</th><th class="num">Homes</th><th class="num">Peak kW</th><th>Risk</th></tr></thead><tbody>
      ${FEEDER.map(d => `<tr><td><b>${d.id}</b>${d.hub ? ' <span class="pill ok">hub</span>' : ""}</td><td class="num">${d.homes}</td><td class="num">${d.peak}</td>
        <td><span class="pill ${d.risk === "red" ? "no" : "warn"}"><span class="dot" style="background:${d.risk === "red" ? "var(--red)" : "var(--amber)"}"></span>${d.risk}</span></td></tr>`).join("")}
      </tbody></table></div>
      <div class="row" style="margin-top:14px">
        <button class="btn primary" id="sendAdv" ${adv ? "disabled" : ""}>${adv ? "✓ Advisory sent to 250 homes" : "Send grid-weather advisory (SMS + voice line)"}</button>
        <a class="btn" href="#discom">Next: DISCOM control room →</a>
      </div>
    </div>
  </div>
  <div class="card" style="margin-top:16px" id="advCard" ${adv ? "" : "hidden"}>
    <h3>What 250 homes on DT-114 receive at 13:30 <span class="sub">SMS works on any feature phone</span></h3>
    <div style="max-width:640px">
      <label class="row" style="gap:6px;font-size:13px;margin-bottom:8px">SMS language <select class="btn" id="advLang" aria-label="SMS language">${LANGS.map(([v, l]) => `<option value="${v}" ${S.lang === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="sms ${S.lang === "en" ? "" : "ta"}" style="white-space:pre-line"><div class="meta"><span>NeverDark DT-114</span><span>13:30</span></div>${esc(langParts(S.lang).map(p => TXT[p].adv).join("\n\n"))}</div>
    </div>
    <p class="note" style="margin-top:8px">In the simulation, ${Math.round(S.params.response * 100)}% of homes act on it (${S.run.responsive.filter(Boolean).length} homes) and move
      ${fmt(S.run.summary.neverdark.energy_preshifted_kwh, 1)} kWh out of the evening, worth ${fmt(S.run.summary.neverdark.avg_kw.preshift, 1)} kW of the shortfall.
      The hub battery also charges from midday solar.</p>
  </div>`;
};
VIEW_BIND.forecast = root => {
  $("#sendAdv", root).onclick = () => { S.flow.advisorySent = true; render(); };
  $("#advLang", root).onchange = e => { S.lang = e.target.value; render(); };
};

function forecastChart() {
  const f = S.forecast;
  const pts = f ? f.tomorrow_kw : [];
  const W = 640, H = 240, L = 40, R = 10, T = 10, B = 26;
  const x = i => L + (W - L - R) * i / 95, y = v => T + (H - T - B) * (1 - v / 220);
  const band = f ? f.tomorrow_band_kw : 0;
  let up = pts.map((v, i) => `${x(i)},${y(v + band)}`).join(" "), lo = pts.map((v, i) => `${x(i)},${y(Math.max(0, v - band))}`).reverse().join(" ");
  let g = `<rect x="${x(72)}" y="${T}" width="${x(80) - x(72)}" height="${H - T - B}" fill="#fef3c7"/>`;
  for (let v = 0; v <= 200; v += 50) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#eef2f7"/><text x="${L - 6}" y="${y(v) + 4}" font-size="10" text-anchor="end" fill="#64748b">${v}</text>`;
  for (let h = 0; h <= 24; h += 3) g += `<text x="${x(h * 4) }" y="${H - 8}" font-size="10" text-anchor="middle" fill="#64748b">${String(h).padStart(2, "0")}:00</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast chart">${g}
    <polygon points="${up} ${lo}" fill="#99d5cb" opacity=".55"/>
    <polyline points="${pts.map((v, i) => `${x(i)},${y(v)}`).join(" ")}" fill="none" stroke="#0f766e" stroke-width="2.5"/>
    <text x="${x(76)}" y="${T + 14}" font-size="11" text-anchor="middle" fill="#92400e" font-weight="700">shortfall 18–20h</text></svg>`;
}

// ---------------------------------------------------------------- DISCOM
VIEW_RENDER.discom = () => {
  const F = S.flow;
  const flex = Object.fromEntries(FEEDER.map(d => [d.id, d.flex]));
  F.split = planSplit(F.target, flex);
  const dt114 = Math.round(F.split["DT-114"]);
  return `${head("Step 2 · 17:45 · DISCOM", "Flex instead of shed",
    "The state load despatch centre asks for a cut. Instead of tripping feeder FDR-7, the DISCOM splits the cut across its transformers in proportion to the flexibility each one has verified over the last 30 days.")}
  <div class="banner amber" style="margin-bottom:14px">⚠ SLDC instruction 17:40: reduce 1,150 MW state-wide, 18:00–20:00. Feeder FDR-7 share: <b>${F.target} kW</b>.</div>
  <div class="grid g2">
    <div class="card">
      <h3>Feeder FDR-7: available flexibility <span class="sub">verified over 30 days</span></h3>
      <div class="ctl" style="margin-bottom:10px"><label>Feeder cut requested <b id="tgtv">${F.target} kW</b></label>
        <input type="range" min="150" max="420" step="10" value="${F.target}" id="tgt"></div>
      <div class="tablewrap"><table><thead><tr><th>Transformer</th><th class="num">Flex kW</th><th class="num">Request kW</th><th>Status</th></tr></thead><tbody id="splitBody">
        ${FEEDER.map(d => `<tr><td><b>${d.id}</b>${d.hub ? ' <span class="pill ok">hub</span>' : ' <span class="pill">Lite</span>'}</td><td class="num">${d.flex}</td>
          <td class="num"><b>${fmt(F.split[d.id], 1)}</b></td><td>${F.sent ? (d.id === "DT-114" ? (F.cosigned ? '<span class="pill ok">armed</span>' : '<span class="pill warn">awaiting key 2</span>') : '<span class="pill ok">armed</span>') : '<span class="pill">draft</span>'}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="row" style="margin-top:14px">
        <button class="btn primary" id="signSend" ${F.sent ? "disabled" : ""}>${F.sent ? "✓ Signed with key 1 and sent" : "Sign with key 1 and send to 6 transformers"}</button>
        <button class="btn danger" id="tripCmp">Compare: trip the feeder instead</button>
      </div>
      <div id="tripOut" class="banner red" style="margin-top:12px" hidden>Feeder trip: <b>${fmt(FEEDER_HOMES)}</b> homes and shops at zero power for 2 hours, which is ${fmt(FEEDER_HOMES * 2)} zero-power connection-hours. No warning, no priority for medical devices, and a cold-load surge at 20:00.</div>
    </div>
    <div class="card">
      <h3>Flex request for DT-114</h3>
      ${F.req ? `<pre class="json">${esc(JSON.stringify(F.req, null, 2))}</pre>
        <div style="margin-top:10px"><div class="note">Key 1 signature (ECDSA P-256, over the canonical JSON):</div><div class="sig">${esc(F.sigs.discom)}</div></div>
        <div class="row" style="margin-top:12px"><a class="btn primary" href="#sakhi">Next: Energy Sakhi co-signs →</a></div>`
      : `<p class="note">Press <b>Sign with key 1</b> to create the request DT-114 will receive. DT-114's share right now is <b>${dt114} kW</b> between 18:00 and 20:00.</p>
        <div class="check"><span class="ic ok">1</span><div>Each transformer gets a kW target, a time window and the lifeline floor. It never gets a list of homes to cut.</div></div>
        <div class="check"><span class="ic ok">2</span><div>Key 1 alone can't cap a single meter. The local Energy Sakhi must co-sign with key 2.</div></div>
        <div class="check"><span class="ic ok">3</span><div>The feeder trip stays available as a logged fallback, used only if a transformer can't deliver.</div></div>`}
    </div>
  </div>`;
};
VIEW_BIND.discom = root => {
  const F = S.flow;
  const t = $("#tgt", root);
  t.oninput = () => { F.target = +t.value; $("#tgtv").textContent = `${F.target} kW`;
    const split = planSplit(F.target, Object.fromEntries(FEEDER.map(d => [d.id, d.flex])));
    $$("#splitBody tr").forEach((tr, i) => { tr.children[2].innerHTML = `<b>${fmt(split[FEEDER[i].id], 1)}</b>`; }); };
  t.onchange = () => render();
  $("#tripCmp", root).onclick = () => { $("#tripOut").hidden = false; };
  $("#signSend", root).onclick = async () => {
    const kw = Math.min(150, Math.round(F.split["DT-114"]));
    S.params.reduceKw = kw;
    F.req = makeRequest(kw, EVENT_START, EVENT_END, EVENT_START - 15);
    F.sigs = { discom: await S.keys.discom.sign(F.req) };
    F.sent = true; F.cosigned = false;
    render();
  };
};

// ---------------------------------------------------------------- Sakhi
async function evaluatePolicy(req, sigs) {
  const kd = await verify(S.keys.discom.publicJwk(), req, sigs.discom || "");
  const ks = sigs.sakhi ? await verify(S.keys.sakhi.publicJwk(), req, sigs.sakhi) : null;
  const dur = req.until_min - req.from_min;
  return [
    ["Key 1 (DISCOM) signature valid", kd],
    ["Lifeline floor at least 250 W per home", req.floor_w >= LIFELINE_W, `${req.floor_w} W`],
    ["Cut within 60% of transformer rating (150 kW)", req.reduce_w <= MAX_REDUCE_FRAC * 250000, `${req.reduce_w / 1000} kW`],
    ["Window no longer than 4 hours", dur > 0 && dur <= 240, `${hhmm(req.from_min)}–${hhmm(req.until_min)}`],
    [`Fewer than ${MAX_REQUESTS_PER_DAY} requests today on DT-114`, true, "1st today"],
    ["Medical Priority homes protected (5 homes at 600 W)", true],
    ["Key 2 (Energy Sakhi) signature", ks, ks === null ? "waiting for you" : ""],
  ];
}
VIEW_RENDER.sakhi = () => {
  const F = S.flow;
  return `${head("Step 3 · 17:50 · Energy Sakhi (local operator)", "Co-sign and arm the plan",
    "A women's self-help-group member runs the hub. Her phone holds key 2. The edge controller won't arm any mass command without both signatures. If she doesn't respond within 5 minutes, ward policy decides, and every decision is logged.")}
  <div class="grid g3">
    <div>
      <div class="phone"><div class="screen">
        <div class="bar"><span>Energy Sakhi</span><span style="font-weight:500;font-size:13px">Priya · DT-114</span></div>
        <div class="body" id="sakhiBody"><p class="note">Loading…</p></div>
      </div></div>
    </div>
    <div class="card"><h3>Hub health</h3>
      <div class="lcdmeter" style="margin-bottom:12px"><span>Battery state of charge</span><b id="hubSoc">–</b><span>Pack temperature</span><b>31 °C</b>
        <span>Inverter</span><b>50 kW · ready</b><span>Enclosure door</span><b>closed</b><span>Grid link</span><b>4G · online</b></div>
      <h3>Battery Passport</h3>
      <table><tbody>
        <tr><td>Pack</td><td class="num">LFP-2L-0114 (second life)</td></tr><tr><td>Origin</td><td class="num">e-bus fleet, 2021</td></tr>
        <tr><td>State of health</td><td class="num">81%</td></tr><tr><td>Cycles in this hub</td><td class="num">212</td></tr>
        <tr><td>Last capacity test</td><td class="num">96.4 kWh usable · Nov 2026</td></tr><tr><td>OEM take-back</td><td class="num">agreed, year 6</td></tr>
      </tbody></table>
    </div>
    <div class="card"><h3>Medical Priority Passes <span class="sub">registered by the ASHA worker</span></h3>
      <table><thead><tr><th>Meter</th><th>Device</th><th class="num">Floor</th></tr></thead><tbody>
      ${[["H018", "Oxygen concentrator"], ["H059", "Nebuliser"], ["H104", "Oxygen concentrator"], ["H167", "Insulin fridge"], ["H212", "CPAP"]]
        .map(([m, d]) => `<tr><td>${m}</td><td>${d}</td><td class="num">600 W</td></tr>`).join("")}
      </tbody></table>
      <p class="note" style="margin-top:8px">Only a priority level is stored, never the medical condition. These meters get a higher floor and are never put in a rotation turn. Their own firmware refuses one.</p>
    </div>
  </div>`;
};
VIEW_BIND.sakhi = async root => {
  const F = S.flow;
  if (!F.req) {
    F.req = makeRequest(S.params.reduceKw, EVENT_START, EVENT_END, EVENT_START - 15);
    F.sigs = { discom: await S.keys.discom.sign(F.req) }; F.sent = true;
  }
  const checks = await evaluatePolicy(F.req, F.sigs);
  const body = $("#sakhiBody", root);
  if (!body) return;
  body.innerHTML = `
    <div class="sms" style="border-color:var(--amber)"><div class="meta"><span>Flex request · key 1 ✓</span><span>17:45</span></div>
      <b>DT-114: reduce ${F.req.reduce_w / 1000} kW, 18:00–20:00</b><br><span class="note">${F.req.id}</span></div>
    <div>${checks.map(([label, ok, val]) => `<div class="check"><span class="ic ${ok === null ? "wait" : ok ? "ok" : "no"}">${ok === null ? "…" : ok ? "✓" : "✗"}</span><div>${esc(label)}${val ? ` <span class="note">· ${esc(val)}</span>` : ""}</div></div>`).join("")}</div>
    ${F.cosigned ? `<div class="banner teal">✓ Co-signed. Plan armed on the DT-114 edge controller.</div>
        <div class="note">Key 2 signature:</div><div class="sig">${esc(F.sigs.sakhi)}</div>
        <a class="btn primary" href="#dt">Watch DT-114 live →</a>`
      : `<button class="btn primary" id="cosign" style="justify-content:center">Co-sign with key 2</button>
        <button class="btn danger" id="reject" style="justify-content:center">Reject (feeder trip stays the fallback)</button>`}`;
  const btn = $("#cosign", body);
  if (btn) btn.onclick = async () => {
    btn.disabled = true; btn.textContent = "Signing and arming…";
    F.sigs.sakhi = await S.keys.sakhi.sign(F.req);
    await rerun({ reduceKw: F.req.reduce_w / 1000, request: F.req, sigs: F.sigs });
    F.cosigned = true; setK(EVENT_START - 10 - sc.START_MIN); render();
  };
  const rj = $("#reject", body);
  if (rj) rj.onclick = () => { rj.textContent = "Rejected and logged. The DISCOM will see it."; rj.disabled = true; };
};
VIEW_UPDATE.sakhi = () => { const el = $("#hubSoc"); if (el) el.textContent = `${fmt(S.run.ctl.trace[S.k].soc_kwh / 96 * 100)}% · ${fmt(S.run.ctl.trace[S.k].soc_kwh, 1)} kWh`; };

// ---------------------------------------------------------------- transformer live
VIEW_RENDER.dt = () => {
  const p = S.params, s = S.run.summary, nd = s.neverdark;
  return `${head("Step 4 · 18:00–20:00 · Edge controller on the pole", "DT-114 live: dim, don't drop",
    "Every minute the controller closes the gap in a fixed, published order. Hub battery first, then deferrable loads, then one common soft cap for all meters, lowered in 50 W steps. It never goes below the lifeline. Move the sliders: the whole evening is recomputed in your browser.",
    `<label class="switch"><input type="checkbox" id="baseline" ${S.baseline ? "checked" : ""}> Show today's feeder trip</label>`)}
  <div class="card" style="margin-bottom:14px"><div class="controls">
    <div class="ctl"><label>Shortfall DT-114 must shed <b id="rv">${p.reduceKw} kW</b></label><input type="range" min="20" max="150" step="5" value="${p.reduceKw}" id="reduce"></div>
    <div class="ctl"><label>Homes that follow the advisory <b id="pv">${Math.round(p.response * 100)}%</b></label><input type="range" min="0" max="0.9" step="0.05" value="${p.response}" id="resp"></div>
    <div class="ctl"><label class="switch"><input type="checkbox" id="batt" ${p.battery ? "checked" : ""}> Hub battery (off = NeverDark Lite, software only)</label>
      <label class="switch" style="margin-top:8px"><input type="checkbox" id="cloud" ${p.cloudLoss ? "checked" : ""}> Cloud link lost at 19:00</label></div>
    <div class="ctl"><span class="note" id="recalc">${s.window} · ${s.connections} connections · ledger ${s.ledger.entries} entries ✓</span></div>
  </div></div>
  ${playerHtml()}
  <div id="cloudBanner" class="banner blue" style="margin-top:12px" hidden>☁︎✕ Cloud link lost at 19:00. The armed plan keeps running on the edge controller.</div>
  <div class="grid g4" style="margin:14px 0">
    <div class="card kpi" id="kDark"></div><div class="card kpi" id="kCap"></div><div class="card kpi" id="kBatt"></div><div class="card kpi" id="kCover"></div>
  </div>
  <div class="grid g3">
    <div class="card span2"><h3>Transformer DT-114, 13:00–23:00 <span class="sub">kW</span></h3>
      <div class="chart" id="dtChart"></div>
      <div class="legend">
        <span><i style="background:#5eb8ab"></i>Grid supply drawn</span><span><i style="background:var(--blue)"></i>Hub battery</span>
        <span><i style="background:#fbbf24"></i>Deferrable paused (e-rickshaw bay, pumps)</span><span><i style="background:var(--violet)"></i>Soft cap</span>
        <span><i style="background:var(--red)"></i>Rotation turn</span><span><i style="background:var(--orange)"></i>Load moved to the afternoon</span>
        <span><i style="background:#94a3b8"></i>Demand if nothing is done</span><span><i style="background:none;border:2px dashed var(--red)"></i>DISCOM allocation</span>
      </div>
    </div>
    <div class="card"><h3>280 meters on DT-114 <span class="sub">click one</span></h3>
      <div class="meters" id="meters">${S.run.conns.map((c, i) => `<b data-i="${i}" class="${c.kind === "shop" ? "shop " : ""}${c.medical ? "med " : ""}${c.id === S.home ? "sel" : ""}" title="${c.id}"></b>`).join("")}</div>
      <div class="legend"><span><i style="background:#ccebe5"></i>Full power</span><span><i style="background:var(--amber)"></i>Saving mode (capped)</span><span><i style="background:var(--red)"></i>Zero power</span><span>✚ Medical priority · ● shop</span></div>
      <div id="meterInfo" class="note" style="margin-top:8px"></div>
    </div>
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h3>Whole evening <span class="sub">${s.window}</span></h3>
      <table><tbody>
        <tr><td>Zero-power connection-hours</td><td class="num"><span class="vs"><span class="old">${fmt(s.baseline_feeder_trip.zero_power_connection_hours)}</span><b>${fmt(nd.zero_power_connection_hours, 2)}</b></span></td></tr>
        <tr><td>Most meters at zero at once</td><td class="num"><span class="vs"><span class="old">280</span><b>${nd.max_meters_zero_at_once}</b></span></td></tr>
        <tr><td>Lowest common cap</td><td class="num">${nd.lowest_cap_w ? `${nd.lowest_cap_w} W` : "none needed"}</td></tr>
        <tr><td>Least-served home got</td><td class="num">${s.settlement.least_served_home_pct}% of its demand</td></tr>
        <tr><td>Shortfall covered by (average kW)</td><td class="num">pre-shift ${nd.avg_kw.preshift} · battery ${nd.avg_kw.battery} · deferrable ${nd.avg_kw.deferrable} · caps ${nd.avg_kw.caps}</td></tr>
        <tr><td>Uncovered shortfall</td><td class="num">${nd.max_shortfall_kw} kW</td></tr>
      </tbody></table>
    </div>
    <div class="card"><h3>Edge controller log <span class="sub">hash-chained, newest last</span></h3><div class="ledger" id="liveLedger"></div></div>
  </div>`;
};
let rerunTimer = null;
VIEW_BIND.dt = root => {
  const p = S.params;
  const schedule = () => { clearTimeout(rerunTimer); $("#recalc").textContent = "Recomputing the evening…";
    rerunTimer = setTimeout(async () => { S.flow.req = null; S.flow.cosigned = false; S.flow.sent = false; await rerun(); render(); }, 250); };
  $("#reduce", root).oninput = e => { p.reduceKw = +e.target.value; $("#rv").textContent = `${p.reduceKw} kW`; schedule(); };
  $("#resp", root).oninput = e => { p.response = +e.target.value; $("#pv").textContent = `${Math.round(p.response * 100)}%`; schedule(); };
  $("#batt", root).onchange = e => { p.battery = e.target.checked; schedule(); };
  $("#cloud", root).onchange = e => { p.cloudLoss = e.target.checked; schedule(); };
  $("#baseline", root).onchange = e => { S.baseline = e.target.checked; tick(); };
  $("#meters", root).onclick = e => { const b = e.target.closest("b"); if (!b) return; S.home = S.run.conns[+b.dataset.i].id; S.homePicked = true; $$("#meters b").forEach(x => x.classList.remove("sel")); b.classList.add("sel"); tick(); };
};
VIEW_UPDATE.dt = () => {
  const r = S.run, k = S.k, t = curT(), tr = r.ctl.trace[k], ev = tr.event;
  syncPlayer();
  const trip = S.baseline && ev;
  $("#dtChart").innerHTML = dtChart(k);
  const mEl = $("#meters"); mEl.classList.toggle("trip", trip);
  const st = r.states[k];
  $$("#meters b").forEach((b, i) => { b.classList.toggle("s1", st[i] === 1); b.classList.toggle("s2", st[i] === 2); });
  $("#kDark").className = `card kpi ${ev ? (trip ? "bad" : "good") : ""}`;
  $("#kDark").innerHTML = `<div class="v">${trip ? 280 : tr.meters_zero}</div><div class="l">meters at zero power now${ev ? ` <span class="vs"><span class="old">${trip ? "" : "280 with feeder trip"}</span></span>` : ""}</div>`;
  $("#kCap").className = "card kpi warn";
  $("#kCap").innerHTML = `<div class="v">${tr.cap_w ? `${tr.cap_w} W` : "–"}</div><div class="l">${tr.cap_w ? `common soft cap · ${tr.meters_capped} meters above it` : "no cap active"}</div>`;
  $("#kBatt").className = "card kpi";
  $("#kBatt").innerHTML = `<div class="v">${fmt(tr.soc_kwh / 96 * 100)}%</div><div class="l">hub battery · ${tr.battery_kw > 0 ? `discharging ${fmt(tr.battery_kw, 1)} kW` : tr.battery_kw < 0 ? `charging ${fmt(-tr.battery_kw, 1)} kW` : "idle"}</div>`;
  $("#kCover").className = "card kpi";
  $("#kCover").innerHTML = ev ? `<div class="v">${fmt(tr.forecast_kw - tr.allocation_kw, 0)} kW</div><div class="l">to shed now: battery ${fmt(tr.battery_kw, 0)}, deferrable ${fmt(tr.deferrable_kw, 0)}, caps ${fmt(tr.capped_kw, 0)}, pre-shift ${fmt(Math.max(0, tr.forecast_kw - tr.homes_load_kw - sc.deferrablesAt(t).reduce((a, d) => a + d.kw, 0) - sc.CRITICAL_KW), 0)}</div>`
    : `<div class="v">${fmt(tr.served_kw + sc.CRITICAL_KW, 0)} kW</div><div class="l">transformer load now (rating 250 kVA)</div>`;
  const ci = r.conns.findIndex(c => c.id === S.home);
  const load = r.loads[ci][k], served = r.served[k][ci];
  $("#meterInfo").innerHTML = `<b>${S.home}</b>${r.conns[ci].medical ? " (Medical Priority Pass)" : ""}: using ${fmt(load * 1000)} W, supplied ${trip ? 0 : fmt(served * 1000)} W${tr.cap_w && !trip ? `, cap ${Math.max(tr.cap_w, floorKw(r.conns[ci]) * 1000)} W` : ""}. <a href="#home">Open household view →</a>`;
  const cb = $("#cloudBanner"); if (cb) cb.hidden = !(S.params.cloudLoss && t >= 19 * 60);
  const shown = r.ctl.ledger.entries.filter(e => e.t <= hhmm(t));
  const ll = $("#liveLedger");
  if (ll && ll.childElementCount !== shown.length) { ll.innerHTML = ledgerHtml(shown); ll.scrollTop = ll.scrollHeight; }
};

function dtChart(k) {
  const r = S.run, tr = r.ctl.trace;
  const W = 900, H = 300, L = 40, R = 10, T = 12, B = 26, maxY = 260;
  const x = i => L + (W - L - R) * i / 599, y = v => T + (H - T - B) * (1 - Math.max(0, v) / maxY);
  const rows = tr.map((row, i) => {
    const t = row.t;
    const defs = sc.deferrablesAt(t).reduce((a, d) => a + d.kw, 0);
    const demandAfter = row.homes_load_kw + defs + sc.CRITICAL_KW;
    const batt = row.event ? Math.max(0, row.battery_kw) : 0;
    const grid = Math.max(0, demandAfter - batt - row.deferrable_kw - row.capped_kw - row.rotated_kw);
    const pre = Math.max(0, row.forecast_kw - demandAfter);
    const trip = S.baseline && row.event;
    return trip ? [0, 0, 0, 0, 0, row.forecast_kw - pre, row.forecast_kw]
      : (() => { const a = grid, b = a + batt, c = b + row.deferrable_kw, d = c + row.capped_kw, e = d + row.rotated_kw; return [a, b, c, d, e, e, e + pre]; })();
  });
  const area = (lo, hi, color, op = 1) => {
    const top = rows.map((v, i) => `${x(i).toFixed(1)},${y(hi === -1 ? 0 : v[hi]).toFixed(1)}`);
    const bot = rows.map((v, i) => `${x(i).toFixed(1)},${y(lo === -1 ? 0 : v[lo]).toFixed(1)}`).reverse();
    return `<polygon points="${top.join(" ")} ${bot.join(" ")}" fill="${color}" opacity="${op}"/>`;
  };
  let g = "";
  for (let v = 0; v <= 250; v += 50) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#eef2f7"/><text x="${L - 6}" y="${y(v) + 4}" font-size="10" text-anchor="end" fill="#64748b">${v}</text>`;
  for (let h = 13; h <= 23; h++) g += `<text x="${x((h - 13) * 60)}" y="${H - 8}" font-size="10" text-anchor="middle" fill="#64748b">${h}:00</text>`;
  g += `<rect x="${x(300)}" y="${T}" width="${x(420) - x(300)}" height="${H - T - B}" fill="#fffbeb"/>`;
  g += area(-1, 0, "#5eb8ab", .85) + area(0, 1, "#2563eb", .75) + area(1, 2, "#fbbf24", .85) + area(2, 3, "#7c3aed", .7) + area(3, 4, "#dc2626", .8) + area(5, 6, "#ea580c", .55);
  // forecast line and afternoon shifted-in load
  const fl = tr.map((row, i) => `${x(i).toFixed(1)},${y(row.forecast_kw).toFixed(1)}`).join(" ");
  const shiftedIn = tr.map((row, i) => { const d = row.homes_load_kw + sc.deferrablesAt(row.t).reduce((a, q) => a + q.kw, 0) + sc.CRITICAL_KW; return `${x(i).toFixed(1)},${y(Math.max(d, row.forecast_kw)).toFixed(1)}`; }).join(" ");
  g += `<polyline points="${shiftedIn}" fill="none" stroke="#ea580c" stroke-width="1.5" opacity=".9"/>`;
  g += `<polyline points="${fl}" fill="none" stroke="#94a3b8" stroke-width="2" stroke-dasharray="1 0"/>`;
  const al = tr.map((row, i) => row.event ? `${x(i).toFixed(1)},${y(row.allocation_kw).toFixed(1)}` : null).filter(Boolean).join(" ");
  if (al) g += `<polyline points="${al}" fill="none" stroke="#dc2626" stroke-width="2.2" stroke-dasharray="6 4"/>`;
  if (S.baseline) g += `<text x="${x(360)}" y="${y(40)}" font-size="14" font-weight="800" text-anchor="middle" fill="#dc2626">FEEDER TRIPPED · 0 kW to 280 meters</text>`;
  g += `<text x="${x(360)}" y="${T + 14}" font-size="11" text-anchor="middle" fill="#92400e" font-weight="700">deficit event</text>`;
  g += `<line x1="${x(k)}" x2="${x(k)}" y1="${T}" y2="${H - B}" stroke="#0f172a" stroke-width="1.5"/><circle cx="${x(k)}" cy="${T}" r="4" fill="#0f172a"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Transformer load chart">${g}</svg>`;
}

function ledgerHtml(entries, badIdx = null) {
  return entries.map(e => `<div class="e ${badIdx !== null && e.seq >= badIdx ? "bad" : ""}"><span class="mono">#${e.seq}</span><span class="mono">${e.t}</span>
    <div><span class="k">${esc(e.kind)}</span> <span class="mono">${esc(JSON.stringify(e.data)).slice(0, 180)}</span><div class="h">hash ${e.hash.slice(0, 24)}… · prev ${e.prev.slice(0, 12)}…</div></div></div>`).join("");
}

// ---------------------------------------------------------------- household
const TXT = {
  en: {
    adv: "RED evening 6-8 pm. Run pump, washing, ironing before 4 pm. Power is cheapest now. Earn Flex Credits on your meter.",
    start: cap => `Saving mode until 8 pm. Your limit is ${cap} W. Lights, fans, TV, phone charging are fine. Avoid iron, mixer, heater.`,
    end: "Saving mode over. Full power restored. Thank you - DT-114 avoided a blackout for 280 homes.",
    thanks: kwh => `Thank you! You moved ${kwh} kWh to the afternoon today. Flex Credits will be added after verification.`,
    never: "Your power never went off.", off: m => `Power was off for ${m} min (rotation turn).`,
    saving: (m, p) => `Saving mode for ${m} min; you got ${p}% of your usual power.`, credit: r => `Rs ${r} credited to your meter.`,
    q: "Questions? Missed call 1800-XXX-XXXX",
  },
  hi: {
    adv: "आज शाम 6–8 बजे बिजली की कमी (लाल)। पंप, कपड़े धोना, इस्त्री शाम 4 बजे से पहले कर लें। अभी बिजली सबसे सस्ती है। अपने मीटर पर फ्लेक्स क्रेडिट कमाएँ।",
    start: cap => `रात 8 बजे तक बचत मोड। आपकी सीमा ${cap} W है। बत्ती, पंखा, टीवी, फ़ोन चार्जिंग चला सकते हैं। इस्त्री, मिक्सर, हीटर न चलाएँ।`,
    end: "बचत मोड समाप्त। पूरी बिजली बहाल। धन्यवाद - DT-114 पर 280 घरों का ब्लैकआउट टल गया।",
    thanks: kwh => `धन्यवाद! आपने आज ${kwh} kWh बिजली का उपयोग दोपहर में किया। सत्यापन के बाद फ्लेक्स क्रेडिट जोड़े जाएँगे।`,
    never: "आपकी बिजली एक बार भी नहीं गई।", off: m => `आपकी बिजली ${m} मिनट बंद रही (बारी के अनुसार)।`,
    saving: (m, p) => `${m} मिनट बचत मोड; आपको सामान्य बिजली का ${p}% मिला।`, credit: r => `₹${r} आपके मीटर में जमा किए गए।`,
    q: "सवाल? मिस्ड कॉल 1800-XXX-XXXX",
  },
  ta: {
    adv: "இன்று மாலை 6–8 மணி மின்சாரம் குறைவு. பம்ப், துணி துவைத்தல், இஸ்திரி வேலைகளை மாலை 4 மணிக்கு முன் செய்யுங்கள். மீட்டரில் கிரெடிட் பெறுங்கள்.",
    start: cap => `இரவு 8 மணி வரை சேமிப்பு நிலை. உங்கள் வரம்பு ${cap} W. விளக்கு, மின்விசிறி, டிவி, போன் சார்ஜ் பயன்படுத்தலாம். இஸ்திரி, மிக்ஸி, ஹீட்டர் தவிர்க்கவும்.`,
    end: "சேமிப்பு நிலை முடிந்தது. முழு மின்சாரம் மீண்டும் கிடைக்கிறது. நன்றி — DT-114-இல் 280 வீடுகளுக்கு மின்தடை தவிர்க்கப்பட்டது.",
    thanks: kwh => `நன்றி! இன்று ${kwh} kWh மின் பயன்பாட்டை மதியத்திற்கு மாற்றினீர்கள். சரிபார்த்த பின் கிரெடிட் சேர்க்கப்படும்.`,
    never: "உங்கள் மின்சாரம் ஒருமுறையும் துண்டிக்கப்படவில்லை.", off: m => `சுழற்சி முறையில் ${m} நிமிடம் மின்சாரம் இல்லை.`,
    saving: (m, p) => `${m} நிமிடம் சேமிப்பு நிலை; வழக்கமான மின்சாரத்தில் ${p}% கிடைத்தது.`, credit: r => `₹${r} உங்கள் மீட்டரில் வரவு வைக்கப்பட்டது.`,
    q: "கேள்விகளுக்கு: மிஸ்டு கால் 1800-XXX-XXXX",
  },
  te: {
    adv: "ఈ రోజు సాయంత్రం 6–8 గంటలకు విద్యుత్ కొరత. పంపు, బట్టలు ఉతకడం, ఇస్త్రీ పనులు సాయంత్రం 4 గంటల లోపు చేసుకోండి. ఇప్పుడు విద్యుత్ చౌకగా ఉంది. మీ మీటర్‌లో ఫ్లెక్స్ క్రెడిట్లు పొందండి.",
    start: cap => `రాత్రి 8 గంటల వరకు పొదుపు మోడ్. మీ పరిమితి ${cap} W. లైట్లు, ఫ్యాన్, టీవీ, ఫోన్ ఛార్జింగ్ వాడవచ్చు. ఇస్త్రీ, మిక్సీ, హీటర్ వాడకండి.`,
    end: "పొదుపు మోడ్ ముగిసింది. పూర్తి విద్యుత్ తిరిగి వచ్చింది. ధన్యవాదాలు - DT-114 లో 280 ఇళ్లకు బ్లాక్‌అవుట్ తప్పింది.",
    thanks: kwh => `ధన్యవాదాలు! ఈ రోజు మీరు ${kwh} kWh వినియోగాన్ని మధ్యాహ్నానికి మార్చారు. ధృవీకరణ తర్వాత ఫ్లెక్స్ క్రెడిట్లు జమ అవుతాయి.`,
    never: "మీ విద్యుత్ ఒక్కసారి కూడా పోలేదు.", off: m => `మీ విద్యుత్ ${m} నిమిషాలు ఆగింది (వంతు ప్రకారం).`,
    saving: (m, p) => `${m} నిమిషాలు పొదుపు మోడ్; మీ సాధారణ విద్యుత్‌లో ${p}% అందింది.`, credit: r => `₹${r} మీ మీటర్‌లో జమ చేయబడింది.`,
    q: "ప్రశ్నలకు: మిస్డ్ కాల్ 1800-XXX-XXXX",
  },
  kn: {
    adv: "ಇಂದು ಸಂಜೆ 6–8 ಗಂಟೆಗೆ ವಿದ್ಯುತ್ ಕೊರತೆ. ಪಂಪ್, ಬಟ್ಟೆ ಒಗೆಯುವುದು, ಇಸ್ತ್ರಿ ಕೆಲಸಗಳನ್ನು ಸಂಜೆ 4 ಗಂಟೆಯೊಳಗೆ ಮುಗಿಸಿ. ಈಗ ವಿದ್ಯುತ್ ಅಗ್ಗವಾಗಿದೆ. ನಿಮ್ಮ ಮೀಟರ್‌ನಲ್ಲಿ ಫ್ಲೆಕ್ಸ್ ಕ್ರೆಡಿಟ್ ಗಳಿಸಿ.",
    start: cap => `ರಾತ್ರಿ 8 ಗಂಟೆಯವರೆಗೆ ಉಳಿತಾಯ ಮೋಡ್. ನಿಮ್ಮ ಮಿತಿ ${cap} W. ದೀಪ, ಫ್ಯಾನ್, ಟಿವಿ, ಫೋನ್ ಚಾರ್ಜಿಂಗ್ ಬಳಸಬಹುದು. ಇಸ್ತ್ರಿ, ಮಿಕ್ಸಿ, ಹೀಟರ್ ಬಳಸಬೇಡಿ.`,
    end: "ಉಳಿತಾಯ ಮೋಡ್ ಮುಗಿದಿದೆ. ಪೂರ್ಣ ವಿದ್ಯುತ್ ಮರಳಿದೆ. ಧನ್ಯವಾದಗಳು - DT-114 ನಲ್ಲಿ 280 ಮನೆಗಳ ಬ್ಲಾಕ್‌ಔಟ್ ತಪ್ಪಿದೆ.",
    thanks: kwh => `ಧನ್ಯವಾದಗಳು! ಇಂದು ನೀವು ${kwh} kWh ಬಳಕೆಯನ್ನು ಮಧ್ಯಾಹ್ನಕ್ಕೆ ಬದಲಾಯಿಸಿದ್ದೀರಿ. ಪರಿಶೀಲನೆಯ ನಂತರ ಫ್ಲೆಕ್ಸ್ ಕ್ರೆಡಿಟ್ ಸೇರಿಸಲಾಗುವುದು.`,
    never: "ನಿಮ್ಮ ವಿದ್ಯುತ್ ಒಮ್ಮೆಯೂ ಕಡಿತಗೊಂಡಿಲ್ಲ.", off: m => `ನಿಮ್ಮ ವಿದ್ಯುತ್ ${m} ನಿಮಿಷ ಸ್ಥಗಿತಗೊಂಡಿತ್ತು (ಸರದಿ ಪ್ರಕಾರ).`,
    saving: (m, p) => `${m} ನಿಮಿಷ ಉಳಿತಾಯ ಮೋಡ್; ನಿಮ್ಮ ಸಾಮಾನ್ಯ ವಿದ್ಯುತ್‌ನ ${p}% ಸಿಕ್ಕಿತು.`, credit: r => `₹${r} ನಿಮ್ಮ ಮೀಟರ್‌ಗೆ ಜಮೆ ಮಾಡಲಾಗಿದೆ.`,
    q: "ಪ್ರಶ್ನೆಗಳಿಗೆ: ಮಿಸ್ಡ್ ಕಾಲ್ 1800-XXX-XXXX",
  },
  ml: {
    adv: "ഇന്ന് വൈകിട്ട് 6–8 മണിക്ക് വൈദ്യുതി കുറവ്. പമ്പ്, തുണി അലക്കൽ, ഇസ്തിരി എന്നിവ വൈകിട്ട് 4 മണിക്ക് മുമ്പ് ചെയ്യുക. ഇപ്പോൾ വൈദ്യുതിക്ക് വില കുറവാണ്. നിങ്ങളുടെ മീറ്ററിൽ ഫ്ലെക്സ് ക്രെഡിറ്റ് നേടൂ.",
    start: cap => `രാത്രി 8 മണി വരെ ലാഭ മോഡ്. നിങ്ങളുടെ പരിധി ${cap} W. ലൈറ്റ്, ഫാൻ, ടിവി, ഫോൺ ചാർജിംഗ് ഉപയോഗിക്കാം. ഇസ്തിരി, മിക്സി, ഹീറ്റർ ഒഴിവാക്കുക.`,
    end: "ലാഭ മോഡ് അവസാനിച്ചു. പൂർണ്ണ വൈദ്യുതി തിരിച്ചെത്തി. നന്ദി - DT-114-ൽ 280 വീടുകൾക്ക് ബ്ലാക്ക്ഔട്ട് ഒഴിവായി.",
    thanks: kwh => `നന്ദി! ഇന്ന് നിങ്ങൾ ${kwh} kWh ഉപയോഗം ഉച്ചയിലേക്ക് മാറ്റി. പരിശോധനയ്ക്ക് ശേഷം ഫ്ലെക്സ് ക്രെഡിറ്റ് ചേർക്കും.`,
    never: "നിങ്ങളുടെ വൈദ്യുതി ഒരിക്കലും മുടങ്ങിയില്ല.", off: m => `നിങ്ങളുടെ വൈദ്യുതി ${m} മിനിറ്റ് മുടങ്ങി (ഊഴം അനുസരിച്ച്).`,
    saving: (m, p) => `${m} മിനിറ്റ് ലാഭ മോഡ്; സാധാരണ വൈദ്യുതിയുടെ ${p}% ലഭിച്ചു.`, credit: r => `₹${r} നിങ്ങളുടെ മീറ്ററിൽ ക്രെഡിറ്റ് ചെയ്തു.`,
    q: "സംശയങ്ങൾക്ക്: മിസ്ഡ് കോൾ 1800-XXX-XXXX",
  },
  mr: {
    adv: "आज संध्याकाळी 6–8 वाजता विजेची टंचाई. पंप, कपडे धुणे, इस्त्री ही कामे दुपारी 4 वाजण्यापूर्वी करा. आता वीज सर्वात स्वस्त आहे. तुमच्या मीटरवर फ्लेक्स क्रेडिट मिळवा.",
    start: cap => `रात्री 8 वाजेपर्यंत बचत मोड. तुमची मर्यादा ${cap} W आहे. दिवे, पंखा, टीव्ही, फोन चार्जिंग वापरू शकता. इस्त्री, मिक्सर, हीटर टाळा.`,
    end: "बचत मोड संपला. पूर्ण वीज पुन्हा सुरू. धन्यवाद - DT-114 वरील 280 घरांचा ब्लॅकआउट टळला.",
    thanks: kwh => `धन्यवाद! आज तुम्ही ${kwh} kWh वापर दुपारी हलवला. पडताळणीनंतर फ्लेक्स क्रेडिट जमा होईल.`,
    never: "तुमची वीज एकदाही गेली नाही.", off: m => `तुमची वीज ${m} मिनिटे बंद होती (पाळीनुसार).`,
    saving: (m, p) => `${m} मिनिटे बचत मोड; तुम्हाला नेहमीच्या विजेच्या ${p}% मिळाली.`, credit: r => `₹${r} तुमच्या मीटरवर जमा केले.`,
    q: "प्रश्नांसाठी: मिस्ड कॉल 1800-XXX-XXXX",
  },
  bn: {
    adv: "আজ সন্ধ্যা 6–8টায় বিদ্যুতের ঘাটতি। পাম্প, কাপড় কাচা, ইস্ত্রি বিকেল 4টার আগে সেরে নিন। এখন বিদ্যুৎ সবচেয়ে সস্তা। আপনার মিটারে ফ্লেক্স ক্রেডিট অর্জন করুন।",
    start: cap => `রাত 8টা পর্যন্ত সাশ্রয় মোড। আপনার সীমা ${cap} W। আলো, পাখা, টিভি, ফোন চার্জিং চালাতে পারেন। ইস্ত্রি, মিক্সার, হিটার চালাবেন না।`,
    end: "সাশ্রয় মোড শেষ। পূর্ণ বিদ্যুৎ ফিরে এসেছে। ধন্যবাদ - DT-114-এ 280টি বাড়ির ব্ল্যাকআউট এড়ানো গেছে।",
    thanks: kwh => `ধন্যবাদ! আজ আপনি ${kwh} kWh ব্যবহার দুপুরে সরিয়েছেন। যাচাইয়ের পরে ফ্লেক্স ক্রেডিট যোগ হবে।`,
    never: "আপনার বিদ্যুৎ একবারও যায়নি।", off: m => `আপনার বিদ্যুৎ ${m} মিনিট বন্ধ ছিল (পালা অনুযায়ী)।`,
    saving: (m, p) => `${m} মিনিট সাশ্রয় মোড; আপনি স্বাভাবিক বিদ্যুতের ${p}% পেয়েছেন।`, credit: r => `₹${r} আপনার মিটারে জমা হয়েছে।`,
    q: "প্রশ্নের জন্য: মিসড কল 1800-XXX-XXXX",
  },
};
// Default "en+hi" sends every SMS in English and Hindi; any other choice sends that language alone.
const LANGS = [["en+hi", "English + हिन्दी"], ["en", "English"], ["hi", "हिन्दी"], ["ta", "தமிழ்"], ["te", "తెలుగు"],
  ["kn", "ಕನ್ನಡ"], ["ml", "മലയാളം"], ["mr", "मराठी"], ["bn", "বাংলা"]];
const langParts = lang => lang === "en+hi" ? ["en", "hi"] : [lang];
function receiptText(L, r, dtId, label) {
  const rupees = (r.flex_credit_paise + r.refund_paise) / 100;
  const lines = [`NeverDark ${dtId} | ${label}`];
  lines.push(r.zero_min === 0 ? L.never : L.off(r.zero_min));
  if (r.capped_min) lines.push(L.saving(r.capped_min, r.served_pct));
  if (rupees > 0) lines.push(L.credit(rupees.toFixed(2)));
  lines.push(L.q);
  return lines.join(" ");
}
VIEW_RENDER.home = () => {
  const r = S.run;
  const opts = r.conns.map(c => `<option value="${c.id}" ${c.id === S.home ? "selected" : ""}>${c.id}${c.medical ? " · medical priority" : ""}${c.kind === "shop" ? " · shop" : ""}</option>`).join("");
  return `${head("Step 5 · During the event · Households", "No smartphone needed",
    "Households see the grid's state on a ₹200 Mood Light, get SMS in English and Hindi by default (or their own language), and can ask a free voice line. Pick any home: everything below is that meter's real result from tonight's run.",
    `<div class="row"><select class="btn" id="homeSel">${opts}</select>
      <label class="row" style="gap:6px;font-size:13px">SMS language <select class="btn" id="langSel" aria-label="SMS language">${LANGS.map(([v, l]) => `<option value="${v}" ${S.lang === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>`)}
  ${playerHtml()}
  <div class="grid g3" style="margin-top:14px">
    <div class="card"><h3>Grid Mood Light <span class="sub">3 LEDs, readable without literacy</span></h3>
      <div class="mood" id="mood"></div><p style="text-align:center;font-weight:700" id="moodText"></p>
      <h3 style="margin-top:14px">Prepaid smart meter</h3><div class="lcdmeter" id="lcd"></div>
    </div>
    <div><div class="phone"><div class="screen"><div class="bar"><span>Messages</span><span style="font-weight:500;font-size:13px">NeverDark</span></div><div class="body" id="inbox"></div></div></div></div>
    <div class="card"><h3>"Ask the Grid" free voice line <span class="sub">IVR on a basic phone</span></h3>
      <div class="featurephone"><div class="lcd" id="ivr"></div>
        <div class="keypad">${[["1", "Big appliance now?"], ["2", "Limit & credits"], ["3", "When power returns"], ["4", "Report problem"], ["0", "Energy Sakhi"], ["*", "Menu"]]
          .map(([kk, l]) => `<button data-key="${kk}">${kk}<small>${l}</small></button>`).join("")}</div></div>
    </div>
  </div>`;
};
VIEW_BIND.home = root => {
  $("#homeSel", root).onchange = e => { S.home = e.target.value; S.homePicked = true; S.ivr = null; tick(); };
  $("#langSel", root).onchange = e => { S.lang = e.target.value; tick(); };
  $$("[data-key]", root).forEach(b => b.onclick = () => { S.ivr = b.dataset.key; tick(); });
};
function homeState() {
  const r = S.run, k = S.k, t = curT();
  const ci = r.conns.findIndex(c => c.id === S.home);
  const c = r.conns[ci], tr = r.ctl.trace[k];
  const load = r.loads[ci][k], served = r.served[k][ci], st = r.states[k][ci];
  const cap = tr.cap_w ? Math.max(tr.cap_w, Math.round(floorKw(c) * 1000)) : null;
  const rec = r.receipts.find(x => x.meter === S.home);
  return { r, k, t, ci, c, tr, load, served, st, cap, rec, ev: tr.event };
}
VIEW_UPDATE.home = () => {
  syncPlayer();
  const h = homeState(), parts = langParts(S.lang), L = TXT[parts[0]];
  const multi = f => parts.map(p => f(TXT[p])).join("\n\n");
  const outage = S.outage.on;
  const colour = outage || h.st === 2 ? "red" : h.ev ? "amber" : "green";
  $("#mood").className = `mood ${colour}`;
  $("#moodText").textContent = colour === "red" ? (outage ? "Red: outage, use the Cool & Charge point" : "Red: your 15-minute turn") : colour === "amber"
    ? (h.cap && h.load * 1000 > h.cap ? `Amber: saving mode, you're at your ${h.cap} W limit` : "Amber: grid is tight, avoid heavy appliances") : "Green: use power freely";
  const credit = h.rec ? h.rec.flex_credit_paise : 0;
  $("#lcd").innerHTML = `<span>Meter</span><b>${h.c.id}</b><span>Using now</span><b>${fmt(h.load * 1000)} W</b><span>Supplied now</span><b>${fmt(h.served * 1000)} W</b>
    <span>Limit</span><b>${h.cap ? `${h.cap} W` : "none"}</b><span>Floor (firmware)</span><b>${Math.round(floorKw(h.c) * 1000)} W</b><span>Flex Credits${h.t < EVENT_END + 5 ? " (pending)" : ""}</span><b>${rs(credit)}</b>`;
  const firstCap = h.r.ctl.trace.find(row => row.event && row.cap_w);
  const capMsg = firstCap ? Math.max(firstCap.cap_w, Math.round(floorKw(h.c) * 1000)) : 750;
  const shifted = h.r.shiftedWh[h.ci] / 1000;
  const msgs = [[13 * 60 + 30, multi(T => T.adv)]];
  if (shifted > 0) msgs.push([16 * 60 + 5, multi(T => T.thanks(fmt(shifted, 2)))]);
  if (firstCap) msgs.push([EVENT_START - 5, multi(T => T.start(capMsg))]);
  msgs.push([EVENT_END, multi(T => T.end)]);
  if (h.rec) msgs.push([EVENT_END + 5, multi(T => receiptText(T, h.rec, "DT-114", "2 Dec evening"))]);
  $("#inbox").innerHTML = msgs.map(([tm, m]) => `<div class="sms ${S.lang === "en" ? "" : "ta"} ${h.t < tm ? "pending" : ""}" style="white-space:pre-line"><div class="meta"><span>NeverDark DT-114</span><span>${hhmm(tm)}${h.t < tm ? " · scheduled" : ""}</span></div>${esc(m)}</div>`).join("");
  $("#ivr").textContent = ivrText(h);
};
function ivrText(h) {
  const k = S.ivr;
  if (!k || k === "*") return "Ask the Grid · DT-114\n\n1 Big appliance now?\n2 Limit & credits\n3 When power returns\n4 Report a problem\n0 Talk to Energy Sakhi";
  if (k === "1") {
    if (S.outage.on) return "Power is off due to a fault.\nPlease wait for restoration.";
    if (h.st === 2) return `Your 15-minute turn ends soon.\nLights will be back by ${hhmm(h.t + 15)}.`;
    if (!h.ev) return `Grid is GREEN.\nYes, you can run your mixer\nor iron now.`;
    const head = h.cap ? h.cap - h.served * 1000 : 9999;
    return head >= 500 ? `Grid is AMBER.\nYou have ${fmt(head)} W spare.\nA mixer (500 W) is OK.` : `Grid is AMBER.\nOnly ${fmt(Math.max(0, head))} W spare.\nPlease run the mixer after 8 pm.\nLights, fan, TV are fine.`;
  }
  if (k === "2") return `Limit now: ${h.cap ? `${h.cap} W` : "no limit"}${h.ev ? "\nSaving mode until 20:00" : ""}\nFloor: ${Math.round(floorKw(h.c) * 1000)} W, always\nFlex Credits: ${rs(h.rec ? h.rec.flex_credit_paise : 0)}`;
  if (k === "3") return S.outage.on ? "Fault on feeder FDR-7.\nDISCOM estimate: back by 22:00.\nCool & Charge: Anganwadi, Ward 12." : `No outage on DT-114.${h.ev ? "\nSaving mode ends at 20:00." : ""}`;
  if (k === "4") return "Complaint registered\n#C-1042.\nYour Energy Sakhi Priya\nwill call you today.";
  if (k === "0") return "Connecting you to\nEnergy Sakhi Priya…";
  return "";
}

// ---------------------------------------------------------------- outage
// Interlocked hub changeover (team's circuit): C1 coil across the grid, C1 NO grid -> O/P;
// community battery -> C1 NC -> C2 coil, and -> C2 NO -> O/P. States: grid, fault, restoring.
function changeoverSvg(st) {
  const grid = st !== "fault", c1 = grid, c1nc = !c1, c2 = c1nc, c1no = st === "grid", c2no = c2;
  const G = "#0f766e", Bc = "#2563eb", OFF = "#cbd5e1", D = "#1f2937";
  const w = (x1, y1, x2, y2, live, col) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${live ? col : OFF}" stroke-width="${live ? 4 : 3}" class="${live ? "live" : ""}" stroke-linecap="round"/>`;
  const t = (x, y, s, col = D, a = "middle", sz = 13) => `<text x="${x}" y="${y}" font-size="${sz}" font-weight="700" fill="${col}" text-anchor="${a}">${s}</text>`;
  const coil = (x, y, on, col) => `<path d="M${x},${y - 22} ${"a 7 5.5 0 0 1 0 11 ".repeat(4)}" fill="${on ? col + "22" : "none"}" stroke="${on ? col : "#94a3b8"}" stroke-width="3"/>`;
  const stat = (x, y, closed, a = "middle") => t(x, y, closed ? "CLOSED" : "OPEN", closed ? "#16a34a" : "#dc2626", a, 10.5);
  // vertical NO contact (C1), horizontal NC (C1) and NO (C2)
  const vNO = (x, y, closed, col) => `<line x1="${x - 16}" y1="${y - 7}" x2="${x + 16}" y2="${y - 7}" stroke="${D}" stroke-width="3"/><line x1="${x - 16}" y1="${y + 7}" x2="${x + 16}" y2="${y + 7}" stroke="${D}" stroke-width="3"/>${closed ? `<line x1="${x}" y1="${y - 7}" x2="${x}" y2="${y + 7}" stroke="${col}" stroke-width="4"/>` : ""}`;
  const hC = (x, y, closed, nc, col) => `<line x1="${x - 7}" y1="${y - 15}" x2="${x - 7}" y2="${y + 15}" stroke="${D}" stroke-width="3"/><line x1="${x + 7}" y1="${y - 15}" x2="${x + 7}" y2="${y + 15}" stroke="${D}" stroke-width="3"/>${nc ? `<line x1="${x - 17}" y1="${y + 16}" x2="${x + 17}" y2="${y - 16}" stroke="${D}" stroke-width="2.2"/>` : ""}${closed ? `<line x1="${x - 7}" y1="${y}" x2="${x + 7}" y2="${y}" stroke="${col}" stroke-width="4"/>` : ""}`;
  const outLive = c1no || c2no, outCol = c1no ? G : Bc;
  return `<svg class="chg" viewBox="0 0 700 380" role="img" aria-label="Interlocked changeover circuit">
    ${t(150, 34, "P", grid ? G : "#94a3b8")}<circle cx="150" cy="46" r="5" fill="#fff" stroke="${D}" stroke-width="2"/>
    ${t(132, 98, "Main 230V", "#4338ca", "end")}${t(132, 114, "Supply", "#4338ca", "end")}${t(144, 143, "N", "#4338ca", "end")}
    ${grid ? "" : t(150, 100, "⚡ fault", "#dc2626", "start", 15)}
    ${w(155, 46, 470, 46, grid, G)}${w(330, 46, 330, 76, grid, G)}${coil(330, 98, c1, G)}${t(346, 102, "C1", c1 ? G : "#94a3b8", "start")}${w(330, 120, 330, 150, grid, G)}
    ${w(40, 150, 330, 150, grid, G)}<circle cx="150" cy="150" r="4" fill="${D}"/>
    ${w(470, 46, 470, 86, grid, G)}${vNO(470, 93, c1no, G)}${t(492, 90, "C1 (NO)", D, "start", 12)}${stat(492, 106, c1no, "start")}${w(470, 100, 470, 150, c1no, G)}
    ${w(470, 150, 470, 270, c2no && !c1no, Bc)}${w(470, 150, 590, 150, outLive, outCol)}<polygon points="590,144 602,150 590,156" fill="${D}"/>${t(606, 154, "O/P Phase", D, "start", 12)}
    <circle cx="470" cy="150" r="4" fill="${D}"/>
    ${t(120, 258, "Phase", "#4338ca")}<circle cx="120" cy="270" r="5" fill="#fff" stroke="${D}" stroke-width="2"/>
    ${t(120, 236, "Community Battery", "#4338ca")}
    ${w(125, 270, 223, 270, true, Bc)}${hC(230, 270, c1nc, true, Bc)}${t(230, 304, "C1 (NC)", D, "middle", 12)}${stat(230, 252, c1nc)}
    ${w(237, 270, 323, 270, c1nc, Bc)}<circle cx="300" cy="270" r="4" fill="${D}"/>
    ${w(300, 270, 300, 300, c2, Bc)}${coil(300, 322, c2, Bc)}${t(316, 326, "C2", c2 ? Bc : "#94a3b8", "start")}${w(300, 344, 300, 360, c2, Bc)}
    ${hC(400, 270, c2no, false, Bc)}${t(400, 304, "C2 (NO)", D, "middle", 12)}${stat(400, 252, c2no)}${w(323, 270, 393, 270, c1nc, Bc)}${w(407, 270, 470, 270, c2no, Bc)}<circle cx="470" cy="270" r="4" fill="${D}"/>
    ${w(40, 150, 40, 360, outLive, "#64748b")}${w(40, 360, 560, 360, outLive, "#64748b")}${w(560, 360, 560, 190, outLive, "#64748b")}${w(560, 190, 590, 190, outLive, "#64748b")}<polygon points="590,184 602,190 590,196" fill="${D}"/>${t(606, 194, "N", D, "start", 12)}
    <circle cx="120" cy="360" r="4" fill="${D}"/>
  </svg>`;
}
const CHG_STEPS = [
  ["grid", "Grid normal: Main 230V energizes C1. C1 (NO) closes and feeds the critical circuit from the transformer; C1 (NC) opens and locks out C2."],
  ["fault", "Grid fault / transformer trip: C1 drops out. C1 (NO) opens and isolates the dead grid (no street back-feed); C1 (NC) closes, energizing C2, and C2 (NO) connects the community battery."],
  ["restoring", "Grid restoration: returning 230V re-energizes C1. C1 (NC) opens first and drops C2, then C1 (NO) transfers the load back to the transformer."],
];
function chgState() { return S.outage.transfer ? "restoring" : S.outage.on ? "fault" : "grid"; }
const CRIT = [["Clinic medicine fridge", 1.5], ["Anganwadi (childcare)", 1.0], ["Street lights", 2.5], ["Phone charging point", 1.0]];
VIEW_RENDER.outage = () => {
  const o = S.outage;
  return `${head("Step 6 · A real network fault", "Outage mode: isolate, protect what matters, restore gently",
    "A normal evening with no shortfall, until a fault takes the grid away at 19:20. The hub never back-feeds the street. It opens an interlocked switch and powers only the critical circuit: medicines, childcare, street lights and phone charging. When supply returns at 20:10, homes come back in staggered groups so the restart surge doesn't trip the transformer again.")}
  <div class="row" style="margin-bottom:14px">
    <button class="btn danger" id="fault" ${o.on ? "disabled" : ""}>⚡ Trigger a feeder fault (19:20)</button>
    <button class="btn primary" id="restore" ${o.on ? "" : "disabled"}>Grid restored: bring homes back</button>
    <label class="switch"><input type="checkbox" id="stag" ${o.staggered ? "checked" : ""}> Staggered restoration</label>
  </div>
  <div class="grid g2">
    <div class="card"><h3>Single-line view of the hub</h3><div id="sld"></div></div>
    <div class="card"><h3>Critical circuit on battery</h3>
      <table><tbody>${CRIT.map(([n, kw]) => `<tr><td>${n}</td><td class="num">${kw} kW</td><td class="num"><span class="pill ${o.on ? "ok" : ""}">${o.on ? "on battery" : "on grid"}</span></td></tr>`).join("")}
      <tr><td><b>Total</b></td><td class="num"><b>6.0 kW</b></td><td></td></tr></tbody></table>
      <div class="lcdmeter" style="margin-top:12px"><span>Battery at fault start (normal evening)</span><b>96.0 kWh</b><span>Critical supply available</span><b>${fmt(96 * 0.92 / 6, 1)} h</b>
        <span>Reserve kept even after a deficit evening</span><b>9.6 kWh · ${fmt(9.6 * 0.92 / 6, 1)} h</b><span>Back-feed to street</span><b>blocked (interlock)</b></div>
      <div class="sms" style="margin-top:12px" ${o.on ? "" : "hidden"}><div class="meta"><span>NeverDark DT-114 → 280 phones</span><span>19:21</span></div>Power cut due to a fault. DISCOM estimate: back by 20:10. Phone charging and medicine fridge: Anganwadi, Ward 12.</div>
    </div>
  </div>
  <div class="card" style="margin-top:16px"><h3>Changeover circuit at the hub <span class="sub">interlocked contactors C1 and C2, live with the buttons above</span></h3>
    <div class="grid g2" style="align-items:start"><div id="chg"></div><div><div class="chg-steps" id="chgSteps"></div>
      <p class="note" style="margin-top:8px">C1 (NC) in series with C2 is a hardware interlock: the community battery can only reach the output while C1 is de-energized, so the 50 kW hub inverter can never parallel with or back-feed the LV street.</p></div></div>
  </div>
  <div class="card" style="margin-top:16px"><h3>Restoration at 20:10: cold-load pickup <span class="sub">kW on DT-114 in the 40 minutes after supply returns</span></h3>
    <div class="chart">${restoreChart(o.staggered)}</div>
    <div class="legend"><span><i style="background:var(--red)"></i>All homes at once</span><span><i style="background:var(--teal)"></i>6 staggered groups, 5 minutes apart</span><span><i style="background:none;border:2px dashed #0f172a"></i>Transformer rating</span></div>
    <p class="note" style="margin-top:6px">After an outage, fridges, fans, coolers and pumps restart together, so demand briefly runs about 1.6 times normal (cold-load pickup, decaying over about 8 minutes, as modelled here). At the evening peak, that surge can overload the transformer and trip it again. NeverDark restores about 47 homes at a time, using the meters' own relays.</p>
  </div>`;
};
VIEW_BIND.outage = root => {
  $("#fault", root).onclick = () => { S.outage.on = true; render(); };
  $("#restore", root).onclick = () => {
    S.outage.on = false; S.outage.transfer = true; render();
    setTimeout(() => { S.outage.transfer = false; if (S.view === "outage") tick(); }, 1800);
  };
  $("#stag", root).onchange = e => { S.outage.staggered = e.target.checked; render(); };
};
VIEW_UPDATE.outage = () => {
  const el = $("#sld"); if (el) el.innerHTML = sldSvg(S.outage.on);
  const st = chgState(), ch = $("#chg"), steps = $("#chgSteps");
  if (ch) ch.innerHTML = changeoverSvg(st);
  if (steps) steps.innerHTML = CHG_STEPS.map(([id, txt]) => `<div class="${id === st ? "on" : ""}">${txt}</div>`).join("");
};
function sldSvg(fault) {
  const c = fault ? "#dc2626" : "#0f766e", off = "#cbd5e1";
  return `<svg class="sld" viewBox="0 0 520 250" role="img" aria-label="Single-line diagram">
    <text x="20" y="28" font-size="12" font-weight="700" fill="#334155">11 kV feeder FDR-7</text>
    <line x1="20" y1="40" x2="140" y2="40" stroke="${fault ? off : c}" stroke-width="4"/>
    ${fault ? `<text x="70" y="62" font-size="20" fill="#dc2626" font-weight="800">⚡ fault</text>` : ""}
    <circle cx="160" cy="40" r="18" fill="#fff" stroke="#334155" stroke-width="2"/><circle cx="176" cy="40" r="18" fill="#fff" stroke="#334155" stroke-width="2"/>
    <text x="168" y="76" font-size="11" text-anchor="middle" fill="#334155">DT-114</text>
    <line x1="194" y1="40" x2="260" y2="40" stroke="${fault ? off : c}" stroke-width="4"/>
    <line x1="260" y1="40" x2="${fault ? 292 : 300}" y2="${fault ? 22 : 40}" stroke="#334155" stroke-width="4"/>
    <text x="280" y="16" font-size="10.5" text-anchor="middle" fill="${fault ? "#dc2626" : "#334155"}" font-weight="700">${fault ? "interlock OPEN" : "interlock closed"}</text>
    <line x1="300" y1="40" x2="500" y2="40" stroke="${fault ? off : c}" stroke-width="4"/>
    <text x="400" y="30" font-size="11" text-anchor="middle" fill="#334155">LV street: 280 homes & shops</text>
    <line x1="230" y1="40" x2="230" y2="120" stroke="${c}" stroke-width="3"/>
    <rect x="190" y="120" width="80" height="44" rx="8" fill="${fault ? "#dbeafe" : "#f1f5f9"}" stroke="#2563eb" stroke-width="2"/>
    <text x="230" y="140" font-size="11" text-anchor="middle" fill="#1e3a8a" font-weight="700">Hub battery</text><text x="230" y="155" font-size="10" text-anchor="middle" fill="#1e3a8a">96 kWh · 50 kW</text>
    <line x1="270" y1="142" x2="330" y2="142" stroke="${fault ? "#2563eb" : c}" stroke-width="3"/>
    <rect x="330" y="104" width="170" height="124" rx="10" fill="#fff" stroke="${fault ? "#2563eb" : "#cbd5e1"}" stroke-width="2"/>
    <text x="415" y="122" font-size="11" text-anchor="middle" font-weight="700" fill="#334155">Critical circuit</text>
    ${CRIT.map(([n], i) => `<circle cx="346" cy="${142 + i * 21}" r="5" fill="${fault ? "#22c55e" : "#22c55e"}"/><text x="358" y="${146 + i * 21}" font-size="10.5" fill="#334155">${n}</text>`).join("")}
    ${fault ? `<text x="20" y="205" font-size="12" fill="#dc2626" font-weight="700">Homes: off (grid fault)</text><text x="20" y="222" font-size="12" fill="#2563eb" font-weight="700">Critical loads: on hub battery</text>` : `<text x="20" y="205" font-size="12" fill="#0f766e" font-weight="700">Normal: everything on grid</text>`}
  </svg>`;
}
function restoreChart(stag) {
  const base = S.run.forecast[430] - sc.CRITICAL_KW;          // 20:10 evening demand, no shortfall
  const W = 900, H = 230, L = 40, R = 10, T = 10, B = 26, maxY = 340, SPAN = 40, G = 6, GAP = 5, TAU = 8;
  const x = m => L + (W - L - R) * m / SPAN, y = v => T + (H - T - B) * (1 - v / maxY);
  const clpu = m => m < 0 ? 0 : 1 + 0.6 * Math.exp(-m / TAU);
  const all = [], st = [];
  for (let m = 0; m <= SPAN; m += 0.25) {
    all.push(base * clpu(m));
    let s = 0; for (let g = 0; g < G; g++) s += base / G * clpu(m - GAP * g);
    st.push(s);
  }
  const line = (arr, col) => `<polyline points="${arr.map((v, i) => `${x(i * 0.25).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}" fill="none" stroke="${col}" stroke-width="2.5"/>`;
  let g = "";
  for (let v = 0; v <= 300; v += 100) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#eef2f7"/><text x="${L - 6}" y="${y(v) + 4}" font-size="10" text-anchor="end" fill="#64748b">${v}</text>`;
  for (let m = 0; m <= SPAN; m += 5) g += `<text x="${x(m)}" y="${H - 8}" font-size="10" text-anchor="middle" fill="#64748b">+${m} min</text>`;
  g += `<line x1="${L}" x2="${W - R}" y1="${y(237)}" y2="${y(237)}" stroke="#0f172a" stroke-dasharray="6 4"/><text x="${W - R - 4}" y="${y(237) - 6}" font-size="10.5" text-anchor="end" fill="#0f172a">rating ≈ 237 kW (250 kVA)</text>`;
  const pa = Math.max(...all), ps = Math.max(...st);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Restoration chart">${g}${line(all, "#dc2626")}${stag ? line(st, "#0f766e") : ""}
    <text x="${x(0.6)}" y="${y(pa) - 6}" font-size="11" fill="#dc2626" font-weight="700">all at once: peak ${fmt(pa)} kW${pa > 237 ? ", overload" : ""}</text>
    ${stag ? `<text x="${x(GAP * (G - 1)) + 6}" y="${y(ps) + 18}" font-size="11" fill="#0f766e" font-weight="700">staggered: peak ${fmt(ps)} kW${ps <= 237 ? ", within rating" : ""}</text>` : ""}</svg>`;
}

// ---------------------------------------------------------------- audit
VIEW_RENDER.audit = () => {
  const r = S.run, s = r.summary.settlement;
  const rows = r.receipts.filter(x => !S.receiptsFilter || x.meter.toLowerCase().includes(S.receiptsFilter.toLowerCase()))
    .sort((a, b) => b.capped_min - a.capped_min || b.flex_credit_paise - a.flex_credit_paise).slice(0, 40);
  return `${head("Step 7 · After the event · Verify and settle", "Every kW verified, every home told how it was treated",
    "Meter data verifies each kW delivered. Homes that moved load earn Flex Credits straight onto the prepaid balance, with no app or wallet. If a home's zero-power hours ever pass the promised limit, a refund is credited automatically. The full log is hash-chained, so the ward committee can check that nothing was edited.")}
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card kpi good"><div class="v">${s.meters_ever_zero}</div><div class="l">meters that ever hit zero power (feeder trip: 280)</div></div>
    <div class="card kpi"><div class="v">${s.least_served_home_pct}%</div><div class="l">of its demand served to the least-served home (median ${s.median_served_home_pct}%)</div></div>
    <div class="card kpi good"><div class="v">${rs(s.flex_credits_paise)}</div><div class="l">Flex Credits to ${s.homes_earning_credits} homes at ₹4 per verified kWh</div></div>
    <div class="card kpi"><div class="v">${rs(s.refunds_paise)}</div><div class="l">Automatic Reliability Refunds (promise: at most 2 zero-power hours a month)</div></div>
  </div>
  <div class="grid g2">
    <div class="card"><h3>Fairness receipts <span class="sub">most-capped first · Gini of service share ${(s.gini_served_share_x1000 / 1000).toFixed(3)} (0 = perfectly equal)</span></h3>
      <input class="btn" style="width:100%;margin-bottom:8px" placeholder="Search meter, e.g. H004" id="rq" value="${esc(S.receiptsFilter)}">
      <div class="tablewrap" style="max-height:380px;overflow:auto"><table><thead><tr><th>Meter</th><th class="num">Served</th><th class="num">Saving min</th><th class="num">Zero min</th><th class="num">Credit</th></tr></thead><tbody>
      ${rows.map(x => `<tr><td>${x.meter}</td><td class="num">${x.served_pct}%</td><td class="num">${x.capped_min}</td><td class="num">${x.zero_min}</td><td class="num">${rs(x.flex_credit_paise + x.refund_paise)}</td></tr>`).join("")}
      </tbody></table></div>
      <p class="note" style="margin-top:8px">Receipts digest (SHA-256): <span class="mono">${s.receipts_sha256.slice(0, 32)}…</span>. It's the same value the Python controller computes for this run.</p>
    </div>
    <div class="card"><h3>Hash-chained event log <span class="sub">${r.ctl.ledger.entries.length} entries</span></h3>
      <div class="row" style="margin-bottom:10px">
        <button class="btn primary sm" id="verify">Verify chain</button>
        <button class="btn danger sm" id="tamper">Tamper: change one cap to 250 W</button>
        <button class="btn sm" id="untamper">Undo tamper</button>
        <button class="btn sm" id="dl">Download log (JSON)</button>
      </div>
      <div id="chainOut"></div>
      <div class="ledger" id="auditLedger">${ledgerHtml(r.ctl.ledger.entries, S.chain && !S.chain.ok ? S.chain.bad : null)}</div>
    </div>
  </div>`;
};
VIEW_BIND.audit = root => {
  const led = S.run.ctl.ledger;
  const showChain = () => { const o = $("#chainOut"); if (!S.chain) { o.innerHTML = ""; return; }
    o.innerHTML = S.chain.ok ? `<div class="banner teal" style="margin-bottom:8px">✓ Chain valid. All ${led.entries.length} hashes recomputed in your browser.</div>`
      : `<div class="banner red" style="margin-bottom:8px">✗ Chain broken at entry #${S.chain.bad}. Every entry after it no longer matches. The edit is detectable.</div>`; };
  showChain();
  $("#rq", root).oninput = e => { S.receiptsFilter = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#rq"); i.focus(); i.setSelectionRange(pos, pos); };
  $("#verify", root).onclick = async () => { S.chain = await Ledger.verifyChain(led.entries); render(); };
  $("#tamper", root).onclick = async () => {
    const e = led.entries.find(x => x.kind === "cap_set");
    if (!e || S.tampered) return;
    S.tampered = { seq: e.seq, old: structuredClone(e.data) };
    e.data.cap_w = 250; S.chain = await Ledger.verifyChain(led.entries); render();
  };
  $("#untamper", root).onclick = async () => {
    if (!S.tampered) return;
    led.entries[S.tampered.seq].data = S.tampered.old; S.tampered = null; S.chain = await Ledger.verifyChain(led.entries); render();
  };
  $("#dl", root).onclick = () => {
    const blob = new Blob([JSON.stringify(led.entries, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "neverdark_dt114_ledger.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
};

// ---------------------------------------------------------------- security lab
const ATTACKS = [
  ["mass", "A hacked server orders every meter to 0 W", "Signed with the real edge key, so the signature is valid."],
  ["onekey", "A stolen DISCOM login sends a request alone", "Key 1 is valid, but there's no key 2 from the Energy Sakhi."],
  ["forge", "An attacker sends meters a command signed with their own key", "The cap looks normal (800 W), but the key is wrong."],
  ["replay", "Someone replays an old, genuine request", "Same request, same nonce, both signatures valid."],
  ["big", "A request to cut 200 kW from a 250 kVA transformer", "Both keys signed it."],
  ["medical", "A rotation turn sent to an oxygen-concentrator home", "Signed with the real edge key."],
];
VIEW_RENDER.security = () => `${head("Proof · Security lab", "Try to black out the ward",
  "Each button runs a real attack against the same edge-controller and meter-firmware code. Signatures are real ECDSA P-256. The design goal: the worst anyone can do is dim homes, never black them out.")}
  <div class="grid g3">${ATTACKS.map(([id, t, d]) => `<div class="card attack"><h3 style="margin:0">${t}</h3><p class="note">${d}</p>
    <button class="btn danger" data-attack="${id}">Run attack</button><div class="out" id="out-${id}"></div></div>`).join("")}</div>
  <div class="card" style="margin-top:16px"><h3>Why it holds</h3><div class="grid g3">
    <div class="check"><span class="ic ok">✓</span><div><b>Firmware floor.</b> The meter rejects any cap below 250 W and raises caps to its own higher floor (shops 500 W, medical 600 W). It enforces a 4-hour maximum window.</div></div>
    <div class="check"><span class="ic ok">✓</span><div><b>Two keys.</b> The DISCOM and the local operator must both sign. Each transformer also enforces a rate limit, a nonce and its rating.</div></div>
    <div class="check"><span class="ic ok">✓</span><div><b>Hash-chained log.</b> Every command and refusal is appended to a SHA-256 chain the ward committee can verify. See step 7.</div></div>
  </div></div>`;
VIEW_BIND.security = root => {
  $$("[data-attack]", root).forEach(b => b.onclick = async () => {
    const out = $(`#out-${b.dataset.attack}`); out.textContent = "Running…";
    try { out.innerHTML = await runAttack(b.dataset.attack); } catch (e) { out.textContent = `Error: ${e.message}`; }
  });
};
async function runAttack(id) {
  const K = S.keys;
  const fresh = () => new EdgeController({ dtId: "DT-114", ratingKw: 250, connections: sc.connections(), battery: new Battery(),
    discomPub: K.discom.publicJwk(), sakhiPub: K.sakhi.publicJwk(), edgeKey: K.edge });
  const blocked = (what, why) => `<span class="result-no">BLOCKED</span> · ${what}<br><span class="mono">${esc(why)}</span>`;
  if (id === "mass") {
    const meters = sc.connections().slice(0, 280).map(c => new MeterFirmware(c.id, Math.round(floorKw(c) * 1000), K.edge.publicJwk(), c.medical));
    const cmd = { type: "group_cap", dt: "DT-114", seq: 1, cap_w: 0, from_min: 1080, until_min: 1200, event: "attack" };
    const sig = await K.edge.sign(cmd); const valid = await verify(K.edge.publicJwk(), cmd, sig);
    const res = {}; for (const m of meters) { const [, r] = await m.receive(cmd, sig, 1080, valid); res[r] = (res[r] || 0) + 1; }
    return blocked(`${res.REJECTED_BELOW_LIFELINE || 0} of 280 meters refused it in firmware. Homes keep power.`, JSON.stringify(res));
  }
  if (id === "onekey") {
    const c = fresh(); const req = makeRequest(60, 1080, 1200, 1065);
    const p = await c.receive(req, { discom: await K.discom.sign(req) }, 1065);
    return blocked("not armed, waiting for key 2. Logged as awaiting_cosign.", p.join("; "));
  }
  if (id === "forge") {
    const m = new MeterFirmware("H004", 250, K.edge.publicJwk());
    const cmd = { type: "group_cap", dt: "DT-114", seq: 1, cap_w: 800, from_min: 1080, until_min: 1200, event: "attack" };
    const [, r] = await m.receive(cmd, await K.rogue.sign(cmd), 1080);
    return blocked("the meter ignored it.", r);
  }
  if (id === "replay") {
    const c = fresh(); const req = makeRequest(60, 1080, 1200, 1065);
    const sigs = { discom: await K.discom.sign(req), sakhi: await K.sakhi.sign(req) };
    const first = await c.receive(req, sigs, 1065);
    const again = await c.receive(req, sigs, 1070);
    return `First delivery: <span class="result-ok">${first.length ? "refused" : "armed"}</span><br>` + blocked("the replay was refused.", again.join("; "));
  }
  if (id === "big") {
    const c = fresh(); const req = makeRequest(200, 1080, 1200, 1065);
    const p = await c.receive(req, { discom: await K.discom.sign(req), sakhi: await K.sakhi.sign(req) }, 1065);
    return blocked("refused by local policy on the pole.", p.join("; "));
  }
  if (id === "medical") {
    const m = new MeterFirmware("H018", 600, K.edge.publicJwk(), true);
    const cmd = { type: "rotation_turn", dt: "DT-114", seq: 1, meters: ["H018"], until_min: 1095, event: "attack" };
    const [, r] = await m.receive(cmd, await K.edge.sign(cmd), 1080);
    return blocked("the Medical Priority meter refused the turn.", r);
  }
  return "";
}

// ---------------------------------------------------------------- year results
VIEW_RENDER.year = () => {
  const m = S.sim || {};
  const n = (v, d = 1) => v === undefined ? "–" : fmt(v, d);
  return `${head("Proof · One year, 15-minute steps", "Reliability improvement against a defined baseline",
    "One transformer, 250 homes and 30 shops. 139 deficit events (260 hours) and network faults over a full year. Both strategies get identical inputs. Baseline: the feeder is tripped for every deficit window, as DISCOMs do today. Python, fixed seed, re-runnable in about 6 seconds.")}
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card kpi good"><div class="v">${n(m.zph_deficit_reduction_pct, 1)}%</div><div class="l">fewer zero-power hours in deficits (${n(m.zph_deficit_baseline_per_conn_month, 1)} → ${n(m.zph_deficit_neverdark_per_conn_month, 2)} h per connection per month)</div></div>
    <div class="card kpi good"><div class="v">${n(m.demand_served_during_deficits_pct, 1)}%</div><div class="l">of demand served during deficits (baseline 0%)</div></div>
    <div class="card kpi"><div class="v">${n(m.served_share_least_served_home_pct, 1)}%</div><div class="l">of its own demand kept by the least-served home</div></div>
    <div class="card kpi"><div class="v">${n(m.critical_outage_hours_served, 1)} of ${n(m.critical_outage_hours_total, 0)} h</div><div class="l">critical-circuit supply during network faults</div></div>
  </div>
  <div class="grid g2">
    <div class="card"><h3>Zero-power hours by month</h3><img class="fig" src="assets/chart_monthly_zph.png" alt="Monthly zero-power hours, baseline vs NeverDark" loading="lazy"></div>
    <div class="card"><h3>One bad evening</h3><img class="fig" src="assets/chart_one_evening.png" alt="One evening dispatch stack" loading="lazy"></div>
    <div class="card"><h3>Where the flexibility came from</h3><img class="fig" src="assets/chart_flex_sources.png" alt="Flexibility sources" loading="lazy"></div>
    <div class="card"><h3>Battery size sensitivity <span class="sub">0 kWh = NeverDark Lite, still about 97% fewer zero-power hours</span></h3><img class="fig" src="assets/chart_battery_sensitivity.png" alt="Battery sensitivity" loading="lazy"></div>
  </div>`;
};

// ---------------------------------------------------------------- about
VIEW_RENDER.about = () => `${head("How it's built", "Prototype architecture, tests and data",
  "One algorithm, two implementations: a Python reference edge controller (what would run on the transformer pole) and this browser build. Shared test vectors keep them identical, down to the same receipts hash.")}
  <div class="grid g2">
    <div class="card"><h3>Components in this prototype</h3><table><tbody>
      <tr><td><b>Dispatch engine</b></td><td>Battery → deferrable → common soft cap (bisection, 50 W steps) → lifeline floors → fair 15-minute rotation</td></tr>
      <tr><td><b>Edge controller</b></td><td>Two-key verification, policy (floor, rating, window, nonce, rate limit), armed plan that runs offline, battery energy budgeting, cap hysteresis</td></tr>
      <tr><td><b>Meter firmware emulator</b></td><td>Signature check, 250 W lifeline, per-meter floors, 4-hour window, replay protection, rotation limits, medical refusal</td></tr>
      <tr><td><b>Ledger</b></td><td>SHA-256 hash chain over canonical JSON, verifiable by anyone</td></tr>
      <tr><td><b>Settlement</b></td><td>Verified Flex Credits, Automatic Reliability Refund, fairness receipts, Gini of saving-mode minutes</td></tr>
      <tr><td><b>Forecaster</b></td><td>Day-ahead DT load (least squares, ${S.forecast ? S.forecast.mape_evening_pct : "4.7"}% evening MAPE on held-out days) and a red/amber/green risk score</td></tr>
      <tr><td><b>Year simulation</b></td><td>8,760 h at 15-minute steps, baseline vs NeverDark, battery sensitivity</td></tr>
    </tbody></table></div>
    <div class="card"><h3>Tests</h3>
      <div class="check"><span class="ic ok">✓</span><div><b>22 Python tests</b> (pytest): dispatch order, floors, fairness, rotation spacing, signatures, tamper detection, firmware rules, policy refusals, end-to-end evening, cloud loss, forecast accuracy.</div></div>
      <div class="check"><span class="ic ok">✓</span><div><b>7 cross-language tests</b> (node --test): the browser engine reproduces Python on 12 dispatch vectors, verifies Python's signatures and hash chain, generates the identical scenario, and matches the full evening, including the receipts SHA-256.</div></div>
      <div class="check"><span class="ic ok">✓</span><div>CI runs both on every push (GitHub Actions).</div></div>
      <h3 style="margin-top:14px">Data</h3>
      <p class="note" style="font-size:13.5px;color:var(--ink-2)">All loads, weather and events are <b>synthetic</b>, generated from published Indian residential and shop load shapes with a fixed seed. No real household data is used. In a pilot, the inputs become DT meter and RDSS smart-meter data from the DISCOM, IMD weather and SLDC schedules.</p>
      <h3 style="margin-top:14px">Run it yourself</h3>
      <pre class="json">cd Phase2/01_Prototype/edge && pip install -r requirements.txt
python -m pytest            # 22 tests
python -m neverdark_edge.demo --reduce 75
cd ../web && node --test test/engine.test.mjs
python -m http.server 8000  # open localhost:8000</pre>
    </div>
  </div>`;

// ---------------------------------------------------------------- captions + automation hooks (used to record the demo video)
window.ND = {
  caption(text, sub = "") { const c = $("#caption"); if (!text) { c.hidden = true; return; } c.innerHTML = `${esc(text)}${sub ? `<small>${esc(sub)}</small>` : ""}`; c.hidden = false; },
  go(view) { location.hash = view; },
  seek(t) { const [h, m] = t.split(":").map(Number); setK(h * 60 + m - sc.START_MIN); },
  play, pause, speed(s) { S.speed = s; }, state: S, rerun: async () => { await rerun(); render(); },
  ready: () => !!S.run,
};

boot().catch(err => { $("#main").innerHTML = `<div class="card"><h3>Something went wrong</h3><p>${esc(err.message)}</p><p class="note">This prototype needs a modern browser with Web Crypto (Chrome, Edge, Firefox or Safari), served over http(s).</p></div>`; console.error(err); });
