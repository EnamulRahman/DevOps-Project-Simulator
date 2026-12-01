// Two "devices" (separate browser contexts) sync progress AND work both ways. Serve the folder on :8765 first.
const { chromium } = require("playwright");
const URL = process.env.LD_URL || "http://localhost:8765/";
(async () => {
  const b = await chromium.launch(); let fail = 0;
  const ok = (c, m) => { console.log(c ? "✓" : "✗", m); if (!c) fail++; };
  const device = async () => { const c = await b.newContext(); const p = await c.newPage(); p.on("dialog", (d) => d.accept()); const errs = []; p.on("pageerror", (e) => errs.push(e.message)); await p.goto(URL); await p.click("#start button"); await p.waitForSelector("#cmd"); return { p, errs }; };
  const laptop = await device(), phone = await device();
  // laptop: solve LD-001 for real, and start LD-101 with a Dockerfile
  for (const c of ["npm ci", "npm run build", "npm start", "curl -s localhost:3000"]) { await laptop.p.fill("#cmd", c); await laptop.p.press("#cmd", "Enter"); }
  await laptop.p.click("#resolve"); await laptop.p.click("#nx");
  await laptop.p.fill("#cmd", "code Dockerfile"); await laptop.p.press("#cmd", "Enter");
  await laptop.p.fill("#ta", "FROM node:22\n# written on the laptop\n"); await laptop.p.waitForTimeout(900);
  await laptop.p.evaluate(() => OD.game.flush());
  await laptop.p.click("#sync"); await laptop.p.waitForSelector("#slw");
  const link = await laptop.p.inputValue("#slw");
  ok(link.includes("#sync=LD1."), "laptop makes a sync link with work (" + link.length + " chars)");
  await phone.p.goto(link); await phone.p.waitForSelector(".toast");
  ok(await phone.p.evaluate(() => !!OD.game.progress().done["LD-001"]), "phone has LD-001 resolved");
  ok(await phone.p.evaluate(() => OD.game.progress().current) === "LD-101", "phone opens on LD-101");
  ok(await phone.p.evaluate(() => (OD.game.world("LD-101").files["/home/dev/todo/Dockerfile"] || "").includes("written on the laptop")), "phone has the laptop's Dockerfile");
  // phone continues and sends back with a save code
  await phone.p.fill("#cmd", "docker build -t todo:dev ."); await phone.p.press("#cmd", "Enter");
  await phone.p.evaluate(() => OD.game.flush());
  const code = await phone.p.evaluate(() => OD.game.exportCode("all"));
  await laptop.p.goto(URL); await laptop.p.waitForSelector("#cmd");
  const r = await laptop.p.evaluate((c) => OD.game.importCode(c), code);
  ok(r && r.worldsIn >= 1, "laptop takes the phone's newer LD-101 workspace");
  ok(await laptop.p.evaluate(() => OD.game.world("LD-101").history.includes("docker build -t todo:dev .")), "…including the phone's terminal history");
  await laptop.p.reload(); await laptop.p.waitForSelector("#cmd");
  ok(await laptop.p.evaluate(() => (OD.game.world("LD-101").files["/home/dev/todo/Dockerfile"] || "").includes("laptop")), "survives a reload");
  const bad = await laptop.p.evaluate(() => OD.game.importCode("hello"));
  ok(bad === -1, "garbage is rejected");
  const errs = [...laptop.errs, ...phone.errs]; ok(!errs.length, "no page errors " + errs.join(" | "));
  await b.close(); process.exit(fail ? 1 : 0);
})();
