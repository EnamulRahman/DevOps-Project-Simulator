// Launch Desk — Terraform: an HCL parser + evaluator, plan/apply against a simulated AWS, terraform fmt, and the aws CLI.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;
  class HclError extends Error { constructor(msg, file, line, detail) { super(msg); this.file = file; this.line = line; this.detail = detail; } }
  OD.HclError = HclError;

  // ------------------------------------------------------------------ tokenizer
  function lex(src, file) {
    const T = []; let i = 0, line = 1;
    const push = (t, v, extra) => T.push({ t, v, line, ...extra });
    while (i < src.length) {
      const c = src[i];
      if (c === "\n") { push("nl"); line++; i++; continue; }
      if (c === " " || c === "\t" || c === "\r") { i++; continue; }
      if (c === "#" || (c === "/" && src[i + 1] === "/")) { while (i < src.length && src[i] !== "\n") i++; continue; }
      if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); const chunk = src.slice(i, e < 0 ? src.length : e + 2); line += (chunk.match(/\n/g) || []).length; i += chunk.length; continue; }
      if (c === "<" && src[i + 1] === "<" && /[-A-Z_]/i.test(src[i + 2] || "")) {
        const m = /^<<(-?)([A-Za-z_]\w*)\n/.exec(src.slice(i)); if (!m) throw new HclError("Invalid heredoc", file, line);
        const startLine = line; i += m[0].length; line++;
        const lines = []; let found = false;
        while (i < src.length) { const e = src.indexOf("\n", i); const l = src.slice(i, e < 0 ? src.length : e); i = e < 0 ? src.length : e + 1; line++; if (l.trim() === m[2]) { found = true; break; } lines.push(l); }
        if (!found) throw new HclError(`Unterminated template string: the heredoc "${m[2]}" never closes`, file, startLine);
        let body = lines; if (m[1]) { const ind = Math.min(...lines.filter((x) => x.trim()).map((x) => x.match(/^\s*/)[0].length)); body = lines.map((x) => x.slice(ind)); }
        T.push({ t: "str", v: parseTemplate(body.join("\n") + "\n", file, startLine), line: startLine }); push("nl"); continue;
      }
      if (c === '"') {
        let j = i + 1, raw = "", depth = 0;
        while (j < src.length) {
          const d = src[j];
          if (d === "\n" && depth === 0) throw new HclError("Unterminated template string", file, line, "A string is missing its closing quote \".");
          if (d === "\\" && depth === 0) { raw += d + src[j + 1]; j += 2; continue; }
          if (d === "$" && src[j + 1] === "{") { depth++; raw += "${"; j += 2; continue; }
          if (d === "}" && depth > 0) { depth--; raw += d; j++; continue; }
          if (d === '"' && depth === 0) break;
          raw += d; j++;
        }
        T.push({ t: "str", v: parseTemplate(raw, file, line, true), line, raw }); i = j + 1; continue;
      }
      const num = /^\d+(\.\d+)?/.exec(src.slice(i, i + 30));
      if (num) { push("num", Number(num[0])); i += num[0].length; continue; }
      const id = /^[A-Za-z_][\w-]*/.exec(src.slice(i, i + 200));
      if (id) { push("id", id[0]); i += id[0].length; continue; }
      const two = src.slice(i, i + 2);
      if (["==", "!=", "<=", ">=", "&&", "||", "=>", "..."].includes(two) || src.slice(i, i + 3) === "...") { const v = src.slice(i, i + 3) === "..." ? "..." : two; push("op", v); i += v.length; continue; }
      if ("{}[](),=.:?!<>+-*/%".includes(c)) { push("op", c); i++; continue; }
      throw new HclError(`Invalid character "${c}"`, file, line, "This character is not used within the language.");
    }
    push("eof");
    return T;
  }
  function parseTemplate(raw, file, line, quoted) {
    const parts = []; let i = 0, lit = "";
    while (i < raw.length) {
      if (raw[i] === "\\" && quoted) { const n = raw[i + 1]; lit += { n: "\n", t: "\t", '"': '"', "\\": "\\" }[n] ?? n; i += 2; continue; }
      if (raw[i] === "$" && raw[i + 1] === "{") {
        let d = 1, j = i + 2; while (j < raw.length && d) { if (raw[j] === "{") d++; else if (raw[j] === "}") d--; j++; }
        if (lit) parts.push(lit); lit = "";
        const inner = raw.slice(i + 2, j - 1);
        const P = new Parser(lex(inner, file), file); P.lineBase = line; parts.push(P.expr()); i = j; continue;
      }
      lit += raw[i]; i++;
    }
    if (lit || !parts.length) parts.push(lit);
    return parts;
  }

  // ------------------------------------------------------------------ parser
  class Parser {
    constructor(T, file) { this.T = T; this.i = 0; this.file = file; this.nest = 0; }
    peek(o = 0) { let j = this.i, k = 0; for (;;) { const t = this.T[j]; if (this.nest && t.t === "nl") { j++; continue; } if (k === o) return t; k++; j++; } }
    next() { for (;;) { const t = this.T[this.i++]; if (this.nest && t.t === "nl") continue; return t; } }
    is(t, v) { const p = this.peek(); return p.t === t && (v === undefined || p.v === v); }
    expect(t, v, what) { const p = this.next(); if (p.t !== t || (v !== undefined && p.v !== v)) throw new HclError(`Invalid ${what || "expression"}`, this.file, p.line, `Expected ${v ? `"${v}"` : t} but found ${p.t === "nl" ? "a new line" : p.t === "eof" ? "the end of the file" : `"${p.v}"`}.`); return p; }
    skipNl() { while (this.T[this.i].t === "nl") this.i++; }
    body(end) {
      const attrs = {}, blocks = [];
      for (;;) {
        this.skipNl();
        const t = this.T[this.i];
        if (end && t.t === "op" && t.v === "}") { this.i++; break; }
        if (t.t === "eof") { if (end) throw new HclError("Unclosed configuration block", this.file, t.line, "There is no closing brace for this block before the end of the file. This may be caused by incorrect brace nesting elsewhere in this file."); break; }
        if (t.t !== "id") throw new HclError("Argument or block definition required", this.file, t.line, "An argument or block definition is required here.");
        this.i++;
        const n = this.T[this.i];
        if (n.t === "op" && n.v === "=") {
          this.i++;
          if (attrs[t.v]) throw new HclError("Duplicate argument", this.file, t.line, `The argument "${t.v}" was already set. Each argument may be set only once.`);
          const e = this.expr(); attrs[t.v] = { e, line: t.line };
          const after = this.T[this.i];
          if (!(after.t === "nl" || after.t === "eof" || (after.t === "op" && after.v === "}"))) throw new HclError("Missing newline after argument", this.file, after.line, "An argument definition must end with a newline.");
          continue;
        }
        const labels = [];
        while (this.T[this.i].t === "str" || this.T[this.i].t === "id") { const l = this.T[this.i++]; labels.push(l.t === "str" ? l.v.join("") : l.v); }
        const o = this.T[this.i];
        if (!(o.t === "op" && o.v === "{")) throw new HclError(n.t === "op" && n.v === ":" ? "Invalid argument definition" : "Invalid block definition", this.file, o.line, n.t === "op" && n.v === ":" ? 'Use "=" to set an argument, not ":".' : `A block definition must have block content delimited by "{" and "}", starting on the same line as the block header.`);
        this.i++;
        const b = this.body(true);
        blocks.push({ type: t.v, labels, attrs: b.attrs, blocks: b.blocks, line: t.line, file: this.file });
      }
      return { attrs, blocks };
    }
    expr() {
      const c = this.or();
      if (this.is("op", "?")) { this.next(); const a = this.expr(); this.expect("op", ":"); const b = this.expr(); return { k: "cond", c, a, b }; }
      return c;
    }
    or() { let l = this.and(); while (this.is("op", "||")) { this.next(); l = { k: "bin", op: "||", l, r: this.and() }; } return l; }
    and() { let l = this.cmp(); while (this.is("op", "&&")) { this.next(); l = { k: "bin", op: "&&", l, r: this.cmp() }; } return l; }
    cmp() { let l = this.add(); while (this.peek().t === "op" && ["==", "!=", "<", ">", "<=", ">="].includes(this.peek().v)) { const op = this.next().v; l = { k: "bin", op, l, r: this.add() }; } return l; }
    add() { let l = this.mul(); while (this.peek().t === "op" && ["+", "-"].includes(this.peek().v)) { const op = this.next().v; l = { k: "bin", op, l, r: this.mul() }; } return l; }
    mul() { let l = this.unary(); while (this.peek().t === "op" && ["*", "/", "%"].includes(this.peek().v)) { const op = this.next().v; l = { k: "bin", op, l, r: this.unary() }; } return l; }
    unary() { if (this.is("op", "!")) { this.next(); return { k: "not", e: this.unary() }; } if (this.is("op", "-")) { this.next(); return { k: "neg", e: this.unary() }; } return this.postfix(); }
    postfix() {
      let e = this.primary();
      for (;;) {
        const t = this.T[this.i];
        if (t.t === "op" && t.v === "." ) {
          const n = this.T[this.i + 1];
          if (n.t === "id" || n.t === "num") { this.i += 2; e = { k: "get", e, key: String(n.v), line: n.line }; continue; }
          if (n.t === "op" && n.v === "*") { this.i += 2; e = { k: "splat", e, tail: this.splatTail() }; continue; }
          throw new HclError("Invalid attribute name", this.file, t.line, "An attribute name is required after a dot.");
        }
        if (t.t === "op" && t.v === "[") { this.i++; this.nest++; if (this.is("op", "*")) { this.next(); this.expect("op", "]"); this.nest--; e = { k: "splat", e, tail: this.splatTail() }; continue; } const idx = this.expr(); this.expect("op", "]"); this.nest--; e = { k: "idx", e, idx }; continue; }
        return e;
      }
    }
    // After [*] every following .attr / [i] applies to each element: aws_subnet.public[*].id
    splatTail() {
      const tail = [];
      for (;;) {
        const t = this.T[this.i], n = this.T[this.i + 1];
        if (t.t === "op" && t.v === "." && n && (n.t === "id" || n.t === "num")) { this.i += 2; tail.push({ k: "get", key: String(n.v) }); continue; }
        if (t.t === "op" && t.v === "[" && !(n && n.t === "op" && n.v === "*")) { this.i++; this.nest++; const idx = this.expr(); this.expect("op", "]"); this.nest--; tail.push({ k: "idx", idx }); continue; }
        return tail;
      }
    }
    // [for x in coll : expr if cond]   {for k, v in coll : key => value if cond}
    forExpr(close) {
      const kw = this.next(); void kw;
      const a = this.expect("id", undefined, "for expression").v; let b = null;
      if (this.is("op", ",")) { this.next(); b = this.expect("id", undefined, "for expression").v; }
      const inT = this.next(); if (!(inT.t === "id" && inT.v === "in")) throw new HclError("Invalid 'for' expression", this.file, inT.line, 'The "in" keyword is required after the iterator name(s): for item in list : …');
      const coll = this.expr();
      this.expect("op", ":", "'for' expression");
      let key = null, val = this.expr(), group = false;
      if (close === "}") { if (!this.is("op", "=>")) throw new HclError("Invalid 'for' expression", this.file, this.peek().line, 'An object "for" needs a key and a value: for k, v in x : k => v'); this.next(); key = val; val = this.expr(); if (this.is("op", "...")) { this.next(); group = true; } }
      let cond = null; if (this.is("id", "if")) { this.next(); cond = this.expr(); }
      this.expect("op", close, "'for' expression"); this.nest--;
      return { k: "for", a, b, coll, key, val, cond, group, obj: close === "}" };
    }
    primary() {
      const t = this.next();
      if (t.t === "num") return { k: "lit", v: t.v };
      if (t.t === "str") return t.v.length === 1 && typeof t.v[0] === "string" ? { k: "lit", v: t.v[0] } : { k: "tpl", parts: t.v };
      if (t.t === "id") {
        if (t.v === "true" || t.v === "false") return { k: "lit", v: t.v === "true" };
        if (t.v === "null") return { k: "lit", v: null };
        if (this.T[this.i].t === "op" && this.T[this.i].v === "(") {
          this.i++; this.nest++; const args = [];
          while (!this.is("op", ")")) { args.push(this.expr()); if (this.is("op", ",")) this.next(); else if (this.is("op", "...")) { this.next(); } else break; }
          this.expect("op", ")", "function call"); this.nest--;
          return { k: "call", fn: t.v, args, line: t.line };
        }
        return { k: "ref", name: t.v, line: t.line };
      }
      if (t.t === "op" && t.v === "(") { this.nest++; const e = this.expr(); this.expect("op", ")"); this.nest--; return e; }
      if (t.t === "op" && t.v === "[") {
        this.nest++; const items = [];
        if (this.is("id", "for")) return this.forExpr("]");
        while (!this.is("op", "]")) { items.push(this.expr()); if (this.is("op", ",")) this.next(); else break; }
        this.expect("op", "]", "list"); this.nest--;
        return { k: "list", items };
      }
      if (t.t === "op" && t.v === "{") {
        this.nest++; const items = [];
        if (this.is("id", "for")) return this.forExpr("}");
        while (!this.is("op", "}")) {
          const kt = this.next(); let key;
          if (kt.t === "id") key = { k: "lit", v: kt.v };
          else if (kt.t === "str") key = kt.v.length === 1 && typeof kt.v[0] === "string" ? { k: "lit", v: kt.v[0] } : { k: "tpl", parts: kt.v };
          else if (kt.t === "op" && kt.v === "(") { key = this.expr(); this.expect("op", ")"); }
          else if (kt.t === "num") key = { k: "lit", v: String(kt.v) };
          else throw new HclError("Invalid object key", this.file, kt.line, `Expected an attribute name, found "${kt.v || kt.t}".`);
          const sep = this.next(); if (!(sep.t === "op" && (sep.v === "=" || sep.v === ":"))) throw new HclError("Missing key/value separator", this.file, sep.line, 'Expected an equals sign ("=") to mark the beginning of the attribute value.');
          items.push([key, this.expr()]);
          // separators: comma or newline
          const save = this.nest; this.nest = 0;
          const n = this.T[this.i]; if (n.t === "op" && n.v === ",") this.i++;
          this.nest = save;
        }
        this.expect("op", "}", "object"); this.nest--;
        return { k: "obj", items };
      }
      throw new HclError("Invalid expression", this.file, t.line, t.t === "nl" ? "Expected the start of an expression, but found the end of the line." : `Expected the start of an expression, but found "${t.v ?? t.t}".`);
    }
  }
  OD.parseHcl = (src, file = "main.tf") => { const P = new Parser(lex(src, file), file); return P.body(false); };

  // ------------------------------------------------------------------ evaluation
  const FNS = {
    jsonencode: (a) => JSON.stringify(a[0]),
    jsondecode: (a) => JSON.parse(a[0]),
    tostring: (a) => String(a[0]), tonumber: (a) => Number(a[0]), tobool: (a) => !!a[0], tolist: (a) => [...a[0]], toset: (a) => [...new Set(a[0])], tomap: (a) => a[0],
    merge: (a) => Object.assign({}, ...a), concat: (a) => [].concat(...a), length: (a) => (Array.isArray(a[0]) ? a[0].length : typeof a[0] === "string" ? a[0].length : Object.keys(a[0] || {}).length),
    lower: (a) => String(a[0]).toLowerCase(), upper: (a) => String(a[0]).toUpperCase(), join: (a) => a[1].join(a[0]), split: (a) => String(a[1]).split(a[0]),
    replace: (a) => String(a[0]).split(a[1]).join(a[2]), format: (a) => { let i = 1; return String(a[0]).replace(/%[sd]/g, () => a[i++]); },
    lookup: (a) => (a[0] && Object.hasOwn(a[0], a[1]) ? a[0][a[1]] : a[2]), element: (a) => a[0][a[1] % a[0].length], keys: (a) => Object.keys(a[0]), values: (a) => Object.values(a[0]),
    coalesce: (a) => a.find((x) => x != null && x !== ""), try: (a) => a[0], slice: (a) => a[0].slice(a[1], a[2]), trimspace: (a) => String(a[0]).trim(),
    base64decode: (a) => { try { return typeof atob === "function" ? atob(a[0]) : a[0]; } catch { return String(a[0]); } }, base64encode: (a) => (typeof btoa === "function" ? btoa(a[0]) : a[0]), sha256: (a) => OD.sha(a[0]),
    cidrsubnet: (a) => { const [ip, bits] = String(a[0]).split("/"); const nb = Number(bits) + Number(a[1]); if (nb > 32) throw new Error(`insufficient address space to extend prefix of ${bits} by ${a[1]}`); const base = ip.split(".").reduce((x, o) => x * 256 + Number(o), 0); const n = base + Number(a[2]) * 2 ** (32 - nb); if (Number(a[2]) >= 2 ** Number(a[1])) throw new Error(`prefix extension of ${a[1]} does not accommodate a subnet numbered ${a[2]}`); return `${[24, 16, 8, 0].map((sh) => Math.floor(n / 2 ** sh) % 256).join(".")}/${nb}`; },
    abs: (a) => Math.abs(a[0]), ceil: (a) => Math.ceil(a[0]), floor: (a) => Math.floor(a[0]), max: (a) => Math.max(...a), min: (a) => Math.min(...a), sum: (a) => a[0].reduce((x, y) => x + y, 0),
    range: (a) => { const [st, en, step] = a.length === 1 ? [0, a[0], 1] : [a[0], a[1], a[2] || 1]; const o = []; for (let i = st; step > 0 ? i < en : i > en; i += step) o.push(i); return o; },
    zipmap: (a) => Object.fromEntries(a[0].map((k, i) => [k, a[1][i]])), compact: (a) => a[0].filter((x) => x != null && x !== ""), coalescelist: (a) => a.find((x) => x && x.length) || [],
    one: (a) => (a[0].length ? a[0][0] : null), sort: (a) => [...a[0]].map(String).sort(), reverse: (a) => [...a[0]].reverse(), index: (a) => { const i = a[0].indexOf(a[1]); if (i < 0) throw new Error("item not found"); return i; },
    substr: (a) => String(a[0]).substr(a[1], a[2] < 0 ? undefined : a[2]), title: (a) => String(a[0]).replace(/\b\w/g, (c) => c.toUpperCase()), trim: (a) => String(a[0]).replace(new RegExp(`^[${a[1]}]+|[${a[1]}]+$`, "g"), ""),
    trimprefix: (a) => (String(a[0]).startsWith(a[1]) ? String(a[0]).slice(a[1].length) : a[0]), trimsuffix: (a) => (String(a[0]).endsWith(a[1]) ? String(a[0]).slice(0, -a[1].length) : a[0]),
    formatlist: (a) => { const n = Math.max(...a.slice(1).map((x) => (Array.isArray(x) ? x.length : 1))); return Array.from({ length: n }, (_, j) => { let i = 1; return String(a[0]).replace(/%[sd]/g, () => { const x = a[i++]; return Array.isArray(x) ? x[j] : x; }); }); },
    setunion: (a) => [...new Set(a.flat())], setintersection: (a) => a[0].filter((x) => a.slice(1).every((l) => l.includes(x))), sensitive: (a) => a[0], nonsensitive: (a) => a[0],
    regex: (a) => { const m = new RegExp(a[0]).exec(a[1]); if (!m) throw new Error("pattern did not match any part of the given string"); return m.length > 1 ? m.slice(1) : m[0]; },
    timestamp: () => "2026-12-03T10:00:00Z", uuid: () => "5f2b1c9e-8d7a-4b3c-9e1f-2a6d4c8b0e17",
    flatten: (a) => a[0].flat(Infinity), distinct: (a) => [...new Set(a[0])], contains: (a) => a[0].includes(a[1]), startswith: (a) => String(a[0]).startsWith(a[1]), endswith: (a) => String(a[0]).endsWith(a[1]),
  };
  const evalE = (e, ctx) => {
    switch (e.k) {
      case "lit": return e.v;
      case "tpl": return e.parts.map((p) => (typeof p === "string" ? p : fmtVal(evalE(p, ctx)))).join("");
      case "list": return e.items.map((x) => evalE(x, ctx));
      case "obj": { const o = {}; for (const [k, v] of e.items) o[String(evalE(k, ctx))] = evalE(v, ctx); return o; }
      case "cond": return evalE(e.c, ctx) ? evalE(e.a, ctx) : evalE(e.b, ctx);
      case "not": return !evalE(e.e, ctx);
      case "neg": return -evalE(e.e, ctx);
      case "bin": { const l = evalE(e.l, ctx), r = evalE(e.r, ctx); return { "||": l || r, "&&": l && r, "==": l === r, "!=": l !== r, "<": l < r, ">": l > r, "<=": l <= r, ">=": l >= r, "+": l + r, "-": l - r, "*": l * r, "/": l / r, "%": l % r }[e.op]; }
      case "call": {
        if (e.fn === "file" || e.fn === "templatefile") return ctx.file(evalE(e.args[0], ctx), e.line);
        if (e.fn === "try") { for (const a of e.args) { try { return evalE(a, ctx); } catch { /* next */ } } throw new HclError("Error in function call", ctx.fileName, e.line, "Call to function \"try\" failed: no expression succeeded."); }
        if (e.fn === "can") { try { evalE(e.args[0], ctx); return true; } catch { return false; } }
        const f = FNS[e.fn]; if (!f) throw new HclError("Call to unknown function", ctx.fileName, e.line, `There is no function named "${e.fn}".${suggest(e.fn, Object.keys(FNS))}`);
        const args = e.args.map((a) => evalE(a, ctx));
        try { return f(args); } catch (err) { if (err instanceof HclError) throw err; throw new HclError("Error in function call", ctx.fileName, e.line, `Call to function "${e.fn}" failed: ${err.message}.`); }
      }
      case "ref": if (ctx.vars && Object.hasOwn(ctx.vars, e.name)) return ctx.vars[e.name]; return ctx.ref(e.name, e.line);
      case "get": {
        const path = []; let x = e; while (x.k === "get") { path.unshift(x.key); x = x.e; }
        if (x.k === "ref") {
          if (ctx.vars && Object.hasOwn(ctx.vars, x.name)) return getPath(ctx.vars[x.name], path, ctx, x.line, x.name);
          return ctx.refPath(x.name, path, x.line);
        }
        return getPath(evalE(x, ctx), path, ctx, e.line, "");
      }
      case "idx": {
        const v = evalE(e.e, ctx), i = evalE(e.idx, ctx);
        if (v == null) throw new HclError("Attempt to index null value", ctx.fileName, e.line, "This value is null, so it does not have any indices.");
        if (Array.isArray(v)) { if (typeof i !== "number" && !/^\d+$/.test(String(i))) throw new HclError("Invalid index", ctx.fileName, e.line, "A list can only be indexed by a whole number."); if (Number(i) >= v.length) throw new HclError("Invalid index", ctx.fileName, e.line, `The given key does not identify an element in this collection value: the collection has ${v.length} element${v.length === 1 ? "" : "s"} for index ${i}.`); return v[Number(i)]; }
        if (typeof v === "object") { if (!Object.hasOwn(v, i)) throw new HclError("Invalid index", ctx.fileName, e.line, `The given key does not identify an element in this collection value. ("${i}" isn't one of: ${Object.keys(v).map((k) => `"${k}"`).join(", ") || "(empty)"})`); return v[i]; }
        throw new HclError("Invalid index", ctx.fileName, e.line, "This value does not have any indices.");
      }
      case "splat": {
        const v = evalE(e.e, ctx); const list = Array.isArray(v) ? v : v == null ? [] : [v];
        return list.map((el) => (e.tail || []).reduce((acc, t) => (t.k === "get" ? getPath(acc, [t.key], ctx, e.line, "") : acc == null ? null : acc[evalE(t.idx, ctx)]), el));
      }
      case "for": {
        const c = evalE(e.coll, ctx);
        if (c == null || typeof c !== "object") throw new HclError("Iteration over non-iterable value", ctx.fileName, e.line, "A value of type " + typeof c + " cannot be used as the collection in a 'for' expression.");
        const pairs = Array.isArray(c) ? c.map((v, i) => [i, v]) : Object.entries(c);
        const out = e.obj ? {} : [];
        for (const [k, v] of pairs) {
          const vars = { ...(ctx.vars || {}) }; if (e.b) { vars[e.a] = k; vars[e.b] = v; } else vars[e.a] = v;
          const c2 = { ...ctx, vars };
          if (e.cond && !evalE(e.cond, c2)) continue;
          if (e.obj) {
            const key = String(evalE(e.key, c2)), val = evalE(e.val, c2);
            if (e.group) (out[key] = out[key] || []).push(val);
            else { if (Object.hasOwn(out, key)) throw new HclError("Duplicate object key", ctx.fileName, e.line, `Two different items produced the key "${key}" in this 'for' expression. If duplicates are expected, use the ellipsis (...) after the value expression to enable grouping by key.`); out[key] = val; }
          } else out.push(evalE(e.val, c2));
        }
        return out;
      }
      case "unsupported": throw new HclError(`The simulator doesn't support ${e.what}`, ctx.fileName, 0, "Write the values out in full instead (it's only a few lines).");
    }
    return undefined;
  };
  const fmtVal = (v) => { if (v == null) throw new HclError("Invalid template interpolation value", null, 0, "The expression result is null. Cannot include a null value in a string template."); return typeof v === "object" ? JSON.stringify(v) : String(v); };
  function getPath(v, path, ctx, line, what) {
    let cur = v;
    for (const k of path) {
      if (cur == null) throw new HclError("Attempt to get attribute from null value", ctx.fileName, line, "This value is null, so it does not have any attributes.");
      if (Array.isArray(cur)) throw new HclError("Unsupported attribute", ctx.fileName, line, `Can't access attributes on a list of objects. Did you mean to access attribute "${k}" for a specific element of the list, or across all elements of the list? (Use [0].${k} for one, or [*].${k} for all.)`);
      if (typeof cur !== "object" || !Object.hasOwn(cur, k)) throw new HclError("Unsupported attribute", ctx.fileName, line, `This object does not have an attribute named "${k}".${typeof cur === "object" ? suggest(k, Object.keys(cur)) : ""}`);
      cur = cur[k];
    }
    void what; return cur;
  }

  // ------------------------------------------------------------------ catalog of resources, data sources and modules
  const ACCT = () => OD.ACCT, REGION = () => OD.REGION;
  const tagsArg = ["tags"];
  const RID = (p, ...seed) => `${p}-0${(OD.hash(seed.join("|")) + OD.hash("2|" + seed.join("|"))).slice(0, 16)}`;
  const HEX = (seed, n = 16) => (OD.hash(seed) + OD.hash("x" + seed) + OD.hash("y" + seed)).slice(0, n);
  const UUID = (seed) => { const h = OD.sha(seed); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };
  const R = (E) => (E && E.region) || REGION();
  const nm = (addr) => addr.replace(/\[.*\]$/, "").split(".").pop();
  const ELB_ZONE = { "eu-west-1": "Z32O12XQLNTSW2", "eu-west-2": "ZHURV8PSTC4K8", "us-east-1": "Z35SXDOTRQ7X7K" };
  OD.ELB_ZONE = ELB_ZONE;
  const sgRuleArgs = ["security_group_id", "cidr_ipv4", "cidr_ipv6", "referenced_security_group_id", "prefix_list_id", "ip_protocol", "from_port", "to_port", "description", ...tagsArg];
  const inlineRule = { opt: ["from_port", "to_port", "protocol", "cidr_blocks", "ipv6_cidr_blocks", "security_groups", "self", "description", "prefix_list_ids"] };
  const RES = {
    aws_s3_bucket: { req: [], opt: ["bucket", "bucket_prefix", "force_destroy", "object_lock_enabled", ...tagsArg], replace: ["bucket"], out: (a, addr, E) => { const b = a.bucket || `${a.bucket_prefix || "terraform-"}${HEX(addr, 26)}`; return { id: b, arn: `arn:aws:s3:::${b}`, bucket: b, bucket_domain_name: `${b}.s3.amazonaws.com`, region: R(E) }; } },
    aws_s3_bucket_versioning: { req: ["bucket"], opt: ["expected_bucket_owner", "mfa"], replace: ["bucket"], blocks: { versioning_configuration: { req: ["status"], opt: ["mfa_delete"], min: 1 } }, out: (a) => ({ id: a.bucket }) },
    aws_s3_bucket_server_side_encryption_configuration: { req: ["bucket"], opt: ["expected_bucket_owner"], replace: ["bucket"], blocks: { rule: { opt: ["bucket_key_enabled"], blocks: { apply_server_side_encryption_by_default: { req: ["sse_algorithm"], opt: ["kms_master_key_id"] } }, min: 1 } }, out: (a) => ({ id: a.bucket }) },
    aws_s3_bucket_public_access_block: { req: ["bucket"], opt: ["block_public_acls", "block_public_policy", "ignore_public_acls", "restrict_public_buckets", "skip_destroy"], replace: ["bucket"], out: (a) => ({ id: a.bucket }) },
    aws_s3_bucket_policy: { req: ["bucket", "policy"], replace: ["bucket"], out: (a) => ({ id: a.bucket }) },
    aws_ecr_repository: { req: ["name"], opt: ["image_tag_mutability", "force_delete", ...tagsArg], replace: ["name"], blocks: { image_scanning_configuration: { opt: ["scan_on_push"] }, encryption_configuration: { opt: ["encryption_type", "kms_key"] } }, out: (a, addr, E) => ({ id: a.name, name: a.name, arn: `arn:aws:ecr:${R(E)}:${ACCT()}:repository/${a.name}`, repository_url: `${ACCT()}.dkr.ecr.${R(E)}.amazonaws.com/${a.name}`, registry_id: ACCT() }) },
    aws_ecr_lifecycle_policy: { req: ["repository", "policy"], replace: ["repository"], out: (a) => ({ id: a.repository }) },
    aws_iam_openid_connect_provider: { req: ["url"], opt: ["client_id_list", "thumbprint_list", ...tagsArg], replace: ["url"], out: (a) => ({ arn: `arn:aws:iam::${ACCT()}:oidc-provider/${String(a.url).replace(/^https:\/\//, "")}`, id: `arn:aws:iam::${ACCT()}:oidc-provider/${String(a.url).replace(/^https:\/\//, "")}`, url: String(a.url).replace(/^https:\/\//, "") }) },
    aws_iam_role: { req: ["assume_role_policy"], opt: ["name", "name_prefix", "description", "path", "max_session_duration", "force_detach_policies", "managed_policy_arns", "permissions_boundary", ...tagsArg], replace: ["name", "path"], out: (a, addr) => { const n = a.name || `${a.name_prefix || "terraform-"}${HEX(addr, 26)}`; return { name: n, id: n, arn: `arn:aws:iam::${ACCT()}:role${a.path || "/"}${n}`, unique_id: "AROA" + HEX(n + "role", 17).toUpperCase(), create_date: "2026-12-01T09:00:00Z" }; } },
    aws_iam_role_policy: { req: ["role", "policy"], opt: ["name", "name_prefix"], replace: ["name", "role"], out: (a, addr) => ({ id: `${a.role}:${a.name || nm(addr)}`, name: a.name || nm(addr) }) },
    aws_iam_policy: { req: ["policy"], opt: ["name", "name_prefix", "description", "path", ...tagsArg], replace: ["name", "path"], out: (a, addr) => { const n = a.name || nm(addr); return { arn: `arn:aws:iam::${ACCT()}:policy/${n}`, name: n, id: `arn:aws:iam::${ACCT()}:policy/${n}`, policy_id: "ANPA" + HEX(n, 17).toUpperCase() }; } },
    aws_iam_role_policy_attachment: { req: ["role", "policy_arn"], replace: ["role", "policy_arn"], out: (a) => ({ id: `${a.role}-${HEX(a.policy_arn, 26)}` }) },
    aws_eks_addon: { req: ["cluster_name", "addon_name"], opt: ["addon_version", "service_account_role_arn", "resolve_conflicts_on_create", "resolve_conflicts_on_update", "configuration_values", "preserve", ...tagsArg], replace: ["cluster_name", "addon_name"], out: (a, addr, E) => ({ id: `${a.cluster_name}:${a.addon_name}`, arn: `arn:aws:eks:${R(E)}:${ACCT()}:addon/${a.cluster_name}/${a.addon_name}` }) },
    aws_route53_record: { req: ["zone_id", "name", "type"], opt: ["ttl", "records", "allow_overwrite", "set_identifier", "health_check_id"], replace: ["zone_id", "name", "type", "set_identifier"], blocks: { alias: { req: ["name", "zone_id", "evaluate_target_health"] } }, out: (a) => { const fq = String(a.name).replace(/\.$/, "").toLowerCase(); return { fqdn: fq, id: `${a.zone_id}_${fq}_${a.type}` }; } },
    // ---- networking
    aws_vpc: { req: [], opt: ["cidr_block", "enable_dns_hostnames", "enable_dns_support", "instance_tenancy", "assign_generated_ipv6_cidr_block", "ipv4_ipam_pool_id", ...tagsArg], replace: ["cidr_block", "instance_tenancy"], out: (a, addr, E) => { const id = RID("vpc", addr, a.cidr_block); return { id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:vpc/${id}`, default_route_table_id: RID("rtb", id, "main"), main_route_table_id: RID("rtb", id, "main"), default_security_group_id: RID("sg", id, "default"), default_network_acl_id: RID("acl", id), owner_id: ACCT(), enable_dns_support: a.enable_dns_support ?? true, enable_dns_hostnames: a.enable_dns_hostnames ?? false }; } },
    aws_subnet: { req: ["vpc_id"], opt: ["cidr_block", "availability_zone", "availability_zone_id", "map_public_ip_on_launch", "ipv6_cidr_block", "assign_ipv6_address_on_creation", ...tagsArg], replace: ["vpc_id", "cidr_block", "availability_zone", "availability_zone_id"], out: (a, addr, E) => { const id = RID("subnet", addr, a.cidr_block, a.vpc_id); return { id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:subnet/${id}`, owner_id: ACCT(), availability_zone: a.availability_zone || `${R(E)}a`, map_public_ip_on_launch: a.map_public_ip_on_launch ?? false }; } },
    aws_internet_gateway: { req: [], opt: ["vpc_id", ...tagsArg], out: (a, addr, E) => { const id = RID("igw", addr); return { id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:internet-gateway/${id}`, owner_id: ACCT() }; } },
    aws_eip: { req: [], opt: ["domain", "vpc", "instance", "network_interface", "public_ipv4_pool", ...tagsArg], replace: ["domain", "vpc"], out: (a, addr, E) => { const id = RID("eipalloc", addr); const h = parseInt(OD.hash(addr + "ip"), 16); return { id, allocation_id: id, public_ip: `${[52, 54, 34, 63][h % 4]}.${(h >> 8) % 250 + 3}.${(h >> 16) % 250 + 3}.${(h >> 4) % 250 + 3}`, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:elastic-ip/${id}`, domain: a.domain || (a.vpc ? "vpc" : "standard") }; } },
    aws_nat_gateway: { req: [], opt: ["allocation_id", "subnet_id", "connectivity_type", "private_ip", ...tagsArg], replace: ["allocation_id", "subnet_id", "connectivity_type"], out: (a, addr) => ({ id: RID("nat", addr, a.subnet_id), network_interface_id: RID("eni", addr) }) },
    aws_route_table: { req: ["vpc_id"], opt: ["propagating_vgws", ...tagsArg], replace: ["vpc_id"], blocks: { route: { opt: ["cidr_block", "ipv6_cidr_block", "destination_prefix_list_id", "gateway_id", "nat_gateway_id", "network_interface_id", "transit_gateway_id", "vpc_endpoint_id", "vpc_peering_connection_id", "egress_only_gateway_id", "carrier_gateway_id", "local_gateway_id", "core_network_arn"] } }, out: (a, addr, E) => { const id = RID("rtb", addr, a.vpc_id); return { id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:route-table/${id}`, owner_id: ACCT() }; } },
    aws_route_table_association: { req: ["route_table_id"], opt: ["subnet_id", "gateway_id"], replace: ["subnet_id", "gateway_id"], out: (a, addr) => ({ id: RID("rtbassoc", addr, a.subnet_id) }) },
    aws_route: { req: ["route_table_id"], opt: ["destination_cidr_block", "destination_ipv6_cidr_block", "gateway_id", "nat_gateway_id", "network_interface_id", "transit_gateway_id", "vpc_peering_connection_id"], replace: ["route_table_id", "destination_cidr_block"], out: (a) => ({ id: `r-${a.route_table_id}${OD.hash(a.destination_cidr_block || "")}` }) },
    aws_security_group: { req: [], opt: ["name", "name_prefix", "description", "vpc_id", "revoke_rules_on_delete", ...tagsArg], replace: ["name", "name_prefix", "description", "vpc_id"], blocks: { ingress: inlineRule, egress: inlineRule }, out: (a, addr, E) => { const id = RID("sg", addr, a.vpc_id, a.name); return { id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:security-group/${id}`, owner_id: ACCT(), name: a.name || `terraform-${HEX(addr, 26)}`, description: a.description ?? "Managed by Terraform" }; } },
    aws_vpc_security_group_ingress_rule: { req: ["security_group_id", "ip_protocol"], opt: sgRuleArgs, replace: ["security_group_id"], out: (a, addr, E) => { const id = RID("sgr", addr, a.security_group_id); return { id, security_group_rule_id: id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:security-group-rule/${id}` }; } },
    aws_vpc_security_group_egress_rule: { req: ["security_group_id", "ip_protocol"], opt: sgRuleArgs, replace: ["security_group_id"], out: (a, addr, E) => { const id = RID("sgr", addr, a.security_group_id); return { id, security_group_rule_id: id, arn: `arn:aws:ec2:${R(E)}:${ACCT()}:security-group-rule/${id}` }; } },
    aws_security_group_rule: { req: ["type", "security_group_id", "from_port", "to_port", "protocol"], opt: ["cidr_blocks", "ipv6_cidr_blocks", "source_security_group_id", "self", "description", "prefix_list_ids"], replaceAll: true, out: (a, addr) => ({ id: "sgrule-" + parseInt(OD.hash(addr), 16), security_group_rule_id: RID("sgr", addr) }) },
    // ---- certificates and load balancing
    aws_acm_certificate: { req: [], opt: ["domain_name", "subject_alternative_names", "validation_method", "key_algorithm", "certificate_authority_arn", "private_key", "certificate_body", "certificate_chain", "early_renewal_duration", ...tagsArg], replace: ["domain_name", "subject_alternative_names", "validation_method", "key_algorithm"], blocks: { options: { opt: ["certificate_transparency_logging_preference"] }, validation_option: { req: ["domain_name", "validation_domain"] } },
      out: (a, addr, E) => { const arn = `arn:aws:acm:${R(E)}:${ACCT()}:certificate/${UUID(addr + a.domain_name + JSON.stringify(a.subject_alternative_names || []))}`; const names = [...new Set([a.domain_name, ...(a.subject_alternative_names || [])])].filter(Boolean).sort(); return { arn, id: arn, status: "ISSUED", domain_validation_options: names.map((d) => ({ domain_name: d, resource_record_name: `_${HEX(arn + d, 32)}.${d}.`, resource_record_type: "CNAME", resource_record_value: `_${HEX(d + arn, 32)}.xlfgrmvvlj.acm-validations.aws.` })), validation_method: a.validation_method || "NONE", type: "AMAZON_ISSUED" }; } },
    aws_acm_certificate_validation: { req: ["certificate_arn"], opt: ["validation_record_fqdns"], replace: ["certificate_arn", "validation_record_fqdns"], out: (a) => ({ id: "2026-12-01 09:00:00 +0000 UTC" }) },
    aws_lb: { req: [], opt: ["name", "name_prefix", "internal", "load_balancer_type", "security_groups", "subnets", "drop_invalid_header_fields", "enable_deletion_protection", "enable_http2", "idle_timeout", "ip_address_type", "preserve_host_header", "enable_cross_zone_load_balancing", "desync_mitigation_mode", ...tagsArg], replace: ["name", "name_prefix", "internal", "load_balancer_type"], blocks: { access_logs: { req: ["bucket"], opt: ["enabled", "prefix"] }, subnet_mapping: { req: ["subnet_id"], opt: ["allocation_id"] } },
      out: (a, addr, E) => { const n = a.name || `tf-lb-${HEX(addr, 20)}`, ty = a.load_balancer_type || "application", h = HEX(addr + n); const arn = `arn:aws:elasticloadbalancing:${R(E)}:${ACCT()}:loadbalancer/${ty === "network" ? "net" : "app"}/${n}/${h}`; return { arn, id: arn, arn_suffix: arn.split(":loadbalancer/")[1], name: n, dns_name: `${a.internal ? "internal-" : ""}${n}-${parseInt(h.slice(0, 8), 16) % 2000000000}.${R(E)}.elb.amazonaws.com`, zone_id: ELB_ZONE[R(E)] || "Z2IFOLAFXWLO4F", load_balancer_type: ty, internal: !!a.internal }; } },
    aws_lb_target_group: { req: [], opt: ["name", "name_prefix", "port", "protocol", "protocol_version", "vpc_id", "target_type", "deregistration_delay", "slow_start", "load_balancing_algorithm_type", "ip_address_type", ...tagsArg], replace: ["name", "name_prefix", "port", "protocol", "vpc_id", "target_type"], blocks: { health_check: { opt: ["enabled", "path", "protocol", "port", "matcher", "interval", "timeout", "healthy_threshold", "unhealthy_threshold"] }, stickiness: { req: ["type"], opt: ["enabled", "cookie_duration", "cookie_name"] } },
      out: (a, addr, E) => { const n = a.name || `tf-${HEX(addr, 26)}`; const arn = `arn:aws:elasticloadbalancing:${R(E)}:${ACCT()}:targetgroup/${n}/${HEX(addr + n)}`; return { arn, id: arn, arn_suffix: arn.split(":")[5], name: n, target_type: a.target_type || "instance" }; } },
    aws_lb_listener: { req: ["load_balancer_arn"], opt: ["port", "protocol", "ssl_policy", "certificate_arn", "alpn_policy", ...tagsArg], replace: ["load_balancer_arn"], blocks: { default_action: { req: ["type"], opt: ["target_group_arn", "order"], blocks: { redirect: { req: ["status_code"], opt: ["port", "protocol", "host", "path", "query"] }, fixed_response: { req: ["content_type"], opt: ["message_body", "status_code"] }, forward: { blocks: { target_group: { req: ["arn"], opt: ["weight"] }, stickiness: { req: ["duration"], opt: ["enabled"] } } } }, min: 1 } },
      out: (a, addr) => { const arn = String(a.load_balancer_arn).replace(":loadbalancer/", ":listener/") + "/" + HEX(addr + a.port); return { arn, id: arn }; } },
    aws_lb_listener_rule: { req: ["listener_arn"], opt: ["priority", ...tagsArg], blocks: { action: { req: ["type"], opt: ["target_group_arn"] }, condition: { blocks: { host_header: { req: ["values"] }, path_pattern: { req: ["values"] } } } }, out: (a, addr) => ({ arn: String(a.listener_arn).replace(":listener/", ":listener-rule/") + "/" + HEX(addr), id: addr }) },
    // ---- ECS and logs
    aws_ecs_cluster: { req: ["name"], opt: [...tagsArg], replace: ["name"], blocks: { setting: { req: ["name", "value"] }, configuration: { blocks: { execute_command_configuration: { opt: ["kms_key_id", "logging"] } } }, service_connect_defaults: { req: ["namespace"] } }, out: (a, addr, E) => { const arn = `arn:aws:ecs:${R(E)}:${ACCT()}:cluster/${a.name}`; return { arn, id: arn }; } },
    aws_cloudwatch_log_group: { req: [], opt: ["name", "name_prefix", "retention_in_days", "kms_key_id", "skip_destroy", "log_group_class", ...tagsArg], replace: ["name", "name_prefix", "log_group_class"], out: (a, addr, E) => { const n = a.name || `terraform-${HEX(addr, 26)}`; return { id: n, arn: `arn:aws:logs:${R(E)}:${ACCT()}:log-group:${n}` }; } },
    aws_ecs_task_definition: { req: ["family", "container_definitions"], opt: ["requires_compatibilities", "network_mode", "cpu", "memory", "execution_role_arn", "task_role_arn", "skip_destroy", "track_latest", "pid_mode", "ipc_mode", ...tagsArg], replaceAll: true, blocks: { runtime_platform: { opt: ["operating_system_family", "cpu_architecture"] }, volume: { req: ["name"], opt: ["host_path"] }, ephemeral_storage: { req: ["size_in_gib"] } },
      out: (a, addr, E) => { const rev = OD.ecsNextRevision ? OD.ecsNextRevision(E.s, a.family, OD.hash(JSON.stringify(a))) : 1; const arn = `arn:aws:ecs:${R(E)}:${ACCT()}:task-definition/${a.family}:${rev}`; return { arn, id: a.family, revision: rev, arn_without_revision: `arn:aws:ecs:${R(E)}:${ACCT()}:task-definition/${a.family}` }; } },
    aws_ecs_service: { req: ["name"], opt: ["cluster", "task_definition", "desired_count", "launch_type", "platform_version", "enable_execute_command", "force_new_deployment", "health_check_grace_period_seconds", "propagate_tags", "scheduling_strategy", "wait_for_steady_state", "deployment_minimum_healthy_percent", "deployment_maximum_percent", "enable_ecs_managed_tags", "iam_role", "triggers", "availability_zone_rebalancing", ...tagsArg], replace: ["name", "cluster", "launch_type", "scheduling_strategy"],
      blocks: { network_configuration: { req: ["subnets"], opt: ["security_groups", "assign_public_ip"] }, load_balancer: { req: ["container_name", "container_port"], opt: ["target_group_arn", "elb_name"] }, deployment_circuit_breaker: { req: ["enable", "rollback"] }, deployment_controller: { opt: ["type"] }, capacity_provider_strategy: { req: ["capacity_provider"], opt: ["weight", "base"] }, service_registries: { req: ["registry_arn"] }, ordered_placement_strategy: { req: ["type"], opt: ["field"] } },
      out: (a, addr, E) => { const cl = String(a.cluster || "default").split("/").pop(); const arn = `arn:aws:ecs:${R(E)}:${ACCT()}:service/${cl}/${a.name}`; return { id: arn, arn, name: a.name, cluster: a.cluster || `arn:aws:ecs:${R(E)}:${ACCT()}:cluster/default` }; } },
    helm_release: { req: ["name", "chart"], opt: ["repository", "namespace", "create_namespace", "version", "values", "set", "set_sensitive", "wait", "timeout", "atomic", "cleanup_on_fail", "dependency_update", "max_history", "skip_crds", "force_update", "recreate_pods"], blocks: { set: { req: ["name", "value"], opt: ["type"] } }, replace: ["name", "namespace"], out: (a) => ({ id: a.name, name: a.name, namespace: a.namespace || "default", status: "deployed" }) },
  };
  const DATA = {
    aws_route53_zone: { opt: ["name", "zone_id", "private_zone", "vpc_id", "tags"], out: (s, a) => { const want = String(a.name || "").replace(/\.$/, ""); const z = a.zone_id ? Object.entries(s.aws.route53).find(([, x]) => x.id === a.zone_id) : s.aws.route53[want] ? [want, s.aws.route53[want]] : null; if (!z) throw new HclError("no matching Route 53 Hosted Zone found", null, 0, `There's no ${a.private_zone ? "private" : "public"} hosted zone called "${a.name || a.zone_id}" in this account.${Object.keys(s.aws.route53).length ? ` The account has: ${Object.keys(s.aws.route53).join(", ")}.` : ""}`); return { zone_id: z[1].id, id: z[1].id, arn: `arn:aws:route53:::hostedzone/${z[1].id}`, name: z[0], name_servers: z[1].ns || ["ns-1536.awsdns-00.co.uk", "ns-512.awsdns-00.net", "ns-0.awsdns-00.com", "ns-1024.awsdns-00.org"], private_zone: false }; }, placeholder: (a) => ({ zone_id: "Z00000000000000000000", id: "Z00000000000000000000", name: a.name, name_servers: [] }) },
    aws_ecr_repository: { req: ["name"], opt: ["registry_id", "tags"], out: (s, a, E) => { const r = s.aws.ecr[a.name]; if (!r || (r.region && r.region !== R(E))) throw new HclError(`reading ECR Repository (${a.name}): couldn't find resource`, null, 0, `RepositoryNotFoundException: The repository with name '${a.name}' does not exist in the registry with id '${ACCT()}'${r ? ` in ${R(E)} (it's in ${r.region})` : ""}`); return { id: a.name, name: a.name, arn: `arn:aws:ecr:${R(E)}:${ACCT()}:repository/${a.name}`, repository_url: `${ACCT()}.dkr.ecr.${R(E)}.amazonaws.com/${a.name}`, registry_id: ACCT(), image_tag_mutability: r.mutability, most_recent_image_tags: Object.keys(r.images || {}).slice(-1) }; }, placeholder: (a, E) => ({ id: a.name, name: a.name, repository_url: `${ACCT()}.dkr.ecr.${R(E)}.amazonaws.com/${a.name}`, arn: "" }) },
    aws_caller_identity: { opt: [], out: (s) => ({ account_id: ACCT(), arn: s.host === "runner" && s.env.AWS_ROLE_ARN ? `arn:aws:sts::${ACCT()}:assumed-role/${String(s.env.AWS_ROLE_ARN).split("/").pop()}/GitHubActions` : `arn:aws:sts::${ACCT()}:assumed-role/AWSReservedSSO_AdministratorAccess_4f1c/you`, user_id: "AROAEXAMPLEUSER:you", id: ACCT() }) },
    aws_region: { opt: ["name", "region"], out: (s, a, E) => ({ name: R(E), region: R(E), id: R(E), description: { "eu-west-1": "Europe (Ireland)", "eu-west-2": "Europe (London)" }[R(E)] || R(E) }) },
    aws_availability_zones: { opt: ["state", "all_availability_zones", "exclude_names"], out: (s, a, E) => ({ names: ["a", "b", "c"].map((x) => R(E) + x).filter((x) => !(a.exclude_names || []).includes(x)), zone_ids: ["az1", "az2", "az3"].map((x) => `${R(E).replace(/-(\w)\w+-/, "$1")}-${x}`), id: R(E), group_names: [R(E)] }), placeholder: (a, E) => ({ names: ["a", "b", "c"].map((x) => R(E) + x) }) },
    aws_eks_cluster: { opt: ["name"], out: (s, a, E) => ({ name: a.name, endpoint: `https://${OD.hash(a.name).toUpperCase()}.gr7.${R(E)}.eks.amazonaws.com`, certificate_authority: [{ data: "LS0tLS1CRUdJTi..." }] }) },
    aws_eks_cluster_auth: { opt: ["name"], out: () => ({ token: "k8s-aws-v1.aHR0cHM6Ly9zdHM..." }) },
    aws_iam_policy_document: { opt: ["version", "source_policy_documents", "override_policy_documents", "policy_id"], blocks: { statement: { opt: ["sid", "effect", "actions", "not_actions", "resources", "not_resources"], blocks: { principals: { req: ["type", "identifiers"] }, not_principals: { req: ["type", "identifiers"] }, condition: { req: ["test", "variable", "values"] } } } }, out: null },
  };
  const MODS = {
    vpc: { match: /^terraform-aws-modules\/vpc\/aws$/, inputs: ["name", "cidr", "azs", "private_subnets", "public_subnets", "intra_subnets", "database_subnets", "enable_nat_gateway", "single_nat_gateway", "one_nat_gateway_per_az", "enable_dns_hostnames", "enable_dns_support", "public_subnet_tags", "private_subnet_tags", "tags", "map_public_ip_on_launch", "enable_vpn_gateway", "create_igw", "manage_default_network_acl", "manage_default_security_group"],
      out: (a, n, E) => ({ vpc_id: "vpc-0" + OD.hash(n + a.cidr).slice(0, 16), vpc_cidr_block: a.cidr, private_subnets: (a.private_subnets || []).map((c, i) => "subnet-0" + OD.hash("priv" + c + i).slice(0, 16)), public_subnets: (a.public_subnets || []).map((c, i) => "subnet-0" + OD.hash("pub" + c + i).slice(0, 16)), azs: a.azs, nat_public_ips: a.enable_nat_gateway ? ["18.135.20.7"] : [], natgw_ids: a.enable_nat_gateway ? ["nat-0" + OD.hash(n).slice(0, 16)] : [] }),
      resources: (a) => { const p = (a.private_subnets || []).length, u = (a.public_subnets || []).length, nat = a.enable_nat_gateway ? (a.single_nat_gateway ? 1 : Math.max(1, u)) : 0; const r = ["aws_vpc.this[0]", "aws_default_network_acl.this[0]", "aws_default_route_table.default[0]", "aws_default_security_group.this[0]"]; if (u) r.push("aws_internet_gateway.this[0]", "aws_route_table.public[0]", "aws_route.public_internet_gateway[0]"); for (let i = 0; i < u; i++) r.push(`aws_subnet.public[${i}]`, `aws_route_table_association.public[${i}]`); for (let i = 0; i < p; i++) r.push(`aws_subnet.private[${i}]`, `aws_route_table_association.private[${i}]`); for (let i = 0; i < Math.max(nat, p ? 1 : 0); i++) r.push(`aws_route_table.private[${i}]`); for (let i = 0; i < nat; i++) r.push(`aws_eip.nat[${i}]`, `aws_nat_gateway.this[${i}]`, `aws_route.private_nat_gateway[${i}]`); return r; } },
    eks: { match: /^terraform-aws-modules\/eks\/aws$/,
      inputs: ["name", "kubernetes_version", "endpoint_public_access", "endpoint_private_access", "endpoint_public_access_cidrs", "enable_cluster_creator_admin_permissions", "enable_irsa", "vpc_id", "subnet_ids", "control_plane_subnet_ids", "addons", "eks_managed_node_groups", "access_entries", "authentication_mode", "compute_config", "create_kms_key", "encryption_config", "enabled_log_types", "tags", "node_security_group_tags", "upgrade_policy"],
      inputsV20: ["cluster_name", "cluster_version", "cluster_endpoint_public_access", "cluster_endpoint_private_access", "enable_cluster_creator_admin_permissions", "enable_irsa", "vpc_id", "subnet_ids", "control_plane_subnet_ids", "cluster_addons", "eks_managed_node_groups", "access_entries", "authentication_mode", "tags", "create_kms_key", "cluster_enabled_log_types"],
      out: (a) => { const name = a.name || a.cluster_name, id = OD.hash(name + "oidc").toUpperCase() + OD.hash(name).toUpperCase(); return { cluster_name: name, cluster_arn: `arn:aws:eks:${REGION()}:${ACCT()}:cluster/${name}`, cluster_endpoint: `https://${id.slice(0, 32)}.gr7.${REGION()}.eks.amazonaws.com`, cluster_certificate_authority_data: "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUM...", cluster_version: a.kubernetes_version || a.cluster_version, oidc_provider: `oidc.eks.${REGION()}.amazonaws.com/id/${id.slice(0, 32)}`, oidc_provider_arn: `arn:aws:iam::${ACCT()}:oidc-provider/oidc.eks.${REGION()}.amazonaws.com/id/${id.slice(0, 32)}`, cluster_oidc_issuer_url: `https://oidc.eks.${REGION()}.amazonaws.com/id/${id.slice(0, 32)}`, node_security_group_id: "sg-0" + OD.hash(name + "node").slice(0, 16), cluster_security_group_id: "sg-0" + OD.hash(name + "cl").slice(0, 16) }; },
      resources: (a) => { const r = ["aws_eks_cluster.this[0]", "aws_iam_role.this[0]", "aws_iam_role_policy_attachment.this[\"AmazonEKSClusterPolicy\"]", "aws_security_group.cluster[0]", "aws_security_group.node[0]", "aws_security_group_rule.cluster[\"ingress_nodes_443\"]", "aws_security_group_rule.node[\"ingress_cluster_443\"]", "aws_security_group_rule.node[\"ingress_self_coredns_tcp\"]", "aws_security_group_rule.node[\"egress_all\"]", "aws_iam_openid_connect_provider.oidc_provider[0]", "aws_eks_access_entry.this[\"cluster_creator\"]", "aws_eks_access_policy_association.this[\"cluster_creator_admin\"]", "module.kms.aws_kms_key.this[0]", "module.kms.aws_kms_alias.this[\"cluster\"]", "aws_cloudwatch_log_group.this[0]"]; for (const k of Object.keys(a.addons || a.cluster_addons || {})) r.push(`aws_eks_addon.${/vpc-cni/.test(k) ? "before_compute" : "this"}["${k}"]`); for (const k of Object.keys(a.eks_managed_node_groups || {})) r.push(`module.eks_managed_node_group["${k}"].aws_eks_node_group.this[0]`, `module.eks_managed_node_group["${k}"].aws_launch_template.this[0]`, `module.eks_managed_node_group["${k}"].aws_iam_role.this[0]`, `module.eks_managed_node_group["${k}"].aws_iam_role_policy_attachment.this["AmazonEKSWorkerNodePolicy"]`, `module.eks_managed_node_group["${k}"].aws_iam_role_policy_attachment.this["AmazonEC2ContainerRegistryReadOnly"]`, `module.eks_managed_node_group["${k}"].aws_iam_role_policy_attachment.this["AmazonEKS_CNI_Policy"]`); if (!a.enable_cluster_creator_admin_permissions) r.splice(10, 2); return r; } },
    irsa: { match: /^terraform-aws-modules\/iam\/aws\/\/modules\/iam-role-for-service-accounts(-eks)?$/,
      inputs: ["name", "use_name_prefix", "role_name", "attach_cert_manager_policy", "cert_manager_hosted_zone_arns", "attach_external_dns_policy", "external_dns_hosted_zone_arns", "attach_ebs_csi_policy", "ebs_csi_kms_cmk_ids", "attach_load_balancer_controller_policy", "oidc_providers", "policies", "role_policy_arns", "tags", "description"],
      out: (a) => { const n = a.name || a.role_name; return { arn: `arn:aws:iam::${ACCT()}:role/${n}`, name: n, iam_role_arn: `arn:aws:iam::${ACCT()}:role/${n}`, iam_role_name: n }; },
      resources: (a) => ["aws_iam_role.this[0]", ...(a.attach_cert_manager_policy || a.attach_external_dns_policy || a.attach_ebs_csi_policy || a.attach_load_balancer_controller_policy ? ["aws_iam_policy.this[0]", "aws_iam_role_policy_attachment.this[\"this\"]"] : []), ...Object.keys(a.policies || a.role_policy_arns || {}).map((k) => `aws_iam_role_policy_attachment.additional["${k}"]`)] },
  };
  const modKind = (src) => Object.keys(MODS).find((k) => MODS[k].match.test(src));
  const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  const suggest = (x, opts) => { const best = opts.map((o) => [o, lev(x, o)]).sort((p, q) => p[1] - q[1])[0]; return best && best[1] <= 3 ? ` Did you mean "${best[0]}"?` : ""; };

  // ------------------------------------------------------------------ load one module's directory
  const isLocalSrc = (src) => /^\.\.?\//.test(String(src));
  const VAR_ARGS = ["type", "default", "description", "sensitive", "nullable", "ephemeral"];
  const OUT_ARGS = ["value", "description", "sensitive", "depends_on", "ephemeral"];
  OD.tfLoad = (s, dir, relPrefix = "") => {
    const files = FS.list(s, dir).filter((n) => n.endsWith(".tf") && FS.isFile(s, `${dir}/${n}`)).sort();
    const cfg = { dir, rel: relPrefix, files, resources: {}, data: {}, modules: {}, variables: {}, locals: {}, outputs: {}, providers: {}, backend: null, requiredProviders: {}, terraformBlocks: 0 };
    for (const f0 of files) {
      const f = relPrefix + f0;
      const body = OD.parseHcl(s.files[`${dir}/${f0}`], f);
      for (const [k, a] of Object.entries(body.attrs)) throw new HclError("Unsupported argument", f, a.line, `An argument named "${k}" is not expected here. Arguments go inside a block (resource, module, provider…).`);
      for (const b of body.blocks) {
        const need = (n, what) => { if (b.labels.length !== n) throw new HclError(`Missing name for ${b.type}`, f, b.line, `All ${b.type} blocks must have ${n} label${n > 1 ? "s" : ""} (${what}).`); };
        switch (b.type) {
          case "terraform": {
            cfg.terraformBlocks++;
            for (const k of Object.keys(b.attrs)) if (k !== "required_version") throw new HclError("Unsupported argument", f, b.attrs[k].line, `An argument named "${k}" is not expected here.`);
            for (const x of b.blocks) {
              if (x.type === "backend") { if (cfg.backend) throw new HclError("Duplicate backend configuration", f, x.line, "A module may have only one backend configuration."); cfg.backend = { type: x.labels[0], block: x, file: f }; }
              else if (x.type === "required_providers") for (const [k, v] of Object.entries(x.attrs)) cfg.requiredProviders[k] = v;
              else if (x.type !== "cloud") throw new HclError("Unsupported block type", f, x.line, `Blocks of type "${x.type}" are not expected here.`);
            }
            break;
          }
          case "provider": need(1, "the provider name"); if (cfg.providers[b.labels[0]] && !b.attrs.alias) throw new HclError("Duplicate provider configuration", f, b.line, `A default (non-aliased) provider configuration for "${b.labels[0]}" was already given. Each provider can have only one default configuration.`); cfg.providers[b.labels[0]] = b; break;
          case "variable":
            need(1, "the variable name");
            if (cfg.variables[b.labels[0]]) throw new HclError("Duplicate variable declaration", f, b.line, `A variable named "${b.labels[0]}" was already declared at ${cfg.variables[b.labels[0]].file}:${cfg.variables[b.labels[0]].line}. Variable names must be unique within a module.`);
            for (const [k, a] of Object.entries(b.attrs)) if (!VAR_ARGS.includes(k)) throw new HclError("Unsupported argument", f, a.line, `An argument named "${k}" is not expected here.${suggest(k, VAR_ARGS)}`);
            cfg.variables[b.labels[0]] = b; break;
          case "output":
            need(1, "the output name");
            if (cfg.outputs[b.labels[0]]) throw new HclError("Duplicate output definition", f, b.line, `An output named "${b.labels[0]}" was already defined at ${cfg.outputs[b.labels[0]].file}:${cfg.outputs[b.labels[0]].line}. Output names must be unique within a module.`);
            for (const [k, a] of Object.entries(b.attrs)) if (!OUT_ARGS.includes(k)) throw new HclError("Unsupported argument", f, a.line, `An argument named "${k}" is not expected here.${suggest(k, OUT_ARGS)}`);
            if (!b.attrs.value) throw new HclError("Missing required argument", f, b.line, 'The argument "value" is required, but no definition was found.');
            cfg.outputs[b.labels[0]] = b; break;
          case "locals": for (const [k, v] of Object.entries(b.attrs)) { if (cfg.locals[k]) throw new HclError("Duplicate local value definition", f, v.line, `A local value named "${k}" was already defined at ${cfg.locals[k].file}:${cfg.locals[k].line}. Local value names must be unique within a module.`); cfg.locals[k] = { ...v, file: f }; } break;
          case "resource": {
            need(2, "a resource type and a name");
            const addr = `${b.labels[0]}.${b.labels[1]}`;
            if (cfg.resources[addr]) throw new HclError("Duplicate resource configuration", f, b.line, `A ${b.labels[0]} resource named "${b.labels[1]}" was already declared at ${cfg.resources[addr].file}:${cfg.resources[addr].line}. Resource names must be unique per type in each module.`);
            if (!RES[b.labels[0]]) {
              const prov = b.labels[0].split("_")[0];
              if (prov === "kubernetes" || prov === "kubectl") throw new HclError("Not supported in the simulator", f, b.line, `${b.labels[0]} isn't simulated. Put Kubernetes manifests in a folder and use kubectl apply (or let ArgoCD do it).`);
              throw new HclError("Invalid resource type", f, b.line, `The provider hashicorp/${prov} does not support resource type "${b.labels[0]}".${suggest(b.labels[0], Object.keys(RES))}`);
            }
            cfg.resources[addr] = b; break;
          }
          case "data": { need(2, "a data source type and a name"); const addr = `data.${b.labels[0]}.${b.labels[1]}`; if (cfg.data[addr]) throw new HclError("Duplicate data configuration", f, b.line, `A ${b.labels[0]} data resource named "${b.labels[1]}" was already declared at ${cfg.data[addr].file}:${cfg.data[addr].line}.`); if (!DATA[b.labels[0]]) throw new HclError("Invalid data source", f, b.line, `The provider hashicorp/${b.labels[0].split("_")[0]} does not support data source "${b.labels[0]}".${suggest(b.labels[0], Object.keys(DATA))}`); cfg.data[addr] = b; break; }
          case "module": {
            need(1, "the module name");
            if (cfg.modules[b.labels[0]]) throw new HclError("Duplicate module call", f, b.line, `A module call named "${b.labels[0]}" was already defined at ${cfg.modules[b.labels[0]].file}:${cfg.modules[b.labels[0]].line}. Module calls must have unique names within a module.`);
            if (!b.attrs.source) throw new HclError("Missing required argument", f, b.line, 'The argument "source" is required, but no definition was found.');
            cfg.modules[b.labels[0]] = b; break;
          }
          case "import": case "moved": case "removed": case "check": break;
          default: throw new HclError("Unsupported block type", f, b.line, `Blocks of type "${b.type}" are not expected here.${suggest(b.type, ["resource", "module", "provider", "variable", "output", "locals", "data", "terraform"])}`);
        }
      }
    }
    return cfg;
  };
  // A module's source must be a literal string (Terraform reads it before evaluating anything).
  const literalSrc = (b) => evalE(b.attrs.source.e, { fileName: b.file, ref: () => { throw new HclError("Variables not allowed", b.file, b.attrs.source.line, "Variables may not be used here."); }, refPath: () => { throw new HclError("Variables not allowed", b.file, b.attrs.source.line, "Variables may not be used here. (A module source has to be a plain string.)"); } });
  // Walk every module call, local ones recursively: [{key, src, ver, dir, local}]
  OD.tfModuleTree = (s, cfg, rootDir = cfg.dir, prefix = "", depth = 0) => {
    const out = [];
    if (depth > 8) throw new HclError("Module recursion", null, 0, "Modules call each other in a loop.");
    for (const [n, b] of Object.entries(cfg.modules)) {
      const src = literalSrc(b), ver = b.attrs.version ? literalSrc({ ...b, attrs: { source: b.attrs.version } }) : null, key = `${prefix}module.${n}`;
      if (isLocalSrc(src)) {
        if (ver) throw new HclError("Invalid argument", b.file, b.attrs.version.line, 'Cannot apply a version constraint to module "' + n + '" (at ' + b.file + ":" + b.line + ") because it doesn't come from a module registry.");
        const dir = FS.norm(s, src, cfg.dir);
        if (!FS.isDir(s, dir) || !FS.list(s, dir).some((x) => x.endsWith(".tf"))) throw new HclError("Unreadable module directory", b.file, b.line, `The directory ${dir.startsWith(rootDir + "/") ? dir.slice(rootDir.length + 1) : dir} does not exist or cannot be read.\n\n(The source "${src}" is relative to the folder that has this module block: ${cfg.rel || "./"})`);
        const rel = dir.startsWith(rootDir + "/") ? dir.slice(rootDir.length + 1) + "/" : dir + "/";
        const child = OD.tfLoad(s, dir, rel);
        out.push({ key, src, ver, dir, rel, local: true, name: n });
        out.push(...OD.tfModuleTree(s, child, rootDir, key + ".", depth + 1));
      } else out.push({ key, src, ver, local: false, name: n, kind: modKind(src) });
    }
    return out;
  };

  // ------------------------------------------------------------------ type constraints
  const typeOf = (e) => { if (!e) return { t: "any" }; if (e.k === "ref") return { t: e.name }; if (e.k === "call") return { t: e.fn, of: e.args.map(typeOf), raw: e }; if (e.k === "lit" && typeof e.v === "string") return { t: e.v }; return { t: "any" }; };
  const typeName = (T) => (T.t === "list" || T.t === "set" || T.t === "map" ? `${T.t} of ${T.of && T.of[0] ? typeName(T.of[0]) : "any"}` : T.t);
  function convert(v, T, where) {
    if (v == null || T.t === "any") return v;
    const bad = () => { throw new HclError("Invalid value for input variable", where.file, where.line, `The given value is not suitable for ${where.name} declared at ${where.decl}: ${typeName(T)} required.`); };
    switch (T.t) {
      case "string": if (typeof v === "string") return v; if (typeof v === "number" || typeof v === "boolean") return String(v); return bad();
      case "number": if (typeof v === "number") return v; if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(v); return bad();
      case "bool": if (typeof v === "boolean") return v; if (v === "true" || v === "false") return v === "true"; return bad();
      case "list": case "set": case "tuple": if (!Array.isArray(v)) return bad(); return T.t === "tuple" ? v : v.map((x) => convert(x, (T.of && T.of[0]) || { t: "any" }, where));
      case "map": case "object": if (typeof v !== "object" || Array.isArray(v)) return bad(); if (T.t === "object") return v; return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, convert(x, (T.of && T.of[0]) || { t: "any" }, where)]));
    }
    return v;
  }
  // -var='x=["a","b"]' values for non-string variables are parsed as HCL
  const parseCliVal = (raw, T) => { if (T.t === "string" || T.t === "any" && !/^[[{]/.test(raw)) return raw; try { const b = OD.parseHcl(`v = ${raw}\n`, "<value for var>"); return evalE(b.attrs.v.e, { fileName: "<value for var>", ref: () => raw, refPath: () => raw }); } catch { return raw; } };

  // ------------------------------------------------------------------ evaluate a whole configuration
  // Returns { items: {addr: item}, outputs, sensitive, providerCfg, region }. Every resource/data instance and
  // every registry-module call becomes an item; each item records the other blocks it depends on (deps).
  OD.tfEval = (s, cfg, varsIn = {}, opts = {}) => {
    const items = {}, blocks = new Map(), memo = new Map(), busy = new Set(), stack = [], modInfos = {};
    const rootDir = cfg.dir;
    const addDep = (k) => { const f = stack[stack.length - 1]; if (f) f.deps.add(k); };
    const cycle = (key) => { throw new HclError("Cycle", null, 0, `Terraform found a cycle: ${[...busy, key].join(" → ")}\n\nSomething depends (directly or through other things) on itself.`); };
    function cached(key, fn) {
      if (memo.has(key)) { for (const d of memo.get(key).deps) addDep(d); return memo.get(key).v; }
      if (busy.has(key)) cycle(key);
      busy.add(key); const fr = { deps: new Set() }; stack.push(fr);
      let v; try { v = fn(); } finally { stack.pop(); busy.delete(key); }
      memo.set(key, { v, deps: fr.deps }); for (const d of fr.deps) addDep(d);
      return v;
    }
    const readFile = (fileName) => (p, line) => { const abs = FS.norm(s, String(p), rootDir); const c = FS.read(s, abs); if (c === null) throw new HclError("Invalid function argument", fileName, line, `Invalid value for "path" parameter: no file exists at "${p}"; this function works only with files that are distributed as part of the configuration source code.`); return c; };
    function mkScope(mcfg, prefix, input, callFile) {
      const S = { cfg: mcfg, prefix, input, callFile };
      S.ctx = (fileName, vars) => ({ fileName, vars: vars || null, file: readFile(fileName), ref: (name, line) => refAlone(S, name, line, fileName), refPath: (root, path, line) => resolve(S, root, path, line, fileName) });
      return S;
    }
    function refAlone(S, name, line, fileName) {
      if (name === "count" || name === "each") throw new HclError("Invalid reference", fileName, line, `The "${name}" object can't be used on its own. Use ${name === "count" ? "count.index" : "each.key or each.value"}.`);
      if (RES[name] || DATA[name] || name === "module" || name === "var" || name === "local" || name === "data") throw new HclError("Invalid reference", fileName, line, `A reference to a resource type must be followed by at least one attribute access, specifying the resource name.`);
      throw new HclError("Invalid reference", fileName, line, `A reference to "${name}" on its own isn't valid. References look like var.NAME, local.NAME, module.NAME.OUTPUT, data.TYPE.NAME.ATTR or TYPE.NAME.ATTR. (Text needs quotes: "${name}".)`);
    }

    // ---- root variables: -var, -var-file, terraform.tfvars, *.auto.tfvars, TF_VAR_*, default
    const tfvarFiles = [];
    const addVarFile = (p, label) => { const t = FS.read(s, p); if (t === null) throw new HclError("Failed to read variables file", null, 0, `Given variables file ${label} does not exist.`); const b = OD.parseHcl(t, label); const o = {}; for (const [k, v] of Object.entries(b.attrs)) o[k] = { v: evalE(v.e, { fileName: label, ref: (n, line) => { throw new HclError("Variables not allowed", label, line, "Variables may not be used here."); }, refPath: (r, p2, line) => { throw new HclError("Variables not allowed", label, line, "Variables may not be used here."); } }), line: v.line, file: label }; tfvarFiles.push(o); };
    if (FS.isFile(s, `${rootDir}/terraform.tfvars`)) addVarFile(`${rootDir}/terraform.tfvars`, "terraform.tfvars");
    for (const n of FS.list(s, rootDir).filter((x) => x.endsWith(".auto.tfvars")).sort()) addVarFile(`${rootDir}/${n}`, n);
    for (const vf of opts.varFiles || []) addVarFile(FS.norm(s, vf, rootDir), vf);
    for (const k of Object.keys(varsIn)) if (!cfg.variables[k]) throw new HclError("Value for undeclared variable", null, 0, `A variable named "${k}" was assigned on the command line, but the root module does not declare a variable of that name. To use this value, add a "variable" block to the configuration.`);
    const rootInput = (n) => {
      const v = cfg.variables[n], T = typeOf(v.attrs.type && v.attrs.type.e), where = { name: `var.${n}`, decl: `${v.file}:${v.line}`, file: v.file, line: v.line };
      if (Object.hasOwn(varsIn, n)) return convert(parseCliVal(String(varsIn[n]), T), T, { ...where, file: null });
      for (let i = tfvarFiles.length - 1; i >= 0; i--) if (Object.hasOwn(tfvarFiles[i], n)) { const x = tfvarFiles[i][n]; return convert(x.v, T, { ...where, file: x.file, line: x.line }); }
      if (s.env && Object.hasOwn(s.env, "TF_VAR_" + n)) return convert(parseCliVal(String(s.env["TF_VAR_" + n]), T), T, where);
      if (v.attrs.default) return convert(evalE(v.attrs.default.e, root.ctx(v.file)), T, where);
      if (opts.validate) return { string: "", number: 0, bool: false, list: [], set: [], tuple: [], map: {}, object: {} }[T.t] ?? null;
      throw new HclError("No value for required variable", v.file, v.line, `The root module input variable "${n}" is not set, and has no default value. Use a -var or -var-file command line argument to provide a value for this variable.`);
    };
    const root = mkScope(cfg, "", rootInput, null);

    // ---- providers (root only; child modules inherit them)
    const providerCfg = {};
    const evalBlockLoose = (b, ctx) => { const a = {}; for (const [n, x] of Object.entries(b.attrs)) a[n] = evalE(x.e, ctx); for (const nb of b.blocks) a[nb.type] = evalBlockLoose(nb, ctx); return a; };
    const provider = (name) => cached("provider." + name, () => { const b = cfg.providers[name]; if (!b) return {}; return (providerCfg[name] = evalBlockLoose(b, root.ctx(b.file))); });
    const awsP = provider("aws");
    const region = awsP.region || (s.env && (s.env.AWS_REGION || s.env.AWS_DEFAULT_REGION)) || OD.REGION;
    const defaultTags = (awsP.default_tags && awsP.default_tags.tags) || {};
    const E = { s, region, acct: OD.ACCT };

    // ---- references
    function resolve(S, rootName, path, line, fileName) {
      const miss = (what, detail) => { throw new HclError(what, fileName, line, detail); };
      const where = S.prefix ? ` in ${S.prefix.slice(0, -1)}` : " in the root module";
      if (rootName === "var") {
        const n = path[0]; if (!S.cfg.variables[n]) miss("Reference to undeclared input variable", `An input variable with the name "${n}" has not been declared. This variable can be declared with a variable "${n}" {} block.${suggest(n, Object.keys(S.cfg.variables))}`);
        return getPath(cached(`${S.prefix}var.${n}`, () => S.input(n)), path.slice(1), { fileName }, line);
      }
      if (rootName === "local") {
        const n = path[0], l = S.cfg.locals[n]; if (!l) miss("Reference to undeclared local value", `A local value with the name "${n}" has not been declared.${suggest(n, Object.keys(S.cfg.locals))}`);
        return getPath(cached(`${S.prefix}local.${n}`, () => evalE(l.e, S.ctx(l.file))), path.slice(1), { fileName }, line);
      }
      if (rootName === "path") { if (path[0] === "module") return S.cfg.rel ? S.cfg.rel.replace(/\/$/, "") : "."; if (path[0] === "root" || path[0] === "cwd") return path[0] === "cwd" ? rootDir : "."; miss("Invalid \"path\" attribute", `The "path" object does not have an attribute named "${path[0]}". The supported attributes are path.cwd, path.module and path.root.`); }
      if (rootName === "count") miss('Reference to "count" in non-counted context', 'The "count" object can only be used in "module", "resource", and "data" blocks, and only when the "count" argument is set.');
      if (rootName === "each") miss('Reference to "each" in context without for_each', 'The "each" object can be used only in "module" or "resource" blocks, and only when the "for_each" argument is set.');
      if (rootName === "terraform") return "default";
      if (rootName === "self") miss("Invalid \"self\" reference", 'The "self" object is only available in provisioner and connection blocks.');
      if (rootName === "module") {
        const n = path[0], b = S.cfg.modules[n];
        if (!b) miss("Reference to undeclared module", `No module call named "${n}" is declared${where}.${suggest(n, Object.keys(S.cfg.modules))}`);
        const m = modInfo(S, n);
        if (!m.local) { const it = regModule(S, n); if (path.length < 2) return it.out; if (!Object.hasOwn(it.out, path[1])) miss("Unsupported attribute", `This object does not have an attribute named "${path[1]}".${suggest(path[1], Object.keys(it.out))}`); return getPath(it.out[path[1]], path.slice(2), { fileName }, line); }
        if (path.length < 2) return Object.fromEntries(Object.keys(m.child.cfg.outputs).map((o) => [o, childOutput(m.child, o)]));
        if (!m.child.cfg.outputs[path[1]]) miss("Unsupported attribute", `This object does not have an attribute named "${path[1]}".${suggest(path[1], Object.keys(m.child.cfg.outputs))}${Object.keys(m.child.cfg.outputs).length ? "" : ` (module.${n} has no output blocks at all: check its outputs file.)`}`);
        return getPath(childOutput(m.child, path[1]), path.slice(2), { fileName }, line);
      }
      if (rootName === "data") {
        const key = `${path[0]}.${path[1]}`;
        if (!S.cfg.data["data." + key]) miss("Reference to undeclared resource", `A data resource "${path[0]}" "${path[1] || ""}" has not been declared${where}.${suggest("data." + key, Object.keys(S.cfg.data))}`);
        return getPath(dataBlock(S, key), path.slice(2), { fileName }, line);
      }
      const key = `${rootName}.${path[0]}`;
      if (!S.cfg.resources[key]) {
        if (RES[rootName] || /^(aws|helm|kubernetes|random|null|tls|time)_/.test(rootName)) miss("Reference to undeclared resource", `A managed resource "${rootName}" "${path[0]}" has not been declared${where}.${suggest(key, Object.keys(S.cfg.resources))}`);
        miss("Reference to undeclared resource", `There's nothing called "${rootName}" here. Valid references start with var., local., module., data., or a resource type like aws_s3_bucket.`);
      }
      const v = resBlock(S, key), b = S.cfg.resources[key];
      if (path.length > 1 && (b.attrs.count || b.attrs.for_each)) miss("Missing resource instance key", `Because ${key} has "${b.attrs.count ? "count" : "for_each"}" set, its attributes must be accessed on specific instances.\n\nFor example, to correlate with indices of a referring resource, use:\n    ${key}[${b.attrs.count ? "count.index" : "each.key"}]`);
      return getPath(v, path.slice(1), { fileName }, line);
    }

    // ---- resources and data sources (with count / for_each)
    const refText = (e) => { const p = []; let x = e; while (x.k === "get") { p.unshift(x.key); x = x.e; } return x.k === "ref" ? [x.name, ...p].join(".") : "?"; };
    function expand(S, b, base) {
      if (b.attrs.count && b.attrs.for_each) throw new HclError('Invalid combination of "count" and "for_each"', b.file, b.attrs.count.line, 'The "count" and "for_each" meta-arguments are mutually-exclusive, only one should be used to be explicit about the number of resources to be created.');
      if (b.attrs.count) {
        const n = evalE(b.attrs.count.e, base);
        if (typeof n !== "number" || n < 0 || !Number.isInteger(n)) throw new HclError('Invalid count argument', b.file, b.attrs.count.line, `The given "count" argument value is unsuitable: must be a whole number, zero or more (got ${JSON.stringify(n)}).`);
        return { kind: "count", keys: Array.from({ length: n }, (_, i) => i) };
      }
      if (b.attrs.for_each) {
        const fe = evalE(b.attrs.for_each.e, base);
        if (fe == null || typeof fe !== "object") throw new HclError('Invalid for_each argument', b.file, b.attrs.for_each.line, 'The given "for_each" argument value is unsuitable: the "for_each" argument must be a map, or set of strings.');
        if (Array.isArray(fe)) { if (fe.some((x) => typeof x !== "string")) throw new HclError('Invalid for_each argument', b.file, b.attrs.for_each.line, 'The given "for_each" argument value is unsuitable: "for_each" supports maps and sets of strings, but you have provided a set containing type ' + typeof fe.find((x) => typeof x !== "string") + "."); return { kind: "each", keys: [...new Set(fe)].map((k) => [k, k]) }; }
        return { kind: "each", keys: Object.entries(fe) };
      }
      return { kind: "one" };
    }
    function lifecycleOf(b, ctx) {
      const lc = b.blocks.find((x) => x.type === "lifecycle"); if (!lc) return {};
      const o = {};
      for (const [k, a] of Object.entries(lc.attrs)) {
        if (!["prevent_destroy", "create_before_destroy", "ignore_changes", "replace_triggered_by"].includes(k)) throw new HclError("Unsupported argument", b.file, a.line, `An argument named "${k}" is not expected here.${suggest(k, ["prevent_destroy", "create_before_destroy", "ignore_changes", "replace_triggered_by"])}`);
        if (k === "ignore_changes") { o.ignore_changes = a.e.k === "list" ? a.e.items.map(refText) : a.e.k === "ref" && a.e.name === "all" ? ["all"] : []; continue; }
        if (k === "replace_triggered_by") continue;
        if (a.e.k !== "lit") throw new HclError("Variables not allowed", b.file, a.line, `${k} must be a plain true or false. Variables may not be used here.`);
        o[k] = !!a.e.v;
      }
      return o;
    }
    function evalAttrs(b, spec, ctx) {
      const out = {};
      const meta = ["depends_on", "lifecycle", "provider", "count", "for_each"];
      const allowed = spec ? new Set([...(spec.req || []), ...(spec.opt || []), ...Object.keys(spec.blocks || {}), ...meta]) : null;
      for (const [k, a] of Object.entries(b.attrs)) {
        if (allowed && !allowed.has(k)) throw new HclError("Unsupported argument", b.file, a.line, `An argument named "${k}" is not expected here.${spec.blocks && spec.blocks[k] ? ` "${k}" is a block, so write it without an equals sign: ${k} { … }` : suggest(k, [...allowed].filter((x) => !meta.includes(x)))}`);
        if (spec && spec.blocks && spec.blocks[k]) throw new HclError("Unsupported argument", b.file, a.line, `An argument named "${k}" is not expected here. Did you mean to define a block of type "${k}"? Write it without the equals sign: ${k} { … }`);
        if (meta.includes(k)) continue;
        out[k] = evalE(a.e, ctx);
      }
      for (const nb of b.blocks) {
        if (nb.type === "lifecycle" || nb.type === "provisioner" || nb.type === "connection") continue;
        if (nb.type === "dynamic") throw new HclError("Not supported in the simulator", b.file, nb.line, "dynamic blocks aren't simulated. Write the blocks out one by one.");
        if (spec && !(spec.blocks || {})[nb.type]) throw new HclError("Unsupported block type", b.file, nb.line, `Blocks of type "${nb.type}" are not expected here.${(spec.opt || []).includes(nb.type) ? ` "${nb.type}" is an argument, so write it with an equals sign: ${nb.type} = { … }` : suggest(nb.type, Object.keys(spec.blocks || {}))}`);
        const v = evalAttrs({ ...nb, file: b.file }, spec ? spec.blocks[nb.type] : null, ctx);
        (out[nb.type] = out[nb.type] || []).push(v);
      }
      if (spec) for (const r of spec.req || []) if (!(r in out)) throw new HclError("Missing required argument", b.file, b.line, `The argument "${r}" is required, but no definition was found.`);
      if (spec && spec.blocks) for (const [bn, bs] of Object.entries(spec.blocks)) if (bs.min && !(out[bn] || []).length) throw new HclError("Insufficient " + bn + " blocks", b.file, b.line, `At least ${bs.min} "${bn}" block${bs.min > 1 ? "s are" : " is"} required.`);
      return out;
    }
    function dependsOn(S, b) {
      const a = b.attrs.depends_on; if (!a) return [];
      if (a.e.k !== "list") throw new HclError("Invalid expression", b.file, a.line, "depends_on must be a list of references: depends_on = [aws_x.y, module.z]");
      return a.e.items.map((e) => {
        const t = refText(e), p = t.split(".");
        const ok2 = p[0] === "module" ? !!S.cfg.modules[p[1]] : p[0] === "data" ? !!S.cfg.data[`data.${p[1]}.${p[2]}`] : !!S.cfg.resources[`${p[0]}.${p[1]}`];
        if (t === "?" || !ok2) throw new HclError("Invalid depends_on reference", b.file, a.line, `References in depends_on must be to a whole object (resource, data source or module): "${t}" isn't declared here.`);
        return { text: t, key: S.prefix + (p[0] === "module" ? `module.${p[1]}` : p[0] === "data" ? `data.${p[1]}.${p[2]}` : `${p[0]}.${p[1]}`) };
      });
    }
    function block(S, kind, key) {
      const full = S.prefix + (kind === "data" ? "data." : "") + key;
      addDep(full);
      if (blocks.has(full)) return blocks.get(full);
      if (busy.has(full)) cycle(full);
      busy.add(full); const fr = { deps: new Set() }; stack.push(fr);
      try {
        const b = kind === "data" ? S.cfg.data["data." + key] : S.cfg.resources[key];
        const [type, name] = key.split(".");
        const base = S.ctx(b.file);
        const ex = expand(S, b, base);
        const dOn = dependsOn(S, b);
        const make = (addr, vars) => instance(S, b, kind, type, name, addr, vars, dOn);
        let value; const insts = [];
        if (ex.kind === "count") { value = []; for (const i of ex.keys) { const it = make(`${full}[${i}]`, { count: { index: i } }); insts.push(it); value.push(it.out); } }
        else if (ex.kind === "each") { value = {}; for (const [k, v] of ex.keys) { const it = make(`${full}["${k}"]`, { each: { key: k, value: v } }); insts.push(it); value[k] = it.out; } }
        else { const it = make(full, null); insts.push(it); value = it.out; }
        for (const d of dOn) fr.deps.add(d.key);
        fr.deps.delete(full);
        for (const it of insts) it.deps = [...fr.deps];
        blocks.set(full, value);
        return value;
      } finally { stack.pop(); busy.delete(full); }
    }
    const resBlock = (S, key) => block(S, "resource", key);
    const dataBlock = (S, key) => block(S, "data", key);
    function instance(S, b, kind, type, name, addr, vars, dOn) {
      const ctx = S.ctx(b.file, vars);
      const spec = kind === "data" ? DATA[type] : RES[type];
      const a = evalAttrs(b, spec, ctx);
      if (dOn.length) a.depends_on = dOn.map((d) => d.text);
      let out;
      if (kind === "data") {
        if (type === "aws_iam_policy_document") out = { json: JSON.stringify(policyDoc(a), null, 2), minified_json: JSON.stringify(policyDoc(a)), id: OD.hash(JSON.stringify(a)) };
        else { try { out = spec.out(s, a, E, addr); } catch (e) { if (opts.validate && e instanceof HclError) out = spec.placeholder ? spec.placeholder(a, E) : {}; else { if (e instanceof HclError) { e.file = b.file; e.line = b.line; e.detail = `with ${addr},\n${e.detail || ""}`; } throw e; } } }
        out = { ...a, ...out };
      } else {
        out = { ...a, ...spec.out(a, addr, E) };
        if ((spec.opt || []).includes("tags")) { out.tags = a.tags || null; out.tags_all = { ...defaultTags, ...(a.tags || {}) }; }
      }
      const it = { kind: kind === "data" ? "data" : "resource", type, name, addr, attrs: a, out, file: b.file, line: b.line, deps: [], lifecycle: kind === "data" ? {} : lifecycleOf(b, ctx), module: S.prefix ? S.prefix.slice(0, -1) : "", region };
      items[addr] = it;
      return it;
    }

    // ---- module calls
    function modInfo(S, n) {
      const key = `${S.prefix}module.${n}`;
      if (modInfos[key]) return modInfos[key];
      const b = S.cfg.modules[n];
      const src = literalSrc(b);
      if (!isLocalSrc(src)) return (modInfos[key] = { local: false, src });
      for (const m of ["count", "for_each"]) if (b.attrs[m]) throw new HclError("Not supported in the simulator", b.file, b.attrs[m].line, `${m} on a module call isn't simulated. Call the module once per copy instead.`);
      const dir = FS.norm(s, src, S.cfg.dir);
      if (!FS.isDir(s, dir) || !FS.list(s, dir).some((x) => x.endsWith(".tf"))) throw new HclError("Unreadable module directory", b.file, b.line, `The directory ${src} (from ${S.cfg.rel || "the root module"}) does not exist or has no .tf files.`);
      const rel = dir.startsWith(rootDir + "/") ? dir.slice(rootDir.length + 1) + "/" : dir + "/";
      const ccfg = OD.tfLoad(s, dir, rel);
      const parentCtx = S.ctx(b.file);
      const META = ["source", "version", "depends_on", "providers", "count", "for_each"];
      for (const [k, x] of Object.entries(b.attrs)) if (!META.includes(k) && !ccfg.variables[k]) throw new HclError("Unsupported argument", b.file, x.line, `An argument named "${k}" is not expected here.${suggest(k, Object.keys(ccfg.variables))}\n\n(module "${n}" only accepts the variables declared in ${rel}: ${Object.keys(ccfg.variables).join(", ") || "none"})`);
      for (const nb of b.blocks) throw new HclError("Unsupported block type", b.file, nb.line, `Blocks of type "${nb.type}" are not expected here. Module inputs are arguments: ${nb.type} = …`);
      for (const [vn, vb] of Object.entries(ccfg.variables)) if (!b.attrs[vn] && !vb.attrs.default) throw new HclError("Missing required argument", b.file, b.line, `The argument "${vn}" is required, but no definition was found.\n\n(${rel}${vb.file.slice(rel.length)} declares variable "${vn}" with no default, so module "${n}" must set it.)`);
      const dOn = dependsOn(S, b);
      const child = mkScope(ccfg, key + ".", (vn) => {
        const vb = ccfg.variables[vn], T = typeOf(vb.attrs.type && vb.attrs.type.e), x = b.attrs[vn];
        for (const d of dOn) addDep(d.key);
        const where = { name: `${key}.var.${vn}`, decl: `${vb.file}:${vb.line}`, file: b.file, line: x ? x.line : b.line };
        if (x) { const v = evalE(x.e, parentCtx); if (v == null && vb.attrs.default && vb.attrs.nullable && vb.attrs.nullable.e.v === false) return convert(evalE(vb.attrs.default.e, child.ctx(vb.file)), T, where); return convert(v, T, where); }
        return convert(evalE(vb.attrs.default.e, child.ctx(vb.file)), T, where);
      }, b.file);
      return (modInfos[key] = { local: true, src, child, b, dir });
    }
    const childOutput = (C2, o) => cached(`${C2.prefix}output.${o}`, () => { const ob = C2.cfg.outputs[o]; for (const d of dependsOn(C2, ob)) addDep(d.key); return evalE(ob.attrs.value.e, C2.ctx(ob.file)); });
    // Registry modules (terraform-aws-modules/vpc, eks, iam): modelled as one item with known inner resources.
    // Terraform links module OUTPUTS individually, so module A can use B's output while B uses one of A's;
    // our registry outputs depend only on a few "identity" inputs, so a loop is broken by evaluating just those.
    function earlyModule(S, n) {
      const b = S.cfg.modules[n], ctx = S.ctx(b.file), kind = modKind(literalSrc(b));
      const keys = { vpc: ["name", "cidr", "private_subnets", "public_subnets", "enable_nat_gateway"], eks: ["name", "cluster_name", "kubernetes_version", "cluster_version"], irsa: ["name", "role_name"] }[kind] || [];
      const a = {}; for (const k of keys) if (b.attrs[k]) a[k] = evalE(b.attrs[k].e, ctx);
      return { out: MODS[kind].out(a, S.prefix + "module." + n, E), attrs: a };
    }
    function regModule(S, n) {
      const full = `${S.prefix}module.${n}`;
      if (busy.has(full)) { addDep(full); return earlyModule(S, n); }
      addDep(full);
      if (items[full]) return items[full];
      busy.add(full); const fr = { deps: new Set() }; stack.push(fr);
      try {
        const b = S.cfg.modules[n], ctx = S.ctx(b.file);
        const src = literalSrc(b), ver = b.attrs.version ? evalE(b.attrs.version.e, ctx) : null;
        const kind = modKind(src);
        if (!kind) throw new HclError("Module not found in the simulator", b.file, b.line, `The simulator knows terraform-aws-modules/vpc/aws, terraform-aws-modules/eks/aws and terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts, plus your own local modules (source = "./modules/NAME"). "${src}" isn't one of them.`);
        const M = MODS[kind];
        const v20 = kind === "eks" && /^~>\s*20|^20\./.test(String(ver || ""));
        const allowed = new Set(["source", "version", "depends_on", "providers", ...(v20 ? M.inputsV20 : M.inputs)]);
        const a = {};
        for (const [k, x] of Object.entries(b.attrs)) {
          if (!allowed.has(k)) throw new HclError("Unsupported argument", b.file, x.line, `An argument named "${k}" is not expected here.${kind === "eks" && !v20 && M.inputsV20.includes(k) ? ` (Version 21 of the EKS module renamed its inputs: cluster_name → name, cluster_version → kubernetes_version, cluster_addons → addons, cluster_endpoint_public_access → endpoint_public_access.)` : suggest(k, [...allowed])}`);
          if (k === "depends_on" || k === "source" || k === "version" || k === "providers") continue;
          a[k] = evalE(x.e, ctx);
        }
        const dOn = dependsOn(S, b); if (dOn.length) a.depends_on = dOn.map((d) => d.text);
        for (const nb of b.blocks) throw new HclError("Unsupported block type", b.file, nb.line, `Blocks of type "${nb.type}" are not expected here. Module inputs are arguments: ${nb.type} = { … }`);
        if (kind === "eks") { a.name = a.name || a.cluster_name; a.kubernetes_version = a.kubernetes_version || a.cluster_version; a.addons = a.addons || a.cluster_addons || {}; a.endpoint_public_access = a.endpoint_public_access ?? a.cluster_endpoint_public_access; if (!a.name) throw new HclError("Missing required argument", b.file, b.line, 'The EKS module needs a cluster name: name = "…"'); }
        if (kind === "irsa" && !(a.name || a.role_name)) throw new HclError("Missing required argument", b.file, b.line, 'Give the role a name: name = "…"');
        for (const d of dOn) fr.deps.add(d.key);
        fr.deps.delete(full);
        const it = { kind: "module", mod: kind, addr: full, attrs: a, out: M.out(a, full, E), resources: M.resources(a).map((r) => `${full}.${r}`), src, ver, file: b.file, line: b.line, deps: [...fr.deps], module: S.prefix ? S.prefix.slice(0, -1) : "", region, lifecycle: {} };
        items[full] = it;
        return it;
      } finally { stack.pop(); busy.delete(full); }
    }

    // ---- evaluate everything (so errors anywhere show up, like terraform validate)
    function walk(S) {
      for (const k of Object.keys(S.cfg.data)) dataBlock(S, k.slice(5));
      for (const k of Object.keys(S.cfg.resources)) resBlock(S, k);
      for (const n of Object.keys(S.cfg.modules)) { const m = modInfo(S, n); if (m.local) { for (const vn of Object.keys(m.child.cfg.variables)) cached(`${m.child.prefix}var.${vn}`, () => m.child.input(vn)); walk(m.child); for (const o of Object.keys(m.child.cfg.outputs)) childOutput(m.child, o); } else regModule(S, n); }
      for (const [k, l] of Object.entries(S.cfg.locals)) resolve(S, "local", [k], l.line, l.file);
    }
    for (const vn of Object.keys(cfg.variables)) cached(`var.${vn}`, () => rootInput(vn));
    walk(root);
    const outputs = {}, sensitive = [];
    for (const [k, b] of Object.entries(cfg.outputs)) { outputs[k] = childOutput(root, k); if (b.attrs.sensitive && b.attrs.sensitive.e.v === true) sensitive.push(k); }
    for (const p of Object.keys(cfg.providers)) provider(p);
    return { items, outputs, sensitive, providerCfg, region, defaultTags };
  };
  function policyDoc(a) {
    const one = (x) => (x.length === 1 ? x[0] : x);
    return { Version: a.version || "2012-10-17", Statement: (a.statement || []).map((st) => {
      const o = {};
      if (st.sid) o.Sid = st.sid;
      o.Effect = st.effect || "Allow";
      if (st.actions) o.Action = one(st.actions);
      if (st.not_actions) o.NotAction = one(st.not_actions);
      if (st.resources) o.Resource = one(st.resources);
      if (st.principals) { o.Principal = {}; for (const p of st.principals) o.Principal[p.type] = one(p.identifiers); }
      if (st.condition) { o.Condition = {}; for (const c of st.condition) { o.Condition[c.test] = o.Condition[c.test] || {}; o.Condition[c.test][c.variable] = one(c.values); } }
      return o;
    }) };
  }
  OD.policyDoc = policyDoc;

  // ------------------------------------------------------------------ terraform fmt
  // Like real `terraform fmt` (hclwrite): indentation moves by at most one level per line (so `[{` is one
  // level), "=" is aligned within runs of single-line attributes, and blank lines / end of file are left alone.
  OD.tfFmt = (src) => {
    const lines = src.replace(/\t/g, "  ").split("\n");
    const out = []; let depth = 0, heredoc = null;
    for (const raw of lines) {
      if (heredoc) { out.push(raw); if (raw.trim() === heredoc) heredoc = null; continue; }
      let l = raw.trim();
      if (!l) { out.push(""); continue; }
      const code = l.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(#|\/\/).*$/, "");
      const net = (code.match(/[{[(]/g) || []).length - (code.match(/[}\])]/g) || []).length;
      const startsClose = /^[}\])]/.test(code);
      const d = Math.max(0, startsClose ? depth - 1 : depth);
      const m = /^([A-Za-z_][\w-]*|"[^"]*")\s*=\s*(?![=>])(.*)$/.exec(l);
      if (m) l = `${m[1]} = ${m[2]}`;
      out.push("  ".repeat(d) + l);
      const hd = /<<-?([A-Za-z_]\w*)\s*$/.exec(l); if (hd) heredoc = hd[1];
      depth = Math.max(0, depth + Math.sign(net));
    }
    // align "=" in runs of single-line attributes at the same indentation
    const res = out.slice();
    let i = 0;
    while (i < res.length) {
      const run = [];
      const isAttr = (x) => { const m = /^(\s*)([A-Za-z_][\w-]*|"[^"]*") +=(?![=>]) (.*)$/.exec(x); if (!m) return null; const code = m[3].replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(#|\/\/).*$/, ""); const bal = (code.match(/[{[(]/g) || []).length - (code.match(/[}\])]/g) || []).length; return bal === 0 && !/<<-?\w+$/.test(m[3]) ? m : null; };
      let j = i; let ind = null;
      while (j < res.length) { const m = isAttr(res[j]); if (!m || (ind !== null && m[1] !== ind)) break; ind = m[1]; run.push([j, m]); j++; }
      if (run.length > 1) { const w = Math.max(...run.map(([, m]) => m[2].length)); for (const [k, m] of run) res[k] = `${m[1]}${m[2].padEnd(w)} = ${m[3]}`; }
      else if (run.length === 1) { const [k, m] = run[0]; res[k] = `${m[1]}${m[2]} = ${m[3]}`; }
      i = Math.max(j, i + 1);
    }
    return res.map((l) => l.replace(/[ \t]+$/, "")).join("\n");
  };

  // ------------------------------------------------------------------ terraform CLI
  const providerOf = (type) => type.split("_")[0];
  const emptyState = (lineage) => ({ version: 4, serial: 0, lineage, state: {}, outputs: {} });
  const tfdir = (s, dir) => (s.tf.dirs[dir] = s.tf.dirs[dir] || { init: null, local: emptyState(OD.hash(dir + (s.host || ""))) });
  let errCtx = null;
  const errBox = (e) => {
    const lines = ["\x1br╷", `│ Error: ${e.message}\x1b0`, "│"];
    if (e.file) {
      lines.push(`│   on ${e.file} line ${e.line || 1}:`);
      const src = errCtx && FS.read(errCtx.s, `${errCtx.dir}/${e.file}`);
      if (src && e.line) { const l = src.split("\n")[e.line - 1]; if (l !== undefined) lines.push(`│ ${String(e.line).padStart(4)}: ${l}`); }
      lines.push("│");
    }
    for (const d of String(e.detail || "").split("\n")) lines.push(`│ ${d}`);
    lines.push("╵");
    return lines.join("\n");
  };
  OD.tfErrBox = errBox;
  const warnBox = (title, detail) => `\x1by╷\n│ Warning: ${title}\x1b0\n│\n${detail.split("\n").map((d) => `│ ${d}`).join("\n")}\n╵`;
  const backendKey = (cfg) => { if (!cfg.backend) return { type: "local" }; const a = {}; for (const [k, v] of Object.entries(cfg.backend.block.attrs)) a[k] = evalE(v.e, { fileName: cfg.backend.file, file: () => "", ref: () => { throw new HclError("Variables not allowed", cfg.backend.file, v.line, "Variables may not be used here. The backend block is read before anything else, so it needs plain values."); }, refPath: () => { throw new HclError("Variables not allowed", cfg.backend.file, v.line, "Variables may not be used here. The backend block is read before anything else, so it needs plain values."); } }); return { type: cfg.backend.type, ...a }; };
  const backendOf = (d) => (d.init && d.init.backend && d.init.backend !== "none" ? JSON.parse(d.init.backend) : { type: "local" });
  const whoAmI = (s) => (s.host === "runner" && s.env.AWS_ROLE_ARN ? `arn:aws:sts::${OD.ACCT}:assumed-role/${String(s.env.AWS_ROLE_ARN).split("/").pop()}/GitHubActions` : null);
  const denied = (s, action, arn) => `AccessDenied: User: ${whoAmI(s)} is not authorized to perform: ${action} on resource: "${arn}" because no identity-based policy allows the ${action} action`;
  const can = (s, action, arn, region) => !OD.awsAllowed || OD.awsAllowed(s, action, arn, region);

  // The state lives in a local terraform.tfstate, or in an S3 object that every machine (laptop, CI runner) shares.
  function stateRef(s, dir) {
    const d = tfdir(s, dir), bk = backendOf(d);
    if (bk.type === "s3") {
      const B = s.aws.s3[bk.bucket], objArn = `arn:aws:s3:::${bk.bucket}/${bk.key}`;
      if (!B) throw new HclError("Error refreshing state: Unable to access object", null, 0, `Unable to access object "${bk.key}" in S3 bucket "${bk.bucket}": operation error S3: HeadObject, https response error StatusCode: 404, NoSuchBucket\n\n(The state bucket doesn't exist. Did the bootstrap stack get destroyed?)`);
      if (!can(s, "s3:ListBucket", `arn:aws:s3:::${bk.bucket}`, bk.region)) throw new HclError("Error refreshing state: Unable to list objects in S3 bucket", null, 0, `operation error S3: ListObjectsV2, https response error StatusCode: 403, ${denied(s, "s3:ListBucket", `arn:aws:s3:::${bk.bucket}`)}`);
      if (!can(s, "s3:GetObject", objArn, bk.region)) throw new HclError("Error refreshing state: Unable to access object", null, 0, `Unable to access object "${bk.key}" in S3 bucket "${bk.bucket}": operation error S3: HeadObject, https response error StatusCode: 403, ${denied(s, "s3:GetObject", objArn)}`);
      const o = B.objects[bk.key];
      return { st: o && o.tfstate ? o.tfstate : emptyState(OD.hash(bk.bucket + bk.key)), where: `s3://${bk.bucket}/${bk.key}`, bk,
        save: (st) => { if (!can(s, "s3:PutObject", objArn, bk.region)) throw new HclError("Failed to save state", null, 0, `failed to upload state: operation error S3: PutObject, https response error StatusCode: 403, ${denied(s, "s3:PutObject", objArn)}`); B.objects[bk.key] = { size: 180 + 120 * Object.keys(st.state).length, tfstate: st, modified: s.tick || 0 }; if (B.versioning) B.versions = (B.versions || 0) + 1; } };
    }
    return { st: d.local, where: "terraform.tfstate", bk,
      save: (st) => {
        d.local = st;
        const res = {}; for (const [addr, x] of Object.entries(st.state)) { const m = /^(.*?)([a-z0-9_]+)\.([\w-]+)(\[.*\])?$/.exec(addr); const k = m ? `${m[1]}${m[2]}.${m[3]}` : addr; (res[k] = res[k] || { module: m && m[1] ? m[1].slice(0, -1) : undefined, mode: "managed", type: x.type, name: m ? m[3] : addr, provider: `provider["registry.terraform.io/hashicorp/${providerOf(x.type)}"]`, instances: [] }).instances.push({ index_key: m && m[4] ? JSON.parse(m[4].slice(1, -1)) : undefined, attributes: { id: x.out && (x.out.id || x.out.arn) || null } }); }
        FS.write(s, `${dir}/terraform.tfstate`, JSON.stringify({ version: 4, terraform_version: "1.13.5", serial: st.serial, lineage: st.lineage, outputs: Object.fromEntries(Object.entries(st.outputs || {}).map(([k, v]) => [k, { value: v, type: typeof v }])), resources: Object.values(res) }, null, 2) + "\n");
      } };
  }

  // Is this directory initialised for the current configuration? Returns an error box or null.
  function initCheck(s, cfg, tree) {
    const d = tfdir(s, cfg.dir);
    if (!d.init) return errBox({ message: tree.length ? "Module not installed" : "Inconsistent dependency lock file", detail: tree.length ? `This module is not yet installed. Run "terraform init" to install all modules required by this configuration.` : `The following dependency selections recorded in the lock file are inconsistent with the current configuration:\n  - provider registry.terraform.io/hashicorp/aws: required by this configuration but no version is selected\n\nTo make the initial dependency selections that will initialize the dependency lock file, run:\n  terraform init` });
    const bk = JSON.stringify(backendKey(cfg));
    if (!d.init.backendSkipped && bk !== d.init.backend) return errBox({ message: "Backend initialization required, please run \"terraform init\"", detail: `Reason: ${cfg.backend ? `Initial configuration of the requested backend "${cfg.backend.type}"` : "Unsetting the previously set backend"}\n\nThe "backend" is the interface that Terraform uses to store state,\nperform operations, etc. If this message is showing up, it means that the\nTerraform configuration you're using is using a custom configuration for\nthe Terraform backend.\n\nChanges to backend configurations require reinitialization. This allows\nTerraform to set up the new configuration, copy existing state, etc. Please run\n"terraform init" with either the "-reconfigure" or "-migrate-state" flags to\nuse the current configuration.` });
    for (const m of tree) if (!d.init.modules.includes(modSig(m))) return errBox({ message: "Module not installed", detail: `This module is not yet installed. Run "terraform init" to install all modules required by this configuration.\n\n(${m.key} → "${m.src}" was added or changed since the last init.)` });
    for (const p of providersNeeded(s, cfg, tree)) if (!d.init.providers.includes(p)) return errBox({ message: "Inconsistent dependency lock file", detail: `The following dependency selections recorded in the lock file are inconsistent with the current configuration:\n  - provider registry.terraform.io/hashicorp/${p}: required by this configuration but no version is selected\n\nTo update the locked dependency selections to match a changed configuration, run:\n  terraform init -upgrade` });
    return null;
  }
  const modSig = (m) => `${m.key}=${m.src}@${m.ver || ""}`;
  const providersNeeded = (s, cfg, tree) => {
    const p = new Set(Object.keys(cfg.requiredProviders));
    const add = (c) => { for (const a of [...Object.keys(c.resources), ...Object.keys(c.data).map((x) => x.slice(5))]) p.add(providerOf(a)); for (const k of Object.keys(c.providers)) p.add(k); };
    add(cfg);
    for (const m of tree) { if (m.local) add(OD.tfLoad(s, m.dir, m.rel)); else { p.add("aws"); if (m.kind === "eks") ["tls", "time", "cloudinit", "null"].forEach((x) => p.add(x)); } }
    return [...p].sort();
  };
  const PROVIDER_VER = (cfg, p) => { const c = cfg.requiredProviders[p]; const con = c && c.e && c.e.k === "obj" ? (c.e.items.find(([k]) => k.v === "version") || [])[1] : null; const v = con && con.k === "lit" ? con.v : ""; if (p === "aws") return /~>\s*5/.test(v) ? "5.100.0" : "6.73.0"; return { helm: "3.3.0", kubernetes: "2.38.0", tls: "4.4.2", time: "0.14.2", cloudinit: "2.4.1", null: "3.3.2", random: "3.7.2" }[p] || "1.0.0"; };
  const REG_VER = { vpc: "6.5.1", eks: "21.10.1", irsa: "6.2.3" };

  // ------------------------------------------------------------------ plan
  const typeFromAddr = (r) => r.split(".").slice(-2)[0].replace(/\[.*$/, "");
  function desired(ev) {
    const out = {};
    for (const it of Object.values(ev.items)) {
      if (it.kind === "data") continue;
      if (it.kind === "resource") out[it.addr] = { type: it.type, attrs: it.attrs, out: it.out, hash: OD.hash(JSON.stringify(it.attrs)), top: it.addr, deps: it.deps, lifecycle: it.lifecycle, file: it.file, line: it.line, region: it.region };
      else for (const r of it.resources) out[r] = { type: typeFromAddr(r), attrs: {}, out: {}, hash: OD.hash(r + JSON.stringify(it.attrs)), top: it.addr, module: true, deps: it.deps, lifecycle: {}, file: it.file, line: it.line, region: it.region };
    }
    return out;
  }
  const depMatch = (key, addr) => addr === key || addr.startsWith(key + ".") || addr.startsWith(key + "[");
  const replaceKeys = (type) => (RES[type] && RES[type].replace) || [];
  const strip = (a, ign) => { if (!ign || !ign.length) return a; if (ign.includes("all")) return {}; const o = { ...a }; for (const k of ign) delete o[k]; return o; };
  function planDiff(st, want, targets) {
    const ch = [];
    let wanted = Object.keys(want);
    if (targets.length) {
      const sel = new Set(wanted.filter((a) => targets.some((t) => depMatch(t, a) || want[a].top === t)));
      let grew = true; while (grew) { grew = false; for (const a of [...sel]) for (const k of want[a].deps || []) for (const b of wanted) if (!sel.has(b) && depMatch(k, b)) { sel.add(b); grew = true; } }
      wanted = wanted.filter((a) => sel.has(a));
    }
    for (const addr of wanted) {
      const w = want[addr], cur = st[addr];
      if (!cur) { ch.push({ addr, act: "create", w }); continue; }
      const ign = (w.lifecycle && w.lifecycle.ignore_changes) || [];
      if (OD.hash(JSON.stringify(strip(cur.attrs, ign))) === OD.hash(JSON.stringify(strip(w.attrs, ign))) && cur.hash === (ign.length ? cur.hash : w.hash)) continue;
      if (w.module) { if (cur.hash !== w.hash) ch.push({ addr, act: "update", w, cur }); continue; }
      const spec = RES[w.type] || {};
      const rep = spec.replaceAll ? JSON.stringify(cur.attrs) !== JSON.stringify(w.attrs) : replaceKeys(w.type).some((k) => JSON.stringify(cur.attrs[k]) !== JSON.stringify(w.attrs[k]));
      ch.push({ addr, act: rep ? "replace" : "update", w, cur });
    }
    for (const [addr, cur] of Object.entries(st)) if (!want[addr] && (!targets.length || targets.some((t) => depMatch(t, addr) || cur.top === t))) ch.push({ addr, act: "delete", cur });
    return ch;
  }
  function preventDestroy(ch, want) {
    for (const c of ch) {
      if (c.act !== "delete" && c.act !== "replace") continue;
      const w = want[c.addr]; if (!w || !w.lifecycle || !w.lifecycle.prevent_destroy) continue;
      return errBox({ message: "Instance cannot be destroyed", file: w.file, line: w.line, detail: `Resource ${c.addr} has lifecycle.prevent_destroy set, but the plan calls for this resource to be destroyed. To avoid this error and continue with the plan, either disable lifecycle.prevent_destroy or reduce the scope of the plan using the -target flag.` });
    }
    return null;
  }

  // ---- rendering a plan like Terraform does
  const unknownSet = (ch) => { const u = new Set(); for (const c of ch) if (c.w && (c.act === "create" || c.act === "replace")) for (const [k, v] of Object.entries(c.w.out || {})) if (!(k in c.w.attrs) && typeof v === "string" && v.length > 6 && k !== "tags_all") u.add(v); return u; };
  const isUnknown = (v, U) => typeof v === "string" && [...U].some((x) => v === x || v.includes(x));
  function show(v, U, ind = 6, sym = "+") {
    const pad = " ".repeat(ind);
    if (v === undefined) return "(known after apply)";
    if (v === null) return "null";
    if (typeof v === "string") { if (U && isUnknown(v, U)) return "(known after apply)"; if (/^[[{]/.test(v.trim())) { try { const j = JSON.parse(v); return "jsonencode(\n" + JSON.stringify(j, null, 4).split("\n").map((l) => `${pad}    ${l}`).join("\n") + `\n${pad})`; } catch { /* not json */ } } return JSON.stringify(v).replace(/\\\\/g, "\\"); }
    if (typeof v !== "object") return String(v);
    if (Array.isArray(v)) { if (!v.length) return "[]"; return "[\n" + v.map((x) => `${pad}    ${sym} ${show(x, U, ind + 4, sym)},`).join("\n") + `\n${pad}  ]`; }
    const ks = Object.keys(v); if (!ks.length) return "{}";
    const w = Math.max(...ks.map((k) => JSON.stringify(k).length));
    return "{\n" + ks.map((k) => `${pad}    ${sym} ${JSON.stringify(k).padEnd(w)} = ${show(v[k], U, ind + 4, sym)}`).join("\n") + `\n${pad}  }`;
  }
  function renderAttrs(attrs, out, U, sym, ind, old) {
    const lines = [];
    const spec = {};
    const scalars = Object.entries(attrs).filter(([k, v]) => k !== "depends_on" && !(Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x)) && (typeof v[0] === "object")));
    const computed = old ? [] : ["arn", "id"].filter((k) => out && k in out && !(k in attrs)).map((k) => [k, undefined]);
    const tagsAll = !old && out && out.tags_all && Object.keys(out.tags_all).length ? [["tags_all", out.tags_all]] : [];
    const all = [...scalars, ...computed, ...tagsAll].sort((a, b) => a[0].localeCompare(b[0]));
    const w = Math.max(0, ...all.map(([k]) => k.length));
    const pad = " ".repeat(ind);
    void spec;
    for (const [k, v] of all) {
      if (old) { const o = old[k]; if (JSON.stringify(o) === JSON.stringify(v)) continue; lines.push(`${pad}~ ${k.padEnd(w)} = ${show(o, null, ind)} -> ${show(v, U, ind)}${old.__force && old.__force.includes(k) ? " \x1br# forces replacement\x1b0" : ""}`); continue; }
      lines.push(`${pad}${sym} ${k.padEnd(w)} = ${show(v, U, ind, sym)}`);
    }
    for (const [k, v] of Object.entries(attrs)) {
      if (!(Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x)))) continue;
      if (old) { if (JSON.stringify(old[k]) === JSON.stringify(v)) continue; for (const b of v) { lines.push(`${pad}~ ${k} {`); lines.push(...renderAttrs(b, null, U, "~", ind + 4, (old[k] || [])[v.indexOf(b)] || {})); lines.push(`${pad}  }`); } continue; }
      for (const b of v) { lines.push("", `${pad}${sym} ${k} {`); lines.push(...renderAttrs(b, null, U, sym, ind + 4)); lines.push(`${pad}  }`); }
    }
    return lines;
  }
  function planText(ch, ev, U) {
    const symOf = { create: "\x1bg+\x1b0", update: "\x1by~\x1b0", replace: "\x1br-\x1b0/\x1bg+\x1b0", delete: "\x1br-\x1b0" };
    const lines = [];
    const moduleSeen = new Set();
    for (const c of ch) {
      const x = c.w || c.cur, top = x.top;
      if (x.module) {
        if (moduleSeen.has(top + c.act)) continue; moduleSeen.add(top + c.act);
        const n = ch.filter((y) => (y.w || y.cur).top === top && y.act === c.act).length;
        const it = ev && ev.items[top];
        lines.push(`  # ${top} (${n} resource${n === 1 ? "" : "s"} inside the registry module) will be ${c.act === "create" ? "created" : c.act === "delete" ? "destroyed" : "updated in-place"}`);
        if (it && c.act === "create") { const keys = Object.entries(it.attrs).filter(([k]) => !["depends_on", "tags"].includes(k)).slice(0, 6); const w = Math.max(...keys.map(([k]) => k.length), 0); for (const [k, v] of keys) lines.push(`      ${symOf[c.act]} ${k.padEnd(w)} = ${show(v, U, 6)}`); lines.push(`      … ${ch.filter((y) => (y.w || y.cur).top === top).slice(0, 4).map((y) => y.addr.slice(top.length + 1)).join(", ")}${n > 4 ? ", …" : ""}`); }
        lines.push("");
        continue;
      }
      const m = /^(.*?)([a-z0-9_]+)\.([\w-]+)(\[.*\])?$/.exec(c.addr);
      const type = m ? m[2] : x.type, name = m ? m[3] : "";
      const why = { create: "will be created", update: "will be updated in-place", replace: x.lifecycle && x.lifecycle.create_before_destroy ? "must be \x1bbreplaced\x1b0" : "must be \x1bbreplaced\x1b0", delete: "will be \x1bbdestroyed\x1b0" }[c.act];
      lines.push(`  # ${c.addr} ${why}`);
      if (c.act === "delete" && !(ev && ev.items && Object.values(ev.items).some((i) => i.addr === c.addr))) lines.push(`  # (because ${c.addr.replace(/\[.*\]$/, "")} is not in configuration)`);
      const head = c.act === "replace" ? (x.lifecycle && x.lifecycle.create_before_destroy ? "\x1bg+\x1b0/\x1br-\x1b0" : "\x1br-\x1b0/\x1bg+\x1b0") : symOf[c.act];
      lines.push(`${c.act === "replace" ? "" : "  "}${head} resource "${type}" "${name}" {`);
      if (c.act === "update" || c.act === "replace") {
        const old = { ...c.cur.attrs, __force: c.act === "replace" ? replaceKeys(type) : [] };
        lines.push(...renderAttrs(c.w.attrs, c.w.out, U, "~", 6, old));
        const same = Object.keys(c.w.attrs).filter((k) => JSON.stringify(c.cur.attrs[k]) === JSON.stringify(c.w.attrs[k])).length;
        if (same) lines.push(`        # (${same} unchanged attribute${same === 1 ? "" : "s"} hidden)`);
      } else lines.push(...renderAttrs(x.attrs, c.act === "create" ? x.out : null, U, c.act === "delete" ? "\x1br-\x1b0" : symOf.create, 6));
      lines.push("    }", "");
    }
    const n = (a) => ch.filter((c) => c.act === a || (c.act === "replace" && a !== "update")).length;
    return { text: lines.join("\n"), summary: `\x1bbPlan:\x1b0 ${n("create")} to add, ${ch.filter((c) => c.act === "update").length} to change, ${n("delete")} to destroy.` };
  }
  function outputChanges(ev, oldOut, U, destroying) {
    const lines = [];
    const keys = [...new Set([...Object.keys(destroying ? {} : ev.outputs), ...Object.keys(oldOut || {})])].sort();
    const w = Math.max(0, ...keys.map((k) => k.length));
    for (const k of keys) {
      const nv = destroying ? undefined : ev.outputs[k], ov = (oldOut || {})[k];
      const sens = ev.sensitive && ev.sensitive.includes(k);
      if (destroying || !(k in ev.outputs)) { lines.push(`  \x1br-\x1b0 ${k.padEnd(w)} = ${sens ? "(sensitive value)" : show(ov, null, 2)} -> null`); continue; }
      if (!(k in (oldOut || {}))) { lines.push(`  \x1bg+\x1b0 ${k.padEnd(w)} = ${sens ? "(sensitive value)" : show(nv, U, 2)}`); continue; }
      if (JSON.stringify(nv) !== JSON.stringify(ov) || isUnknown(nv, U)) lines.push(`  \x1by~\x1b0 ${k.padEnd(w)} = ${sens ? "(sensitive value)" : `${show(ov, null, 2)} -> ${show(nv, U, 2)}`}`);
    }
    return lines.length ? `\nChanges to Outputs:\n${lines.join("\n")}\n` : "";
  }

  // ------------------------------------------------------------------ apply: dependency order, keep going past independent failures
  const dur = (x) => (x >= 60 ? `${Math.floor(x / 60)}m${x % 60}s` : `${x}s`);
  function units(ch) {
    const u = new Map();
    for (const c of ch) { const x = c.w || c.cur; const id = x.module ? `${x.top}#${c.act === "delete" ? "del" : "up"}` : `${c.addr}`; if (!u.has(id)) u.set(id, { id, addr: x.module ? x.top : c.addr, entries: [], deps: x.deps || [], act: c.act, module: !!x.module, top: x.top }); u.get(id).entries.push(c); }
    return [...u.values()];
  }
  function topo(list, reverse) {
    const dependsOnU = (a, b) => a !== b && (a.deps || []).some((k) => depMatch(k, b.addr) || (b.module && depMatch(k, b.top)));
    const done = new Set(), out = [], visiting = new Set();
    const visit = (a) => { if (done.has(a)) return; if (visiting.has(a)) return; visiting.add(a); for (const b of list) if (reverse ? dependsOnU(b, a) : dependsOnU(a, b)) visit(b); visiting.delete(a); done.add(a); out.push(a); };
    for (const a of list) visit(a);
    return out;
  }
  function doApply(s, cfg, ev, ch, destroying, ref) {
    const out = [];
    const st = ref.st;
    if (ref.bk.type === "s3" && ref.bk.use_lockfile) out.push("Acquiring state lock. This may take a few moments...");
    const want = ev ? desired(ev) : {};
    const dels = topo(units(ch.filter((c) => c.act === "delete" || (c.act === "replace" && !(c.w.lifecycle || {}).create_before_destroy))), true);
    const ups = topo(units(ch.filter((c) => c.act !== "delete")), false);
    let added = 0, changed = 0, destroyed = 0; const errs = []; const failed = new Set();
    const blockedBy = (u) => [...failed].some((f) => (u.deps || []).some((k) => depMatch(k, f.addr) || (f.module && depMatch(k, f.top))));
    const actx = { cfg, ev, ref, dir: cfg.dir };
    for (const u of dels) {
      if (blockedBy(u)) { failed.add(u); continue; }
      const label = u.addr;
      if (!u.module) out.push(`${label}: Destroying...${u.entries[0].cur.out && u.entries[0].cur.out.id ? ` [id=${u.entries[0].cur.out.id}]` : ""}`);
      else out.push(`${label}: Destroying... (${u.entries.length} resources inside)`);
      let r;
      try { r = OD.AWS.destroy(s, u, actx); } catch (e) { r = { err: String(e.message || e) }; }
      if (r.hang) out.push(`${label}: Still destroying... [10m0s elapsed]`, `${label}: Still destroying... [20m0s elapsed]`);
      if (r.err) { errs.push({ addr: label, err: r.err }); failed.add(u); continue; }
      if (r.secs > 60) out.push(`${label}: Still destroying... [${dur(Math.min(r.secs - 10, 50))} elapsed]`);
      for (const c of u.entries) { delete st.state[c.addr]; if (c.act === "delete") destroyed++; }
      out.push(`${label}: Destruction complete after ${dur(r.secs || 1)}`);
    }
    // a "dependency" whose delete failed doesn't block creates (Terraform would stop the whole run though)
    if (!errs.length || !destroying) for (const u of ups) {
      if (destroying) break;
      if (blockedBy(u)) { failed.add(u); continue; }
      const c0 = u.entries[0], w = c0.w;
      const it = u.module ? ev.items[u.top] : ev.items[u.addr];
      const verb = u.act === "update" ? "Modifying..." : "Creating...";
      out.push(`${u.addr}: ${verb}${u.act === "update" && c0.cur.out && c0.cur.out.id ? ` [id=${c0.cur.out.id}]` : ""}`);
      let r;
      try { r = OD.AWS.apply(s, it, { ...actx, first: u.act !== "update", prev: c0.cur || null, act: u.act }); } catch (e) { r = { err: String(e.message || e) }; }
      if (r.long || r.secs >= 60) { const step = r.secs > 300 ? 120 : 30; for (let t = step; t < Math.min(r.secs, 600); t += step) out.push(`${u.addr}: Still ${u.act === "update" ? "modifying" : "creating"}... [${dur(t)} elapsed]`); }
      if (r.err) { errs.push({ addr: u.addr, err: r.err, file: it && it.file, line: it && it.line }); failed.add(u); if (r.partial && it) st.state[u.addr] = { ...stateEntry(c0, it), tainted: true }; continue; }
      for (const c of u.entries) {
        if (c.act === "replace" && (c.w.lifecycle || {}).create_before_destroy) { try { OD.AWS.destroy(s, { addr: c.addr, entries: [c], module: false, act: "delete" }, actx); } catch { /* best effort */ } }
        st.state[c.addr] = stateEntry(c, u.module ? it : ev.items[c.addr]);
        if (c.act === "create" || c.act === "replace") added++; else changed++;
      }
      out.push(`${u.addr}: ${u.act === "update" ? "Modifications" : "Creation"} complete after ${dur(r.secs || 1)}${it && it.out && it.out.id && !u.module ? ` [id=${it.out.id}]` : ""}${u.module ? `  (${u.entries.length} resources)` : ""}`);
    }
    void want;
    st.serial++;
    if (destroying) { if (!errs.length) st.outputs = {}; }
    else if (ev) st.outputs = Object.fromEntries(Object.entries(ev.outputs).filter(() => true));
    try { ref.save(st); } catch (e) { errs.push({ addr: "state", err: `${e.message}\n${e.detail || ""}` }); }
    out.push("");
    for (const e of errs) out.push(errBox({ message: e.err.split("\n")[0], file: e.file, line: e.line, detail: `with ${e.addr},\n${e.err.split("\n").slice(1).join("\n")}` }));
    if (errs.length) { if (ref.bk.type === "s3" && ref.bk.use_lockfile) out.push("Releasing state lock. This may take a few moments..."); return { out: out.join("\n"), code: 1 }; }
    if (ref.bk.type === "s3" && ref.bk.use_lockfile) out.push("Releasing state lock. This may take a few moments...", "");
    out.push(destroying ? `\x1bgDestroy complete! Resources: ${destroyed} destroyed.\x1b0` : `\x1bgApply complete! Resources: ${added} added, ${changed} changed, ${destroyed} destroyed.\x1b0`);
    if (ev && Object.keys(ev.outputs).length && !destroying) { out.push("", "\x1bgOutputs:\x1b0", ""); for (const [k, v] of Object.entries(ev.outputs)) out.push(`${k} = ${ev.sensitive.includes(k) ? "<sensitive>" : show(v, null, 0)}`); }
    return { out: out.join("\n"), code: 0 };
  }
  const stateEntry = (c, it) => { const w = c.w; const outOnly = {}; for (const [k, v] of Object.entries(w.out || {})) if (!(k in w.attrs) && k !== "tags") outOnly[k] = v; return { type: w.type, attrs: OD.clone(w.attrs), out: outOnly, hash: w.hash, top: w.top, module: !!w.module, deps: w.deps || [], region: w.region, mod: it && it.kind === "module" ? it.mod : undefined, modAttrs: it && it.kind === "module" ? OD.clone(it.attrs) : undefined, modOut: it && it.kind === "module" ? OD.clone(it.out) : undefined }; };

  // ------------------------------------------------------------------ the command
  function load(s, dir) {
    try { const cfg = OD.tfLoad(s, dir); return { cfg, tree: OD.tfModuleTree(s, cfg) }; } catch (e) { if (e instanceof HclError) return { err: errBox(e) }; throw e; }
  }
  function evaluate(s, cfg, vars, opts) {
    try { return { ev: OD.tfEval(s, cfg, vars, opts) }; } catch (e) { if (e instanceof HclError) return { err: errBox(e) }; throw e; }
  }
  const fileEndsNl = (s, p) => { const c = FS.read(s, p); return c === null || c.endsWith("\n") || c === ""; };
  void fileEndsNl;

  C.terraform = (s, a) => {
    if (s.host === "runner" && s.tools && !s.tools.terraform) return fail("terraform: command not found\n(add uses: hashicorp/setup-terraform@v3 before this step)", 127);
    let dir = s.cwd; const args = a.slice();
    while (args[0] && args[0].startsWith("-chdir=")) dir = FS.norm(s, args.shift().slice(7));
    const sub = args.shift();
    const { flags, pos } = OD.parseArgs(args.map((x) => (/^-[a-z][\w-]+/.test(x) ? "-" + x : x)), ["var", "target", "out", "var-file", "backend-config", "chdir", "replace"]);
    errCtx = { s, dir };
    if (!sub || sub === "-help" || sub === "--help" || sub === "help") return ok("Usage: terraform [global options] <subcommand> [args]\n\nMain commands:\n  init          Prepare your working directory for other commands\n  validate      Check whether the configuration is valid\n  plan          Show changes required by the current configuration\n  apply         Create or update infrastructure\n  destroy       Destroy previously-created infrastructure\n\nOther commands:\n  fmt           Reformat your configuration in the standard style\n  output        Show output values from your root module\n  providers     Show the providers required for this configuration\n  show          Show the current state or a saved plan\n  state         Advanced state management (list, show)\n  version       Show the current Terraform version\n\nGlobal options:\n  -chdir=DIR    Switch to a different working directory before executing the\n                given subcommand.");
    if (sub === "version" || sub === "-version" || sub === "-v") return ok(`Terraform v1.13.5\non ${s.host === "runner" ? "linux_amd64" : "darwin_arm64"}`);
    if (!FS.isDir(s, dir)) return fail(`Error: Invalid -chdir option: chdir ${dir}: no such file or directory`);
    if (sub === "fmt") {
      const recursive = flags.recursive; const targets = [];
      const walkF = (d) => { for (const n of FS.list(s, d).sort()) { const p = `${d}/${n}`; if (FS.isFile(s, p) && /\.(tf|tfvars)$/.test(n)) targets.push(p); else if (recursive && FS.isDir(s, p) && !n.startsWith(".")) walkF(p); } };
      if (pos[0] && FS.isFile(s, FS.norm(s, pos[0], dir))) targets.push(FS.norm(s, pos[0], dir)); else walkF(pos[0] ? FS.norm(s, pos[0], dir) : dir);
      const changed = []; const diffs = [];
      for (const p of targets) {
        try { OD.parseHcl(s.files[p], FS.base(p)); } catch (e) { if (e instanceof HclError) { errCtx = { s, dir: FS.dir ? FS.dir(p) : dir }; return fail(errBox({ ...e, message: e.message, file: p.slice(dir.length + 1) || e.file })); } throw e; }
        const f = OD.tfFmt(s.files[p]);
        if (f !== s.files[p]) { changed.push(p.slice(dir.length + 1)); if (flags.diff) diffs.push(`${p.slice(dir.length + 1)}\n--- old/${p.slice(dir.length + 1)}\n+++ new/${p.slice(dir.length + 1)}\n${OD.miniDiff ? OD.miniDiff(s.files[p], f) : ""}`); if (!flags.check) FS.write(s, p, f); }
      }
      OD.note(s, "tf-fmt" + (flags.check ? "-check" : ""));
      if (flags.check) return changed.length ? { out: changed.join("\n") + (diffs.length ? "\n" + diffs.join("\n") : ""), code: 3 } : ok();
      return ok(changed.join("\n") + (diffs.length ? "\n" + diffs.join("\n") : ""));
    }
    const L = load(s, dir); if (L.err) return fail(L.err);
    const cfg = L.cfg, tree = L.tree;
    if (!cfg.files.length) return fail(errBox({ message: "No configuration files", detail: `${sub === "init" ? "Terraform initialized in an empty directory!\n\nThe directory has no Terraform configuration files." : "Plan requires configuration to be present."} You may begin working with Terraform immediately by creating Terraform configuration files.\n\n(You're in ${dir.replace(OD.HOME, "~")}. Is this the right folder?)` }));
    const vars = {}; for (const v of OD.list(flags.var)) { const [k, ...r] = String(v).split("="); vars[k] = r.join("="); }
    const evOpts = { varFiles: OD.list(flags["var-file"]) };
    const targets = OD.list(flags.target);
    const d = tfdir(s, dir);
    if (sub === "init") {
      let bk; try { bk = backendKey(cfg); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      const out = [];
      const skip = flags.backend === "false";
      if (skip) out.push("Initializing the backend...");
      else if (bk.type === "s3") {
        for (const r of ["bucket", "key", "region"]) if (!bk[r]) return fail(errBox({ message: "Missing required argument", file: cfg.backend.file, line: cfg.backend.block.line, detail: `The argument "${r}" is required, but no definition was found.` }));
        out.push("Initializing the backend...");
        if (!s.aws.s3[bk.bucket]) return fail(`${out.join("\n")}\n${errBox({ message: "Failed to get existing workspaces: S3 bucket \"" + bk.bucket + "\" does not exist.", detail: "The referenced S3 bucket must have been previously created. If the S3 bucket\nwas created within the last minute, please wait for a minute or two and try\nagain.\n\nError: operation error S3: ListObjectsV2, https response error StatusCode: 404, api error NoSuchBucket: The specified bucket does not exist\n\n(The state bucket has to exist before any stack can store its state in it.)" })}`);
        if (s.aws.s3[bk.bucket].region && s.aws.s3[bk.bucket].region !== bk.region) return fail(`${out.join("\n")}\n${errBox({ message: "Failed to get existing workspaces: Unable to list objects in S3 bucket \"" + bk.bucket + "\"", detail: `operation error S3: ListObjectsV2, https response error StatusCode: 301, requested bucket from "${bk.region}", actual location "${s.aws.s3[bk.bucket].region}"` })}`);
        if (!can(s, "s3:ListBucket", `arn:aws:s3:::${bk.bucket}`, bk.region)) return fail(`${out.join("\n")}\n${errBox({ message: `Failed to get existing workspaces: Unable to list objects in S3 bucket "${bk.bucket}" with prefix "env:/"`, detail: `operation error S3: ListObjectsV2, https response error StatusCode: 403, ${denied(s, "s3:ListBucket", `arn:aws:s3:::${bk.bucket}`)}` })}`);
        if (bk.dynamodb_table && !bk.use_lockfile) out.push(warnBox("Deprecated Parameter", 'The parameter "dynamodb_table" is deprecated. Use parameter "use_lockfile" instead.'));
        const prevB = d.init && d.init.backend !== "none" ? JSON.parse(d.init.backend) : null;
        if (prevB && JSON.stringify(prevB) !== JSON.stringify(bk) && !flags.reconfigure && !flags["migrate-state"]) return fail(errBox({ message: "Backend configuration changed", detail: 'A change in the backend configuration has been detected, which may require migrating existing state.\n\nIf you wish to attempt automatic migration of the state, use "terraform init -migrate-state".\nIf you wish to store the current configuration with no changes to the state, use "terraform init -reconfigure".' }));
        if (!prevB && Object.keys(d.local.state).length) {
          if (flags["migrate-state"] || flags["force-copy"]) { const B = s.aws.s3[bk.bucket]; B.objects[bk.key] = { size: 2000, tfstate: OD.clone(d.local), modified: s.tick || 0 }; d.local = emptyState(d.local.lineage); out.push("Terraform has detected that the configuration specified for the backend\nhas changed. Terraform will now check for existing state in the backends.\n\nSuccessfully copied the local state to the new \"s3\" backend."); }
          else if (!flags.reconfigure) return fail(`${out.join("\n")}\nDo you want to copy existing state to the new backend?\n  Pre-existing state was found while migrating the previous "local" backend to the\n  newly configured "s3" backend. No existing state was found in the newly\n  configured "s3" backend.\n\n(Run terraform init -migrate-state to move it, or -reconfigure to start fresh.)`);
        }
        out.push(`\nSuccessfully configured the backend "s3"! Terraform will automatically\nuse this backend unless the backend configuration changes.`);
      } else if (bk.type !== "local") return fail(errBox({ message: `Unsupported backend type "${bk.type}"`, detail: "The simulator supports the s3 backend (and local state)." }));
      else out.push("Initializing the backend...");
      const mods = [];
      if (tree.length) {
        out.push("Initializing modules...");
        for (const m of tree) {
          if (m.local) out.push(`- ${m.key.replace(/^module\./, "").replace(/\.module\./g, ".")} in ${m.rel.replace(/\/$/, "")}`);
          else {
            if (!m.kind) return fail(errBox({ message: "Module not found", detail: `The simulator can download terraform-aws-modules/vpc/aws, terraform-aws-modules/eks/aws and terraform-aws-modules/iam/aws (and your own ./modules/* folders). "${m.src}" isn't one of them.` }));
            const v = REG_VER[m.kind]; out.push(`Downloading registry.terraform.io/${m.src.replace(/\/\/.*$/, "")} ${m.kind === "irsa" ? REG_VER.irsa : v} for ${m.key.replace(/^module\./, "")}...`, `- ${m.key.replace(/^module\./, "")} in .terraform/modules/${m.key.replace(/^module\./, "")}${m.kind === "irsa" ? "/modules/iam-role-for-service-accounts" : ""}`);
          }
          mods.push(modSig(m));
        }
      }
      out.push("Initializing provider plugins...");
      let provs; try { provs = providersNeeded(s, cfg, tree); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      for (const p of provs) out.push(`- Finding hashicorp/${p} versions matching "${p === "aws" ? (PROVIDER_VER(cfg, p).startsWith("5") ? "~> 5.0" : "~> 6.0") : p === "helm" ? "~> 3.0" : ">= 1.0.0"}"...`);
      for (const p of provs) out.push(`- Installing hashicorp/${p} v${PROVIDER_VER(cfg, p)}...`, `- Installed hashicorp/${p} v${PROVIDER_VER(cfg, p)} (signed by HashiCorp)`);
      out.push("Terraform has created a lock file .terraform.lock.hcl to record the provider", "selections it made above. Include this file in your version control repository", "so that Terraform can guarantee to make the same selections by default when", 'you run "terraform init" in the future.', "", "\x1bgTerraform has been successfully initialized!\x1b0", "", 'You may now begin working with Terraform. Try running "terraform plan" to see', "any changes that are required for your infrastructure. All Terraform commands", "should now work.");
      d.init = { backend: skip ? "none" : JSON.stringify(bk), modules: mods, providers: provs, backendSkipped: skip };
      if (!FS.isFile(s, `${dir}/.terraform.lock.hcl`)) FS.write(s, `${dir}/.terraform.lock.hcl`, `# This file is maintained automatically by "terraform init".\n# Manual edits may be lost in future updates.\n\n${provs.map((p) => `provider "registry.terraform.io/hashicorp/${p}" {\n  version     = "${PROVIDER_VER(cfg, p)}"\n  constraints = "${p === "aws" ? (PROVIDER_VER(cfg, p).startsWith("5") ? "~> 5.0" : "~> 6.0") : p === "helm" ? "~> 3.0" : ">= 1.0.0"}"\n  hashes = [\n    "h1:${OD.sha(p + PROVIDER_VER(cfg, p)).slice(0, 43)}=",\n  ]\n}\n`).join("\n")}`);
      FS.mkdir(s, `${dir}/.terraform`);
      OD.note(s, "tf-init:" + OD.rel(dir) + (skip ? ":nobackend" : ""));
      return ok(out.join("\n"));
    }
    if (sub === "validate") {
      if (!d.init) return fail(errBox({ message: "Missing required provider", detail: 'This configuration requires provider registry.terraform.io/hashicorp/aws, but that provider isn\'t available. You may be able to install it automatically by running:\n  terraform init' }));
      for (const m of tree) if (!d.init.modules.includes(modSig(m))) return fail(errBox({ message: "Module not installed", detail: `This module is not yet installed. Run "terraform init" to install all modules required by this configuration.` }));
      const E2 = evaluate(s, cfg, vars, { ...evOpts, validate: true });
      if (E2.err) return fail(E2.err);
      OD.note(s, "tf-validate:" + OD.rel(dir));
      return ok("\x1bgSuccess!\x1b0 The configuration is valid.\n");
    }
    if (sub === "output") {
      if (!d.init) return fail(errBox({ message: "Backend initialization required", detail: 'Run "terraform init" first.' }));
      let ref; try { ref = stateRef(s, dir); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      const o = ref.st.outputs || {};
      if (pos[0]) { if (!(pos[0] in o)) return fail(errBox({ message: "Output \"" + pos[0] + "\" not found", detail: "The output variable requested could not be found in the state file. If you recently added this to your configuration, be sure to run `terraform apply`, since the state won't be updated with new output variables until that command is run." })); return ok(flags.raw ? String(o[pos[0]]) : flags.json ? JSON.stringify(o[pos[0]]) : show(o[pos[0]], null, 0)); }
      if (flags.json) return ok(JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { sensitive: false, type: typeof v, value: v }])), null, 2));
      return ok(Object.entries(o).map(([k, v]) => `${k} = ${show(v, null, 0)}`).join("\n") || warnBox("No outputs found", "The state file either has no outputs defined, or all the defined outputs\nare empty. Please define an output in your configuration with the `output`\nkeyword and run `terraform refresh` for it to become available. If you are\nusing interpolation, please verify the interpolated value is not empty. You\ncan use the `terraform console` command to assist."));
    }
    if (sub === "state" || sub === "show") {
      if (!d.init) return fail(errBox({ message: "Backend initialization required", detail: 'Run "terraform init" first.' }));
      let ref; try { ref = stateRef(s, dir); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      const S2 = ref.st.state;
      if (sub === "show") return ok(Object.keys(S2).sort().map((k) => `# ${k}:\nresource "${S2[k].type}" "${k.split(".").pop().replace(/\[.*$/, "")}" {\n${Object.entries({ ...S2[k].attrs, ...S2[k].out }).filter(([x]) => x !== "depends_on").map(([x, v]) => `    ${x} = ${show(v, null, 4)}`).join("\n")}\n}`).join("\n\n") || "The state file is empty. No resources are represented.");
      if (pos[0] === "list") return ok(Object.keys(S2).filter((k) => !pos[1] || depMatch(pos[1], k)).sort().join("\n"));
      if (pos[0] === "show") { const x = S2[pos[1]]; return x ? ok(`# ${pos[1]}:\nresource "${x.type}" "${pos[1].split(".").pop().replace(/\[.*$/, "")}" {\n${Object.entries({ ...x.attrs, ...x.out }).filter(([k]) => k !== "depends_on").map(([k, v]) => `    ${k} = ${show(v, null, 4)}`).join("\n")}\n}`) : fail(errBox({ message: "No instance found for the given address!", detail: "This command requires that the address references one specific instance.\nTo view the available instances, use \"terraform state list\". Please modify \nthe address to reference a specific instance." })); }
      if (pos[0] === "rm") { if (!S2[pos[1]]) return fail(errBox({ message: "Invalid target address", detail: `No matching objects found. (terraform state list shows what's there.)` })); delete S2[pos[1]]; ref.st.serial++; ref.save(ref.st); return ok(`Removed ${pos[1]}\nSuccessfully removed 1 resource instance(s).`); }
      return fail("Usage: terraform state <list|show|rm> [ADDRESS]");
    }
    if (sub === "plan" || sub === "apply" || sub === "destroy") {
      const ic = initCheck(s, cfg, tree); if (ic) return fail(ic);
      if (d.init.backendSkipped && cfg.backend) return fail(errBox({ message: "Backend initialization required, please run \"terraform init\"", detail: 'Reason: Initial configuration of the requested backend "s3"\n\n(You ran terraform init -backend=false, which is only good for validate. Run terraform init to set up the backend before planning.)' }));
      let planned = null;
      if (sub === "apply" && pos[0]) {
        planned = (d.plans || {})[pos[0]];
        if (!planned || !FS.isFile(s, FS.norm(s, pos[0], dir))) return fail(errBox({ message: `Failed to load "${pos[0]}" as a plan file`, detail: `Error: stat ${pos[0]}: no such file or directory` }));
      }
      let ref; try { ref = stateRef(s, dir); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      if (planned && planned.serial !== ref.st.serial) return fail(errBox({ message: "Saved plan is stale", detail: "The given plan file can no longer be applied because the state was changed by\nanother operation after the plan was created." }));
      const E2 = evaluate(s, cfg, planned ? planned.vars : vars, planned ? planned.opts : evOpts); if (E2.err) return fail(E2.err);
      const ev = E2.ev;
      if (s.aws.locks && s.aws.locks[ref.where] && s.aws.locks[ref.where] !== s.host) return fail(errBox({ message: "Error acquiring the state lock", detail: `Error message: operation error S3: PutObject, https response error StatusCode: 412, PreconditionFailed\nLock Info:\n  Path:      ${ref.where.replace(/^s3:\/\//, "")}\n  Operation: OperationTypeApply\n  Who:       ${s.aws.locks[ref.where]}\n\nTerraform acquires a state lock to protect the state from being written\nby multiple users at the same time. Please resolve the issue above and try\nagain.` }));
      const want = desired(ev);
      const st = ref.st.state;
      const refresh = Object.keys(st).filter((k) => !st[k].module).slice(0, 40).map((k) => `${k}: Refreshing state...${st[k].out && st[k].out.id ? ` [id=${st[k].out.id}]` : ""}`).join("\n");
      if (sub === "destroy" || (sub === "plan" && flags.destroy)) {
        const ch = Object.entries(st).filter(([k, v]) => !targets.length || targets.some((t) => depMatch(t, k) || v.top === t)).map(([addr, cur]) => ({ addr, act: "delete", cur }));
        const pd = preventDestroy(ch, want); if (pd) return fail((refresh ? refresh + "\n\n" : "") + pd);
        if (!ch.length) return ok(`\nNo changes. No objects need to be destroyed.\n\nEither you have not created any objects yet or the existing objects were\nalready deleted outside of Terraform.\n\n${sub === "destroy" ? "Destroy complete! Resources: 0 destroyed." : ""}`);
        const pt = planText(ch, ev, new Set());
        const head = `${refresh ? refresh + "\n" : ""}\nTerraform used the selected providers to generate the following execution\nplan. Resource actions are indicated with the following symbols:\n  \x1br-\x1b0 destroy\n\nTerraform will perform the following actions:\n\n${pt.text}\n${pt.summary}\n${outputChanges(ev, ref.st.outputs, new Set(), true)}`;
        if (sub === "plan") { OD.note(s, "tf-plan-destroy"); return ok(head); }
        if (flags["auto-approve"]) { const r = doApply(s, cfg, ev, ch, true, ref); OD.note(s, "tf-destroy:" + OD.rel(dir)); return { out: head + "\n" + r.out, code: r.code }; }
        return { out: head + `\n\x1bbDo you really want to destroy all resources?\x1b0\n  Terraform will destroy all your managed infrastructure, as shown above.\n  There is no undo. Only 'yes' will be accepted to confirm.\n`, code: 0, pending: { kind: "tf", prompt: "  Enter a value:", dir, vars, opts: evOpts, targets, destroy: true } };
      }
      const ch = planned ? planned.ch : planDiff(st, want, targets);
      const pd = preventDestroy(ch, want); if (pd) return fail((refresh ? refresh + "\n\n" : "") + pd);
      const U = unknownSet(ch);
      const oc = outputChanges(ev, ref.st.outputs, U, false);
      if (!ch.length) {
        if (sub === "plan") { OD.note(s, "tf-plan:" + OD.rel(dir)); if (flags.out) { d.plans = d.plans || {}; d.plans[flags.out] = { ch: [], vars, opts: evOpts, serial: ref.st.serial }; FS.write(s, FS.norm(s, flags.out, dir), "(binary plan file: terraform show " + flags.out + " to read it)\n"); } if (flags["detailed-exitcode"]) return ok(`${refresh}\n\n\x1bgNo changes.\x1b0 Your infrastructure matches the configuration.`); }
        if (sub === "apply" && oc) { ref.st.outputs = ev.outputs; ref.st.serial++; ref.save(ref.st); }
        return ok(`${refresh}\n\n\x1bgNo changes.\x1b0 Your infrastructure matches the configuration.\n\nTerraform has compared your real infrastructure against your configuration\nand found no differences, so no changes are needed.${sub === "apply" ? `\n\n\x1bgApply complete! Resources: 0 added, 0 changed, 0 destroyed.\x1b0${Object.keys(ev.outputs).length ? "\n\n\x1bgOutputs:\x1b0\n\n" + Object.entries(ev.outputs).map(([k, v]) => `${k} = ${show(v, null, 0)}`).join("\n") : ""}` : ""}`);
      }
      const pt = planText(ch, ev, U);
      const syms = [...new Set(ch.map((c) => c.act))];
      const head = `${refresh ? refresh + "\n" : ""}\nTerraform used the selected providers to generate the following execution\nplan. Resource actions are indicated with the following symbols:\n${syms.includes("create") ? "  \x1bg+\x1b0 create\n" : ""}${syms.includes("update") ? "  \x1by~\x1b0 update in-place\n" : ""}${syms.includes("delete") ? "  \x1br-\x1b0 destroy\n" : ""}${syms.includes("replace") ? "\x1br-\x1b0/\x1bg+\x1b0 destroy and then create replacement\n" : ""}\nTerraform will perform the following actions:\n\n${pt.text}\n${pt.summary}\n${oc}`;
      if (sub === "plan") {
        OD.note(s, "tf-plan:" + OD.rel(dir));
        if (flags.out) { d.plans = d.plans || {}; d.plans[flags.out] = { ch, vars, opts: evOpts, serial: ref.st.serial }; FS.write(s, FS.norm(s, flags.out, dir), "(binary plan file: terraform show " + flags.out + " to read it)\n"); return ok(head + `\n─────────────────────────────────────────────────────────────────────────────\n\nSaved the plan to: ${flags.out}\n\nTo perform exactly these actions, run the following command to apply:\n    terraform apply "${flags.out}"`); }
        return { out: head + "\n─────────────────────────────────────────────────────────────────────────────\n\nNote: You didn't use the -out option to save this plan, so Terraform can't\nguarantee to take exactly these actions if you run \"terraform apply\" now.", code: flags["detailed-exitcode"] ? 2 : 0 };
      }
      if (planned || flags["auto-approve"]) { const r = doApply(s, cfg, ev, ch, false, ref); OD.note(s, "tf-apply:" + OD.rel(dir)); if (planned) delete d.plans[pos[0]]; return { out: (planned ? "" : head + "\n") + r.out, code: r.code }; }
      return { out: head + "\n\x1bbDo you want to perform these actions?\x1b0\n  Terraform will perform the actions described above.\n  Only 'yes' will be accepted to approve.\n", code: 0, pending: { kind: "tf", prompt: "  Enter a value:", dir, vars, opts: evOpts, targets } };
    }
    if (sub === "workspace") return ok("* default");
    if (sub === "providers") { let p; try { p = providersNeeded(s, cfg, tree); } catch (e) { return fail(errBox(e)); } return ok("\nProviders required by configuration:\n.\n" + p.map((x) => `├── provider[registry.terraform.io/hashicorp/${x}]`).join("\n")); }
    if (sub === "console") return fail("(The simulator doesn't have terraform console. Try terraform output, or terraform state show ADDRESS.)");
    if (sub === "refresh") return ok("(terraform refresh is deprecated: use terraform apply -refresh-only. The simulator's state is always fresh.)");
    return fail(`Terraform has no command named "${sub}".\n\nTo see all of Terraform's top-level commands, run:\n  terraform -help`);
  };
  OD.pendingHandlers.tf = (s, answer, p) => {
    if (answer !== "yes") return fail(`${answer}\n\n${p.destroy ? "Destroy" : "Apply"} cancelled.`);
    errCtx = { s, dir: p.dir };
    const L = load(s, p.dir); if (L.err) return fail(L.err);
    let ref; try { ref = stateRef(s, p.dir); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
    const E2 = evaluate(s, L.cfg, p.vars, p.opts); if (E2.err) return fail(E2.err);
    const targets = p.targets || [];
    if (p.destroy) { const ch = Object.entries(ref.st.state).filter(([k, v]) => !targets.length || targets.some((t) => depMatch(t, k) || v.top === t)).map(([addr, cur]) => ({ addr, act: "delete", cur })); const r = doApply(s, L.cfg, E2.ev, ch, true, ref); OD.note(s, "tf-destroy:" + OD.rel(p.dir)); return { out: "yes\n\n" + r.out, code: r.code }; }
    const ch = planDiff(ref.st.state, desired(E2.ev), targets);
    const r = doApply(s, L.cfg, E2.ev, ch, false, ref); OD.note(s, "tf-apply:" + OD.rel(p.dir));
    return { out: "yes\n\n" + r.out, code: r.code };
  };

  // Helpers for graders: the applied state of a stack (wherever it's stored), and the evaluated config.
  OD.tfStateOf = (s, rel) => { const dir = `${OD.ROOT}/${rel}`; try { return stateRef(s, dir).st; } catch { return emptyState("x"); } };
  OD.tfState = (s, rel) => OD.tfStateOf(s, rel).state;
  OD.tfConfig = (s, rel, vars = {}) => { const dir = `${OD.ROOT}/${rel}`; try { const cfg = OD.tfLoad(s, dir); return { cfg, ev: OD.tfEval(s, cfg, vars) }; } catch (e) { return { err: e }; } };
  OD.tfShow = show;

})();
