# NeverDark demo video: script and voice-over

**Recommended upload: `NeverDark_Demo_Narrated.mp4`** (4 min 20 s, captions plus an English voice-over). The voice is generated with the open-source Kokoro text-to-speech model. Where a line runs longer than its caption, the video holds that frame, so voice and screen stay in sync.
`NeverDark_Demo.mp4` (3 min 18 s) is the same recording with captions only and no audio.

## Narration (as spoken in the narrated video)

If you prefer your own voice, read these lines. Each starts when its caption appears.

| # | Caption appears (silent version) | Narration |
|---|---|---|
| 1 | 0:01 | NeverDark: dim, don't drop. We are Team Zynq, for Challenge 3, grid reliability. |
| 2 | 0:05 | When renewable supply falls short, DISCOMs trip whole feeders, and every home goes dark. Tonight, transformer D T 114 faces a 75 kilowatt shortfall, from 6 to 8 PM. |
| 3 | 0:11 | A feeder trip would leave 280 homes and shops dark: 560 zero-power connection-hours. With NeverDark, it's zero. Everything you see is computed live by our working controller. |
| 4 | 0:18 | Step 1, the day before. A day-ahead forecast, with under 5 percent evening error, flags a red risk. |
| 5 | 0:25 | At 1:30 PM, homes get a grid weather SMS, in Tamil or English. Half of them move pumps and washing to the afternoon, about 18 kilowatts less at peak. |
| 6 | 0:33 | Step 2. Instead of tripping the feeder, the DISCOM splits its 330 kilowatt cut across six transformers. D T 114 gets 75. |
| 7 | 0:39 | The old way: 1,455 homes at zero, for two hours. |
| 8 | 0:44 | The request is signed with key 1, using real ECDSA cryptography. Key 1 alone cannot cap a single meter. |
| 9 | 0:50 | Step 3. The Energy Sakhi, a women's self-help group member who runs the hub, checks local policy: the lifeline floor, the transformer rating, and Medical Priority homes. |
| 10 | 0:57 | She co-signs with key 2, and only now is the plan armed. It runs on the pole, even if the cloud goes down. |
| 11 | 1:03 | Step 4. Every minute, the edge controller uses the hub battery first, then deferrable loads, then one common soft cap. Never below 250 watts per home. |
| 12 | 1:09 | Blue is the battery, yellow the paused e-rickshaw bay and pumps, purple the soft cap. Demand stays under the red line the DISCOM allows. |
| 13 | 1:16 | No meter ever goes to zero. The cap starts at 800 watts and relaxes, so lights, fans and phone charging stay on everywhere. |
| 14 | 1:24 | Compare that with today: a feeder trip leaves all 280 meters at zero. |
| 15 | 1:31 | Make the shortfall much deeper, 130 kilowatts. Caps fall to the 250 watt lifeline, and only then do short, fair rotation turns begin. Zero-power hours still fall by 89 percent. |
| 16 | 1:39 | Every decision is signed and written to a hash-chained log. |
| 17 | 1:45 | Step 5. Households need no smartphone: a 200 rupee Mood Light, SMS, and a free voice line. |
| 18 | 1:52 | Can I run my mixer now? The voice line answers from this home's live cap. |
| 19 | 1:59 | Messages come in Tamil, and after the event, a fairness receipt with Flex Credits. |
| 20 | 2:07 | Step 6. In a real network fault, the hub isolates itself, and keeps the clinic fridge, street lights and phone charging on. |
| 21 | 2:14 | When power returns, homes come back in staggered groups, so the surge stays within the transformer's rating. |
| 22 | 2:21 | Step 7: verify and settle. No meter went dark, and 117 homes earned Flex Credits. |
| 23 | 2:27 | Anyone can verify the log. Every hash is recomputed in the browser. |
| 24 | 2:32 | Change a single past cap, and the chain breaks at that entry. |
| 25 | 2:45 | Our security lab runs six real attacks against the same code, and every one is blocked. A hacked server ordering zero watts is refused by the meter itself. The worst case is dimming, never a blackout. |
| 26 | 2:53 | Over a full simulated year, NeverDark cuts zero-power hours by 99.9 percent, and serves 92.9 percent of demand during deficits. |
| 27 | 3:01 | One algorithm, two runtimes: a Python edge controller and this browser app, with 29 automated tests that prove they agree. |
| 28 | 3:09 | NeverDark: dim, don't drop. Clean power, dependable, neighbourhood by neighbourhood. Thank you. |

To rebuild the narrated video: `cd voiceover`, put `kokoro.onnx` and `voices.bin` (from the kokoro-onnx GitHub releases, model-files-v1.0) in `voiceover/tts/`, `pip install kokoro-onnx soundfile`, then `python synth.py af_heart 1.05 && python build.py`.

## Original caption script

`NeverDark_Demo.mp4` is a 3 min 18 s screen recording of the live prototype with on-screen captions. It has no audio.
You can upload it as it is, or record a voice-over by reading the lines below (each line matches the caption on screen at that time).

**Upload:** YouTube → Unlisted (or Google Drive → Anyone with the link). Paste the link into portal question 8.

**Optional, to narrate:** open the video in any editor (CapCut, Clipchamp, iMovie, DaVinci Resolve), record the lines below on a phone, drop the audio on the timeline, and export.

| Time | On screen | Say (voice-over) |
|---|---|---|
| 0:01 | NeverDark: dim, don't drop | NeverDark: dim, don't drop. Team Zynq · Schneider Electric Hackathon 2026 · Challenge 3: Grid Reliability. |
| 0:06 | When renewable supply falls short, DISCOMs trip whole feeders and every home goes dark | When renewable supply falls short, DISCOMs trip whole feeders and every home goes dark. Tonight, transformer DT-114 faces a 75 kW shortfall from 18:00 to 20:00. |
| 0:11 | Feeder trip: 280 homes and shops dark, 560 zero-power connection-hours. NeverDark: zero | Feeder trip: 280 homes and shops dark, 560 zero-power connection-hours. NeverDark: zero. Everything here is computed live in the browser by our working edge controller. |
| 0:18 | Step 1, the day before: forecast the gap | Step 1, the day before: forecast the gap. Day-ahead load forecast for DT-114 (4.7% evening error) plus the state's evening margin give a RED risk. |
| 0:25 | At 13:30, 250 homes get a "grid weather" SMS in Tamil or English | At 13:30, 250 homes get a "grid weather" SMS in Tamil or English. Half of them move pumps, washing and ironing to the afternoon: about 18 kW less in the evening. |
| 0:33 | Step 2, 17:45: the DISCOM issues flex requests instead of tripping the feeder | Step 2, 17:45: the DISCOM issues flex requests instead of tripping the feeder. The feeder's 330 kW cut is split across 6 transformers by verified flexibility. DT-114 gets 75 kW. |
| 0:39 | The old way: 1,455 homes on this feeder at zero for two hours | The old way: 1,455 homes on this feeder at zero for two hours. |
| 0:44 | The request is signed in the browser with key 1 (real ECDSA P-256) | The request is signed in the browser with key 1 (real ECDSA P-256). Key 1 alone cannot cap a single meter. |
| 0:51 | Step 3, 17:50: the Energy Sakhi, a women's self-help-group member who runs the hub, checks local policy | Step 3, 17:50: the Energy Sakhi, a women's self-help-group member who runs the hub, checks local policy. Lifeline floor, transformer rating, time window, rate limit, Medical Priority homes. |
| 0:57 | She co-signs with key 2. Only now does the edge controller arm the plan | She co-signs with key 2. Only now does the edge controller arm the plan. The armed plan runs on the pole even if the cloud goes down. |
| 1:04 | Step 4, 18:00 to 20:00: the edge controller on the transformer pole | Step 4, 18:00 to 20:00: the edge controller on the transformer pole. Every minute: hub battery first, then deferrable loads, then one common soft cap. Never below 250 W per home. |
| 1:10 | Battery (blue), paused e-rickshaw bay and pumps (yellow), soft cap (purple), load moved to the afternoon (orange) | Battery (blue), paused e-rickshaw bay and pumps (yellow), soft cap (purple), load moved to the afternoon (orange). The dashed red line is what the DISCOM allows. Demand stays under it. |
| 1:17 | No meter ever goes to zero. The common cap starts at 800 W and relaxes as the evening goes on | No meter ever goes to zero. The common cap starts at 800 W and relaxes as the evening goes on. Lights, fans, TV and phone charging stay on in every home. |
| 1:25 | Compare with today: the feeder trip leaves all 280 meters at zero | Compare with today: the feeder trip leaves all 280 meters at zero. |
| 1:31 | Make the shortfall much deeper, 130 kW: caps go down to the 250 W lifeline | Make the shortfall much deeper, 130 kW: caps go down to the 250 W lifeline. Only then do short, fair 15-minute rotation turns start. Zero-power hours still fall by 89%. |
| 1:39 | Every decision is signed and written to a hash-chained log | Every decision is signed and written to a hash-chained log. The 280 meter tiles show which homes are in saving mode right now. |
| 1:46 | Step 5: households need no smartphone | Step 5: households need no smartphone. A ₹200 Mood Light, SMS, and a free voice line, shown here for one real meter from tonight's run. |
| 1:53 | "Can I run my mixer now?" The voice line answers from this home's live cap and use | "Can I run my mixer now?" The voice line answers from this home's live cap and use. |
| 1:59 | Messages in Tamil, and after the event a fairness receipt with Flex Credits on the prepaid meter | Messages in Tamil, and after the event a fairness receipt with Flex Credits on the prepaid meter. |
| 2:08 | Step 6: in a real network fault the hub isolates itself and never back-feeds the street | Step 6: in a real network fault the hub isolates itself and never back-feeds the street. The battery keeps the clinic fridge, anganwadi, street lights and phone charging on. |
| 2:14 | When power returns, homes come back in staggered groups | When power returns, homes come back in staggered groups. This keeps the cold-load surge within the transformer rating. |
| 2:21 | Step 7: verify and settle | Step 7: verify and settle. Zero meters ever dark, Flex Credits for 117 homes, automatic refunds if a promise is broken. |
| 2:27 | Anyone can verify the log. All hashes are recomputed in the browser | Anyone can verify the log. All hashes are recomputed in the browser. |
| 2:32 | Change a single past cap and the chain breaks at that entry. Edits are detectable | Change a single past cap and the chain breaks at that entry. Edits are detectable. |
| 2:45 | Security lab: six real attacks against the same code, and every one is blocked | Security lab: six real attacks against the same code, and every one is blocked. A hacked server ordering 0 W is refused by the meter firmware itself. The worst case is dimming, never a blackout. |
| 2:54 | Over a full simulated year: 99.9% fewer zero-power hours than feeder tripping | Over a full simulated year: 99.9% fewer zero-power hours than feeder tripping. 92.9% of demand served during deficits. Even software-only NeverDark Lite cuts them by about 97%. |
| 3:01 | One algorithm, two runtimes: a Python edge controller and this browser app | One algorithm, two runtimes: a Python edge controller and this browser app. 29 automated tests, including cross-checks that both give identical results. Open code on GitHub. |
| 3:09 | NeverDark: dim, don't drop. Clean power, dependable, neighbourhood by neighbourhood | NeverDark: dim, don't drop. Clean power, dependable, neighbourhood by neighbourhood. Live demo: pranav-1307.github.io/Zynq_NeverDark · Code: github.com/Pranav-1307/Zynq_NeverDark. |

## To re-record the video yourself

```
cd 07_Prototype/web && python -m http.server 8765   # terminal 1
node 08_Phase2_Submission/record_demo.cjs            # terminal 2 (needs: npm i playwright)
```
The recorder drives the app, shows the captions and saves a .webm. Convert it with ffmpeg: `ffmpeg -i in.webm -c:v libx264 -crf 22 -pix_fmt yuv420p out.mp4`.
