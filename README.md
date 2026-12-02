# NeverDark — Submission Package
Schneider Electric Hackathon · Grid Reliability — Renewable Intermittency

## Phase 2: working prototype

**Live demo:** https://pranav-1307.github.io/Zynq_NeverDark/ · **Prototype stage:** working software · **Demo video:** `08_Phase2_Submission/NeverDark_Demo.mp4`

| Phase 2 item | Where |
|---|---|
| Web control room (DISCOM, Energy Sakhi, transformer live, household, outage, audit, security lab) | `07_Prototype/web/` (static, no build step) |
| Edge controller reference implementation (dispatch engine, two-key ECDSA, meter firmware, hash-chained ledger, settlement, forecaster) | `07_Prototype/edge/neverdark_edge/` |
| Tests: 22 Python + 7 cross-language (browser = Python, shared vectors) | `07_Prototype/edge/tests/`, `07_Prototype/web/test/`, `07_Prototype/vectors/` |
| Prototype architecture diagram | `02_Architecture/phase2/NeverDark_Prototype_Architecture.pdf` (+ `.png`) |
| Phase 2 deck, 15 slides | `06_Presentation/phase2/NeverDark_Phase2_Deck.pdf` (source: `deck.html`) |
| Screenshots | `08_Phase2_Submission/screenshots/` |
| Portal answers, video script | `08_Phase2_Submission/PORTAL_ANSWERS.md`, `DEMO_VIDEO_SCRIPT.md` |

### Run it
```
# Python edge controller
cd 07_Prototype/edge
pip install -r requirements.txt
python -m pytest                              # 22 tests
python -m neverdark_edge.demo --reduce 75     # one deficit evening on DT-114
python -m neverdark_edge.forecast             # forecaster backtest

# Browser control room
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

---

## Round 1 package

**Dim, don't drop:** when renewable supply falls short, the DISCOM sends each transformer a flex request instead of tripping the feeder. A shared second-life battery, load moved to solar hours and soft caps on prepaid smart meters absorb it, and no home goes below a 250 W lifeline.

## What is in this folder (mapped to the brief)

| Item | File(s) |
|---|---|
| Project title + 500-word description | `00_Title_and_Description/` (.docx and .txt) |
| Presentation (12 slides, light framed theme, speaker notes) | `06_Presentation/NeverDark_Presentation.pptx` (+ PDF) |
| Detailed solution write-up (how it works, assumptions, why it suits India) | `01_Solution_Writeup/NeverDark_Solution_Writeup.pdf` and `.docx` |
| System / architecture diagram with data, energy and money flows | `02_Architecture/NeverDark_Architecture.png` (also `.svg`, `.pdf`) |
| Supporting design artefacts (wireframes, process and service design, data model) | `03_Design_Artefacts/NeverDark_Design_Artefacts.pdf`, individual PNGs, `SMS_IVR_Message_Scripts.docx` (Tamil + English) |
| Software prototype / simulation | `04_Simulation/neverdark_sim.py` |
| Measurable reliability improvement vs a defined baseline | `04_Simulation/results/` (CSV + charts), write-up section 7 |
| Ownership, O&M model and unit economics | Write-up sections 9–10, `05_Unit_Economics/NeverDark_Unit_Economics.xlsx` |

## Headline results (simulation, one transformer, one year)

- Zero-power hours during supply deficits: **21.7 → 0.01 h per connection per month** (99.9% lower) vs feeder tripping
- Share of demand served during deficits: **0% → 92.9%**; least-served home keeps 78% of its demand
- Software-only NeverDark Lite (no battery): still **~97% fewer** zero-power hours
- Hub capex ₹18.3 lakh per transformer; payback **~3.9 years** with a DISCOM availability fee and 50% capex grant; household pays **₹30/month**

## Re-running the simulation

```
cd 04_Simulation
pip install numpy pandas matplotlib
python neverdark_sim.py        # writes results/ in a few seconds
```
All assumptions are at the top of `neverdark_sim.py` (seed 2026). Inputs are synthetic; replace with DISCOM transformer and smart-meter data for a field result.

## The workbook
Blue cells in the `Inputs` sheet are assumptions; change any and every sheet recalculates. Battery throughput is read from the `Simulation Results` sheet.

## Before you submit — fill in
- Team name and institution on the write-up cover (`[Team name] · [Institution]`)
- Have a native speaker check the Tamil scripts
- Replace placeholder phone numbers (1800-XXX-…) and the transformer-upgrade cost placeholder in the workbook
- Prices are planning estimates; replace with vendor quotes where you can
