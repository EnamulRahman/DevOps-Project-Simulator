// Launch Desk — a small Go-template engine (the language Helm charts are written in), plus chart loading and rendering.
(() => {
  "use strict";
  const OD = window.OD, FS = OD.fs;
  class TplError extends Error { constructor(msg, file, line) { super(msg); this.file = file; this.line = line; } }
  OD.TplError = TplError;

  // ------------------------------------------------------------------ lexing {{ actions }} out of text
  function scan(src, file) {
    const out = []; let i = 0, line = 1;
    while (i < src.length) {
      const j = src.indexOf("{{", i);
      if (j < 0) { out.push({ t: "text", v: src.slice(i), line }); break; }
      if (j > i) out.push({ t: "text", v: src.slice(i, j), line });
      line += (src.slice(i, j).match(/\n/g) || []).length;
      const k = src.indexOf("}}", j);
      if (k < 0) throw new TplError(`template: ${file}:${line}: unclosed action`, file, line);
      let inner = src.slice(j + 2, k);
      const lt = inner.startsWith("-") && /^-\s/.test(inner), rt = /\s-$/.test(inner);
      if (lt) inner = inner.slice(1); if (rt) inner = inner.slice(0, -1);
      out.push({ t: "act", v: inner.trim(), lt, rt, line });
      line += (inner.match(/\n/g) || []).length;
      i = k + 2;
    }
    // whitespace trimming
    for (let n = 0; n < out.length; n++) {
      const x = out[n];
      if (x.t !== "act") continue;
      if (x.lt && out[n - 1] && out[n - 1].t === "text") out[n - 1].v = out[n - 1].v.replace(/\s+$/, "");
      if (x.rt && out[n + 1] && out[n + 1].t === "text") out[n + 1].v = out[n + 1].v.replace(/^\s+/, "");
    }
    return out;
  }

  // ------------------------------------------------------------------ parse into a tree
  const KW = /^(if|else|end|range|with|define|template|include|block)\b/;
  function parse(tokens, file) {
    let i = 0;
    const defines = {};
    function list(stopAt) {
      const nodes = [];
      while (i < tokens.length) {
        const t = tokens[i];
        if (t.t === "text") { nodes.push({ k: "text", v: t.v }); i++; continue; }
        const v = t.v;
        if (v.startsWith("/*")) { i++; continue; }
        const kw = (KW.exec(v) || [])[1];
        if (kw === "end" || kw === "else") { if (!stopAt) throw new TplError(`template: ${file}:${t.line}: unexpected {{${kw}}}`, file, t.line); return { nodes, stop: t }; }
        i++;
        if (kw === "if" || kw === "with" || kw === "range") {
          const node = { k: kw, pipe: pipe(v.slice(kw.length).trim(), t), line: t.line, branches: [] };
          let cur = { cond: node.pipe, body: null };
          for (;;) {
            const r = list(true);
            cur.body = r.nodes; node.branches.push(cur);
            if (!r.stop) throw new TplError(`template: ${file}:${t.line}: unexpected EOF (missing {{ end }} for this {{ ${kw} }})`, file, t.line);
            i++;
            const sv = r.stop.v;
            if (/^end\b/.test(sv)) break;
            const rest = sv.slice(4).trim();
            if (rest.startsWith("if ")) cur = { cond: pipe(rest.slice(3).trim(), r.stop), body: null };
            else cur = { cond: null, body: null };
          }
          nodes.push(node); continue;
        }
        if (kw === "define") {
          const name = /^define\s+"([^"]+)"/.exec(v); if (!name) throw new TplError(`template: ${file}:${t.line}: define needs a quoted name`, file, t.line);
          const r = list(true); if (!r.stop || !/^end/.test(r.stop.v)) throw new TplError(`template: ${file}:${t.line}: unexpected EOF in define`, file, t.line); i++;
          defines[name[1]] = r.nodes; continue;
        }
        if (kw === "template") { const m = /^template\s+"([^"]+)"\s*(.*)$/.exec(v); nodes.push({ k: "call", name: m[1], arg: m[2] ? pipe(m[2], t) : null }); continue; }
        nodes.push({ k: "act", pipe: pipe(v, t), line: t.line });
      }
      return { nodes, stop: null };
    }
    function pipe(src, t) {
      // optional variable declaration: $x := ...   or  $k, $v := ...
      let decl = null;
      const m = /^(\$\w+)(?:\s*,\s*(\$\w+))?\s*:?=\s*(.*)$/s.exec(src);
      if (m) { decl = m[2] ? [m[1], m[2]] : [m[1]]; src = m[3]; }
      const cmds = splitTop(src, "|").map((c) => cmd(c.trim(), t));
      return { decl, cmds };
    }
    function splitTop(s, ch) { const out = []; let d = 0, q = null, cur = ""; for (let k = 0; k < s.length; k++) { const c = s[k]; if (q) { cur += c; if (c === q && s[k - 1] !== "\\") q = null; continue; } if (c === '"' || c === "`") { q = c; cur += c; continue; } if (c === "(") d++; if (c === ")") d--; if (c === ch && d === 0) { out.push(cur); cur = ""; continue; } cur += c; } out.push(cur); return out; }
    function cmd(src, t) {
      const args = []; let k = 0;
      while (k < src.length) {
        const c = src[k];
        if (/\s/.test(c)) { k++; continue; }
        if (c === '"') { let j = k + 1, v = ""; while (j < src.length && src[j] !== '"') { if (src[j] === "\\") { v += { n: "\n", t: "\t" }[src[j + 1]] ?? src[j + 1]; j += 2; continue; } v += src[j++]; } args.push({ k: "lit", v }); k = j + 1; continue; }
        if (c === "`") { const j = src.indexOf("`", k + 1); args.push({ k: "lit", v: src.slice(k + 1, j) }); k = j + 1; continue; }
        if (c === "(") { let d = 1, j = k + 1; while (j < src.length && d) { if (src[j] === "(") d++; else if (src[j] === ")") d--; j++; } const inner = src.slice(k + 1, j - 1); args.push({ k: "sub", p: pipe(inner, t) }); k = j; let m2; if ((m2 = /^(\.[\w.]+)/.exec(src.slice(k)))) { args[args.length - 1] = { k: "chain", base: args[args.length - 1], path: m2[1].slice(1).split(".") }; k += m2[1].length; } continue; }
        const w = /^[^\s()]+/.exec(src.slice(k))[0]; k += w.length;
        if (/^-?\d+(\.\d+)?$/.test(w)) args.push({ k: "lit", v: Number(w) });
        else if (w === "true" || w === "false") args.push({ k: "lit", v: w === "true" });
        else if (w === "nil") args.push({ k: "lit", v: null });
        else if (w === ".") args.push({ k: "dot", path: [] });
        else if (w.startsWith(".")) args.push({ k: "dot", path: w.slice(1).split(".") });
        else if (w.startsWith("$")) { const [v, ...p] = w.split("."); args.push({ k: "var", name: v, path: p }); }
        else args.push({ k: "fn", name: w });
      }
      return { args, line: t.line };
    }
    const tree = list(false).nodes;
    return { tree, defines };
  }

  // ------------------------------------------------------------------ evaluation
  const truthy = (v) => !(v === undefined || v === null || v === false || v === 0 || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && v && !Array.isArray(v) && !Object.keys(v).length));
  const toYaml = (v) => (v === undefined || v === null ? "null" : window.jsyaml.dump(v, { lineWidth: 1000, noRefs: true }).replace(/\n$/, ""));
  const indent = (n, s) => String(s ?? "").split("\n").map((l) => " ".repeat(n) + l).join("\n");
  const str = (v) => (v === undefined || v === null ? "" : typeof v === "object" ? (Array.isArray(v) ? `[${v.map(str).join(" ")}]` : `map[${Object.entries(v).map(([k, x]) => `${k}:${str(x)}`).join(" ")}]`) : String(v));

  function render(tree, ctx, dot, vars, env) {
    let out = "";
    for (const n of tree) {
      if (n.k === "text") { out += n.v; continue; }
      if (n.k === "act") { const v = runPipe(n.pipe, ctx, dot, vars, env); if (!n.pipe.decl) out += str(v); continue; }
      if (n.k === "call") { const body = env.defines[n.name]; if (!body) throw new TplError(`template: no template "${n.name}" associated with template`, ctx.file, 0); out += render(body, ctx, n.arg ? runPipe(n.arg, ctx, dot, vars, env) : null, { ...vars }, env); continue; }
      if (n.k === "if") { for (const b of n.branches) { if (!b.cond || truthy(runPipe(b.cond, ctx, dot, vars, env))) { out += render(b.body, ctx, dot, vars, env); break; } } continue; }
      if (n.k === "with") { const v = runPipe(n.branches[0].cond, ctx, dot, vars, env); if (truthy(v)) out += render(n.branches[0].body, ctx, v, vars, env); else if (n.branches[1]) out += render(n.branches[1].body, ctx, dot, vars, env); continue; }
      if (n.k === "range") {
        const p = n.branches[0].cond, v = runPipe({ ...p, decl: null }, ctx, dot, vars, env);
        const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : v && typeof v === "object" ? Object.keys(v).sort().map((k) => [k, v[k]]) : typeof v === "number" ? Array.from({ length: v }, (_, i) => [i, i]) : [];
        if (!entries.length && n.branches[1]) { out += render(n.branches[1].body, ctx, dot, vars, env); continue; }
        for (const [k, x] of entries) { const nv = { ...vars }; if (p.decl) { if (p.decl.length === 2) { nv[p.decl[0]] = k; nv[p.decl[1]] = x; } else nv[p.decl[0]] = x; } out += render(n.branches[0].body, ctx, x, nv, env); }
      }
    }
    return out;
  }
  function runPipe(p, ctx, dot, vars, env) {
    let prev; let first = true;
    for (const c of p.cmds) { prev = runCmd(c, ctx, dot, vars, env, first ? undefined : prev, !first); first = false; }
    if (p.decl) vars[p.decl[0]] = prev;
    return prev;
  }
  const field = (base, path, ctx, line) => { let v = base; for (const k of path) { if (k === "") continue; if (v === undefined || v === null) return undefined; if (typeof v !== "object") throw new TplError(`template: ${ctx.file}:${line}: can't evaluate field ${k} in type ${typeof v}`, ctx.file, line); v = v[k]; } return v; };
  function argVal(a, ctx, dot, vars, env, line) {
    if (a.k === "lit") return a.v;
    if (a.k === "dot") return field(dot, a.path, ctx, line);
    if (a.k === "var") { if (a.name === "$") return field(env.root, a.path, ctx, line); if (!(a.name in vars)) throw new TplError(`template: ${ctx.file}:${line}: undefined variable "${a.name}"`, ctx.file, line); return field(vars[a.name], a.path, ctx, line); }
    if (a.k === "sub") return runPipe(a.p, ctx, dot, { ...vars }, env);
    if (a.k === "chain") return field(argVal(a.base, ctx, dot, vars, env, line), a.path, ctx, line);
    if (a.k === "fn") return callFn(a.name, [], ctx, dot, vars, env, line);
  }
  function runCmd(c, ctx, dot, vars, env, piped, hasPiped) {
    const [head, ...rest] = c.args;
    if (!head) return piped;
    if (head.k !== "fn") { if (rest.length) throw new TplError(`template: ${ctx.file}:${c.line}: can't give argument to non-function ${head.k === "dot" ? "." + head.path.join(".") : "value"}`, ctx.file, c.line); return argVal(head, ctx, dot, vars, env, c.line); }
    const args = rest.map((a) => argVal(a, ctx, dot, vars, env, c.line));
    if (hasPiped) args.push(piped);
    return callFn(head.name, args, ctx, dot, vars, env, c.line);
  }
  function callFn(name, a, ctx, dot, vars, env, line) {
    const F = {
      default: () => (truthy(a[1]) ? a[1] : a[0]), quote: () => a.map((x) => JSON.stringify(str(x))).join(" "), squote: () => a.map((x) => `'${str(x)}'`).join(" "),
      nindent: () => "\n" + indent(a[0], a[1]), indent: () => indent(a[0], a[1]), toYaml: () => toYaml(a[0]), toJson: () => JSON.stringify(a[0]), toString: () => str(a[0]),
      include: () => { const body = env.defines[a[0]]; if (!body) throw new TplError(`template: ${ctx.file}:${line}: error calling include: template: no template "${a[0]}" associated with template "gotpl"`, ctx.file, line); return render(body, ctx, a[1], {}, env); },
      required: () => { if (!truthy(a[1]) && a[1] !== false && a[1] !== 0) throw new TplError(`execution error at (${ctx.file}:${line}): ${a[0]}`, ctx.file, line); return a[1]; },
      fail: () => { throw new TplError(`execution error at (${ctx.file}:${line}): ${a[0]}`, ctx.file, line); },
      printf: () => { let i = 1; return String(a[0]).replace(/%[-\d]*[sdvq]/g, (m) => (m.endsWith("q") ? JSON.stringify(str(a[i++])) : str(a[i++]))); }, print: () => a.map(str).join(""),
      upper: () => str(a[0]).toUpperCase(), lower: () => str(a[0]).toLowerCase(), title: () => str(a[0]).replace(/\b\w/g, (c) => c.toUpperCase()), trim: () => str(a[0]).trim(),
      trunc: () => (a[0] >= 0 ? str(a[1]).slice(0, a[0]) : str(a[1]).slice(a[0])), trimSuffix: () => (str(a[1]).endsWith(a[0]) ? str(a[1]).slice(0, -a[0].length || undefined) : str(a[1])), trimPrefix: () => (str(a[1]).startsWith(a[0]) ? str(a[1]).slice(a[0].length) : str(a[1])),
      replace: () => str(a[2]).split(a[0]).join(a[1]), contains: () => str(a[1]).includes(a[0]), hasPrefix: () => str(a[1]).startsWith(a[0]), hasSuffix: () => str(a[1]).endsWith(a[0]),
      eq: () => a.slice(1).some((x) => x === a[0]), ne: () => a[0] !== a[1], lt: () => a[0] < a[1], gt: () => a[0] > a[1], le: () => a[0] <= a[1], ge: () => a[0] >= a[1],
      and: () => a.reduce((x, y) => (truthy(x) ? y : x)), or: () => a.find(truthy) ?? a[a.length - 1], not: () => !truthy(a[0]), empty: () => !truthy(a[0]), len: () => (a[0] == null ? 0 : typeof a[0] === "object" ? Object.keys(a[0]).length : String(a[0]).length),
      list: () => a, dict: () => { const o = {}; for (let i = 0; i < a.length; i += 2) o[a[i]] = a[i + 1]; return o; }, int: () => parseInt(a[0], 10) || 0, int64: () => parseInt(a[0], 10) || 0, float64: () => Number(a[0]),
      b64enc: () => (typeof btoa === "function" ? btoa(str(a[0])) : str(a[0])), sha256sum: () => OD.sha(str(a[0])), merge: () => Object.assign({}, ...a.slice().reverse()), hasKey: () => !!a[0] && Object.hasOwn(a[0], a[1]),
      ternary: () => (truthy(a[2]) ? a[0] : a[1]), coalesce: () => a.find(truthy), kindIs: () => (a[0] === "map" ? a[1] && typeof a[1] === "object" && !Array.isArray(a[1]) : a[0] === "slice" ? Array.isArray(a[1]) : typeof a[1] === a[0]),
      semverCompare: () => true, tpl: () => str(a[0]), lookup: () => ({}), toStrings: () => (a[0] || []).map(str), join: () => (a[1] || []).map(str).join(a[0]), splitList: () => str(a[1]).split(a[0]), first: () => (a[0] || [])[0], last: () => (a[0] || []).slice(-1)[0],
      randAlphaNum: () => OD.suffix(String(a[0]), a[0]), now: () => "2026-11-29T10:00:00Z", uuidv4: () => "8c1c5bfa-6b39-4d2a-8f5f-1c0a1e2b3c4d",
    };
    if (!F[name]) throw new TplError(`parse error at (${ctx.file}:${line}): function "${name}" not defined`, ctx.file, line);
    return F[name]();
  }

  // ------------------------------------------------------------------ charts
  OD.deepMerge = (a, b) => { if (b === undefined) return a; if (!a || typeof a !== "object" || Array.isArray(a) || !b || typeof b !== "object" || Array.isArray(b)) return OD.clone(b); const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = k in a ? OD.deepMerge(a[k], v) : OD.clone(v); return o; };
  OD.setPath = (obj, path, val) => { const keys = path.split(/(?<!\\)\./).map((k) => k.replace(/\\\./g, ".")); let o = obj; keys.slice(0, -1).forEach((k) => { if (typeof o[k] !== "object" || !o[k]) o[k] = {}; o = o[k]; }); o[keys[keys.length - 1]] = /^(true|false)$/.test(val) ? val === "true" : /^\d+$/.test(val) ? Number(val) : val; return obj; };

  // files: { "Chart.yaml": "...", "values.yaml": "...", "templates/x.yaml": "..." }  (paths relative to the chart root)
  OD.helmRender = (files, opts = {}) => {
    const y = window.jsyaml, errs = [];
    if (files["Chart.yaml"] === undefined) return { err: `Error: Chart.yaml file is missing` };
    let chart; try { chart = y.load(files["Chart.yaml"]) || {}; } catch (e) { return { err: `Error: cannot load Chart.yaml: error converting YAML to JSON: ${e.reason || e.message}` }; }
    if (!chart.apiVersion) return { err: "Error: validation: chart.metadata.apiVersion is required" };
    if (!chart.name) return { err: "Error: validation: chart.metadata.name is required" };
    if (!chart.version) return { err: "Error: validation: chart.metadata.version is required" };
    if (!/^\d+\.\d+\.\d+/.test(String(chart.version))) return { err: `Error: validation: chart.metadata.version "${chart.version}" is invalid` };
    let values = {};
    try { values = y.load(files["values.yaml"] || "") || {}; } catch (e) { return { err: `Error: cannot load values.yaml: error converting YAML to JSON: yaml: line ${(e.mark && e.mark.line + 1) || "?"}: ${e.reason || e.message}` }; }
    for (const extra of opts.valueFiles || []) values = OD.deepMerge(values, extra || {});
    for (const [k, v] of Object.entries(opts.set || {})) OD.setPath(values, k, v);
    const root = { Values: values, Release: { Name: opts.release || chart.name, Namespace: opts.namespace || "default", Service: "Helm", IsInstall: true, IsUpgrade: false, Revision: 1 }, Chart: { Name: chart.name, Version: String(chart.version), AppVersion: String(chart.appVersion ?? ""), ...chart }, Capabilities: { KubeVersion: { Version: "v1.34.2", Major: "1", Minor: "34" }, APIVersions: { Has: () => true } }, Template: { BasePath: `${chart.name}/templates` } };
    const env = { defines: {}, root };
    const tpls = Object.keys(files).filter((f) => f.startsWith("templates/")).sort();
    const parsed = {};
    for (const f of tpls) {
      try { const p = parse(scan(files[f], `${chart.name}/${f}`), `${chart.name}/${f}`); parsed[f] = p; Object.assign(env.defines, p.defines); }
      catch (e) { if (e instanceof TplError) return { err: `Error: parse error at (${e.message.replace(/^template: /, "")})`, file: f }; throw e; }
    }
    const docs = [], sources = [];
    for (const f of tpls) {
      if (FS.base(f).startsWith("_") || !/\.(ya?ml|tpl)$/.test(f) || f.endsWith(".tpl")) continue;
      let txt;
      try { txt = render(parsed[f].tree, { file: `${chart.name}/${f}` }, { ...root, Template: { ...root.Template, Name: `${chart.name}/${f}` } }, {}, env); }
      catch (e) { if (e instanceof TplError) return { err: `Error: ${e.message.startsWith("execution") || e.message.startsWith("parse") ? e.message : "template: " + e.message.replace(/^template: /, "")}`, file: f }; throw e; }
      if (!txt.trim()) continue;
      let ds;
      try { ds = y.loadAll(txt).filter((d) => d != null); }
      catch (e) { return { err: `Error: YAML parse error on ${chart.name}/${f}: error converting YAML to JSON: yaml: line ${(e.mark && e.mark.line + 1) || "?"}: ${e.reason || e.message}`, file: f, rendered: txt }; }
      for (const d of ds) { if (typeof d !== "object") return { err: `Error: YAML parse error on ${chart.name}/${f}: a template rendered to something that isn't a Kubernetes object`, file: f }; docs.push(d); sources.push(f); }
      errs.push();
      parsed[f].text = txt;
    }
    return { chart, values, docs, sources, texts: Object.fromEntries(Object.entries(parsed).filter(([, p]) => p.text).map(([f, p]) => [f, p.text])) };
  };

  // read a chart folder from the VFS (or a git snapshot) into a files map
  OD.chartFiles = (getFiles, dir) => { const out = {}; for (const [k, v] of Object.entries(getFiles)) if (k.startsWith(dir + "/")) out[k.slice(dir.length + 1)] = v; return out; };
})();
