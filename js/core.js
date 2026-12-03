// Launch Desk — core helpers, a JSON-friendly virtual filesystem, the command runner and HTTP routing.
// Every piece of world state is plain JSON so it can be saved, synced between devices and restored.
(() => {
  "use strict";
  const OD = (window.OD = window.OD || {});

  // ------------------------------------------------------------------ constants for the fictional company
  OD.ACCT = "111122223333";
  OD.REGION = "eu-west-2";
  OD.ORG = "listly";
  OD.REPO = "todo";
  OD.REPO_URL = "https://github.com/listly/todo.git";
  OD.ZONE = "lab.listly.dev";
  OD.HOST = "todo.lab.listly.dev";
  OD.ECR = `${OD.ACCT}.dkr.ecr.${OD.REGION}.amazonaws.com`;
  OD.HOME = "/home/dev";
  OD.ROOT = "/home/dev/todo";
  // The two portals. Each one is your real project: same account, regions, names and domains.
  OD.TRACKS = {
    ecs: { ACCT: "313549093322", REGION: "eu-west-1", ORG: "EnamulRahman", REPO: "memos-aws-infra", ZONE: "myegh.com", ZONES: ["myegh.com"], HOST: "tm.myegh.com", ROOT: "/home/dev/memos-aws-infra" },
    eks: { ACCT: "313549093322", REGION: "eu-west-2", ORG: "EnamulRahman", REPO: "EKS-memos-deployment", ZONE: "lab.myegh.com", ZONES: ["myegh.com", "lab.myegh.com"], HOST: "app.lab.myegh.com", ROOT: "/home/dev/EKS-memos-deployment" },
  };
  OD.setTrack = (t) => {
    Object.assign(OD, OD.TRACKS[t]); OD.TRACK = t;
    OD.REPO_URL = `https://github.com/${OD.ORG}/${OD.REPO}.git`;
    OD.ECR = `${OD.ACCT}.dkr.ecr.${OD.REGION}.amazonaws.com`;
    if (OD.useTrack) OD.useTrack(t);
  };
  // Which portal is open: set by the page (window.LD_TRACK) or remembered from your last pick.
  OD.TRACK_KEY = "launchdesk.track";
  {
    let saved = window.LD_TRACK || null;
    if (!saved) { try { saved = window.localStorage && window.localStorage.getItem(OD.TRACK_KEY); } catch { saved = null; } }
    OD.TRACK_CHOSEN = !!OD.TRACKS[saved];
    OD.setTrack(OD.TRACK_CHOSEN ? saved : "ecs");
  }
  OD.zoneId = (z) => "Z0" + (OD.hash(z) + OD.hash("z" + z)).toUpperCase().slice(0, 18);

  // ------------------------------------------------------------------ helpers
  OD.human = (mb) => (mb >= 1000 ? `${(mb / 1000).toFixed(2)}GB` : mb >= 100 ? `${Math.round(mb)}MB` : `${mb.toFixed(1)}MB`);
  OD.table = (rows, gap = 3) => {
    const w = [];
    rows.forEach((r) => r.forEach((c, i) => { w[i] = Math.max(w[i] || 0, String(c).length); }));
    return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(w[i] + gap))).join("").trimEnd()).join("\n");
  };
  OD.hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, "0"); };
  OD.sha = (s) => (OD.hash(s) + OD.hash("x" + s) + OD.hash("y" + s) + OD.hash("z" + s) + OD.hash("w" + s)).slice(0, 40);
  const ALNUM = "bcdfghjklmnpqrstvwxz2456789";
  OD.suffix = (seed, n = 5) => { let h = parseInt(OD.hash(seed), 16), out = ""; for (let i = 0; i < n; i++) { out += ALNUM[h % ALNUM.length]; h = Math.floor(h / 7) + 131 * (i + 3); } return out; };
  OD.esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  OD.clone = (o) => JSON.parse(JSON.stringify(o));
  OD.globToRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  OD.get = (o, path) => path.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
  OD.ok = (out = "") => ({ out, code: 0 });
  OD.fail = (out, code = 1) => ({ out, code });
  OD.yaml = () => window.jsyaml;
  OD.loadYaml = (txt) => window.jsyaml.loadAll(txt).filter((d) => d != null);

  // Split a command line into tokens, keeping quotes and shell operators.
  OD.tokenize = (line) => {
    const out = []; let cur = "", q = null, has = false, quoted = false;
    const push = () => { if (has) out.push({ w: cur, q: quoted }); cur = ""; has = false; quoted = false; };
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === q) q = null; else if (q === '"' && c === "\\" && i + 1 < line.length && /["\\$`]/.test(line[i + 1])) cur += line[i + 1] === "$" ? (i++, "\u0001") : line[++i]; else cur += q === "'" && c === "$" ? "\u0001" : c; continue; }
      if (c === "'" || c === '"') { q = c; has = true; quoted = true; continue; }
      if (c === "\\" && i + 1 < line.length) { cur += line[++i]; has = true; continue; }
      if (c === "#" && !has) break;
      if (/\s/.test(c)) { push(); continue; }
      if (c === "|" && line[i + 1] === "|") { push(); out.push({ op: "||" }); i++; continue; }
      if (c === "&" && line[i + 1] === "&") { push(); out.push({ op: "&&" }); i++; continue; }
      if (c === "|") { push(); out.push({ op: "|" }); continue; }
      if (c === ";") { push(); out.push({ op: ";" }); continue; }
      if (c === ">") { push(); if (line[i + 1] === ">") { out.push({ op: ">>" }); i++; } else out.push({ op: ">" }); continue; }
      if (c === "2" && line[i + 1] === ">" && !has) { i++; if (line[i + 1] === "&" && line[i + 2] === "1") { i += 2; out.push({ op: "2>&1" }); } else out.push({ op: "2>" }); continue; }
      if (c === "&" && line[i + 1] === ">" ) { push(); out.push({ op: "&>" }); i++; continue; }
      cur += c; has = true;
    }
    if (q) out.push({ w: cur, q: true });
    else push();
    return out;
  };

  // Parse "-abc --long=v --flag value" style arguments. `withValue` lists flags that take a value.
  OD.parseArgs = (args, withValue = []) => {
    const flags = {}, pos = [];
    const set = (k, v) => { if (flags[k] === undefined) flags[k] = v; else flags[k] = [].concat(flags[k], v); };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--") { pos.push(...args.slice(i + 1)); break; }
      if (a.startsWith("--")) {
        const [k, v] = a.slice(2).split(/=(.*)/s);
        if (v !== undefined) set(k, v);
        else if (withValue.includes(k) && i + 1 < args.length) set(k, args[++i]);
        else set(k, true);
      } else if (a.startsWith("-") && a.length > 1 && !/^-\d/.test(a)) {
        const body = a.slice(1);
        if (withValue.includes(body) && i + 1 < args.length) { set(body, args[++i]); continue; }
        for (let j = 0; j < body.length; j++) {
          const f = body[j];
          if (withValue.includes(f)) { set(f, body.slice(j + 1) || args[++i]); break; }
          set(f, true);
        }
      } else pos.push(a);
    }
    return { flags, pos };
  };
  OD.list = (v) => (v === undefined ? [] : [].concat(v));

  // ------------------------------------------------------------------ virtual filesystem (plain JSON: s.files + s.dirs)
  const FS = (OD.fs = {
    norm(s, p, cwd = s.cwd) {
      if (!p) return cwd;
      if (p === "~" || p.startsWith("~/")) p = OD.HOME + p.slice(1);
      const parts = (p.startsWith("/") ? p : `${cwd}/${p}`).split("/");
      const out = [];
      for (const x of parts) { if (!x || x === ".") continue; if (x === "..") out.pop(); else out.push(x); }
      return "/" + out.join("/");
    },
    parent: (p) => p.replace(/\/[^/]+$/, "") || "/",
    base: (p) => p.replace(/^.*\//, ""),
    isFile: (s, p) => Object.hasOwn(s.files, p),
    isDir(s, p) {
      if (p === "/" || s.dirs[p]) return true;
      const pre = p + "/";
      return Object.keys(s.files).some((f) => f.startsWith(pre));
    },
    exists: (s, p) => FS.isFile(s, p) || FS.isDir(s, p),
    read: (s, p) => (Object.hasOwn(s.files, p) ? s.files[p] : null),
    write(s, p, content) {
      s.files[p] = String(content);
      let d = FS.parent(p);
      while (d !== "/" && !s.dirs[d]) { s.dirs[d] = 1; d = FS.parent(d); }
      OD.touched = true;
    },
    mkdir(s, p) { let d = p; while (d !== "/" && !s.dirs[d]) { s.dirs[d] = 1; d = FS.parent(d); } },
    list(s, dir) {
      const pre = dir === "/" ? "/" : dir + "/", names = new Set();
      for (const d of Object.keys(s.dirs)) if (d.startsWith(pre) && d !== dir) names.add(d.slice(pre.length).split("/")[0]);
      for (const f of Object.keys(s.files)) if (f.startsWith(pre)) names.add(f.slice(pre.length).split("/")[0]);
      return [...names].sort((a, b) => a.localeCompare(b));
    },
    rm(s, p) {
      let hit = false;
      if (Object.hasOwn(s.files, p)) { delete s.files[p]; hit = true; }
      const pre = p + "/";
      for (const f of Object.keys(s.files)) if (f.startsWith(pre)) { delete s.files[f]; hit = true; }
      for (const d of Object.keys(s.dirs)) if (d === p || d.startsWith(pre)) { delete s.dirs[d]; hit = true; }
      if (hit) OD.touched = true;
      return hit;
    },
    walk(s, dir) { const pre = dir === "/" ? "/" : dir + "/"; return Object.keys(s.files).filter((f) => f.startsWith(pre)).sort(); },
    // repo-relative map of files under a root (used by git, docker build context, CI checkout)
    snapshot(s, root = OD.ROOT) { const out = {}; for (const f of FS.walk(s, root)) out[f.slice(root.length + 1)] = s.files[f]; return out; },
  });
  OD.rel = (p) => (p.startsWith(OD.ROOT + "/") ? p.slice(OD.ROOT.length + 1) : p);
  OD.repoFile = (s, rel) => FS.read(s, `${OD.ROOT}/${rel}`);

  // ------------------------------------------------------------------ a brand-new world
  OD.newWorld = (opts = {}) => {
    const s = {
      v: 1, host: opts.host || "macbook", user: "dev", cwd: opts.cwd || OD.ROOT, files: {}, dirs: {}, env: { HOME: OD.HOME, USER: "dev" }, history: [],
      arch: opts.arch || "arm64", // Apple-silicon laptop. CI runners and EKS nodes are amd64.
      local: { deps: false, built: false, standalone: false, server: null, data: [] },
      stores: { local: { memos: [] } },
      docker: { images: [], containers: [], volumes: {}, logins: {}, n: 0 },
      git: { branch: "main", head: { main: null }, index: null, commits: {}, remote: { main: null }, blobs: {}, prs: [], protect: !!opts.protect, user: "dev" },
      gh: { secrets: opts.secrets || [], runs: [], vars: {} },
      tf: { dirs: {} },
      aws: { s3: {}, ecr: {}, iam: { roles: {}, oidc: {}, slr: {} }, vpc: null, eks: null, route53: Object.fromEntries((OD.ZONES || [OD.ZONE]).map((z) => [z, { id: OD.zoneId(z), records: {} }])), elbs: [], volumes: [], r: {}, ecs: { taskdefs: {}, services: {}, tasks: [] }, logs: {}, acm: {} },
      k8s: { ctx: null, objects: {}, helm: {}, events: [], rev: {} },
      pending: null, jobs: [], log: [],
    };
    return s;
  };
  OD.addAppFiles = (s, overrides = {}) => {
    const files = { ...OD.APP_FILES, ...overrides };
    for (const [rel, c] of Object.entries(files)) if (c !== null) OD.fs.write(s, `${OD.ROOT}/${rel}`, c);
  };

  // ------------------------------------------------------------------ the command runner
  OD.commands = {};
  OD.after = []; // hooks run after every command line (e.g. controllers reconciling)

  const unprot = (w) => String(w).replace(/\u0001/g, "$");
  OD.unprot = unprot;
  const expandVars = (s, w, extra = {}) => w
    .replace(/\$\(pwd\)|\$\{PWD\}|\$PWD/g, s.cwd)
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => { const k = a || b; return extra[k] ?? s.env[k] ?? ""; });

  // command substitution $(...) for things like $(aws ecr get-login-password)
  // (bash: a failing $(...) in a plain assignment makes the assignment fail too, which stops a CI step)
  let subCode = 0;
  const substitute = (s, line) => { subCode = 0; return line.replace(/\$\(([^()]+)\)/g, (m, inner) => { if (inner.trim() === "pwd") return s.cwd; const r = execLine(s, inner, true); subCode = r.code || 0; return String(r.out || "").replace(/\n+$/, "").replace(/\$/g, "\u0001"); }); };

  function execSimple(s, words, stdin) {
    if (!words.length) return OD.ok();
    let [cmd, ...args] = words;
    const asg = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(cmd);
    if (asg && !args.length) { s.env[asg[1]] = asg[2]; return OD.ok(); }
    if (cmd === "sudo") { if (!args.length) return OD.fail("usage: sudo command"); [cmd, ...args] = args; }
    const f = Object.hasOwn(OD.commands, cmd) ? OD.commands[cmd] : null;
    if (s.host === "runner" && s.tools && s.tools[cmd] === false) return OD.fail(`/home/runner/work/_temp/run.sh: line 1: ${cmd}: command not found`, 127);
    if (!f) return OD.fail(s.host === "runner" ? `/home/runner/work/_temp/run.sh: line 1: ${cmd}: command not found` : `zsh: command not found: ${cmd}`, 127);
    try { return f(s, args, { stdin, words }) || OD.ok(); } catch (e) { return OD.fail(`${cmd}: internal simulator error: ${e.message}`); }
  }

  // Run one pipeline segment list: [[tokens], op, [tokens], ...]
  function execLine(s, line, quiet = false) {
    const raw = substitute(s, line);
    const toks = OD.tokenize(raw);
    let out = [], code = 0, i = 0, skip = false, editor = null, extra = {};
    while (i < toks.length) {
      // collect a pipeline up to && || ;
      const pipe = [[]]; let redirect = null, errTo = null, both = false;
      for (; i < toks.length && !["&&", "||", ";"].includes(toks[i].op); i++) {
        const t = toks[i];
        if (t.op === "|") pipe.push([]);
        else if (t.op === ">" || t.op === ">>") { const w = toks[i + 1] && toks[i + 1].w; if (w === "&2") errTo = "&2"; else redirect = { mode: t.op, path: w && unprot(expandVars(s, w, extra)) }; i++; }
        else if (t.op === "2>") { errTo = toks[i + 1] && toks[i + 1].w !== undefined ? unprot(expandVars(s, toks[i + 1].w, extra)) : null; i++; }
        else if (t.op === "&>") { redirect = { mode: ">", path: toks[i + 1] && unprot(expandVars(s, toks[i + 1].w, extra)) }; both = true; i++; }
        else if (t.op === "2>&1") { both = true; }
        else if (t.w !== undefined) pipe[pipe.length - 1].push(unprot(expandVars(s, t.w, extra)));
      }
      const op = toks[i] && toks[i].op; i++;
      if (!skip) {
        let stdin = null, r = OD.ok();
        for (const words of pipe) { r = execSimple(s, words, stdin); stdin = r.out ?? ""; if (r.editor) editor = r.editor; }
        code = r.code || 0;
        if (!code && subCode && pipe.length === 1 && pipe[0].length === 1 && /^[A-Za-z_]\w*=/.test(pipe[0][0])) code = subCode;
        let text = r.out || "";
        // a failing command's message is "stderr": 2>FILE captures it, 2>/dev/null hides it
        if (code && errTo && errTo !== "&2" && !both) { const ep = OD.fs.norm(s, errTo); if (ep !== "/dev/null") OD.fs.write(s, ep, text + (text && !text.endsWith("\n") ? "\n" : "")); text = ""; }
        else if (!code && errTo && errTo !== "&2" && errTo !== "/dev/null") { const ep = OD.fs.norm(s, errTo); if (OD.fs.read(s, ep) === null) OD.fs.write(s, ep, ""); }
        if (redirect && redirect.path) {
          const p = OD.fs.norm(s, redirect.path);
          if (p === "/dev/null") text = code && !both ? text : "";
          else if (!OD.fs.isDir(s, OD.fs.parent(p))) { text = `zsh: no such file or directory: ${redirect.path}`; code = 1; }
          else { const keep = code && !both; OD.fs.write(s, p, (redirect.mode === ">>" ? OD.fs.read(s, p) || "" : "") + (keep ? "" : text + (text && !text.endsWith("\n") ? "\n" : ""))); text = keep ? text : ""; }
        }
        if (text) out.push(text);
        if (r.pending) { s.pending = r.pending; break; }
      }
      if (op === "&&") skip = code !== 0;
      else if (op === "||") skip = code === 0;
      else skip = false;
    }
    return { out: out.join("\n"), code, editor };
  }
  OD.execLine = execLine;

  // A bash script (a CI `run:` block, a Makefile recipe): line continuations, comments, if/elif/else/fi and exit.
  // opts.errexit = stop at the first failing command, like GitHub's `bash -e`.
  OD.runScript = (s, text, opts = {}) => {
    const lines = []; let buf = "";
    for (const raw of String(text).split("\n")) { if (/\\\s*$/.test(raw)) { buf += raw.replace(/\\\s*$/, " "); continue; } buf += raw; if (buf.trim() && !/^\s*#/.test(buf)) lines.push(buf.trim()); buf = ""; }
    if (buf.trim()) lines.push(buf.trim());
    // one-line forms: `if X; then Y; else Z; fi` → separate statements (split on ; outside quotes and $(...))
    const split = (l) => { const parts = []; let cur = "", q = null, d = 0; for (let i = 0; i < l.length; i++) { const c = l[i]; if (q) { if (c === q) q = null; cur += c; continue; } if (c === "'" || c === '"') { q = c; cur += c; continue; } if (c === "(") d++; if (c === ")") d--; if (c === ";" && !d && l[i + 1] !== ";") { parts.push(cur); cur = ""; continue; } cur += c; } parts.push(cur); return parts.map((x) => x.trim()).filter(Boolean); };
    const flat = [];
    for (const l of lines) for (let seg of split(l)) {
      for (;;) { const m = /^(then|else|do)\s+(.+)$/.exec(seg); if (!m) break; flat.push(m[1]); seg = m[2]; }
      flat.push(seg);
    }
    lines.length = 0; lines.push(...flat);
    // parse into a tree
    const root = { body: [] }, stack = [root]; let err = null;
    const top = () => stack[stack.length - 1];
    const cond = (t) => t.trim();
    for (const l of lines) {
      if (/^if\s/.test(l)) { const node = { if: [{ cond: cond(l.slice(3)), body: [] }], else: null }; top().body.push(node); stack.push({ node, body: node.if[0].body }); continue; }
      if (/^elif\s/.test(l)) { const f = top(); if (!f.node) { err = "syntax error near unexpected token `elif'"; break; } const br = { cond: cond(l.slice(5)), body: [] }; f.node.if.push(br); f.body = br.body; continue; }
      if (l === "then") continue;
      if (l === "else") { const f = top(); if (!f.node) { err = "syntax error near unexpected token `else'"; break; } f.node.else = []; f.body = f.node.else; continue; }
      if (l === "fi") { if (!top().node) { err = "syntax error near unexpected token `fi'"; break; } stack.pop(); continue; }
      top().body.push({ cmd: l });
    }
    if (!err && stack.length > 1) err = "syntax error: unexpected end of file (an `if` is missing its `fi`)";
    const out = [];
    if (err) return { code: 2, out: `${opts.name || "script"}: line ${lines.length}: ${err}`, lines: out };
    let exited = null;
    const run = (body) => {
      for (const n of body) {
        if (exited !== null) return;
        if (n.cmd) {
          const m = /^exit(?:\s+(\d+))?\s*;?$/.exec(n.cmd);
          if (m) { exited = Number(m[1] || 0); return; }
          const r = execLine(s, n.cmd);
          if (r.out) out.push(r.out);
          if (opts.onLine) opts.onLine(n.cmd, r);
          if (r.code && opts.errexit) { exited = r.code; return; }
          continue;
        }
        let done = false;
        for (const br of n.if) { const r = execLine(s, br.cond); if (r.out) out.push(r.out); if (!r.code) { run(br.body); done = true; break; } }
        if (!done && n.else) run(n.else);
      }
    };
    run(root.body);
    return { code: exited || 0, out: out.join("\n") };
  };

  OD.run = (s, line) => {
    line = String(line);
    OD.touched = false;
    s.tick = (s.tick || 0) + 1;
    let r;
    if (s.pending) {
      const p = s.pending; s.pending = null;
      s.history.push(line);
      const f = OD.pendingHandlers[p.kind];
      r = f ? f(s, line.trim(), p) : OD.ok();
    } else {
      if (line.trim()) s.history.push(line);
      if (s.history.length > 300) s.history.splice(0, s.history.length - 300);
      r = execLine(s, line);
    }
    if (String(line).trim()) s.last = { cmd: String(line).slice(0, 300), out: String(r.out || "").replace(/\x1b[gr0]/g, "").slice(-2500), code: r.code || 0 };
    for (const h of OD.after) { try { h(s); } catch (e) { /* keep the terminal alive */ console.error(e); } }
    if (s.pending) r.prompt = s.pending.prompt;
    return r;
  };
  OD.pendingHandlers = {};

  // ------------------------------------------------------------------ HTTP shared by curl, the browser preview and CI
  OD.resolvers = [];
  OD.http = (s, raw) => {
    let url;
    try { url = new URL(/^[a-z]+:\/\//.test(raw) ? raw : "http://" + raw); } catch { return { error: 3, msg: "curl: (3) URL rejected: Bad hostname" }; }
    for (const r of OD.resolvers) { const res = r(s, url); if (res) return res; }
    if (["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)) {
      const port = url.port || (url.protocol === "https:" ? 443 : 80);
      return { error: 7, msg: `curl: (7) Failed to connect to ${url.hostname} port ${port} after 0 ms: Couldn't connect to server` };
    }
    return { error: 6, msg: `curl: (6) Could not resolve host: ${url.hostname}` };
  };

  // The TODO app's HTTP behaviour, given a running instance description.
  // inst = { store, version, css, public }
  OD.appResponse = (s, inst, url) => {
    const p = url.pathname;
    if (p.startsWith("/_next/static/")) return inst.css ? { status: 200, type: "text/css", body: "/* tailwind */ .todo{...}" } : { status: 404, type: "text/html", body: "404: This page could not be found." };
    if (p === "/favicon.ico") return { status: 200, type: "image/x-icon", body: "(icon)" };
    if (/\.svg$/.test(p)) return inst.public ? { status: 200, type: "image/svg+xml", body: "<svg/>" } : { status: 404, type: "text/html", body: "404: This page could not be found." };
    if (p !== "/") return { status: 404, type: "text/html", body: "404: This page could not be found." };
    const store = s.stores[inst.store] || { todos: [] };
    const items = store.todos.map((t) => `<li>${t.done ? "✓ " : ""}${OD.esc(t.title)}</li>`).join("");
    return { status: 200, type: "text/html; charset=utf-8", app: inst, body: `<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><link rel="stylesheet" href="/_next/static/css/app.css"/><title>Todo App</title></head><body class="min-h-full flex flex-col"><main><h1>Todos</h1><form><input name="title" placeholder="What needs to be done?"/><button>Add</button></form><ul>${items || "<p>Nothing to do yet. Add your first task above.</p>"}</ul><footer>devops-todo v${inst.version}</footer></main></body></html>` };
  };
  OD.appVersion = (files) => { try { return JSON.parse(files["package.json"] || "{}").version || "0.0.0"; } catch { return "0.0.0"; } };

  // A tiny "event log" the grader can inspect (e.g. "did you look at the app?")
  OD.note = (s, k) => { if (!s.log.includes(k)) s.log.push(k); };
})();
