// Launch Desk — git and the GitHub CLI: commits, branches, pushes, pull requests, branch protection and CI runs.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;
  const G = (s) => s.git;

  // .gitignore: a pattern without a slash matches at any depth
  OD.gitIgnore = (txt) => {
    const lines = String(txt || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    const fixed = lines.map((l) => { const neg = l.startsWith("!"); let p = neg ? l.slice(1) : l; const anchored = p.startsWith("/") || p.replace(/\/$/, "").includes("/"); p = p.replace(/^\//, ""); return (neg ? "!" : "") + (anchored ? p : "**/" + p); });
    const m = OD.ignoreMatcher(fixed.join("\n"));
    return (rel) => m(rel);
  };
  const ALWAYS_IGNORED = (rel) => /(^|\/)(node_modules|\.next|\.terraform)(\/|$)/.test(rel) || /\.tfstate(\.backup)?$/.test(rel);
  OD.workTree = (s) => {
    const snap = FS.snapshot(s);
    const ig = OD.gitIgnore(snap[".gitignore"]);
    const out = {};
    for (const [k, v] of Object.entries(snap)) if (!ig(k) && !ALWAYS_IGNORED(k)) out[k] = v;
    return out;
  };
  const blob = (s, content) => { const h = OD.sha(content); G(s).blobs[h] = content; return h; };
  const treeOf = (s, files) => { const t = {}; for (const [k, v] of Object.entries(files)) t[k] = blob(s, v); return t; };
  const headTree = (s, br = G(s).branch) => { const c = G(s).head[br]; return c ? G(s).commits[c].tree : {}; };
  const filesOf = (s, tree) => { const o = {}; for (const [k, h] of Object.entries(tree)) o[k] = G(s).blobs[h]; return o; };
  OD.filesOf = filesOf;
  const short = (id) => String(id || "").slice(0, 7);

  OD.gitCommit = (s, tree, msg, parent, author = "dev") => {
    const id = OD.sha(JSON.stringify(tree) + msg + parent + (s.tick || 0) + Object.keys(G(s).commits).length);
    G(s).commits[id] = { id, msg, parent, tree, author, tick: s.tick || 0 };
    return id;
  };
  // Seed a repo: commit the current working tree to main locally and on GitHub.
  OD.gitInit = (s, msg = "Initial commit", opts = {}) => {
    const t = treeOf(s, OD.workTree(s));
    const id = OD.gitCommit(s, t, msg, null, opts.author || "sam");
    G(s).head.main = id; G(s).remote.main = id; G(s).branch = "main"; G(s).index = null; G(s).upstream = { main: true };
    return id;
  };
  OD.gitCommitAll = (s, msg, author = "sam") => { // used by ticket setups: commit + push the current tree to main
    const t = treeOf(s, OD.workTree(s));
    const id = OD.gitCommit(s, t, msg, G(s).head.main, author);
    G(s).head.main = id; G(s).remote.main = id; G(s).index = null;
    return id;
  };
  // A teammate merges a change into main on GitHub, touching only the files they changed (content null = delete).
  // Like real life, your laptop only gets it when you pull. If you're on an untouched, up-to-date main,
  // we fast-forward for you, exactly as if you'd just run git pull.
  OD.teammateCommit = (s, files, msg, author) => {
    const g = G(s), base = g.remote.main, tree = { ...g.commits[base].tree };
    for (const [rel, content] of Object.entries(files)) { if (content === null) delete tree[rel]; else tree[rel] = blob(s, content); }
    const id = OD.gitCommit(s, tree, msg, base, author);
    g.remote.main = id;
    const st = status(s);
    if (g.branch === "main" && g.head.main === base && !st.staged.length && !st.unstaged.length) {
      g.head.main = id; g.index = null;
      for (const [rel, content] of Object.entries(files)) { if (content === null) FS.rm(s, `${OD.ROOT}/${rel}`); else FS.write(s, `${OD.ROOT}/${rel}`, content); }
    }
    return id;
  };
  const isAncestor = (s, anc, desc) => { let c = desc; let n = 0; while (c && n++ < 500) { if (c === anc) return true; c = (G(s).commits[c] || {}).parent; } return anc === null || anc === undefined; };
  OD.isAncestor = isAncestor;

  function status(s) {
    const head = headTree(s), work = treeOf(s, OD.workTree(s)), idx = G(s).index || head;
    const staged = [], unstaged = [], untracked = [];
    for (const p of new Set([...Object.keys(head), ...Object.keys(idx)])) if (head[p] !== idx[p]) staged.push([!head[p] ? "new file" : !idx[p] ? "deleted" : "modified", p]);
    for (const p of new Set([...Object.keys(idx), ...Object.keys(work)])) { if (!idx[p] && work[p]) { if (!head[p]) untracked.push(p); else unstaged.push(["modified", p]); } else if (idx[p] && !work[p]) unstaged.push(["deleted", p]); else if (idx[p] !== work[p]) unstaged.push(["modified", p]); }
    return { staged, unstaged, untracked, work, idx, head };
  }
  OD.gitStatus = status;

  const SECRET = /AKIA[0-9A-Z]{16}|aws_secret_access_key\s*=\s*\S{20,}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/;

  C.git = (s, a) => {
    const [sub, ...rest] = a;
    const { flags, pos } = OD.parseArgs(rest, ["m", "message", "n", "b", "c"]);
    if (!sub || sub === "help" || sub === "--help") return ok("usage: git <command>\n\n  status      show what changed\n  add .       stage everything\n  commit -m   save a snapshot with a message\n  push        upload your branch to GitHub\n  pull        download new commits\n  switch -c   make a new branch (or: checkout -b)\n  log         history\n  diff        what changed, line by line");
    if (s.host === "runner") return runnerGit(s, sub, rest, flags, pos);
    if (!s.cwd.startsWith(OD.ROOT)) return fail("fatal: not a git repository (or any of the parent directories): .git");
    const g = G(s);
    if (sub === "version" || sub === "--version") return ok("git version 2.51.0");
    if (sub === "config") return ok();
    if (sub === "init") return ok(`Reinitialized existing Git repository in ${OD.ROOT}/.git/`);
    if (sub === "remote") return ok(rest.includes("-v") ? `origin\tgit@github.com:${OD.ORG}/${OD.REPO}.git (fetch)\norigin\tgit@github.com:${OD.ORG}/${OD.REPO}.git (push)` : "origin");
    if (sub === "rev-parse") { const id = g.head[g.branch]; return ok(rest.includes("--short") ? short(id) : rest.includes("--abbrev-ref") ? g.branch : id || ""); }
    if (sub === "status") {
      const st = status(s);
      const ahead = (() => { let n = 0, c = g.head[g.branch]; const r = g.remote[g.branch]; while (c && c !== r && n < 50) { n++; c = g.commits[c].parent; } return g.remote[g.branch] === undefined ? -1 : n; })();
      const L = [`On branch ${g.branch}`];
      if (ahead === -1) L.push("(this branch isn't on GitHub yet: git push -u origin " + g.branch + ")");
      else if (ahead > 0) L.push(`Your branch is ahead of 'origin/${g.branch}' by ${ahead} commit${ahead > 1 ? "s" : ""}.\n  (use "git push" to publish your local commits)`);
      else if (g.remote[g.branch] && g.head[g.branch] !== g.remote[g.branch] && isAncestor(s, g.head[g.branch], g.remote[g.branch])) L.push(`Your branch is behind 'origin/${g.branch}'.\n  (use "git pull" to update your local branch)`);
      else L.push(`Your branch is up to date with 'origin/${g.branch}'.`);
      if (st.staged.length) L.push("", "Changes to be committed:", '  (use "git restore --staged <file>..." to unstage)', ...st.staged.map(([k, p]) => `\x1bg\t${(k + ":").padEnd(12)}${p}\x1b0`));
      if (st.unstaged.length) L.push("", "Changes not staged for commit:", '  (use "git add <file>..." to update what will be committed)', ...st.unstaged.map(([k, p]) => `\x1br\t${(k + ":").padEnd(12)}${p}\x1b0`));
      if (st.untracked.length) L.push("", "Untracked files:", '  (use "git add <file>..." to include in what will be committed)', ...collapse(st.untracked).map((p) => `\x1br\t${p}\x1b0`));
      if (!st.staged.length && !st.unstaged.length && !st.untracked.length) L.push("", "nothing to commit, working tree clean");
      else if (!st.staged.length) L.push("", 'no changes added to commit (use "git add" and/or "git commit -a")');
      return ok(L.join("\n"));
    }
    if (sub === "add") {
      const st = status(s);
      if (!pos.length && !flags.A && !flags.all) return fail("Nothing specified, nothing added.\nhint: Maybe you wanted to say 'git add .'?");
      const idx = { ...st.idx };
      const all = flags.A || flags.all || pos.includes(".") || pos.includes("-A");
      const here = OD.rel(s.cwd) === s.cwd ? "" : OD.rel(s.cwd);
      const match = (p) => all && (here === "" || p.startsWith(here + "/")) || pos.some((x) => { const r = OD.rel(FS.norm(s, x)); return p === r || p.startsWith(r + "/") || (/[*]/.test(x) && OD.globToRe(r).test(p)); });
      let any = false;
      for (const p of new Set([...Object.keys(idx), ...Object.keys(st.work)])) if (match(p)) { any = true; if (st.work[p]) idx[p] = st.work[p]; else delete idx[p]; }
      if (!any && pos.length && !all) { const x = pos[0]; const abs = FS.norm(s, x); if (!FS.exists(s, abs)) return fail(`fatal: pathspec '${x}' did not match any files`); const rel = OD.rel(abs); if (OD.gitIgnore(st.work[".gitignore"])(rel) || ALWAYS_IGNORED(rel)) return fail(`The following paths are ignored by one of your .gitignore files:\n${rel}\nhint: Use -f if you really want to add them.`); }
      g.index = idx; return ok();
    }
    if (sub === "restore" || (sub === "checkout" && rest[0] === "--")) {
      const st = status(s);
      if (flags.staged || flags.S) { const idx = { ...st.idx }; for (const x of pos) { const r = OD.rel(FS.norm(s, x)); for (const p of Object.keys({ ...idx, ...st.head })) if (p === r || p.startsWith(r + "/") || x === ".") { if (st.head[p]) idx[p] = st.head[p]; else delete idx[p]; } } g.index = idx; return ok(); }
      for (const x of pos.filter((y) => y !== "--")) { const r = OD.rel(FS.norm(s, x)); for (const p of Object.keys(st.idx)) if (p === r || p.startsWith(r + "/") || x === ".") FS.write(s, `${OD.ROOT}/${p}`, g.blobs[st.idx[p]]); }
      return ok();
    }
    if (sub === "reset") { g.index = null; return ok("Unstaged changes after reset:"); }
    if (sub === "commit") {
      let msg = flags.m || flags.message;
      if (Array.isArray(msg)) msg = msg.join("\n\n");
      if (flags.a || flags.am || rest.some((x) => /^-a/.test(x))) { const st = status(s); const idx = { ...st.idx }; for (const p of Object.keys(idx)) { if (st.work[p]) idx[p] = st.work[p]; else delete idx[p]; } g.index = idx; if (rest.includes("-am")) msg = rest[rest.indexOf("-am") + 1]; }
      if (!msg || msg === true) return fail("Aborting commit due to empty commit message.\n\n💡 The simulator can't open an editor here: git commit -m \"what you changed\"");
      const st = status(s);
      if (!st.staged.length) return fail(st.unstaged.length || st.untracked.length ? `On branch ${g.branch}\nChanges not staged for commit:\n${[...st.unstaged.map((x) => "\t" + x[1]), ...st.untracked.map((x) => "\t" + x)].join("\n")}\n\nno changes added to commit (use "git add" and/or "git commit -a")` : `On branch ${g.branch}\nnothing to commit, working tree clean`);
      const tree = treeOf(s, filesOf(s, g.index));
      const id = OD.gitCommit(s, tree, msg, g.head[g.branch] || null, "dev");
      g.head[g.branch] = id; g.index = null;
      const ins = st.staged.length;
      OD.note(s, "git-commit");
      return ok(`[${g.branch} ${short(id)}] ${msg.split("\n")[0]}\n ${ins} file${ins > 1 ? "s" : ""} changed`);
    }
    if (sub === "log") {
      const n = Number(flags.n || (rest.find((x) => /^-\d+$/.test(x)) || "-15").slice(1)) || 15;
      const L = []; let c = g.head[g.branch], k = 0;
      while (c && k++ < n) { const cm = g.commits[c]; const tags = [c === g.head[g.branch] ? `HEAD -> ${g.branch}` : "", ...Object.entries(g.remote).filter(([, v]) => v === c).map(([b]) => `origin/${b}`)].filter(Boolean); L.push(rest.includes("--oneline") ? `\x1bg${short(c)}\x1b0${tags.length ? ` (${tags.join(", ")})` : ""} ${cm.msg.split("\n")[0]}` : `commit ${c}${tags.length ? ` (${tags.join(", ")})` : ""}\nAuthor: ${cm.author} <${cm.author}@listly.dev>\n\n    ${cm.msg}\n`); c = cm.parent; }
      return ok(L.join("\n"));
    }
    if (sub === "diff") {
      const st = status(s); const cached = flags.staged || flags.cached;
      const A0 = cached ? st.head : st.idx, B0 = cached ? st.idx : st.work;
      const paths = [...new Set([...Object.keys(A0), ...Object.keys(B0)])].filter((p) => A0[p] !== B0[p] && (cached || A0[p] !== undefined || false) && (!pos.length || pos.some((x) => p.startsWith(OD.rel(FS.norm(s, x))))));
      if (flags.stat) return ok(paths.map((p) => ` ${p} | changed`).join("\n") + (paths.length ? `\n ${paths.length} files changed` : ""));
      if (flags.quiet) return paths.length ? fail("") : ok();
      return ok(paths.map((p) => udiff(p, A0[p] ? g.blobs[A0[p]] : "", B0[p] ? g.blobs[B0[p]] : "")).join("\n"));
    }
    if (sub === "branch") {
      if (rest.includes("-d") || rest.includes("-D")) { const b = pos[0]; if (!g.head[b]) return fail(`error: branch '${b}' not found`); if (b === g.branch) return fail(`error: Cannot delete branch '${b}' checked out at '${OD.ROOT}'`); delete g.head[b]; return ok(`Deleted branch ${b}.`); }
      if (pos[0]) { g.head[pos[0]] = g.head[g.branch]; return ok(); }
      return ok([...Object.keys(g.head).map((b) => `${b === g.branch ? "* \x1bg" : "  "}${b}${b === g.branch ? "\x1b0" : ""}`), ...(rest.includes("-a") ? Object.keys(g.remote).map((b) => `  \x1brremotes/origin/${b}\x1b0`) : [])].join("\n"));
    }
    if (sub === "checkout" || sub === "switch") {
      const create = flags.b || flags.c || flags.B;
      const target = typeof create === "string" ? create : pos[0];
      if (!target) return fail(`fatal: missing branch name; try -${sub === "switch" ? "c" : "b"}`);
      if (create) { if (g.head[target] && !flags.B) return fail(`fatal: a branch named '${target}' already exists`); if (!/^[\w./-]+$/.test(target) || /\s/.test(target)) return fail(`fatal: '${target}' is not a valid branch name`); g.head[target] = g.head[g.branch]; g.branch = target; OD.note(s, "git-branch"); return ok(`Switched to a new branch '${target}'`); }
      if (!g.head[target] && g.remote[target]) g.head[target] = g.remote[target];
      if (!g.head[target]) return fail(`error: pathspec '${target}' did not match any file(s) known to git${sub === "switch" ? `\n\n💡 To make a new branch: git switch -c ${target}` : `\n\n💡 To make a new branch: git checkout -b ${target}`}`);
      if (target === g.branch) return ok(`Already on '${target}'`);
      const st = status(s); const from = st.head, to = g.commits[g.head[target]].tree;
      const dirty = [...st.staged, ...st.unstaged].map((x) => x[1]).filter((p) => from[p] !== to[p]);
      if (dirty.length) return fail(`error: Your local changes to the following files would be overwritten by checkout:\n\t${dirty.join("\n\t")}\nPlease commit your changes or stash them before you switch branches.\nAborting`);
      for (const p of Object.keys(from)) if (!to[p] && st.work[p] === from[p]) FS.rm(s, `${OD.ROOT}/${p}`);
      for (const [p, h] of Object.entries(to)) if (st.work[p] === from[p] || st.work[p] === undefined) FS.write(s, `${OD.ROOT}/${p}`, g.blobs[h]);
      g.branch = target; g.index = null;
      return ok(`Switched to branch '${target}'${g.remote[target] ? `\nYour branch is ${g.remote[target] === g.head[target] ? "up to date with" : "behind"} 'origin/${target}'.` : ""}`);
    }
    if (sub === "fetch") return ok(`From github.com:${OD.ORG}/${OD.REPO}\n${Object.keys(g.remote).map((b) => `   ${short(g.remote[b])}  ${b}       -> origin/${b}`).join("\n")}`);
    if (sub === "pull") {
      const r = g.remote[g.branch];
      if (!r) return fail(`There is no tracking information for the current branch.\n\n    git branch --set-upstream-to=origin/${g.branch} ${g.branch}`);
      const l = g.head[g.branch];
      if (l === r) return ok("Already up to date.");
      if (!isAncestor(s, l, r)) return fail(`hint: You have divergent branches and need to specify how to reconcile them.\nfatal: Need to specify how to reconcile divergent branches.\n\n💡 Simplest fix here: git checkout main && git pull, then make a fresh branch.`);
      const st = status(s);
      if (st.staged.length || st.unstaged.length) return fail(`error: Your local changes to the following files would be overwritten by merge:\n\t${[...st.staged, ...st.unstaged].map((x) => x[1]).join("\n\t")}\nPlease commit your changes or stash them before you merge.`);
      const from = g.commits[l].tree, to = g.commits[r].tree;
      for (const p of Object.keys(from)) if (!to[p]) FS.rm(s, `${OD.ROOT}/${p}`);
      for (const [p, h] of Object.entries(to)) FS.write(s, `${OD.ROOT}/${p}`, g.blobs[h]);
      g.head[g.branch] = r;
      const changed = Object.keys({ ...from, ...to }).filter((p) => from[p] !== to[p]);
      OD.note(s, "git-pull");
      return ok(`From github.com:${OD.ORG}/${OD.REPO}\n * branch            ${g.branch}     -> FETCH_HEAD\nUpdating ${short(l)}..${short(r)}\nFast-forward\n${changed.map((p) => ` ${p}`).join("\n")}\n ${changed.length} files changed`);
    }
    if (sub === "push") {
      const br = pos.length >= 2 ? pos[1] : g.branch;
      if (pos[0] && pos[0] !== "origin") return fail(`fatal: '${pos[0]}' does not appear to be a git repository`);
      if (!g.head[br]) return fail(`error: src refspec ${br} does not match any`);
      const st = status(s);
      if (!g.remote[br] && !flags.u && !flags["set-upstream"] && !pos.length) return fail(`fatal: The current branch ${br} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream origin ${br}\n\nTo have this happen automatically for branches without a tracking\nupstream, see 'push.autoSetupRemote' in 'git help config'.`);
      if (g.remote[br] === g.head[br]) return ok(`Everything up-to-date${st.staged.length || st.unstaged.length || st.untracked.length ? "\n\n💡 You have changes that aren't committed yet. git add . && git commit -m \"…\" first." : ""}`);
      if (g.remote[br] && !isAncestor(s, g.remote[br], g.head[br])) return fail(` ! [rejected]        ${br} -> ${br} (fetch first)\nerror: failed to push some refs to 'github.com:${OD.ORG}/${OD.REPO}.git'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally. This is usually caused by another repository pushing to\nhint: the same ref. If you want to integrate the remote changes, use\nhint: 'git pull' before pushing again.`);
      if (br === "main" && g.protect) return fail(`Enumerating objects: 7, done.\nWriting objects: 100% (4/4), 512 bytes | 512.00 KiB/s, done.\nremote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: \nremote: - Changes must be made through a pull request.\nremote: \nTo github.com:${OD.ORG}/${OD.REPO}.git\n ! [remote rejected] main -> main (protected branch hook declined)\nerror: failed to push some refs to 'github.com:${OD.ORG}/${OD.REPO}.git'\n\n💡 main is protected: everyone (you too!) goes through a pull request.\n   git switch -c my-branch  →  git push -u origin my-branch  →  gh pr create`);
      const tree = g.commits[g.head[br]].tree;
      for (const [p, h] of Object.entries(tree)) if (SECRET.test(g.blobs[h])) return fail(`remote: error: GH013: Repository rule violations found for refs/heads/${br}.\nremote: - GITHUB PUSH PROTECTION\nremote:   —————————————————————————————————————————\nremote:     Resolve the following violations before pushing again\nremote:\nremote:     - Push cannot contain secrets\nremote:       —— Amazon AWS Access Key ID ——————————————————————————\nremote:        locations:\nremote:          - commit: ${short(g.head[br])}\nremote:            path: ${p}\nTo github.com:${OD.ORG}/${OD.REPO}.git\n ! [remote rejected] ${br} -> ${br} (push declined due to repository rule violations)\n\n💡 Never commit keys. Remove it, then: git commit --amend is not simulated, so make a fresh commit without it.`);
      const isNew = !g.remote[br];
      const before = g.remote[br];
      g.remote[br] = g.head[br];
      OD.note(s, "git-push");
      const out = [`Enumerating objects: 9, done.\nCounting objects: 100% (9/9), done.\nWriting objects: 100% (5/5), 1.02 KiB | 1.02 MiB/s, done.\nTotal 5 (delta 2), reused 0 (delta 0)`];
      if (isNew && br !== "main") out.push(`remote:\nremote: Create a pull request for '${br}' on GitHub by visiting:\nremote:      https://github.com/${OD.ORG}/${OD.REPO}/pull/new/${br}\nremote:`);
      out.push(`To github.com:${OD.ORG}/${OD.REPO}.git\n ${isNew ? `* [new branch]      ${br} -> ${br}` : `  ${short(before)}..${short(g.head[br])}  ${br} -> ${br}`}`);
      if (isNew) out.push(`branch '${br}' set up to track 'origin/${br}'.`);
      const runs = OD.ciTrigger ? OD.ciTrigger(s, "push", br, g.head[br]) : [];
      const pr = g.prs.find((p) => p.branch === br && p.state === "open");
      if (pr) runs.push(...OD.ciTrigger(s, "pull_request", br, g.head[br], { pr }));
      out.push(...OD.ciExpand(s, runs).map(OD.ciSummary));
      return ok(out.join("\n"));
    }
    if (sub === "merge" || sub === "rebase") return fail(`(The simulator doesn't do local ${sub}s. Merge through a pull request: gh pr merge)`);
    if (sub === "stash") return fail("(git stash isn't simulated. Commit your work on a branch instead.)");
    return fail(`git: '${sub}' is not a git command. See 'git --help'.`);
  };
  const collapse = (paths) => { const dirs = new Set(), out = []; for (const p of paths) { const top = p.split("/")[0]; if (p.includes("/") && paths.filter((x) => x.startsWith(top + "/")).length > 1) { if (!dirs.has(top)) { dirs.add(top); out.push(top + "/"); } } else out.push(p); } return out; };
  function udiff(p, a, b) {
    const A = a.split("\n"), B = b.split("\n"); const out = [`\x1bgdiff --git a/${p} b/${p}\x1b0`, `--- ${a ? "a/" + p : "/dev/null"}`, `+++ ${b ? "b/" + p : "/dev/null"}`];
    // simple LCS diff (files here are small)
    const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0; const rows = [];
    while (i < n || j < m) { if (i < n && j < m && A[i] === B[j]) { rows.push([" ", A[i]]); i++; j++; } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { rows.push(["+", B[j]]); j++; } else { rows.push(["-", A[i]]); i++; } }
    const keep = rows.map((r, k) => r[0] !== " " || rows.slice(Math.max(0, k - 2), k + 3).some((x) => x[0] !== " "));
    let gap = false;
    rows.forEach((r, k) => { if (!keep[k]) { if (!gap) out.push("@@ … @@"); gap = true; return; } gap = false; out.push(r[0] === "+" ? `\x1bg+${r[1]}\x1b0` : r[0] === "-" ? `\x1br-${r[1]}\x1b0` : ` ${r[1]}`); });
    return out.join("\n");
  }

  // git inside a GitHub Actions runner (after actions/checkout)
  function runnerGit(s, sub, rest, flags, pos) {
    const R = s.runnerGit; if (!R) return fail("fatal: not a git repository (did you forget actions/checkout?)");
    const real = R.real;
    if (sub === "config") return ok();
    if (sub === "status") return ok(`On branch ${R.branch}`);
    if (sub === "rev-parse") return ok(rest.includes("--short") ? short(R.sha) : R.sha);
    if (sub === "add") { R.staged = true; return ok(); }
    if (sub === "diff") { const changed = JSON.stringify(OD.workTree(s)) !== JSON.stringify(filesOf(real, real.git.commits[R.sha].tree)); return flags.quiet || rest.includes("--quiet") || rest.includes("--exit-code") ? (changed ? fail("") : ok()) : ok(changed ? "(changes)" : ""); }
    if (sub === "commit") {
      const msg = flags.m || flags.message; const files = OD.workTree(s);
      const prev = filesOf(real, real.git.commits[R.sha].tree);
      if (JSON.stringify(files) === JSON.stringify(prev)) return fail(`On branch ${R.branch}\nnothing to commit, working tree clean`);
      const tree = {}; for (const [k, v] of Object.entries(files)) { const h = OD.sha(v); real.git.blobs[h] = v; tree[k] = h; }
      R.sha = OD.gitCommit(real, tree, String(msg || "update"), R.sha, "github-actions[bot]"); R.committed = true;
      return ok(`[${R.branch} ${short(R.sha)}] ${msg}\n 1 file changed`);
    }
    if (sub === "push") {
      const br = pos[1] || R.branch;
      const perms = R.perms || {};
      if (R.token === "GITHUB_TOKEN" && perms.contents !== "write") return fail(`remote: Permission to ${OD.ORG}/${OD.REPO}.git denied to github-actions[bot].\nfatal: unable to access 'https://github.com/${OD.ORG}/${OD.REPO}/': The requested URL returned error: 403\n\n(The job's GITHUB_TOKEN can only read the repo. Give it permissions: contents: write)`);
      if (br === "main" && real.git.protect && R.token === "GITHUB_TOKEN") return fail(`remote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: - Changes must be made through a pull request.\n ! [remote rejected] HEAD -> main (protected branch hook declined)\n\n(The default GITHUB_TOKEN can't bypass branch protection. Check out with the deploy bot's token instead: actions/checkout with token: \${{ secrets.GITOPS_TOKEN }})`);
      if (real.git.remote[br] !== R.base && !OD.isAncestor(real, real.git.remote[br], R.sha)) return fail(` ! [rejected]        HEAD -> ${br} (fetch first)\nerror: failed to push some refs`);
      real.git.remote[br] = R.sha;
      R.pushed = (R.pushed || []).concat({ br, sha: R.sha });
      return ok(`To https://github.com/${OD.ORG}/${OD.REPO}\n   ${short(R.base)}..${short(R.sha)}  HEAD -> ${br}`);
    }
    if (sub === "pull" || sub === "fetch") return ok("Already up to date.");
    return fail(`(runner) git ${sub} isn't simulated in CI`);
  }

  // ------------------------------------------------------------------ gh
  const prById = (s, n) => G(s).prs.find((p) => String(p.number) === String(n)) || (!n ? G(s).prs.find((p) => p.branch === G(s).branch && p.state === "open") : null);
  OD.prChecks = (s, pr) => { const runs = s.gh.runs.filter((r) => r.sha === pr.sha && r.event === "pull_request"); const latest = {}; for (const r of runs) latest[r.name] = r; return Object.values(latest); };
  C.gh = (s, a) => {
    const { flags, pos } = OD.parseArgs(a, ["t", "title", "b", "body", "B", "base", "L", "limit", "body-file", "repo", "R", "j", "job", "w", "workflow", "f", "F", "field", "raw-field", "ref", "r"]);
    const [area, act, arg] = pos;
    const g = G(s);
    if (!area || area === "help") return ok("Work seamlessly with GitHub from the command line.\n\n  gh pr create     open a pull request for the current branch\n  gh pr checks     see CI results for your PR\n  gh pr merge      merge it (--squash --delete-branch)\n  gh pr list|view\n  gh run list      recent CI runs\n  gh run view ID   one run (--log-failed for the error)\n  gh secret list|set");
    if (area === "auth") return ok("github.com\n  ✓ Logged in to github.com account EnamulRahman (keyring)\n  - Active account: true\n  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'");
    if (area === "repo") return ok(`${OD.ORG}/${OD.REPO}\n${OD.TRACK === "eks" ? "Memos deployed on AWS EKS with Terraform, Helm, ArgoCD, HTTPS and automatic DNS" : "Memos on AWS ECS Fargate, provisioned with Terraform and deployed via GitHub Actions"}\n\nhttps://github.com/${OD.ORG}/${OD.REPO}`);
    if (area === "pr") {
      if (act === "create") {
        const br = g.branch;
        if (br === "main") return fail("could not create pull request: you're on main. Make a branch first: git switch -c my-change");
        if (!g.remote[br]) return fail(`aborted: you must first push the current branch to a remote, or use the --head flag\n\n💡 git push -u origin ${br}`);
        if (g.remote[br] !== g.head[br]) return fail(`Warning: 1 uncommitted change\naborted: your local branch has commits that aren't on GitHub yet. git push first.`);
        if (g.remote[br] === g.remote.main || isAncestor(s, g.remote[br], g.remote.main)) return fail(`pull request create failed: GraphQL: No commits between main and ${br} (createPullRequest)`);
        if (g.prs.find((p) => p.branch === br && p.state === "open")) return fail(`a pull request for branch "${br}" into branch "main" already exists:\nhttps://github.com/${OD.ORG}/${OD.REPO}/pull/${g.prs.find((p) => p.branch === br && p.state === "open").number}`);
        const title = flags.t || flags.title || (flags.fill || flags.f ? g.commits[g.head[br]].msg.split("\n")[0] : null);
        if (!title) return fail("must provide `--title` and `--body` (or `--fill`) when not running interactively\n\n💡 gh pr create --fill   (uses your commit message)");
        const pr = { number: 40 + g.prs.length + 2, branch: br, title, body: flags.b || flags.body || "", sha: g.head[br], base: g.remote.main, state: "open", tick: s.tick };
        g.prs.push(pr);
        OD.note(s, "pr-created");
        const runs = OD.ciTrigger(s, "pull_request", br, pr.sha, { pr });
        return ok(`\nCreating pull request for ${br} into main in ${OD.ORG}/${OD.REPO}\n\nhttps://github.com/${OD.ORG}/${OD.REPO}/pull/${pr.number}\n${runs.map(OD.ciSummary).join("\n")}${runs.length ? "" : "\n(no workflows ran: there's nothing in .github/workflows on this branch)"}${reviewNote(s, pr)}`);
      }
      if (act === "list") return ok(OD.table([["ID", "TITLE", "BRANCH", "STATE"], ...g.prs.filter((p) => flags.state === "all" || p.state === "open").map((p) => [`#${p.number}`, p.title, p.branch, p.state.toUpperCase()])]) );
      const pr = prById(s, arg);
      if (!pr) return fail(`no pull requests found for branch "${g.branch}"\n\n💡 gh pr create --fill`);
      if (act === "view") return ok(`${pr.title} #${pr.number}\n${pr.state === "open" ? "Open" : "Merged"} • dev wants to merge into main from ${pr.branch}\n\n${pr.body || "No description provided"}\n\n${OD.prChecks(s, pr).map((r) => `${r.conclusion === "success" ? "✓" : "✗"} ${r.name}`).join("\n")}\n\nView this pull request on GitHub: https://github.com/${OD.ORG}/${OD.REPO}/pull/${pr.number}`);
      if (act === "checks") { const cs = OD.prChecks(s, pr); if (!cs.length) return fail(`no checks reported on the '${pr.branch}' branch`); const rows = []; for (const r of cs) for (const j of r.jobs) rows.push([j.conclusion === "success" ? "\x1bg✓\x1b0" : j.conclusion === "skipped" ? "-" : "\x1br✗\x1b0", `${r.name} / ${j.name} (${r.event})`, j.conclusion === "success" ? "pass" : j.conclusion, `https://github.com/${OD.ORG}/${OD.REPO}/actions/runs/${r.id}`]); OD.note(s, "pr-checks"); return { out: OD.table(rows), code: cs.every((r) => r.conclusion === "success") ? 0 : 1 }; }
      if (act === "merge") {
        if (pr.state !== "open") return fail(`Pull request #${pr.number} is already merged`);
        const cs = OD.prChecks(s, pr);
        if (cs.some((r) => r.conclusion !== "success")) return fail(`X Pull request #${pr.number} is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the \`--auto\` flag.\n\n💡 A required check failed: gh pr checks · gh run view --log-failed`);
        if (g.remote[pr.branch] !== pr.sha) pr.sha = g.remote[pr.branch];
        // squash: main's tree + this branch's changes since it forked
        const baseT = g.commits[pr.base].tree, brT = g.commits[pr.sha].tree, mainT = g.commits[g.remote.main].tree;
        const t = { ...mainT };
        for (const p of new Set([...Object.keys(baseT), ...Object.keys(brT)])) if (baseT[p] !== brT[p]) { if (brT[p]) t[p] = brT[p]; else delete t[p]; }
        const id = OD.gitCommit(s, t, `${pr.title} (#${pr.number})`, g.remote.main, "dev");
        g.remote.main = id; pr.state = "merged"; pr.merged = id;
        if (flags["delete-branch"] || flags.d) { delete g.remote[pr.branch]; }
        OD.note(s, "pr-merged");
        const runs = OD.ciTrigger(s, "push", "main", id);
        return ok(`✓ Squashed and merged pull request ${OD.ORG}/${OD.REPO}#${pr.number} (${pr.title})${flags["delete-branch"] || flags.d ? `\n✓ Deleted remote branch ${pr.branch}` : ""}\n${OD.ciExpand(s, runs).map(OD.ciSummary).join("\n")}\n\n💡 Your laptop's main is now behind GitHub: git switch main && git pull`);
      }
      if (act === "close") { pr.state = "closed"; return ok(`✓ Closed pull request #${pr.number}`); }
      return fail("(simulator) gh pr create|list|view|checks|merge|close");
    }
    if (area === "run") {
      const runs = s.gh.runs;
      if (act === "list") return ok(OD.table([["STATUS", "TITLE", "WORKFLOW", "BRANCH", "EVENT", "ID"], ...runs.slice().reverse().slice(0, Number(flags.L || flags.limit) || 10).map((r) => [r.conclusion === "success" ? "\x1bg✓\x1b0" : "\x1br✗\x1b0", r.title.slice(0, 40), r.name, r.branch, r.event, r.id])]));
      const run = arg ? runs.find((r) => String(r.id) === String(arg)) : runs[runs.length - 1];
      if (!run) return fail(arg ? `could not find any workflow run with ID ${arg}` : "no runs found");
      OD.note(s, "run-viewed");
      if (act === "view" || act === "watch") {
        if (flags.log || flags["log-failed"]) {
          const L = [];
          for (const j of run.jobs) for (const st of j.steps) if (!flags["log-failed"] || st.conclusion === "failure") L.push(...String(st.log || "").split("\n").map((l) => `${j.name}\t${st.name}\t${l}`));
          return ok(L.join("\n") || "(no failed steps)");
        }
        return ok(`${run.conclusion === "success" ? "\x1bg✓\x1b0" : "\x1br✗\x1b0"} ${run.branch} ${run.name} · ${run.id}\nTriggered via ${run.event} by ${run.actor || "dev"}\n\nJOBS\n${run.jobs.map((j) => `${j.conclusion === "success" ? "\x1bg✓\x1b0" : j.conclusion === "skipped" ? "-" : "\x1br✗\x1b0"} ${j.name} in ${j.secs || 41}s\n${j.steps.map((st) => `  ${st.conclusion === "success" ? "\x1bg✓\x1b0" : st.conclusion === "skipped" ? "-" : "\x1br✗\x1b0"} ${st.name}`).join("\n")}`).join("\n")}\n${run.annotations && run.annotations.length ? `\nANNOTATIONS\n${run.annotations.join("\n")}\n` : ""}\nTo see the full logs: gh run view ${run.id} --log${run.conclusion !== "success" ? `\nOr just the failures: gh run view ${run.id} --log-failed` : ""}`);
      }
      if (act === "rerun") { const again = OD.ciTrigger(s, run.event, run.branch, run.sha, { pr: run.pr ? g.prs.find((p) => p.number === run.pr) : null, only: run.file }); return ok(OD.ciExpand(s, again).map(OD.ciSummary).join("\n")); }
      return fail("(simulator) gh run list | view [ID] [--log | --log-failed] | rerun ID");
    }
    if (area === "workflow") {
      if (act === "run") {
        if (!arg) return fail("workflow name or ID required\n\n💡 gh workflow run deploy.yml -f image_tag=<full commit SHA>");
        const inputs = {};
        for (let i = 0; i < a.length; i++) if ((a[i] === "-f" || a[i] === "-F" || a[i] === "--field" || a[i] === "--raw-field") && a[i + 1]) { const [k, ...v] = a[i + 1].split("="); inputs[k] = v.join("="); }
        const ref = flags.ref || flags.r || "main";
        const d = OD.ciDispatch(s, arg, ref, inputs);
        if (d.err) return fail(d.err);
        const all = OD.ciExpand(s, d.runs);
        return ok(`✓ Created workflow_dispatch event for ${d.file.split("/").pop()} at ${ref}\n${all.map(OD.ciSummary).join("\n")}\n\nTo see runs for this workflow, try: gh run list --workflow=${d.file.split("/").pop()}`);
      }
      if (act === "list") { const files = Object.keys(OD.remoteFiles(s, "main") || {}).filter((p) => p.startsWith(".github/workflows/")); return ok(files.map((f) => `${f.split("/").pop()}\tactive`).join("\n")); }
    }
    if (area === "secret") {
      if (act === "list") return ok(OD.table([["NAME", "UPDATED"], ...s.gh.secrets.map((x) => [x.name, "about 2 days ago"])]));
      if (act === "set") { const name = arg; if (!name) return fail("must pass name argument"); const body = flags.b || flags.body; if (!body) return fail("(simulator) gh secret set NAME --body VALUE"); s.gh.secrets = s.gh.secrets.filter((x) => x.name !== name).concat({ name, value: String(body) }); return ok(`✓ Set Actions secret ${name} for ${OD.ORG}/${OD.REPO}`); }
      if (act === "delete") { s.gh.secrets = s.gh.secrets.filter((x) => x.name !== arg); return ok(`✓ Deleted secret ${arg}`); }
    }
    if (area === "variable") { if (act === "set") { s.gh.vars[arg] = String(flags.b || flags.body || ""); return ok(`✓ Created variable ${arg}`); } if (act === "list") return ok(Object.entries(s.gh.vars).map(([k, v]) => `${k}\t${v}`).join("\n")); }
    return fail(`unknown command "${area}" for "gh"`);
  };
  function reviewNote(s, pr) {
    const cs = OD.prChecks(s, pr);
    if (cs.length && cs.every((r) => r.conclusion === "success")) return `\n\n👀 Leo (SRE) reviewed: "Checks are green, looks good to me 👍" ✅ Approved\n💡 Next: gh pr merge --squash --delete-branch`;
    if (cs.length) return `\n\n👀 Leo (SRE) commented: "CI is red, can you take a look? gh run view --log-failed"`;
    return "";
  }
})();
