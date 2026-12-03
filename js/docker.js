// Launch Desk — Docker: a Dockerfile analyser that "builds" an image filesystem, containers, volumes, registries and Trivy.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;

  // ------------------------------------------------------------------ base images
  const BASES = {
    full: { size: 1120, os: "debian 12.8", shell: true, node: true, vulns: { CRITICAL: 3, HIGH: 38, MEDIUM: 212 } },
    slim: { size: 226, os: "debian 12.8", shell: true, node: true, vulns: { CRITICAL: 0, HIGH: 2, MEDIUM: 19 } },
    alpine: { size: 161, os: "alpine 3.21.2", shell: true, node: true, vulns: { CRITICAL: 0, HIGH: 0, MEDIUM: 1 } },
    distroless: { size: 138, os: "debian 12.8", shell: false, node: true, vulns: { CRITICAL: 0, HIGH: 0, MEDIUM: 2 } },
    ubuntu: { size: 78, os: "ubuntu 24.04", shell: true, node: false, vulns: { CRITICAL: 0, HIGH: 1, MEDIUM: 12 } },
    golang: { size: 263, os: "alpine 3.22.2", shell: true, node: false, vulns: { CRITICAL: 0, HIGH: 1, MEDIUM: 4 } },
    bare: { size: 7.8, os: "alpine 3.21.5", shell: true, node: false, vulns: { CRITICAL: 0, HIGH: 0, MEDIUM: 0 } },
  };
  const ROOTONLY = () => ({ users: { root: 0 }, groups: { root: 0 } });
  OD.baseInfo = (ref) => {
    const r = String(ref).toLowerCase();
    let m = /^(?:docker\.io\/)?(?:library\/)?node(?::([\w.-]+))?$/.exec(r);
    if (m) {
      const tag = m[1] || "latest", ver = /^(\d+)/.exec(tag);
      const v = ver ? Number(ver[1]) : 24;
      const kind = /alpine/.test(tag) ? "alpine" : /slim/.test(tag) ? "slim" : "full";
      return { ...BASES[kind], kind, ref: `node:${tag}`, nodeVersion: v, eol: v < 20, users: { root: 0, node: 1000 }, groups: { root: 0, node: 1000 } };
    }
    m = /^gcr\.io\/distroless\/nodejs(\d+)-debian\d+(?::[\w.-]+)?$/.exec(r);
    if (m) return { ...BASES.distroless, kind: "distroless", ref, nodeVersion: Number(m[1]), eol: Number(m[1]) < 20, users: { root: 0, nonroot: 65532 }, groups: { root: 0, nonroot: 65532 } };
    m = /^(?:docker\.io\/)?(?:library\/)?golang:(\d+\.\d+)(?:\.\d+)?(-alpine[\d.]*)?$/.exec(r);
    if (m) return { ...BASES.golang, ...(m[2] ? {} : { size: 852, os: "debian 12.12" }), kind: m[2] ? "alpine" : "ubuntu", ref: r.replace(/^(docker\.io\/)?(library\/)?/, ""), nodeVersion: 0, goVersion: m[1], ...ROOTONLY() };
    m = /^(?:docker\.io\/)?(?:library\/)?alpine(?::([\w.-]+))?$/.exec(r);
    if (m) return { ...BASES.bare, kind: "alpine", ref: `alpine:${m[1] || "latest"}`, nodeVersion: 0, ...ROOTONLY() };
    if (/^(ubuntu|debian)(:[\w.-]+)?$/.test(r)) return { ...BASES.ubuntu, kind: "ubuntu", ref, nodeVersion: 0, users: { root: 0 }, groups: { root: 0 } };
    return null;
  };

  // sizes (MB) for the things that end up in an image
  const SIZE = { nm_full: 486, nm_prod: 231, nm_traced: 41, next: 88, standalone: 0, static: 3, server: 0.01, file: 0, data: 0.1, dir: 0 };
  const entrySize = (e) => (e.mb != null ? e.mb : e.kind === "nm" ? SIZE["nm_" + e.mode] : e.kind === "next" && e.serverOnly ? 9 : e.kind ? SIZE[e.kind] || 0 : (e.len || 0) / 1e6);

  // ------------------------------------------------------------------ .dockerignore
  OD.ignoreMatcher = (txt) => {
    const rules = String(txt || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
      const neg = l.startsWith("!"); let p = (neg ? l.slice(1) : l).replace(/^\.?\//, "").replace(/\/$/, "");
      const re = new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, "(?:.*/)?") + "(?:/.*)?$");
      return { neg, re, raw: l };
    });
    return (rel) => { let ig = false; for (const r of rules) if (r.re.test(rel)) ig = !r.neg; return ig; };
  };

  // Build context: real files from the folder + the "big" things that live on your laptop but not in git.
  // The memos source tree is trimmed in the simulator, so its real weight (31 MB) is added as virtual folders.
  function context(s, dir) {
    const files = {};
    for (const f of FS.walk(s, dir)) files[f.slice(dir.length + 1)] = s.files[f];
    const virt = {};
    if (files["app/go.mod"] !== undefined) { virt["app/web/src"] = { kind: "src", mb: 8.9765 }; virt["app/store"] = { kind: "src", mb: 22 }; }
    if (files["app/web/package.json"] !== undefined && s.local && s.local.webDeps) virt["app/web/node_modules"] = { kind: "pnm", mb: 948, arch: "darwin-" + s.arch };
    if (dir === OD.ROOT) virt[".git"] = { kind: "dir", mb: 2.1 };
    const ig = OD.ignoreMatcher(files[".dockerignore"]);
    const keep = {}, kv = {};
    for (const [k, v] of Object.entries(files)) if (!ig(k)) keep[k] = v;
    for (const [k, v] of Object.entries(virt)) if (!ig(k)) kv[k] = v;
    const mb = Object.values(keep).reduce((a, c) => a + c.length, 0) / 1e6 + Object.values(kv).reduce((a, e) => a + (e.mb || 0), 0);
    return { files: keep, virt: kv, mb, hasIgnore: files[".dockerignore"] !== undefined };
  }

  // ------------------------------------------------------------------ Dockerfile parsing
  OD.parseDockerfile = (txt) => {
    const out = []; const lines = String(txt).split("\n"); let buf = "", start = 0;
    for (let i = 0; i < lines.length; i++) {
      let l = lines[i];
      if (!buf && /^\s*#/.test(l)) continue;
      if (!buf) start = i + 1;
      if (/\\\s*$/.test(l)) { buf += l.replace(/\\\s*$/, " "); continue; }
      buf += l;
      const t = buf.trim(); buf = "";
      if (!t) continue;
      const m = /^(\w+)\s*(.*)$/s.exec(t);
      if (m) out.push({ ins: m[1].toUpperCase(), arg: m[2].trim(), line: start, raw: t });
    }
    return out;
  };
  const execForm = (arg) => { if (/^\s*\[/.test(arg)) { try { const a = JSON.parse(arg); if (Array.isArray(a)) return a.map(String); } catch { return null; } } return null; };
  const cmdWords = (arg) => execForm(arg) || ["/bin/sh", "-c", arg];
  OD.cmdString = (arr) => (!arr ? "" : arr[0] === "/bin/sh" && arr[1] === "-c" ? arr.slice(2).join(" ") : arr.join(" "));

  const KNOWN = new Set(["FROM", "WORKDIR", "COPY", "ADD", "RUN", "ENV", "ARG", "USER", "EXPOSE", "CMD", "ENTRYPOINT", "LABEL", "HEALTHCHECK", "VOLUME", "SHELL", "STOPSIGNAL", "ONBUILD", "MAINTAINER"]);

  // Run the build. Returns { ok, log, image, err }.
  OD.dockerBuild = (s, opts) => {
    const { dir, file, tags = [], platform, target, noCache } = opts;
    const dfPath = file ? FS.norm(s, file) : `${dir}/Dockerfile`;
    const df = FS.read(s, dfPath);
    const log = [];
    const L = (x) => log.push(x);
    if (df === null) return { ok: false, log: [`ERROR: failed to solve: failed to read dockerfile: open ${FS.base(dfPath)}: no such file or directory`] };
    const ins = OD.parseDockerfile(df);
    const ctx = context(s, dir);
    const arch = platform ? (/arm64/.test(platform) ? "arm64" : "amd64") : s.arch;
    const os = "linux-" + arch;
    let n = 1;
    L(`[+] Building (${s.host === "runner" ? "linux/amd64" : "docker:desktop-linux"})`);
    L(`#${n++} [internal] load build definition from ${FS.base(dfPath)}`);
    L(`#${n++} [internal] load .dockerignore${ctx.hasIgnore ? "" : "  (none found: sending everything)"}`);
    L(`#${n++} [internal] load build context`);
    L(`#${n - 1} transferring context: ${ctx.mb >= 1 ? ctx.mb.toFixed(1) + "MB" : Math.round(ctx.mb * 1000) + "kB"}${ctx.mb > 50 ? "   ← that's huge. Is node_modules in .dockerignore?" : ""}`);
    const err = (line, msg) => { L(`ERROR: failed to solve: ${msg}`); if (line) L(`\n${FS.base(dfPath)}:${line.line}\n--------------------\n>>> ${line.raw}\n--------------------`); return { ok: false, log }; };
    if (!ins.length) return err(null, "the Dockerfile cannot be empty");
    if (ins[0].ins !== "FROM" && ins[0].ins !== "ARG") return err(ins[0], "no build stage in current context (the first instruction must be FROM)");
    for (const i of ins) if (!KNOWN.has(i.ins)) return err(i, `dockerfile parse error on line ${i.line}: unknown instruction: ${i.ins}`);

    const stages = []; let st = null; let total = 0;
    const cacheKeyBase = [];
    s.docker.cache = s.docker.cache || [];
    const perStage = []; for (const i of ins) { if (i.ins === "FROM") perStage.push(0); if (perStage.length) perStage[perStage.length - 1]++; }
    let step = 0, inStage = 0, digest = "";
    const findStage = (ref) => stages.find((x) => x.name === ref) || (/^\d+$/.test(ref) ? stages[Number(ref)] : null);
    const abs = (p) => (p.startsWith("/") ? FS.norm(s, p, "/") : FS.norm(s, p, st.workdir || "/"));

    for (const i of ins) {
      if (i.ins === "ARG" && !st) continue;
      step++; inStage = i.ins === "FROM" ? 1 : inStage + 1; digest = "";
      const label = `[${st ? st.name || "stage-" + (stages.length - 1) : "internal"} ${inStage}/${perStage[stages.length - 1] || 1}] ${i.ins} ${i.arg}`;
      if (i.ins === "FROM") {
        const m = /^(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?\s*$/i.exec(i.arg);
        if (!m) return err(i, "FROM requires an image name");
        const prev = findStage(m[1]);
        const base = prev ? null : OD.baseInfo(m[1]);
        if (!prev && !base) return err(i, `${m[1]}: failed to resolve source metadata for docker.io/library/${m[1]}: pull access denied, repository does not exist or may require authorization`);
        st = prev ? { ...OD.clone(prev), name: m[2] || null, fromStage: prev.name } : { name: m[2] || null, base, workdir: "/", env: {}, user: "root", users: { ...base.users }, groups: { ...base.groups }, fs: {}, cmd: null, entrypoint: null, expose: [], volumes: [], healthcheck: null, tools: { node: !!base.node, npm: !!base.node, go: !!base.goVersion } };
        if (st.base.kind === "full" && !prev) st.cmd = ["node"];
        if (!prev && base.kind === "distroless") st.entrypoint = ["/nodejs/bin/node"];
        stages.push(st);
        L(`#${n++} [${m[2] || "stage-" + (stages.length - 1)} 1/${perStage[stages.length - 1]}] FROM ${prev ? m[1] : "docker.io/library/" + base.ref}${prev ? "" : `@sha256:${OD.sha(base.ref).slice(0, 12)}…`}`);
        cacheKeyBase.push(OD.hash(i.raw));
        continue;
      }
      let secs = 0;
      switch (i.ins) {
        case "WORKDIR": { const p = abs(i.arg.replace(/^["']|["']$/g, "")); st.workdir = p; if (!st.fs[p]) st.fs[p] = { kind: "dir", owner: "root" }; break; }
        case "ENV": {
          const kv = i.arg.includes("=") ? [...i.arg.matchAll(/([A-Za-z_]\w*)=("[^"]*"|'[^']*'|\S+)/g)].map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]) : [[i.arg.split(/\s+/)[0], i.arg.split(/\s+/).slice(1).join(" ")]];
          for (const [k, v] of kv) st.env[k] = v; break;
        }
        case "ARG": case "LABEL": case "STOPSIGNAL": case "SHELL": case "ONBUILD": case "MAINTAINER": break;
        case "EXPOSE": st.expose = i.arg.split(/\s+/).map((x) => Number(String(x).split("/")[0])).filter(Boolean); break;
        case "VOLUME": st.volumes.push(...(execForm(i.arg) || i.arg.split(/\s+/))); break;
        case "HEALTHCHECK": st.healthcheck = i.arg; break;
        case "USER": st.user = i.arg.split(":")[0]; break;
        case "CMD": st.cmd = cmdWords(i.arg); break;
        case "ENTRYPOINT": st.entrypoint = cmdWords(i.arg); break;
        case "COPY": case "ADD": {
          const toks = i.arg.match(/"[^"]*"|\S+/g).map((t) => t.replace(/^"|"$/g, ""));
          let from = null, chown = null;
          while (toks.length && toks[0].startsWith("--")) { const t = toks.shift(); if (t.startsWith("--from=")) from = t.slice(7); else if (t.startsWith("--chown=")) chown = t.slice(8).split(":")[0]; }
          const ef = execForm(i.arg.replace(/--\S+\s+/g, ""));
          const parts = ef || toks;
          if (parts.length < 2) return err(i, `${i.ins} requires at least two arguments, but only one was provided. Destination could not be determined`);
          const dest = parts[parts.length - 1], srcs = parts.slice(0, -1);
          if (chown && !(chown in st.users) && !/^\d+$/.test(chown)) return err(i, `failed to compute cache key: unable to convert uid/gid chown string to host mapping: can't find uid for user ${chown}: no such user: ${chown}`);
          if (srcs.length > 1 && !dest.endsWith("/")) return err(i, "When using COPY with more than one source file, the destination must be a directory and end with a /");
          const owner = chown || "root";
          let destAbs = abs(dest); const destIsDir = dest.endsWith("/") || dest === "." || dest === "./" || srcs.length > 1;
          // source filesystem: another stage, or the build context
          let srcFs;
          if (from) {
            const fs2 = findStage(from);
            if (!fs2) { const b = OD.baseInfo(from); if (!b) return err(i, `failed to resolve source metadata for docker.io/library/${from}: pull access denied`); srcFs = {}; }
            else { srcFs = fs2.fs; digest += fs2.key || ""; }
          } else {
            srcFs = {};
            for (const [k, v] of Object.entries(ctx.files)) srcFs["/ctx/" + k] = { len: v.length, c: /(^|\/)(package\.json|go\.mod)$/.test(k) ? v : undefined };
            for (const [k, v] of Object.entries(ctx.virt)) srcFs["/ctx/" + k] = { ...v };
          }
          for (const src of srcs) {
            const sAbs = from ? FS.norm(s, src, "/") : FS.norm(s, src, "/ctx");
            let matched = [];
            if (/[*?]/.test(src)) { const re = OD.globToRe(sAbs); matched = Object.keys(srcFs).filter((k) => re.test(k)).map((k) => [k, FS.base(k)]); }
            else {
              if (srcFs[sAbs]) matched.push([sAbs, null]);
              const pre = sAbs === "/" ? "/" : sAbs + "/";
              for (const k of Object.keys(srcFs)) if (k.startsWith(pre) && k !== sAbs) matched.push([k, k.slice(pre.length)]);
            }
            if (!matched.length) {
              const shown = from ? sAbs : src.replace(/^\.\//, "");
              return err(i, `failed to compute cache key: failed to calculate checksum of ref ${OD.hash(shown)}::${OD.suffix(shown, 12)}: "${from ? shown : "/" + shown}": not found${!from && ctx.hasIgnore ? "\n(is it listed in .dockerignore?)" : ""}`);
            }
            for (const [k, relPart] of matched) {
              const e = srcFs[k];
              digest += k + (from ? JSON.stringify(e) : (ctx.files[k.slice(5)] ?? JSON.stringify(e)));
              let target;
              if (relPart === null) { // the exact path
                const isFile = !e.kind || e.kind === "server" || e.kind === "data";
                target = isFile && destIsDir ? `${destAbs}/${FS.base(k)}` : destAbs;
              } else if (/[*?]/.test(src)) target = destIsDir ? `${destAbs}/${relPart}` : destAbs;
              else target = `${destAbs}/${relPart}`;
              target = FS.norm(s, target, "/");
              st.fs[target] = { ...OD.clone(e), owner };
            }
          }
          if (!st.fs[destAbs] && destIsDir) st.fs[destAbs] = { kind: "dir", owner: "root" };
          break;
        }
        case "RUN": {
          const cmd = (execForm(i.arg) || [i.arg]).join(" ");
          if (!st.base.shell && !execForm(i.arg)) return err(i, `process "/bin/sh -c ${cmd}" did not complete successfully: exec: "/bin/sh": stat /bin/sh: no such file or directory\n(distroless images have no shell, so RUN only works in your build stages)`);
          const r = runStep(st, cmd, arch);
          if (r.err) { L(`#${n} ${label}`); L(`#${n} ${r.out || ""}`); return err(i, `process "/bin/sh -c ${cmd}" did not complete successfully: exit code: ${r.code || 1}\n${r.err}`); }
          secs = r.secs || 0.4;
          break;
        }
      }
      const key = OD.hash(cacheKeyBase[cacheKeyBase.length - 1] + "|" + i.raw + digest + arch);
      cacheKeyBase.push(key); st.key = key;
      const cached = !noCache && s.docker.cache.includes(key);
      if (["COPY", "RUN", "ADD", "WORKDIR"].includes(i.ins)) {
        L(`#${n++} ${label}${cached ? "\n#" + (n - 1) + " CACHED" : ""}`);
        if (!cached) { total += secs; s.docker.cache.push(key); }
      }
    }
    if (s.docker.cache.length > 400) s.docker.cache.splice(0, s.docker.cache.length - 400);
    let fin = st;
    if (target) { fin = stages.find((x) => x.name === target); if (!fin) return { ok: false, log: [...log, `ERROR: failed to solve: target stage "${target}" could not be found`] }; }
    const size = fin.base.size + Object.values(fin.fs).reduce((a, e) => a + entrySize(e), 0);
    const version = OD.MEMOS_VERSION;
    const image = {
      id: OD.sha(JSON.stringify(fin) + arch + (fin.key || "")).slice(0, 12), size: Math.round(size * 10) / 10, arch, stages: stages.length, base: fin.base.ref, baseKind: fin.base.kind,
      os: fin.base.os, vulns: fin.base.vulns, eol: fin.base.eol, shell: fin.base.shell, user: fin.user, users: fin.users, workdir: fin.workdir, env: fin.env, cmd: fin.cmd, entrypoint: fin.entrypoint,
      expose: fin.expose, fs: fin.fs, version, healthcheck: fin.healthcheck, created: ++s.docker.n,
      buildTools: Object.values(fin.fs).some((e) => e.kind === "pnm" || (e.kind === "cache" && e.mb > 100)),
    };
    L(`#${n++} exporting to image`);
    L(`#${n - 1} writing image sha256:${image.id}${OD.sha(image.id).slice(0, 20)}… done`);
    for (const t of tags) L(`#${n - 1} naming to docker.io/library/${t} done`);
    log.unshift(`[+] Building ${(total + 1.2).toFixed(1)}s (${step + 3}/${step + 3}) FINISHED`);
    log.splice(1, 1);
    return { ok: true, log, image };
  };

  // Simulate one RUN line inside a stage. Mutates st.fs/users/tools.
  const APK = { git: 12, "ca-certificates": 0.7, tzdata: 3.8, nodejs: 70, npm: 31.5, curl: 1.9, bash: 1.6, gcc: 98, "build-base": 210, make: 0.3 };
  const GO_PATH = "/go/pkg/mod", GO_CACHE = "/root/.cache/go-build";
  function runStep(st, cmd, arch) {
    const parts = cmd.split(/\s*(?:&&|;)\s*/).map((x) => x.trim()).filter(Boolean);
    let secs = 0;
    let wd = st.workdir;
    st.tools = st.tools || {};
    const T = st.tools;
    const has = (p) => !!st.fs[p];
    const hasDir = (p) => has(p) || Object.keys(st.fs).some((k) => k.startsWith(p + "/"));
    const isRoot = st.user === "root" || st.user === "0";
    const P = (p) => (p.startsWith("/") ? p : `${wd}/${p}`).replace(/\/\.(?=\/|$)/g, "").replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
    const norm = (p) => { const out = []; for (const seg of P(p).split("/")) { if (!seg || seg === ".") continue; if (seg === "..") out.pop(); else out.push(seg); } return "/" + out.join("/"); };
    const notFound = (prog) => ({ err: `/bin/sh: ${prog}: not found`, code: 127 });
    for (const raw of parts) {
      let w = raw.split(/\s+/);
      const local = {};
      while (w.length > 1 && /^[A-Za-z_]\w*=/.test(w[0])) { const [k, ...v] = w.shift().split("="); local[k] = v.join("="); }
      const prog = w[0];
      if (prog === "cd") { const d = norm(w[1] || "/root"); if (!hasDir(d)) return { err: `/bin/sh: cd: line 0: can't cd to ${w[1]}: No such file or directory`, code: 2 }; wd = d; continue; }
      if (prog === "apt-get" && st.base.kind === "alpine") return { err: "/bin/sh: apt-get: not found\n(alpine images use apk: apk add --no-cache PACKAGE)", code: 127 };
      if (prog === "apk" && st.base.kind !== "alpine") return { err: "/bin/sh: 1: apk: not found\n(debian images use apt-get)", code: 127 };
      if (prog === "apk" && w[1] === "add") {
        if (!isRoot) return { err: "ERROR: Unable to lock database: Permission denied\nERROR: Failed to open apk database: Permission denied" };
        for (const p of w.slice(2).filter((x) => !x.startsWith("-"))) {
          const name = p.split("=")[0];
          if (!(name in APK)) return { err: `ERROR: unable to select packages:\n  ${name} (no such package):\n    required by: world[${name}]` };
          st.fs[`/lib/apk/${name}`] = { kind: "pkg", mb: APK[name] };
          if (name === "nodejs") T.node = true; if (name === "npm") T.npm = true; if (name === "git") T.git = true; if (/gcc|build-base/.test(name)) T.gcc = true;
        }
        if (!w.includes("--no-cache")) st.fs["/var/cache/apk"] = { kind: "cache", mb: 2.3 };
        secs += 4; continue;
      }
      if (/^(apt-get)$/.test(prog)) { secs += 6; continue; }
      if (prog === "npm" && /^(install|i)$/.test(w[1] || "") && (w.includes("--global") || w.includes("-g"))) {
        if (!T.npm) return notFound("npm");
        for (const p of w.slice(2).filter((x) => !x.startsWith("-"))) { const name = p.replace(/@[^@/]*$/, ""); st.fs[`/usr/local/lib/node_modules/${name}`] = { kind: "pkg", mb: name === "pnpm" ? 17 : 5 }; if (name === "pnpm") T.pnpm = true; }
        secs += 3; continue;
      }
      if (prog === "corepack" && w[1] === "enable") { if (!T.node) return notFound("corepack"); T.pnpm = true; continue; }
      if (prog === "pnpm" || prog === "npm" || prog === "npx" || prog === "node" || prog === "yarn") {
        if (prog === "pnpm" ? !T.pnpm : prog === "node" ? !T.node : !T.npm) return notFound(prog);
        const sub = w[1] === "run" ? w[2] : w[1];
        if (/^(install|i|ci)$/.test(sub || "")) {
          if (!has(`${wd}/package.json`)) return { err: ` ERR_PNPM_NO_PKG_MANIFEST  No package.json found in ${wd}\n(copy app/web/package.json into the image BEFORE installing)` };
          if (w.includes("--frozen-lockfile") && !has(`${wd}/pnpm-lock.yaml`)) return { err: ` ERR_PNPM_NO_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is absent\n\nNote that in CI environments this setting is true by default. If you still need to run install in such cases, use "pnpm install --no-frozen-lockfile"` };
          st.fs[`${wd}/node_modules`] = { kind: "pnm", mb: 948, arch: "linux-" + arch, owner: st.user };
          secs += 41; continue;
        }
        if (/^(release|build)$/.test(sub || "")) {
          if (!has(`${wd}/package.json`)) return { err: ` ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND  No package.json (or package.yaml, or package.json5) was found in "${wd}".` };
          let script = ""; try { script = JSON.parse(st.fs[`${wd}/package.json`].c).scripts[sub] || ""; } catch { /* unreadable */ }
          if (!script) return { err: ` ERR_PNPM_NO_SCRIPT  Missing script: ${sub}` };
          if (!has(`${wd}/node_modules`)) return { err: `\n> memos@ ${sub} ${wd}\n> ${script}\n\nsh: 1: vite: not found\n ELIFECYCLE  Command failed.\n(install dependencies first: pnpm install --frozen-lockfile)`, code: 1 };
          if (!has(`${wd}/index.html`)) return { err: `\n> memos@ ${sub} ${wd}\n> ${script}\n\nvite v7.2.6 building for ${sub === "release" ? "release" : "production"}...\nerror during build:\nCould not resolve entry module "index.html".\n(copy the frontend source in first: COPY app/web/ ./)` };
          const m = /--outDir[= ](\S+)/.exec(script);
          const out = norm(m ? m[1] : "dist");
          for (const k of Object.keys(st.fs)) if (k === out || k.startsWith(out + "/")) delete st.fs[k];
          st.fs[`${out}/index.html`] = { kind: "dist", mb: 24, owner: st.user };
          secs += 38; continue;
        }
        continue;
      }
      if (prog === "go") {
        if (!T.go) return notFound("go");
        const need = (st.base.goVersion || "0").split(".").map(Number);
        const gm = st.fs[`${wd}/go.mod`];
        if (/^(mod|build|run|test|vet)$/.test(w[1] || "")) {
          if (!gm) return { err: "go: go.mod file not found in current directory or any parent directory; see 'go help modules'", code: 1 };
          const dir = /^go\s+(\d+)\.(\d+)/m.exec(gm.c || ""); if (dir && (need[0] < Number(dir[1]) || (need[0] === Number(dir[1]) && need[1] < Number(dir[2])))) return { err: `go: go.mod requires go >= ${dir[1]}.${dir[2]} (running go ${st.base.goVersion}; GOTOOLCHAIN=local)\n(pick a golang base image that is at least as new as the "go" line in go.mod)`, code: 1 };
        }
        if (w[1] === "mod" && w[2] === "download") { if (!has(`${wd}/go.sum`)) return { err: "go: updates to go.sum needed, disabled by -mod=readonly", code: 1 }; st.fs[GO_PATH] = { kind: "cache", mb: 612 }; secs += 29; continue; }
        if (w[1] === "build") {
          if (!has(`${wd}/go.sum`)) return { err: "cmd/memos/main.go:12:2: missing go.sum entry for module providing package github.com/spf13/cobra (imported by github.com/usememos/memos/cmd/memos); to add:\n\tgo get github.com/usememos/memos/cmd/memos", code: 1 };
          const oi = w.indexOf("-o"); const pkg = w.slice(1).filter((x, i) => !x.startsWith("-") && w[i] !== "-o" && w[i] !== "-tags" && w[i] !== "-ldflags").pop() || ".";
          const pdir = norm(pkg);
          if (!has(`${pdir}/main.go`)) return { err: `stat ${pdir}: directory not found`, code: 1 };
          if (!Object.keys(st.fs).some((k) => k.startsWith(`${wd}/server/router/frontend/dist/`))) return { err: "server/router/frontend/frontend.go:17:12: pattern dist/*: no matching files found\n(the Go binary embeds the built frontend: run pnpm release first, or COPY --from=frontend the dist folder into server/router/frontend/dist)", code: 1 };
          const goarch = local.GOARCH || st.env.GOARCH || arch;
          const outPath = oi > 0 ? norm(w[oi + 1]) : `${wd}/${pdir.split("/").pop()}`;
          if (!st.fs[GO_PATH]) st.fs[GO_PATH] = { kind: "cache", mb: 612 };
          st.fs[GO_CACHE] = { kind: "cache", mb: 713.5 };
          st.fs[outPath] = { kind: "gobin", arch: goarch, frontend: true, mb: 63.5, owner: st.user, stripped: /-s -w/.test(raw) || /-ldflags="?-s -w/.test(cmd) };
          secs += 96; continue;
        }
        continue;
      }
      if (/^(adduser|useradd|addgroup|groupadd)$/.test(prog)) {
        const alpine = st.base.kind === "alpine";
        if (alpine && /^(useradd|groupadd)$/.test(prog)) return { err: `/bin/sh: ${prog}: not found\n(alpine uses busybox: addgroup -S / adduser -S)`, code: 127 };
        if (!isRoot) return { err: `${prog}: permission denied (are you root?)` };
        const vf = new Set(["-u", "--uid", "-g", "--gid", "-G", "--ingroup", "-s", "--shell", "-h", "--home", "-d", "--home-dir", "-K", "-c", "--gecos"]);
        let name = null, uid = null, grp = null;
        for (let k = 1; k < w.length; k++) { if (vf.has(w[k])) { if (w[k] === "-u" || w[k] === "--uid" || ((prog === "addgroup" || prog === "groupadd") && (w[k] === "-g" || w[k] === "--gid"))) uid = Number(w[k + 1]); if (w[k] === "-G" || w[k] === "--ingroup") grp = w[k + 1]; k++; continue; } if (w[k].startsWith("-")) continue; name = w[k]; }
        if (!name) continue;
        if (grp && !(grp in st.groups)) return { err: `adduser: unknown group ${grp}` };
        const pool = /group/.test(prog) ? st.groups : st.users;
        if (name in pool) return { err: `${prog}: ${/group/.test(prog) ? "group" : "user"} '${name}' in use` };
        pool[name] = uid || 100 + Object.keys(pool).length;
        continue;
      }
      if (prog === "mkdir") { for (const d of w.slice(1).filter((x) => !x.startsWith("-"))) { const pth = norm(d); if (!w.includes("-p") && !hasDir(pth.slice(0, pth.lastIndexOf("/")) || "/") && pth.split("/").length > 2 && !["/var", "/usr", "/opt", "/etc", "/tmp", "/home"].includes(pth.slice(0, pth.lastIndexOf("/")))) return { err: `mkdir: can't create directory '${d}': No such file or directory` }; st.fs[pth] = { kind: "dir", owner: st.user }; } continue; }
      if (prog === "chown") {
        if (!isRoot) return { err: `chown: ${w[w.length - 1]}: Operation not permitted` };
        const args = w.slice(1).filter((x) => !x.startsWith("-")); const [who, grp] = (args[0] || "").split(":");
        if (!(who in st.users) && !/^\d+$/.test(who)) return { err: `chown: unknown user ${who}` };
        if (grp && !(grp in st.groups) && !/^\d+$/.test(grp)) return { err: `chown: unknown group ${grp}` };
        for (const t of args.slice(1)) { const pth = norm(t); let any = false; for (const k of Object.keys(st.fs)) if (k === pth || (w.includes("-R") && k.startsWith(pth + "/"))) { st.fs[k].owner = who; any = true; } if (!any && !t.includes("*")) return { err: `chown: ${t}: No such file or directory` }; }
        continue;
      }
      if (prog === "chmod") continue;
      if (prog === "rm") { for (const t of w.slice(1).filter((x) => !x.startsWith("-"))) { const pth = norm(t); for (const k of Object.keys(st.fs)) if (k === pth || k.startsWith(pth + "/")) delete st.fs[k]; } continue; }
      // anything else: assume it works
    }
    return { secs };
  }

  // ------------------------------------------------------------------ booting a container (shared with ECS and Kubernetes)
  // The memos server: finds its binary on PATH, checks the CPU architecture, reads MEMOS_PORT / MEMOS_DATA
  // (viper: MEMOS_ prefix + AutomaticEnv), checks the data folder is writable, then listens.
  // o: { env, mounts:[{target, store, owner, writable}], user, strictArch, nodeArch, runAsNonRoot, fsGroup, readOnlyRoot, cmd }
  OD.MEMOS_VERSION = "0.26.0";
  OD.boot = (s, img, o = {}) => {
    const env = { ...img.env, ...(o.env || {}) };
    const user = String(o.user != null ? o.user : img.user || "root").split(":")[0];
    const uid = /^\d+$/.test(user) ? Number(user) : img.users[user];
    const R = { ok: false, logs: [], exit: 1, user, uid };
    if (uid === undefined) { R.createErr = `unable to find user ${user}: no matching entries in passwd file`; R.reason = "user"; return R; }
    if (o.runAsNonRoot) {
      if (o.user == null && !/^\d+$/.test(String(img.user || "root").split(":")[0])) { R.createErr = `container has runAsNonRoot and image has non-numeric user (${img.user || "root"}), cannot verify user is non-root`; R.reason = "nonroot-nonnumeric"; return R; }
      if (uid === 0) { R.createErr = "container has runAsNonRoot and image will run as root"; R.reason = "nonroot-root"; return R; }
    }
    const words = o.cmd || [...(img.entrypoint || []), ...(img.cmd || [])];
    if (!words.length) { R.exit = 0; R.reason = "no-cmd"; return R; }
    let prog = words[0], args = words.slice(1);
    if ((prog === "/bin/sh" || prog === "sh") && args[0] === "-c") { const ws = String(args[1] || "").split(/\s+/).filter(Boolean); prog = ws[0] || ""; args = ws.slice(1); }
    const wd = img.workdir || "/";
    const PATH = String(env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin").split(":");
    const path = prog.startsWith("/") ? prog : prog.includes("/") ? FS.norm(s, prog, wd) : PATH.map((d) => `${d}/${prog}`).find((p) => img.fs[p]);
    const bin = path && img.fs[path];
    if (!bin) { R.createErr = `failed to create task for container: OCI runtime create failed: runc create failed: unable to start container process: error during container init: exec: "${prog}": ${prog.includes("/") ? "stat " + prog + ": no such file or directory" : "executable file not found in $PATH"}: unknown`; R.reason = "no-bin"; return R; }
    if (bin.kind !== "gobin") { R.exit = 0; R.reason = "not-memos"; R.logs.push(""); return R; }
    const binArch = bin.arch === "multi" ? o.nodeArch || img.arch : bin.arch;
    if ((o.strictArch && binArch !== o.nodeArch) || binArch !== (img.arch === "multi" ? binArch : img.arch)) { R.logs.push(`exec ${path}: exec format error`); R.exit = 255; R.reason = "arch"; return R; }
    // flags beat env vars beat defaults (viper)
    const flag = (n) => { const i = args.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`)); return i < 0 ? undefined : args[i].includes("=") ? args[i].split("=").slice(1).join("=") : args[i + 1]; };
    const rawPort = flag("port") ?? env.MEMOS_PORT;
    let port = 8081;
    if (rawPort !== undefined) port = /^\s*\d+\s*$/.test(rawPort) ? Number(rawPort) : 0;
    R.portRaw = rawPort;
    if (port === 0) port = 30000 + (parseInt(OD.hash(String(rawPort) + (o.podName || "")).slice(0, 4), 16) % 30000);
    // the data folder
    const mounts = o.mounts || [];
    const mountFor = (d) => mounts.filter((m) => d === m.target || d.startsWith(m.target + "/")).sort((a, b) => b.target.length - a.target.length)[0];
    const own = (e) => e && (String(e.owner) === user || String(e.owner) === String(uid) || (typeof e.owner === "string" && img.users[e.owner] === uid));
    const writable = (d) => {
      if (uid === 0 && !o.readOnlyRoot) return true;
      const m = mountFor(d);
      if (m) return m.writable || uid === 0 || own(m) || (o.fsGroup != null && m.kind === "pvc");
      if (o.readOnlyRoot) return false;
      return own(img.fs[d]);
    };
    const exists = (d) => !!img.fs[d] || !!mountFor(d) || Object.keys(img.fs).some((k) => k.startsWith(d + "/"));
    let data = flag("data") ?? env.MEMOS_DATA ?? "";
    const ts = "2026/12/01 09:20:11";
    if (!data) {
      if (exists("/var/opt/memos")) { if (writable("/var/opt/memos")) data = "/var/opt/memos"; else { R.logs.push(`${ts} WARN /var/opt/memos is not writable, using current directory`); data = wd; } }
      else data = wd;
    }
    data = data === "." ? wd : FS.norm(s, data, wd);
    if (!exists(data) && !writable(FS.parent(data))) { R.logs.push(`${ts} ERROR failed to create data directory data=${data} error="mkdir ${data}: permission denied"`, `${ts} ERROR failed to validate profile error="mkdir ${data}: permission denied"`); R.exit = 0; R.reason = "data-perm"; R.data = data; return R; }
    if (exists(data) && !writable(data)) { R.logs.push(`${ts} ERROR failed to migrate error="failed to apply migration: unable to open database file: out of memory (14)"`, `(memos runs as ${user}${uid !== undefined ? " (uid " + uid + ")" : ""}, but ${data} is owned by ${(img.fs[data] || {}).owner ?? "root"})`); R.exit = 0; R.reason = "data-perm"; R.data = data; return R; }
    const m = mountFor(data);
    R.ok = true; R.exit = null; R.port = port; R.memos = true; R.frontend = bin.frontend !== false; R.version = OD.MEMOS_VERSION; R.data = data;
    R.store = m ? m.store : null; R.mount = m ? m.target : null; R.css = true; R.public = true;
    R.logs.push(`Memos ${OD.MEMOS_VERSION} started successfully!`, `Data directory: ${data}`, "Database driver: sqlite", `Server running on port ${port}`, `Access your memos at: http://localhost:${port}`);
    return R;
  };
  // Images that live in a registry (ECR, or the public neosmemo/memos image the EKS project deploys).
  const PUBLIC = {
    "neosmemo/memos:stable": () => ({ id: "5e0f6c7d2a91", size: 106, arch: "multi", base: "neosmemo/memos:stable", baseKind: "alpine", os: "alpine 3.22.2", vulns: { CRITICAL: 0, HIGH: 2, MEDIUM: 7 }, shell: true, user: "root", users: { root: 0 }, workdir: "/usr/local/memos", env: { MEMOS_MODE: "prod", MEMOS_PORT: "5230" }, entrypoint: ["/usr/local/memos/memos"], cmd: null, expose: [5230], fs: { "/usr/local/memos/memos": { kind: "gobin", arch: "multi", frontend: true, mb: 98, owner: "root" }, "/var/opt/memos": { kind: "dir", owner: "root" } }, version: OD.MEMOS_VERSION, created: 0, tags: [] }),
    "aquasec/trivy:latest": () => ({ id: "a7c1e3f09b24", size: 182, arch: "multi", base: "aquasec/trivy:latest", os: "alpine 3.22.2", vulns: {}, shell: true, user: "root", users: { root: 0 }, workdir: "/", env: {}, entrypoint: ["trivy"], cmd: null, expose: [], fs: { "/usr/local/bin/trivy": { kind: "tool", owner: "root" } }, version: "0.67.2", created: 0, tags: [] }),
  };
  OD.publicImage = (ref) => { const r = String(ref).replace(/^docker\.io\//, "").replace(/^library\//, ""); const k = r.includes(":") ? r : r + ":latest"; const f = PUBLIC[k]; return f ? f() : null; };
  OD.imageFromRegistry = (s, ref) => {
    const m = /^(\d{12})\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com\/([^:@]+)(?::([^@]+))?/.exec(String(ref));
    if (m) { const repo = s.aws.ecr[m[3]]; const img = repo && repo.images[m[4] || "latest"]; return img ? OD.clone(img) : null; }
    return OD.publicImage(ref);
  };
  // Boot an image the way ECS does (amd64 Fargate unless told otherwise). Returns { port, crash, logs, frontend }.
  OD.imageBoot = (s, img, env, o = {}) => {
    const b = OD.boot(s, img, { env, nodeArch: o.arch || "amd64", strictArch: !!o.arch, ...o });
    if (b.createErr) return { crash: b.createErr, logs: [], port: 0, reason: b.reason };
    if (!b.ok) return { crash: b.logs.join("\n") || "exited", logs: b.logs, port: 0, reason: b.reason, exit: b.exit };
    return { crash: null, logs: b.logs, port: b.port, frontend: b.frontend, boot: b };
  };


  // ------------------------------------------------------------------ images / containers
  const D = (s) => s.docker;
  const parseRef = (ref) => { const at = ref.lastIndexOf(":"), slash = ref.lastIndexOf("/"); return at > slash ? { repo: ref.slice(0, at), tag: ref.slice(at + 1) } : { repo: ref, tag: "latest" }; };
  OD.parseRef = parseRef;
  OD.findImage = (s, ref) => {
    if (!ref) return null;
    const r = parseRef(ref);
    return D(s).images.find((i) => i.tags.includes(`${r.repo}:${r.tag}`)) || D(s).images.find((i) => ref.length >= 4 && i.id.startsWith(ref));
  };
  const addImage = (s, img, tags) => {
    for (const t of tags) for (const i of D(s).images) i.tags = i.tags.filter((x) => x !== t);
    const same = D(s).images.find((i) => i.id === img.id);
    if (same) { same.tags = [...new Set([...same.tags, ...tags])]; same.created = img.created; return same; }
    img.tags = tags.slice(); D(s).images.push(img);
    D(s).images = D(s).images.filter((i) => i.tags.length || D(s).containers.some((c) => c.imageId === i.id));
    return img;
  };
  OD.addImage = addImage;
  const cid = (s, name) => OD.sha(name + (D(s).n++)).slice(0, 12);
  const findCtr = (s, ref) => D(s).containers.find((c) => c.name === ref || (ref && ref.length >= 3 && c.id.startsWith(ref)));
  OD.dockerPortOwner = (s, port) => { const c = D(s).containers.find((x) => x.status === "running" && x.ports.some((p) => p.host === port)); return c && c.name; };

  function startCtr(s, c) {
    const img = D(s).images.find((i) => i.id === c.imageId);
    const mounts = c.mounts.map((m) => {
      if (m.type === "bind") return { target: m.target, store: "bind:" + m.source, writable: true };
      const v = D(s).volumes[m.source];
      return { target: m.target, store: "vol:" + m.source, owner: v.owner };
    });
    const b = OD.boot(s, img, { env: c.env, mounts, user: c.user, cmd: c.cmd });
    c.boot = b;
    if (b.createErr) { c.status = "created"; c.exitCode = 127; return `docker: Error response from daemon: ${b.createErr}`; }
    c.logs = (c.logs ? c.logs + "\n" : "") + b.logs.join("\n");
    if (!b.ok) { c.status = "exited"; c.exitCode = b.exit ?? 1; return null; }
    c.status = "running"; c.exitCode = null;
    c.store = b.store || "ctr:" + c.id;
    if (!s.stores[c.store]) s.stores[c.store] = { memos: [] };
    return null;
  }

  C.docker = (s, a, ctx) => {
    let [sub, ...rest] = a;
    if (sub === "image" && rest[0] === "ls") { sub = "images"; rest = rest.slice(1); }
    else if (sub === "image" && rest[0] === "rm") { sub = "rmi"; rest = rest.slice(1); }
    else if (sub === "image" && rest[0] === "build") { sub = "build"; rest = rest.slice(1); }
    else if (sub === "container" && rest[0] === "ls") { sub = "ps"; rest = rest.slice(1); }
    else if (sub === "buildx" && rest[0] === "build") { sub = "build"; rest = rest.slice(1); }
    else if (sub === "compose") return fail("docker compose: this project uses plain docker run in the simulator.");
    const H = DOCKER[sub];
    if (!sub || sub === "--help" || sub === "help") return ok("Usage:  docker COMMAND\n\n  build    Build an image from a Dockerfile\n  run      Create and run a new container from an image\n  ps       List containers (-a for stopped ones too)\n  logs     Fetch the logs of a container\n  stop     Stop running containers\n  rm       Remove containers (-f to force)\n  images   List images\n  rmi      Remove images\n  volume   Manage volumes (ls, create, rm, inspect)\n  tag      Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE\n  push     Upload an image to a registry\n  pull     Download an image from a registry\n  login    Log in to a registry\n  inspect  Return low-level information on Docker objects\n  exec     Execute a command in a running container");
    if (!H) return fail(`docker: unknown command: docker ${sub}\n\nRun 'docker --help' for more information`);
    return H(s, rest, ctx);
  };

  const DOCKER = {
    build(s, a) {
      const { flags, pos } = OD.parseArgs(a, ["t", "tag", "f", "file", "platform", "target", "build-arg", "progress"]);
      if (!pos.length) return fail('ERROR: "docker buildx build" requires exactly 1 argument.\nSee \'docker buildx build --help\'.\n\nUsage:  docker buildx build [OPTIONS] PATH | URL | -\n\n💡 Don\'t forget the dot at the end: docker build -t memos:dev .');
      const dir = FS.norm(s, pos[0]);
      if (!FS.isDir(s, dir)) return fail(`ERROR: unable to prepare context: path "${pos[0]}" not found`);
      const tags = OD.list(flags.t || flags.tag).map((t) => (t.includes(":") && t.lastIndexOf(":") > t.lastIndexOf("/") ? t : t + ":latest"));
      for (const t of tags) if (/[A-Z]/.test(parseRef(t).repo)) return fail(`ERROR: invalid tag "${t}": repository name must be lowercase`);
      const r = OD.dockerBuild(s, { dir, file: flags.f || flags.file, tags, platform: flags.platform, target: flags.target, noCache: flags["no-cache"] });
      if (!r.ok) return fail(r.log.join("\n"));
      const img = addImage(s, r.image, tags);
      OD.note(s, "docker-build");
      return ok(r.log.join("\n") + (tags.length ? "" : `\n\n💡 No -t tag given, so the image only has an ID (${img.id}). Use -t name:tag next time.`));
    },
    run(s, a) {
      const { flags, pos } = OD.parseArgs(a, ["name", "p", "publish", "e", "env", "env-file", "v", "volume", "u", "user", "restart", "platform", "w", "network", "entrypoint", "mount"]);
      const ref = pos[0]; if (!ref) return fail('docker: \'docker run\' requires at least 1 argument.\n\nUsage:  docker run [OPTIONS] IMAGE [COMMAND] [ARG...]');
      // one-off helper containers: fix the owner of a volume (docker run --rm -u root -v VOL:/data IMAGE chown -R 1001:1001 /data)
      if (pos[1] === "chown") {
        const vols = OD.list(flags.v || flags.volume).map((v) => v.split(":"));
        const tgt = pos[pos.length - 1]; const who = (pos.slice(2).find((x) => !x.startsWith("-")) || "").split(":")[0];
        const m = vols.find(([, t]) => t === tgt || tgt.startsWith(t + "/"));
        if (!m) return fail(`chown: cannot access '${tgt}': No such file or directory`);
        const u = flags.u || flags.user; const asRoot = u === "root" || u === "0" || /^(alpine|busybox|ubuntu|debian)/.test(ref) || ((OD.findImage(s, ref) || {}).user || "root") === "root";
        if (!asRoot) return fail(`chown: changing ownership of '${tgt}': Operation not permitted\n\n💡 Run the helper as root: docker run --rm -u root -v ${m[0]}:${m[1]} ${ref} chown -R ${who} ${tgt}`);
        if (!D(s).volumes[m[0]]) D(s).volumes[m[0]] = { owner: "root", created: D(s).n };
        D(s).volumes[m[0]].owner = /^\d+$/.test(who) ? Number(who) : who;
        return ok(flags.rm ? "" : OD.sha(m[0]).slice(0, 64));
      }
      let img = OD.findImage(s, ref.includes(":") || ref.length < 4 ? ref : ref + ":latest") || OD.findImage(s, ref);
      let pulled = "";
      if (!img && OD.publicImage(ref)) { const pr = DOCKER.pull(s, [ref]); if (pr.code) return pr; pulled = `Unable to find image '${ref}' locally\n` + pr.out + "\n"; img = OD.findImage(s, ref); }
      if (!img && ref.startsWith(OD.ECR + "/")) { const pr = DOCKER.pull(s, [ref]); if (pr.code) return pr; pulled = pr.out + "\n"; img = OD.findImage(s, ref); }
      if (!img) return fail(`Unable to find image '${ref.includes(":") ? ref : ref + ":latest"}' locally\ndocker: Error response from daemon: pull access denied for ${parseRef(ref).repo}, repository does not exist or may require 'docker login'.\n\n💡 Did you build it with that exact name? Check: docker images`, 125);
      if ((img.tags || []).some((x) => /^aquasec\/trivy:/.test(x)) || /^aquasec\/trivy(:|$)/.test(ref)) { const res = C.trivy(s, a.slice(a.indexOf(ref) + 1)); return { out: pulled + res.out, code: res.code }; }
      const name = flags.name || `${["eager", "brave", "quirky", "sleepy"][D(s).n % 4]}_${["turing", "hopper", "lovelace", "torvalds"][D(s).n % 4]}`;
      const clash = findCtr(s, name); if (clash && flags.name) return fail(`docker: Error response from daemon: Conflict. The container name "/${name}" is already in use by container "${clash.id}". You have to remove (or rename) that container to be able to reuse that name.\n\n💡 docker rm -f ${name}`, 125);
      const ports = [];
      for (const p of OD.list(flags.p || flags.publish)) {
        const m = /^(?:[\d.]+:)?(\d+):(\d+)(?:\/tcp)?$/.exec(p) || /^(\d+)$/.exec(p);
        if (!m) return fail(`docker: invalid port format: ${p}. Use HOST:CONTAINER, e.g. -p 8081:8081`, 125);
        ports.push({ host: Number(m[1]), container: Number(m[2] || m[1]) });
      }
      const env = {};
      for (const e of OD.list(flags.e || flags.env)) { const [k, ...v] = e.split("="); env[k] = v.length ? v.join("=") : s.env[k] || ""; }
      if (flags["env-file"]) { const c = FS.read(s, FS.norm(s, flags["env-file"])); if (c === null) return fail(`docker: open ${flags["env-file"]}: no such file or directory.`, 125); for (const l of c.split("\n")) { const m = /^\s*([A-Za-z_]\w*)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; } }
      const mounts = [];
      for (const v of OD.list(flags.v || flags.volume)) {
        const [src, target] = v.split(":");
        if (!target || !target.startsWith("/")) return fail(`docker: Error response from daemon: invalid volume specification: '${v}'. Use NAME:/path/in/container, e.g. -v memos-data:/var/opt/memos`, 125);
        if (src.startsWith("/") || src.startsWith(".") || src.startsWith("~")) mounts.push({ type: "bind", source: FS.norm(s, src), target });
        else {
          if (!D(s).volumes[src]) { const e = img.fs[target]; D(s).volumes[src] = { owner: e ? e.owner : "root", created: D(s).n }; }
          mounts.push({ type: "volume", source: src, target });
        }
      }
      for (const p of ports) {
        const owner = OD.dockerPortOwner(s, p.host);
        if (owner || (s.local.server && s.local.server.port === p.host)) return fail(`docker: Error response from daemon: driver failed programming external connectivity on endpoint ${name} (${OD.sha(name).slice(0, 64)}): Bind for 0.0.0.0:${p.host} failed: port is already allocated.\n\n💡 ${owner ? `Container '${owner}' already uses port ${p.host}. Remove it, or publish a different laptop port (e.g. -p ${p.host + 1}:${p.container}).` : `Something on your laptop (npm start, job %1) already uses port ${p.host}. Stop it with kill %1, or publish a different laptop port (e.g. -p ${p.host + 1}:${p.container}).`}`, 125);
      }
      if (clash && !flags.name) clash.name += "_old";
      const c = { id: cid(s, name), name, image: ref, imageId: img.id, status: "created", ports, env, mounts, user: flags.u || flags.user || null, cmd: pos.length > 1 ? pos.slice(1) : null, created: D(s).n, rm: !!flags.rm, logs: "", detached: !!flags.d };
      D(s).containers.push(c);
      const e = startCtr(s, c);
      if (e) { D(s).containers = D(s).containers.filter((x) => x !== c); return fail(e, 127); }
      OD.note(s, "docker-run");
      const warn = img.arch !== s.arch && img.arch !== "multi" ? `WARNING: The requested image's platform (linux/${img.arch}) does not match the detected host platform (linux/${s.arch}/v8) and no specific platform was requested\n` : "";
      if (c.status !== "running") {
        const out = `${pulled}${warn}${c.detached ? c.id + OD.sha(c.id).slice(0, 52) + "\n" : ""}${c.detached ? "" : c.logs}`;
        if (c.rm) D(s).containers = D(s).containers.filter((x) => x !== c);
        return { out: out + `${c.detached ? "" : "\n"}\n💡 The container exited straight away (exit code ${c.exitCode}). ${c.detached ? `See why: docker logs ${name}` : ""}`.trimEnd(), code: c.detached ? 0 : c.exitCode || 1 };
      }
      if (!c.detached) return ok(`${pulled}${warn}${c.logs}\n\n(Simulator: the container keeps running in the background, as if you'd used -d. Use docker ps / docker logs ${name}.)`);
      return ok(`${pulled}${warn}${c.id}${OD.sha(c.id).slice(0, 52)}`);
    },
    ps(s, a) {
      const { flags } = OD.parseArgs(a, ["format", "filter"]);
      const rows = [["CONTAINER ID", "IMAGE", "COMMAND", "CREATED", "STATUS", "PORTS", "NAMES"]];
      for (const c of D(s).containers.filter((x) => flags.a || flags.all || x.status === "running")) {
        const img = D(s).images.find((i) => i.id === c.imageId);
        const cmd = c.cmd ? c.cmd.join(" ") : img ? OD.cmdString([...(img.entrypoint || []), ...(img.cmd || [])]) : "";
        rows.push([c.id, c.image, `"${(cmd || "node").slice(0, 18)}${cmd.length > 18 ? "…" : ""}"`, `${Math.max(1, D(s).n - c.created)} minutes ago`, c.status === "running" ? `Up ${Math.max(1, D(s).n - c.created)} minutes` : c.status === "created" ? "Created" : `Exited (${c.exitCode}) ${Math.max(1, D(s).n - c.created)} minutes ago`, c.status === "running" ? c.ports.map((p) => `0.0.0.0:${p.host}->${p.container}/tcp`).join(", ") : "", c.name]);
      }
      return ok(OD.table(rows));
    },
    logs(s, a) {
      const { pos } = OD.parseArgs(a, ["tail", "n", "since"]);
      const c = findCtr(s, pos[0]); if (!c) return fail(`Error response from daemon: No such container: ${pos[0] || ""}`);
      OD.note(s, "docker-logs");
      return ok(c.logs || "(no output yet)");
    },
    stop(s, a) { const out = []; for (const n of a.filter((x) => !x.startsWith("-"))) { const c = findCtr(s, n); if (!c) return fail(`Error response from daemon: No such container: ${n}`); if (c.status === "running") { c.status = "exited"; c.exitCode = 0; } out.push(n); if (c.rm) D(s).containers = D(s).containers.filter((x) => x !== c); } return ok(out.join("\n")); },
    kill(s, a) { return DOCKER.stop(s, a); },
    start(s, a) { const out = []; for (const n of a.filter((x) => !x.startsWith("-"))) { const c = findCtr(s, n); if (!c) return fail(`Error response from daemon: No such container: ${n}`); if (c.status !== "running") { const e = startCtr(s, c); if (e) return fail(e); } out.push(n); } return ok(out.join("\n")); },
    restart(s, a) { DOCKER.stop(s, a); return DOCKER.start(s, a); },
    rm(s, a) {
      const { flags, pos } = OD.parseArgs(a); const out = [];
      for (const n of pos) {
        const c = findCtr(s, n); if (!c) return fail(`Error response from daemon: No such container: ${n}`);
        if (c.status === "running" && !flags.f && !flags.force) return fail(`Error response from daemon: cannot remove container "/${c.name}": container is running: stop the container before removing or force remove\n\n💡 docker rm -f ${c.name}`);
        D(s).containers = D(s).containers.filter((x) => x !== c);
        if (c.store && c.store.startsWith("ctr:")) delete s.stores[c.store];
        out.push(n);
      }
      return ok(out.join("\n"));
    },
    images(s) {
      const rows = [["REPOSITORY", "TAG", "IMAGE ID", "CREATED", "SIZE"]];
      for (const i of D(s).images.slice().sort((x, y) => y.created - x.created)) for (const t of i.tags.length ? i.tags : ["<none>:<none>"]) { const r = parseRef(t); rows.push([r.repo, r.tag, i.id, `${Math.max(1, D(s).n - i.created)} minutes ago`, OD.human(i.size)]); }
      return ok(OD.table(rows));
    },
    rmi(s, a) {
      const out = [];
      for (const ref of a.filter((x) => !x.startsWith("-"))) {
        const img = OD.findImage(s, ref); if (!img) return fail(`Error response from daemon: No such image: ${ref}`);
        const r = parseRef(ref), t = `${r.repo}:${r.tag}`;
        if (img.tags.includes(t) && img.tags.length > 1) { img.tags = img.tags.filter((x) => x !== t); out.push(`Untagged: ${t}`); continue; }
        if (D(s).containers.some((c) => c.imageId === img.id) && !a.includes("-f")) return fail(`Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container ${D(s).containers.find((c) => c.imageId === img.id).id} is using its referenced image ${img.id}`);
        D(s).images = D(s).images.filter((x) => x !== img); out.push(`Untagged: ${t}\nDeleted: sha256:${img.id}`);
      }
      return ok(out.join("\n"));
    },
    tag(s, a) {
      const [src, dst] = a; if (!src || !dst) return fail('"docker tag" requires exactly 2 arguments.\n\nUsage:  docker tag SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]');
      const img = OD.findImage(s, src); if (!img) return fail(`Error response from daemon: No such image: ${src}`);
      const t = dst.lastIndexOf(":") > dst.lastIndexOf("/") ? dst : dst + ":latest";
      addImage(s, img, [...img.tags, t].filter((x, i, arr) => arr.indexOf(x) === i));
      return ok();
    },
    login(s, a, ctx) {
      const { flags, pos } = OD.parseArgs(a, ["u", "username", "p", "password"]);
      const reg = pos[0] || "docker.io";
      const pw = flags["password-stdin"] ? String(ctx.stdin || "").trim() : flags.p || flags.password;
      if (!pw) return fail("Error: Cannot perform an interactive login from a non TTY device\n\n💡 aws ecr get-login-password --region " + OD.REGION + " | docker login --username AWS --password-stdin " + OD.ECR);
      if (reg.endsWith(".amazonaws.com")) {
        if (reg !== OD.ECR) return fail(`Error response from daemon: Get "https://${reg}/v2/": dial tcp: lookup ${reg}: no such host`);
        if (!pw.startsWith("eyJ") || (flags.u || flags.username) !== "AWS") return fail(`Error response from daemon: login attempted with username=${flags.u || flags.username || ""} and an invalid password. For ECR the username is AWS and the password comes from: aws ecr get-login-password`);
      }
      s.docker.logins[reg] = true;
      return ok("Login Succeeded");
    },
    logout(s, a) { delete s.docker.logins[a[0] || "docker.io"]; return ok(`Removing login credentials for ${a[0] || "docker.io"}`); },
    push(s, a) {
      const ref = a.find((x) => !x.startsWith("-")); if (!ref) return fail('"docker push" requires exactly 1 argument.');
      const r = parseRef(ref), full = `${r.repo}:${r.tag}`;
      const img = OD.findImage(s, full); if (!img) return fail(`An image does not exist locally with the tag: ${r.repo}\n\n💡 Tag it first: docker tag memos:dev ${full}`);
      const reg = r.repo.includes(".") ? r.repo.split("/")[0] : "docker.io";
      if (reg === "docker.io") return fail(`The push refers to repository [docker.io/library/${r.repo}]\ndenied: requested access to the resource is denied\n\n💡 Our images go to Amazon ECR: ${OD.ECR}/memos`);
      if (reg !== OD.ECR) return fail(`Get "https://${reg}/v2/": dial tcp: lookup ${reg}: no such host`);
      if (!s.docker.logins[reg]) return fail(`The push refers to repository [${r.repo}]\n${OD.suffix(full, 12)}: Preparing\nno basic auth credentials\n\n💡 Log in first: aws ecr get-login-password --region ${OD.REGION} | docker login --username AWS --password-stdin ${OD.ECR}`);
      const name = r.repo.slice(reg.length + 1), repo = s.aws.ecr[name];
      const repoArn = `arn:aws:ecr:${OD.REGION}:${OD.ACCT}:repository/${name}`;
      if (s.host === "runner" && s.env.AWS_ROLE_ARN && !["ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage"].every((act) => OD.awsCanDo(s, s.env.AWS_ROLE_ARN, act, repoArn))) return fail(`The push refers to repository [${r.repo}]\nunknown: unexpected status from POST request to https://${reg}/v2/${name}/blobs/uploads/: 403 Forbidden\ndenied: User: arn:aws:sts::${OD.ACCT}:assumed-role/${s.env.AWS_ROLE_ARN.split("/").pop()}/GitHubActions is not authorized to perform: ecr:InitiateLayerUpload on resource: arn:aws:ecr:${OD.REGION}:${OD.ACCT}:repository/${name}\n\n(The CI role needs ECR push permissions: ecr:BatchCheckLayerAvailability, ecr:InitiateLayerUpload, ecr:UploadLayerPart, ecr:CompleteLayerUpload, ecr:PutImage, plus ecr:GetAuthorizationToken.)`);
      if (!repo) return fail(`The push refers to repository [${r.repo}]\nname unknown: The repository with name '${name}' does not exist in the registry with id '${OD.ACCT}'`);
      if (repo.images[r.tag] && repo.mutability === "IMMUTABLE" && repo.images[r.tag].id !== img.id) return fail(`The push refers to repository [${r.repo}]\ntag invalid: The image tag '${r.tag}' already exists in the '${name}' repository and cannot be overwritten because the tag is immutable.`);
      repo.images[r.tag] = OD.clone({ ...img, tags: undefined, pushedAt: s.docker.n });
      OD.note(s, "docker-push");
      return ok(`The push refers to repository [${r.repo}]\n${["5f70bf18a086", "a1d3c9e0f2b4", "7c2e1d0b9a83"].map((x) => `${x}: Pushed`).join("\n")}\n${r.tag}: digest: sha256:${OD.sha(img.id + r.tag)}${OD.sha(r.tag).slice(0, 24)} size: 2201`);
    },
    pull(s, a) {
      const ref = a.find((x) => !x.startsWith("-")); if (!ref) return fail('"docker pull" requires exactly 1 argument.');
      const r = parseRef(ref);
      if (r.repo.startsWith(OD.ECR + "/")) {
        if (!s.docker.logins[OD.ECR]) return fail(`Error response from daemon: Head "https://${OD.ECR}/v2/${r.repo.split("/")[1]}/manifests/${r.tag}": no basic auth credentials`);
        const repo = s.aws.ecr[r.repo.split("/")[1]], img = repo && repo.images[r.tag];
        if (!img) return fail(`Error response from daemon: manifest for ${ref} not found: manifest unknown: Requested image not found`);
        addImage(s, OD.clone({ ...img, created: ++s.docker.n }), [`${r.repo}:${r.tag}`]);
        return ok(`${r.tag}: Pulling from ${r.repo.split("/")[1]}\nDigest: sha256:${OD.sha(img.id)}\nStatus: Downloaded newer image for ${r.repo}:${r.tag}`);
      }
      const pub = OD.publicImage(ref);
      if (pub) { addImage(s, { ...pub, created: ++s.docker.n }, [`${r.repo.replace(/^docker\.io\//, "")}:${r.tag}`]); return ok(`${r.tag}: Pulling from ${r.repo}\nDigest: sha256:${OD.sha(pub.id)}\nStatus: Downloaded newer image for ${r.repo}:${r.tag}`); }
      if (OD.baseInfo(ref)) return ok(`${r.tag}: Pulling from library/${r.repo}\nStatus: Downloaded newer image for ${ref}`);
      return fail(`Error response from daemon: pull access denied for ${r.repo}, repository does not exist or may require 'docker login'`);
    },
    volume(s, a) {
      const [sub, ...r] = a;
      if (sub === "ls") return ok(OD.table([["DRIVER", "VOLUME NAME"], ...Object.keys(D(s).volumes).map((k) => ["local", k])]));
      if (sub === "create") { const n = r[0] || OD.sha("v" + D(s).n++).slice(0, 64); if (!D(s).volumes[n]) D(s).volumes[n] = { owner: "root", created: D(s).n }; return ok(n); }
      if (sub === "rm") { for (const n of r.filter((x) => !x.startsWith("-"))) { if (!D(s).volumes[n]) return fail(`Error response from daemon: get ${n}: no such volume`); if (D(s).containers.some((c) => c.mounts.some((m) => m.source === n))) return fail(`Error response from daemon: remove ${n}: volume is in use - [${D(s).containers.find((c) => c.mounts.some((m) => m.source === n)).id}]`); delete D(s).volumes[n]; delete s.stores["vol:" + n]; } return ok(r.join("\n")); }
      if (sub === "inspect") { const v = D(s).volumes[r[0]]; if (!v) return fail(`Error response from daemon: get ${r[0]}: no such volume`); return ok(JSON.stringify([{ Driver: "local", Mountpoint: `/var/lib/docker/volumes/${r[0]}/_data`, Name: r[0], Scope: "local" }], null, 4)); }
      if (sub === "prune") { return ok("Total reclaimed space: 0B"); }
      return fail("Usage:  docker volume COMMAND (ls, create, rm, inspect)");
    },
    inspect(s, a) {
      const { flags, pos } = OD.parseArgs(a, ["f", "format"]);
      const c = findCtr(s, pos[0]);
      if (c) { const img = D(s).images.find((i) => i.id === c.imageId); return ok(JSON.stringify([{ Id: c.id, Name: "/" + c.name, State: { Status: c.status, ExitCode: c.exitCode || 0 }, Config: { User: c.user || img.user || "", Env: Object.entries({ ...img.env, ...c.env }).map(([k, v]) => `${k}=${v}`), Image: c.image }, Mounts: c.mounts.map((m) => ({ Type: m.type, Name: m.type === "volume" ? m.source : undefined, Source: m.type === "bind" ? m.source : `/var/lib/docker/volumes/${m.source}/_data`, Destination: m.target })), HostConfig: { PortBindings: Object.fromEntries(c.ports.map((p) => [`${p.container}/tcp`, [{ HostPort: String(p.host) }]])) } }], null, 2)); }
      const img = OD.findImage(s, pos[0]);
      if (img) {
        if (flags.f || flags.format) { const f = String(flags.f || flags.format); if (/User/.test(f)) return ok(img.user === "root" ? "" : img.user); if (/Size/.test(f)) return ok(String(img.size * 1e6)); if (/Architecture/.test(f)) return ok(img.arch); }
        return ok(JSON.stringify([{ Id: "sha256:" + img.id, RepoTags: img.tags, Architecture: img.arch, Os: "linux", Size: img.size * 1e6, Config: { User: img.user === "root" ? "" : img.user, Env: Object.entries(img.env).map(([k, v]) => `${k}=${v}`), Cmd: img.cmd, Entrypoint: img.entrypoint, WorkingDir: img.workdir, ExposedPorts: Object.fromEntries(img.expose.map((p) => [`${p}/tcp`, {}])) } }], null, 2));
      }
      return fail(`Error: No such object: ${pos[0]}`);
    },
    exec(s, a) {
      const { pos } = OD.parseArgs(a, ["u", "w", "e"]);
      const c = findCtr(s, pos[0]); if (!c) return fail(`Error response from daemon: No such container: ${pos[0]}`);
      if (c.status !== "running") return fail(`Error response from daemon: container ${c.id} is not running`);
      const img = D(s).images.find((i) => i.id === c.imageId), cmd = pos.slice(1);
      const user = c.user || img.user || "root";
      if (!img.shell && /^(sh|bash|ls|cat)$/.test(cmd[0])) return fail(`OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd[0]}": executable file not found in $PATH: unknown`);
      if (cmd[0] === "whoami") return ok(user);
      if (cmd[0] === "id") { const u = /^\d+$/.test(user) ? Number(user) : img.users[user]; return ok(`uid=${u}(${user}) gid=${u}(${user}) groups=${u}(${user})`); }
      if (cmd[0] === "ls") { const dir = FS.norm(s, cmd.filter((x) => !x.startsWith("-"))[1] || img.workdir, img.workdir); const names = new Set(); for (const k of Object.keys(img.fs)) if (k.startsWith(dir + "/")) names.add(k.slice(dir.length + 1).split("/")[0]); return ok([...names].sort().map((n) => { const e = img.fs[`${dir}/${n}`]; return cmd.includes("-l") || cmd.includes("-la") ? `${e && e.kind && e.kind !== "server" && e.kind !== "data" ? "d" : "-"}rwxr-xr-x  ${(e && e.owner) || "root"}  ${(e && e.owner) || "root"}  ${n}` : n; }).join(cmd.includes("-l") || cmd.includes("-la") ? "\n" : "  ")); }
      if (cmd[0] === "env" || cmd[0] === "printenv") return ok(Object.entries({ ...img.env, ...c.env, HOSTNAME: c.id }).map(([k, v]) => `${k}=${v}`).join("\n"));
      if (/^(sh|bash)$/.test(cmd[0])) return fail("(The simulator can't open an interactive shell. Try: docker exec NAME whoami | id | ls -la /app | env)");
      return fail(`(The simulator supports: whoami, id, ls [-la] PATH, env)`);
    },
    system(s, a) { if (a[0] === "df") return ok(OD.table([["TYPE", "TOTAL", "ACTIVE", "SIZE"], ["Images", D(s).images.length, D(s).containers.length, OD.human(D(s).images.reduce((x, i) => x + i.size, 0))], ["Containers", D(s).containers.length, D(s).containers.filter((c) => c.status === "running").length, "0B"], ["Local Volumes", Object.keys(D(s).volumes).length, Object.keys(D(s).volumes).length, "48kB"]])); if (a[0] === "prune") { D(s).containers = D(s).containers.filter((c) => c.status === "running"); return ok("Total reclaimed space: 1.21GB"); } return fail("Usage: docker system df|prune"); },
    version() { return ok("Client:\n Version:           28.4.0\nServer: Docker Desktop 4.47.0\n Engine:\n  Version:          28.4.0\n  OS/Arch:          linux/arm64"); },
    info() { return ok("Server Version: 28.4.0\nOperating System: Docker Desktop\nArchitecture: aarch64"); },
  };
  OD.DOCKER = DOCKER;

  // HTTP to published container ports on your laptop
  OD.resolvers.push((s, url) => {
    if (!["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)) return null;
    const port = Number(url.port || 80);
    const c = s.docker.containers.find((x) => x.status === "running" && x.ports.some((p) => p.host === port));
    if (!c) return null;
    const p = c.ports.find((x) => x.host === port);
    if (!c.boot || p.container !== c.boot.port) return { error: 52, msg: `curl: (52) Empty reply from server\n\n💡 Docker forwards ${port} → ${p.container} inside the container, but memos listens on ${c.boot ? c.boot.port : 8081}${c.boot && c.boot.portRaw !== undefined && !/^\d+$/.test(String(c.boot.portRaw).trim()) ? ` (MEMOS_PORT="${c.boot.portRaw}" isn't a number, so memos picked a random port)` : ""}.` };
    return OD.memosResponse(s, { where: "docker:" + c.name, ctr: c.name, frontend: c.boot.frontend }, url);
  });

  // ------------------------------------------------------------------ trivy
  const SAMPLE = { CRITICAL: ["libexpat1", "zlib1g", "libssl3"], HIGH: ["perl-base", "libc6", "libsqlite3-0", "openssh-client", "git", "curl", "libxml2", "imagemagick"] };
  OD.trivy = (img, sev = ["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"], ignoreUnfixed = false) => {
    const counts = {}; let total = 0;
    for (const k of ["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]) { let n = img.vulns[k] || 0; if (ignoreUnfixed && k === "HIGH") n = Math.floor(n / 4); if (img.eol && k === "CRITICAL") n += 1; if (sev.includes(k)) { counts[k] = n; total += n; } }
    return { counts, total };
  };
  C.trivy = (s, a) => {
    const { flags, pos } = OD.parseArgs(a, ["severity", "exit-code", "format", "s"]);
    if (pos[0] === "config" || pos[0] === "fs") return ok(`${pos[1] || "."} (dockerfile)\n\nTests: 27 (SUCCESSES: 26, FAILURES: 1)\nFailures: 1 (HIGH: 0, LOW: 1)\n\nAVD-DS-0026 (LOW): Add HEALTHCHECK instruction in your Dockerfile`);
    if (pos[0] !== "image" || !pos[1]) return fail("Usage: trivy image [--severity HIGH,CRITICAL] [--exit-code 1] [--ignore-unfixed] IMAGE");
    const img = OD.findImage(s, pos[1]) || OD.publicImage(pos[1]) || (pos[1].startsWith(OD.ECR) && (() => { const r = parseRef(pos[1]); const repo = s.aws.ecr[r.repo.split("/")[1]]; return repo && repo.images[r.tag]; })());
    if (!img) return fail(`2026-11-29T10:12:03Z\tFATAL\tFatal error\timage scan error: unable to find the specified image "${pos[1]}" in ["docker" "containerd" "podman" "remote"]`);
    const sev = String(flags.severity || flags.s || "UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL").toUpperCase().split(",");
    const r = OD.trivy(img, sev, !!flags["ignore-unfixed"]);
    const rows = [];
    for (const k of ["CRITICAL", "HIGH"]) if (sev.includes(k)) for (let i = 0; i < Math.min(r.counts[k] || 0, 4); i++) rows.push(`│ ${SAMPLE[k][i % SAMPLE[k].length].padEnd(16)} │ CVE-2026-${String(40000 + ((OD.hash(img.base + k + i).charCodeAt(0) * 97 + i * 131) % 9000)).padStart(5, "0")} (sim)${" ".repeat(6)} │ ${k.padEnd(8)} │`);
    if (r.counts.CRITICAL && img.eol) rows.unshift(`│ node             │ end-of-life runtime       │ CRITICAL │  Node.js ${String(img.base).replace(/^node:/, "")} no longer gets security fixes`);
    OD.note(s, "trivy");
    const out = `${pos[1]} (${img.os})\n${"=".repeat(Math.min(60, pos[1].length + img.os.length + 3))}\nTotal: ${r.total} (${Object.entries(r.counts).map(([k, v]) => `${k}: ${v}`).join(", ")})\n${rows.length ? "\n┌──────────────────┬───────────────────────────┬──────────┐\n│ Library          │ Vulnerability             │ Severity │\n├──────────────────┼───────────────────────────┼──────────┤\n" + rows.join("\n") + (r.total > rows.length ? `\n│ … ${r.total - rows.length} more` : "") + "\n└──────────────────┴───────────────────────────┴──────────┘" : "\n✓ No vulnerabilities at these severities. Smaller base images = fewer packages = fewer CVEs."}`;
    const code = Number(flags["exit-code"] || 0) && r.total > 0 ? Number(flags["exit-code"]) : 0;
    return { out, code };
  };
})();
