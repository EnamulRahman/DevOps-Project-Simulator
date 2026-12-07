// The VS Code editor: Material icons, Monaco loads, suggestions/autocomplete per file type, squiggles,
// Ctrl+P, saving to the simulated disk (and back), and the switch to the simple editor.
const { chromium } = require("playwright");
const { serve, URL } = require("./serve.js");
(async () => {
  const b = await chromium.launch(); let fail = 0;
  const ok = (c, m) => { console.log(c ? "✓" : "✗", m); if (!c) fail++; };
  const c = await b.newContext({ viewport: { width: 1440, height: 900 } }); await serve(c);
  const p = await c.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); }); p.on("dialog", (d) => d.accept());
  await p.goto(URL); await p.click(".portal[data-track=ecs]"); await p.click("#start button"); await p.waitForSelector("#cmd");
  await p.check("#unlockAll"); await p.evaluate(() => { OD.game.progress().current = "ECS-402"; OD.game.render(); }); await p.waitForSelector("#cmd");
  const sh = async (cmd) => { await p.fill("#cmd", cmd); await p.press("#cmd", "Enter"); };
  const open = async (file) => { if (file.includes("/")) await sh(`mkdir -p ${file.slice(0, file.lastIndexOf("/"))}`); await sh(`code ${file}`); await p.waitForFunction((f) => OD.ed.current() && OD.ed.current().path.endsWith("/" + f), file, { timeout: 30000 }); };
  // What the suggestion box offers with the cursor at "|".
  const suggest = (text) => p.evaluate(async (text) => {
    const ed = OD.game.editor(), i = text.indexOf("|"), v = text.replace("|", ""); ed.setValue(v);
    const pre = v.slice(0, i).split("\n"); ed.setPosition({ lineNumber: pre.length, column: pre[pre.length - 1].length + 1 }); ed.focus();
    ed.trigger("test", "editor.action.triggerSuggest", {}); await new Promise((r) => setTimeout(r, 800));
    const out = [...document.querySelectorAll(".suggest-widget .monaco-list-row .label-name")].map((x) => x.textContent);
    ed.trigger("test", "hideSuggestWidget", {}); return out;
  }, text);
  const icon = (sel) => p.evaluate((sel) => { const r = [...document.querySelectorAll(".ex-row")].find((x) => x.querySelector(".fn") && x.querySelector(".fn").textContent === sel); const i = r && r.querySelector("img.mi"); return i ? decodeURIComponent(i.src) : ""; }, sel);
  const iconIs = async (sel, name) => { const want = await p.evaluate((n) => window.MATERIAL_ICONS.svg[n], name); return !!want && (await icon(sel)) === decodeURIComponent(want); };

  // Material Icon Theme
  await p.evaluate(() => { const W = OD.game.world(OD.game.progress().current); }); // explorer is already drawn
  await p.click('.ex-row.dir[data-dir=".github"]'); await p.click('.ex-row.dir[data-dir=".github/workflows"]').catch(() => {});
  ok(await iconIs("Dockerfile", "docker"), "Dockerfile has the Docker icon");
  ok(await iconIs("Dockerfile.single-stage", "docker"), "Dockerfile.single-stage has the Docker icon too");
  ok(await iconIs(".dockerignore", "docker"), ".dockerignore has the Docker icon");
  ok(await iconIs("build.yml", "github-actions-workflow"), "workflow files have the GitHub Actions icon");
  ok(await iconIs(".github", "folder-github-open") || await iconIs(".github", "folder-github"), ".github has the GitHub folder icon");
  ok(await iconIs("workflows", "folder-gh-workflows-open") || await iconIs("workflows", "folder-gh-workflows"), ".github/workflows has the workflows folder icon");
  ok(await iconIs("infra", "folder-server") || await iconIs("infra", "folder-server-open"), "infra has its folder icon");

  // Monaco loads, and is what you type in
  await open("Dockerfile");
  ok(await p.locator(".monaco-editor").count() === 1, "the editor is Monaco (VS Code's editor)");
  ok(/Dockerfile/.test(await p.locator(".etab.on").innerText()) && (await p.locator(".etab.on img.mi").count()) === 1, "the tab shows the file with its icon");
  ok(/Ln \d+, Col \d+/.test(await p.locator("#vstatus").innerText()) && /Dockerfile/.test(await p.locator("#vstatus").innerText()), "status bar shows Ln/Col and the language");

  // Suggestions per file type
  let s = await suggest("|"); ok(["FROM", "COPY", "CMD", "ARG"].every((x) => s.includes(x)), `Dockerfile: instructions (${s.slice(0, 6).join(", ")}…)`);
  s = await suggest("US|"); ok(s.includes("USER"), "Dockerfile: typing filters them (US → USER)");
  s = await suggest("FROM go|"); ok(s.some((x) => /^golang:/.test(x)), "Dockerfile: base images after FROM");
  s = await suggest("FROM golang:1.25-alpine AS build\nFROM alpine\nCOPY --from=|"); ok(s.includes("build"), "Dockerfile: stage names after --from=");
  await open("infra/scratch.tf");
  s = await suggest("|"); ok(["resource", "module", "variable", "output"].every((x) => s.includes(x)), "Terraform: block snippets");
  s = await suggest('resource "aws_ecs|'); ok(s.includes("aws_ecs_service") && s.includes("aws_ecs_cluster"), "Terraform: resource types");
  s = await suggest("x = var.|"); ok(s.includes("vpc_cidr") && s.includes("project_name"), "Terraform: var. lists this folder's variables");
  s = await suggest("x = module.|"); ok(s.includes("vpc"), "Terraform: module. lists your modules");
  s = await suggest('module "eks" {\n  source = "terraform-aws-modules/eks/aws"\n}\nx = module.eks.|'); ok(s.includes("cluster_name") && s.includes("oidc_provider_arn"), "Terraform: a registry module's outputs");
  s = await suggest('module "n" {\n  source = "./modules/vpc"\n  |\n}'); ok(s.includes("vpc_cidr") && s.includes("project_name"), "Terraform: a local module's inputs come first");
  s = await suggest('resource "aws_ecr_repository" "x" {\n  |\n}'); ok(s.includes("name") && s.includes("image_tag_mutability") && s.includes("lifecycle"), "Terraform: arguments of the resource");
  await open(".github/workflows/scratch.yml");
  s = await suggest("|"); ok(["on", "jobs", "permissions"].every((x) => s.includes(x)), "Actions: top-level keys");
  s = await suggest("jobs:\n  b:\n    |"); ok(s.includes("runs-on") && s.includes("needs"), "Actions: job keys");
  s = await suggest("jobs:\n  b:\n    st|"); ok(s.includes("steps") && s.includes("strategy"), "Actions: job keys filter as you type");
  s = await suggest("jobs:\n  b:\n    steps:\n      - name: x\n        |"); ok(s.includes("uses") && s.includes("with") && s.includes("run"), "Actions: step keys");
  s = await suggest("jobs:\n  b:\n    steps:\n      - uses: |"); ok(s.some((x) => x.startsWith("actions/checkout@")) && s.some((x) => x.startsWith("aws-actions/configure-aws-credentials@")), "Actions: actions after uses:");
  s = await suggest("jobs:\n  b:\n    steps:\n      - uses: aws-actions/configure-aws-credentials@v4\n        with:\n          |"); ok(s.includes("role-to-assume") && s.includes("aws-region"), "Actions: the action's inputs under with:");
  s = await suggest("jobs:\n  b:\n    steps:\n      - run: echo ${{ secrets.| }}"); ok(s.includes("AWS_ROLE_ARN") && s.includes("GITHUB_TOKEN"), "Actions: secrets. lists the repo's secrets");
  await open("k8s/scratch.yaml");
  s = await suggest("|"); ok(s.includes("Deployment") && s.includes("apiVersion"), "Kubernetes: manifest snippets");
  s = await suggest("apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      |"); ok(s.includes("containers") && s.includes("enableServiceLinks") && !s.includes("acme"), "Kubernetes: pod spec keys");

  // Squiggles + Problems
  await open("infra/scratch.tf");
  await p.evaluate(() => OD.game.editor().setValue('resource "aws_s3_bucket" "b" {\n  bucket: "x"\n}\n')); await p.waitForTimeout(600);
  ok(/⊗ 1/.test(await p.locator("#sbprob").innerText()), "a Terraform syntax error is underlined and counted");
  await p.evaluate(() => OD.game.editor().setValue('resource "aws_s3_bucket" "b" {\n  bucket = "x"\n}\n')); await p.waitForTimeout(600);
  ok(/⊗ 0/.test(await p.locator("#sbprob").innerText()), "…and clears when fixed");
  await open("k8s/scratch.yaml"); await p.evaluate(() => OD.game.editor().setValue("a: b\n  c: d\n")); await p.waitForTimeout(600);
  ok(/⊗ 1/.test(await p.locator("#sbprob").innerText()), "a YAML error is underlined");
  await open("Dockerfile"); await p.evaluate(() => OD.game.editor().setValue("FORM alpine\n")); await p.waitForTimeout(600);
  ok(await p.evaluate(() => monaco.editor.getModelMarkers({ resource: OD.game.editor().getModel().uri }).some((m) => /Unknown instruction: FORM/.test(m.message))), "a Dockerfile typo (FORM) is underlined");
  // Format Document (Terraform)
  await open("infra/scratch.tf"); await p.evaluate(() => OD.game.editor().setValue('resource "aws_s3_bucket" "b" {\nbucket = "x"\nforce_destroy = true\n}\n'));
  await p.evaluate(async () => { await OD.game.editor().getAction("editor.action.formatDocument").run(); });
  ok((await p.evaluate(() => OD.game.editor().getValue())).includes('  bucket        = "x"'), "Format Document = terraform fmt");

  // Typing saves to the simulated disk; the terminal's changes show up in the editor (with undo)
  await open("Dockerfile"); await p.evaluate(() => OD.game.editor().setValue("FROM alpine\n"));
  await p.click(".monaco-editor .view-lines"); await p.keyboard.press("Control+End"); await p.keyboard.type("USER nobody"); await p.keyboard.press("Escape");
  await p.waitForTimeout(700);
  ok(await p.evaluate(() => OD.game.world(OD.game.progress().current).files["/home/dev/memos-aws-infra/Dockerfile"]) === "FROM alpine\nUSER nobody", "typing auto-saves to the file (the terminal sees it)");
  await sh("echo 'EXPOSE 8081' >> Dockerfile"); await p.waitForTimeout(200);
  ok((await p.evaluate(() => OD.game.editor().getValue())).includes("EXPOSE 8081"), "a terminal change appears in the open editor");
  await p.evaluate(() => { OD.game.editor().focus(); OD.game.editor().trigger("k", "undo", {}); }); await p.waitForTimeout(500);
  ok(!(await p.evaluate(() => OD.game.editor().getValue())).includes("EXPOSE"), "…and Ctrl+Z can undo it, like VS Code");

  // Ctrl+P
  await p.click(".monaco-editor .view-lines"); await p.keyboard.press("Control+p"); await p.waitForSelector(".qo"); await p.keyboard.type("build"); await p.waitForTimeout(150);
  ok((await p.locator(".qoi").first().innerText()).includes("build.yml"), "Ctrl+P finds files by name");
  await p.keyboard.press("Enter"); await p.waitForTimeout(300);
  ok(/build\.yml/.test(await p.locator(".etab.on").innerText()), "…and Enter opens it");

  // The simple editor (phones) is one click away and still works
  await p.click("#sbed"); await p.waitForSelector("#ta");
  ok(await p.locator(".monaco-editor").count() === 0 && /Simple editor/.test(await p.locator("#sbed").innerText()), "switch to the simple editor");
  await p.click("#sbed"); await p.waitForSelector(".monaco-editor");
  ok(true, "…and back to the VS Code editor");
  const real = errs.filter((e) => !/Could not create web worker|Failed to construct 'URL'|^Canceled/.test(e));
  ok(!real.length, "no page errors " + real.join(" | "));
  await b.close(); process.exit(fail ? 1 : 0);
})();
