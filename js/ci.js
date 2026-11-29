// Launch Desk — GitHub Actions: reads .github/workflows from the pushed commit and runs each job in a fresh simulated runner.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;

  // ------------------------------------------------------------------ ${{ expressions }}
  function ctxGet(ctx, path) {
    const parts = path.split(".");
    let v = ctx; for (const p of parts) { if (v == null) return ""; v = v[p]; }
    return v == null ? "" : v;
  }
  function evalExpr(src, ctx) {
    const s = String(src).trim();
    const toks = []; let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "'") { const j = s.indexOf("'", i + 1); toks.push({ v: s.slice(i + 1, j) }); i = j + 1; continue; }
      if (/[=!<>&|]/.test(c)) { const two = s.slice(i, i + 2); if (["==", "!=", "&&", "||", "<=", ">="].includes(two)) { toks.push({ op: two }); i += 2; } else { toks.push({ op: c }); i++; } continue; }
      if (c === "(" || c === ")" || c === ",") { toks.push({ op: c }); i++; continue; }
      const m = /^[\w.\-*]+/.exec(s.slice(i)); if (!m) { i++; continue; }
      i += m[0].length;
      if (s[i] === "(") { // function
        let d = 0, j = i; for (; j < s.length; j++) { if (s[j] === "(") d++; if (s[j] === ")") { d--; if (!d) break; } }
        const args = s.slice(i + 1, j); i = j + 1;
        const fn = m[0];
        const a = splitArgs(args).map((x) => evalExpr(x, ctx));
        toks.push({ v: fn === "success" ? !ctx._failed : fn === "failure" ? !!ctx._failed : fn === "always" ? true : fn === "cancelled" ? false : fn === "contains" ? String(a[0]).includes(a[1]) : fn === "startsWith" ? String(a[0]).startsWith(a[1]) : fn === "endsWith" ? String(a[0]).endsWith(a[1]) : fn === "format" ? String(a[0]).replace(/\{(\d+)\}/g, (_, k) => a[Number(k) + 1]) : fn === "toJSON" ? JSON.stringify(a[0]) : "" });
        continue;
      }
      const w = m[0];
      toks.push({ v: w === "true" ? true : w === "false" ? false : w === "null" ? null : /^\d+$/.test(w) ? Number(w) : ctxGet(ctx, w) });
    }
    let k = 0;
    const prim = () => { const t = toks[k++]; if (!t) return ""; if (t.op === "!") return !prim(); if (t.op === "(") { const v = or(); k++; return v; } return t.v; };
    const cmp = () => { let l = prim(); while (toks[k] && ["==", "!=", "<", ">", "<=", ">="].includes(toks[k].op)) { const op = toks[k++].op, r = prim(); const L = typeof l === "string" ? l.toLowerCase() : l, R = typeof r === "string" ? r.toLowerCase() : r; l = op === "==" ? L == R : op === "!=" ? L != R : op === "<" ? L < R : op === ">" ? L > R : op === "<=" ? L <= R : L >= R; } return l; }; // eslint-disable-line eqeqeq
    const and = () => { let l = cmp(); while (toks[k] && toks[k].op === "&&") { k++; const r = cmp(); l = l && r; } return l; };
    const or = () => { let l = and(); while (toks[k] && toks[k].op === "||") { k++; const r = and(); l = l || r; } return l; };
    return or();
  }
  const splitArgs = (s) => { const out = []; let d = 0, q = false, cur = ""; for (const c of s) { if (c === "'") q = !q; if (!q && c === "(") d++; if (!q && c === ")") d--; if (!q && !d && c === ",") { out.push(cur); cur = ""; continue; } cur += c; } if (cur.trim()) out.push(cur); return out; };
  const subst = (v, ctx) => (typeof v !== "string" ? v : v.replace(/\$\{\{\s*([\s\S]+?)\s*\}\}/g, (_, e) => { const r = evalExpr(e, ctx); return r === true ? "true" : r === false ? "false" : r == null ? "" : String(r); }));
  const cond = (v, ctx) => { if (v === undefined || v === null) return !ctx._failed; if (typeof v === "boolean") return v; const e = String(v).replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, ""); const usesStatus = /\b(success|failure|always|cancelled)\(/.test(e); const r = evalExpr(e, ctx); return usesStatus ? !!r : !ctx._failed && !!r; };

  // ------------------------------------------------------------------ triggers
  function matches(on, event, branch, files, prevFiles) {
    if (!on) return false;
    if (typeof on === "string") on = { [on]: null };
    if (Array.isArray(on)) on = Object.fromEntries(on.map((x) => [x, null]));
    if (!(event in on)) return false;
    const cfg = on[event] || {};
    const brs = event === "pull_request" ? cfg.branches && "main" : branch;
    const wantB = cfg.branches ? [].concat(cfg.branches) : null;
    if (event === "push" && wantB && !wantB.some((b) => OD.globToRe(b).test(branch))) return false;
    if (event === "push" && cfg["branches-ignore"] && [].concat(cfg["branches-ignore"]).some((b) => OD.globToRe(b).test(branch))) return false;
    if (event === "pull_request" && wantB && !wantB.some((b) => OD.globToRe(b).test("main"))) return false;
    void brs;
    if (prevFiles && (cfg.paths || cfg["paths-ignore"])) {
      const changed = Object.keys({ ...files, ...prevFiles }).filter((p) => files[p] !== prevFiles[p]);
      const glob = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
      if (cfg.paths && !changed.some((p) => [].concat(cfg.paths).some((g) => glob(g).test(p)))) return false;
      if (cfg["paths-ignore"] && changed.every((p) => [].concat(cfg["paths-ignore"]).some((g) => glob(g).test(p)))) return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ a runner
  const RUNNER_ROOT = "/home/runner/work/todo/todo";
  const shown = (t) => String(t || "").replaceAll(OD.ROOT, RUNNER_ROOT).replaceAll("dev@macbook", "runner@fv-az1234");
  function newRunner(real) {
    const r = OD.newWorld({ host: "runner", arch: "amd64" });
    r.user = "runner";
    r.aws = real.aws; r.gh = real.gh; r.git = real.git; r.stores = { local: { todos: [] } };
    r.k8s = { ctx: null, objects: {}, helm: {}, events: [], rev: {} };
    r.tick = real.tick;
    r.tools = { node: true, docker: true, aws: true, terraform: false, helm: false, trivy: false, checkov: false, yq: true, kubectl: true, git: true };
    r.cwd = "/home/runner/work";
    FS.mkdir(r, r.cwd);
    return r;
  }
  // Which tools exist on ubuntu-latest out of the box?
  const GATED = { terraform: "terraform", helm: "helm", trivy: "trivy", checkov: "checkov" };

  function awsCanDo(real, roleArn, action) {
    const name = String(roleArn || "").split("/").pop(); const role = real.aws.iam.roles[name];
    if (!role) return false;
    const stmts = [];
    for (const p of Object.values(role.inline || {})) stmts.push(...[].concat(p.Statement || []));
    for (const arn of role.attached || []) { if (/AmazonEC2ContainerRegistryPowerUser|AmazonEC2ContainerRegistryFullAccess|AdministratorAccess/.test(arn)) stmts.push({ Effect: "Allow", Action: "ecr:*", Resource: "*" }); const pol = (real.aws.iam.policies || {})[arn]; if (pol) stmts.push(...[].concat(pol.Statement || [])); }
    return stmts.some((st) => st.Effect !== "Deny" && [].concat(st.Action || []).some((a) => a === "*" || a === action || (a.endsWith("*") && action.startsWith(a.slice(0, -1)))));
  }
  OD.awsCanDo = awsCanDo;

  function trustOk(real, role, sub) {
    const stmts = [].concat((role.trust || {}).Statement || []);
    for (const st of stmts) {
      if (st.Effect !== "Allow") continue;
      const acts = [].concat(st.Action || []);
      if (!acts.includes("sts:AssumeRoleWithWebIdentity")) continue;
      const fed = st.Principal && st.Principal.Federated;
      const prov = fed && real.aws.iam.oidc[fed];
      if (!prov || prov.url !== "token.actions.githubusercontent.com") continue;
      const c = st.Condition || {};
      const all = {}; for (const op of Object.keys(c)) for (const [k, v] of Object.entries(c[op])) all[k] = { op, v: [].concat(v) };
      const aud = all["token.actions.githubusercontent.com:aud"];
      if (aud && !aud.v.includes("sts.amazonaws.com")) continue;
      const sb = all["token.actions.githubusercontent.com:sub"];
      if (!sb) return { ok: true, wide: "no-sub" };
      const hit = sb.v.some((pat) => (sb.op === "StringLike" ? OD.globToRe(pat).test(sub) : pat === sub));
      if (hit) return { ok: true, wide: sb.v.some((p) => /^repo:[^:]+\/\*|^repo:\*|^\*$/.test(p)) ? "wildcard" : null };
    }
    return { ok: false };
  }
  OD.ghTrust = trustOk;

  // run one action step; returns {ok, log, outputs}
  function runAction(r, real, uses, w, job, run, ctx) {
    const [name, ver] = String(uses).split("@");
    const L = [];
    if (!ver) return { ok: false, log: `Error: Unable to resolve action \`${uses}\`, the reference must be pinned: owner/repo@version (e.g. ${name}@v4)` };
    switch (name) {
      case "actions/checkout": {
        const files = OD.filesOf(real, real.git.commits[run.sha].tree);
        for (const [k, v] of Object.entries(files)) FS.write(r, `${OD.ROOT}/${k}`, v);
        r.cwd = OD.ROOT;
        const rawTok = String((w._raw || {}).token || "");
        let token = "GITHUB_TOKEN";
        if (rawTok && !/GITHUB_TOKEN|github\.token/.test(rawTok)) { if (!w.token) return { ok: false, log: "Error: Input required and not supplied: token\n(the secret you referenced is empty: is it set? gh secret list)" }; token = "PAT"; }
        r.runnerGit = { real, branch: run.branch, sha: run.sha, base: real.git.remote[run.branch] || run.sha, token, perms: job._perms };
        return { ok: true, log: `Syncing repository: ${OD.ORG}/${OD.REPO}\nGetting Git version info\nFetching the repository\nDetermining the checkout info\nChecking out the ref\n/usr/bin/git log -1 --format=%H\n${run.sha}` };
      }
      case "actions/setup-node": return { ok: true, log: `Attempting to download ${w["node-version"] || "22"}...\nFound in cache @ /opt/hostedtoolcache/node/${w["node-version"] || "22"}.12.0/x64\nEnvironment details\n  node: v${w["node-version"] || "22"}.12.0\n  npm: 10.9.0` };
      case "actions/cache": case "actions/upload-artifact": case "actions/download-artifact": case "docker/setup-qemu-action": case "github/codeql-action/init": case "github/codeql-action/analyze": return { ok: true, log: "done" };
      case "docker/setup-buildx-action": return { ok: true, log: "Docker info\nBuildx version: v0.29.1\nCreating a new builder instance\nBooting builder\nbuildx: done" };
      case "hashicorp/setup-terraform": r.tools.terraform = true; return { ok: true, log: `Downloading Terraform CLI from https://releases.hashicorp.com/terraform/${w.terraform_version || "1.14.3"}/terraform_${w.terraform_version || "1.14.3"}_linux_amd64.zip\nAdding Terraform to PATH` };
      case "azure/setup-helm": r.tools.helm = true; return { ok: true, log: "Downloading helm v3.19.0\nHelm tool version: v3.19.0" };
      case "aws-actions/configure-aws-credentials": {
        const region = w["aws-region"];
        if (!region) return { ok: false, log: "Error: Input required and not supplied: aws-region" };
        if (w["role-to-assume"]) {
          if ((job._perms || {})["id-token"] !== "write") return { ok: false, log: "It looks like you might be trying to authenticate with OIDC. Did you mean to set the `id-token` permission? If you are not trying to authenticate with OIDC and the action is working successfully, you can ignore this message.\nError: Credentials could not be loaded, please check your action inputs: Could not load credentials from any providers\n\n(Add to the job or workflow:\n  permissions:\n    id-token: write\n    contents: read)" };
          const roleName = String(w["role-to-assume"]).split("/").pop(); const role = real.aws.iam.roles[roleName];
          const sub = run.event === "pull_request" ? `repo:${OD.ORG}/${OD.REPO}:pull_request` : `repo:${OD.ORG}/${OD.REPO}:ref:refs/heads/${run.branch}`;
          if (!role || !role.trust) return { ok: false, log: `Error: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity\n(no role called ${roleName}: did you terraform apply it? Is the ARN right?)` };
          const t = trustOk(real, role, sub);
          if (!t.ok) return { ok: false, log: `Error: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity\n(The role's trust policy doesn't allow this token. GitHub sent sub = "${sub}". Check the Principal is the GitHub OIDC provider, aud = sts.amazonaws.com, and sub matches.)` };
          r.env.AWS_ROLE_ARN = w["role-to-assume"]; r.env.AWS_REGION = region; r.env.AWS_DEFAULT_REGION = region; run.oidc = { role: roleName, wide: t.wide, sub };
          return { ok: true, log: `Assuming role with OIDC\nAuthenticated as assumedRoleId AROA${OD.hash(roleName).toUpperCase()}:GitHubActions` };
        }
        if (w["aws-access-key-id"]) { if (!w["aws-access-key-id"] || !w["aws-secret-access-key"]) return { ok: false, log: "Error: Credentials could not be loaded, please check your action inputs: Could not load credentials from any providers\n(the secrets are empty)" }; r.env.AWS_ACCESS_KEY_ID = "AKIA…"; r.env.AWS_REGION = region; run.longLivedKeys = true; r.awsAdmin = true; return { ok: true, log: "Proceeding with IAM user credentials" }; }
        if (w._raw && w._raw["aws-access-key-id"]) return { ok: false, log: "Error: Credentials could not be loaded, please check your action inputs: Could not load credentials from any providers\n(secrets.AWS_ACCESS_KEY_ID is empty: no such secret)" };
        return { ok: false, log: "Error: Credentials could not be loaded, please check your action inputs: Could not load credentials from any providers" };
      }
      case "aws-actions/amazon-ecr-login": {
        if (!r.env.AWS_ROLE_ARN && !r.env.AWS_ACCESS_KEY_ID) return { ok: false, log: "Error: Could not login: Credentials could not be loaded, please check your action inputs\n(run aws-actions/configure-aws-credentials first)" };
        if (r.env.AWS_ROLE_ARN && !awsCanDo(real, r.env.AWS_ROLE_ARN, "ecr:GetAuthorizationToken")) return { ok: false, log: `Error: User: arn:aws:sts::${OD.ACCT}:assumed-role/${r.env.AWS_ROLE_ARN.split("/").pop()}/GitHubActions is not authorized to perform: ecr:GetAuthorizationToken on resource: * because no identity-based policy allows the ecr:GetAuthorizationToken action` };
        r.docker.logins[OD.ECR] = true;
        return { ok: true, log: `Logging into registry ${OD.ECR}`, outputs: { registry: OD.ECR } };
      }
      case "docker/login-action": { if (/amazonaws\.com/.test(w.registry || "") && !r.env.AWS_ROLE_ARN && !r.env.AWS_ACCESS_KEY_ID) return { ok: false, log: "Error: Cannot perform an interactive login" }; r.docker.logins[w.registry || "docker.io"] = true; return { ok: true, log: "Login Succeeded!" }; }
      case "docker/build-push-action": {
        const tags = String(w.tags || "").split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
        const ctxDir = FS.norm(r, w.context || ".", OD.ROOT);
        const b = OD.dockerBuild(r, { dir: ctxDir, file: w.file ? FS.norm(r, w.file, OD.ROOT) : null, tags, platform: w.platforms });
        if (!b.ok) return { ok: false, log: b.log.join("\n") };
        OD.addImage(r, b.image, tags.map((t) => (t.lastIndexOf(":") > t.lastIndexOf("/") ? t : t + ":latest")));
        const logs = [...b.log];
        if (String(w.push) === "true") for (const t of tags) { const p = OD.DOCKER.push(r, [t]); logs.push(p.out); if (p.code) return { ok: false, log: logs.join("\n") }; }
        return { ok: true, log: logs.join("\n"), outputs: { imageid: "sha256:" + b.image.id, digest: "sha256:" + OD.sha(b.image.id) } };
      }
      case "aquasecurity/trivy-action": {
        const ref = w["image-ref"]; if (!ref) { if (w["scan-type"] === "config" || w["scan-type"] === "fs") return { ok: true, log: "Tests: 27 (SUCCESSES: 26, FAILURES: 1)" }; return { ok: false, log: "Error: image-ref is required for image scans" }; }
        const res = C.trivy(r, ["image", ...(w.severity ? ["--severity", w.severity] : []), ...(w["exit-code"] ? ["--exit-code", String(w["exit-code"])] : []), ...(String(w["ignore-unfixed"]) === "true" ? ["--ignore-unfixed"] : []), ref]);
        return { ok: !res.code, log: res.out + (res.code ? `\nError: Process completed with exit code ${res.code}.` : "") };
      }
      case "bridgecrewio/checkov-action": return { ok: true, log: CHECKOV(String(w.soft_fail) === "true") };
      case "stefanzweifel/git-auto-commit-action": {
        const g1 = C.git(r, ["add", "-A"]); void g1;
        const cm = C.git(r, ["commit", "-m", w.commit_message || "Apply automatic changes"]); if (cm.code) return { ok: true, log: "Working tree clean. Nothing to commit." };
        const p = C.git(r, ["push", "origin", run.branch]); return { ok: !p.code, log: cm.out + "\n" + p.out };
      }
      default:
        if (/^\.\//.test(name)) return { ok: false, log: `Error: Can't find 'action.yml' under '${RUNNER_ROOT}/${name.slice(2)}'. (Local actions aren't simulated.)` };
        return { ok: false, log: `Error: Unable to resolve action \`${uses}\`, repository not found\n(The simulator knows: actions/checkout, actions/setup-node, docker/setup-buildx-action, docker/login-action, docker/build-push-action, aws-actions/configure-aws-credentials, aws-actions/amazon-ecr-login, aquasecurity/trivy-action, hashicorp/setup-terraform, bridgecrewio/checkov-action, azure/setup-helm, stefanzweifel/git-auto-commit-action)` };
    }
  }
  const CHECKOV = (soft) => `       _               _\n   ___| |__   ___  ___| | _______   __\n  / __| '_ \\ / _ \\/ __| |/ / _ \\ \\ / /\n | (__| | | |  __/ (__|   < (_) \\ V /\n  \\___|_| |_|\\___|\\___|_|\\_\\___/ \\_/\n\nterraform scan results:\n\nPassed checks: 41, Failed checks: 3, Skipped checks: 0\n\nCheck: CKV_AWS_39: "Ensure Amazon EKS public endpoint disabled"\n\tFAILED for resource: module.eks.aws_eks_cluster.this\nCheck: CKV_AWS_144: "Ensure that S3 bucket has cross-region replication enabled"\n\tFAILED for resource: aws_s3_bucket.state\nCheck: CKV_AWS_136: "Ensure that ECR repositories are encrypted using KMS"\n\tFAILED for resource: aws_ecr_repository.todo\n${soft ? "\n(soft_fail: findings are reported, the step still passes)" : ""}`;
  C.checkov = (s, a) => (s.host === "runner" && !s.tools.checkov ? fail("checkov: command not found\n(pip install checkov first)", 127) : { out: CHECKOV(a.includes("--soft-fail")), code: a.includes("--soft-fail") ? 0 : 1 });
  C.pip = C.pip3 = (s, a) => { if (a.includes("checkov")) { if (s.tools) s.tools.checkov = true; return ok("Successfully installed checkov-3.2.470"); } return ok("Successfully installed"); };
  C.make = (s, a) => fail(`make: *** No rule to make target '${a[0] || ""}'.  Stop.\n(no Makefile yet)`);

  // run one `run:` script line by line, like bash -e
  function runScript(r, script, env, wd) {
    const lines = []; let buf = "";
    for (const raw of String(script).split("\n")) { if (/\\\s*$/.test(raw)) { buf += raw.replace(/\\\s*$/, " "); continue; } buf += raw; if (buf.trim()) lines.push(buf.trim()); buf = ""; }
    if (buf.trim()) lines.push(buf.trim());
    const L = [];
    const saveCwd = r.cwd;
    if (wd) { const d = FS.norm(r, wd, OD.ROOT); if (!FS.isDir(r, d)) return { ok: false, log: `Error: An error occurred trying to start process '/usr/bin/bash' with working directory '${RUNNER_ROOT}/${wd}'. No such file or directory` }; r.cwd = d; }
    Object.assign(r.env, env);
    for (const line of lines) {
      L.push(`\x1bg$ ${line}\x1b0`);
      const first = line.split(/\s+/)[0];
      if (GATED[first] && !r.tools[first]) { L.push(`/home/runner/work/_temp/${OD.hash(line).slice(0, 8)}.sh: line 1: ${first}: command not found`, `Error: Process completed with exit code 127.`); r.cwd = saveCwd; return { ok: false, log: L.join("\n"), hint: first === "terraform" ? "add uses: hashicorp/setup-terraform@v3 before this step" : first === "helm" ? "add uses: azure/setup-helm@v4 before this step" : `install ${first} first` }; }
      const res = OD.execLine(r, line);
      if (res.out) L.push(shown(res.out));
      if (res.code) { L.push(`Error: Process completed with exit code ${res.code}.`); r.cwd = saveCwd; return { ok: false, log: L.join("\n") }; }
    }
    r.cwd = wd ? saveCwd : r.cwd;
    return { ok: true, log: L.join("\n") };
  }

  // ------------------------------------------------------------------ trigger + run
  OD.ciTrigger = (real, event, branch, sha, extra = {}, depth = 0) => {
    if (!sha || !real.git.commits[sha]) return [];
    const files = OD.filesOf(real, real.git.commits[sha].tree);
    const prevSha = event === "pull_request" ? (extra.pr && extra.pr.base) : real.git.commits[sha].parent;
    const prev = prevSha && real.git.commits[prevSha] ? OD.filesOf(real, real.git.commits[prevSha].tree) : null;
    const wfs = Object.keys(files).filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).sort();
    const runs = [];
    const msg = real.git.commits[sha].msg || "";
    for (const f of wfs) {
      if (extra.only && !f.endsWith(extra.only) && extra.only !== undefined && !String(extra.only).includes("/")) { /* filter by file name */ if (!f.endsWith("/" + extra.only)) continue; }
      let wf;
      try { wf = window.jsyaml.load(files[f]) || {}; } catch (e) { runs.push(record(real, { name: f.split("/").pop(), file: f, event, branch, sha, title: msg.split("\n")[0], conclusion: "failure", jobs: [{ name: "(workflow file)", conclusion: "failure", steps: [{ name: "Parse workflow", conclusion: "failure", log: `Invalid workflow file: ${f}#L${(e.mark && e.mark.line + 1) || 1}\n${e.reason || e.message}` }] }], annotations: [`X Invalid workflow file: ${f}: ${e.reason || e.message}`] })); continue; }
      const on = wf.on ?? wf[true];
      if (!on) { runs.push(record(real, { name: wf.name || f.split("/").pop(), file: f, event, branch, sha, title: msg, conclusion: "failure", jobs: [{ name: "(workflow file)", conclusion: "failure", steps: [{ name: "Parse workflow", conclusion: "failure", log: `Invalid workflow file: ${f}\nNo 'on' trigger: a workflow needs on: push / pull_request / workflow_dispatch` }] }] })); continue; }
      if (!matches(on, event, branch, files, prev)) continue;
      if (event === "push" && /\[(skip ci|ci skip|no ci|skip actions)\]/i.test(msg)) continue;
      if (!wf.jobs || typeof wf.jobs !== "object") { runs.push(record(real, { name: wf.name || f, file: f, event, branch, sha, title: msg, conclusion: "failure", jobs: [{ name: "(workflow file)", conclusion: "failure", steps: [{ name: "Parse workflow", conclusion: "failure", log: "Invalid workflow file: 'jobs' is required" }] }] })); continue; }
      runs.push(runWorkflow(real, wf, f, event, branch, sha, extra, depth));
    }
    return runs;
  };
  function record(real, run) {
    real.gh.n = (real.gh.n || real.gh.runs.length) + 1;
    run.id = 18800000000 + real.gh.n * 7 + 3; run.tick = real.tick;
    for (const j of run.jobs) for (const st of j.steps) if (st.log && st.log.length > 2500) st.log = st.log.slice(0, 600) + "\n…\n" + st.log.slice(-1800);
    real.gh.runs.push(run);
    if (real.gh.runs.length > 20) real.gh.runs.splice(0, real.gh.runs.length - 20);
    return run;
  }
  function runWorkflow(real, wf, file, event, branch, sha, extra, depth) {
    const run = { name: wf.name || file.split("/").pop(), file, event, branch, sha, title: (real.git.commits[sha].msg || "").split("\n")[0], jobs: [], pr: extra.pr ? extra.pr.number : null, actor: real.git.commits[sha].author === "github-actions[bot]" ? "listly-deploy-bot" : "dev", annotations: [] };
    const order = []; const jobs = wf.jobs; const seen = new Set();
    const visit = (k, stack = []) => { if (seen.has(k)) return; if (stack.includes(k)) throw new Error("cycle"); for (const n of [].concat((jobs[k] || {}).needs || [])) { if (!jobs[n]) throw new Error(`Job '${k}' depends on unknown job '${n}'.`); visit(n, [...stack, k]); } seen.add(k); order.push(k); };
    try { for (const k of Object.keys(jobs)) visit(k); } catch (e) { run.conclusion = "failure"; run.jobs.push({ name: "(workflow file)", conclusion: "failure", steps: [{ name: "Parse workflow", conclusion: "failure", log: `Invalid workflow file: ${file}\n${e.message}` }] }); return record(real, run); }
    const results = {};
    const baseCtx = { github: { sha, ref: `refs/heads/${event === "pull_request" ? branch : branch}`, ref_name: branch, head_ref: event === "pull_request" ? branch : "", base_ref: event === "pull_request" ? "main" : "", event_name: event, repository: `${OD.ORG}/${OD.REPO}`, repository_owner: OD.ORG, actor: run.actor, run_number: String(real.gh.runs.length + 1), workspace: RUNNER_ROOT, server_url: "https://github.com", event: { pull_request: extra.pr ? { number: extra.pr.number, title: extra.pr.title } : undefined } }, secrets: Object.fromEntries(real.gh.secrets.map((x) => [x.name, x.value])), vars: real.gh.vars, runner: { os: "Linux", arch: "X64", temp: "/home/runner/work/_temp" } };
    baseCtx.secrets.GITHUB_TOKEN = "ghs_simulated";
    if (event === "pull_request") baseCtx.github.ref = `refs/pull/${extra.pr ? extra.pr.number : 1}/merge`;
    const pushes = [];
    for (const k of order) {
      const j = jobs[k] || {};
      const J = { name: j.name ? subst(j.name, baseCtx) : k, id: k, steps: [], conclusion: "success", secs: 20 };
      run.jobs.push(J);
      const needs = [].concat(j.needs || []);
      const needCtx = Object.fromEntries(needs.map((n) => [n, { result: results[n] ? results[n].conclusion : "skipped", outputs: results[n] ? results[n].outputs : {} }]));
      const ctx = { ...baseCtx, env: { ...(wf.env || {}), ...(j.env || {}) }, needs: needCtx, steps: {}, _failed: needs.some((n) => !results[n] || results[n].conclusion !== "success") };
      if (j.if !== undefined ? !cond(j.if, ctx) : ctx._failed) { J.conclusion = "skipped"; results[k] = { conclusion: "skipped", outputs: {} }; continue; }
      ctx._failed = false;
      if (!j["runs-on"]) { J.conclusion = "failure"; J.steps.push({ name: "Set up job", conclusion: "failure", log: `Invalid workflow file: The job '${k}' is missing 'runs-on'.` }); results[k] = { conclusion: "failure", outputs: {} }; continue; }
      if (j.strategy && j.strategy.matrix) run.annotations.push(`(simulator: ${k} ran once instead of once per matrix entry)`);
      const perms = j.permissions !== undefined ? j.permissions : wf.permissions !== undefined ? wf.permissions : { contents: "read" };
      const P = perms === "write-all" ? { contents: "write", "id-token": "write", packages: "write" } : perms === "read-all" ? { contents: "read" } : perms || {};
      const r = newRunner(real);
      const jobCtx = { _perms: P };
      J.steps.push({ name: "Set up job", conclusion: "success", log: `Current runner version: '2.329.0'\nOperating System\n  Ubuntu 24.04.3 LTS\nRunner Image: ubuntu-24.04\nGITHUB_TOKEN Permissions\n${Object.entries(P).map(([a2, b2]) => `  ${a2}: ${b2}`).join("\n") || "  (none)"}` });
      const steps = j.steps || [];
      if (!Array.isArray(steps) || !steps.length) { J.conclusion = "failure"; J.steps.push({ name: "Set up job", conclusion: "failure", log: `Invalid workflow file: The job '${k}' has no steps.` }); results[k] = { conclusion: "failure", outputs: {} }; continue; }
      for (const [i, st] of steps.entries()) {
        const sname = subst(st.name || (st.uses ? `Run ${st.uses}` : `Run ${String(st.run || "").split("\n")[0].slice(0, 60)}`), ctx);
        const S = { name: sname, conclusion: "success", log: "" };
        J.steps.push(S);
        if (!cond(st.if, ctx)) { S.conclusion = "skipped"; continue; }
        const env = {}; for (const [ek, evv] of Object.entries({ ...(wf.env || {}), ...(j.env || {}), ...(st.env || {}) })) env[ek] = subst(String(evv), ctx);
        ctx.env = { ...ctx.env, ...env };
        let res;
        if (st.uses) {
          const w = {}; const raw = st.with || {};
          for (const [wk, wv] of Object.entries(raw)) w[wk] = subst(typeof wv === "string" ? wv : String(wv), ctx);
          w._raw = raw;
          res = runAction(r, real, st.uses, w, jobCtx, run, ctx);
        } else if (st.run !== undefined) {
          const out = "/home/runner/work/_temp/_github_output"; FS.write(r, out, "");
          r.env.GITHUB_OUTPUT = out; r.env.GITHUB_SHA = sha; r.env.GITHUB_REF_NAME = branch; r.env.GITHUB_ENV = "/home/runner/work/_temp/_github_env";
          const wd = st["working-directory"] || OD.get(j, "defaults.run.working-directory") || OD.get(wf, "defaults.run.working-directory");
          if (!FS.isDir(r, OD.ROOT)) { res = { ok: false, log: `\x1bg$ ${String(st.run).split("\n")[0]}\x1b0\n${String(st.run).split(/\s/)[0]}: no such file or directory, or the repository files aren't there.\n(Every job starts on an empty machine. Add uses: actions/checkout@v4 as the first step.)` }; }
          else res = runScript(r, subst(String(st.run), ctx), env, wd);
          const o = FS.read(r, out) || ""; res.outputs = {}; for (const l of o.split("\n")) { const m = /^([\w-]+)=(.*)$/.exec(l); if (m) res.outputs[m[1]] = m[2]; }
          const ge = FS.read(r, "/home/runner/work/_temp/_github_env") || ""; for (const l of ge.split("\n")) { const m = /^([\w-]+)=(.*)$/.exec(l); if (m) { r.env[m[1]] = m[2]; ctx.env[m[1]] = m[2]; } }
          if (/npm (ci|install)/.test(String(st.run)) && !FS.isDir(r, OD.ROOT)) res.ok = false;
        } else res = { ok: false, log: "Invalid workflow file: every step needs either uses: or run:" };
        S.log = res.log + (res.hint ? `\n\n💡 ${res.hint}` : "");
        if (st.id) ctx.steps[st.id] = { outputs: res.outputs || {}, outcome: res.ok ? "success" : "failure", conclusion: res.ok || st["continue-on-error"] ? "success" : "failure" };
        if (!res.ok) { S.conclusion = "failure"; if (!st["continue-on-error"]) { ctx._failed = true; J.conclusion = "failure"; } }
        void i;
      }
      if (r.runnerGit && r.runnerGit.pushed) pushes.push(...r.runnerGit.pushed.map((p) => ({ ...p, token: r.runnerGit.token })));
      const outs = {}; for (const [ok2, ov] of Object.entries(j.outputs || {})) outs[ok2] = subst(String(ov), ctx);
      results[k] = { conclusion: J.conclusion, outputs: outs };
      J.steps.push({ name: "Complete job", conclusion: "success", log: "Cleaning up orphan processes" });
    }
    run.conclusion = run.jobs.every((x) => x.conclusion !== "failure") ? "success" : "failure";
    for (const x of run.jobs) if (x.conclusion === "failure") { const st = x.steps.find((y) => y.conclusion === "failure"); run.annotations.push(`X ${x.name}: ${st ? st.name : ""}`); }
    record(real, run);
    // a push made from inside CI with a personal token starts new workflows (GITHUB_TOKEN pushes don't)
    for (const p of pushes) {
      if (p.token !== "PAT") continue;
      if (depth >= 2) { run.loop = true; run.annotations.push("⚠ This workflow keeps triggering itself: each run pushes a commit, which starts another run. Add [skip ci] to the bot's commit message (or paths-ignore the file it changes)."); real.gh.loop = true; continue; }
      const next = OD.ciTrigger(real, "push", p.br, p.sha, {}, depth + 1);
      run.chained = (run.chained || []).concat(next.map((x) => x.id));
      if (next.some((x) => x.loop || x.chained)) { run.loop = true; real.gh.loop = true; }
    }
    return run;
  }
  OD.ciSummary = (r) => `${r.conclusion === "success" ? "\x1bg✓" : "\x1br✗"} GitHub Actions · ${r.name} (${r.event} on ${r.branch}) #${r.id} ${r.conclusion === "success" ? "passed" : "failed"}\x1b0${r.conclusion !== "success" ? `\n   → gh run view ${r.id} --log-failed` : ""}${r.loop ? "\n\x1br   ⚠ CI is triggering itself in a loop (see gh run view " + r.id + ")\x1b0" : ""}`;
})();
