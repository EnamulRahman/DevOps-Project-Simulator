// Plays every ticket through the real UI: reveal the answer, use its ▶ / "Put in file" buttons, then Resolve.
// Serve the folder on :8765 first (python3 -m http.server 8765).
const { chromium } = require("playwright");
const URL = process.env.LD_URL || "http://localhost:8765/";
(async () => {
  const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1440, height: 900 } }); const p = await c.newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("dialog", (d) => d.accept());
  await p.goto(URL); await p.click("#start button"); await p.waitForSelector("#cmd");
  await p.check("#unlockAll");
  const ids = await p.evaluate(() => OD.TICKETS.map((t) => t.id));
  let fail = 0;
  for (const id of ids) {
    if (process.argv[2] && id !== process.argv[2]) continue;
    await p.click(`.tk[data-id="${id}"]`).catch(async () => { await p.evaluate((i) => { OD.game.progress().current = i; OD.game.render(); }, id); });
    await p.waitForSelector("#cmd");
    for (let i = 0; i < 3; i++) await p.click("#hintb");
    await p.click("#ansb");
    const steps = await p.evaluate((i) => { const t = OD.TICKETS.find((x) => x.id === i); return OD.solutionOf(t, OD.game.world(i)).map((s) => (typeof s === "string" ? { cmd: s } : s.f ? { f: s.f } : s.todo ? { todo: s.todo, url: s.url } : {})); }, id);
    for (const [i, st] of steps.entries()) {
      if (st.cmd !== undefined) { await p.fill("#cmd", st.cmd); await p.press("#cmd", "Enter"); }
      else if (st.f) await p.click(`#guide [data-put="${i}"]`);
      else if (st.todo) { await p.evaluate((u) => { const W = OD.game.world; void W; }, st.url); await p.click(".etab[data-tab=preview]"); await p.fill("#pvu", st.url); await p.press("#pvu", "Enter"); await p.fill("#addi", st.todo); await p.click("#addf button"); }
    }
    await p.waitForTimeout(250);
    await p.click("#resolve");
    const won = await p.locator(".win h2").count();
    if (!won) { console.log(`✗ ${id}: ${await p.locator("#live").innerText()}`); fail++; }
    else { console.log(`✓ ${id} ${await p.locator(".win h2").innerText()}`); await p.click("#cl"); }
  }
  console.log(`XP: ${await p.evaluate(() => Object.values(OD.game.progress().done).reduce((a, d) => a + d.xp, 0))}`);
  if (errs.length) { console.log("page errors:", errs); fail++; }
  await b.close(); process.exit(fail ? 1 : 0);
})();
