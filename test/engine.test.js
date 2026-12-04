// Headless check, per portal: every ticket starts unsolved, and replaying its reference solution makes the grader pass.
// The last ticket's repo must equal the real GitHub repo it's based on.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const FILES = ["vendor/js-yaml.min.js", "js/core.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref-ecs.js", "js/ref-eks.js", "js/tickets.js", "js/tickets-ecs.js", "js/tickets-eks.js", "js/coach.js"];
const load = (track) => {
  const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date, LD_TRACK: track };
  ctx.window = ctx; vm.createContext(ctx);
  for (const f of FILES) if (fs.existsSync(path.join(root, f))) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
  return ctx.OD;
};
module.exports = { load, FILES };
if (require.main !== module) return;
const verbose = process.argv.includes("-v"), only = process.argv.find((a) => /^(ECS|EKS)-/.test(a));
const tracks = process.argv.includes("ecs") ? ["ecs"] : process.argv.includes("eks") ? ["eks"] : ["ecs", "eks"];
let fail = 0;
for (const track of tracks) {
  const OD = load(track);
  if (!OD.TICKETS || !OD.TICKETS.length) { console.log(`✗ ${track}: no tickets`); fail++; continue; }
  console.log(`\n== ${track.toUpperCase()} portal: ${OD.TICKETS.length} tickets`);
  let s = null;
  for (const t of OD.TICKETS) {
    if (only && t.id !== only) continue;
    const t0 = Date.now();
    for (const k of ["eli12", "what", "why", "words", "steps"]) if (!t.brief || !t.brief[k] || (Array.isArray(t.brief[k]) && !t.brief[k].length)) { console.log(`✗ ${t.id}: brief.${k} missing`); fail++; }
    if (!t.hints || t.hints.length !== 3) { console.log(`✗ ${t.id}: needs 3 hints`); fail++; }
    if (t.brief.steps.some((x) => /<code>/.test(x))) { console.log(`✗ ${t.id}: a step gives away a command (<code>)`); fail++; }
    s = t.setup();
    const before = t.checks(s);
    if (!t.nudges || t.nudges.length !== before.length) { console.log(`✗ ${t.id}: ${t.nudges ? t.nudges.length : 0} nudges for ${before.length} checks`); fail++; }
    if (before.every((c) => c.ok)) { console.log(`✗ ${t.id}: already passes before any work`); fail++; }
    for (const step of OD.solutionOf(t, s)) {
      const r = OD.applyStep(s, step);
      if (verbose) console.log(`\n[${t.id}] ${typeof step === "string" ? "$ " + step : step.f ? "📝 " + step.f : "•"}\n${String(r.out || "").replace(/\x1b\[[0-9;]*m|\x1b./g, "").slice(-2500)}`);
    }
    const bad = t.checks(s).filter((c) => !c.ok);
    if (bad.length) { console.log(`✗ ${t.id}: ${bad.map((c) => c.label).join(" | ")}`); fail++; }
    else console.log(`✓ ${t.id} ${t.title}  (${Date.now() - t0}ms)`);
  }
  if (!only && s) {
    const diff = OD.TK.diffReal(s, OD.TRACK_DEF.real);
    if (diff.length) { console.log(`✗ ${track}: final repo differs from the real one: ${diff.join(", ")}`); fail++; }
    else console.log(`✓ ${track}: final repo on GitHub matches ${OD.TRACK_DEF.repo} (${Object.keys(OD.TRACK_DEF.real).length} files)`);
  }
}
console.log(fail ? `\n${fail} problem(s)` : `\nAll tickets solvable on ${tracks.join(" + ")}.`);
process.exit(fail ? 1 : 0);
