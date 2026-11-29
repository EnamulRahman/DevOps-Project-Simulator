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
          if (n.t === "op" && n.v === "*") { this.i += 2; e = { k: "splat", e }; continue; }
          throw new HclError("Invalid attribute name", this.file, t.line, "An attribute name is required after a dot.");
        }
        if (t.t === "op" && t.v === "[") { this.i++; this.nest++; if (this.is("op", "*")) { this.next(); this.expect("op", "]"); this.nest--; e = { k: "splat", e }; continue; } const idx = this.expr(); this.expect("op", "]"); this.nest--; e = { k: "idx", e, idx }; continue; }
        return e;
      }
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
        if (this.is("id", "for")) { let d = 1; while (d) { const x = this.next(); if (x.t === "eof") break; if (x.t === "op" && x.v === "[") d++; if (x.t === "op" && x.v === "]") d--; } this.nest--; return { k: "unsupported", what: "for expressions" }; }
        while (!this.is("op", "]")) { items.push(this.expr()); if (this.is("op", ",")) this.next(); else break; }
        this.expect("op", "]", "list"); this.nest--;
        return { k: "list", items };
      }
      if (t.t === "op" && t.v === "{") {
        this.nest++; const items = [];
        if (this.is("id", "for")) { let d = 1; while (d) { const x = this.next(); if (x.t === "eof") break; if (x.t === "op" && x.v === "{") d++; if (x.t === "op" && x.v === "}") d--; } this.nest--; return { k: "unsupported", what: "for expressions" }; }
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
    coalesce: (a) => a.find((x) => x != null && x !== ""), try: (a) => a[0], can: () => true, slice: (a) => a[0].slice(a[1], a[2]), trimspace: (a) => String(a[0]).trim(),
    base64decode: (a) => { try { return typeof atob === "function" ? atob(a[0]) : a[0]; } catch { return String(a[0]); } }, base64encode: (a) => (typeof btoa === "function" ? btoa(a[0]) : a[0]), sha256: (a) => OD.sha(a[0]),
    cidrsubnet: (a) => { const [ip] = String(a[0]).split("/"); const o = ip.split(".").map(Number); o[2] = (o[2] + Number(a[2])) % 256; return `${o.join(".")}/${Number(String(a[0]).split("/")[1]) + Number(a[1])}`; },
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
        const f = FNS[e.fn]; if (!f) throw new HclError("Call to unknown function", ctx.fileName, e.line, `There is no function named "${e.fn}".`);
        return f(e.args.map((a) => evalE(a, ctx)));
      }
      case "ref": return ctx.ref(e.name, e.line);
      case "get": { if (e.e.k === "ref" || e.e.k === "get") { const path = []; let x = e; while (x.k === "get") { path.unshift(x.key); x = x.e; } if (x.k === "ref") return ctx.refPath(x.name, path, x.line); } const v = evalE(e.e, ctx); return v == null ? undefined : v[e.key]; }
      case "idx": { const v = evalE(e.e, ctx), i = evalE(e.idx, ctx); return v == null ? undefined : v[i]; }
      case "splat": { const v = evalE(e.e, ctx); return Array.isArray(v) ? v : v == null ? [] : [v]; }
      case "unsupported": throw new HclError(`The simulator doesn't support ${e.what}`, ctx.fileName, 0, "Write the values out in full instead (it's only a few lines).");
    }
    return undefined;
  };
  const fmtVal = (v) => (typeof v === "object" ? JSON.stringify(v) : String(v));

  // ------------------------------------------------------------------ catalog of resources, data sources and modules
  const ACCT = () => OD.ACCT, REGION = () => OD.REGION;
  const tagsArg = ["tags"];
  const RES = {
    aws_s3_bucket: { req: ["bucket"], opt: ["force_destroy", "object_lock_enabled", ...tagsArg], replace: ["bucket"], out: (a) => ({ id: a.bucket, arn: `arn:aws:s3:::${a.bucket}`, bucket: a.bucket }) },
    aws_s3_bucket_versioning: { req: ["bucket"], blocks: { versioning_configuration: { req: ["status"], opt: ["mfa_delete"] } }, out: (a) => ({ id: a.bucket }) },
    aws_s3_bucket_server_side_encryption_configuration: { req: ["bucket"], blocks: { rule: { opt: ["bucket_key_enabled"], blocks: { apply_server_side_encryption_by_default: { req: ["sse_algorithm"], opt: ["kms_master_key_id"] } } } }, out: (a) => ({ id: a.bucket }) },
    aws_s3_bucket_public_access_block: { req: ["bucket"], opt: ["block_public_acls", "block_public_policy", "ignore_public_acls", "restrict_public_buckets"], out: (a) => ({ id: a.bucket }) },
    aws_ecr_repository: { req: ["name"], opt: ["image_tag_mutability", "force_delete", ...tagsArg], replace: ["name"], blocks: { image_scanning_configuration: { opt: ["scan_on_push"] }, encryption_configuration: { opt: ["encryption_type", "kms_key"] } }, out: (a) => ({ id: a.name, name: a.name, arn: `arn:aws:ecr:${REGION()}:${ACCT()}:repository/${a.name}`, repository_url: `${OD.ECR}/${a.name}`, registry_id: ACCT() }) },
    aws_ecr_lifecycle_policy: { req: ["repository", "policy"], out: (a) => ({ id: a.repository }) },
    aws_iam_openid_connect_provider: { req: ["url"], opt: ["client_id_list", "thumbprint_list", ...tagsArg], replace: ["url"], out: (a) => ({ arn: `arn:aws:iam::${ACCT()}:oidc-provider/${String(a.url).replace(/^https:\/\//, "")}`, url: String(a.url).replace(/^https:\/\//, "") }) },
    aws_iam_role: { req: ["assume_role_policy"], opt: ["name", "name_prefix", "description", "path", "max_session_duration", "force_detach_policies", "managed_policy_arns", "permissions_boundary", ...tagsArg], replace: ["name"], out: (a, addr) => { const n = a.name || addr.split(".").pop(); return { name: n, id: n, arn: `arn:aws:iam::${ACCT()}:role/${n}`, unique_id: "AROA" + OD.hash(n).toUpperCase() }; } },
    aws_iam_role_policy: { req: ["role", "policy"], opt: ["name", "name_prefix"], out: (a, addr) => ({ id: `${a.role}:${a.name || addr.split(".").pop()}`, name: a.name || addr.split(".").pop() }) },
    aws_iam_policy: { req: ["policy"], opt: ["name", "name_prefix", "description", "path", ...tagsArg], out: (a, addr) => { const n = a.name || addr.split(".").pop(); return { arn: `arn:aws:iam::${ACCT()}:policy/${n}`, name: n, id: n }; } },
    aws_iam_role_policy_attachment: { req: ["role", "policy_arn"], out: (a) => ({ id: `${a.role}-${OD.hash(a.policy_arn)}` }) },
    aws_eks_addon: { req: ["cluster_name", "addon_name"], opt: ["addon_version", "service_account_role_arn", "resolve_conflicts_on_create", "resolve_conflicts_on_update", "configuration_values", "preserve", ...tagsArg], out: (a) => ({ id: `${a.cluster_name}:${a.addon_name}`, arn: `arn:aws:eks:${REGION()}:${ACCT()}:addon/${a.cluster_name}/${a.addon_name}` }) },
    aws_route53_record: { req: ["zone_id", "name", "type"], opt: ["ttl", "records", "allow_overwrite"], blocks: { alias: { req: ["name", "zone_id", "evaluate_target_health"] } }, out: (a) => ({ fqdn: a.name, id: `${a.zone_id}_${a.name}_${a.type}` }) },
    helm_release: { req: ["name", "chart"], opt: ["repository", "namespace", "create_namespace", "version", "values", "set", "set_sensitive", "wait", "timeout", "atomic", "cleanup_on_fail", "dependency_update", "max_history", "skip_crds", "force_update", "recreate_pods"], blocks: { set: { req: ["name", "value"], opt: ["type"] } }, replace: ["name", "namespace"], out: (a) => ({ id: a.name, name: a.name, namespace: a.namespace || "default", status: "deployed" }) },
  };
  const DATA = {
    aws_route53_zone: { opt: ["name", "zone_id", "private_zone"], out: (s, a) => { const z = s.aws.route53[String(a.name || "").replace(/\.$/, "")]; if (!z) throw new HclError("no matching Route 53 Hosted Zone found", null, 0, `There's no hosted zone called "${a.name}". Ours is ${OD.ZONE}.`); return { zone_id: z.id, id: z.id, arn: `arn:aws:route53:::hostedzone/${z.id}`, name: a.name, name_servers: ["ns-123.awsdns-15.com", "ns-1012.awsdns-62.net"] }; } },
    aws_caller_identity: { opt: [], out: () => ({ account_id: ACCT(), arn: `arn:aws:iam::${ACCT()}:user/dev`, user_id: "AIDAEXAMPLEUSER", id: ACCT() }) },
    aws_region: { opt: ["name", "region"], out: () => ({ name: REGION(), region: REGION(), id: REGION() }) },
    aws_availability_zones: { opt: ["state"], out: () => ({ names: ["a", "b", "c"].map((x) => REGION() + x), id: REGION() }) },
    aws_eks_cluster: { opt: ["name"], out: (s, a) => ({ name: a.name, endpoint: `https://${OD.hash(a.name).toUpperCase()}.gr7.${REGION()}.eks.amazonaws.com`, certificate_authority: [{ data: "LS0tLS1CRUdJTi..." }] }) },
    aws_eks_cluster_auth: { opt: ["name"], out: () => ({ token: "k8s-aws-v1.aHR0cHM6Ly9zdHM..." }) },
    aws_iam_policy_document: { opt: ["version", "source_policy_documents", "override_policy_documents"], blocks: { statement: { opt: ["sid", "effect", "actions", "not_actions", "resources", "not_resources"], blocks: { principals: { req: ["type", "identifiers"] }, condition: { req: ["test", "variable", "values"] } } } }, out: null },
  };
  const MODS = {
    vpc: { match: /^terraform-aws-modules\/vpc\/aws$/, inputs: ["name", "cidr", "azs", "private_subnets", "public_subnets", "intra_subnets", "database_subnets", "enable_nat_gateway", "single_nat_gateway", "one_nat_gateway_per_az", "enable_dns_hostnames", "enable_dns_support", "public_subnet_tags", "private_subnet_tags", "tags", "map_public_ip_on_launch", "enable_vpn_gateway", "create_igw", "manage_default_network_acl", "manage_default_security_group"],
      out: (a, n) => ({ vpc_id: "vpc-0" + OD.hash(n + a.cidr).slice(0, 16), vpc_cidr_block: a.cidr, private_subnets: (a.private_subnets || []).map((c, i) => "subnet-0" + OD.hash("priv" + c + i).slice(0, 16)), public_subnets: (a.public_subnets || []).map((c, i) => "subnet-0" + OD.hash("pub" + c + i).slice(0, 16)), azs: a.azs, nat_public_ips: a.enable_nat_gateway ? ["18.135.20.7"] : [], natgw_ids: a.enable_nat_gateway ? ["nat-0" + OD.hash(n).slice(0, 16)] : [] }),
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

  // ------------------------------------------------------------------ load a configuration directory
  OD.tfLoad = (s, dir) => {
    const files = FS.list(s, dir).filter((n) => n.endsWith(".tf") && FS.isFile(s, `${dir}/${n}`));
    const cfg = { dir, files, resources: {}, data: {}, modules: {}, variables: {}, locals: {}, outputs: {}, providers: {}, backend: null, requiredProviders: {}, terraformBlocks: 0 };
    for (const f of files) {
      const body = OD.parseHcl(s.files[`${dir}/${f}`], f);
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
          case "provider": need(1, "the provider name"); cfg.providers[b.labels[0]] = b; break;
          case "variable": need(1, "the variable name"); cfg.variables[b.labels[0]] = b; break;
          case "output": need(1, "the output name"); cfg.outputs[b.labels[0]] = b; break;
          case "locals": for (const [k, v] of Object.entries(b.attrs)) { if (cfg.locals[k]) throw new HclError("Duplicate local value definition", f, v.line, `A local value named "${k}" was already defined.`); cfg.locals[k] = { ...v, file: f }; } break;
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
          case "data": { need(2, "a data source type and a name"); const addr = `data.${b.labels[0]}.${b.labels[1]}`; if (!DATA[b.labels[0]]) throw new HclError("Invalid data source", f, b.line, `The provider hashicorp/${b.labels[0].split("_")[0]} does not support data source "${b.labels[0]}".${suggest(b.labels[0], Object.keys(DATA))}`); cfg.data[addr] = b; break; }
          case "module": {
            need(1, "the module name");
            if (cfg.modules[b.labels[0]]) throw new HclError("Duplicate module call", f, b.line, `A module call named "${b.labels[0]}" was already defined.`);
            if (!b.attrs.source) throw new HclError('Missing required argument', f, b.line, 'The argument "source" is required, but no definition was found.');
            cfg.modules[b.labels[0]] = b; break;
          }
          case "import": case "moved": case "removed": case "check": break;
          default: throw new HclError("Unsupported block type", f, b.line, `Blocks of type "${b.type}" are not expected here.${suggest(b.type, ["resource", "module", "provider", "variable", "output", "locals", "data", "terraform"])}`);
        }
      }
    }
    return cfg;
  };

  // Evaluate the whole configuration. Returns { items: {addr: {kind, type, name, attrs, out, deps, resources}}, outputs, errs }
  OD.tfEval = (s, cfg, varsIn = {}) => {
    const done = {}, busy = new Set(), localsDone = {};
    const items = {};
    const tfvars = (() => { const t = FS.read(s, `${cfg.dir}/terraform.tfvars`); if (!t) return {}; const b = OD.parseHcl(t, "terraform.tfvars"); const o = {}; for (const [k, v] of Object.entries(b.attrs)) o[k] = evalE(v.e, baseCtx("terraform.tfvars")); return o; })();
    function baseCtx(fileName) {
      return {
        fileName,
        file: (p, line) => { const abs = FS.norm(s, String(p), cfg.dir); const c = FS.read(s, abs); if (c === null) throw new HclError("Invalid function argument", fileName, line, `Invalid value for "path" parameter: no file exists at "${p}"; this function works only with files that are distributed as part of the configuration source code.`); return c; },
        ref: (name, line) => { throw new HclError("Invalid reference", fileName, line, `A reference to a resource type must be followed by at least one attribute access, specifying the resource name. ("${name}" on its own isn't a value.)`); },
        refPath: (root, path, line) => resolve(root, path, line, fileName),
      };
    }
    function resolve(root, path, line, fileName) {
      const miss = (what, detail) => { throw new HclError(what, fileName, line, detail); };
      if (root === "var") { const n = path[0]; if (Object.hasOwn(varsIn, n)) return dig(varsIn[n], path.slice(1)); if (Object.hasOwn(tfvars, n)) return dig(tfvars[n], path.slice(1)); const v = cfg.variables[n]; if (!v) miss("Reference to undeclared input variable", `An input variable with the name "${n}" has not been declared. This variable can be declared with a variable "${n}" {} block.`); if (!v.attrs.default) miss("No value for required variable", `The root module input variable "${n}" is not set, and has no default value. Use a -var or -var-file command line argument to provide a value for this variable.`); return dig(evalE(v.attrs.default.e, baseCtx(v.file)), path.slice(1)); }
      if (root === "local") { const n = path[0]; const l = cfg.locals[n]; if (!l) miss("Reference to undeclared local value", `A local value with the name "${n}" has not been declared.${suggest(n, Object.keys(cfg.locals))}`); if (!Object.hasOwn(localsDone, n)) { if (busy.has("local." + n)) miss("Cycle in local values", n); busy.add("local." + n); localsDone[n] = evalE(l.e, baseCtx(l.file)); busy.delete("local." + n); } return dig(localsDone[n], path.slice(1)); }
      if (root === "path") { if (path[0] === "module" || path[0] === "root" || path[0] === "cwd") return cfg.dir; miss("Invalid path attribute", `path.${path[0]} isn't a thing. Use path.module.`); }
      if (root === "module") { const n = path[0]; if (!cfg.modules[n]) miss("Reference to undeclared module", `No module call named "${n}" is declared in the root module.${suggest(n, Object.keys(cfg.modules))}`); const it = busy.has("module." + n) ? earlyModule(n) : evalItem("module." + n); if (path.length < 2) return it.out; if (!Object.hasOwn(it.out, path[1])) miss("Unsupported attribute", `This object does not have an attribute named "${path[1]}".${suggest(path[1], Object.keys(it.out))}`); return dig(it.out[path[1]], path.slice(2)); }
      if (root === "data") { const addr = `data.${path[0]}.${path[1]}`; if (!cfg.data[addr]) miss("Reference to undeclared resource", `A data resource "${path[0]}" "${path[1]}" has not been declared in the root module.`); const it = evalItem(addr); return dig(it.out, path.slice(2)); }
      if (root === "each" || root === "count") miss("Not supported in the simulator", "count and for_each aren't simulated. Write each resource out separately.");
      if (root === "terraform") return "default";
      const addr = `${root}.${path[0]}`;
      if (!cfg.resources[addr]) { if (RES[root] || /^(aws|helm|kubernetes|random)_/.test(root)) miss("Reference to undeclared resource", `A managed resource "${root}" "${path[0]}" has not been declared in the root module.${suggest(addr, Object.keys(cfg.resources))}`); miss("Reference to undeclared resource", `There's nothing called "${root}" here. Valid references start with var., local., module., data., or a resource type like aws_s3_bucket.`); }
      const it = evalItem(addr); if (path.length < 2) return it.out;
      const v = it.out[path[1]];
      if (v === undefined && !Object.hasOwn(it.attrs, path[1])) miss("Unsupported attribute", `This object has no argument, nested block, or exported attribute named "${path[1]}".${suggest(path[1], Object.keys(it.out))}`);
      return dig(v === undefined ? it.attrs[path[1]] : v, path.slice(2));
    }
    const dig = (v, p) => p.reduce((a, k) => (a == null ? a : a[k]), v);
    function evalAttrs(b, spec, ctx, where) {
      const out = {};
      const allowed = spec ? new Set([...(spec.req || []), ...(spec.opt || []), ...Object.keys(spec.blocks || {}), "depends_on", "lifecycle", "provider", "count", "for_each"]) : null;
      for (const [k, a] of Object.entries(b.attrs)) {
        if (allowed && !allowed.has(k)) throw new HclError("Unsupported argument", b.file, a.line, `An argument named "${k}" is not expected here.${suggest(k, [...allowed])}`);
        if (k === "count" || k === "for_each") throw new HclError("Not supported in the simulator", b.file, a.line, "count and for_each aren't simulated. Write each resource out separately.");
        if (k === "depends_on") { out.depends_on = a.e.k === "list" ? a.e.items.map(refText) : []; continue; }
        if (k === "lifecycle" || k === "provider") continue;
        out[k] = evalE(a.e, ctx);
      }
      for (const nb of b.blocks) {
        if (nb.type === "lifecycle") continue;
        if (spec && !(spec.blocks || {})[nb.type]) throw new HclError("Unsupported block type", b.file, nb.line, `Blocks of type "${nb.type}" are not expected here.${spec.opt && spec.opt.includes(nb.type) ? ` "${nb.type}" is an argument, so write it with an equals sign: ${nb.type} = { … }` : ""}`);
        const v = evalAttrs({ ...nb, file: b.file }, spec ? spec.blocks[nb.type] : null, ctx, where);
        (out[nb.type] = out[nb.type] || []).push(v);
      }
      if (spec) for (const r of spec.req || []) if (!(r in out)) throw new HclError("Missing required argument", b.file, b.line, `The argument "${r}" is required, but no definition was found.`);
      return out;
    }
    const refText = (e) => { const p = []; let x = e; while (x.k === "get") { p.unshift(x.key); x = x.e; } return x.k === "ref" ? [x.name, ...p].join(".") : "?"; };
    // Terraform links module OUTPUTS individually, so module A can use B's output while B uses one of A's.
    // Our module outputs only depend on a few "identity" inputs, so evaluate just those.
    function earlyModule(n) {
      const b = cfg.modules[n], ctx = baseCtx(b.file);
      const src = evalE(b.attrs.source.e, ctx), kind = modKind(src);
      const keys = { vpc: ["name", "cidr", "private_subnets", "public_subnets", "enable_nat_gateway"], eks: ["name", "cluster_name", "kubernetes_version", "cluster_version"], irsa: ["name", "role_name"] }[kind] || [];
      const a = {}; for (const k of keys) if (b.attrs[k]) a[k] = evalE(b.attrs[k].e, ctx);
      return { out: MODS[kind].out(a, "module." + n), attrs: a };
    }
    function evalItem(addr) {
      if (done[addr]) return done[addr];
      if (busy.has(addr)) throw new HclError("Cycle", null, 0, `Cycle: ${[...busy, addr].join(" → ")}`);
      busy.add(addr);
      let it;
      if (addr.startsWith("module.")) {
        const b = cfg.modules[addr.slice(7)], ctx = baseCtx(b.file);
        const src = evalE(b.attrs.source.e, ctx), ver = b.attrs.version ? evalE(b.attrs.version.e, ctx) : null;
        const kind = modKind(src);
        if (!kind) throw new HclError("Module not found in the simulator", b.file, b.line, `The simulator knows terraform-aws-modules/vpc/aws, terraform-aws-modules/eks/aws and terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts. "${src}" isn't one of them.`);
        const M = MODS[kind];
        const v20 = kind === "eks" && /^~>\s*20|^20\./.test(String(ver || ""));
        const allowed = new Set(["source", "version", "depends_on", "providers", ...(v20 ? M.inputsV20 : M.inputs)]);
        const a = {};
        for (const [k, x] of Object.entries(b.attrs)) {
          if (!allowed.has(k)) throw new HclError("Unsupported argument", b.file, x.line, `An argument named "${k}" is not expected here.${kind === "eks" && !v20 && M.inputsV20.includes(k) ? ` (Version 21 of the EKS module renamed its inputs: cluster_name → name, cluster_version → kubernetes_version, cluster_addons → addons, cluster_endpoint_public_access → endpoint_public_access.)` : suggest(k, [...allowed])}`);
          if (k === "depends_on") { a.depends_on = x.e.k === "list" ? x.e.items.map(refText) : []; continue; }
          a[k] = evalE(x.e, ctx);
        }
        for (const nb of b.blocks) throw new HclError("Unsupported block type", b.file, nb.line, `Blocks of type "${nb.type}" are not expected here. Module inputs are arguments: ${nb.type} = { … }`);
        if (kind === "eks") { a.name = a.name || a.cluster_name; a.kubernetes_version = a.kubernetes_version || a.cluster_version; a.addons = a.addons || a.cluster_addons || {}; a.endpoint_public_access = a.endpoint_public_access ?? a.cluster_endpoint_public_access; if (!a.name) throw new HclError("Missing required argument", b.file, b.line, 'The EKS module needs a cluster name: name = "…"'); }
        if (kind === "irsa" && !(a.name || a.role_name)) throw new HclError("Missing required argument", b.file, b.line, 'Give the role a name: name = "…"');
        it = { kind: "module", mod: kind, addr, attrs: a, out: M.out(a, addr), resources: M.resources(a).map((r) => `${addr}.${r}`), src, ver, file: b.file, line: b.line };
      } else if (addr.startsWith("data.")) {
        const b = cfg.data[addr], [, type, name] = addr.split("."), D = DATA[type];
        const a = evalAttrs(b, D, baseCtx(b.file), addr);
        let out;
        if (type === "aws_iam_policy_document") out = { json: JSON.stringify(policyDoc(a)), id: name };
        else { try { out = D.out(s, a); } catch (e) { if (e instanceof HclError) { e.file = b.file; e.line = b.line; } throw e; } }
        it = { kind: "data", type, name, addr, attrs: a, out: { ...a, ...out }, file: b.file, line: b.line };
      } else {
        const b = cfg.resources[addr], [type, name] = addr.split("."), spec = RES[type];
        const a = evalAttrs(b, spec, baseCtx(b.file), addr);
        it = { kind: "resource", type, name, addr, attrs: a, out: { ...a, ...spec.out(a, addr) }, file: b.file, line: b.line };
      }
      busy.delete(addr); done[addr] = it; return it;
    }
    const all = [...Object.keys(cfg.data), ...Object.keys(cfg.modules).map((m) => "module." + m), ...Object.keys(cfg.resources)];
    for (const a of all) items[a] = evalItem(a);
    for (const [k, l] of Object.entries(cfg.locals)) resolve("local", [k], l.line, l.file);
    const outputs = {};
    for (const [k, b] of Object.entries(cfg.outputs)) { if (!b.attrs.value) throw new HclError("Missing required argument", b.file, b.line, 'The argument "value" is required, but no definition was found.'); outputs[k] = evalE(b.attrs.value.e, baseCtx(b.file)); }
    const providerCfg = {};
    for (const [k, b] of Object.entries(cfg.providers)) {
      const ctx = baseCtx(b.file); const a = {};
      for (const [n, x] of Object.entries(b.attrs)) a[n] = evalE(x.e, ctx);
      for (const nb of b.blocks) { a[nb.type] = {}; for (const [n, x] of Object.entries(nb.attrs)) a[nb.type][n] = evalE(x.e, ctx); for (const nb2 of nb.blocks) { a[nb.type][nb2.type] = {}; for (const [n, x] of Object.entries(nb2.attrs)) a[nb.type][nb2.type][n] = evalE(x.e, ctx); } }
      providerCfg[k] = a;
    }
    return { items, outputs, providerCfg };
  };
  function policyDoc(a) {
    return { Version: a.version || "2012-10-17", Statement: (a.statement || []).map((st) => {
      const o = { Effect: st.effect || "Allow" };
      if (st.sid) o.Sid = st.sid;
      if (st.actions) o.Action = st.actions;
      if (st.resources) o.Resource = st.resources;
      if (st.principals) { o.Principal = {}; for (const p of st.principals) o.Principal[p.type] = p.identifiers.length === 1 ? p.identifiers[0] : p.identifiers; }
      if (st.condition) { o.Condition = {}; for (const c of st.condition) { o.Condition[c.test] = o.Condition[c.test] || {}; o.Condition[c.test][c.variable] = c.values.length === 1 ? c.values[0] : c.values; } }
      return o;
    }) };
  }

  // ------------------------------------------------------------------ terraform fmt
  OD.tfFmt = (src) => {
    const lines = src.replace(/\t/g, "  ").split("\n");
    const out = []; let depth = 0, heredoc = null;
    for (const raw of lines) {
      if (heredoc) { out.push(raw.replace(/\s+$/, "")); if (raw.trim() === heredoc) heredoc = null; continue; }
      let l = raw.trim();
      if (!l) { out.push(""); continue; }
      const code = l.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(#|\/\/).*$/, "");
      const lead = (code.match(/^[}\]\)]+/) || [""])[0].length;
      const opens = (code.match(/[{[(]/g) || []).length, closes = (code.match(/[}\])]/g) || []).length;
      const d = Math.max(0, depth - lead);
      const m = /^([A-Za-z_][\w-]*|"[^"]*")\s*=\s*(?![=>])(.*)$/.exec(l);
      if (m) l = `${m[1]} = ${m[2]}`;
      out.push("  ".repeat(d) + l);
      const hd = /<<-?([A-Za-z_]\w*)\s*$/.exec(l); if (hd) heredoc = hd[1];
      depth = Math.max(0, depth + opens - closes);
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
    let txt = res.join("\n").replace(/\n{3,}/g, "\n\n");
    if (!txt.endsWith("\n")) txt += "\n";
    return txt.replace(/\n+$/, "\n");
  };

  // ------------------------------------------------------------------ terraform CLI
  const providerOf = (type) => type.split("_")[0];
  const tfdir = (s, dir) => (s.tf.dirs[dir] = s.tf.dirs[dir] || { init: null, state: {}, outputs: {}, serial: 0 });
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
  const backendKey = (cfg, s) => { if (!cfg.backend) return { type: "local" }; const a = {}; for (const [k, v] of Object.entries(cfg.backend.block.attrs)) a[k] = evalE(v.e, { fileName: cfg.backend.file, file: () => "", ref: () => { throw new HclError("Variables not allowed", cfg.backend.file, v.line, "Variables may not be used here. The backend block is read before anything else, so it needs plain values."); }, refPath: () => { throw new HclError("Variables not allowed", cfg.backend.file, v.line, "Variables may not be used here. The backend block is read before anything else, so it needs plain values."); } }); return { type: cfg.backend.type, ...a }; };
  const stateOf = (s, dir) => tfdir(s, dir);

  // Check the configuration is initialised; returns an error box string or null
  function initCheck(s, cfg) {
    const d = tfdir(s, cfg.dir);
    if (!d.init) return errBox({ message: Object.keys(cfg.modules).length ? "Module not installed" : "Inconsistent dependency lock file", detail: Object.keys(cfg.modules).length ? `This module is not yet installed. Run "terraform init" to install all modules required by this configuration.` : "The configuration needs providers that aren't installed yet.\n\nTo make the initial dependency selections that will initialize the dependency lock file, run:\n  terraform init" });
    const bk = JSON.stringify(backendKey(cfg, s));
    if (bk !== d.init.backend) return errBox({ message: "Backend initialization required, please run \"terraform init\"", detail: `Reason: ${cfg.backend ? `Initial configuration of the requested backend "${cfg.backend.type}"` : "Unsetting the previously set backend"}\n\nThe "backend" is the interface that Terraform uses to store state. Changes to backend configurations require reinitialization.` });
    for (const [n, b] of Object.entries(cfg.modules)) { const key = `${n}=${b.attrs.source ? JSON.stringify(b.attrs.source.e) + JSON.stringify(b.attrs.version ? b.attrs.version.e : null) : ""}`; if (!d.init.modules.includes(key)) return errBox({ message: "Module not installed", file: b.file, line: b.line, detail: `This module is not yet installed. Run "terraform init" to install all modules required by this configuration.` }); }
    for (const p of providersNeeded(cfg)) if (!d.init.providers.includes(p)) return errBox({ message: "Inconsistent dependency lock file", detail: `The following dependency selections recorded in the lock file are inconsistent with the current configuration:\n  - provider registry.terraform.io/hashicorp/${p}: required by this configuration but no version is selected\n\nTo update the locked dependency selections to match a changed configuration, run:\n  terraform init -upgrade` });
    return null;
  }
  const providersNeeded = (cfg) => { const p = new Set(Object.keys(cfg.requiredProviders)); for (const a of [...Object.keys(cfg.resources), ...Object.keys(cfg.data).map((x) => x.slice(5))]) p.add(providerOf(a)); if (Object.keys(cfg.modules).length) { p.add("aws"); } for (const k of Object.keys(cfg.providers)) p.add(k); if (Object.values(cfg.modules).some((m) => /eks\/aws/.test(JSON.stringify(m.attrs.source.e)))) { p.add("tls"); p.add("time"); p.add("cloudinit"); p.add("null"); } return [...p].sort(); };

  // desired resources (flattened) for diffing: addr -> {type, attrs, hash, parent}
  function desired(ev) {
    const out = {};
    for (const it of Object.values(ev.items)) {
      if (it.kind === "data") continue;
      if (it.kind === "resource") out[it.addr] = { type: it.type, attrs: it.attrs, hash: OD.hash(JSON.stringify(it.attrs)), top: it.addr };
      else for (const r of it.resources) out[r] = { type: r.split(".").slice(-2)[0].replace(/\[.*$/, ""), attrs: {}, hash: OD.hash(r + JSON.stringify(it.attrs)), top: it.addr, module: true };
    }
    return out;
  }
  const replaceKeys = (type) => (RES[type] && RES[type].replace) || [];

  function planDiff(s, cfg, ev, target) {
    const st = stateOf(s, cfg.dir).state;
    const want = desired(ev);
    const ch = [];
    for (const [addr, w] of Object.entries(want)) {
      if (target && !(w.top === target || addr === target || addr.startsWith(target + "."))) continue;
      const cur = st[addr];
      if (!cur) ch.push({ addr, act: "create", w });
      else if (cur.hash !== w.hash) { const rk = replaceKeys(w.type); const rep = rk.some((k) => JSON.stringify(cur.attrs[k]) !== JSON.stringify(w.attrs[k])) || (w.module && cur.top === w.top && w.type === "aws_eks_cluster" && false); ch.push({ addr, act: rep ? "replace" : "update", w, cur }); }
    }
    for (const [addr, cur] of Object.entries(st)) if (!want[addr] && (!target || cur.top === target || addr === target || addr.startsWith(target + "."))) ch.push({ addr, act: "delete", cur });
    return ch;
  }
  const show = (v, ind) => { if (v === undefined) return "(known after apply)"; if (typeof v === "string") return `"${v}"`; if (typeof v !== "object" || v === null) return String(v); const j = JSON.stringify(v); return j.length < 70 ? j.replace(/":/g, '" = ').replace(/,"/g, ', "') : `${Array.isArray(v) ? "[" : "{"} … ${Array.isArray(v) ? v.length + " items ]" : Object.keys(v).length + " keys }"}`; };
  function planText(ch, ev) {
    const sym = { create: "\x1bg+\x1b0", update: "~", replace: "\x1br-\x1b0/\x1bg+\x1b0", delete: "\x1br-\x1b0" };
    const lines = [];
    const moduleSeen = new Set();
    for (const c of ch) {
      const top = (c.w || c.cur).top;
      if ((c.w || c.cur).module) {
        if (moduleSeen.has(top + c.act)) continue; moduleSeen.add(top + c.act);
        const n = ch.filter((x) => (x.w || x.cur).top === top && x.act === c.act).length;
        const it = ev && ev.items[top];
        lines.push(`  # ${top} (${n} resource${n === 1 ? "" : "s"} inside the module) will be ${c.act === "create" ? "created" : c.act === "delete" ? "destroyed" : "updated in-place"}`);
        if (it && c.act === "create") { const keys = Object.entries(it.attrs).filter(([k]) => !["depends_on", "tags", "source", "version"].includes(k)).slice(0, 6); for (const [k, v] of keys) lines.push(`      ${sym[c.act]} ${k.padEnd(18)} = ${show(v)}`); lines.push(`      ${ch.filter((x) => (x.w || x.cur).top === top).slice(0, 4).map((x) => x.addr.slice(top.length + 1)).join(", ")}${n > 4 ? ", …" : ""}`); }
        lines.push("");
        continue;
      }
      const [type, name] = c.addr.split(".");
      lines.push(`  # ${c.addr} will be ${{ create: "created", update: "updated in-place", replace: "replaced (destroyed, then created)", delete: "destroyed" }[c.act]}`);
      lines.push(`  ${sym[c.act]} resource "${type}" "${name}" {`);
      const attrs = (c.w || c.cur).attrs;
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "depends_on") continue;
        if (c.act === "update" || c.act === "replace") { const old = c.cur.attrs[k]; if (JSON.stringify(old) === JSON.stringify(v)) continue; lines.push(`      ~ ${k.padEnd(20)} = ${show(old)} -> ${show(v)}${replaceKeys(type).includes(k) ? " \x1br# forces replacement\x1b0" : ""}`); }
        else lines.push(`      ${sym[c.act]} ${k.padEnd(20)} = ${show(v)}`);
      }
      if (c.act === "create") lines.push(`      ${sym.create} ${"arn".padEnd(20)} = (known after apply)`, `      ${sym.create} ${"id".padEnd(20)} = (known after apply)`);
      lines.push("    }", "");
    }
    const n = (a) => ch.filter((c) => c.act === a || (c.act === "replace" && a !== "update")).length;
    return { text: lines.join("\n"), summary: `Plan: ${n("create")} to add, ${ch.filter((c) => c.act === "update").length} to change, ${n("delete")} to destroy.` };
  }

  // ------------------------------------------------------------------ applying to the simulated AWS
  const roleName = (arn) => String(arn || "").split("/").pop();
  function applyItem(s, it, cfg, ev, opts) {
    const A = s.aws, a = it.attrs;
    if (it.kind === "module") {
      if (it.mod === "vpc") {
        A.vpc = { id: it.out.vpc_id, cidr: a.cidr, azs: a.azs || [], private: (a.private_subnets || []).map((c, i) => ({ id: it.out.private_subnets[i], cidr: c, tags: a.private_subnet_tags || {} })), public: (a.public_subnets || []).map((c, i) => ({ id: it.out.public_subnets[i], cidr: c, tags: a.public_subnet_tags || {} })), nat: !!a.enable_nat_gateway, singleNat: !!a.single_nat_gateway, dnsHostnames: !!a.enable_dns_hostnames, tags: a.tags || {}, name: a.name };
        return { secs: a.enable_nat_gateway ? 104 : 12 };
      }
      if (it.mod === "eks") {
        const v = String(a.kubernetes_version || "");
        const minor = Number((/^1\.(\d+)$/.exec(v) || [])[1]);
        if (v && !(minor >= 30 && minor <= 38)) return { err: `creating EKS Cluster (${a.name}): operation error EKS: CreateCluster, https response error StatusCode: 400, InvalidParameterException: unsupported Kubernetes version ${v}` };
        if (!A.vpc || a.vpc_id !== A.vpc.id) return { err: `creating EKS Cluster (${a.name}): InvalidParameterException: The subnet ID or VPC ID isn't valid. Create the VPC first (module.vpc) and pass module.vpc.vpc_id / module.vpc.private_subnets.` };
        const all = [...A.vpc.private, ...A.vpc.public];
        const subs = (a.subnet_ids || []).map((id) => all.find((x) => x.id === id)).filter(Boolean);
        if (subs.length < 2) return { err: `creating EKS Cluster (${a.name}): InvalidParameterException: Subnets specified must be in at least two different AZs` };
        const ngs = Object.entries(a.eks_managed_node_groups || {});
        const onPrivate = subs.every((x) => A.vpc.private.includes(x));
        if (ngs.length && onPrivate && !A.vpc.nat) return { err: `waiting for EKS Node Group (${a.name}:${ngs[0][0]}) create: unexpected state 'CREATE_FAILED', wanted target 'ACTIVE'. last error: NodeCreationFailure: Instances failed to join the kubernetes cluster\n\n(Nodes in private subnets need a NAT gateway to reach the internet and the EKS API. Is enable_nat_gateway = true in the VPC?)`, partial: true };
        const prev = A.eks || {};
        A.eks = { name: a.name, version: v || "1.34", endpoint: it.out.cluster_endpoint, oidc: it.out.oidc_provider, oidcArn: it.out.oidc_provider_arn, adminAccess: !!a.enable_cluster_creator_admin_permissions || Object.keys(a.access_entries || {}).length > 0, irsa: a.enable_irsa !== false, publicEndpoint: !!a.endpoint_public_access, subnets: subs.map((x) => x.id), onPrivate, addons: { ...Object.fromEntries(Object.entries(a.addons || {}).map(([k, x]) => [k, { role: x && x.service_account_role_arn ? x.service_account_role_arn : null }])), ...(prev.addons || {}).__external },
          nodeGroups: ngs.map(([k, g]) => ({ name: k, instance: (g.instance_types || ["m6i.large"])[0], min: g.min_size ?? 1, max: g.max_size ?? 3, desired: g.desired_size ?? g.min_size ?? 2, ami: g.ami_type || "AL2023_x86_64_STANDARD", capacity: g.capacity_type || "ON_DEMAND" })) };
        if (prev.extraAddons) A.eks.extraAddons = prev.extraAddons;
        A.eks._createdTick = prev.name ? prev._createdTick : s.tick;
        A.iam.oidc[it.out.oidc_provider_arn] = { url: it.out.oidc_provider, clients: ["sts.amazonaws.com"], eks: true };
        OD.k8sClusterCreated && OD.k8sClusterCreated(s, !prev.name);
        return { secs: prev.name ? 30 : 561, long: !prev.name };
      }
      if (it.mod === "irsa") {
        const name = a.name || a.role_name;
        const sa = []; for (const p of Object.values(a.oidc_providers || {})) for (const x of p.namespace_service_accounts || []) sa.push({ provider: p.provider_arn, sa: x });
        const pol = []; if (a.attach_cert_manager_policy) pol.push({ kind: "cert-manager", zones: a.cert_manager_hosted_zone_arns || ["arn:aws:route53:::hostedzone/*"] }); if (a.attach_external_dns_policy) pol.push({ kind: "external-dns", zones: a.external_dns_hosted_zone_arns || ["arn:aws:route53:::hostedzone/*"] }); if (a.attach_ebs_csi_policy) pol.push({ kind: "ebs-csi" }); if (a.attach_load_balancer_controller_policy) pol.push({ kind: "lb-controller" });
        for (const arn of Object.values(a.policies || a.role_policy_arns || {})) pol.push({ kind: "arn", arn });
        A.iam.roles[name] = { arn: it.out.arn, irsa: sa, policies: pol, trust: null };
        return { secs: 2 };
      }
    }
    const t = it.type;
    switch (t) {
      case "aws_s3_bucket": {
        if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(a.bucket)) return { err: `validating S3 Bucket (${a.bucket}) name: only lowercase alphanumeric characters and hyphens allowed in "${a.bucket}"` };
        if (OD.TAKEN_BUCKETS && OD.TAKEN_BUCKETS.includes(a.bucket) && !A.s3[a.bucket]) return { err: `creating S3 Bucket (${a.bucket}): BucketAlreadyExists: The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.\n\n(Bucket names are global across ALL AWS accounts. Add something unique, like the account ID.)` };
        A.s3[a.bucket] = A.s3[a.bucket] || { versioning: false, objects: {}, publicBlock: true, encryption: "AES256", region: REGION() };
        A.s3[a.bucket].forceDestroy = !!a.force_destroy; return { secs: 2 };
      }
      case "aws_s3_bucket_versioning": { const b = A.s3[a.bucket]; if (!b) return { err: `NoSuchBucket: The specified bucket does not exist: ${a.bucket}` }; b.versioning = ((a.versioning_configuration || [])[0] || {}).status === "Enabled"; return { secs: 1 }; }
      case "aws_s3_bucket_server_side_encryption_configuration": { const b = A.s3[a.bucket]; if (b) b.encryption = (((a.rule || [])[0] || {}).apply_server_side_encryption_by_default || [{}])[0].sse_algorithm || "AES256"; return { secs: 1 }; }
      case "aws_s3_bucket_public_access_block": { const b = A.s3[a.bucket]; if (b) b.publicBlock = !!(a.block_public_acls && a.block_public_policy && a.ignore_public_acls && a.restrict_public_buckets); return { secs: 1 }; }
      case "aws_ecr_repository": { const prev = A.ecr[a.name]; A.ecr[a.name] = { mutability: a.image_tag_mutability || "MUTABLE", scan: !!((a.image_scanning_configuration || [])[0] || {}).scan_on_push, forceDelete: !!a.force_delete, images: prev ? prev.images : {}, lifecycle: prev ? prev.lifecycle : null }; return { secs: 1 }; }
      case "aws_ecr_lifecycle_policy": { const r = A.ecr[a.repository]; if (!r) return { err: `RepositoryNotFoundException: The repository with name '${a.repository}' does not exist` }; try { r.lifecycle = JSON.parse(a.policy); } catch { return { err: "InvalidParameterException: Invalid parameter at 'LifecyclePolicyText' failed to satisfy constraint: 'Lifecycle policy validation failure'" }; } return { secs: 1 }; }
      case "aws_iam_openid_connect_provider": { A.iam.oidc[it.out.arn] = { url: it.out.url, clients: a.client_id_list || [] }; return { secs: 1 }; }
      case "aws_iam_role": {
        let trust; try { trust = JSON.parse(a.assume_role_policy); } catch { return { err: `creating IAM Role (${it.out.name}): MalformedPolicyDocument: The policy is not valid JSON. Use jsonencode({...}) or a data "aws_iam_policy_document".` }; }
        for (const st2 of [].concat(trust.Statement || [])) { const fed = st2.Principal && st2.Principal.Federated; if (fed && !A.iam.oidc[fed] && !(ev && Object.values(ev.items).some((x) => x.type === "aws_iam_openid_connect_provider" && x.out.arn === fed))) return { err: `creating IAM Role (${it.out.name}): MalformedPolicyDocument: Invalid principal in policy: "Federated":"${fed}"` }; }
        const prev = A.iam.roles[it.out.name] || {};
        A.iam.roles[it.out.name] = { arn: it.out.arn, trust, inline: prev.inline || {}, attached: prev.attached || [], policies: prev.policies || [] }; return { secs: 1 };
      }
      case "aws_iam_role_policy": { const r = A.iam.roles[a.role] || A.iam.roles[roleName(a.role)]; if (!r) return { err: `putting IAM Role Policy: NoSuchEntity: The role with name ${a.role} cannot be found.` }; try { r.inline[it.out.name] = JSON.parse(a.policy); } catch { return { err: "MalformedPolicyDocument: The policy is not valid JSON." }; } return { secs: 1 }; }
      case "aws_iam_policy": { try { A.iam.policies = A.iam.policies || {}; A.iam.policies[it.out.arn] = JSON.parse(a.policy); } catch { return { err: "MalformedPolicyDocument: The policy is not valid JSON." }; } return { secs: 1 }; }
      case "aws_iam_role_policy_attachment": { const r = A.iam.roles[a.role] || A.iam.roles[roleName(a.role)]; if (!r) return { err: `attaching policy to IAM Role (${a.role}): NoSuchEntity: The role with name ${a.role} cannot be found.` }; r.attached = r.attached || []; if (!r.attached.includes(a.policy_arn)) r.attached.push(a.policy_arn); return { secs: 1 }; }
      case "aws_eks_addon": { if (!A.eks || A.eks.name !== a.cluster_name) return { err: `creating EKS Add-On (${a.cluster_name}:${a.addon_name}): ResourceNotFoundException: No cluster found for name: ${a.cluster_name}.` }; A.eks.extraAddons = A.eks.extraAddons || {}; A.eks.extraAddons[a.addon_name] = { role: a.service_account_role_arn || null }; OD.k8sClusterCreated && OD.k8sClusterCreated(s, false); return { secs: 48 }; }
      case "aws_route53_record": return { secs: 30 };
      case "helm_release": return OD.helmInstall ? OD.helmInstall(s, it, cfg, ev, opts) : { secs: 1 };
    }
    return { secs: 1 };
  }
  function destroyItem(s, addr, cur, opts) {
    const A = s.aws, a = cur.attrs;
    if (cur.module) {
      const top = cur.top;
      if (/^module\.\w+$/.test(top) && addr.endsWith("aws_vpc.this[0]")) {
        const lbs = (A.elbs || []).filter((x) => !x.terraform && !(x.deleting && x.deleting < s.tick));
        if (lbs.length) return { err: `deleting EC2 VPC (${A.vpc && A.vpc.id}): operation error EC2: DeleteVpc, https response error StatusCode: 400, api error DependencyViolation: The vpc '${A.vpc && A.vpc.id}' has dependencies and cannot be deleted.\n\n(Something Terraform didn't create is still inside the VPC: the load balancer that Kubernetes made for the ingress controller. Destroy the ingress controller first so it deletes its load balancer: terraform destroy -target=helm_release.ingress_nginx)`, hang: true };
        A.vpc = null;
      }
      if (addr.endsWith("aws_eks_cluster.this[0]")) { A.eks = null; s.k8s.objects = {}; s.k8s.helm = {}; s.k8s.ctxBroken = true; }
      if (/aws_iam_role\.this\[0\]$/.test(addr) && cur.roleName) delete A.iam.roles[cur.roleName];
      return { secs: addr.endsWith("aws_eks_cluster.this[0]") ? 290 : addr.includes("nat_gateway") ? 61 : 1 };
    }
    switch (cur.type) {
      case "aws_s3_bucket": { const b = A.s3[a.bucket]; if (b && Object.keys(b.objects).length && !a.force_destroy) return { err: `deleting S3 Bucket (${a.bucket}): operation error S3: DeleteBucket, https response error StatusCode: 409, BucketNotEmpty: The bucket you tried to delete is not empty. You must delete all versions in the bucket.` }; delete A.s3[a.bucket]; return { secs: 1 }; }
      case "aws_ecr_repository": { const r = A.ecr[a.name]; if (r && Object.keys(r.images).length && !a.force_delete) return { err: `ECR Repository (${a.name}) not empty, consider using force_delete: RepositoryNotEmptyException: The repository with name '${a.name}' in registry with id '${OD.ACCT}' cannot be deleted because it still contains images` }; delete A.ecr[a.name]; return { secs: 1 }; }
      case "aws_iam_role": delete A.iam.roles[a.name]; return { secs: 1 };
      case "aws_iam_openid_connect_provider": for (const k of Object.keys(A.iam.oidc)) if (A.iam.oidc[k].url === String(a.url).replace(/^https:\/\//, "")) delete A.iam.oidc[k]; return { secs: 1 };
      case "aws_eks_addon": if (A.eks && A.eks.extraAddons) delete A.eks.extraAddons[a.addon_name]; return { secs: 20 };
      case "helm_release": return OD.helmUninstall ? OD.helmUninstall(s, a) : { secs: 1 };
    }
    return { secs: 1 };
  }

  const dur = (x) => (x >= 60 ? `${Math.floor(x / 60)}m${x % 60}s` : `${x}s`);
  function doApply(s, cfg, ev, ch, destroying) {
    const out = [];
    const st = stateOf(s, cfg.dir);
    const bk = backendKey(cfg, s);
    if (bk.type === "s3" && bk.use_lockfile) out.push("Acquiring state lock. This may take a few moments...");
    // order: creates/updates in dependency order (data first, modules: vpc → eks → irsa → resources → helm), deletes reverse
    const rank = (addr) => { const top = addr.split(".").slice(0, 2).join("."); const it = ev && ev.items[top]; if (it && it.kind === "module") return { vpc: 1, eks: 2, irsa: 3 }[it.mod] || 4; if (/^helm_release/.test(addr)) return 6; if (/^aws_eks_addon/.test(addr)) return 5; if (/^aws_s3_bucket\./.test(addr) || /^aws_iam_openid|^aws_ecr_repository/.test(addr)) return 1; if (/^aws_iam_role\./.test(addr)) return 2; return 3; };
    const creates = ch.filter((c) => c.act !== "delete").sort((x, y) => rank(x.addr) - rank(y.addr));
    const deletes = ch.filter((c) => c.act === "delete" || c.act === "replace").sort((x, y) => rank(y.addr) - rank(x.addr));
    let added = 0, changed = 0, destroyed = 0, errs = [];
    const appliedTops = new Set(), failedTops = new Set();
    for (const c of deletes) {
      if (c.addr.includes("aws_vpc.this[0]") && deletes.some((d) => d.addr.includes("aws_eks_cluster") && !stateRemoved(st, d.addr))) { /* keep order: cluster first */ }
      const r = destroyItem(s, c.addr, c.cur);
      if (r.err) { if (r.hang) out.push(`${c.addr}: Still destroying... [10m0s elapsed]`, `${c.addr}: Still destroying... [20m0s elapsed]`); errs.push({ addr: c.addr, err: r.err }); continue; }
      if (c.act === "delete") { delete st.state[c.addr]; destroyed++; if (!c.cur.module || c.addr.endsWith("this[0]")) out.push(`${c.addr}: Destruction complete after ${dur(r.secs || 1)}`); }
    }
    if (!errs.length) for (const c of creates) {
      const top = c.w.top;
      if (failedTops.has(top)) continue;
      if (c.w.module && appliedTops.has(top)) { st.state[c.addr] = { type: c.w.type, attrs: {}, hash: c.w.hash, top, module: true }; if (c.act === "create") added++; else changed++; continue; }
      const it = ev.items[top];
      if (it.attrs.depends_on) for (const d of it.attrs.depends_on) { const dep = ev.items[d] || ev.items[d.replace(/^module\./, "module.")]; if (!dep && !cfg.resources[d] && !cfg.modules[d.replace(/^module\./, "")]) { errs.push({ addr: top, err: `Invalid depends_on reference: ${d}` }); } }
      if (errs.length) break;
      const verb = c.act === "create" ? "Creating" : c.act === "replace" ? "Creating" : "Modifying";
      if (!c.w.module || !appliedTops.has(top)) out.push(`${c.w.module ? top : c.addr}: ${verb}...`);
      const r = applyItem(s, it, cfg, ev, { first: c.act === "create" });
      appliedTops.add(top);
      if (r.long) out.push(`${top}: Still creating... [5m0s elapsed]`, `${top}: Still creating... [9m0s elapsed]`);
      if (r.err) { errs.push({ addr: c.w.module ? top : c.addr, err: r.err, file: it.file, line: it.line }); failedTops.add(top); if (!r.partial) break; continue; }
      st.state[c.addr] = { type: c.w.type, attrs: OD.clone(c.w.attrs), hash: c.w.hash, top, module: !!c.w.module, roleName: it.mod === "irsa" ? it.out.name : undefined };
      if (c.act === "create" || c.act === "replace") added++; else changed++;
      out.push(`${c.w.module ? top : c.addr}: ${c.act === "update" ? "Modifications" : "Creation"} complete after ${dur(r.secs || 1)}${it.out && it.out.id && !c.w.module ? ` [id=${it.out.id}]` : ""}`);
      if (c.w.module) { const n = ch.filter((y) => y.w && y.w.top === top).length; out[out.length - 1] += `  (${n} resources)`; }
    }
    // recount created module internals properly
    st.serial++;
    if (ev && !errs.length) st.outputs = ev.outputs;
    out.push("");
    for (const e of errs) out.push(errBox({ message: e.err.split("\n")[0], file: e.file, line: e.line, detail: `with ${e.addr},\n${e.err.split("\n").slice(1).join("\n")}` }));
    if (errs.length) return { out: out.join("\n"), code: 1 };
    out.push(`\x1bgApply complete! Resources: ${added} added, ${changed} changed, ${destroyed} destroyed.\x1b0`);
    if (destroying) out[out.length - 1] = `\x1bgDestroy complete! Resources: ${destroyed} destroyed.\x1b0`;
    if (ev && Object.keys(ev.outputs).length && !destroying) { out.push("", "Outputs:", ""); for (const [k, v] of Object.entries(ev.outputs)) out.push(`${k} = ${show(v)}`); }
    return { out: out.join("\n"), code: 0 };
  }
  const stateRemoved = (st, a) => !st.state[a];

  function load(s, dir) {
    try { return { cfg: OD.tfLoad(s, dir) }; } catch (e) { if (e instanceof HclError) return { err: errBox(e) }; throw e; }
  }
  function evaluate(s, cfg, vars) {
    try { return { ev: OD.tfEval(s, cfg, vars) }; } catch (e) { if (e instanceof HclError) return { err: errBox(e) }; throw e; }
  }

  C.terraform = (s, a) => {
    if (s.host === "runner" && s.tools && !s.tools.terraform) return fail("terraform: command not found\n(add uses: hashicorp/setup-terraform@v3 before this step)", 127);
    let dir = s.cwd; const args = a.slice();
    while (args[0] && args[0].startsWith("-chdir=")) dir = FS.norm(s, args.shift().slice(7));
    const sub = args.shift();
    const { flags, pos } = OD.parseArgs(args.map((x) => (/^-[a-z][\w-]+/.test(x) ? "-" + x : x)), ["var", "target", "out", "var-file", "backend-config"]);
    errCtx = { s, dir };
    if (!sub || sub === "-help" || sub === "--help" || sub === "help") return ok("Usage: terraform [global options] <subcommand> [args]\n\nMain commands:\n  init          Prepare your working directory for other commands\n  validate      Check whether the configuration is valid\n  plan          Show changes required by the current configuration\n  apply         Create or update infrastructure\n  destroy       Destroy previously-created infrastructure\n\nOther commands:\n  fmt           Reformat your configuration in the standard style\n  output        Show output values from your root module\n  state list    List resources in the state\n  version       Show the current Terraform version\n\nGlobal options:\n  -chdir=DIR    Switch to a different working directory before executing");
    if (sub === "version" || sub === "-version" || sub === "-v") return ok(`Terraform v1.14.3\non darwin_arm64\n+ provider registry.terraform.io/hashicorp/aws v6.22.0`);
    if (!FS.isDir(s, dir)) return fail(`Error: Invalid -chdir option: chdir ${dir}: no such file or directory`);
    if (sub === "fmt") {
      const recursive = flags.recursive; const targets = [];
      const walk = (d) => { for (const n of FS.list(s, d)) { const p = `${d}/${n}`; if (FS.isFile(s, p) && /\.(tf|tfvars)$/.test(n)) targets.push(p); else if (recursive && FS.isDir(s, p) && !n.startsWith(".")) walk(p); } };
      if (pos[0] && FS.isFile(s, FS.norm(s, pos[0], dir))) targets.push(FS.norm(s, pos[0], dir)); else walk(pos[0] ? FS.norm(s, pos[0], dir) : dir);
      const changed = [];
      for (const p of targets) { try { OD.parseHcl(s.files[p], FS.base(p)); } catch (e) { if (e instanceof HclError) return fail(errBox({ ...e, message: e.message, file: p.slice(dir.length + 1) || e.file })); throw e; } const f = OD.tfFmt(s.files[p]); if (f !== s.files[p]) { changed.push(p.slice(dir.length + 1)); if (!flags.check) FS.write(s, p, f); } }
      OD.note(s, "tf-fmt");
      if (flags.check) return changed.length ? { out: changed.join("\n"), code: 3 } : ok();
      return ok(changed.join("\n"));
    }
    const L = load(s, dir); if (L.err) return fail(L.err);
    const cfg = L.cfg;
    if (!cfg.files.length && sub !== "version") return fail(errBox({ message: "No configuration files", detail: `${sub === "init" ? "Terraform initialized in an empty directory!\n\nThe directory has no Terraform configuration files." : "Apply requires configuration to be present."} You may begin working with Terraform immediately by creating Terraform configuration files.\n\n(You're in ${dir.replace(OD.HOME, "~")}. Is this the right folder? Try: cd terraform)` }));
    const vars = {}; for (const v of OD.list(flags.var)) { const [k, ...r] = String(v).split("="); vars[k] = r.join("="); }
    const d = tfdir(s, dir);
    if (sub === "init") {
      let bk; try { bk = backendKey(cfg, s); } catch (e) { if (e instanceof HclError) return fail(errBox(e)); throw e; }
      const out = [];
      if (flags.backend === "false") { out.push("Initializing the backend... (skipped: -backend=false)"); }
      else if (bk.type === "s3") {
        for (const r of ["bucket", "key", "region"]) if (!bk[r]) return fail(errBox({ message: "Missing required argument", file: cfg.backend.file, line: cfg.backend.block.line, detail: `The argument "${r}" is required, but no definition was found.` }));
        if (!s.aws.s3[bk.bucket]) return fail(`\nInitializing the backend...\n${errBox({ message: `Failed to get existing workspaces: S3 bucket "${bk.bucket}" does not exist.`, detail: "The referenced S3 bucket must have been previously created. If the S3 bucket\nwas created within the last minute, please wait for a minute or two and try\nagain.\n\n(Create the state bucket first. It can't be made by the same configuration that stores its state in it.)" })}`);
        if (bk.dynamodb_table && !bk.use_lockfile) out.push("\x1brWarning: Deprecated Parameter\x1b0 — the dynamodb_table parameter is deprecated. Use use_lockfile = true instead (S3-native locking).");
        out.push("\nInitializing the backend...", "", `Successfully configured the backend "s3"! Terraform will automatically`, "use this backend unless the backend configuration changes.");
      } else if (bk.type !== "local") return fail(errBox({ message: `Unsupported backend type "${bk.type}"`, detail: "The simulator supports the s3 backend (and local state)." }));
      else out.push("\nInitializing the backend...");
      const mods = [];
      if (Object.keys(cfg.modules).length) { out.push("Initializing modules..."); for (const [n, b] of Object.entries(cfg.modules)) { let src; try { src = evalE(b.attrs.source.e, { fileName: b.file, ref: () => { throw new HclError("Variables not allowed", b.file, b.line, "Variables may not be used here."); }, refPath: () => { throw new HclError("Variables not allowed", b.file, b.line, "Module source must be a plain string."); } }); } catch (e) { return fail(errBox(e)); } if (!modKind(src)) return fail(errBox({ message: "Module not found", file: b.file, line: b.line, detail: `Could not download module "${n}" source code from "${src}": the simulator knows the terraform-aws-modules vpc, eks and iam (iam-role-for-service-accounts) modules.` })); out.push(`Downloading registry.terraform.io/${src.split("//")[0]} ${b.attrs.version ? JSON.stringify(b.attrs.version.e.v || "").replace(/"/g, "").replace(/^~>\s*/, "") + ".x" : "(latest)"} for ${n}...`); mods.push(`${n}=${JSON.stringify(b.attrs.source.e) + JSON.stringify(b.attrs.version ? b.attrs.version.e : null)}`); } }
      out.push("Initializing provider plugins...");
      const provs = providersNeeded(cfg);
      for (const p of provs) out.push(`- Installing hashicorp/${p} v${{ aws: "6.22.0", helm: "3.1.1", kubernetes: "2.38.0", tls: "4.1.0", time: "0.13.1", cloudinit: "2.3.7", null: "3.2.4", random: "3.7.2" }[p] || "1.0.0"}...`);
      out.push("", "Terraform has created a lock file .terraform.lock.hcl to record the provider", "selections it made above.", "", "\x1bgTerraform has been successfully initialized!\x1b0", "", 'You may now begin working with Terraform. Try running "terraform plan" to see', "any changes that are required for your infrastructure.");
      d.init = { backend: flags.backend === "false" ? "none" : JSON.stringify(bk), modules: mods, providers: provs };
      if (flags.backend === "false") d.init.backendSkipped = true;
      if (!FS.isFile(s, `${dir}/.terraform.lock.hcl`)) FS.write(s, `${dir}/.terraform.lock.hcl`, `# This file is maintained automatically by "terraform init".\n# Manual edits may be lost in future updates.\n\n${provs.map((p) => `provider "registry.terraform.io/hashicorp/${p}" {\n  version = "${{ aws: "6.22.0", helm: "3.1.1" }[p] || "1.0.0"}"\n}\n`).join("\n")}`);
      OD.note(s, "tf-init:" + OD.rel(dir));
      return ok(out.join("\n"));
    }
    if (sub === "validate") {
      if (!d.init) return fail(errBox({ message: "Missing required provider", detail: 'This configuration requires providers that aren\'t installed. Run "terraform init" first (use "terraform init -backend=false" if you only want to validate).' }));
      const E = evaluate(s, cfg, vars); if (E.err) return fail(E.err);
      OD.note(s, "tf-validate");
      return ok("\x1bgSuccess! The configuration is valid.\x1b0");
    }
    if (sub === "output") {
      const o = d.outputs || {};
      if (pos[0]) { if (!(pos[0] in o)) return fail(errBox({ message: "Output not found", detail: `The output variable requested could not be found in the state file. If you recently added this to your configuration, be sure to run \`terraform apply\`.` })); return ok(flags.raw ? String(o[pos[0]]) : show(o[pos[0]])); }
      return ok(Object.entries(o).map(([k, v]) => `${k} = ${show(v)}`).join("\n") || "\x1brWarning: No outputs found\x1b0");
    }
    if (sub === "state") {
      if (pos[0] === "list") return ok(Object.keys(d.state).sort().join("\n"));
      if (pos[0] === "show") { const x = d.state[pos[1]]; return x ? ok(`# ${pos[1]}:\nresource "${x.type}" {\n${Object.entries(x.attrs).map(([k, v]) => `    ${k} = ${show(v)}`).join("\n")}\n}`) : fail(`No instance found for the given address!`); }
      return fail("Usage: terraform state list | terraform state show ADDRESS");
    }
    if (sub === "show") return ok(Object.keys(d.state).sort().map((k) => `# ${k}`).join("\n"));
    if (sub === "plan" || sub === "apply" || sub === "destroy") {
      const ic = initCheck(s, cfg); if (ic) return fail(ic);
      if (d.init.backendSkipped) return fail(errBox({ message: "Backend initialization required", detail: 'You ran "terraform init -backend=false". Run "terraform init" to set up the backend before planning.' }));
      let planned = null;
      if (sub === "apply" && pos[0]) { planned = (d.plans || {})[pos[0]]; if (!planned) return fail(errBox({ message: "Failed to load \"" + pos[0] + "\" as a plan file", detail: "stat " + pos[0] + ": no such file or directory" })); }
      const E = evaluate(s, cfg, vars); if (E.err) return fail(E.err);
      const ev = E.ev;
      const target = flags.target;
      if (sub === "destroy") {
        const st = d.state;
        const ch = Object.entries(st).filter(([k, v]) => !target || v.top === target || k === target || k.startsWith(target + ".")).map(([addr, cur]) => ({ addr, act: "delete", cur }));
        if (!ch.length) return ok("\nNo changes. No objects need to be destroyed.\n\nEither you have not created any objects yet or the existing objects were\nalready deleted outside of Terraform.");
        const pt = planText(ch, ev);
        const head = `\nTerraform will perform the following actions:\n\n${pt.text}\n${pt.summary.replace(/^Plan/, "Plan")}\n`;
        if (flags["auto-approve"]) { const r = doApply(s, cfg, ev, ch, true); OD.note(s, "tf-destroy"); return { out: head + "\n" + r.out, code: r.code }; }
        return { out: head + `\nDo you really want to destroy all resources?\n  Terraform will destroy all your managed infrastructure, as shown above.\n  There is no undo. Only 'yes' will be accepted to confirm.\n`, code: 0, pending: { kind: "tf", prompt: "  Enter a value:", dir, vars, target, destroy: true } };
      }
      const ch = planned ? planned.ch : planDiff(s, cfg, ev, target);
      const refresh = Object.keys(d.state).length ? Object.keys(d.state).filter((k) => !k.includes("module.")).slice(0, 6).map((k) => `${k}: Refreshing state...`).join("\n") + "\n" : "";
      if (!ch.length) { if (sub === "plan") OD.note(s, "tf-plan"); return ok(`${refresh}\n\x1bgNo changes.\x1b0 Your infrastructure matches the configuration.\n\nTerraform has compared your real infrastructure against your configuration\nand found no differences, so no changes are needed.${sub === "apply" ? "\n\nApply complete! Resources: 0 added, 0 changed, 0 destroyed." : ""}`); }
      const pt = planText(ch, ev);
      const head = `${refresh}\nTerraform used the selected providers to generate the following execution\nplan. Resource actions are indicated with the following symbols:\n  \x1bg+\x1b0 create${ch.some((c) => c.act === "update") ? "\n  ~ update in-place" : ""}${ch.some((c) => c.act === "delete" || c.act === "replace") ? "\n  \x1br-\x1b0 destroy" : ""}\n\nTerraform will perform the following actions:\n\n${pt.text}\n${pt.summary}\n`;
      if (sub === "plan") {
        OD.note(s, "tf-plan");
        if (flags.out) { d.plans = d.plans || {}; d.plans[flags.out] = { ch }; FS.write(s, FS.norm(s, flags.out, dir), "(binary plan file)\n"); return ok(head + `\n─────────────────────────────────────────────────────────────────────────────\n\nSaved the plan to: ${flags.out}\n\nTo perform exactly these actions, run the following command to apply:\n    terraform apply "${flags.out}"`); }
        return ok(head + "\n─────────────────────────────────────────────────────────────────────────────\n\nNote: You didn't use the -out option to save this plan, so Terraform can't\nguarantee to take exactly these actions if you run \"terraform apply\" now.");
      }
      if (planned || flags["auto-approve"]) { const r = doApply(s, cfg, ev, ch, false); OD.note(s, "tf-apply"); if (planned) delete d.plans[pos[0]]; return { out: (planned ? "" : head + "\n") + r.out, code: r.code }; }
      return { out: head + "\nDo you want to perform these actions?\n  Terraform will perform the actions described above.\n  Only 'yes' will be accepted to approve.\n", code: 0, pending: { kind: "tf", prompt: "  Enter a value:", dir, vars, target } };
    }
    if (sub === "workspace") return ok("* default");
    if (sub === "providers") return ok(providersNeeded(cfg).map((p) => `├── provider[registry.terraform.io/hashicorp/${p}]`).join("\n"));
    return fail(`Terraform has no command named "${sub}".\n\nTo see all of Terraform's top-level commands, run:\n  terraform -help`);
  };
  OD.pendingHandlers.tf = (s, answer, p) => {
    if (answer !== "yes") return fail(`${answer}\n\n${p.destroy ? "Destroy" : "Apply"} cancelled.`);
    const L = load(s, p.dir); if (L.err) return fail(L.err);
    const E = evaluate(s, L.cfg, p.vars); if (E.err) return fail(E.err);
    if (p.destroy) { const d = tfdir(s, p.dir); const ch = Object.entries(d.state).filter(([k, v]) => !p.target || v.top === p.target || k === p.target || k.startsWith(p.target + ".")).map(([addr, cur]) => ({ addr, act: "delete", cur })); const r = doApply(s, L.cfg, E.ev, ch, true); OD.note(s, "tf-destroy"); return { out: "yes\n\n" + r.out, code: r.code }; }
    const ch = planDiff(s, L.cfg, E.ev, p.target);
    const r = doApply(s, L.cfg, E.ev, ch, false); OD.note(s, "tf-apply");
    return { out: "yes\n\n" + r.out, code: r.code };
  };

  // Helpers for graders: the applied state of a terraform dir, and the evaluated config.
  OD.tfState = (s, rel = "terraform") => tfdir(s, `${OD.ROOT}/${rel}`).state;
  OD.tfConfig = (s, rel = "terraform") => { try { const cfg = OD.tfLoad(s, `${OD.ROOT}/${rel}`); return { cfg, ev: OD.tfEval(s, cfg, {}) }; } catch (e) { return { err: e }; } };

  // ------------------------------------------------------------------ the aws CLI
  const J = (o) => ok(JSON.stringify(o, null, 4));
  C.aws = (s, a, ctx) => {
    const [svc, op, ...rest] = a;
    const { flags } = OD.parseArgs(rest, ["region", "name", "bucket", "repository-name", "role-name", "hosted-zone-id", "query", "output", "profile", "versioning-configuration", "kubeconfig", "alias", "image-ids", "cluster-name"]);
    const A = s.aws;
    if (!svc || svc === "help") return ok("usage: aws <command> <subcommand> [parameters]\n\nUseful here: sts get-caller-identity · s3 ls · s3api get-bucket-versioning --bucket B · ecr describe-repositories · ecr describe-images --repository-name todo · ecr get-login-password · eks list-clusters · eks update-kubeconfig --name N --region eu-west-2 · iam get-role --role-name R · elbv2 describe-load-balancers · ec2 describe-nat-gateways · ec2 describe-volumes");
    if (svc === "--version") return ok("aws-cli/2.31.4 Python/3.13.7 Darwin/25.1.0 source/arm64");
    if (svc === "sso" && op === "login") return ok("Attempting to automatically open the SSO authorization page in your default browser.\nSuccessfully logged into Start URL: https://listly.awsapps.com/start");
    if (svc === "configure") return ok("      Name                    Value             Type    Location\n      ----                    -----             ----    --------\n   profile                <not set>             None    None\naccess_key     ****************SSO8              sso\n    region                eu-west-2      config-file    ~/.aws/config");
    if (s.host === "runner" && !s.env.AWS_ROLE_ARN && !s.env.AWS_ACCESS_KEY_ID) return fail("\nUnable to locate credentials. You can configure credentials by running \"aws configure\".\n\n(In GitHub Actions, add an aws-actions/configure-aws-credentials step first.)", 253);
    if (svc === "sts" && op === "get-caller-identity") return J(s.host === "runner" && s.env.AWS_ROLE_ARN ? { UserId: "AROAEXAMPLE:GitHubActions", Account: OD.ACCT, Arn: `arn:aws:sts::${OD.ACCT}:assumed-role/${roleName(s.env.AWS_ROLE_ARN)}/GitHubActions` } : { UserId: "AROAEXAMPLEDEV:dev@listly.dev", Account: OD.ACCT, Arn: `arn:aws:sts::${OD.ACCT}:assumed-role/AWSReservedSSO_PlatformEngineer_4f1c/dev@listly.dev` });
    if (svc === "s3" && op === "ls") {
      const t = rest.find((x) => x.startsWith("s3://"));
      if (!t) return ok(Object.keys(A.s3).map((b) => `2026-11-29 10:02:11 ${b}`).join("\n"));
      const [b, ...pre] = t.slice(5).split("/"); const B = A.s3[b]; if (!B) return fail(`\nAn error occurred (NoSuchBucket) when calling the ListObjectsV2 operation: The specified bucket does not exist`);
      const objs = Object.keys(B.objects).filter((k) => k.startsWith(pre.join("/")));
      return ok(objs.map((k) => `2026-11-29 10:14:02      18233 ${k}`).join("\n"));
    }
    if (svc === "s3" && op === "mb") { const b = (rest[0] || "").replace(/^s3:\/\//, ""); if (A.s3[b]) return fail(`make_bucket failed: s3://${b} An error occurred (BucketAlreadyOwnedByYou)`); A.s3[b] = { versioning: false, objects: {}, publicBlock: true, encryption: "AES256", region: OD.REGION, manual: true }; return ok(`make_bucket: ${b}`); }
    if (svc === "s3api") {
      const B = A.s3[flags.bucket];
      if (!flags.bucket) return fail("aws: error: the following arguments are required: --bucket");
      if (!B) return fail(`\nAn error occurred (NoSuchBucket) when calling the ${op} operation: The specified bucket does not exist`, 254);
      if (op === "get-bucket-versioning") return B.versioning ? J({ Status: "Enabled" }) : ok("");
      if (op === "put-bucket-versioning") { B.versioning = /Status=Enabled/.test(flags["versioning-configuration"] || ""); return ok(); }
      if (op === "get-bucket-encryption") return J({ ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: B.encryption }, BucketKeyEnabled: false }] } });
      if (op === "get-public-access-block") return J({ PublicAccessBlockConfiguration: { BlockPublicAcls: B.publicBlock, IgnorePublicAcls: B.publicBlock, BlockPublicPolicy: B.publicBlock, RestrictPublicBuckets: B.publicBlock } });
      return fail(`(simulator) aws s3api ${op} isn't supported`);
    }
    if (svc === "ecr") {
      if (op === "get-login-password" && s.host === "runner" && s.env.AWS_ROLE_ARN && OD.awsCanDo && !OD.awsCanDo(s, s.env.AWS_ROLE_ARN, "ecr:GetAuthorizationToken")) return fail(`\nAn error occurred (AccessDeniedException) when calling the GetAuthorizationToken operation: User: arn:aws:sts::${OD.ACCT}:assumed-role/${s.env.AWS_ROLE_ARN.split("/").pop()}/GitHubActions is not authorized to perform: ecr:GetAuthorizationToken on resource: *`, 254);
      if (op === "get-login-password") return ok("eyJwYXlsb2FkIjoiZXhhbXBsZS10b2tlbi1mb3ItbGF1bmNoLWRlc2siLCJ2ZXJzaW9uIjoiMiJ9");
      if (op === "describe-repositories") return J({ repositories: Object.entries(A.ecr).map(([n, r]) => ({ repositoryArn: `arn:aws:ecr:${OD.REGION}:${OD.ACCT}:repository/${n}`, registryId: OD.ACCT, repositoryName: n, repositoryUri: `${OD.ECR}/${n}`, imageTagMutability: r.mutability, imageScanningConfiguration: { scanOnPush: r.scan } })) });
      if (op === "describe-images" || op === "list-images") { const r = A.ecr[flags["repository-name"]]; if (!r) return fail(`\nAn error occurred (RepositoryNotFoundException) when calling the DescribeImages operation: The repository with name '${flags["repository-name"]}' does not exist in the registry with id '${OD.ACCT}'`, 254); return J({ imageDetails: Object.entries(r.images).map(([t, i]) => ({ registryId: OD.ACCT, repositoryName: flags["repository-name"], imageDigest: `sha256:${OD.sha(i.id + t)}`, imageTags: [t], imageSizeInBytes: i.size * 1e6 * 0.4, imagePushedAt: "2026-11-29T10:31:00+00:00", architecture: i.arch })) }); }
      if (op === "create-repository") return fail("Please manage the ECR repository with Terraform (aws_ecr_repository), so it's reviewed and reproducible. (The simulator blocks click-ops here.)");
    }
    if (svc === "eks") {
      if (op === "list-clusters") return J({ clusters: A.eks ? [A.eks.name] : [] });
      if (op === "describe-cluster") { if (!A.eks || A.eks.name !== flags.name) return fail(`\nAn error occurred (ResourceNotFoundException) when calling the DescribeCluster operation: No cluster found for name: ${flags.name}.`, 254); return J({ cluster: { name: A.eks.name, version: A.eks.version, status: "ACTIVE", endpoint: A.eks.endpoint, identity: { oidc: { issuer: "https://" + A.eks.oidc } } } }); }
      if (op === "list-addons") { if (!A.eks) return fail("ResourceNotFoundException", 254); return J({ addons: [...Object.keys(A.eks.addons || {}), ...Object.keys(A.eks.extraAddons || {})] }); }
      if (op === "update-kubeconfig") {
        if (!flags.name) return fail("aws: error: the following arguments are required: --name");
        if (!A.eks || A.eks.name !== flags.name) return fail(`\nAn error occurred (ResourceNotFoundException) when calling the DescribeCluster operation: No cluster found for name: ${flags.name}.`, 254);
        if (flags.region && flags.region !== OD.REGION) return fail(`\nAn error occurred (ResourceNotFoundException) when calling the DescribeCluster operation: No cluster found for name: ${flags.name}. (It's in ${OD.REGION}, you asked ${flags.region}.)`, 254);
        s.k8s.ctx = `arn:aws:eks:${OD.REGION}:${OD.ACCT}:cluster/${A.eks.name}`; s.k8s.ctxBroken = false;
        OD.note(s, "kubeconfig");
        return ok(`Added new context ${s.k8s.ctx} to ${OD.HOME}/.kube/config`);
      }
    }
    if (svc === "iam" && op === "get-role") { const r = A.iam.roles[flags["role-name"]]; if (!r) return fail(`\nAn error occurred (NoSuchEntity) when calling the GetRole operation: The role with name ${flags["role-name"]} cannot be found.`, 254); return J({ Role: { RoleName: flags["role-name"], Arn: r.arn, AssumeRolePolicyDocument: r.trust || { note: "IRSA trust for " + (r.irsa || []).map((x) => x.sa).join(", ") } } }); }
    if (svc === "iam" && op === "list-roles") return J({ Roles: Object.entries(A.iam.roles).map(([n, r]) => ({ RoleName: n, Arn: r.arn })) });
    if (svc === "iam" && op === "list-open-id-connect-providers") return J({ OpenIDConnectProviderList: Object.keys(A.iam.oidc).map((k) => ({ Arn: k })) });
    if (svc === "elbv2" && op === "describe-load-balancers") return J({ LoadBalancers: (A.elbs || []).map((l) => ({ LoadBalancerName: l.name, DNSName: l.dns, Type: l.type, State: { Code: "active" }, Scheme: "internet-facing" })) });
    if (svc === "elb" && op === "describe-load-balancers") return J({ LoadBalancerDescriptions: [] });
    if (svc === "ec2" && op === "describe-nat-gateways") return J({ NatGateways: A.vpc && A.vpc.nat ? [{ NatGatewayId: "nat-0" + OD.hash(A.vpc.id).slice(0, 16), State: "available", VpcId: A.vpc.id }] : [] });
    if (svc === "ec2" && op === "describe-vpcs") return J({ Vpcs: A.vpc ? [{ VpcId: A.vpc.id, CidrBlock: A.vpc.cidr, IsDefault: false }] : [] });
    if (svc === "ec2" && op === "describe-volumes") return J({ Volumes: (A.volumes || []).map((v) => ({ VolumeId: v.id, Size: v.size, State: v.state || "in-use", VolumeType: "gp3", Tags: [{ Key: "kubernetes.io/created-for/pvc/name", Value: v.pvc }] })) });
    if (svc === "ec2" && op === "describe-instances") return J({ Reservations: A.eks ? A.eks.nodeGroups.map((g) => ({ Instances: Array.from({ length: g.desired }, (_, i) => ({ InstanceId: "i-0" + OD.hash(g.name + i).slice(0, 16), InstanceType: g.instance, State: { Name: "running" } })) })) : [] });
    if (svc === "route53" && op === "list-resource-record-sets") { const z = A.route53[OD.ZONE]; return J({ ResourceRecordSets: [{ Name: OD.ZONE + ".", Type: "NS" }, { Name: OD.ZONE + ".", Type: "SOA" }, ...Object.entries(z.records).map(([n, r]) => ({ Name: n + ".", Type: r.type, AliasTarget: r.alias ? { DNSName: r.alias } : undefined, ResourceRecords: r.values ? r.values.map((v) => ({ Value: v })) : undefined }))] }); }
    if (svc === "route53" && op === "list-hosted-zones") return J({ HostedZones: Object.entries(A.route53).map(([n, z]) => ({ Id: "/hostedzone/" + z.id, Name: n + "." })) });
    if (svc === "ce" || svc === "resourcegroupstaggingapi") return J({ note: "(simulated) use: aws eks list-clusters · aws ec2 describe-nat-gateways · aws elbv2 describe-load-balancers · aws ec2 describe-volumes" });
    return fail(`\naws: error: argument operation: Invalid choice, or not supported by the simulator: ${svc} ${op || ""}\n\nTry: aws help`, 252);
  };
})();
