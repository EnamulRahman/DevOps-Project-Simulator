// Plays every ticket of both portals through the real UI: pick the portal, reveal the answer, use its
// ▶ / "Put in file" buttons (typing yes when Terraform asks), then Resolve. Also checks the GitHub tab.
// Runs on its own (test/serve.js); set LD_URL to test a served copy instead.
const { chromium } = require("playwright");
const { serve, URL } = require("./serve.js");
const only = process.argv.find((a) => /^(ECS|EKS)-/.test(a));
const tracks = process.argv.includes("ecs") ? ["ecs"] : process.argv.includes("eks") ? ["eks"] : ["ecs", "eks"];
(async () => {
  const b = await chromium.launch(); let fail = 0;
  for (const track of tracks) {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }); await serve(c); const p = await c.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("dialog", (d) => d.accept());
    await p.goto(URL); await p.click(`.portal[data-track=${track}]`); await p.waitForSelector("#start button"); await p.click("#start button"); await p.waitForSelector("#cmd");
    const title = await p.locator(".logo small").innerText(); if (!title.includes(track.toUpperCase())) { console.log(`✗ header says ${title}`); fail++; }
    await p.check("#unlockAll");
    const ids = await p.evaluate(() => OD.TICKETS.map((t) => t.id));
    for (const id of ids) {
      if (only && id !== only) continue;
      await p.click(`.tk[data-id="${id}"]`).catch(async () => { await p.evaluate((i) => { OD.game.progress().current = i; OD.game.render(); }, id); });
      await p.waitForSelector("#cmd");
      for (let i = 0; i < 3; i++) await p.click("#hintb");
      await p.click("#ansb");
      const steps = await p.evaluate((i) => { const t = OD.TICKETS.find((x) => x.id === i); return OD.solutionOf(t, OD.game.world(i)).map((s) => (typeof s === "string" ? { cmd: s } : s.f || s.h ? { f: 1 } : { other: 1 })); }, id);
      for (const [i, st] of steps.entries()) {
        if (st.cmd !== undefined) {
          await p.fill("#cmd", st.cmd); await p.press("#cmd", "Enter");
          for (let k = 0; k < 4 && (await p.evaluate((i2) => !!OD.game.world(i2).pending, id)); k++) { await p.fill("#cmd", "yes"); await p.press("#cmd", "Enter"); }
        } else if (st.f) await p.click(`#guide [data-put="${i}"]`);
        else { console.log(`✗ ${id}: step ${i} can't be done from the UI`); fail++; }
      }
      await p.waitForTimeout(250);
      await p.click("#resolve");
      const won = await p.locator(".win h2").count();
      if (!won) { console.log(`✗ ${id}: ${await p.locator("#live").innerText()}`); fail++; }
      else { console.log(`✓ ${id} ${await p.locator(".win h2").innerText()}`); await p.click("#cl"); }
    }
    // the simulated GitHub tab: Actions runs with step logs, and the repo's files
    await p.click(".etab[data-tab=github]"); await p.waitForSelector(".gh");
    await p.click("[data-ghv=actions]");
    const runs = await p.locator(".ghrun").count();
    if (!only && runs < 1) { console.log("✗ GitHub tab shows no Actions runs"); fail++; }
    if (runs) { await p.locator(".ghrun").first().click(); await p.waitForSelector(".ghjob"); await p.locator(".ghsb").nth(1).click(); const log = await p.locator(".ghlog").count(); console.log(log ? "✓ GitHub tab: run → jobs → step log" : "✗ GitHub tab: no step log"); if (!log) fail++; }
    await p.click("[data-ghv=code]"); const filesN = await p.locator(".ghrow").count(); console.log(filesN ? `✓ GitHub tab: ${filesN} entries in the repo root` : "✗ GitHub tab: empty repo"); if (!filesN) fail++;
    console.log(`${track.toUpperCase()} XP: ${await p.evaluate(() => Object.values(OD.game.progress().done).reduce((a, d) => a + d.xp, 0))}`);
    if (errs.length) { console.log("page errors:", errs); fail++; }
    await c.close();
  }
  await b.close(); process.exit(fail ? 1 : 0);
})();
