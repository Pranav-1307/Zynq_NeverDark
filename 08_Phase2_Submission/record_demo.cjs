const { chromium } = require('playwright');
const OUT = process.env.OUT || '.';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: OUT, size: { width: 1440, height: 900 } } });
  const p = await ctx.newPage();
  const log = [];
  const t0 = Date.now();
  await p.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const c = document.createElement('div');
      c.style.cssText = 'position:fixed;z-index:9999;width:22px;height:22px;border-radius:50%;background:rgba(245,158,11,.85);border:3px solid #fff;box-shadow:0 0 0 2px rgba(15,23,42,.5);pointer-events:none;transform:translate(-50%,-50%);left:-50px;top:-50px;transition:transform .12s';
      document.body.appendChild(c);
      addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
      addEventListener('mousedown', () => { c.style.transform = 'translate(-50%,-50%) scale(.7)'; }, true);
      addEventListener('mouseup', () => { c.style.transform = 'translate(-50%,-50%) scale(1)'; }, true);
    });
  });
  const wait = ms => p.waitForTimeout(ms);
  const cap = async (text, sub = '', hold = 3500) => { log.push({ t: (Date.now() - t0) / 1000, text, sub }); await p.evaluate(([a, b]) => ND.caption(a, b), [text, sub]); await wait(hold); };
  const move = async sel => { const el = p.locator(sel).first(); await el.scrollIntoViewIfNeeded(); const bb = await el.boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 18 }); await wait(250); return bb; };
  const click = async sel => { await move(sel); await p.mouse.down(); await wait(80); await p.mouse.up(); await p.locator(sel).first().click({ trial: true }).catch(()=>{}); };
  const realClick = async sel => { await move(sel); await p.locator(sel).first().click(); };
  const nav = async (hash) => { await realClick(`.nav a[href="#${hash}"]`); await wait(700); };
  const scroll = async (y) => { await p.evaluate(y => window.scrollTo({ top: y, behavior: 'smooth' }), y); await wait(900); };

  await p.goto('http://localhost:8765/#overview');
  await p.waitForFunction(() => window.ND && window.ND.ready(), null, { timeout: 30000 });
  await p.mouse.move(700, 450);
  await wait(800);
  await cap('NeverDark: dim, don\'t drop', 'Team Zynq · Schneider Electric Hackathon 2026 · Challenge 3: Grid Reliability', 4500);
  await cap('When renewable supply falls short, DISCOMs trip whole feeders and every home goes dark', 'Tonight, transformer DT-114 faces a 75 kW shortfall from 18:00 to 20:00', 5000);
  await move('.hero .cmp'); 
  await cap('Feeder trip: 280 homes and shops dark, 560 zero-power connection-hours. NeverDark: zero', 'Everything here is computed live in the browser by our working edge controller', 5500);

  await nav('forecast');
  await cap('Step 1, the day before: forecast the gap', 'Day-ahead load forecast for DT-114 (4.7% evening error) plus the state\'s evening margin give a RED risk', 5000);
  await realClick('#sendAdv'); await wait(600); await scroll(620);
  await cap('At 13:30, 250 homes get a "grid weather" SMS in Tamil or English', 'Half of them move pumps, washing and ironing to the afternoon: about 18 kW less in the evening', 5500);
  await scroll(0);

  await nav('discom');
  await cap('Step 2, 17:45: the DISCOM issues flex requests instead of tripping the feeder', 'The feeder\'s 330 kW cut is split across 6 transformers by verified flexibility. DT-114 gets 75 kW', 5000);
  await realClick('#tripCmp'); await wait(400);
  await cap('The old way: 1,455 homes on this feeder at zero for two hours', '', 3500);
  await realClick('#signSend'); await wait(900);
  await cap('The request is signed in the browser with key 1 (real ECDSA P-256)', 'Key 1 alone cannot cap a single meter', 4500);

  await realClick('text=Next: Energy Sakhi co-signs'); await wait(1200);
  await cap('Step 3, 17:50: the Energy Sakhi, a women\'s self-help-group member who runs the hub, checks local policy', 'Lifeline floor, transformer rating, time window, rate limit, Medical Priority homes', 5500);
  await realClick('#cosign'); await p.waitForSelector('text=Plan armed', { timeout: 20000 }); await wait(500);
  await cap('She co-signs with key 2. Only now does the edge controller arm the plan', 'The armed plan runs on the pole even if the cloud goes down', 4500);

  await realClick('text=Watch DT-114 live'); await wait(1200);
  await p.evaluate(() => { ND.seek('17:55'); ND.speed(1); });
  await cap('Step 4, 18:00 to 20:00: the edge controller on the transformer pole', 'Every minute: hub battery first, then deferrable loads, then one common soft cap. Never below 250 W per home', 5500);
  await realClick('[data-act=play]');
  await cap('Battery (blue), paused e-rickshaw bay and pumps (yellow), soft cap (purple), load moved to the afternoon (orange)', 'The dashed red line is what the DISCOM allows. Demand stays under it', 7000);
  await cap('No meter ever goes to zero. The common cap starts at 800 W and relaxes as the evening goes on', 'Lights, fans, TV and phone charging stay on in every home', 7000);
  await p.evaluate(() => ND.pause()); await p.evaluate(() => ND.seek('18:40')); await wait(300);
  await move('#baseline');
  await cap('Compare with today: the feeder trip leaves all 280 meters at zero', '', 0);
  await realClick('#baseline'); await wait(4000);
  await realClick('#baseline'); await wait(400);
  await move('#reduce');
  await cap('Make the shortfall much deeper, 130 kW: caps go down to the 250 W lifeline', 'Only then do short, fair 15-minute rotation turns start. Zero-power hours still fall by 89%', 0);
  await p.evaluate(async () => { ND.state.params.reduceKw = 130; await ND.rerun(); ND.seek('19:05'); });
  await wait(6500);
  await p.evaluate(async () => { ND.state.params.reduceKw = 75; await ND.rerun(); ND.seek('18:40'); });
  await scroll(560);
  await cap('Every decision is signed and written to a hash-chained log', 'The 280 meter tiles show which homes are in saving mode right now', 4500);
  await scroll(0);

  await nav('home');
  await p.evaluate(() => ND.seek('18:45')); await wait(300);
  await cap('Step 5: households need no smartphone', 'A ₹200 Mood Light, SMS, and a free voice line, shown here for one real meter from tonight\'s run', 5000);
  await realClick('[data-key="1"]'); await wait(500);
  await cap('"Can I run my mixer now?" The voice line answers from this home\'s live cap and use', '', 4500);
  await realClick('[data-lang=ta]'); await wait(500);
  await p.evaluate(() => ND.seek('20:06')); await realClick('[data-key="2"]'); await wait(400);
  await cap('Messages in Tamil, and after the event a fairness receipt with Flex Credits on the prepaid meter', '', 5000);
  await realClick('[data-lang=en]'); await wait(300);

  await nav('outage');
  await realClick('#fault'); await wait(600);
  await cap('Step 6: in a real network fault the hub isolates itself and never back-feeds the street', 'The battery keeps the clinic fridge, anganwadi, street lights and phone charging on', 5500);
  await scroll(700);
  await cap('When power returns, homes come back in staggered groups', 'This keeps the cold-load surge within the transformer rating', 4500);
  await scroll(0);

  await nav('audit');
  await cap('Step 7: verify and settle', 'Zero meters ever dark, Flex Credits for 117 homes, automatic refunds if a promise is broken', 4500);
  await realClick('#verify'); await wait(600);
  await cap('Anyone can verify the log. All hashes are recomputed in the browser', '', 3500);
  await realClick('#tamper'); await wait(700);
  await cap('Change a single past cap and the chain breaks at that entry. Edits are detectable', '', 4500);
  await realClick('#untamper'); await wait(300);

  await nav('security');
  for (const a of ['mass', 'onekey', 'forge', 'replay', 'big', 'medical']) { await realClick(`[data-attack=${a}]`); await wait(450); }
  await cap('Security lab: six real attacks against the same code, and every one is blocked', 'A hacked server ordering 0 W is refused by the meter firmware itself. The worst case is dimming, never a blackout', 7000);

  await nav('year'); await wait(500);
  await cap('Over a full simulated year: 99.9% fewer zero-power hours than feeder tripping', '92.9% of demand served during deficits. Even software-only NeverDark Lite cuts them by about 97%', 6000);
  await nav('about'); await wait(400);
  await cap('One algorithm, two runtimes: a Python edge controller and this browser app', '29 automated tests, including cross-checks that both give identical results. Open code on GitHub', 6000);

  await nav('overview'); await wait(500);
  await cap('NeverDark: dim, don\'t drop. Clean power, dependable, neighbourhood by neighbourhood', 'Live demo: pranav-1307.github.io/Zynq_NeverDark · Code: github.com/Pranav-1307/Zynq_NeverDark', 6500);
  await p.evaluate(() => ND.caption(''));
  await wait(800);
  console.log(JSON.stringify(log));
  await ctx.close(); await b.close();
})();
