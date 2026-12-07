// Launch Desk — the UI: landing page, the desk (task · VS Code + terminal · guide), grading, saving and syncing between devices.
(() => {
  "use strict";
  const OD = window.OD, FS = OD.fs, esc = OD.esc;
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const TR = OD.TRACK, TD = OD.TRACK_DEF;
  const SAVE_KEY = `launchdesk.${TR}.v1`, WPRE = `launchdesk.${TR}.w.`, WKEY = (id) => WPRE + id, GIST_KEY = "launchdesk.gist", GFILE = `launch-desk-${TR}.txt`;
  const HOME_URL = TR === "ecs" ? "http://localhost:8081" : `https://${OD.HOST}`;
  const SPECIAL = (p) => p === "preview" || p === "github";
  const T = OD.TICKETS, byId = Object.fromEntries(T.map((t) => [t.id, t]));
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } }, keys: () => { try { return Object.keys(localStorage); } catch { return []; } } };

  // ------------------------------------------------------------------ progress
  const blank = () => ({ name: "", done: {}, hints: {}, answers: {}, steps: {}, current: null, started: false, unlockAll: false, at: 0 });
  let P = blank();
  try { P = { ...blank(), ...JSON.parse(ls.get(SAVE_KEY) || "{}") }; } catch { /* fresh */ }
  const save = () => { P.at = Date.now(); ls.set(SAVE_KEY, JSON.stringify(P)); gistSoon(); };
  const xp = () => Object.values(P.done).reduce((a, d) => a + d.xp, 0);
  const totalXp = T.reduce((a, t) => a + t.xp, 0);
  const ofRank = (r) => T.filter((t) => t.rank === r);
  const rankDone = (r) => ofRank(r).every((t) => P.done[t.id]);
  const rank = () => { let r = 0; while (r < OD.RANKS.length - 1 && rankDone(r)) r++; return r; };
  const unlocked = (t) => P.unlockAll || t.rank <= rank();

  // ------------------------------------------------------------------ compression (for saves, sync codes and the gist)
  const b64u = { enc: (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }, dec: (str) => { const s = atob(str.replace(/-/g, "+").replace(/_/g, "/")); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; } };
  const canZip = typeof CompressionStream === "function";
  async function zip(text) { const data = new TextEncoder().encode(text); if (!canZip) return "J" + b64u.enc(data); const cs = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw")); return "Z" + b64u.enc(new Uint8Array(await new Response(cs).arrayBuffer())); }
  async function unzip(str) { const kind = str[0], bytes = b64u.dec(str.slice(1)); if (kind === "J") return new TextDecoder().decode(bytes); const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")); return new TextDecoder().decode(await new Response(ds).arrayBuffer()); }

  // ------------------------------------------------------------------ worlds (one per ticket), saved when you've touched them
  const worlds = {}; const savedRaw = {};
  // Where a ticket starts: your own finished previous ticket if there is one (like a real job),
  // otherwise the team's reference version of everything before it.
  const prevTicket = (t) => T[T.indexOf(t) - 1];
  const prevWork = (t) => { const p = prevTicket(t); if (!p || !P.done[p.id]) return null; const W = worlds[p.id] || (savedRaw[p.id] && (() => { try { return JSON.parse(savedRaw[p.id]); } catch { return null; } })()); return W && W.s && W.s.v === 1 ? W : null; };
  const startWorld = (t, mode) => {
    const p = prevTicket(t), mine = mode !== "team" ? prevWork(t) : null;
    if (mine) {
      return { s: OD.carryWorld(mine.s, t), lines: [`<span class="dim">📂 Continuing from <b>your</b> ${esc(p.id)} work: same files, same branch, same (simulated) cloud.</span>`], tabs: (mine.tabs || []).slice(), active: mine.active || null, url: mine.url || HOME_URL, open: { ...(mine.open || {}) }, at: 0, from: "mine", fromId: p.id };
    }
    return { s: t.setup(), lines: p ? [`<span class="dim">📦 Starting from the team's version of everything up to ${esc(p.id)}.</span>`] : [], tabs: [], active: null, url: HOME_URL, open: {}, at: 0, from: p ? "team" : "fresh" };
  };
  const world = (t) => {
    if (!worlds[t.id]) {
      let W = null;
      if (savedRaw[t.id]) { try { W = JSON.parse(savedRaw[t.id]); } catch { W = null; } }
      if (!W || !W.s || W.s.v !== 1) W = startWorld(t);
      W.open = W.open || {};
      worlds[t.id] = W;
    }
    return worlds[t.id];
  };
  const saveTimers = {};
  const saveWorld = (id) => { clearTimeout(saveTimers[id]); if (worlds[id]) worlds[id].at = Date.now(); saveTimers[id] = setTimeout(async () => { delete saveTimers[id]; const W = worlds[id]; if (!W) return; const raw = JSON.stringify(W); savedRaw[id] = raw; const z = await zip(raw); if (!ls.set(WKEY(id), z)) flash("Your browser's storage is full: older tickets' work may not be saved. Use ☁️ Sync → Download a save file.", true); gistSoon(); }, 500); };
  // When the page is closing or reloading there's no time for async compression: write any
  // unsaved workspace straight away (uncompressed), so nothing you just did is lost.
  const saveNow = (id) => { const W = worlds[id]; if (!W) return; clearTimeout(saveTimers[id]); delete saveTimers[id]; const raw = JSON.stringify(W); savedRaw[id] = raw; ls.set(WKEY(id), "J" + b64u.enc(new TextEncoder().encode(raw))); };
  window.addEventListener("pagehide", () => { if (OD.ed) OD.ed.flush(); const ta = document.querySelector("#ta"); if (ta && cur) { const W = worlds[cur.id]; if (W && W.active && !SPECIAL(W.active) && OD.fs.read(W.s, W.active) !== ta.value) { OD.fs.write(W.s, W.active, ta.value); saveTimers[cur.id] = saveTimers[cur.id] || 1; } } for (const id of Object.keys(saveTimers)) saveNow(id); });
  async function loadSaved() { for (const k of ls.keys()) if (k.startsWith(WPRE)) { try { savedRaw[k.slice(WPRE.length)] = await unzip(ls.get(k)); } catch { /* ignore broken */ } } }

  // ------------------------------------------------------------------ rendering helpers
  const ansi = (txt) => esc(txt).replace(/\x1bg([\s\S]*?)\x1b0/g, '<span class="g">$1</span>').replace(/\x1br([\s\S]*?)\x1b0/g, '<span class="r">$1</span>').replace(/\x1by([\s\S]*?)\x1b0/g, '<span class="y">$1</span>').replace(/\x1b[a-z0]/g, "");
  const person = (k) => OD.PEOPLE[k];
  const prio = (p) => `<span class="prio prio-${p.toLowerCase()}">${p}</span>`;
  const app = $("#app");
  let pane = "task";
  const isWide = () => window.matchMedia("(min-width: 1000px)").matches;

  function render() { if (!P.started || !OD.TRACK_CHOSEN) landing(); else desk(); }

  // ------------------------------------------------------------------ landing
  function landing() {
    document.body.className = "landing";
    const chosen = OD.TRACK_CHOSEN;
    const PORTALS = {
      ecs: { icon: "🟧", name: "ECS portal", repo: "EnamulRahman/memos-aws-infra", where: "AWS ECS Fargate · eu-west-1 · https://tm.myegh.com", n: OD.TRACK_SETS.ecs ? OD.TRACK_SETS.ecs.tickets.length : 0,
        what: ["Build Memos from source: single-stage (2.79 GB) → multi-stage (75.8 MB), non-root", "Bootstrap stack: S3 state bucket, immutable ECR, GitHub OIDC roles", "Terraform modules: VPC, security groups, ACM, ALB, ECS Fargate, Route 53", "GitHub Actions: build → deploy (workflow_run) → health check → rollback → destroy"] },
      eks: { icon: "☸️", name: "EKS portal", repo: "EnamulRahman/EKS-memos-deployment", where: "AWS EKS · eu-west-2 · https://app.lab.myegh.com", n: OD.TRACK_SETS.eks ? OD.TRACK_SETS.eks.tickets.length : 0,
        what: ["Terraform: VPC + EKS 1.37 from the community modules, IRSA roles", "Helm via Terraform: NGINX Ingress, cert-manager, ExternalDNS, ArgoCD", "GitOps with ArgoCD, plus your real incidents: Helm forbidden, NXDOMAIN certificate, 502 from MEMOS_PORT", "Makefile, cost check, pre-commit, CI (Terraform, Checkov, Trivy), safe teardown"] },
    };
    const card = (id) => { const x = PORTALS[id], on = chosen && id === TR; return `<button class="portal ${on ? "on" : ""}" data-track="${id}" aria-pressed="${on}"><span class="pi">${x.icon}</span><h3>${x.name}${on ? ' <small class="cur">· open</small>' : ""}</h3><p class="pr">${esc(x.repo)}</p><p class="dim">${esc(x.where)} · ${x.n} tickets</p><ul>${x.what.map((w) => `<li>${esc(w)}</li>`).join("")}</ul><span class="go">${on ? "You're here ✓" : chosen ? "Switch to this portal →" : "Open this portal →"}</span></button>`; };
    const term = TR === "ecs" ? `$ docker images memos
REPOSITORY   TAG      SIZE
memos        multi    75.8MB
memos        single   2.79GB

$ gh workflow run build.yml
✓ Build and Push · passed
✓ Deploy (after Build and Push) · passed

$ curl -s https://tm.myegh.com/healthz
Service ready.` : `$ make apply
module.eks: Creation complete after 9m21s
Apply complete! Resources: 56 added.

$ kubectl get certificate -n memos
NAME        READY   SECRET
memos-tls   True    memos-tls

$ curl -s https://app.lab.myegh.com/healthz
Service ready.`;
    app.innerHTML = `
      <header class="lhead"><div class="logo"><span class="logo-mark">⬢</span> Launch Desk</div>${chosen ? `<button class="btn sm ghost" id="lsync">☁️ I have a save from another device</button>` : ""}</header>
      <main class="hero">
        <div class="hero-copy">
          <p class="kicker">A whole-project DevOps simulator · built from your own repos</p>
          <h1>${chosen ? `Memos on ${TR === "ecs" ? "ECS Fargate" : "EKS"}.<br>Ticket by ticket.` : "Ship Memos to AWS.<br>Pick your portal."}</h1>
          <p class="lede">${chosen ? (TR === "ecs" ? "Rebuild <b>memos-aws-infra</b> from scratch: a multi-stage Docker image, a bootstrap stack, Terraform modules for a private <b>Fargate</b> service behind an <b>ALB</b> with HTTPS, and keyless <b>GitHub Actions</b> that build, deploy, health-check, roll back and tear down." : "Rebuild <b>EKS-memos-deployment</b> from scratch: a VPC and <b>EKS</b> cluster with Terraform, IRSA, Helm add-ons, <b>ArgoCD</b> GitOps with automatic DNS and HTTPS, and the real incidents you hit along the way.") + " You work in a VS Code-style editor, a terminal and a simulated GitHub. A grader checks the <i>real state</i> of the world (is the image under 100 MB? is the certificate Ready? does /healthz answer?), not what you typed." : "Two portals, one app. Each one rebuilds one of your real GitHub projects, step by step, with the same files, names, regions and domains. When you finish a portal, your simulated repo matches the real one <b>file for file</b>."}</p>
          ${chosen ? `<form id="start" class="start"><input id="nm" maxlength="24" placeholder="Your name (optional)" value="${esc(P.name)}" aria-label="Your name"><button class="btn primary">${Object.keys(P.done).length ? "Continue →" : "Start day one →"}</button></form>` : ""}
          <p class="fine">Runs entirely in your browser: no AWS account, no bill, nothing real touched. Every ticket explains things like you're 12, with hints and a final answer if you're stuck.</p>
        </div>
        ${chosen ? `<div class="hero-term" aria-hidden="true"><div class="tbar"><i></i><i></i><i></i><span>dev@macbook ~/${esc(OD.REPO)} (main)</span></div><pre>${esc(term)}\n<span class="g">✓ ${esc(T[T.length - 1].id)} resolved · +${T[T.length - 1].xp} XP</span></pre></div>` : ""}
      </main>
      <section class="portals" aria-label="Portals">${card("ecs")}${card("eks")}</section>
      ${chosen ? `<section class="ladder">${OD.RANKS.map((r, i) => `<div class="rung"><span class="rn">${i + 1}</span><small>${esc(r.sprint)}</small><h3>${esc(r.title)}</h3><p>${esc(r.blurb)}</p><small>${ofRank(i).length} ticket${ofRank(i).length > 1 ? "s" : ""}</small></div>`).join("")}</section>` : ""}
      <section class="how"><div><h3>📋 Your real project</h3><p>Tickets from teammates, in the order a real build goes. Each one starts where the last ended, and its reference answer is the matching file from your repo.</p></div><div><h3>🧑‍💻 Real tools</h3><p>VS Code-style editor, browser preview, a 🐙 GitHub tab (commits, Actions runs with step logs, Run workflow, secrets) and a terminal with docker, terraform, aws, kubectl, helm, git, gh, make, dig and more.</p></div><div><h3>🧒 Explained simply</h3><p>Every ticket: an "explain like I'm 12", the why, the words you'll meet, numbered steps, traps, 3 hints, the final answer, and an interview line to steal.</p></div></section>
      <section class="prep"><h2>🎯 Learning it, not just copying it</h2><ul><li><b>The grader checks the world</b>, not your typing: any correct approach passes.</li><li><b>Real errors</b>: exec format error, AccessDenied from OIDC, Helm "forbidden", NXDOMAIN, 502 Bad Gateway, DependencyViolation. You meet them the way you did for real.</li><li><b>Ask Maya</b> when stuck: she points you in the right direction instead of giving the answer.</li><li><b>Interview stories</b>: every ticket gives you one line to explain what you did and why. Collect them under 🎤 Stories.</li></ul></section>
      <footer class="lfoot">The teammates are fictional. The projects are yours: <a href="https://github.com/EnamulRahman/memos-aws-infra">memos-aws-infra</a> and <a href="https://github.com/EnamulRahman/EKS-memos-deployment">EKS-memos-deployment</a>. The app is <a href="https://github.com/usememos/memos">Memos</a> (MIT). Progress is saved separately for each portal.</footer>`;
    $$(".portal").forEach((b) => (b.onclick = () => { const id = b.dataset.track; if (chosen && id === TR) { const f = $("#start"); if (f) f.scrollIntoView({ behavior: "smooth" }); return; } ls.set(OD.TRACK_KEY, id); location.reload(); }));
    const f = $("#start"); if (f) f.onsubmit = (e) => { e.preventDefault(); P.name = $("#nm").value.trim(); P.started = true; save(); render(); };
    const ly = $("#lsync"); if (ly) ly.onclick = () => { P.started = true; save(); render(); syncSheet(); };
  }

  // ------------------------------------------------------------------ desk
  let cur = null, liveChecks = [];
  function desk() {
    document.body.className = "desk";
    const r = rank();
    cur = Object.hasOwn(byId, P.current) && unlocked(byId[P.current]) ? byId[P.current] : T.find((t) => unlocked(t) && !P.done[t.id]) || T[T.length - 1];
    P.current = cur.id; ls.set(SAVE_KEY, JSON.stringify(P));
    const W = world(cur), s = W.s;
    const pct = Math.round((xp() / totalXp) * 100);
    app.innerHTML = `
      <header class="top">
        <div class="logo"><span class="logo-mark">⬢</span> Launch Desk <small class="bl">· ${TR.toUpperCase()} portal</small></div>
        <div class="me"><span class="rank">${esc(OD.RANKS[r].title)}</span><div class="xpbar" title="${xp()} / ${totalXp} XP"><div style="width:${pct}%"></div></div><span class="xpn">${xp()} XP</span></div>
        <div class="lay" role="group" aria-label="Layout"><button class="btn sm ghost" id="tgL" title="Show or hide the task panel">◧ <span class="bl">Task</span></button><button class="btn sm ghost" id="tgR" title="Show or hide the guide panel"><span class="bl">Guide</span> ◨</button><button class="btn sm ghost" id="tgF" title="Full screen" hidden>⛶</button></div>
        <div class="acts"><button class="btn sm ask" id="ask" title="Ask your supervisor">💬 <span class="bl">Ask Maya</span></button><button class="btn sm" id="sync" title="Continue on another device">☁️ <span class="bl">Sync</span></button><button class="btn sm" id="stories" title="Your interview stories">🎤 <span class="bl">Stories</span></button><button class="btn sm" id="binder" title="Cheat sheet">📒 <span class="bl">Binder</span></button><button class="btn sm ghost" id="menu" title="Start page">⌂</button></div>
      </header>
      <nav class="tabs" role="tablist">${[["task", "📋 Task"], ["code", "🧑‍💻 Code"], ["term", "⌨️ Terminal"], ["guide", "🧭 Guide"]].map(([k, l]) => `<button role="tab" data-p="${k}" class="${pane === k ? "on" : ""}">${l}</button>`).join("")}</nav>
      <div class="grid" data-pane="${pane}">
        <aside class="task" id="taskp"></aside>
        <main class="work">
          <section class="vscode" id="vscode">
            <div class="vs-top"><span class="vs-dots"><i></i><i></i><i></i></span><span class="vs-title">${esc(OD.REPO)} — Visual Studio Code</span><button class="link" id="reset" title="Rebuild this ticket's world from scratch">↺ Reset ticket</button><button class="mini maxb" id="maxCode" title="Maximise the editor (hide the terminal)">▢</button></div>
            <div class="vs-body">
              <nav class="explorer" id="explorer" aria-label="Explorer"></nav>
              <div class="editor"><div class="etabs" id="etabs"></div><div class="epane" id="epane"></div></div>
            </div>
            <div class="vs-status" id="vstatus"></div>
          </section>
          <div class="splitter" id="split" role="separator" aria-orientation="horizontal" aria-label="Resize the editor and terminal (arrow keys)" tabindex="0" title="Drag to resize · double-click to reset"></div>
          <section class="term" id="term" aria-label="Terminal">
            <div class="tbar"><span class="ttab">TERMINAL</span><span class="dim">zsh · ${esc(s.host)}</span><button class="link" id="tclear" title="Clear (Ctrl+L)">clear</button><button class="mini maxb" id="maxTerm" title="Maximise the terminal (hide the editor)">▢</button></div>
            <div class="tscroll" id="tscroll">
              <div class="out" id="out" tabindex="-1"></div>
              <form class="in" id="cmdf" autocomplete="off"><label id="pr" for="cmd"></label><input id="cmd" spellcheck="false" autocapitalize="off" autocomplete="off" enterkeyhint="send" aria-label="Command"><button class="run" title="Run">⏎</button></form>
            </div>
          </section>
        </main>
        <aside class="guide" id="guide"></aside>
      </div>
      <aside id="chat" class="chat" hidden></aside>
      <div id="modal" class="modal" hidden></div>`;
    $$(".tabs button").forEach((b) => (b.onclick = () => setPane(b.dataset.p)));
    $("#menu").onclick = () => { P.started = false; save(); render(); };
    $("#sync").onclick = syncSheet;
    $("#binder").onclick = binder;
    $("#stories").onclick = stories;
    $("#ask").onclick = () => { const c = $("#chat"); c.hidden = !c.hidden; if (!c.hidden) chat(); };
    $("#reset").onclick = () => { if (!confirm(`Reset ${cur.id}? Your files and terminal for this ticket go back to the start.`)) return; const from = world(cur).from; delete savedRaw[cur.id]; ls.del(WKEY(cur.id)); worlds[cur.id] = startWorld(cur, from === "team" ? "team" : "mine"); render(); flash("Ticket reset. Fresh start! 🌱"); };
    $("#tclear").onclick = () => { W.lines.length = 0; paintTerm(); };
    layoutControls();
    taskPanel(); guidePanel(); explorer(); editorTabs(); terminal();
    refreshChecks(true);
  }

  // ------------------------------------------------------------------ layout: hide side panels, resize editor/terminal, maximise, full screen
  const UI_KEY = "launchdesk.ui";
  const UI = (() => { const d = { left: true, right: true, split: 0.58, max: "" }; try { const v = JSON.parse(ls.get(UI_KEY) || "{}"); return { left: v.left !== false, right: v.right !== false, split: Math.min(0.85, Math.max(0.15, Number(v.split) || d.split)), max: ["code", "term"].includes(v.max) ? v.max : "" }; } catch { return d; } })();
  const saveUI = () => ls.set(UI_KEY, JSON.stringify(UI));
  function applyLayout() {
    const g = $(".grid"), w = $(".work"); if (!g || !w) return;
    g.classList.toggle("no-left", !UI.left); g.classList.toggle("no-right", !UI.right);
    w.dataset.max = UI.max; w.style.setProperty("--split", `${Math.round(UI.split * 1000) / 10}%`);
    sizeEditor();
    const set = (id, on, label) => { const b = $(id); if (b) { b.setAttribute("aria-pressed", String(on)); if (label) b.title = label; } };
    set("#tgL", UI.left, UI.left ? "Hide the task panel" : "Show the task panel");
    set("#tgR", UI.right, UI.right ? "Hide the guide panel" : "Show the guide panel");
    set("#maxCode", UI.max === "code", UI.max === "code" ? "Restore the terminal" : "Maximise the editor (hide the terminal)");
    set("#maxTerm", UI.max === "term", UI.max === "term" ? "Restore the editor" : "Maximise the terminal (hide the editor)");
    const sp = $("#split"); if (sp) sp.setAttribute("aria-valuenow", String(Math.round(UI.split * 100)));
  }
  // Give the editor an exact pixel height (not a percentage), so its bottom always sits right on top of
  // the divider and terminal in every browser, and follow window/panel size changes.
  function sizeEditor() {
    const w = $(".work"), v = $("#vscode"); if (!w || !v) return;
    if (!isWide() || UI.max) { v.style.flex = ""; v.style.height = ""; return; }
    const sp = $("#split"), total = w.clientHeight - (sp ? sp.offsetHeight : 0);
    const px = Math.max(120, Math.min(total - 90, Math.round(total * UI.split)));
    v.style.flex = "0 0 auto"; v.style.height = `${px}px`;
  }
  let editorObserver = null;
  function layoutControls() {
    if (editorObserver) editorObserver.disconnect();
    if (typeof ResizeObserver === "function") { editorObserver = new ResizeObserver(() => sizeEditor()); editorObserver.observe($(".work")); }
    $("#tgL").onclick = () => { UI.left = !UI.left; saveUI(); applyLayout(); };
    $("#tgR").onclick = () => { UI.right = !UI.right; saveUI(); applyLayout(); };
    $("#maxCode").onclick = () => { UI.max = UI.max === "code" ? "" : "code"; saveUI(); applyLayout(); };
    $("#maxTerm").onclick = () => { UI.max = UI.max === "term" ? "" : "term"; saveUI(); applyLayout(); };
    const fs = $("#tgF");
    if (document.fullscreenEnabled) {
      fs.hidden = false;
      const label = () => { const on = !!document.fullscreenElement; fs.textContent = on ? "⤡" : "⛶"; fs.title = on ? "Exit full screen" : "Full screen"; fs.setAttribute("aria-pressed", String(on)); };
      fs.onclick = () => { (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => flash("Your browser didn't allow full screen.", true)); };
      document.onfullscreenchange = label; label();
    }
    const sp = $("#split"), work = $(".work");
    const setSplit = (v) => { UI.split = Math.min(0.85, Math.max(0.15, v)); applyLayout(); };
    sp.onpointerdown = (e) => {
      e.preventDefault(); sp.setPointerCapture(e.pointerId); sp.classList.add("drag"); document.body.classList.add("resizing");
      const r = work.getBoundingClientRect(), total = r.height - sp.offsetHeight;
      sp.onpointermove = (ev) => setSplit((ev.clientY - r.top - sp.offsetHeight / 2) / total);
      sp.onpointerup = sp.onpointercancel = () => { sp.onpointermove = null; sp.classList.remove("drag"); document.body.classList.remove("resizing"); saveUI(); };
    };
    sp.ondblclick = () => { setSplit(0.58); saveUI(); };
    sp.onkeydown = (e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setSplit(UI.split + (e.key === "ArrowUp" ? -0.05 : 0.05)); saveUI(); } };
    applyLayout();
  }
  function setPane(p) { pane = p; const g = $(".grid"); if (g) g.dataset.pane = p; $$(".tabs button").forEach((x) => x.classList.toggle("on", x.dataset.p === p)); if (p === "term") setTimeout(() => $("#cmd") && $("#cmd").focus(), 30); if (p === "code") renderEditor(); }

  function startBanner(t) {
    const W = world(t), p = prevTicket(t); if (!p) return "";
    if (W.from === "mine") return `<div class="startfrom">📂 Continuing from <b>your ${esc(W.fromId)}</b> work. <button class="link" id="useTeam">Stuck? Use the team's version instead</button></div>`;
    const can = !!prevWork(t);
    return `<div class="startfrom">📦 Started from the <b>team's version</b> of the earlier tickets${can ? `. <button class="link" id="useMine">Use my ${esc(p.id)} work instead</button>` : ` (finish ${esc(p.id)} to carry your own work forward).`}</div>`;
  }
  function switchStart(mode) {
    const t = cur, label = mode === "team" ? "the team's version" : "your own previous work";
    if (!confirm(`Restart ${t.id} from ${label}?\n\nWhat you've done in ${t.id} so far will be replaced.`)) return;
    worlds[t.id] = startWorld(t, mode); saveWorld(t.id); saveNow(t.id); render(); flash(mode === "team" ? "Switched to the team's version. 📦" : "Now continuing from your own work. 📂");
  }

  // ------------------------------------------------------------------ task panel (left)
  function taskPanel() {
    const t = cur, p = person(t.from), r = rank();
    $("#taskp").innerHTML = `
      <article class="ticket">
        <div class="t-head"><span class="tk-id">${t.id}</span>${prio(t.priority)}<span class="topic">${esc(t.topic)}</span><span class="time">⏱ ~${esc(t.time)}</span></div>
        <h2>${esc(t.title)}</h2>
        <div class="msg"><span class="av">${p.avatar}</span><div><b>${esc(p.name)}</b> <small>${esc(p.role)}</small><p>${t.message}</p></div></div>
      </article>
      ${startBanner(t)}
      <section class="done-when"><h3>✅ Done when <small id="ccount"></small></h3><ul class="checks" id="live"></ul><button class="btn primary wide" id="resolve">${P.done[t.id] ? "Re-check" : "Resolve ticket"} <small>(${t.xp} XP)</small></button><div id="grade"></div></section>
      <section class="board"><h3>🗂️ Project board</h3>
        ${OD.RANKS.map((rk, i) => { const locked = !P.unlockAll && i > r; return `<details class="grp ${locked ? "locked" : ""}" ${i === t.rank ? "open" : ""}><summary>${locked ? "🔒 " : ofRank(i).every((x) => P.done[x.id]) ? "✅ " : ""}${esc(rk.sprint)} <small>${ofRank(i).filter((x) => P.done[x.id]).length}/${ofRank(i).length}</small></summary>${ofRank(i).map((x) => `<button class="tk ${x.id === t.id ? "on" : ""} ${P.done[x.id] ? "done" : ""}" data-id="${x.id}" ${locked ? "disabled" : ""}><span class="tk-id">${x.id}</span><span class="tk-t">${esc(x.title)}</span><span class="tk-m">${P.done[x.id] ? `✓ ${P.done[x.id].xp} XP` : `${person(x.from).avatar} ${esc(x.topic)} · ~${esc(x.time)}`}</span></button>`).join("")}</details>`; }).join("")}
        ${r < OD.RANKS.length - 1 && !P.unlockAll ? `<p class="promo">Finish ${esc(OD.RANKS[r].sprint)} to be promoted to <b>${esc(OD.RANKS[r + 1].title)}</b>.</p>` : ""}
        <label class="unlock"><input type="checkbox" id="unlockAll" ${P.unlockAll ? "checked" : ""}> Unlock every ticket (jump straight to Terraform, ArgoCD…)</label>
      </section>`;
    $$("#taskp .tk").forEach((b) => (b.onclick = () => { P.current = b.dataset.id; save(); pane = isWide() ? pane : "task"; render(); }));
    $("#unlockAll").onchange = (e) => { P.unlockAll = e.target.checked; save(); render(); };
    $("#resolve").onclick = () => grade(cur);
    const ut = $("#useTeam"); if (ut) ut.onclick = () => switchStart("team");
    const um = $("#useMine"); if (um) um.onclick = () => switchStart("mine");
  }
  let checkTimer = null;
  function refreshChecks(now) {
    clearTimeout(checkTimer);
    const go = () => {
      const s = world(cur).s;
      try { liveChecks = cur.checks(s); } catch (e) { console.error(e); liveChecks = []; }
      const ul = $("#live"); if (!ul) return;
      ul.innerHTML = liveChecks.map((c) => `<li class="${c.ok ? "ok" : "no"}">${c.ok ? "✓" : "○"} ${esc(c.label)}</li>`).join("");
      const n = liveChecks.filter((c) => c.ok).length;
      $("#ccount").textContent = `${n}/${liveChecks.length}`;
      $("#resolve").classList.toggle("ready", n === liveChecks.length && !!liveChecks.length);
    };
    if (now) go(); else checkTimer = setTimeout(go, 120);
  }

  // ------------------------------------------------------------------ guide (right)
  function guidePanel() {
    const t = cur, b = t.brief, nh = P.hints[t.id] || 0, shown = !!P.answers[t.id];
    const steps = P.steps[t.id] || [];
    const s = world(t).s;
    $("#guide").innerHTML = `
      <details class="rb eli" open><summary>🧒 Explain it like I'm 12</summary><p>${b.eli12}</p></details>
      <details class="rb" open><summary>🎯 Your mission</summary><p>${b.what}</p></details>
      <details class="rb" open><summary>🤔 Why this matters</summary><p>${b.why}</p></details>
      <details class="rb words" open><summary>📚 Words you'll meet</summary><dl>${b.words.map(([w, d]) => `<dt>${esc(w)}</dt><dd>${d}</dd>`).join("")}</dl></details>
      <details class="rb sop" open><summary>🧭 Steps <small>(tick them off)</small></summary><ol>${b.steps.map((x, i) => `<li class="${steps[i] ? "ticked" : ""}"><label><input type="checkbox" data-i="${i}" ${steps[i] ? "checked" : ""}><span>${x}</span></label></li>`).join("")}</ol></details>
      ${b.traps && b.traps.length ? `<details class="rb traps"><summary>⚠️ Watch out for</summary><ul>${b.traps.map((x) => `<li>${x}</li>`).join("")}</ul></details>` : ""}
      <div class="rb hints"><h3>💡 Hints <small>(free, one at a time)</small></h3>${t.hints.slice(0, nh).map((h, i) => `<p class="hint"><b>${["Nudge", "Closer", "Almost there"][i]}:</b> <span>${esc(h)}</span></p>`).join("")}${nh < t.hints.length ? `<button class="btn sm" id="hintb">Show ${["a nudge", "a closer hint", "the last hint"][nh]}</button>` : ""}</div>
      <div class="rb answer"><h3>🏁 Final answer</h3>${shown ? answerHtml(t, s) : `<p class="dim">Stuck, or want to check your work? The full solution, step by step. (Try the hints first: you learn more by getting it slightly wrong.)</p><button class="btn sm" id="ansb">Reveal the final answer</button>`}</div>`;
    $$("#guide .sop input").forEach((c) => (c.onchange = () => { const a = P.steps[t.id] = P.steps[t.id] || []; a[c.dataset.i] = c.checked; c.closest("li").classList.toggle("ticked", c.checked); save(); }));
    const hb = $("#hintb"); if (hb) hb.onclick = () => { P.hints[t.id] = nh + 1; save(); guidePanel(); };
    const ab = $("#ansb"); if (ab) ab.onclick = () => { if (nh < 3 && !confirm("Reveal the full answer? (You still get the XP.)")) return; P.answers[t.id] = true; save(); guidePanel(); };
    $$("#guide [data-copy]").forEach((x) => (x.onclick = async () => { const v = x.dataset.copy; try { await navigator.clipboard.writeText(v); flash("Copied ✂️"); } catch { flash("Couldn't copy: select it by hand."); } }));
    $$("#guide [data-run]").forEach((x) => (x.onclick = () => { exec(x.dataset.run); if (!isWide()) setPane("term"); }));
    $$("#guide [data-put]").forEach((x) => (x.onclick = () => { const st = OD.solutionOf(t, world(t).s)[Number(x.dataset.put)]; const fp = st.h ? `${OD.HOME}/${st.h}` : `${OD.ROOT}/${st.f}`; FS.write(world(t).s, fp, st.c); if (st.f) openFile(fp); afterChange(); flash(`Wrote ${st.f || "~/" + st.h}. Read it through before you run anything!`); if (!isWide()) setPane("code"); }));
  }
  function answerHtml(t, s) {
    const steps = OD.solutionOf(t, s);
    let n = 0;
    return `<ol class="ans">${steps.map((st, i) => {
      if (typeof st === "string") { if (st === "yes") return `<li><span class="dim">Type</span> <code>yes</code> <span class="dim">when Terraform asks</span> <button class="mini" data-run="yes">▶</button></li>`; n++; const asks = /(^|&&\s*|;\s*)terraform( -chdir=\S+)? (apply|destroy)(?!.*-auto-approve)|^make apply/.test(st) && !/\.tfplan$|tfplan$/.test(st); return `<li><code class="cmd">$ ${esc(st)}</code> <button class="mini" data-run="${esc(st)}" title="Run it in the terminal">▶</button><button class="mini" data-copy="${esc(st)}" title="Copy">⧉</button>${asks ? `<br><span class="dim">…then read the plan and type</span> <code>yes</code> <button class="mini" data-run="yes">▶</button>` : ""}</li>`; }
      if (st.f || st.h) return `<li class="af"><div class="afh">📝 <b>${esc(st.f || "~/" + st.h)}</b>${st.h ? ' <span class="dim">(in your home folder, not the repo)</span>' : ""}<span class="sp"></span><button class="mini" data-put="${i}" title="Write this into the file (overwrites it)">Put in file</button><button class="mini" data-copy="${esc(st.c)}">⧉ Copy</button></div><pre>${esc(st.c)}</pre></li>`;
      if (st.todo) return `<li>In the 🌐 <b>Preview</b> tab (${esc(st.url)}), add a todo: <i>${esc(st.todo)}</i></li>`;
      return "";
    }).join("")}</ol>${n ? "" : ""}`;
  }

  // ------------------------------------------------------------------ explorer
  const EXCLUDE = (p) => /\/(node_modules|\.next|\.terraform|\.git)(\/|$)/.test(p);
  let gitDeco = {};
  function explorer() {
    const W = world(cur), s = W.s;
    try { const st = OD.gitStatus(s); gitDeco = {}; for (const [k, p] of st.staged.concat(st.unstaged)) gitDeco[p] = k === "deleted" ? "D" : "M"; for (const p of st.untracked) gitDeco[p] = "U"; for (const p of Object.keys(st.work)) if (!st.head[p] && !gitDeco[p]) gitDeco[p] = "A"; } catch { gitDeco = {}; }
    const tree = (dir, depth) => FS.list(s, dir).filter((n) => !EXCLUDE(`${dir}/${n}`)).sort((a, b) => (FS.isDir(s, `${dir}/${b}`) - FS.isDir(s, `${dir}/${a}`)) || a.localeCompare(b)).map((n) => {
      const p = `${dir}/${n}`, rel = OD.rel(p), d = FS.isDir(s, p);
      const deco = d ? (Object.keys(gitDeco).some((k) => k.startsWith(rel + "/")) ? "dirty" : "") : gitDeco[rel] || "";
      if (d) { const open = W.open[rel]; return `<div class="ex-row dir ${deco}" data-dir="${esc(rel)}" style="padding-left:${6 + depth * 12}px"><span class="tw">${open ? "▾" : "▸"}</span>${OD.folderIcon(rel, open)}<span class="fn">${esc(n)}</span></div>${open ? tree(p, depth + 1) : ""}`; }
      return `<div class="ex-row file ${W.active === p ? "on" : ""} g-${deco}" data-file="${esc(p)}" style="padding-left:${18 + depth * 12}px">${OD.fileIcon(rel)}<span class="fn">${esc(n)}</span>${deco ? `<span class="gd">${deco}</span>` : ""}<button class="xdel" data-del="${esc(p)}" title="Delete">🗑</button></div>`;
    }).join("");
    $("#explorer").innerHTML = `<div class="ex-h"><span>EXPLORER</span><span class="sp"></span><button class="mini" id="nf" title="New file">＋📄</button><button class="mini" id="nd" title="New folder">＋📁</button><button class="mini" id="excl" title="Collapse all">⊟</button></div><div class="ex-tree">${tree(OD.ROOT, 0)}</div><select id="exsel" class="exsel" aria-label="Open a file"><option value="">📂 Open a file…</option>${FS.walk(s, OD.ROOT).filter((p) => !EXCLUDE(p)).map((p) => `<option value="${esc(p)}" ${W.active === p ? "selected" : ""}>${esc(OD.rel(p))}</option>`).join("")}</select>`;
    $$("#explorer [data-dir]").forEach((x) => (x.onclick = () => { const k = x.dataset.dir; W.open[k] = !W.open[k]; explorer(); }));
    $$("#explorer [data-file]").forEach((x) => (x.onclick = (e) => { if (e.target.dataset.del) return; openFile(x.dataset.file, true); }));
    $$("#explorer [data-del]").forEach((x) => (x.onclick = () => { const p = x.dataset.del; if (!confirm(`Delete ${OD.rel(p)}?`)) return; FS.rm(s, p); W.tabs = W.tabs.filter((tb) => tb !== p); if (W.active === p) W.active = W.tabs[0] || null; afterChange(); editorTabs(); }));
    $("#exsel").onchange = (e) => e.target.value && openFile(e.target.value);
    $("#nf").onclick = () => { const n = prompt(`New file (path inside ~/${OD.REPO}), e.g. ${TR === "ecs" ? "Dockerfile or infra/main.tf" : "terraform/vpc.tf or k8s/memos.yaml"}:`); if (!n) return; const p = FS.norm(s, n.trim(), OD.ROOT); if (!p.startsWith(OD.ROOT + "/")) return flash("Keep it inside the project folder.", true); if (!FS.isFile(s, p)) FS.write(s, p, ""); let d = FS.parent(p); while (d.startsWith(OD.ROOT + "/")) { W.open[OD.rel(d)] = true; d = FS.parent(d); } openFile(p); afterChange(); };
    $("#nd").onclick = () => { const n = prompt(`New folder (inside ~/${OD.REPO}), e.g. ${TR === "ecs" ? "infra/modules/vpc" : "helm"}:`); if (!n) return; const p = FS.norm(s, n.trim(), OD.ROOT); FS.mkdir(s, p); let d = p; while (d.startsWith(OD.ROOT + "/")) { W.open[OD.rel(d)] = true; d = FS.parent(d); } afterChange(); };
    $("#excl").onclick = () => { W.open = {}; explorer(); };
    vstatus();
  }
  let caret = null, wantFocus = false; // where the cursor is in the open file; focus the editor on the next render
  function vstatus() {
    const W = world(cur), s = W.s, el = $("#vstatus"); if (!el) return;
    const st = (() => { try { return OD.gitStatus(s); } catch { return null; } })();
    const changes = st ? st.staged.length + st.unstaged.length + st.untracked.length : 0;
    const file = W.active && !SPECIAL(W.active), vsc = OD.ed && OD.ed.active(), pr = vsc && file ? OD.ed.problemCount() : null;
    el.innerHTML = `<span title="Branch${changes ? " · uncommitted changes" : ""}">⎇ ${esc(s.git.branch)}${changes ? ` · ${changes} change${changes > 1 ? "s" : ""}` : " ✓"}</span>${pr ? `<button class="sb" id="sbprob" title="Problems in this file (click: go to the next one)">⊗ ${pr.e} ⚠ ${pr.w}</button>` : ""}<span class="sp"></span>${file ? `${caret && vsc ? `<span>Ln ${caret.ln}, Col ${caret.col}${caret.sel ? ` (${caret.sel} selected)` : ""}</span>` : ""}<span class="sbx">Spaces: 2</span><span class="sbx">UTF-8</span><span class="sbx">LF</span><span>{ } ${esc(OD.langName(W.active))}</span><span id="savest" class="sbx">✓ auto-saved</span>` : ""}<button class="sb" id="sbed" title="${vsc ? "VS Code editor (Monaco): suggestions, snippets, squiggles. Click to switch to the simple editor." : "Simple editor. Click to switch to the VS Code editor (suggestions, autocomplete, squiggles)."}">${vsc ? "⌨ VS Code editor" : "✎ Simple editor"}</button>`;
    const sp = $("#sbprob"); if (sp) sp.onclick = () => OD.ed.run("editor.action.marker.next");
    $("#sbed").onclick = () => { if (OD.ed.active()) { OD.ed.flush(); OD.ed.setPref("simple"); } else { OD.ed.setPref("vscode"); if (!OD.ed.ready) flash("Loading the VS Code editor…"); } renderEditor(); };
  }
  // ------------------------------------------------------------------ editor + preview
  const lang = (p) => { const n = FS.base(String(p)); return /^Dockerfile/.test(n) ? "Dockerfile" : /\.tf$|\.tfvars$|\.hcl$/.test(n) ? "HCL" : /\.ya?ml$/.test(n) ? "YAML" : /\.json$/.test(n) ? "JSON" : /\.(tsx?|m?js)$/.test(n) ? "TypeScript" : /\.md$/.test(n) ? "Markdown" : /\.tpl$/.test(n) ? "Helm" : "Plain Text"; };
  function openFile(p, focus) { const W = world(cur); wantFocus = !!focus; if (!W.tabs.includes(p)) W.tabs.push(p); if (W.tabs.length > 8) W.tabs.splice(0, W.tabs.length - 8); W.active = p; let d = FS.parent(p); while (d.startsWith(OD.ROOT + "/")) { W.open[OD.rel(d)] = true; d = FS.parent(d); } saveWorld(cur.id); editorTabs(); explorer(); if (!isWide() && pane !== "code") setPane("code"); }
  // Ctrl+P: VS Code's "Go to File" (type part of a name, Enter opens it)
  function quickOpen() {
    const W = world(cur), s = W.s, vs = $("#vscode"); if (!vs || !cur) return;
    const old = $(".qo"); if (old) { old.querySelector("input").focus(); return; }
    const files = FS.walk(s, OD.ROOT).filter((p) => !EXCLUDE(p)).map((p) => OD.rel(p));
    const box = document.createElement("div"); box.className = "qo";
    box.innerHTML = `<input id="qoi" placeholder="Search files by name" spellcheck="false" autocomplete="off" aria-label="Go to file"><div class="qol" id="qol" role="listbox"></div>`;
    vs.appendChild(box);
    const inp = $("#qoi"), list = $("#qol"); let sel = 0, hits = [];
    const score = (q, f) => { if (!q) return 1; const lf = f.toLowerCase(), b = lf.split("/").pop(); if (b.startsWith(q)) return 100 - b.length; if (b.includes(q)) return 80 - b.length; let i = 0; for (const c of lf) if (c === q[i]) i++; return i === q.length ? 40 - f.length / 10 : 0; };
    const paint = () => {
      const q = inp.value.trim().toLowerCase().replace(/\s+/g, "");
      hits = files.map((f) => [score(q, f), f]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 12).map((x) => x[1]);
      sel = Math.min(sel, Math.max(0, hits.length - 1));
      list.innerHTML = hits.map((f, i) => `<div class="qoi ${i === sel ? "on" : ""}" data-f="${esc(f)}" role="option">${OD.fileIcon(f)}<b>${esc(f.split("/").pop())}</b><span class="dim">${esc(f.split("/").slice(0, -1).join("/"))}</span></div>`).join("") || `<div class="qoi dim">No matching files</div>`;
      $$(".qoi[data-f]").forEach((x) => (x.onmousedown = (e) => { e.preventDefault(); go(x.dataset.f); }));
    };
    const close = () => { box.remove(); };
    const go = (f) => { close(); openFile(`${OD.ROOT}/${f}`, true); };
    inp.oninput = () => { sel = 0; paint(); };
    inp.onkeydown = (e) => { if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(hits.length - 1, sel + 1); paint(); } else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); paint(); } else if (e.key === "Enter") { e.preventDefault(); if (hits[sel]) go(hits[sel]); } else if (e.key === "Escape") { e.preventDefault(); close(); } };
    inp.onblur = () => setTimeout(close, 120);
    paint(); inp.focus();
  }
  function openGitHub(view) { const W = world(cur); W.gh = W.gh || {}; if (view) W.gh.view = view; if (!W.tabs.includes("github")) W.tabs.push("github"); W.active = "github"; saveWorld(cur.id); editorTabs(); if (!isWide() && pane !== "code") setPane("code"); }
  function openPreview(url) { const W = world(cur); if (url) W.url = /^[a-z]+:\/\//.test(url) ? url : "http://" + url; if (!W.tabs.includes("preview")) W.tabs.push("preview"); W.active = "preview"; saveWorld(cur.id); editorTabs(); if (!isWide() && pane !== "code") setPane("code"); }
  function editorTabs() {
    const W = world(cur), s = W.s;
    W.tabs = W.tabs.filter((p) => SPECIAL(p) || FS.isFile(s, p));
    if (W.active && !SPECIAL(W.active) && !FS.isFile(s, W.active)) W.active = W.tabs[0] || null;
    $("#etabs").innerHTML = W.tabs.map((p) => `<button class="etab ${W.active === p ? "on" : ""}" data-tab="${esc(p)}" title="${esc(p === "preview" ? W.url : p === "github" ? "github.com/" + OD.ORG + "/" + OD.REPO : OD.rel(p))}">${p === "preview" ? "🌐 Preview" : p === "github" ? "🐙 GitHub" : `${OD.fileIcon(OD.rel(p))}${esc(FS.base(p))}`}<span class="x" data-close="${esc(p)}">×</span></button>`).join("") + (W.tabs.includes("preview") ? "" : `<button class="etab add" data-tab="preview" title="Open the browser preview">🌐 Preview</button>`) + (W.tabs.includes("github") ? "" : `<button class="etab add" data-tab="github" title="Open your repo on (simulated) GitHub: code, commits, Actions runs, secrets">🐙 GitHub</button>`);
    $$("#etabs [data-tab]").forEach((b) => (b.onclick = (e) => { if (e.target.dataset.close) { W.tabs = W.tabs.filter((x) => x !== e.target.dataset.close); if (W.active === e.target.dataset.close) W.active = W.tabs[W.tabs.length - 1] || null; saveWorld(cur.id); editorTabs(); explorer(); return; } if (b.dataset.tab === "preview") openPreview(); else if (b.dataset.tab === "github") openGitHub(); else { W.active = b.dataset.tab; editorTabs(); explorer(); } }));
    renderEditor();
  }
  function renderEditor() {
    const W = world(cur), s = W.s, ep = $("#epane"); if (!ep) return;
    if (!W.active || SPECIAL(W.active)) { if (OD.ed) OD.ed.detach(); caret = null; }
    if (!W.active) { ep.innerHTML = `<div class="welcome"><h3>👋 Nothing open</h3><p>Click a file in the Explorer, or type <code>code Dockerfile</code> in the terminal to create/open one.</p><p>Open the <b>🌐 Preview</b> tab to see the app in a browser.</p><p class="dim">Files save automatically as you type.</p></div>`; vstatus(); return; }
    if (W.active === "preview") return renderPreview();
    if (W.active === "github") return renderGitHub();
    const p = W.active, L = lang(p);
    const oldTa = $("#ta"); if (oldTa && oldTa.dataset.path && FS.isFile(s, oldTa.dataset.path) && FS.read(s, oldTa.dataset.path) !== oldTa.value) { FS.write(s, oldTa.dataset.path, oldTa.value); afterChange(true); }
    const content = FS.read(s, p) ?? "";
    const crumbs = `<div class="crumbs">${OD.rel(p).split("/").map((x, i, a) => (i === a.length - 1 ? `${OD.fileIcon(OD.rel(p))}${esc(x)}` : esc(x))).join(' <span class="cs">›</span> ')}</div>`;
    if (OD.ed && OD.ed.wanted() && !OD.ed.ready && !OD.ed.failed) OD.ed.load(() => { const a = document.activeElement; if (!(a && a.id === "ta")) renderEditor(); });
    if (OD.ed && OD.ed.active()) {
      ep.innerHTML = `${crumbs}<div class="mhost" id="mhost"></div>`;
      const focus = wantFocus; wantFocus = false;
      OD.ed.mount($("#mhost"), {
        wid: cur.id, s, path: p, value: content, focus,
        onChange: (v) => { if (FS.read(s, p) === v) return; FS.write(s, p, v); afterChange(true); const ss = $("#savest"); if (ss) ss.textContent = "✓ auto-saved"; },
        onDirty: () => { const ss = $("#savest"); if (ss) ss.textContent = "● saving…"; },
        onSave: () => flash("Saved 💾"),
        onCursor: (ln, col, sel) => { caret = { ln, col, sel }; vstatus(); },
        onQuickOpen: () => quickOpen(),
        onTerminal: () => { const c = $("#cmd"); if (c) c.focus(); },
      });
      vstatus(); return;
    }
    ep.innerHTML = `${crumbs}<div class="code"><div class="gutter" id="gut"></div><div class="cwrap"><pre class="hl" id="hl" aria-hidden="true"></pre><textarea id="ta" data-path="${esc(p)}" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="Editor for ${esc(OD.rel(p))}"></textarea></div></div>`;
    const ta = $("#ta"), hl = $("#hl"), gut = $("#gut");
    ta.value = content;
    const paint = () => { hl.innerHTML = highlight(L, ta.value) + "\n"; const n = ta.value.split("\n").length; gut.innerHTML = Array.from({ length: n }, (_, i) => `<span>${i + 1}</span>`).join(""); };
    paint();
    let t = null;
    ta.oninput = () => { paint(); const ss = $("#savest"); if (ss) ss.textContent = `${L} · ● saving…`; clearTimeout(t); t = setTimeout(() => { FS.write(s, p, ta.value); afterChange(true); const s2 = $("#savest"); if (s2) s2.textContent = `${L} · ✓ auto-saved`; }, 350); };
    ta.onscroll = () => { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; gut.scrollTop = ta.scrollTop; };
    ta.onkeydown = (e) => {
      if (e.key === "Tab") { e.preventDefault(); const a = ta.selectionStart; ta.setRangeText("  ", a, ta.selectionEnd, "end"); ta.oninput(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); clearTimeout(t); FS.write(s, p, ta.value); afterChange(true); flash("Saved 💾"); }
      else if (e.key === "Enter") { const a = ta.selectionStart; const line = ta.value.slice(0, a).split("\n").pop(); const ind = (line.match(/^\s*/) || [""])[0] + (/[{[(:]\s*$/.test(line) && L !== "Dockerfile" ? "  " : ""); e.preventDefault(); ta.setRangeText("\n" + ind, a, ta.selectionEnd, "end"); ta.oninput(); }
    };
    ta.onblur = () => { if (FS.read(s, p) !== ta.value) { clearTimeout(t); FS.write(s, p, ta.value); afterChange(true); } };
    vstatus();
  }
  const HL = {
    Dockerfile: [[/#.*/, "cm"], [/^\s*(FROM|WORKDIR|COPY|ADD|RUN|ENV|ARG|USER|EXPOSE|CMD|ENTRYPOINT|LABEL|HEALTHCHECK|VOLUME|SHELL)\b/i, "kw"], [/"(?:[^"\\]|\\.)*"/, "str"], [/--[\w-]+(=\S+)?/, "fl"], [/\bAS\b/i, "kw"]],
    HCL: [[/#.*|\/\/.*/, "cm"], [/"(?:[^"\\]|\\.)*"/, "str"], [/^\s*(resource|module|data|variable|output|provider|terraform|locals|backend|required_providers)\b/, "kw"], [/^\s*[\w-]+(?=\s*=)/, "key"], [/\b(true|false|null)\b|\b\d+\b/, "num"], [/\b(var|local|module|data|path)\.[\w.\-[\]"]+/, "ref"]],
    YAML: [[/#.*/, "cm"], [/\{\{.*?\}\}/, "tpl"], [/^\s*-?\s*[\w./"'-]+(?=:(\s|$))/, "key"], [/"(?:[^"\\]|\\.)*"|'[^']*'/, "str"], [/\b(true|false|null)\b|\b\d+\b/, "num"], [/\$\{\{.*?\}\}/, "tpl"]],
    Helm: [[/\{\{.*?\}\}/, "tpl"]],
    JSON: [[/"(?:[^"\\]|\\.)*"(?=\s*:)/, "key"], [/"(?:[^"\\]|\\.)*"/, "str"], [/\b(true|false|null)\b|-?\b\d+(\.\d+)?\b/, "num"]],
    TypeScript: [[/\/\/.*/, "cm"], [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/, "str"], [/\b(import|from|export|default|const|let|function|return|async|await|type|if|else|new|var|declare|global)\b/, "kw"], [/\b(true|false|null|undefined)\b|\b\d+\b/, "num"]],
    Markdown: [[/^#+ .*/, "kw"], [/`[^`]*`/, "str"]],
  };
  function highlight(L, text) {
    const rules = HL[L]; if (!rules) return esc(text);
    return text.split("\n").map((line) => {
      let out = "", i = 0;
      while (i < line.length) {
        let best = null;
        for (const [re, cls] of rules) { const r = new RegExp(re.source, re.flags.replace("g", "")); const sub = line.slice(i); const m = r.exec(sub); if (!m || !m[0]) continue; if (re.source.startsWith("^") && i > 0) continue; if (!best || m.index < best.idx) best = { idx: m.index, len: m[0].length, cls }; }
        if (!best) { out += esc(line.slice(i)); break; }
        out += esc(line.slice(i, i + best.idx)) + `<span class="c-${best.cls}">${esc(line.substr(i + best.idx, best.len))}</span>`;
        i += best.idx + best.len;
      }
      return out;
    }).join("\n");
  }
  function renderPreview() {
    const W = world(cur), s = W.s, ep = $("#epane");
    const r = OD.http(s, W.url);
    let body;
    if (r.error) body = `<div class="perr"><h3>🦖 This site can’t be reached</h3><pre>${esc(r.msg)}</pre><p class="dim">The browser preview uses the same simulated network as curl.${/localhost/.test(W.url) ? " Is something running on that port? (docker run -p …, or kubectl port-forward)" : ""}</p></div>`;
    else if (r.argoUi) body = argoUi(s);
    else if (r.app) {
      OD.note(s, "visited:" + String(r.app.where || "?").split(":")[0]);
      if (r.app.memos) {
        const key = String(r.app.where || "local"); s.stores[key] = s.stores[key] || { memos: [] }; const ms = s.stores[key].memos;
        body = `<div class="memosapp"><aside><b>✍️ Memos</b><span class="dim">v${esc(OD.MEMOS_VERSION || "0.26.0")}</span></aside><main><form id="addf"><textarea id="addi" maxlength="500" placeholder="Any thoughts…" aria-label="New memo"></textarea><button class="btn sm primary">Save</button></form>${ms.length ? ms.map((x, i) => `<article><small class="dim">${esc(x.at)}</small><p>${esc(x.text)}</p><button class="del" data-d="${i}">Delete</button></article>`).join("") : `<p class="empty">No memos yet. Write your first one above.</p>`}<footer>served by ${esc(r.app.where || "")}${r.app.pod ? ` (${esc(r.app.pod)})` : ""}${r.server ? ` · via ${esc(r.server)}` : ""}</footer></main></div>`;
      } else body = `<div class="perr ok"><h3>${r.status} <small class="dim">${esc(r.type || "")}</small></h3><pre>${esc(String(r.body))}</pre><p class="dim">served by ${esc(r.app.where || "")}${r.app.pod ? ` (${esc(r.app.pod)})` : ""}</p></div>`;
    } else body = `<div class="perr"><h3>${r.status}</h3><pre>${esc(String(r.body).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())}</pre>${r.why ? `<p class="dim">💡 ${esc(r.why)}</p>` : ""}${r.status === 500 ? `<p class="dim">💡 A 500 means the app crashed handling the request. Check the logs (docker logs … / kubectl logs …).</p>` : ""}</div>`;
    ep.innerHTML = `<div class="pv"><form class="pvbar" id="pvf"><button type="button" class="mini" id="pvr" title="Reload">⟳</button><span class="lock">${/^https/.test(W.url) && !r.error ? "🔒" : "ⓘ"}</span><input id="pvu" value="${esc(W.url)}" spellcheck="false" autocapitalize="off" aria-label="URL"><button class="mini">Go</button></form><div class="pvq">${[...new Set([...(s.local.server ? [s.local.server.port] : []), ...s.docker.containers.filter((c) => c.status === "running").flatMap((c) => c.ports.map((x) => x.host)), ...((s.k8s.forwards || []).map((f) => f.local))])].map((n) => `http://localhost:${n}`).concat(`https://${OD.HOST}`).map((u) => `<button class="chip" data-u="${u}">${u.replace(/^https?:\/\//, "")}</button>`).join("")}</div><div class="pvbody">${body}</div></div>`;
    $("#pvf").onsubmit = (e) => { e.preventDefault(); W.url = $("#pvu").value.trim(); if (!/^[a-z]+:\/\//.test(W.url)) W.url = "http://" + W.url; renderPreview(); saveWorld(cur.id); refreshChecks(); };
    $("#pvr").onclick = () => { renderPreview(); refreshChecks(); };
    $$(".pvq [data-u]").forEach((b) => (b.onclick = () => { W.url = b.dataset.u; renderPreview(); refreshChecks(); }));
    const af = $("#addf");
    if (af) {
      const key = String((r.app && r.app.where) || "local"), st = s.stores[key];
      af.onsubmit = (e) => { e.preventDefault(); const v = $("#addi").value.trim(); if (!v || !st) return; st.memos.unshift({ text: v, at: new Date().toLocaleString() }); afterChange(); renderPreview(); };
      $$(".memosapp [data-d]").forEach((b) => (b.onclick = () => { st.memos.splice(Number(b.dataset.d), 1); afterChange(); renderPreview(); }));
    }
    vstatus();
    refreshChecks();
  }
  // ------------------------------------------------------------------ 🐙 the simulated GitHub: code, commits, PRs, Actions (runs, jobs, step logs, Run workflow), secrets
  const ICON = (c) => (c === "success" ? '<span class="g">✓</span>' : c === "failure" ? '<span class="r">✗</span>' : c === "skipped" ? '<span class="dim">⊘</span>' : c === "cancelled" ? '<span class="dim">⊘</span>' : '<span class="y">●</span>');
  const short = (x) => String(x || "").slice(0, 7);
  function ghWorkflows(files) {
    return Object.keys(files).filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).map((p) => { let wf = {}; try { wf = window.jsyaml.load(files[p]) || {}; } catch { wf = {}; } const on = wf.on ?? wf[true] ?? {}; const disp = typeof on === "string" ? on === "workflow_dispatch" : Array.isArray(on) ? on.includes("workflow_dispatch") : on && typeof on === "object" && "workflow_dispatch" in on; return { path: p, file: p.split("/").pop(), name: wf.name || p.split("/").pop(), dispatch: disp, inputs: (disp && on.workflow_dispatch && on.workflow_dispatch.inputs) || {} }; });
  }
  function renderGitHub() {
    const W = world(cur), s = W.s, ep = $("#epane"); if (!ep) return;
    const G = (W.gh = W.gh || {}); G.view = G.view || "code"; G.open = G.open || {};
    const files = OD.remoteFiles(s, "main") || {}, head = s.git.remote.main, hc = head && s.git.commits[head];
    const runs = s.gh.runs.slice().reverse(), prs = s.git.prs || [];
    const tabs = [["code", "<> Code"], ["commits", "⎇ Commits"], ["pulls", `⇅ Pull requests${prs.filter((x) => x.state === "open").length ? ` <span class="cnt">${prs.filter((x) => x.state === "open").length}</span>` : ""}`], ["actions", `▶ Actions${runs.length ? ` <span class="cnt">${runs.length}</span>` : ""}`], ["settings", "⚙ Secrets"]];
    let body = "";
    if (G.view === "code") {
      const dir = G.path || "";
      const kids = new Map();
      for (const p of Object.keys(files)) { if (dir && !p.startsWith(dir + "/")) continue; const rest = dir ? p.slice(dir.length + 1) : p; const [first, ...more] = rest.split("/"); kids.set(first, more.length ? "dir" : "file"); }
      const list = [...kids.entries()].sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] === "dir" ? -1 : 1));
      const crumbs = [`<a data-path="">${esc(OD.REPO)}</a>`].concat(dir ? dir.split("/").map((seg, i, arr) => `<a data-path="${esc(arr.slice(0, i + 1).join("/"))}">${esc(seg)}</a>`) : []).join(" / ");
      if (G.file && files[G.file] !== undefined) body = `<div class="ghc"><div class="ghcrumb">${crumbs} / <b>${esc(G.file.split("/").pop())}</b> <button class="mini" data-path="${esc(dir)}">← back</button></div><pre class="ghfile">${esc(files[G.file])}</pre></div>`;
      else body = `<div class="ghc">${hc ? `<div class="ghlast"><b>${esc(hc.author || "dev")}</b> ${esc(String(hc.msg).split("\n")[0])} <span class="dim">· ${short(head)} · ${Object.keys(s.git.commits).length} commits</span></div>` : `<p class="dim">Nothing pushed yet.</p>`}<div class="ghcrumb">${crumbs}</div><div class="ghlist">${list.map(([n, k]) => `<div class="ghrow" data-${k === "dir" ? "path" : "file"}="${esc(dir ? dir + "/" + n : n)}">${k === "dir" ? "📁" : "📄"} ${esc(n)}</div>`).join("") || `<p class="dim">Empty.</p>`}</div>${!dir && files["README.md"] ? `<h4>README.md</h4><pre class="ghfile">${esc(files["README.md"])}</pre>` : ""}</div>`;
    } else if (G.view === "commits") {
      const out = []; let c = head, n = 0; while (c && s.git.commits[c] && n < 60) { out.push(s.git.commits[c]); c = s.git.commits[c].parent; n++; }
      body = `<div class="ghc"><p class="dim">Commits on <b>main</b> (what GitHub has, after your pushes).</p>${out.map((x) => { const r2 = runs.filter((r) => r.sha === x.id); const st = r2.length ? (r2.every((r) => r.conclusion === "success" || r.conclusion === "skipped") ? "success" : r2.some((r) => r.conclusion === "failure") ? "failure" : "pending") : ""; return `<div class="ghrow2"><span>${st ? ICON(st) : "·"}</span><div><b>${esc(String(x.msg).split("\n")[0])}</b><br><small class="dim">${esc(x.author || "dev")} · ${short(x.id)}${r2.length ? ` · ${r2.map((r) => esc(r.name)).join(", ")}` : ""}</small></div></div>`; }).join("") || `<p class="dim">No commits yet.</p>`}</div>`;
    } else if (G.view === "pulls") {
      body = `<div class="ghc">${prs.length ? prs.slice().reverse().map((x) => `<div class="ghrow2"><span>${x.state === "merged" ? "🟣" : x.state === "open" ? "🟢" : "⚪"}</span><div><b>#${x.number} ${esc(x.title || "")}</b><br><small class="dim">${esc(x.branch || "")} → main · ${esc(x.state)}</small></div></div>`).join("") : `<p class="dim">No pull requests. On your own repo you can push to main directly; on a team you'd use <code>git switch -c</code>, <code>git push -u origin BRANCH</code> and <code>gh pr create</code>.</p>`}</div>`;
    } else if (G.view === "actions") {
      const wfs = ghWorkflows(files);
      const run = G.run && s.gh.runs.find((r) => String(r.id) === String(G.run));
      if (run) {
        body = `<div class="ghc"><button class="mini" id="ghback">← All runs</button><h3>${ICON(run.conclusion)} ${esc(run.name)} <span class="dim">#${run.id}</span></h3><p class="dim">${esc(run.title || "")} · ${esc(run.event)}${run.parentName ? ` after ${esc(run.parentName)}` : ""} · ${esc(run.branch)} · ${short(run.sha)} · by ${esc(run.actor || "dev")}${run.inputs && Object.keys(run.inputs).length ? ` · inputs: ${esc(Object.entries(run.inputs).map(([k, v]) => `${k}=${v}`).join(", "))}` : ""}</p>${run.jobs.map((j, ji) => `<div class="ghjob"><div class="ghjh">${ICON(j.conclusion)} <b>${esc(j.name)}</b></div>${(j.steps || []).map((st, si) => { const k = `${run.id}:${ji}:${si}`; const open = G.open[k] ?? (st.conclusion === "failure"); return `<div class="ghstep"><button class="ghsb" data-step="${k}">${open ? "▾" : "▸"} ${ICON(st.conclusion)} ${esc(st.name)}</button>${open ? `<pre class="ghlog">${ansi(st.log || "(no output)")}</pre>` : ""}</div>`; }).join("")}</div>`).join("")}</div>`;
      } else {
        const sel = wfs.find((w) => w.file === G.wf);
        body = `<div class="ghc ghact"><div class="ghwfs"><b>Workflows</b>${wfs.map((w) => `<button class="ghwf ${G.wf === w.file ? "on" : ""}" data-wf="${esc(w.file)}">${esc(w.name)}</button>`).join("") || `<p class="dim">No workflows on main yet. Push a file in .github/workflows/.</p>`}</div><div class="ghruns">${sel && sel.dispatch ? `<form class="ghdisp" id="ghdisp"><b>Run workflow</b> <span class="dim">· ${esc(sel.file)} on main</span>${Object.entries(sel.inputs).map(([k, d]) => `<label>${esc(k)}${d && d.required ? " *" : ""}<input name="${esc(k)}" placeholder="${esc((d && d.description) || "")}" value="${esc(d && d.default !== undefined ? String(d.default) : "")}"></label>`).join("")}<button class="btn sm primary">▶ Run workflow</button></form>` : sel ? `<p class="dim">${esc(sel.name)} can't be started by hand (no workflow_dispatch trigger).</p>` : ""}${runs.filter((r) => !sel || r.file === sel.path || r.file === sel.file).map((r) => `<button class="ghrun" data-run="${r.id}">${ICON(r.conclusion)} <b>${esc(r.name)}</b> <span class="dim">${esc(r.title || "")}</span><br><small class="dim">#${r.id} · ${esc(r.event)}${r.parentName ? ` after ${esc(r.parentName)}` : ""} · ${esc(r.branch)} · ${short(r.sha)}</small></button>`).join("") || `<p class="dim">No runs yet.</p>`}</div></div>`;
      }
    } else {
      body = `<div class="ghc"><p class="dim">Repository secrets: workflows read them as <code>\${{ secrets.NAME }}</code>. Values are never shown again after you save them.</p>${(s.gh.secrets || []).map((x) => `<div class="ghrow2"><span>🔒</span><div><b>${esc(x.name)}</b><br><small class="dim">value hidden</small></div><button class="mini" data-delsec="${esc(x.name)}">Delete</button></div>`).join("") || `<p class="dim">No secrets yet.</p>`}<form class="ghdisp" id="ghsec"><b>New repository secret</b><label>Name<input name="n" placeholder="AWS_ROLE_ARN" autocomplete="off"></label><label>Value<input name="v" autocomplete="off"></label><button class="btn sm primary">Add secret</button></form><p class="dim">Same as <code>gh secret set NAME --body VALUE</code> in the terminal.</p></div>`;
    }
    ep.innerHTML = `<div class="gh"><div class="ghh">🐙 <b>${esc(OD.ORG)} / ${esc(OD.REPO)}</b> <span class="dim">(simulated GitHub)</span><span class="sp"></span><button class="mini" id="ghre" title="Refresh">⟳</button></div><nav class="ghtabs">${tabs.map(([k, l]) => `<button data-ghv="${k}" class="${G.view === k ? "on" : ""}">${l}</button>`).join("")}</nav><div class="ghbody">${body}</div></div>`;
    const go = () => { saveWorld(cur.id); renderGitHub(); };
    $("#ghre").onclick = () => renderGitHub();
    $$("[data-ghv]", ep).forEach((b) => (b.onclick = () => { G.view = b.dataset.ghv; G.run = null; go(); }));
    $$("[data-path]", ep).forEach((b) => (b.onclick = () => { G.path = b.dataset.path; G.file = null; go(); }));
    $$("[data-file]", ep).forEach((b) => (b.onclick = () => { G.file = b.dataset.file; go(); }));
    $$("[data-wf]", ep).forEach((b) => (b.onclick = () => { G.wf = G.wf === b.dataset.wf ? null : b.dataset.wf; go(); }));
    $$("[data-run]", ep).forEach((b) => (b.onclick = () => { G.run = b.dataset.run; go(); }));
    $$("[data-step]", ep).forEach((b) => (b.onclick = () => { const k = b.dataset.step; const cur2 = b.textContent.trim().startsWith("▾"); G.open[k] = !cur2; go(); }));
    const back = $("#ghback"); if (back) back.onclick = () => { G.run = null; go(); };
    const df = $("#ghdisp");
    if (df) df.onsubmit = (e) => {
      e.preventDefault();
      const inputs = {}; for (const el of $$("input", df)) if (el.value.trim() !== "") inputs[el.name] = el.value.trim();
      const r = OD.ciDispatch(s, G.wf, "main", inputs);
      if (r.err) return flash(r.err, true);
      const all = (r.runs || []).flatMap((x) => [x, ...(x.followUps || [])]);
      W.lines.push(`<span class="dim">🐙 Run workflow: ${esc(G.wf)} on main${Object.keys(inputs).length ? ` (${esc(Object.entries(inputs).map(([k, v]) => `${k}=${v}`).join(", "))})` : ""}</span>`);
      for (const x of all) W.lines.push(`${ICON(x.conclusion)} GitHub Actions · ${esc(x.name)} #${x.id} ${esc(x.conclusion)}`);
      paintTerm(); afterChange(); G.run = all.length ? all[all.length - 1].id : null; go();
      flash(all.length ? `Ran ${all.map((x) => x.name).join(" → ")}.` : "Dispatched.");
    };
    const sf = $("#ghsec");
    if (sf) sf.onsubmit = (e) => { e.preventDefault(); const n = sf.n.value.trim(), v = sf.v.value; if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) return flash("Secret names can only contain letters, numbers and _, and can't start with a number.", true); if (!v) return flash("Give the secret a value.", true); s.gh.secrets = (s.gh.secrets || []).filter((x) => x.name !== n).concat({ name: n, value: v }); afterChange(); go(); flash(`Saved secret ${n}.`); };
    $$("[data-delsec]", ep).forEach((b) => (b.onclick = () => { if (!confirm(`Delete secret ${b.dataset.delsec}?`)) return; s.gh.secrets = s.gh.secrets.filter((x) => x.name !== b.dataset.delsec); afterChange(); go(); }));
    vstatus();
  }
  function argoUi(s) {
    const apps = OD.k8sObjs(s, "Application", "argocd").map((a) => OD.argoApp(s, a.metadata.name));
    return `<div class="argo"><div class="argoh">🐙 Argo CD <small>v3.2.0</small></div>${apps.length ? apps.map((a) => `<div class="acard"><b>${esc(a.app.metadata.name)}</b><div>Project: ${esc(OD.get(a.app, "spec.project") || "default")}</div><div>Repo: ${esc(OD.get(a.app, "spec.source.repoURL"))}</div><div>Path: ${esc(OD.get(a.app, "spec.source.path"))}</div><div class="ast"><span class="h-${esc(a.health)}">♥ ${esc(a.health)}</span> <span class="s-${esc(a.sync)}">⟳ ${esc(a.sync)}</span></div>${a.cond ? `<p class="r">${esc(a.cond)}</p>` : ""}</div>`).join("") : `<p class="dim">No applications yet. Create one with kubectl apply -f argocd/….yaml</p>`}</div>`;
  }

  // ------------------------------------------------------------------ terminal
  function paintTerm() { const W = world(cur), out = $("#out"); if (!out) return; out.innerHTML = W.lines.join("\n"); const sc = $("#tscroll"); if (sc) sc.scrollTop = sc.scrollHeight; $("#pr").textContent = W.s.pending ? W.s.pending.prompt : OD.prompt(W.s); }
  let hi = 0;
  function terminal() {
    const W = world(cur), s = W.s, input = $("#cmd");
    if (!W.lines.length) W.lines.push(`<span class="dim">Welcome to ${esc(cur.id)}. You're on your laptop in ~/${esc(OD.REPO)}. Type <b>help</b> for commands, or read the 🧭 Guide.</span>`);
    paintTerm();
    hi = s.history.length;
    $("#cmdf").onsubmit = (e) => { e.preventDefault(); const v = input.value; input.value = ""; exec(v); };
    input.onkeydown = (e) => {
      if (e.key === "ArrowUp") { e.preventDefault(); if (hi > 0) input.value = s.history[--hi] || ""; }
      else if (e.key === "ArrowDown") { e.preventDefault(); if (hi < s.history.length - 1) input.value = s.history[++hi]; else { hi = s.history.length; input.value = ""; } }
      else if (e.key === "Tab") { e.preventDefault(); complete(s, input); }
      else if (e.key === "l" && e.ctrlKey) { e.preventDefault(); W.lines.length = 0; paintTerm(); }
      else if (e.key === "c" && e.ctrlKey && !window.getSelection().toString()) { e.preventDefault(); W.lines.push(`<span class="pr">${esc(OD.prompt(s))}</span> ${esc(input.value)}^C`); input.value = ""; if (s.pending) { s.pending = null; W.lines.push("Cancelled."); } paintTerm(); }
    };
    $("#tscroll").onclick = (e) => { if (!window.getSelection().toString() && !e.target.closest("button")) input.focus({ preventScroll: true }); };
  }
  function exec(line) {
    const W = world(cur), s = W.s;
    const promptTxt = s.pending ? s.pending.prompt : OD.prompt(s);
    W.lines.push(`<span class="pr">${esc(promptTxt)}</span> ${esc(line)}`);
    if (!line.trim() && !s.pending) { paintTerm(); return; }
    let r;
    try { r = OD.run(s, line); } catch (e) { console.error(e); r = { out: `simulator error: ${e.message}`, code: 1 }; }
    if (r.out === "\x1bclear") W.lines.length = 0;
    else if (r.out) W.lines.push(`<span class="${r.code ? "err" : ""}">${ansi(r.out)}</span>`);
    if (W.lines.length > 800) W.lines.splice(0, W.lines.length - 800);
    hi = s.history.length;
    paintTerm();
    if (r.editor && r.editor.path) openFile(r.editor.path);
    if (r.editor && r.editor.url) openPreview(r.editor.url);
    afterChange();
    if (W.active && !SPECIAL(W.active)) { if (OD.ed && OD.ed.active() && OD.ed.current()) OD.ed.sync(FS.read(s, W.active) ?? ""); else if (document.activeElement !== $("#ta")) { const ta = $("#ta"); if (ta && ta.value !== FS.read(s, W.active)) renderEditor(); } }
    if (W.active === "preview") renderPreview();
    if (W.active === "github") renderGitHub();
  }
  function afterChange(fromEditor) {
    saveWorld(cur.id);
    explorer();
    if (!fromEditor) editorTabsLight();
    refreshChecks();
  }
  function editorTabsLight() { const W = world(cur); const before = W.tabs.length; W.tabs = W.tabs.filter((p) => SPECIAL(p) || FS.isFile(W.s, p)); if (W.tabs.length !== before) editorTabs(); }
  const SUB = {
    docker: ["build", "run", "ps", "logs", "stop", "start", "rm", "images", "rmi", "volume", "tag", "push", "pull", "login", "inspect", "exec"],
    kubectl: ["get", "describe", "logs", "apply", "delete", "rollout", "scale", "port-forward", "create", "exec", "config"],
    terraform: ["init", "plan", "apply", "destroy", "fmt", "validate", "output", "state"],
    git: ["status", "add", "commit", "push", "pull", "switch", "checkout", "log", "diff", "branch", "restore"],
    gh: ["pr", "run", "secret", "workflow"], helm: ["lint", "template", "create", "list", "install", "upgrade", "uninstall"], argocd: ["login", "app"], npm: ["ci", "install", "run", "start"], aws: ["sts", "s3", "s3api", "ecr", "eks", "iam", "ec2", "elbv2", "route53"],
  };
  function complete(s, input) {
    const v = input.value, parts = v.split(/\s+/), word = parts[parts.length - 1];
    let cands;
    if (parts.length === 1) cands = Object.keys(OD.commands).filter((k) => k.length > 1);
    else if (SUB[parts[0]] && parts.length === 2) cands = SUB[parts[0]];
    else { const slash = word.lastIndexOf("/"), dp = slash >= 0 ? word.slice(0, slash + 1) : "", dir = FS.norm(s, dp || "."); if (!FS.isDir(s, dir)) return; cands = FS.list(s, dir).map((n) => dp + n + (FS.isDir(s, dir === "/" ? "/" + n : `${dir}/${n}`) ? "/" : "")); }
    const hits = cands.filter((c) => c.startsWith(word)); if (!hits.length) return;
    let pre = hits[0]; for (const h of hits) while (!h.startsWith(pre)) pre = pre.slice(0, -1);
    if (hits.length === 1) pre = hits[0] + (hits[0].endsWith("/") ? "" : " ");
    if (pre.length > word.length) input.value = v.slice(0, v.length - word.length) + pre;
    else if (hits.length > 1) { const W = world(cur); W.lines.push(`<span class="pr">${esc(OD.prompt(s))}</span> ${esc(v)}`, esc(hits.slice(0, 40).map((h) => h.replace(/^.*\/(?=.)/, "")).join("  "))); paintTerm(); }
  }

  // ------------------------------------------------------------------ grading
  function grade(t) {
    const res = t.checks(world(t).s), ok = res.every((c) => c.ok), g = $("#grade");
    if (!ok) { const miss = res.filter((c) => !c.ok); g.innerHTML = `<p class="nope">Not yet: ${miss.length} thing${miss.length > 1 ? "s" : ""} left (the ○ above). The grader checks the real state, so run the commands in 🧭 Steps and look at what they say. Stuck? 💡 Hints are free.</p>`; return; }
    g.innerHTML = "";
    const first = !P.done[t.id], before = rank();
    if (first) { P.done[t.id] = { xp: t.xp, at: Date.now() }; save(); }
    const after = rank();
    const next = T.find((x) => unlocked(x) && !P.done[x.id]);
    const p = person(t.from);
    const m = $("#modal"); m.hidden = false;
    m.innerHTML = `<div class="sheet win" role="dialog" aria-modal="true">
      ${after > before ? `<div class="promo-big">🎉 Promoted to <b>${esc(OD.RANKS[after].title)}</b>!<br><small>Next up: ${esc(OD.RANKS[after].sprint)}. ${esc(OD.RANKS[after].blurb)}</small></div>` : ""}
      <h2>✓ ${t.id} resolved${first ? ` · +${t.xp} XP` : ""}</h2>
      <p class="thanks">${p.avatar} <b>${esc(p.name.split(" ")[0])}:</b> ${["Amazing, thank you!! 🙌", "You're a lifesaver.", "That was quick, nice one!", "Legend. Coffee's on me ☕", "Love it. Shipping it 🚀"][T.indexOf(t) % 5]}</p>
      <h3>🧠 What a senior wants you to take away</h3><p>${t.debrief}</p>
      <h3>🎤 Say this in an interview</h3><blockquote>${esc(t.interview)}</blockquote>
      <h3>🧑‍🤝‍🧑 Team habit</h3><p>${t.team}</p>
      <div class="row">${next ? `<button class="btn primary" id="nx">Next: ${next.id} →</button>` : `<p><b>You built the whole project${P.name ? `, ${esc(P.name)}` : ""}.</b> 🏆 Your repo now matches ${esc(TD.repo)} on GitHub, file for file. Reset any ticket to practise it again.</p>`}<button class="btn ghost" id="cl">Stay here</button></div></div>`;
    $("#cl").onclick = () => { m.hidden = true; render(); };
    const nx = $("#nx"); if (nx) nx.onclick = () => { P.current = next.id; save(); m.hidden = true; render(); };
  }

  // ------------------------------------------------------------------ Ask Maya (supervisor chat)
  const AI_KEY = "launchdesk.ai";
  const aiCfg = () => { try { return JSON.parse(ls.get(AI_KEY) || "{}"); } catch { return {}; } };
  const md = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\*([^*\n]+)\*/g, "<i>$1</i>").replace(/\n/g, "<br>");
  let chatBusy = false, chatSettings = false;
  function chat() {
    const W = world(cur), el = $("#chat"); if (!el) return;
    W.chat = W.chat || []; W.coachMem = W.coachMem || {};
    const ai = aiCfg(), m = person("maya");
    if (!W.chat.length) W.chat.push({ who: "maya", text: `Hey${P.name ? " " + P.name : ""} 👋 I'm Maya, your supervisor. I won't hand you answers, but I'll point you in the right direction.\n\nTry: *"I'm stuck"*, *"what does this error mean?"*, *"what's IRSA?"* or *"hint"*.` });
    el.innerHTML = `<div class="ch-h"><span class="av">${m.avatar}</span><div><b>Maya</b> <small>${ai.key ? "AI mode · your Claude API key" : "built-in coach"}</small></div><span class="sp"></span><button class="mini" id="chs" title="Settings">⚙️</button><button class="mini" id="chx" title="Close">✕</button></div>
      ${chatSettings ? `<div class="ch-set"><p><b>AI mode</b> lets Maya answer anything, using Claude. It needs <b>your own</b> Anthropic API key (console.anthropic.com → API keys). Each question costs about a cent, billed to your account. The key stays in this browser: it isn't synced and is only sent to api.anthropic.com.</p><p class="dim">Maya sees the ticket, your checks, your last command and its output, and the file you have open.</p>${ai.key ? `<p>✅ Key saved.</p><button class="btn sm ghost" id="aioff">Remove key (back to built-in coach)</button>` : `<div class="cp"><input id="aikey" type="password" placeholder="sk-ant-…" autocomplete="off" aria-label="Anthropic API key"><button class="btn sm primary" id="aion">Save</button></div>`}</div>` : ""}
      <div class="ch-log" id="chlog">${W.chat.map((x) => `<div class="cm ${x.who === "me" ? "me" : "maya"}">${x.who === "maya" ? md(x.text) : esc(x.text)}</div>`).join("")}${chatBusy ? `<div class="cm maya typing">Maya is typing…</div>` : ""}</div>
      <div class="ch-chips">${["I'm stuck", "What does this error mean?", "Give me a hint", "How am I doing?"].map((c) => `<button class="chip2" data-q="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <form class="ch-in" id="chf"><input id="chq" placeholder="Ask Maya…" autocomplete="off" aria-label="Ask Maya"><button class="btn sm primary">Send</button></form>`;
    const log = $("#chlog"); log.scrollTop = log.scrollHeight;
    $("#chx").onclick = () => { el.hidden = true; };
    $("#chs").onclick = () => { chatSettings = !chatSettings; chat(); };
    const on = $("#aion"); if (on) on.onclick = () => { const k = $("#aikey").value.trim(); if (!/^sk-ant-/.test(k)) return flash("That doesn't look like an Anthropic API key (sk-ant-…).", true); ls.set(AI_KEY, JSON.stringify({ key: k })); chatSettings = false; chat(); flash("AI mode on."); };
    const off = $("#aioff"); if (off) off.onclick = () => { ls.del(AI_KEY); chatSettings = false; chat(); };
    $$(".chip2", el).forEach((b) => (b.onclick = () => ask(b.dataset.q)));
    $("#chf").onsubmit = (e) => { e.preventDefault(); const v = $("#chq").value.trim(); if (v) ask(v); };
    setTimeout(() => { const i = $("#chq"); if (i && isWide()) i.focus(); }, 20);
  }
  async function ask(q) {
    if (chatBusy) return;
    const t = cur, W = world(t), ai = aiCfg();
    W.chat.push({ who: "me", text: q });
    if (!ai.key) { W.chat.push({ who: "maya", text: OD.coachReply(W.s, t, q, W.coachMem) }); saveWorld(t.id); chat(); return; }
    chatBusy = true; chat();
    const ctx = OD.coachContext(W.s, t, { file: W.active && !SPECIAL(W.active) ? W.active : null, hints: P.hints[t.id] || 0, answer: !!P.answers[t.id] });
    const r = await OD.coachAI(ai.key, W.chat, ctx);
    chatBusy = false;
    W.chat.push({ who: "maya", text: r.text || `⚠️ ${r.error}\n\n(Built-in coach:) ${OD.coachReply(W.s, t, q, W.coachMem)}` });
    if (W.chat.length > 60) W.chat.splice(1, W.chat.length - 60);
    saveWorld(t.id);
    if (cur === t) chat();
  }

  // ------------------------------------------------------------------ binder + stories
  function binder() {
    const sec = TR === "ecs" ? [
      ["Docker", [["docker build -f Dockerfile.single-stage -t memos:single .", "build from another Dockerfile"], ["docker build --platform linux/amd64 -t memos:v1 .", "build for Fargate (x86) on an Apple-silicon Mac"], ["docker run -d --name memos -p 8081:8081 memos:multi", "run it: detached, named, port"], ["docker ps -a · docker logs memos", "what's running · why did it crash"], ["docker images · docker inspect IMG", "sizes · user, env, entrypoint"], ["trivy image --severity HIGH,CRITICAL IMG", "scan for CVEs"]]],
      ["Terraform", [["cd bootstrap && terraform init && terraform apply", "the stack that outlives everything"], ["terraform -chdir=infra plan", "run in another folder"], ["terraform apply -var image_url=…/memos:TAG", "deploy a specific image"], ["terraform output", "role ARNs, URLs"], ["terraform fmt -recursive · validate", "tidy · check"], ["tfsec infra", "security scan"]]],
      ["AWS CLI", [["aws ecr get-login-password --region eu-west-1 | docker login --username AWS --password-stdin REGISTRY", "log Docker in to ECR"], ["aws ecr describe-images --repository-name memos", "image tags in ECR"], ["aws ecs describe-services --cluster memos-cluster --services memos-service", "is the service healthy? (events)"], ["aws logs tail /ecs/memos", "the task's logs"], ["aws elbv2 describe-target-health --target-group-arn ARN", "why the ALB says 502/503"]]],
      ["Git + GitHub", [["git add -A && git commit -m \"msg\" && git push", "ship a change"], ["gh secret set NAME --body VALUE · gh secret list", "repo secrets"], ["gh workflow run deploy.yml -f image_tag=SHA", "run a workflow by hand"], ["gh run list · gh run view ID --log-failed", "CI runs · the failing line"], ["🐙 GitHub tab", "commits, Actions runs with logs, Run workflow, secrets"]]],
    ] : [
      ["Terraform + make", [["terraform -chdir=terraform init", "providers, modules, backend"], ["make plan · make apply", "preview · build everything"], ["make destroy · make check", "safe teardown · what still costs money"], ["terraform -chdir=terraform destroy -target=helm_release.nginx_ingress", "remove one thing first"], ["terraform -chdir=terraform state list", "what Terraform manages"]]],
      ["Kubernetes", [["aws eks update-kubeconfig --region eu-west-2 --name eks-lab", "connect kubectl"], ["kubectl get pods -A · kubectl get nodes", "everything running · workers"], ["kubectl describe certificate memos-tls -n memos", "why HTTPS isn't ready"], ["kubectl logs deploy/memos -n memos", "app output"], ["kubectl exec deploy/memos -n memos -- env", "the pod's environment"], ["kubectl get application -n argocd", "ArgoCD sync + health"]]],
      ["DNS", [["dig TXT _acme-challenge.app.lab.myegh.com", "is the challenge record there?"], ["dig +short app.lab.myegh.com", "where the name points"], ["aws route53 list-resource-record-sets --hosted-zone-id ID", "records, including the SOA"], ["aws route53 change-resource-record-sets --hosted-zone-id ID --change-batch file://~/x.json", "change records"], ["sleep 900", "wait for a cached answer to expire"]]],
      ["Git + CI", [["git add -A && git commit -m \"msg\" && git push", "ArgoCD deploys what's on main"], ["pre-commit install · pre-commit run --all-files", "local checks"], ["gh run list · gh run view ID --log-failed", "CI runs · the failing line"], ["🐙 GitHub tab", "commits, Actions runs with logs, secrets"]]],
    ];
    modal(`<div class="sheet binder" role="dialog" aria-modal="true" aria-label="Binder"><div class="ed-h"><b>📒 The Binder</b><span class="sp"></span><button class="btn sm ghost" data-close>Close</button></div><div class="bbody">${sec.map(([h, rows]) => `<h3>${h}</h3><table>${rows.map(([c, d]) => `<tr><td><code>${esc(c)}</code></td><td>${d}</td></tr>`).join("")}</table>`).join("")}<p class="dim">Type <code>help</code> in the terminal for every command. Most commands also accept <code>--help</code>.</p></div></div>`);
  }
  function stories() {
    const done = T.filter((t) => P.done[t.id]);
    modal(`<div class="sheet binder" role="dialog" aria-modal="true" aria-label="Interview stories"><div class="ed-h"><b>🎤 Your interview stories</b><span class="sp"></span><button class="btn sm ghost" data-close>Close</button></div><div class="bbody"><p class="dim">"Tell me about something you built." Each ticket you resolve unlocks a one-line story. Say it out loud, then add a number (e.g. "2.79 GB → 75.8 MB").</p>${done.length ? done.map((t) => `<h3>${t.id} · ${esc(t.title)}</h3><blockquote>${esc(t.interview)}</blockquote>`).join("") : `<p>Resolve your first ticket to unlock a story.</p>`}${done.length < T.length ? `<p class="dim">${T.length - done.length} more to unlock.</p>` : `<p><b>🏆 All of them. You can now walk an interviewer through a complete delivery pipeline.</b></p>`}</div></div>`);
  }
  function modal(html) { const m = $("#modal"); m.hidden = false; m.innerHTML = html; $$("[data-close]", m).forEach((b) => (b.onclick = () => { m.hidden = true; })); m.onclick = (e) => { if (e.target === m) m.hidden = true; }; }

  // ------------------------------------------------------------------ sync: link / code / file / GitHub Gist
  const progressOf = () => ({ n: P.name, c: P.current, d: P.done, h: P.hints, a: P.answers, st: P.steps, u: P.unlockAll });
  async function exportCode(which = "current") {
    const w = {};
    const ids = which === "all" ? Object.keys(savedRaw).concat(Object.keys(worlds)) : which === "current" && cur ? [cur.id] : [];
    for (const id of new Set(ids)) { const W = worlds[id] || (savedRaw[id] && JSON.parse(savedRaw[id])); if (W && W.at) w[id] = W; }
    return "LD1." + (await zip(JSON.stringify({ v: 1, p: progressOf(), w })));
  }
  async function importCode(raw) {
    const m = String(raw).trim().match(/LD1\.([ZJ][A-Za-z0-9_-]+)/); if (!m) return -1;
    let data; try { data = JSON.parse(await unzip(m[1])); } catch { return -1; }
    if (!data || !data.p) return -1;
    const p = data.p; let added = 0;
    for (const [id, d] of Object.entries(p.d || {})) { if (!byId[id] || typeof d.xp !== "number") continue; if (!P.done[id]) added++; if (!P.done[id] || d.xp > P.done[id].xp) P.done[id] = { xp: Math.min(d.xp, byId[id].xp), at: d.at || Date.now() }; }
    for (const [id, n] of Object.entries(p.h || {})) if (byId[id]) P.hints[id] = Math.max(P.hints[id] || 0, Math.min(3, Number(n) || 0));
    for (const id of Object.keys(p.a || {})) if (byId[id]) P.answers[id] = true;
    for (const [id, arr] of Object.entries(p.st || {})) if (byId[id] && Array.isArray(arr)) { P.steps[id] = P.steps[id] || []; arr.forEach((v, i) => { if (v) P.steps[id][i] = true; }); }
    if (!P.name && typeof p.n === "string") P.name = p.n.slice(0, 24);
    if (p.u) P.unlockAll = true;
    let worldsIn = 0;
    for (const [id, W0] of Object.entries(data.w || {})) {
      if (!byId[id] || !W0 || typeof W0 !== "object" || !W0.s || typeof W0.s !== "object") continue;
      const W = cleanWorld(W0);
      const mine = worlds[id] || (savedRaw[id] && JSON.parse(savedRaw[id]));
      if (!mine || (W.at || 0) > (mine.at || 0)) { worlds[id] = W; const raw = JSON.stringify(W); savedRaw[id] = raw; ls.set(WKEY(id), await zip(raw)); worldsIn++; }
    }
    if (Object.hasOwn(byId, p.c)) P.current = p.c;
    P.started = true; save();
    return { added, worldsIn };
  }
  // A workspace from a link, file or gist is untrusted: keep only plain data, and turn the saved
  // terminal transcript (stored as HTML) back into escaped text so it can never inject markup.
  const toText = (html) => { try { return new DOMParser().parseFromString(String(html), "text/html").body.textContent || ""; } catch { return String(html).replace(/<[^>]*>/g, ""); } };
  function cleanWorld(W) {
    const str = (v) => (typeof v === "string" ? v : "");
    return {
      s: W.s,
      lines: (Array.isArray(W.lines) ? W.lines : []).slice(-800).map((l) => esc(toText(l))),
      chat: (Array.isArray(W.chat) ? W.chat : []).slice(-60).filter((m) => m && typeof m.text === "string").map((m) => ({ who: m.who === "me" ? "me" : "maya", text: m.text.slice(0, 8000) })),
      coachMem: {},
      tabs: (Array.isArray(W.tabs) ? W.tabs : []).filter((t) => typeof t === "string").slice(0, 8),
      active: typeof W.active === "string" ? W.active : null,
      url: /^https?:\/\//.test(str(W.url)) ? str(W.url).slice(0, 300) : HOME_URL,
      open: Object.fromEntries(Object.entries(W.open && typeof W.open === "object" ? W.open : {}).filter(([k]) => typeof k === "string").map(([k, v]) => [k, !!v])),
      at: Number(W.at) || 0,
      from: ["mine", "team", "fresh"].includes(W.from) ? W.from : "team",
      fromId: typeof W.fromId === "string" && byId[W.fromId] ? W.fromId : undefined,
    };
  }
  const syncMsg = (r) => (r.added || r.worldsIn ? `Synced: ${r.added} ticket${r.added === 1 ? "" : "s"} and ${r.worldsIn} ticket workspace${r.worldsIn === 1 ? "" : "s"} from your other device.` : "Synced. You were already up to date.");
  async function syncSheet() {
    const web = /^https?:$/.test(location.protocol);
    const short = await exportCode("none"), withWork = await exportCode("current");
    const linkShort = `${location.origin}${location.pathname}#sync=${short}`, linkWork = `${location.origin}${location.pathname}#sync=${withWork}`;
    let qr = "";
    if (web && window.qrcode && linkShort.length < 2300) { try { const q = window.qrcode(0, "L"); q.addData(linkShort); q.make(); qr = q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }); } catch { qr = ""; } }
    const gist = gistCfg();
    modal(`<div class="sheet sync" role="dialog" aria-modal="true" aria-label="Sync"><div class="ed-h"><b>☁️ Continue on another device</b><span class="sp"></span><button class="btn sm ghost" data-close>Close</button></div>
      <div class="bbody">
        <p>Everything is saved in <b>this browser</b> automatically. To move between your phone, personal laptop and work laptop, pick one:</p>
        <h3>⭐ Option A · Automatic: GitHub Gist sync</h3>
        <p class="dim">Best if you switch devices a lot. Your save goes into a <b>secret gist</b> on your GitHub account, and every device that's connected pulls and merges it when it opens. You need a GitHub token with <b>only the "gist" scope</b> (github.com → Settings → Developer settings → Tokens (classic) → tick only <i>gist</i>). The token stays in this browser only and is never put in sync links.</p>
        ${gist.token ? `<p>✅ Connected${gist.id ? ` (gist <code>${esc(gist.id.slice(0, 8))}…</code>)` : ""}. ${gist.last ? `Last sync: ${new Date(gist.last).toLocaleString()}.` : ""}</p><div class="cp"><button class="btn sm primary" id="gnow">Sync now</button><button class="btn sm ghost" id="gout">Disconnect</button></div>` : `<div class="cp"><input id="gtok" type="password" placeholder="ghp_… (gist scope only)" aria-label="GitHub token" autocomplete="off"><button class="btn sm primary" id="gcon">Connect</button></div>`}
        <h3>Option B · Send yourself a link</h3>
        ${qr ? `<div class="qr">${qr}<p class="dim">Scan with your phone (progress only).</p></div>` : ""}
        <div class="cp"><input id="sl" readonly value="${esc(web ? linkShort : short)}" aria-label="Sync link"><button class="btn sm" data-cp="sl">Copy</button></div>
        <p class="dim">That link carries your ticks, XP and hints (small). This one also carries your <b>files + terminal work</b> on ${cur ? cur.id : "the current ticket"} (long, so email/notes it rather than SMS):</p>
        <div class="cp"><input id="slw" readonly value="${esc(web ? linkWork : withWork)}" aria-label="Sync link with work"><button class="btn sm" data-cp="slw">Copy</button></div>
        <h3>Option C · A save file</h3>
        <p class="dim">Download it, put it in iCloud/Google Drive/email, load it on the other device. Includes the work on every ticket you've touched.</p>
        <div class="cp"><button class="btn sm" id="dl">⬇ Download save file</button><label class="btn sm" for="upf">⬆ Load a save file</label><input type="file" id="upf" accept=".txt,.json,text/plain" hidden></div>
        <h3>Paste a link or code from another device</h3>
        <div class="cp"><input id="si" placeholder="https://…#sync=LD1.…  or  LD1.…" aria-label="Paste a sync link or code"><button class="btn sm primary" id="sld">Load</button></div>
        <p class="dim">Loading <b>merges</b>: you never lose ticks, and for each ticket the most recently worked-on version wins.</p>
      </div></div>`);
    $$("[data-cp]").forEach((b) => (b.onclick = async () => { const el = $("#" + b.dataset.cp); try { await navigator.clipboard.writeText(el.value); } catch { el.select(); document.execCommand("copy"); } flash("Copied. Open it on your other device."); }));
    $("#dl").onclick = async () => { const code = await exportCode("all"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([code], { type: "text/plain" })); a.download = `launch-desk-${TR}-save-${new Date().toISOString().slice(0, 10)}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
    $("#upf").onchange = async (e) => { const f = e.target.files[0]; if (!f) return; const r = await importCode(await f.text()); if (r === -1) return flash("That file isn't a Launch Desk save.", true); $("#modal").hidden = true; for (const k of Object.keys(worlds)) if (!savedRaw[k]) delete worlds[k]; render(); flash(syncMsg(r)); };
    $("#sld").onclick = async () => { const r = await importCode($("#si").value); if (r === -1) return flash("That doesn't look like a Launch Desk sync link or code.", true); $("#modal").hidden = true; render(); flash(syncMsg(r)); };
    const gc = $("#gcon"); if (gc) gc.onclick = async () => { const tok = $("#gtok").value.trim(); if (!/^(ghp_|github_pat_|gho_)/.test(tok)) return flash("That doesn't look like a GitHub token.", true); ls.set(GIST_KEY, JSON.stringify({ token: tok })); const r = await gistSync(true); if (r) { $("#modal").hidden = true; render(); flash(r); } };
    const gn = $("#gnow"); if (gn) gn.onclick = async () => { const r = await gistSync(true); if (r) { $("#modal").hidden = true; render(); flash(r); } };
    const go = $("#gout"); if (go) go.onclick = () => { ls.del(GIST_KEY); $("#modal").hidden = true; flash("Disconnected. Your save stays in the gist; delete it on GitHub if you want."); };
  }
  function gistCfg() { try { return JSON.parse(ls.get(GIST_KEY) || "{}"); } catch { return {}; } }
  let gistTimer = null, gistBusy = false;
  function gistSoon() { const g = gistCfg(); if (!g.token) return; clearTimeout(gistTimer); gistTimer = setTimeout(() => gistSync(false), 15000); }
  async function gistSync(loud) {
    const g = gistCfg(); if (!g.token || gistBusy) return null; gistBusy = true;
    const H = { Authorization: `Bearer ${g.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    try {
      if (!g.id) {
        const list = await fetch("https://api.github.com/gists?per_page=100", { headers: H });
        if (list.status === 401) throw new Error("GitHub said the token is invalid (401).");
        if (!list.ok) throw new Error(`GitHub error ${list.status}`);
        const found = (await list.json()).find((x) => x.description === "Launch Desk save" && x.files);
        if (found) g.id = found.id;
      }
      let merged = { added: 0, worldsIn: 0 };
      if (g.id) {
        const r = await fetch(`https://api.github.com/gists/${g.id}`, { headers: H });
        if (r.ok) { const j = await r.json(); const f = j.files[GFILE]; let txt = f && f.content; if (f && f.truncated && f.raw_url) txt = await (await fetch(f.raw_url)).text(); if (txt) { const m2 = await importCode(txt); if (m2 !== -1) merged = m2; } } else if (r.status === 404) g.id = null;
      }
      const code = await exportCode("all");
      const body = JSON.stringify({ description: "Launch Desk save", files: { [GFILE]: { content: code } }, ...(g.id ? {} : { public: false }) });
      const w = await fetch(g.id ? `https://api.github.com/gists/${g.id}` : "https://api.github.com/gists", { method: g.id ? "PATCH" : "POST", headers: { ...H, "Content-Type": "application/json" }, body });
      if (!w.ok) throw new Error(w.status === 404 || w.status === 403 ? "The token can't write gists. Make sure it has the gist scope." : `GitHub error ${w.status}`);
      const wj = await w.json(); g.id = wj.id; g.last = Date.now(); ls.set(GIST_KEY, JSON.stringify(g));
      return loud ? `☁️ Synced with your gist. ${merged.added || merged.worldsIn ? syncMsg(merged) : "Everything's up to date."}` : null;
    } catch (e) { if (loud) flash(`Gist sync failed: ${e.message}`, true); return null; }
    finally { gistBusy = false; }
  }
  async function syncFromHash() {
    if (!/^#sync=/.test(location.hash)) return;
    const code = decodeURIComponent(location.hash.slice(6));
    try { history.replaceState(null, "", location.pathname + location.search); } catch { /* ignore */ }
    // Only load a sync link the person meant to open (someone else could send you one).
    if (!confirm("Load the Launch Desk progress in this link?\n\nIt merges with the progress on this device. Only say yes if the link came from you.")) { render(); return; }
    const r = await importCode(code);
    for (const k of Object.keys(worlds)) delete worlds[k];
    render();
    setTimeout(() => flash(r === -1 ? "That sync link looks damaged. Try copying it again." : syncMsg(r), r === -1), 300);
  }

  function flash(msg, bad) { const d = document.createElement("div"); d.className = "toast" + (bad ? " bad" : ""); d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), 3800); }
  document.addEventListener("keydown", (e) => {
    const m = $("#modal"); if (e.key === "Escape" && m && !m.hidden) { m.hidden = true; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p" && $("#vscode")) { e.preventDefault(); quickOpen(); }
  });
  window.addEventListener("hashchange", syncFromHash);
  window.addEventListener("resize", () => { const g = $(".grid"); if (g) g.dataset.pane = pane; });

  OD.game = { render, progress: () => P, exportCode, importCode, world: (id) => world(byId[id]).s, exec: (l) => exec(l), reset: () => { P = blank(); save(); for (const k of Object.keys(worlds)) delete worlds[k]; for (const k of ls.keys()) if (k.startsWith(WPRE)) ls.del(k); render(); }, editor: () => (OD.ed && OD.ed.editor()) || null, quickOpen: () => quickOpen(), flush: async () => { if (OD.ed) OD.ed.flush(); for (const id of Object.keys(worlds)) { clearTimeout(saveTimers[id]); const W = worlds[id]; W.at = W.at || Date.now(); const raw = JSON.stringify(W); savedRaw[id] = raw; ls.set(WKEY(id), await zip(raw)); } } };
  (async () => {
    // Don't run inside someone else's page (a frame could trick clicks or read nothing but still confuse you).
    if (window.top !== window.self) { app.innerHTML = `<p class="loading">Launch Desk can't run inside another page. <a href="${esc(location.href)}" target="_top" rel="noopener">Open it directly</a>.</p>`; return; }
    app.innerHTML = `<p class="loading">Loading your desk…</p>`;
    await loadSaved();
    if (/^#sync=/.test(location.hash)) await syncFromHash(); else render();
    if (gistCfg().token) { const r = await gistSync(false); void r; if (P.started) render(); }
  })();
})();
