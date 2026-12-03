// Launch Desk — the shell: files, npm, the app running on your laptop, curl, sed/grep and friends.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;

  const disp = (s, p) => (p === OD.HOME ? "~" : p.startsWith(OD.HOME + "/") ? "~" + p.slice(OD.HOME.length) : p);
  OD.prompt = (s) => `${s.user}@${s.host} ${disp(s, s.cwd)}${s.cwd.startsWith(OD.ROOT) && s.git ? ` (${s.git.branch})` : ""} $`;

  // ------------------------------------------------------------------ basics
  C.pwd = (s) => ok(s.cwd);
  C.cd = (s, a) => {
    const p = FS.norm(s, a[0] || "~");
    if (!FS.isDir(s, p)) return fail(`cd: no such file or directory: ${a[0]}`);
    s.cwd = p; return ok();
  };
  C.clear = () => ok("\x1bclear");
  C.echo = (s, a) => { const n = a[0] === "-n"; return ok((n ? a.slice(1) : a).join(" ")); };
  C.export = (s, a) => { for (const x of a) { const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(x); if (m) s.env[m[1]] = m[2]; } return ok(); };
  C.env = (s) => ok(Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join("\n"));
  C.history = (s) => ok(s.history.map((h, i) => `${String(i + 1).padStart(5)}  ${h}`).join("\n"));
  C.whoami = (s) => ok(s.user);
  C.true = () => ok(); C.false = () => fail("");
  C.uname = (s, a) => ok(a.includes("-m") ? (s.arch === "arm64" ? "arm64" : "x86_64") : s.host === "runner" ? "Linux" : "Darwin");
  C.which = (s, a) => ok(a.map((x) => (OD.commands[x] ? `/usr/local/bin/${x}` : `${x} not found`)).join("\n"));
  C.sleep = (s, a) => { const n = parseFloat(a[0]); if (Number.isNaN(n)) return fail("sleep: missing operand"); s.slept = (s.slept || 0) + n * (/m$/.test(a[0]) ? 60 : /h$/.test(a[0]) ? 3600 : 1); return ok(); };
  // test / [ ] / [[ ]]: string and file tests, =~ regex
  const testExpr = (s, w) => {
    if (!w.length) return false;
    if (w[0] === "!") return !testExpr(s, w.slice(1));
    const ai = w.indexOf("&&"); if (ai > 0) return testExpr(s, w.slice(0, ai)) && testExpr(s, w.slice(ai + 1));
    const oi = w.indexOf("||"); if (oi > 0) return testExpr(s, w.slice(0, oi)) || testExpr(s, w.slice(oi + 1));
    if (w.length === 1) return w[0] !== "";
    if (w.length === 2) { const [op, v] = w; const p = FS.norm(s, v); return op === "-z" ? v === "" : op === "-n" ? v !== "" : op === "-f" ? FS.isFile(s, p) : op === "-d" ? FS.isDir(s, p) : op === "-e" ? FS.exists(s, p) : op === "-s" ? (FS.read(s, p) || "") !== "" : false; }
    const [a, op, b] = w;
    if (op === "=" || op === "==") return a === b;
    if (op === "!=") return a !== b;
    if (op === "=~") { try { return new RegExp(b).test(a); } catch { return false; } }
    const n = { "-eq": (x, y) => x === y, "-ne": (x, y) => x !== y, "-lt": (x, y) => x < y, "-le": (x, y) => x <= y, "-gt": (x, y) => x > y, "-ge": (x, y) => x >= y }[op];
    return n ? n(Number(a), Number(b)) : false;
  };
  C.test = (s, a) => (testExpr(s, a) ? ok() : fail(""));
  C["["] = (s, a) => (a[a.length - 1] !== "]" ? fail("bash: [: missing `]'", 2) : C.test(s, a.slice(0, -1)));
  C["[["] = (s, a) => (a[a.length - 1] !== "]]" ? fail("bash: syntax error: missing `]]'", 2) : C.test(s, a.slice(0, -1)));
  C.mktemp = (s) => { const p = `/tmp/tmp.${OD.suffix("mk" + (s.tick || 0) + Object.keys(s.files).length, 10)}`; FS.write(s, p, ""); return ok(p); };
  C.exit = () => ok("logout\n(Your terminal stays open in the simulator.)");
  C.set = () => ok();

  C.ls = (s, a) => {
    const { flags, pos } = OD.parseArgs(a);
    const all = flags.a || flags.A, long = flags.l;
    const targets = pos.length ? pos : ["."];
    const out = [];
    for (const t of targets) {
      const p = FS.norm(s, t);
      if (FS.isFile(s, p)) { out.push(long ? `-rw-r--r--  1 dev  staff  ${String(s.files[p].length).padStart(6)}  ${t}` : t); continue; }
      if (!FS.isDir(s, p)) { out.push(`ls: ${t}: No such file or directory`); continue; }
      let names = FS.list(s, p);
      if (!all) names = names.filter((n) => !n.startsWith("."));
      if (targets.length > 1) out.push(`${t}:`);
      if (long) {
        out.push(`total ${names.length}`);
        for (const n of names) { const fp = p === "/" ? "/" + n : `${p}/${n}`, d = FS.isDir(s, fp); out.push(`${d ? "drwxr-xr-x" : "-rw-r--r--"}  1 dev  staff  ${String(d ? 96 : (s.files[fp] || "").length).padStart(6)}  Nov 29 10:02  ${n}${d ? "/" : ""}`); }
      } else out.push(names.map((n) => (FS.isDir(s, p === "/" ? "/" + n : `${p}/${n}`) ? n + "/" : n)).join("  "));
    }
    return ok(out.join("\n"));
  };
  C.tree = (s, a) => {
    const { flags, pos } = OD.parseArgs(a, ["L", "I"]);
    const root = FS.norm(s, pos[0] || "."), max = Number(flags.L) || 6, ign = new Set(["node_modules", ".git", ".next", ".terraform"]);
    if (!FS.isDir(s, root)) return fail(`${pos[0]} [error opening dir]`);
    const lines = [pos[0] || "."]; let nd = 0, nf = 0;
    const walk = (dir, pre, depth) => {
      const names = FS.list(s, dir).filter((n) => !ign.has(n) && (flags.a || !n.startsWith(".") || [".github", ".dockerignore", ".gitignore"].includes(n)));
      names.forEach((n, i) => {
        const p = `${dir}/${n}`, last = i === names.length - 1, d = FS.isDir(s, p);
        lines.push(`${pre}${last ? "└── " : "├── "}${n}`); d ? nd++ : nf++;
        if (d && depth < max) walk(p, pre + (last ? "    " : "│   "), depth + 1);
      });
    };
    walk(root, "", 1);
    lines.push("", `${nd} directories, ${nf} files`);
    return ok(lines.join("\n"));
  };
  const readArgFile = (s, t, cmd) => { const p = FS.norm(s, t); if (FS.isDir(s, p)) return { err: `${cmd}: ${t}: Is a directory` }; const c = FS.read(s, p); return c === null ? { err: `${cmd}: ${t}: No such file or directory` } : { c, p }; };
  C.cat = (s, a, ctx) => {
    const files = a.filter((x) => !x.startsWith("-"));
    if (!files.length) return ok(ctx.stdin || "");
    const out = []; let code = 0;
    for (const t of files) { const r = readArgFile(s, t, "cat"); if (r.err) { out.push(r.err); code = 1; } else { out.push(r.c.replace(/\n$/, "")); if (/Dockerfile|\.tf$|\.ya?ml$|package\.json/.test(t)) OD.note(s, "read:" + OD.rel(r.p)); } }
    return { out: out.join("\n"), code };
  };
  C.less = C.more = C.bat = C.cat;
  const headTail = (tail) => (s, a, ctx) => {
    const { flags, pos } = OD.parseArgs(a, ["n"]); const n = Number(flags.n || (a.find((x) => /^-\d+$/.test(x)) || "-10").slice(1)) || 10;
    let text = ctx.stdin || "";
    if (pos.length) { const r = readArgFile(s, pos[0], tail ? "tail" : "head"); if (r.err) return fail(r.err); text = r.c; }
    const lines = text.replace(/\n$/, "").split("\n");
    return ok((tail ? lines.slice(-n) : lines.slice(0, n)).join("\n"));
  };
  C.head = headTail(false); C.tail = headTail(true);
  C.wc = (s, a, ctx) => { const { pos } = OD.parseArgs(a); let t = ctx.stdin || ""; if (pos[0]) { const r = readArgFile(s, pos[0], "wc"); if (r.err) return fail(r.err); t = r.c; } return ok(String(t.replace(/\n$/, "").split("\n").length)); };
  C.touch = (s, a) => { for (const t of a) { const p = FS.norm(s, t); if (!FS.isDir(s, FS.parent(p))) return fail(`touch: ${t}: No such file or directory`); if (!FS.isFile(s, p)) FS.write(s, p, ""); } return ok(); };
  C.mkdir = (s, a) => {
    const { flags, pos } = OD.parseArgs(a);
    for (const t of pos) { const p = FS.norm(s, t); if (FS.exists(s, p)) { if (!flags.p) return fail(`mkdir: ${t}: File exists`); continue; } if (!flags.p && !FS.isDir(s, FS.parent(p))) return fail(`mkdir: ${t}: No such file or directory`); FS.mkdir(s, p); OD.touched = true; }
    return ok();
  };
  C.rm = (s, a) => {
    const { flags, pos } = OD.parseArgs(a);
    for (const t of pos) {
      const p = FS.norm(s, t);
      if (p === OD.ROOT || p === OD.HOME || p === "/") return fail(`rm: refusing to remove ${t} (the simulator protects your project folder)`);
      if (FS.isDir(s, p) && !flags.r && !flags.R) return fail(`rm: ${t}: is a directory`);
      if (!FS.rm(s, p)) { const sp = p.slice(OD.ROOT.length + 1); if (sp === "node_modules" || sp === ".next") { if (sp === "node_modules") s.local.deps = false; else s.local.built = false; continue; } if (!flags.f) return fail(`rm: ${t}: No such file or directory`); }
    }
    return ok();
  };
  const copyMove = (move) => (s, a) => {
    const { pos } = OD.parseArgs(a);
    if (pos.length < 2) return fail(`usage: ${move ? "mv" : "cp"} source target`);
    const src = FS.norm(s, pos[0]); let dst = FS.norm(s, pos[1]);
    if (!FS.exists(s, src)) return fail(`${move ? "mv" : "cp"}: ${pos[0]}: No such file or directory`);
    if (FS.isDir(s, dst)) dst = `${dst}/${FS.base(src)}`;
    if (FS.isFile(s, src)) { FS.write(s, dst, s.files[src]); if (move) FS.rm(s, src); return ok(); }
    for (const f of FS.walk(s, src)) FS.write(s, dst + f.slice(src.length), s.files[f]);
    if (move) FS.rm(s, src);
    return ok();
  };
  C.cp = copyMove(false); C.mv = copyMove(true);
  C.code = (s, a) => {
    const t = a.find((x) => !x.startsWith("-"));
    if (!t || t === ".") return ok("(VS Code is already open on ~/todo, on the left. Click a file to edit it.)");
    const p = FS.norm(s, t);
    if (FS.isDir(s, p)) return ok(`(Folder ${t} is in the Explorer.)`);
    if (!FS.isDir(s, FS.parent(p))) return fail(`code: the folder ${FS.parent(p).replace(OD.ROOT, ".")} doesn't exist yet. Make it first: mkdir -p ${OD.rel(FS.parent(p))}`);
    if (!FS.isFile(s, p)) FS.write(s, p, "");
    return { out: `Opened ${OD.rel(p)} in the editor.`, code: 0, editor: { path: p } };
  };
  C.nano = C.vim = C.vi = C.code;
  C.open = (s, a) => { const u = a[0]; if (!u) return fail("usage: open URL"); return { out: `Opened ${u} in the 🌐 Preview tab.`, code: 0, editor: { url: u } }; };

  C.grep = (s, a, ctx) => {
    const { flags, pos } = OD.parseArgs(a, ["e"]);
    const pat = flags.e || pos.shift(); if (pat === undefined) return fail("usage: grep [-rin] PATTERN [FILE...]");
    let re; try { re = new RegExp(pat, flags.i ? "i" : ""); } catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags.i ? "i" : ""); }
    const inv = !!flags.v, out = [];
    const scan = (name, text, multi) => text.split("\n").forEach((l, i) => { if (re.test(l) !== inv) out.push(`${multi ? name + ":" : ""}${flags.n ? i + 1 + ":" : ""}${l}`); });
    if (!pos.length) { scan("", ctx.stdin || "", false); }
    else for (const t of pos) {
      const p = FS.norm(s, t);
      if (FS.isDir(s, p)) { if (!flags.r && !flags.R) { out.push(`grep: ${t}: Is a directory`); continue; } for (const f of FS.walk(s, p)) if (!f.includes("/node_modules/") && !f.endsWith("package-lock.json")) scan(f.slice(s.cwd.length + 1) || f, s.files[f], true); }
      else { const c = FS.read(s, p); if (c === null) out.push(`grep: ${t}: No such file or directory`); else scan(t, c, pos.length > 1); }
    }
    if (flags.q) return out.length ? ok("") : fail("");
    return out.length ? ok(out.join("\n")) : fail("");
  };

  // sed -i 's/old/new/g' file   (enough for CI tag bumps)
  C.sed = (s, a, ctx) => {
    const inPlace = a.includes("-i") || a.some((x) => x.startsWith("-i"));
    const rest = a.filter((x) => !x.startsWith("-i") && x !== "-e" && x !== "''" && x !== "");
    const expr = rest[0], file = rest[1];
    const m = expr && /^s(.)(.*?)\1(.*?)\1([gi]*)$/s.exec(expr);
    if (!m) return fail(`sed: unsupported expression (the simulator supports s/old/new/g): ${expr}`);
    let re; try { re = new RegExp(m[2], m[4].includes("g") ? "gm" : "m"); } catch (e) { return fail(`sed: bad regex: ${e.message}`); }
    const repl = m[3].replace(/\\\//g, "/").replace(/&/g, "$$&");
    if (!file) return ok((ctx.stdin || "").replace(re, repl));
    const p = FS.norm(s, file), c = FS.read(s, p);
    if (c === null) return fail(`sed: ${file}: No such file or directory`);
    if (inPlace) { FS.write(s, p, c.replace(re, repl)); return ok(); }
    return ok(c.replace(re, repl).replace(/\n$/, ""));
  };

  // yq -i '.image.tag = "abc"' file
  C.yq = (s, a) => {
    const inPlace = a.includes("-i"); const rest = a.filter((x) => x !== "-i" && x !== "e" && x !== "eval");
    const [expr, file] = rest; const p = file && FS.norm(s, file), c = p && FS.read(s, p);
    if (c == null) return fail(`Error: open ${file}: no such file or directory`);
    let doc; try { doc = window.jsyaml.load(c) || {}; } catch (e) { return fail(`Error: bad file '${file}': ${e.message}`); }
    const m = /^\s*\.([\w.]+)\s*=\s*(.+)\s*$/.exec(expr || "");
    if (!m) { const g = /^\s*\.([\w.]+)\s*$/.exec(expr || ""); if (g) return ok(String(OD.get(doc, g[1]) ?? "null")); return fail(`Error: the simulator's yq supports '.a.b = "value"' and '.a.b' (got: ${expr})`); }
    let v = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    const keys = m[1].split("."); let o = doc; keys.slice(0, -1).forEach((k) => { if (typeof o[k] !== "object" || !o[k]) o[k] = {}; o = o[k]; }); o[keys[keys.length - 1]] = /^\d+$/.test(v) && !/^0\d/.test(v) && m[2].trim()[0] !== '"' ? Number(v) : v;
    const y = window.jsyaml.dump(doc, { lineWidth: 200 });
    if (inPlace) { FS.write(s, p, y); return ok(); }
    return ok(y.trimEnd());
  };

  // ------------------------------------------------------------------ npm + the app on your laptop
  const pkg = (s, dir = s.cwd) => { const c = FS.read(s, `${dir}/package.json`); if (c === null) return null; try { return JSON.parse(c); } catch (e) { return { _err: e.message }; } };
  OD.nextConfig = (txt) => {
    if (txt == null) return { ok: true, standalone: false };
    const standalone = /output\s*:\s*["']standalone["']/.test(txt);
    const bad = /output\s*:\s*["'](?!standalone|export)/.test(txt);
    const braces = (txt.match(/{/g) || []).length === (txt.match(/}/g) || []).length;
    return { ok: braces && !bad, standalone, err: !braces ? "Error: Failed to load next.config.ts: SyntaxError: Unexpected end of input" : bad ? 'Error: Invalid next.config.ts options detected: "output" must be "standalone" or "export"' : "" };
  };
  OD.buildLog = (standalone) => [
    "", "> devops-todo@0.1.0 build", "> next build", "",
    "   ▲ Next.js 16.4.6 (Turbopack)", "", "   Creating an optimized production build ...",
    " ✓ Compiled successfully in 6.1s", " ✓ Linting and checking validity of types", " ✓ Collecting page data", " ✓ Generating static pages (4/4)", " ✓ Finalizing page optimization", "",
    "Route (app)                         Size  First Load JS", "┌ ◐ /                            1.42 kB         104 kB", "└ ○ /_not-found                    997 B         103 kB", "",
    "◐  (Partial Prerender)  prerendered as static HTML with dynamic server-streamed content",
    ...(standalone ? ["", "   Output: standalone → .next/standalone (server.js + only the node_modules it needs)"] : []),
  ].join("\n");

  C.npm = (s, a) => {
    const sub = a[0];
    if (!sub || sub === "help" || sub === "-h") return ok("Usage: npm <command>\n\n  npm ci            clean install from package-lock.json\n  npm install       install dependencies\n  npm run <script>  run a script from package.json (build, dev, start, lint)\n  npm start         same as npm run start");
    const isApp = FS.isFile(s, `${s.cwd}/package.json`);
    const p = pkg(s);
    if (!p) return fail(`npm error code ENOENT\nnpm error syscall open\nnpm error path ${s.cwd}/package.json\nnpm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '${s.cwd}/package.json'`, 254);
    if (p._err) return fail(`npm error code EJSONPARSE\nnpm error JSON.parse Invalid package.json: ${p._err}`);
    if (sub === "ci" || sub === "install" || sub === "i") {
      if (sub === "ci" && !FS.isFile(s, `${s.cwd}/package-lock.json`)) return fail("npm error code EUSAGE\nnpm error The `npm ci` command can only install with an existing package-lock.json or\nnpm error npm-shrinkwrap.json with lockfileVersion >= 1.");
      if (isApp) { s.local.deps = true; s.local.depsArch = s.arch; }
      OD.note(s, "npm-ci");
      return ok(`\nadded 412 packages, and audited 413 packages in ${sub === "ci" ? 9 : 14}s\n\n148 packages are looking for funding\n  run \`npm fund\` for details\n\nfound 0 vulnerabilities`);
    }
    let script = sub === "run" || sub === "run-script" ? a[1] : sub;
    if (sub === "test" && !(p.scripts || {}).test) return fail('npm error Missing script: "test"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run');
    if (sub === "run" && !script) return ok(`Scripts available in devops-todo via \`npm run-script\`:\n${Object.entries(p.scripts || {}).map(([k, v]) => `  ${k}\n    ${v}`).join("\n")}`);
    if (!(p.scripts || {})[script]) return fail(`npm error Missing script: "${script}"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run`);
    if (!s.local.deps) return fail(`\n> devops-todo@0.1.0 ${script}\n> ${p.scripts[script]}\n\nsh: ${p.scripts[script].split(" ")[0]}: command not found\n\n💡 The dependencies aren't installed yet. Run npm ci first.`, 127);
    const cfg = OD.nextConfig(OD.repoFile(s, "next.config.ts"));
    if (script === "lint") return ok("\n> devops-todo@0.1.0 lint\n> eslint\n\n✔ No problems found");
    if (script === "build") {
      if (!cfg.ok) return fail(cfg.err);
      s.local.built = true; s.local.standalone = cfg.standalone; OD.note(s, "npm-build");
      return ok(OD.buildLog(cfg.standalone));
    }
    if (script === "dev" || script === "start") {
      if (script === "start" && !s.local.built) return fail("\n> devops-todo@0.1.0 start\n> next start\n\n ⨯ Error: Could not find a production build in the '.next' directory. Try building your app with 'next build' before starting the production server.");
      if (s.local.server) return fail(` ⨯ Failed to start server\nError: listen EADDRINUSE: address already in use :::${s.local.server.port}\n\n💡 It's already running (job %1). Stop it with: kill %1`);
      const port = Number(s.env.PORT) || 3000;
      const dc = OD.dockerPortOwner && OD.dockerPortOwner(s, port);
      if (dc) return fail(` ⨯ Failed to start server\nError: listen EADDRINUSE: address already in use :::${port}\n\n💡 Docker container '${dc}' is using port ${port}.`);
      s.local.server = { port, mode: script }; s.jobs = [{ id: 1, cmd: `npm run ${script}` }];
      OD.note(s, "npm-" + script);
      return ok(`\n> devops-todo@0.1.0 ${script}\n> next ${script}\n\n   ▲ Next.js 16.4.6${script === "dev" ? " (Turbopack)" : ""}\n   - Local:        http://localhost:${port}\n   - Network:      http://192.168.1.24:${port}\n\n ✓ Ready in ${script === "dev" ? "812ms" : "301ms"}\n\n[1] running in the background. (Simulator: the terminal stays free. Stop it with: kill %1)`);
    }
    return ok(`\n> devops-todo@0.1.0 ${script}\n> ${p.scripts[script]}\n`);
  };
  C.npx = (s, a) => (a[0] === "next" && a[1] ? C.npm(s, ["run", a[1]]) : fail(`npx: the simulator only supports 'npx next build|start|dev'`));
  C.node = (s, a) => (a[0] === "-v" || a[0] === "--version" ? ok("v22.12.0") : fail("node: the simulator can't run node scripts directly. Use npm run <script>."));
  C.jobs = (s) => ok(s.jobs.map((j) => `[${j.id}]  + running    ${j.cmd}`).join("\n"));
  C.kill = (s, a) => {
    const t = a.find((x) => !x.startsWith("-") || x.startsWith("%"));
    if (t === "%1" || (t && s.local.server && t === "1")) { if (!s.local.server) return fail("kill: %1: no such job"); s.local.server = null; s.jobs = []; return ok("[1]  + terminated  npm run start"); }
    return fail(`kill: ${t}: no such process (the simulator only tracks job %1)`);
  };
  C.fg = (s) => (s.local.server ? ok("npm run start\n(Simulator: press the ↺ or type kill %1 to stop it)") : fail("fg: no current job"));
  C.lsof = (s, a) => {
    const rows = [["COMMAND", "PID", "USER", "NAME"]];
    if (s.local.server) rows.push(["node", "48213", "dev", `*:${s.local.server.port} (LISTEN)`]);
    for (const c of s.docker.containers.filter((x) => x.status === "running")) for (const p of c.ports) rows.push(["com.docke", "1337", "dev", `*:${p.host} (LISTEN)`]);
    return rows.length > 1 ? ok(OD.table(rows, 2)) : fail("");
  };

  OD.resolvers.push((s, url) => {
    if (!["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)) return null;
    const port = Number(url.port || 80);
    if (s.local.server && s.local.server.port === port) return OD.appResponse(s, { store: "local", version: OD.appVersion(OD.fs.snapshot(s)), css: true, public: true, where: "laptop" }, url);
    return null;
  });

  // ------------------------------------------------------------------ curl
  C.curl = (s, a) => {
    const { flags, pos } = OD.parseArgs(a, ["o", "w", "X", "H", "d", "data", "output", "write-out", "request", "header", "max-time", "m"]);
    const url = pos[0]; if (!url) return fail("curl: try 'curl --help' for more information", 2);
    let r = OD.http(s, url);
    for (let hop = 0; (flags.L || flags.location) && r.redirect && hop < 5; hop++) r = OD.http(s, r.redirect);
    if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(url) || /^localhost/.test(url)) OD.note(s, "curl-local");
    const fmt0 = flags.w || flags["write-out"];
    if (r.error) return fail((flags.s && !flags.S ? "" : r.msg) + (fmt0 ? (flags.s && !flags.S ? "" : "\n") + String(fmt0).replace(/%\{http_code\}/g, "000").replace(/\\n/g, "\n") : ""), r.error);
    if (r.app) OD.note(s, "visited:" + (r.app.where || "?"));
    const fmt = flags.w || flags["write-out"];
    let body = flags.I || flags.head ? "" : r.body;
    const h2 = url.startsWith("https");
    const head = `HTTP/${h2 ? "2" : "1.1"} ${r.status}${h2 ? "" : " "}${h2 ? "" : { 200: "OK", 301: "Moved Permanently", 302: "Found", 308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" }[r.status] || ""}${r.headers && r.headers.location ? `\nlocation: ${r.headers.location}` : ""}\ncontent-type: ${r.type || "text/html"}${r.server ? `\nserver: ${r.server}` : ""}`;
    if (flags.I || flags.head) body = head;
    else if (flags.i) body = head + "\n\n" + body;
    if (flags.o || flags.output) body = "";
    if (fmt) body += String(fmt).replace(/%\{http_code\}/g, r.status).replace(/\\n/g, "\n");
    if (flags.f && r.status >= 400) return fail(`curl: (22) The requested URL returned error: ${r.status}`, 22);
    return ok(body);
  };
  C.wget = (s, a) => C.curl(s, a.filter((x) => !x.startsWith("-")));

  C.help = (s) => ok([
    "Commands that work on this desk (type any of them with --help for details):",
    "",
    "  Files     ls  cd  pwd  cat  tree  mkdir -p  touch  rm  mv  cp  grep  sed  code FILE (open in editor)",
    "  App       npm ci  npm run build|dev|start|lint  curl URL  open URL (Preview tab)  kill %1",
    "  Docker    docker build|run|ps|logs|stop|rm|images|volume|tag|push|login|inspect   trivy image IMG",
    "  Git       git status|add|commit|push|pull|checkout -b|switch|log|diff   gh pr create|merge|checks   gh run list|view",
    "  Terraform terraform init|fmt|validate|plan|apply|destroy|output|state list",
    "  AWS       aws sts get-caller-identity · aws eks update-kubeconfig · aws ecr … · aws s3 ls",
    "  K8s       kubectl get|describe|logs|apply -f|delete|rollout|scale · helm lint|template|list · argocd app list|get|sync",
    "",
    "Tips: ↑/↓ history · Tab completes · Ctrl+L clears · the 📒 Binder (top bar) has a cheat sheet.",
  ].join("\n"));
})();
