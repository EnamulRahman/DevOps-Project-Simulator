// Headless check: every ticket starts unsolved, and replaying its reference solution makes the grader pass.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date };
ctx.window = ctx; vm.createContext(ctx);
const FILES = ["vendor/js-yaml.min.js", "js/core.js", "js/app-files.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref.js", "js/tickets.js", "js/coach.js"];
for (const f of FILES) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const OD = ctx.OD;
const verbose = process.argv.includes("-v"), only = process.argv.find((a) => /^LD-/.test(a));
let fail = 0;
for (const t of OD.TICKETS) {
  if (only && t.id !== only) continue;
  const t0 = Date.now();
  for (const k of ["eli12", "what", "why", "words", "steps"]) if (!t.brief || !t.brief[k] || (Array.isArray(t.brief[k]) && !t.brief[k].length)) { console.log(`✗ ${t.id}: brief.${k} missing`); fail++; }
  if (!t.hints || t.hints.length !== 3) { console.log(`✗ ${t.id}: needs 3 hints`); fail++; }
  if (t.brief.steps.some((x) => /<code>/.test(x))) { console.log(`✗ ${t.id}: a step gives away a command (<code>)`); fail++; }
  const s = t.setup();
  const before = t.checks(s);
  if (!t.nudges || t.nudges.length !== before.length) { console.log(`✗ ${t.id}: ${t.nudges ? t.nudges.length : 0} nudges for ${before.length} checks`); fail++; }
  if (before.every((c) => c.ok)) { console.log(`✗ ${t.id}: already passes before any work`); fail++; }
  for (const step of OD.solutionOf(t, s)) {
    const r = OD.applyStep(s, step);
    if (verbose) console.log(`\n[${t.id}] ${typeof step === "string" ? "$ " + step : step.f ? "📝 " + step.f : "•"}\n${String(r.out || "").replace(/\x1b./g, "")}`);
  }
  const bad = t.checks(s).filter((c) => !c.ok);
  if (bad.length) { console.log(`✗ ${t.id}: ${bad.map((c) => c.label).join(" | ")}`); fail++; }
  else console.log(`✓ ${t.id} ${t.title}  (${Date.now() - t0}ms)`);
}
console.log(fail ? `\n${fail} problem(s)` : `\nAll ${OD.TICKETS.length} tickets solvable.`);
process.exit(fail ? 1 : 0);
