# NeverDark: Dim, Don't Drop
Team Zynq · Schneider Electric Hackathon 2026 · Challenge 3: Grid Reliability and Renewable Intermittency

**Dim, don't drop:** when renewable supply falls short, the DISCOM sends each transformer a flex request instead of tripping the feeder. A shared community battery, load moved to solar hours and soft caps on smart meters absorb it, and no home goes below a 250 W lifeline.

**Live demo:** https://pranav-1307.github.io/Zynq_NeverDark/ · **Demo video:** https://youtu.be/cedRfH-q3SA

```
Phase1/                         Round 1: idea submission
  01_Title_and_Description/     title + 500-word description
  02_Solution_Writeup/          detailed write-up (PDF, DOCX)
  03_Architecture/              system diagram: data, energy and money flows
  04_Design_Artefacts/          wireframes, process and service design, data model, SMS/IVR scripts
  05_Simulation/                one-year simulation (Python) and results
  06_Unit_Economics/            cost and payback workbook
  07_Presentation/              round 1 deck (PPTX, PDF)
Phase2/                         Phase 2: working prototype
  01_Prototype/                 edge controller (Python), web control room (JS), shared test vectors
  02_Prototype_Architecture/    prototype architecture diagram
  03_Presentation/              phase 2 deck, 15 slides (PDF; source deck.html)
  04_Demo_Video/                demo video with voice-over
  05_Changeover_Circuit/        interlocked grid / community-battery changeover at each home
  06_Screenshots/               prototype screenshots
  07_Expert_Validation/         signed opinion of a serving TNEB engineer (26 years)
```

## Phase 2: working prototype

| What | Where |
|---|---|
| Web control room (DISCOM, Energy Sakhi, transformer live, household SMS in English + Hindi or 6 regional languages, outage mode with a live interlocked changeover circuit, audit, security lab) | `Phase2/01_Prototype/web/` (static, no build step) |
| Edge controller (dispatch engine, two-key ECDSA, meter firmware, hash-chained ledger, settlement, forecaster) | `Phase2/01_Prototype/edge/neverdark_edge/` |
| Tests: 22 Python + 7 cross-language (browser = Python, shared vectors) | `Phase2/01_Prototype/edge/tests/`, `web/test/`, `vectors/` |

### Run it
```
cd Phase2/01_Prototype/edge
pip install -r requirements.txt
python -m pytest                              # 22 tests
python -m neverdark_edge.demo --reduce 75     # one deficit evening on DT-114
python -m neverdark_edge.forecast             # forecaster backtest

cd ../web
node --test test/engine.test.mjs              # 7 cross-checks against Python
python -m http.server 8000                    # open http://localhost:8000
```

### Prototype results (DT-114, 280 connections, 18:00–20:00, synthetic loads)
| Shortfall | Zero-power connection-hours | Least-served home |
|---|---|---|
| Feeder trip (baseline) | 560 | 0% |
| NeverDark 75 kW | 0 | 95% |
| NeverDark 100 kW | 0 | 35% |
| NeverDark 130 kW | 61 (−89%) | 18% |
| NeverDark Lite (no battery) 75 kW | 18.5 (−97%) | 26% |

## Phase 1: headline results (simulation, one transformer, one year)

- Zero-power hours during supply deficits: **21.7 → 0.01 h per connection per month** (99.9% lower) vs feeder tripping
- Share of demand served during deficits: **0% → 92.9%**; least-served home keeps 78% of its demand
- Software-only NeverDark Lite (no battery): still **~97% fewer** zero-power hours
- Hub capex ₹18.3 lakh per transformer; payback **~3.9 years** with a DISCOM availability fee and 50% capex grant; household pays **₹30/month**

```
cd Phase1/05_Simulation
pip install numpy pandas matplotlib
python neverdark_sim.py        # writes results/ in a few seconds
```
All assumptions are at the top of `neverdark_sim.py` (seed 2026). Inputs are synthetic; replace with DISCOM transformer and smart-meter data for a field result. In `Phase1/06_Unit_Economics/`, blue cells in the `Inputs` sheet are assumptions; change any and every sheet recalculates.
