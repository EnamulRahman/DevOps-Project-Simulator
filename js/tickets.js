// Launch Desk — the ticket framework shared by both portals (ECS and EKS).
// Each ticket has a briefing written for humans (and 12-year-olds), a reference solution that the next
// ticket's setup replays, and a grader that inspects the world (never your typing).
// The ticket content lives in tickets-ecs.js and tickets-eks.js; they register with OD.defineTrack.
(() => {
  "use strict";
  const OD = window.OD, FS = OD.fs;

  OD.PEOPLE = {
    maya: { name: "Maya Okafor", role: "Head of Platform (your lead)", avatar: "👩🏾‍💼" },
    sam: { name: "Sam Patel", role: "Developer · looks after the Memos build", avatar: "👨🏻‍💻" },
    priya: { name: "Priya Shah", role: "Product Manager", avatar: "👩🏽‍💼" },
    jess: { name: "Jess Morgan", role: "Security Engineer", avatar: "🕵🏻‍♀️" },
    leo: { name: "Leo Brooks", role: "SRE · reviews your PRs", avatar: "🧔🏼" },
    dan: { name: "Dan Owusu", role: "Finance", avatar: "🧑🏿‍💼" },
  };

  // ------------------------------------------------------------------ helpers for graders (shared by both ticket files)
  const H = (OD.TK = {});
  H.chk = (label, okv, hint) => ({ label, ok: !!okv, hint });
  H.file = (s, rel) => OD.repoFile(s, rel);
  H.get = (s, url) => OD.http(s, url);
  H.img = (s, ref) => OD.findImage(s, ref);
  H.tfCfg = (s, rel) => { const r = OD.tfConfig(s, rel); return r.err ? null : r; };
  H.st = (s, rel) => OD.tfState(s, rel) || {};
  H.inState = (s, prefix, rel) => Object.keys(H.st(s, rel)).some((k) => k === prefix || k.startsWith(prefix + ".") || k.startsWith(prefix + "["));
  H.remote = (s, br = "main") => OD.remoteFiles(s, br) || {};
  H.yamlDocs = (t) => { try { return OD.loadYaml(t || ""); } catch { return []; } };
  H.wf = (files, name) => { try { return window.jsyaml.load(files[`.github/workflows/${name}`] || "") || null; } catch { return null; } };
  H.lastRun = (s, pred) => s.gh.runs.slice().reverse().find(pred);
  H.runOk = (r) => !!r && r.conclusion === "success";
  // A running container (optionally from one image) that publishes the port the app really listens on.
  H.appCtr = (s, imageRef) => { const i = imageRef ? H.img(s, imageRef) : null; for (const c of s.docker.containers.slice().reverse()) { if (c.status !== "running" || (imageRef && (!i || c.imageId !== i.id))) continue; const p = c.ports.find((x) => c.boot && x.container === c.boot.port); if (p) return { c, port: p.host, url: `localhost:${p.host}` }; } return null; };
  H.ctrWhere = (s, pred) => { for (const c of s.docker.containers.slice().reverse()) { if (c.status !== "running") continue; const i = s.docker.images.find((x) => x.id === c.imageId); if (!i || !pred(i, c)) continue; const p = c.ports.find((x) => c.boot && x.container === c.boot.port); if (p) return { c, i, port: p.host, url: `localhost:${p.host}` }; } return null; };
  H.healthy = (s, url) => { const r = OD.http(s, url); return r.status === 200 && /Service ready/.test(r.body || ""); };
  H.ecrTags = (s, repo = "memos") => { const r = s.aws.ecr[repo]; return r ? Object.keys(r.images || {}) : []; };
  H.ecrImage = (s, repo, tag) => { const r = s.aws.ecr[repo]; return (r && (r.images || {})[tag]) || null; };
  H.sameFile = (a, b) => a !== null && a !== undefined && String(a).replace(/\s+$/, "") === String(b).replace(/\s+$/, "");
  // Every file of the real repo is on GitHub's main, with the same content.
  H.diffReal = (s, real, skip = []) => { const r = H.remote(s); return Object.entries(real).filter(([p]) => !skip.includes(p)).filter(([p, c]) => !H.sameFile(r[p], c)).map(([p]) => p); };
  H.matchesReal = (s, real, skip = []) => !H.diffReal(s, real, skip).length;
  // The usual "commit + push to main" a solo engineer does on their own repo.
  H.ship = (msg) => ["git add -A", `git commit -m "${msg}"`, "git push"];

  // ------------------------------------------------------------------ tracks
  OD.TRACK_SETS = OD.TRACK_SETS || {};
  let T = [];
  const cache = {};
  OD.useTrack = (id) => {
    const def = OD.TRACK_SETS[id]; if (!def) return;
    T = def.tickets; OD.TICKETS = T; OD.RANKS = def.ranks; OD.TRACK_DEF = def;
    for (const k of Object.keys(cache)) delete cache[k];
    for (const t of T) t.setup = () => OD.setupTicket(t.id);
  };
  OD.defineTrack = (id, def) => { OD.TRACK_SETS[id] = def; if (OD.TRACK === id) OD.useTrack(id); };

  // Start ticket t from YOUR finished previous ticket (files, git, laptop, cloud), not the team's reference.
  OD.carryWorld = (prev, t) => {
    const s = OD.clone(prev);
    s.cwd = OD.ROOT; s.pending = null; s.log = []; s.last = null;
    if (s.git && s.git.index === undefined) s.git.index = null;
    if (t.pre) t.pre(s);
    for (const h of OD.after) h(s);
    s.log = [];
    return s;
  };

  // ------------------------------------------------------------------ building each ticket's starting world
  // Ticket k starts from: a fresh laptop + repo, then every earlier ticket's pre() and reference solution replayed.
  OD.applyStep = (s, step) => {
    if (typeof step === "string") {
      let r = OD.run(s, step);
      // reference solutions answer Terraform's "Enter a value:" prompt with yes
      for (let i = 0; i < 4 && s.pending; i++) { const r2 = OD.run(s, "yes"); r = { out: `${r.out || ""}\n${r2.out || ""}`, code: r2.code }; }
      return r;
    }
    if (step.f) { FS.write(s, `${OD.ROOT}/${step.f}`, step.c); return { out: "", code: 0 }; }
    if (step.h) { FS.write(s, `${OD.HOME}/${step.h}`, step.c); return { out: "", code: 0 }; } // a file in your home folder, outside the repo
    if (step.fn) { step.fn(s); return { out: "", code: 0 }; }
    return { out: "", code: 0 };
  };
  OD.solutionOf = (t, s) => (typeof t.solution === "function" ? t.solution(s) : t.solution);
  OD.freshWorld = () => {
    const s = OD.newWorld();
    OD.TRACK_DEF.fresh(s);
    OD.gitInit(s, OD.TRACK_DEF.firstCommit || "Initial commit", { author: "dev" });
    return s;
  };
  OD.buildWorld = (idx, opts = {}) => {
    const s = OD.freshWorld();
    const log = [];
    for (let i = 0; i < idx; i++) {
      const t = T[i];
      if (t.pre) t.pre(s);
      for (const h of OD.after) h(s);
      for (const step of OD.solutionOf(t, s)) { const r = OD.applyStep(s, step); if (opts.verbose) log.push(`[${t.id}] ${typeof step === "string" ? "$ " + step : step.f ? "write " + step.f : "step"}\n${r.out}`); }
      s.cwd = OD.ROOT;
    }
    if (T[idx].pre) T[idx].pre(s);
    for (const h of OD.after) h(s);
    s.history = []; s.log = []; s.cwd = OD.ROOT; s.pending = null;
    if (opts.verbose) s._buildLog = log;
    return s;
  };
  OD.setupTicket = (id) => { const i = T.findIndex((t) => t.id === id); if (!cache[id]) cache[id] = JSON.stringify(OD.buildWorld(i)); return JSON.parse(cache[id]); };
  OD.TAKEN_BUCKETS = ["tfstate", "terraform-state", "memos-tfstate", "memos-terraform-state", "eks-tfstate"];
})();
