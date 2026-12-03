// Play the whole project as ONE continuous world: every ticket starts from your finished previous ticket
// (that's the default in the app). Each ticket must still start unsolved and be solvable from there.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ["vendor/js-yaml.min.js", "js/core.js", "js/app-files.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref.js", "js/tickets.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const OD = ctx.OD, T = OD.TICKETS, R = OD.REF;
let fail = 0;
// A player who did things their own way early on: other laptop port + container name in LD-101, and kept going.
const variants = { "LD-101": [{ f: "Dockerfile", c: R.dockerfileBasic }, { f: ".dockerignore", c: R.dockerignore }, "docker build -t todo:dev .", "docker run -d --name web -p 3001:3000 todo:dev"] };
for (const style of ["reference answers", "own choices in LD-101"]) {
  let s = null; console.log(`— ${style}`);
  for (const [k, t] of T.entries()) {
    if (k === 0) { s = OD.freshWorld(); if (t.pre) t.pre(s); for (const h of OD.after) h(s); s.log = []; }
    else s = OD.carryWorld(s, t);
    const before = t.checks(s);
    const allowedAlreadyDone = ["LD-501"]; // only if your own image already uses a numeric user
    if (before.every((c) => c.ok) && !allowedAlreadyDone.includes(t.id)) { console.log(`✗ ${t.id}: already solved when carried over`); fail++; }
    const steps = style !== "reference answers" && variants[t.id] ? variants[t.id] : OD.solutionOf(t, s);
    if (style !== "reference answers" && t.id === "LD-102") steps.splice(0, steps.length, "docker rm -f web", "docker run -d --name todo -p 3001:3000 -v todo-data:/app/data todo:dev", { todo: "x", url: "localhost:3001" }, "docker rm -f todo", "docker run -d --name todo -p 3001:3000 -v todo-data:/app/data todo:dev");
    if (style !== "reference answers" && t.id === "LD-103") steps.splice(0, steps.length, { f: "next.config.ts", c: R.nextConfig }, { f: "Dockerfile", c: R.dockerfile }, "docker build -t todo:2.0 .", "docker rm -f todo", "docker run --rm -u root -v todo-data:/data todo:2.0 chown -R 1001:1001 /data", "docker run -d --name todo -p 3001:3000 -v todo-data:/data todo:2.0");
    if (t.id === "LD-303") steps.unshift("git pull");
    for (const st of steps) OD.applyStep(s, st);
    s.cwd = OD.ROOT;
    const bad = t.checks(s).filter((c) => !c.ok);
    if (bad.length) { console.log(`✗ ${t.id}: ${bad.map((c) => c.label).join(" | ")}`); fail++; } else console.log(`✓ ${t.id}`);
  }
}
// your own files survive into the next ticket
{ const s1 = OD.freshWorld(); OD.applyStep(s1, { f: "terraform/bootstrap/main.tf", c: "# MY OWN WORK\n" + R.bootstrap }); const s2 = OD.carryWorld(s1, T.find((t) => t.id === "LD-201")); const s3 = OD.carryWorld(s2, T.find((t) => t.id === "LD-202"));
  const ok = (OD.fs.read(s3, OD.ROOT + "/terraform/bootstrap/main.tf") || "").startsWith("# MY OWN WORK"); console.log(ok ? "✓" : "✗", "your LD-201 main.tf is still there in LD-202"); if (!ok) fail++; }
process.exit(fail ? 1 : 0);
