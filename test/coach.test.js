// The built-in coach explains errors and words and nudges, without handing out solutions.
const { load } = require("./engine.test.js");
let fail = 0;
const ok = (c, m, extra = "") => { console.log(c ? "✓" : "✗", m, c ? "" : "\n   " + extra); if (!c) fail++; };
let OD = load("ecs");
let T = (id) => OD.TICKETS.find((t) => t.id === id);
// ECS-102: the Go build without the website copied in
let t = T("ECS-102"), s = t.setup(), mem = {};
OD.fs.write(s, OD.ROOT + "/Dockerfile", OD.REAL_ECS.Dockerfile.replace(/COPY --from=frontend .*\n/, ""));
OD.run(s, "docker build -t memos:multi .");
let r = OD.coachReply(s, t, "what does this error mean?", mem);
ok(/website|frontend/i.test(r) && /stage|copy/i.test(r), "explains the missing embedded frontend", r);
ok(!/COPY --from=frontend \/build/.test(r), "…without giving the fix line", r);
r = OD.coachReply(s, t, "I'm stuck", mem);
ok(r.length > 20, "answers 'I'm stuck'", r);
r = OD.coachReply(s, t, "what is a dockerignore", mem);
ok(/\.dockerignore|not copy|never/i.test(r), "explains a word", r);
// ECS-203: exec format error explained
t = T("ECS-302"); s = t.setup(); mem = {};
for (const q of ["just tell me the answer", "give me the answer", "hint", "hint", "hint", "next", "how am I doing"]) { r = OD.coachReply(s, t, q, mem); if (r.includes('module "alb"') || r.includes("aws_lb_listener")) { ok(false, `leaked a solution file on "${q}"`, r); break; } }
ok(true, "never pastes solution files");
OD = load("eks"); T = (id) => OD.TICKETS.find((x) => x.id === id);
t = T("EKS-303"); s = t.setup(); mem = {};
OD.run(s, "curl -s https://app.lab.myegh.com/healthz");
r = OD.coachReply(s, t, "what does this error mean?", mem);
ok(/port/i.test(r) && /MEMOS_PORT/.test(r), "502: points at the port and MEMOS_PORT", r);
ok(!/enableServiceLinks/.test(r), "…without giving the fix", r);
r = OD.coachReply(s, t, "what's IRSA?", mem);
ok(/role/i.test(r), "explains IRSA", r);
for (const track of ["ecs", "eks"]) { const O = load(track); for (const tk of O.TICKETS) { const w = tk.setup(); const rr = O.coachReply(w, tk, "I'm stuck", {}); if (!rr || rr.length < 15) ok(false, `${tk.id} stuck reply`, rr); } }
ok(true, "every ticket in both portals has a stuck reply");
ok(OD.COACH_SYSTEM.includes("Don't write complete files") && /ECS/.test(OD.COACH_SYSTEM) && /EKS/.test(OD.COACH_SYSTEM), "AI mode system prompt knows both portals and forbids handing out solutions");
process.exit(fail ? 1 : 0);
