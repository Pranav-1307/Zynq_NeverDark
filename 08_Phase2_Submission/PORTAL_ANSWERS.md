# NeverDark: Phase 2 portal answers (copy and paste)

Form: Yuva Yodha Energy Tech Hackathon 2026, **Phase 2: Prototype Details** (20 questions). Deadline: **7 Dec 2026, 11:59 PM IST**.
Items marked **[YOU]** can only be done by the team.

---

### 1. Project Name
NeverDark: Dim, Don't Drop — Transformer-Level Flexibility that Keeps Every Home Powered Through Renewable Gaps

### 2. Prototype stage
**Working Software**

### 3. What the prototype does, with the key features built
NeverDark replaces feeder load-shedding with "dimming". When renewable supply falls short, the DISCOM sends each distribution transformer a signed flex request ("DT-114: reduce 75 kW, 18:00–20:00"). An edge controller on the transformer meets it locally, minute by minute, in a fixed published order: shared hub battery → pause deferrable loads (e-rickshaw bay, pumps) → one common soft cap on all prepaid smart meters, lowered in 50 W steps → never below a 250 W lifeline per home. Only if still short, fair 15-minute rotation turns, never for Medical Priority homes.

What we built and tested:
- **Edge controller (Python)**: two-key verification (DISCOM + local Energy Sakhi, real ECDSA P-256), local policy (lifeline floor, ≤60% of rating, ≤4 h window, nonce, 3 requests/day), the dispatch engine, signed broadcast commands to meters, a SHA-256 hash-chained log, and settlement. Once armed, it finishes the event even if the cloud link drops.
- **Smart-meter firmware emulator**: rejects any cap below 250 W, unsigned or replayed commands, windows over 4 h, and rotation turns for medical homes. It raises caps to each meter's own floor (shop 500 W, medical 600 W).
- **Control-room web app** (runs in any browser), with 7 views covering one deficit evening: day-ahead forecast and SMS advisory → DISCOM splits the feeder cut and signs → Energy Sakhi checks policy and co-signs → live transformer view with 280 meters → household view (Mood Light, Tamil/English SMS, "Ask the Grid" IVR) → outage mode (islanded critical circuit, staggered restoration) → settlement and audit (Flex Credits, refunds, fairness receipts, tamper detection). Plus a **security lab** that runs 6 real attacks.
- **Day-ahead forecaster** (4.7% evening MAPE) and a **one-year simulation** against the feeder-trip baseline.
- **29 automated tests**, including cross-checks proving the browser engine and the Python controller give identical results.

### 4. Solution architecture or flow diagram (upload)
Upload: `02_Architecture/phase2/NeverDark_Prototype_Architecture.pdf` (or the `.png`).

### 5. Technologies used
- **Languages**: Python 3, JavaScript (ES modules), HTML/CSS, SVG.
- **Edge controller**: NumPy; `cryptography` (ECDSA P-256 / SHA-256); pytest.
- **Web app**: no framework or build step. Web Crypto API for signing and hashing; hand-built SVG charts; works offline.
- **Simulation and analytics**: pandas, Matplotlib. Least-squares forecaster (time-of-day harmonics, temperature, cloud cover, day type).
- **DevOps and cloud**: GitHub Actions (CI on every push), GitHub Pages (hosting the live demo).
- **AI/ML**: an explainable regression forecaster for transformer load and deficit risk. The interface allows swapping in gradient boosting or the DISCOM's own forecaster.
- **Hardware (for the pilot)**: the existing RDSS prepaid smart meter's load-limit relay (no new device per home), second-life LFP battery (120 kWh), 50 kW bidirectional inverter, interlocked isolation switch, single-board edge computer, ₹200 three-LED Mood Light.

### 6. Third-party integrations or APIs used, if any
Used in the prototype: the browser's Web Crypto API, the Python `cryptography` library, NumPy/pandas/Matplotlib, GitHub Actions and GitHub Pages, Google Fonts. No paid APIs.
Designed integration points for the pilot (stubbed with synthetic data today): Schneider Electric **EcoStruxure ADMS/DERMS** (feeder-level shortfall in, transformer hubs as dispatchable resources out); the RDSS smart-meter head-end (DLMS/COSEM load-limit commands and 15-min reads); SLDC day-ahead schedules; IMD weather; an SMS/IVR telecom gateway.

### 7. Data used: source, and whether it's real, sample or simulated
**Simulated.** All loads, events and weather are synthetic and generated with fixed seeds, so every result can be reproduced:
- 250 homes and 30 shops on one transformer, with load shapes based on typical Indian residential and shop profiles (morning and evening peaks, summer uplift), lognormal household sizes and appliance noise.
- One year at 15-minute steps with 139 renewable-deficit events (260 h) and random network faults; one evening at 1-minute steps for the live prototype.
- 120 days of synthetic transformer history with temperature and cloud cover for the forecaster.

No real household data is used. In a pilot, the inputs become DISCOM transformer-meter and RDSS smart-meter data, SLDC schedules and IMD weather. Unit-economics prices are planning estimates.

### 8. Demo video link, 3–5 minutes  **[YOU]**
Upload `NeverDark_Demo.mp4` (3 min 18 s, captioned) to YouTube as **Unlisted**, or to Google Drive with "Anyone with the link can view", and paste the link here. A voice-over script is in `DEMO_VIDEO_SCRIPT.md` if you want to narrate it.

### 9. Live demo, app or website link, if any
https://pranav-1307.github.io/Zynq_NeverDark/
(Goes live after the PR is merged and GitHub Pages is switched on: repo Settings → Pages → Source: GitHub Actions.)

### 10. Source code repository link
https://github.com/Pranav-1307/Zynq_NeverDark (prototype in `07_Prototype/`)

### 11. Presentation deck upload (PDF, max 15 slides)
Upload: `06_Presentation/phase2/NeverDark_Phase2_Deck.pdf` (15 slides).

### 12. Screenshots or photos of the prototype (zip)
Upload: `08_Phase2_Submission/NeverDark_Prototype_Screenshots.zip` (18 screenshots).

### 13. The problem today, with numbers or evidence where possible
As solar grows, supply falls at sunset just as household demand peaks, and clouds cut it without warning. When a state runs short, the DISCOM's practical response is to trip entire 11 kV feeders in rotation. Thousands of homes and shops go to zero at once, with no warning, no priority for medical devices, and a cold-load surge when power returns.
- In our baseline simulation of feeder tripping, each connection spends **21.7 zero-power hours a month** during deficit events.
- Essentials (a light, a fan, a phone charger and a shop freezer) need only **150–300 W**, yet low-income homes lose **100%** of supply.
- Shedding is decided at feeder level with **no visibility below the substation**. Private backup (inverters, diesel) is only for those who can pay.
- Yet India already has the lever: **7.24 crore smart meters installed (30 June 2026)** with remote load-limit relays, and **≥20% cheaper solar-hour ToD tariffs** that reward shifting.

### 14. Results achieved or expected, and how they were measured (test, simulation, user trial)
Measured by **simulation and automated tests** (no field trial yet), always against a defined baseline: the feeder is tripped for the whole deficit window, with identical inputs for both strategies.
- **Prototype, one evening on DT-114 (280 connections, 75 kW shortfall, 18:00–20:00, minute steps):** zero-power connection-hours fall from **560 to 0**. Every home keeps lights and fans on. The least-served home still gets **95%** of its demand. The 75 kW was covered by 17.8 kW pre-shifted load, 39.7 kW battery, 14.9 kW paused deferrable loads and 3.3 kW soft caps.
- **Stress tests:** 100 kW still gives 0 zero-power hours. 130 kW gives −89% versus the feeder trip. Software-only NeverDark Lite (no battery) at 75 kW gives −97%. If the cloud link is lost mid-event, the result is identical.
- **One-year simulation (15-minute steps, 139 deficit events):** **99.9% fewer zero-power hours** (21.7 → 0.01 h per connection per month). **92.9%** of demand served during deficits (baseline 0%). The least-served home keeps **77.7%**. The critical circuit was supplied for **39.5 of 44 h** of network faults.
- **Security:** 6 attack scenarios blocked (mass 0 W command, single key, forged key, replay, oversize cut, medical rotation). Ledger tampering is detected.
- **Engineering:** 22 Python tests and 7 cross-language tests pass in CI. Forecaster: 4.7% evening MAPE on 21 held-out days.

### 15. Key success metric and the improvement shown
**Zero-Power Hours (ZPH) per connection per month during supply deficits.** It's a household-level reliability index that feeder averages hide.
Improvement: **21.7 → 0.01 h (−99.9%)** over a simulated year. In the live prototype evening, **560 → 0** zero-power connection-hours for a 75 kW shortfall. Supporting metrics: share of demand served in deficits (0% → 92.9%) and the least-served home's share (77.7%).

### 16. Cost to build the prototype, and estimated cost to scale
- **Prototype:** ₹0 in licences, cloud or hardware. It uses open-source Python and JavaScript and GitHub's free CI and hosting, built with team time.
- **Scale, NeverDark Lite (software only):** ≈₹56,000 of Mood Lights per 280-connection transformer (₹200 each) plus about ₹2,400/month in software and data fees. It uses meters the DISCOM is already installing.
- **Scale, full hub per transformer:** ≈**₹18.3 lakh** capex (≈₹6,520 per connection): second-life LFP battery ₹8.4 L, inverter ₹4 L, edge controller, protection and enclosure ₹3 L, civil works ₹1.5 L, e-rickshaw bay ₹0.8 L, Mood Lights ₹0.56 L.
- Rollout plan: Lite everywhere meters communicate, with hubs only at the 10–20% most-stressed transformers.

### 17. Business model or revenue/cost model, if any
A women's self-help group (SHG) owns and runs each hub as a micro-enterprise. Revenue per hub per month: e-rickshaw charging margin ≈₹10,800; DISCOM payment for shifted energy ≈₹7,035; household lifeline fee ₹30/month (≈₹1/day, BPL homes free) ≈₹7,500; shop business-continuity fee ≈₹4,500. Costs: Energy Sakhi stipend, electrician, software fee and insurance. Net operating income ≈**₹14,435/month**. With a DISCOM availability fee (₹1,500/kW-year) and a 50% capex grant, payback is ≈**3.9 years**, within the battery's life. The DISCOM gains ≈₹64,000/year net per hub from avoided peak purchases and deferred transformer upgrades. The technology partner earns an annual platform fee.

### 18. Plan for next steps: who will use it and how it will be rolled out
Users: DISCOM control-room engineers (key 1), SHG Energy Sakhis (key 2), households and shops (SMS, IVR, Mood Light), ASHA workers (Medical Priority Pass) and ward committees (fairness review).
1. **Months 0–3, lab with a DISCOM:** connect to the RDSS meter head-end API for load-limit commands, run the edge controller on a pole-mounted single-board computer, and test on 10 real meters.
2. **Months 3–9, ward pilot:** Lite on 5 transformers plus 1 hub in a ward with communicating meters (~1,200 homes), under a regulatory sandbox. KPIs: ZPH, deficits met without a trip, complaints, credits paid.
3. **Years 1–2, district:** Lite across a feeder cluster, hubs at the 10–20% most-stressed transformers, integrated beneath EcoStruxure ADMS/DERMS.
4. **Year 3+, state:** a standard module through AMI providers and ADMS vendors, with a regulated flex tariff.

### 19. Broader impact (social, environmental, or economic), if any
- **Social:** no home goes dark during renewable shortfalls. Medical devices, children's study hours (Exam Mode) and heat protection (Heatwave Shield) are prioritised. Access needs no smartphone or literacy. Women's SHGs run and earn from the hubs.
- **Environmental:** dimming makes higher solar shares acceptable to DISCOMs, shifts demand into solar hours, avoids diesel backup, and gives EV batteries a second life.
- **Economic:** it protects small shops' livelihoods, defers transformer upgrades and peak power purchases for DISCOMs, and costs a household about ₹1/day, against ~₹15,000 for a home inverter.

### 20. Schneider Electric Talent Community Registration  **[YOU]**
Every team member registers at https://careers.se.com/event-5999/talentcommunity/form?lang=en-US, then ticks the confirmation box.
