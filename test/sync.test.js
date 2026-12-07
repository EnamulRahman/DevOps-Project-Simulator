// Two "devices" (separate browser contexts) sync progress AND work both ways, per portal. Runs on its own (test/serve.js); set LD_URL to test a served copy instead.
const { chromium } = require("playwright");
const { serve, URL } = require("./serve.js");
(async () => {
  const b = await chromium.launch(); let fail = 0;
  const ok = (c, m) => { console.log(c ? "✓" : "✗", m); if (!c) fail++; };
  const device = async () => { const c = await b.newContext(); await serve(c); const p = await c.newPage(); p.on("dialog", (d) => d.accept()); const errs = []; p.on("pageerror", (e) => errs.push(e.message)); await p.goto(URL); await p.click(".portal[data-track=ecs]"); await p.waitForSelector("#start button"); await p.click("#start button"); await p.waitForSelector("#cmd"); return { p, errs }; };
  const laptop = await device(), phone = await device();
  // laptop: solve ECS-001 for real, and start ECS-101 with a Dockerfile
  for (const c of ["docker run -d --name memos -p 5230:5230 neosmemo/memos:stable", "curl -s localhost:5230/healthz"]) { await laptop.p.fill("#cmd", c); await laptop.p.press("#cmd", "Enter"); }
  await laptop.p.click("#resolve"); await laptop.p.click("#nx");
  await laptop.p.fill("#cmd", "code Dockerfile.single-stage"); await laptop.p.press("#cmd", "Enter");
  await laptop.p.waitForFunction(() => OD.game.editor() || document.querySelector("#ta"));
  await laptop.p.evaluate((v) => { const ed = OD.game.editor(); if (ed) ed.setValue(v); else { const ta = document.querySelector("#ta"); ta.value = v; ta.dispatchEvent(new Event("input")); } }, "FROM golang:1.25-alpine\n# written on the laptop\n"); await laptop.p.waitForTimeout(900);
  await laptop.p.evaluate(() => OD.game.flush());
  await laptop.p.click("#sync"); await laptop.p.waitForSelector("#slw");
  let link = await laptop.p.inputValue("#slw");
  if (!link.includes("#sync=")) link = URL.split("#")[0] + "#sync=" + link; // file:// shows the bare code // on file:// the box holds the bare code
  ok(link.includes("#sync=LD1."), "laptop makes a sync link with work (" + link.length + " chars)");
  await phone.p.goto(link); await phone.p.waitForSelector(".toast");
  ok(await phone.p.evaluate(() => !!OD.game.progress().done["ECS-001"]), "phone has ECS-001 resolved");
  ok(await phone.p.evaluate(() => OD.game.progress().current) === "ECS-101", "phone opens on ECS-101");
  ok(await phone.p.evaluate(() => (OD.game.world("ECS-101").files["/home/dev/memos-aws-infra/Dockerfile.single-stage"] || "").includes("written on the laptop")), "phone has the laptop's Dockerfile");
  // phone continues and sends back with a save code
  await phone.p.fill("#cmd", "docker images"); await phone.p.press("#cmd", "Enter");
  await phone.p.evaluate(() => OD.game.flush());
  const code = await phone.p.evaluate(() => OD.game.exportCode("all"));
  await laptop.p.goto(URL); await laptop.p.waitForSelector("#cmd");
  const r = await laptop.p.evaluate((c) => OD.game.importCode(c), code);
  ok(r && r.worldsIn >= 1, "laptop takes the phone's newer ECS-101 workspace");
  ok(await laptop.p.evaluate(() => OD.game.world("ECS-101").history.includes("docker images")), "…including the phone's terminal history");
  await laptop.p.reload(); await laptop.p.waitForSelector("#cmd");
  ok(await laptop.p.evaluate(() => (OD.game.world("ECS-101").files["/home/dev/memos-aws-infra/Dockerfile.single-stage"] || "").includes("laptop")), "survives a reload");
  // switching portal keeps each portal's progress separate
  await laptop.p.click("#menu"); await laptop.p.click(".portal[data-track=eks]"); await laptop.p.waitForSelector("#start button");
  ok(await laptop.p.evaluate(() => OD.TRACK === "eks" && !Object.keys(OD.game.progress().done).length), "EKS portal starts fresh (ECS progress is separate)");
  await laptop.p.click(".portal[data-track=ecs]"); await laptop.p.waitForSelector("#start button");
  ok(await laptop.p.evaluate(() => OD.TRACK === "ecs" && !!OD.game.progress().done["ECS-001"]), "back on ECS, the progress is still there");
  const bad = await laptop.p.evaluate(() => OD.game.importCode("hello"));
  ok(bad === -1, "garbage is rejected");
  const errs = [...laptop.errs, ...phone.errs]; ok(!errs.length, "no page errors " + errs.join(" | "));
  await b.close(); process.exit(fail ? 1 : 0);
})();
