// The built-in coach explains errors and words and nudges, without handing out solutions.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ["vendor/js-yaml.min.js", "js/core.js", "js/app-files.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref.js", "js/tickets.js", "js/coach.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const OD = ctx.OD; let fail = 0;
const ok = (c, m, extra = "") => { console.log(c ? "✓" : "✗", m, c ? "" : "\n   " + extra); if (!c) fail++; };
const T = (id) => OD.TICKETS.find((t) => t.id === id);
// LD-101: port clash from Day 1's npm start
let t = T("LD-101"), s = t.setup(), mem = {};
OD.fs.write(s, OD.ROOT + "/Dockerfile", OD.REF.dockerfileBasic);
OD.run(s, "docker build -t todo:dev ."); OD.run(s, "docker run -d --name todo -p 3000:3000 todo:dev");
let r = OD.coachReply(s, t, "what does this error mean?", mem);
ok(/port/i.test(r) && /jobs|docker ps/.test(r), "explains a port clash and says where to look", r);
ok(!/kill %1/.test(r), "…without giving the fix command", r);
r = OD.coachReply(s, t, "I'm stuck", mem);
ok(r.length > 20, "answers 'I'm stuck'", r);
r = OD.coachReply(s, t, "what is a dockerignore", mem);
ok(/\.dockerignore|not copy/i.test(r), "explains a word", r);
// LD-403: describe → pending
t = T("LD-403"); s = t.setup(); mem = {};
OD.run(s, "kubectl get pods -n todo");
r = OD.coachReply(s, t, "why is it broken", mem);
ok(/disk|StorageClass|Events/i.test(r), "diagnoses a Pending pod", r);
r = OD.coachReply(s, t, "what's a PVC?", mem);
ok(/disk/i.test(r), "explains PVC", r);
const sol = OD.REF.storageClass.split("\n")[0];
for (const q of ["just tell me the answer", "give me the answer", "hint", "hint", "hint", "next", "how am I doing"]) { r = OD.coachReply(s, t, q, mem); if (r.includes("provisioner: ebs.csi.aws.com") || r.includes(sol + "\nkind")) { ok(false, `leaked the solution on "${q}"`, r); } }
ok(true, "never pastes solution files");
// every ticket: 'I'm stuck' on a fresh world gives the first nudge
for (const tk of OD.TICKETS) { const w = tk.setup(); const rr = OD.coachReply(w, tk, "I'm stuck", {}); if (!rr || rr.length < 15) { ok(false, `${tk.id} stuck reply`, rr); } }
ok(true, "every ticket has a stuck reply");
ok(OD.COACH_SYSTEM.includes("Don't write complete files"), "AI mode system prompt forbids handing out solutions");
process.exit(fail ? 1 : 0);
