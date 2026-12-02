# NeverDark demo video: script and voice-over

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
