// Launch Desk — the code editor: Monaco (the editor inside VS Code) with VS Code's Dark+ look, the
// Material Icon Theme, and the smarts you'd get from the Docker, HashiCorp Terraform, GitHub Actions and
// Kubernetes/YAML extensions: suggestions, snippets, hovers, red squiggles for mistakes, Format Document.
// Phones (or anyone who prefers it) get a simple editor; the status bar has the switch.
(() => {
  "use strict";
  const OD = window.OD;
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ------------------------------------------------------------------ Material Icon Theme (resolved the way VS Code does)
  const MI = window.MATERIAL_ICONS || null;
  const base = (p) => String(p).split("/").pop();
  // VS Code's language for a file: decides syntax colours, suggestions and (as a last resort) the icon.
  OD.langOf = (p) => {
    const path = String(p), n = base(path), l = n.toLowerCase();
    if (/^dockerfile/i.test(n) || /\.dockerfile$/i.test(n)) return "dockerfile";
    if (/^makefile$|\.mk$/i.test(n)) return "makefile";
    if (/\.(tf|tfvars|hcl|tfbackend)$/.test(l)) return "hcl";
    if (/\.ya?ml$/.test(l)) return /(^|\/)\.github\/workflows\//.test(path) ? "github-actions-workflow" : "yaml";
    if (/\.json$/.test(l)) return "json";
    if (/\.go$/.test(l)) return "go";
    if (/\.tsx?$/.test(l)) return "typescript";
    if (/\.(m?js|cjs|jsx)$/.test(l)) return "javascript";
    if (/\.md$/.test(l)) return "markdown";
    if (/\.(sh|bash|zsh)$/.test(l)) return "shell";
    if (/\.ps1$/.test(l)) return "powershell";
    if (/\.(css|scss|less)$/.test(l)) return "css";
    if (/\.html?$/.test(l)) return "html";
    if (/\.(xml|svg)$/.test(l)) return "xml";
    if (/\.py$/.test(l)) return "python";
    if (/\.sql$/.test(l)) return "sql";
    if (/\.proto$/.test(l)) return "protobuf";
    if (/\.(ini|env|conf|cfg|toml)$|^\.env/.test(l)) return "ini";
    if (/^\.\w*ignore$/.test(l)) return "ignore";
    return "plaintext";
  };
  const LANG_NAME = { dockerfile: "Dockerfile", makefile: "Makefile", hcl: "Terraform", "github-actions-workflow": "GitHub Actions Workflow", yaml: "YAML", json: "JSON", go: "Go", typescript: "TypeScript", javascript: "JavaScript", markdown: "Markdown", shell: "Shell Script", powershell: "PowerShell", css: "CSS", html: "HTML", xml: "XML", python: "Python", sql: "SQL", protobuf: "Protocol Buffers", ini: "Properties", ignore: "Ignore", plaintext: "Plain Text" };
  OD.langName = (p) => LANG_NAME[OD.langOf(p)] || "Plain Text";
  const MONACO_LANG = { "github-actions-workflow": "yaml", ignore: "plaintext" };
  const ICON_LANG = { hcl: "terraform", shell: "shellscript" };
  const img = (name, alt = "") => (MI && MI.svg[name] ? `<img class="mi" src="${MI.svg[name]}" alt="${esc(alt)}" draggable="false">` : "");
  OD.fileIconName = (relPath) => {
    if (!MI) return null;
    const n = base(relPath).toLowerCase(), parts = String(relPath).toLowerCase().split("/");
    if (MI.fileNames[n]) return MI.fileNames[n];
    if (OD.langOf(relPath) === "github-actions-workflow" && MI.languageIds["github-actions-workflow"]) return MI.languageIds["github-actions-workflow"]; // as with the GitHub Actions extension
    const bits = n.split(".");
    for (let i = 1; i < bits.length; i++) { const e = bits.slice(i).join("."); if (MI.fileExtensions[e]) return MI.fileExtensions[e]; }
    const lang = OD.langOf(relPath); const li = MI.languageIds[ICON_LANG[lang] || lang];
    if (li) return li;
    if (parts.length > 1 && /^\.\w*ignore$/.test(n) && MI.languageIds.ignore) return MI.languageIds.ignore;
    return MI.file;
  };
  OD.fileIcon = (relPath) => img(OD.fileIconName(relPath)) || "📄";
  OD.folderIcon = (relPath, open) => {
    if (!MI) return open ? "📂" : "📁";
    const parts = String(relPath).toLowerCase().split("/"), n = parts[parts.length - 1], two = parts.slice(-2).join("/");
    const T = open ? MI.folderNamesExpanded : MI.folderNames;
    return img(T[two] || T[n] || (open ? MI.folderExpanded : MI.folder));
  };

  // ------------------------------------------------------------------ which editor
  const PREF_KEY = "launchdesk.editor";
  const pref = () => { try { return localStorage.getItem(PREF_KEY) || "auto"; } catch { return "auto"; } };
  const ED = (OD.ed = { ready: false, failed: false, loading: false });
  ED.pref = pref;
  ED.setPref = (v) => { try { localStorage.setItem(PREF_KEY, v); } catch { /* private mode */ } };
  // "auto": the VS Code editor on computers; the simple one on phones, where Monaco is awkward to type in.
  ED.wanted = () => { const p = pref(); if (p === "simple") return false; if (p === "vscode") return true; return window.matchMedia("(pointer: fine)").matches || window.matchMedia("(min-width: 1000px)").matches; };
  ED.active = () => ED.ready && ED.wanted();

  ED.load = (cb) => {
    if (ED.ready) return cb && cb();
    if (ED.failed) return;
    (ED.waiting = ED.waiting || []).push(cb);
    if (ED.loading) return;
    ED.loading = true;
    const vs = "vendor/monaco/vs";
    const fail = (why) => { ED.failed = true; ED.loading = false; console.warn("Monaco didn't load, using the simple editor:", why); };
    const sc = document.createElement("script");
    sc.src = `${vs}/loader.js`;
    sc.onerror = () => fail("loader.js missing");
    sc.onload = () => {
      try {
        window.require.config({ paths: { vs } });
        window.require(["vs/editor/editor.main"], () => {
          try { setup(window.monaco); ED.ready = true; ED.loading = false; const w = ED.waiting; ED.waiting = []; for (const f of w) if (f) f(); } catch (e) { fail(e); }
        }, (e) => fail(e));
      } catch (e) { fail(e); }
    };
    document.head.appendChild(sc);
  };

  // ------------------------------------------------------------------ what the suggestions know (from the real projects + the usual suspects)
  const CAT = { tf: {}, tfTypes: new Set(), dataTypes: new Set(), modOut: {}, resAttr: {}, yaml: {}, actions: {} };
  const addTo = (o, k, vals) => { const s = (o[k] = o[k] || new Map()); for (const [n, isBlock] of vals) if (!s.has(n)) s.set(n, isBlock); };
  function learnHcl(src) {
    let body; try { body = OD.parseHcl(src, "x.tf"); } catch { return; }
    const walk = (b, key) => {
      addTo(CAT.tf, key, [...Object.keys(b.attrs || {}).map((k) => [k, false]), ...(b.blocks || []).map((x) => [x.type, true])]);
      for (const x of b.blocks || []) walk(x, `${key}/${x.type}`);
    };
    for (const b of body.blocks || []) {
      if (b.type === "resource") { CAT.tfTypes.add(b.labels[0]); walk(b, `resource.${b.labels[0]}`); }
      else if (b.type === "data") { CAT.dataTypes.add(b.labels[0]); walk(b, `data.${b.labels[0]}`); }
      else if (b.type === "module") { const src0 = b.attrs.source && b.attrs.source.e && b.attrs.source.e.v; if (typeof src0 === "string") walk(b, `module.${src0}`); }
      else if (["provider", "terraform", "variable", "output"].includes(b.type)) walk(b, b.type === "provider" ? `provider.${b.labels[0]}` : b.type);
    }
    // what people read off resources and registry modules: aws_x.name.ATTR, module.name.OUTPUT
    for (const m of src.matchAll(/\b(aws_[a-z0-9_]+)\.[\w-]+\.([a-z_][\w]*)/g)) (CAT.resAttr[m[1]] = CAT.resAttr[m[1]] || new Set()).add(m[2]);
  }
  // module.NAME.OUTPUT used anywhere in a project, matched to NAME's source (modules are often used in other files)
  function learnModOutputs(srcs) {
    const all = srcs.join("\n"), mods = {};
    for (const m of all.matchAll(/module\s+"([\w-]+)"\s*\{[^}]*?source\s*=\s*"([^"]+)"/g)) mods[m[1]] = m[2];
    for (const m of all.matchAll(/\bmodule\.([\w-]+)\.([a-z_][\w]*)/g)) if (mods[m[1]]) (CAT.modOut[mods[m[1]]] = CAT.modOut[mods[m[1]]] || new Set()).add(m[2]);
  }
  function learnYaml(src, kind) {
    let docs; try { docs = window.jsyaml.loadAll(src); } catch { return; }
    const walk = (v, parent) => {
      if (Array.isArray(v)) { for (const x of v) walk(x, parent); return; }
      if (!v || typeof v !== "object") return;
      const ks = Object.keys(v); addTo(CAT.yaml, `${kind}:${parent}`, ks.map((k) => [k, v[k] !== null && typeof v[k] === "object"]));
      for (const k of ks) walk(v[k], k);
    };
    for (const d of docs) {
      walk(d, "");
      if (kind === "gha" && d && d.jobs) for (const j of Object.values(d.jobs)) for (const st of (j && j.steps) || []) if (st && st.uses && st.with) addTo(CAT.actions, String(st.uses).split("@")[0], Object.keys(st.with).map((k) => [k, false]));
    }
  }
  function learn() {
    if (CAT.done) return; CAT.done = true;
    for (const def of Object.values(OD.TRACK_SETS || {})) { const dirs = {}; for (const [p, c] of Object.entries(def.real || {})) if (/\.tf$/.test(p)) (dirs[p.replace(/[^/]*$/, "")] = dirs[p.replace(/[^/]*$/, "")] || []).push(c); for (const d of Object.values(dirs)) learnModOutputs(d); }
    for (const def of Object.values(OD.TRACK_SETS || {})) for (const [p, c] of Object.entries(def.real || {})) {
      if (/\.tf$/.test(p)) learnHcl(c);
      else if (/^\.github\/workflows\/.*\.ya?ml$/.test(p)) learnYaml(c, "gha");
      else if (/^(k8s|argocd)\/.*\.ya?ml$/.test(p)) learnYaml(c, "k8s");
      else if (/\.ya?ml$/.test(p) && !/lock\.yaml$/.test(p)) learnYaml(c, "yaml");
    }
    for (const t of "aws_s3_bucket aws_s3_bucket_versioning aws_s3_bucket_public_access_block aws_s3_bucket_server_side_encryption_configuration aws_ecr_repository aws_ecr_lifecycle_policy aws_iam_role aws_iam_policy aws_iam_role_policy aws_iam_role_policy_attachment aws_iam_openid_connect_provider aws_vpc aws_subnet aws_internet_gateway aws_nat_gateway aws_eip aws_route_table aws_route_table_association aws_route aws_security_group aws_vpc_security_group_ingress_rule aws_vpc_security_group_egress_rule aws_lb aws_lb_target_group aws_lb_listener aws_acm_certificate aws_acm_certificate_validation aws_route53_record aws_route53_zone aws_ecs_cluster aws_ecs_service aws_ecs_task_definition aws_cloudwatch_log_group aws_eks_cluster aws_eks_node_group aws_dynamodb_table aws_kms_key aws_secretsmanager_secret aws_ssm_parameter helm_release kubernetes_namespace".split(" ")) CAT.tfTypes.add(t);
    for (const t of "aws_caller_identity aws_region aws_availability_zones aws_route53_zone aws_iam_policy_document aws_ami aws_vpc aws_subnets aws_eks_cluster aws_eks_cluster_auth aws_ecr_repository".split(" ")) CAT.dataTypes.add(t);
  }

  // ------------------------------------------------------------------ docs for hovers and suggestion details
  const DOCKER = {
    FROM: ["FROM ", "Start a build stage from a base image. Add `AS name` to name the stage so a later stage can `COPY --from=name`."],
    ARG: ["ARG ${1:NAME}=${2:value}", "A build-time variable (`docker build --build-arg NAME=…`). Not there when the container runs."],
    ENV: ["ENV ${1:NAME}=${2:value}", "An environment variable baked into the image; the running container sees it."],
    WORKDIR: ["WORKDIR ${1:/app}", "Change directory (and create it) for the instructions after it."],
    COPY: ["COPY ${1:src} ${2:dest}", "Copy files from the build context (or from another stage with `--from=stage`) into the image. `.dockerignore` decides what's in the context."],
    ADD: ["ADD ${1:src} ${2:dest}", "Like COPY, but can also fetch URLs and unpack archives. Prefer COPY unless you need that."],
    RUN: ["RUN ${1:command}", "Run a command while building; its result becomes a new image layer."],
    CMD: ['CMD ["${1:executable}", "${2:arg}"]', "The default command when the container starts (overridable with `docker run IMAGE cmd`)."],
    ENTRYPOINT: ['ENTRYPOINT ["${1:executable}"]', "The program the container always runs; CMD becomes its default arguments."],
    EXPOSE: ["EXPOSE ${1:8080}", "Documents the port the app listens on. It doesn't publish it: that's `docker run -p`."],
    USER: ["USER ${1:nonroot}", "Run the next instructions, and the container, as this user. Not running as root is a security win."],
    LABEL: ['LABEL ${1:key}="${2:value}"', "Metadata on the image."],
    HEALTHCHECK: ["HEALTHCHECK CMD ${1:wget -qO- http://localhost:8081/healthz || exit 1}", "How Docker checks the container is healthy."],
    VOLUME: ["VOLUME ${1:/data}", "Marks a folder as a volume mount point."],
    SHELL: ['SHELL ["${1:/bin/sh}", "-c"]', "Change the shell used by RUN."],
    STOPSIGNAL: ["STOPSIGNAL ${1:SIGTERM}", "The signal sent to stop the container."],
    ONBUILD: ["ONBUILD ${1:INSTRUCTION}", "Runs when another image is built FROM this one."],
  };
  const IMAGES = ["golang:1.25-alpine", "golang:1.25", "node:22-alpine", "node:22", "alpine:3.21", "alpine:latest", "debian:bookworm-slim", "ubuntu:24.04", "gcr.io/distroless/static-debian12", "gcr.io/distroless/static-debian12:nonroot", "scratch", "neosmemo/memos:stable", "nginx:alpine", "python:3.13-slim"];
  const TF_BLOCKS = {
    resource: ['resource "${1:type}" "${2:name}" {\n\t$0\n}', "Something Terraform creates and manages (a bucket, a VPC, a cluster…)."],
    data: ['data "${1:type}" "${2:name}" {\n\t$0\n}', "Read something that already exists, without managing it."],
    module: ['module "${1:name}" {\n\tsource = "${2:./modules/name}"\n\t$0\n}', "Reuse a folder of Terraform (local path or registry module) with your own inputs."],
    variable: ['variable "${1:name}" {\n\ttype        = ${2:string}\n\tdescription = "${3}"\n}', "An input to this configuration: `var.name`."],
    output: ['output "${1:name}" {\n\tvalue = ${2}\n}', "A value this configuration hands back (printed after apply, readable by `terraform output`)."],
    locals: ["locals {\n\t${1:name} = ${2}\n}", "Named values you compute once and reuse: `local.name`."],
    provider: ['provider "${1:aws}" {\n\tregion = "${2:eu-west-1}"\n}', "Configures a provider, e.g. which AWS region to talk to."],
    terraform: ['terraform {\n\trequired_version = ">= ${1:1.5}"\n\n\trequired_providers {\n\t\taws = {\n\t\t\tsource  = "hashicorp/aws"\n\t\t\tversion = "~> ${2:6.0}"\n\t\t}\n\t}\n}', "Terraform settings: version, providers, and where state lives (backend)."],
  };
  const TF_META = { count: "Create this many copies: `count.index` is 0, 1, 2…", for_each: "One copy per map/set item: `each.key`, `each.value`.", depends_on: "Wait for these to be created first (when Terraform can't see the link itself).", lifecycle: "create_before_destroy, prevent_destroy, ignore_changes…", provider: "Use a non-default provider configuration." };
  const GHA_DOC = {
    name: "The name shown in the Actions tab.", on: "What starts this workflow: push, pull_request, workflow_dispatch (a Run workflow button), workflow_run (after another workflow), schedule…", permissions: "What the GITHUB_TOKEN may do. `id-token: write` lets the job get an OIDC token to assume an AWS role, with no stored keys.",
    jobs: "The jobs in this workflow. They run in parallel unless one `needs` another.", "runs-on": "The kind of machine the job runs on, e.g. ubuntu-latest.", needs: "Jobs that must succeed before this one starts.", if: "Only run when this expression is true, e.g. `${{ github.event.workflow_run.conclusion == 'success' }}`.",
    steps: "The steps of the job, run in order. Each one either `uses:` an action or has a `run:` shell command.", uses: "Run an action from the marketplace, pinned to a version: owner/repo@v4.", run: "Shell commands to run.", with: "Inputs for the action in `uses:`.", env: "Environment variables.", id: "Name this step so later steps can read its outputs: `steps.ID.outputs.NAME`.",
    workflow_dispatch: "Adds a Run workflow button (and `gh workflow run`), optionally with inputs.", workflow_run: "Run after another workflow finishes. Check its conclusion with `if:`.", push: "Run on pushes. Filter with `branches:` and `paths:`.", pull_request: "Run on pull requests.", paths: "Only run when files matching these patterns changed.", branches: "Only for these branches.", outputs: "Values this job passes to jobs that `need` it.", environment: "A GitHub environment (approvals, secrets).",
  };
  const GHA_KEYS = {
    "": ["name", "on", "permissions", "jobs", "env", "concurrency", "run-name", "defaults"],
    on: ["push", "pull_request", "workflow_dispatch", "workflow_run", "workflow_call", "schedule", "release"],
    push: ["branches", "branches-ignore", "paths", "paths-ignore", "tags"], pull_request: ["branches", "paths", "paths-ignore", "types"],
    workflow_run: ["workflows", "types", "branches"], workflow_dispatch: ["inputs"], schedule: ["cron"],
    permissions: ["contents", "id-token", "pull-requests", "actions", "packages", "issues", "checks", "deployments"],
    job: ["runs-on", "steps", "needs", "if", "permissions", "name", "environment", "env", "outputs", "strategy", "timeout-minutes", "concurrency", "defaults", "continue-on-error", "container", "services"],
    step: ["name", "uses", "with", "run", "id", "if", "env", "working-directory", "shell", "continue-on-error", "timeout-minutes"],
    strategy: ["matrix", "fail-fast", "max-parallel"], input: ["description", "required", "default", "type", "options"], defaults: ["run"], run: ["shell", "working-directory"], concurrency: ["group", "cancel-in-progress"],
  };
  const ACTIONS = {
    "actions/checkout@v4": ["fetch-depth", "ref", "path", "token"], "actions/setup-go@v5": ["go-version", "go-version-file", "cache"], "actions/setup-node@v4": ["node-version", "cache", "cache-dependency-path"], "pnpm/action-setup@v4": ["version", "run_install"],
    "aws-actions/configure-aws-credentials@v4": ["role-to-assume", "aws-region", "role-session-name", "role-duration-seconds"], "aws-actions/amazon-ecr-login@v2": ["mask-password", "registries"],
    "aws-actions/amazon-ecs-render-task-definition@v1": ["task-definition", "container-name", "image"], "aws-actions/amazon-ecs-deploy-task-definition@v2": ["task-definition", "service", "cluster", "wait-for-service-stability"],
    "docker/setup-buildx-action@v3": ["platforms"], "docker/login-action@v3": ["registry", "username", "password"], "docker/build-push-action@v6": ["context", "file", "push", "tags", "platforms", "cache-from", "cache-to", "build-args", "provenance"], "docker/setup-qemu-action@v3": ["platforms"],
    "hashicorp/setup-terraform@v3": ["terraform_version", "terraform_wrapper"], "aquasecurity/trivy-action@0.28.0": ["image-ref", "format", "exit-code", "severity", "ignore-unfixed"], "terraform-linters/setup-tflint@v4": ["tflint_version"], "pre-commit/action@v3.0.1": ["extra_args"], "azure/setup-kubectl@v4": ["version"], "azure/setup-helm@v4": ["version"],
  };
  const GH_CTX = {
    github: ["sha", "ref", "ref_name", "event_name", "actor", "repository", "repository_owner", "run_id", "run_number", "workflow", "workspace", "head_ref", "base_ref", "event.workflow_run.conclusion", "event.workflow_run.head_sha", "event.inputs"],
    runner: ["os", "arch", "temp"], job: ["status"], strategy: ["fail-fast"], matrix: [], vars: [],
  };
  const K8S = {
    "": ["apiVersion", "kind", "metadata", "spec", "data", "stringData", "type"], metadata: ["name", "namespace", "labels", "annotations", "finalizers"],
    "spec:Deployment": ["replicas", "selector", "template", "strategy", "revisionHistoryLimit"], "spec:Service": ["type", "selector", "ports"], "spec:Ingress": ["ingressClassName", "tls", "rules"],
    "spec:Application": ["project", "source", "destination", "syncPolicy"], "spec:ClusterIssuer": ["acme"], "spec:PersistentVolumeClaim": ["accessModes", "storageClassName", "resources"], "spec:pod": ["containers", "initContainers", "enableServiceLinks", "serviceAccountName", "securityContext", "volumes", "nodeSelector", "tolerations", "restartPolicy"],
    selector: ["matchLabels", "app"], template: ["metadata", "spec"], containers: ["name", "image", "imagePullPolicy", "ports", "env", "envFrom", "args", "command", "resources", "livenessProbe", "readinessProbe", "startupProbe", "volumeMounts", "securityContext"],
    ports: ["name", "containerPort", "port", "targetPort", "protocol"], env: ["name", "value", "valueFrom"], resources: ["requests", "limits"], requests: ["cpu", "memory", "storage"], limits: ["cpu", "memory"],
    livenessProbe: ["httpGet", "tcpSocket", "initialDelaySeconds", "periodSeconds", "timeoutSeconds", "failureThreshold"], readinessProbe: ["httpGet", "tcpSocket", "initialDelaySeconds", "periodSeconds", "failureThreshold"], httpGet: ["path", "port"],
    rules: ["host", "http"], http: ["paths"], paths: ["path", "pathType", "backend"], backend: ["service"], service: ["name", "port"], port: ["number", "name"], tls: ["hosts", "secretName"],
    source: ["repoURL", "targetRevision", "path", "helm", "directory"], destination: ["server", "namespace", "name"], syncPolicy: ["automated", "syncOptions", "retry"], automated: ["prune", "selfHeal"],
    acme: ["server", "email", "privateKeySecretRef", "solvers"], solvers: ["dns01", "http01", "selector"], dns01: ["route53"], route53: ["region", "hostedZoneID"], privateKeySecretRef: ["name"], securityContext: ["runAsNonRoot", "runAsUser", "runAsGroup", "fsGroup", "readOnlyRootFilesystem", "allowPrivilegeEscalation"],
  };
  const K8S_VALUES = {
    kind: ["Deployment", "Service", "Ingress", "Namespace", "ConfigMap", "Secret", "PersistentVolumeClaim", "ServiceAccount", "Application", "ClusterIssuer", "Certificate"],
    apiVersion: ["v1", "apps/v1", "networking.k8s.io/v1", "argoproj.io/v1alpha1", "cert-manager.io/v1"], pathType: ["Prefix", "Exact", "ImplementationSpecific"], imagePullPolicy: ["Always", "IfNotPresent", "Never"],
    type: ["ClusterIP", "NodePort", "LoadBalancer"], protocol: ["TCP", "UDP"], enableServiceLinks: ["false", "true"], prune: ["true", "false"], selfHeal: ["true", "false"], runAsNonRoot: ["true", "false"],
    "runs-on": ["ubuntu-latest", "ubuntu-24.04"], shell: ["bash", "pwsh", "sh"], "id-token": ["write", "read", "none"], contents: ["read", "write", "none"], "pull-requests": ["write", "read", "none"], actions: ["read", "write", "none"], required: ["true", "false"], push: ["true", "false"],
  };
  const K8S_SNIPS = {
    Deployment: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n\tname: ${1:app}\n\tnamespace: ${2:default}\nspec:\n\treplicas: ${3:1}\n\tselector:\n\t\tmatchLabels:\n\t\t\tapp: ${1:app}\n\ttemplate:\n\t\tmetadata:\n\t\t\tlabels:\n\t\t\t\tapp: ${1:app}\n\t\tspec:\n\t\t\tcontainers:\n\t\t\t\t- name: ${1:app}\n\t\t\t\t  image: ${4:image}\n\t\t\t\t  ports:\n\t\t\t\t\t- containerPort: ${5:8080}\n",
    Service: "apiVersion: v1\nkind: Service\nmetadata:\n\tname: ${1:app}\nspec:\n\tselector:\n\t\tapp: ${1:app}\n\tports:\n\t\t- port: ${2:80}\n\t\t  targetPort: ${3:8080}\n",
    Ingress: "apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n\tname: ${1:app}\nspec:\n\tingressClassName: ${2:nginx}\n\trules:\n\t\t- host: ${3:app.example.com}\n\t\t  http:\n\t\t\t  paths:\n\t\t\t\t  - path: /\n\t\t\t\t    pathType: Prefix\n\t\t\t\t    backend:\n\t\t\t\t\t    service:\n\t\t\t\t\t\t    name: ${1:app}\n\t\t\t\t\t\t    port:\n\t\t\t\t\t\t\t    number: ${4:80}\n",
    Namespace: "apiVersion: v1\nkind: Namespace\nmetadata:\n\tname: ${1:name}\n",
    ConfigMap: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n\tname: ${1:name}\ndata:\n\t${2:key}: ${3:value}\n",
  };

  // ------------------------------------------------------------------ helpers for the suggestion providers
  let M = null; // monaco
  const CTX = { s: null, path: "", root: "" }; // the world + file the editor is showing (set by mount)
  const dirOf = (p) => p.slice(0, p.lastIndexOf("/"));
  const tfFilesIn = (dir, exceptPath) => { const out = []; if (!CTX.s) return out; for (const [p, c] of Object.entries(CTX.s.files)) if (dirOf(p) === dir && /\.tf$/.test(p) && p !== exceptPath && typeof c === "string") out.push(c); return out; };
  // A forgiving scan of .tf text (works on half-written files): blocks at depth 0, plus locals, module sources and variable descriptions.
  function scanTf(text) {
    const r = { variables: [], locals: [], modules: [], resources: [], data: [], outputs: [] };
    let depth = 0, cur = null;
    for (const raw of String(text).split("\n")) {
      const line = raw.replace(/"(?:[^"\\]|\\.)*"/g, (m) => m.replace(/[{}[\]()]/g, " ")).replace(/(#|\/\/).*$/, "");
      if (depth === 0) {
        let m;
        if ((m = /^\s*variable\s+"([^"]+)"/.exec(raw))) r.variables.push((cur = { name: m[1], desc: "" }));
        else if ((m = /^\s*resource\s+"([^"]+)"\s+"([^"]+)"/.exec(raw))) { r.resources.push({ type: m[1], name: m[2] }); cur = null; }
        else if ((m = /^\s*data\s+"([^"]+)"\s+"([^"]+)"/.exec(raw))) { r.data.push({ type: m[1], name: m[2] }); cur = null; }
        else if ((m = /^\s*module\s+"([^"]+)"/.exec(raw))) r.modules.push((cur = { name: m[1], source: "" }));
        else if ((m = /^\s*output\s+"([^"]+)"/.exec(raw))) { r.outputs.push(m[1]); cur = null; }
        else if (/^\s*locals\s*\{/.test(raw)) cur = { locals: true };
        else cur = null;
      } else if (depth === 1 && cur) {
        let m;
        if (cur.locals && (m = /^\s*([A-Za-z_][\w-]*)\s*=/.exec(raw))) r.locals.push(m[1]);
        else if ("source" in cur && (m = /^\s*source\s*=\s*"([^"]+)"/.exec(raw))) cur.source = m[1];
        else if ("desc" in cur && (m = /^\s*description\s*=\s*"([^"]*)"/.exec(raw))) cur.desc = m[1];
      }
      depth += (line.match(/[{[(]/g) || []).length - (line.match(/[}\])]/g) || []).length; if (depth < 0) depth = 0;
    }
    return r;
  }
  const scanDir = (dir, model) => { const all = { variables: [], locals: [], modules: [], resources: [], data: [], outputs: [] }; for (const t of [model.getValue(), ...tfFilesIn(dir, CTX.path)]) { const r = scanTf(t); for (const k of Object.keys(all)) all[k].push(...r[k]); } return all; };
  const resolveDir = (dir, rel) => { const parts = dir.split("/"); for (const x of rel.split("/")) { if (x === "..") parts.pop(); else if (x && x !== ".") parts.push(x); } return parts.join("/"); };
  // Where the cursor is in HCL: the stack of enclosing blocks, and whether we're inside a string.
  function hclContext(text) {
    const stack = []; let line = "", inStr = false, heredoc = null, lineStart = 0;
    const lines = text.split("\n");
    for (let li = 0; li < lines.length; li++) {
      const L = lines[li];
      if (heredoc) { if (L.trim() === heredoc) heredoc = null; continue; }
      const hd = /<<-?\s*([A-Z_]+)\s*$/.exec(L); if (hd && li < lines.length - 1) { heredoc = hd[1]; }
      inStr = false; line = "";
      for (let i = 0; i < L.length; i++) {
        const c = L[i];
        if (inStr) { if (c === "\\") { i++; continue; } if (c === '"') inStr = false; line += c; continue; }
        if (c === "#" || (c === "/" && L[i + 1] === "/")) break;
        if (c === '"') { inStr = true; line += c; continue; }
        if (c === "{") { const h = line.trim(); let m; if ((m = /^([A-Za-z_][\w-]*)((?:\s+"[^"]*"|\s+[A-Za-z_][\w-]*)*)$/.exec(h))) stack.push({ type: m[1], labels: [...m[2].matchAll(/"([^"]*)"|([A-Za-z_][\w-]*)/g)].map((x) => x[1] ?? x[2]), line: li }); else { const a = /([A-Za-z_][\w-]*)\s*=\s*$/.exec(h); stack.push({ type: a ? "=" + a[1] : "{" }); } line = ""; continue; }
        if (c === "[" || c === "(") { stack.push({ type: c }); continue; }
        if (c === "}" || c === "]" || c === ")") { stack.pop(); line = ""; continue; }
        line += c;
      }
      lineStart = li;
    }
    return { stack, inStr, lineStart };
  }
  // YAML: the chain of parent keys above the cursor (list items don't add a level), e.g. ["jobs", "build", "steps"].
  function yamlChain(lines, lineIdx, indent) {
    const chain = []; let target = indent;
    for (let i = lineIdx - 1; i >= 0 && target > 0; i--) {
      const L = lines[i]; if (!L.trim() || /^\s*#/.test(L)) continue;
      if (/^---/.test(L)) break;
      const m = /^(\s*)(-\s+)?(.*)$/.exec(L), lead = m[1].length, dash = !!m[2], ki = lead + (dash ? m[2].length : 0);
      const km = /^(["']?)([^"'#\s][^:#]*?)\1\s*:(\s+(.*))?$/.exec(m[3]), key = km ? km[2].trim() : null, empty = km && (!km[4] || /^(#|[|>][-+]?\s*$)/.test(km[4].trim()));
      if (dash && lead < target && ki >= target) { target = lead + 1; continue; } // the "- " that starts our list item
      if (ki >= target) continue;
      if (key && empty) { chain.unshift(key); target = dash ? lead + 1 : ki; continue; }
      if (dash && lead < target) target = lead + 1;
    }
    return chain;
  }
  const docAround = (lines, idx) => { let a = idx, b = idx; while (a > 0 && !/^---/.test(lines[a - 1])) a--; while (b < lines.length - 1 && !/^---/.test(lines[b + 1])) b++; return lines.slice(a, b + 1).join("\n"); };
  const kindOf = (doc) => { const m = /^kind:\s*(\S+)/m.exec(doc); return m ? m[1] : ""; };
  const item = (o) => o;

  function setup(monaco) {
    M = monaco; learn();
    const K = monaco.languages.CompletionItemKind, SN = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
    // Makefile has no built-in colours in Monaco: a small Monarch grammar.
    monaco.languages.register({ id: "makefile" });
    monaco.languages.setMonarchTokensProvider("makefile", { tokenizer: { root: [[/^#.*$/, "comment"], [/^[\w.\-/ ]+(?=:(?!=))/, "type"], [/\$\(\w+\)|\$\{\w+\}|\$[@<^*]/, "variable"], [/^\s*[A-Z_][A-Z0-9_]*\s*(?=[:?+]?=)/, "variable"], [/^\s*\.PHONY/, "keyword"], [/\b(ifeq|ifneq|ifdef|ifndef|else|endif|include|define|endef|export)\b/, "keyword"], [/"[^"]*"|'[^']*'/, "string"], [/#.*$/, "comment"]] } });
    monaco.languages.setLanguageConfiguration("makefile", { comments: { lineComment: "#" } });
    // VS Code's Dark+ colours, on the simulator's editor background.
    monaco.editor.defineTheme("launchdesk-dark", { base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#1e1e1e" } });
    // TypeScript: the app's imports (React etc.) aren't installed here, so only report real syntax errors.
    try { monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false }); monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true }); monaco.languages.typescript.typescriptDefaults.setCompilerOptions({ jsx: monaco.languages.typescript.JsxEmit.React, allowNonTsExtensions: true, target: monaco.languages.typescript.ScriptTarget.ES2020 }); } catch { /* no TS service */ }

    const wordRange = (pos, startCol) => new monaco.Range(pos.lineNumber, startCol, pos.lineNumber, pos.column);
    const before = (model, pos) => model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);

    // ---------- Dockerfile (like the Docker extension)
    monaco.languages.registerCompletionItemProvider("dockerfile", {
      triggerCharacters: [" ", "=", "-", "$"],
      provideCompletionItems(model, pos) {
        const pre = before(model, pos), prev = pos.lineNumber > 1 ? model.getLineContent(pos.lineNumber - 1) : "";
        const out = [];
        let m;
        if ((m = /^(\s*)([A-Za-z]*)$/.exec(pre)) && !/\\\s*$/.test(prev)) {
          for (const [k, [snip, doc]] of Object.entries(DOCKER)) out.push(item({ label: k, kind: K.Keyword, insertText: snip, insertTextRules: SN, documentation: { value: doc }, range: wordRange(pos, m[1].length + 1), command: k === "FROM" ? { id: "editor.action.triggerSuggest" } : undefined }));
        } else if ((m = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S*)$/i.exec(pre))) {
          for (const i of IMAGES) out.push(item({ label: i, kind: K.Module, insertText: i, range: wordRange(pos, pos.column - m[1].length), detail: "image" }));
          if (!/--platform/.test(pre)) out.push(item({ label: "--platform=$BUILDPLATFORM", kind: K.Property, insertText: "--platform=\\$BUILDPLATFORM ", insertTextRules: SN, range: wordRange(pos, pos.column - m[1].length), documentation: "Build this stage on the machine's own CPU (fast), even when the final image is for another one." }));
        } else if ((m = /--from=([\w-]*)$/.exec(pre))) {
          for (const x of model.getValue().matchAll(/^\s*FROM\s+\S+(?:\s+\S+)*?\s+AS\s+([\w-]+)/gim)) out.push(item({ label: x[1], kind: K.Reference, insertText: x[1], detail: "build stage", range: wordRange(pos, pos.column - m[1].length) }));
        } else if ((m = /^\s*(COPY|ADD)\b.*?(--[\w-]*)$/i.exec(pre))) {
          for (const [f, d] of [["--from=", "Copy from another build stage (or image)"], ["--chown=", "Set the owner: user:group"], ["--chmod=", "Set permissions"], ["--link", "Copy into its own layer"]]) out.push(item({ label: f, kind: K.Property, insertText: f, detail: d, range: wordRange(pos, pos.column - m[2].length), command: f.endsWith("=") ? { id: "editor.action.triggerSuggest" } : undefined }));
        } else if ((m = /\$\{?(\w*)$/.exec(pre))) {
          for (const x of new Set([...model.getValue().matchAll(/^\s*(?:ARG|ENV)\s+([A-Za-z_]\w*)/gm)].map((y) => y[1]).concat(["TARGETOS", "TARGETARCH", "BUILDPLATFORM", "TARGETPLATFORM"]))) out.push(item({ label: x, kind: K.Variable, insertText: x, range: wordRange(pos, pos.column - m[1].length) }));
        }
        return { suggestions: out };
      },
    });
    monaco.languages.registerHoverProvider("dockerfile", { provideHover(model, pos) { const w = model.getWordAtPosition(pos); if (!w) return null; const k = w.word.toUpperCase(); const L = model.getLineContent(pos.lineNumber); if (!DOCKER[k] || !new RegExp(`^\\s*${k}\\b`, "i").test(L)) return null; return { range: new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn), contents: [{ value: `**${k}**` }, { value: DOCKER[k][1] }] }; } });

    // ---------- Terraform (like the HashiCorp Terraform extension)
    monaco.languages.registerCompletionItemProvider("hcl", {
      triggerCharacters: [".", '"', " ", "="],
      provideCompletionItems(model, pos) {
        const out = [], pre = before(model, pos);
        const textBefore = model.getValueInRange(new monaco.Range(1, 1, pos.lineNumber, pos.column));
        const ctx = hclContext(textBefore), top = ctx.stack[ctx.stack.length - 1];
        const dir = dirOf(CTX.path);
        let m;
        // resource "aws_…  /  data "aws_…
        if ((m = /^\s*(resource|data)\s+"([\w-]*)$/.exec(pre))) {
          const types = [...(m[1] === "data" ? CAT.dataTypes : CAT.tfTypes)].sort();
          for (const t of types) out.push(item({ label: t, kind: K.Class, insertText: t, range: wordRange(pos, pos.column - m[2].length), detail: m[1] === "data" ? "data source" : "resource type" }));
          return { suggestions: out };
        }
        // references: var.X  local.X  module.X(.out)  data.T.N(.attr)  aws_T.N(.attr)
        if (!ctx.inStr || /\$\{[^}]*$/.test(pre)) {
          const ref = /(?:^|[^\w.])((?:var|local|module|data|each|count|path|aws_[a-z0-9_]+|helm_[a-z_]+|kubernetes_[a-z_]+)(?:\.[\w-]+)*)\.([\w-]*)$/.exec(pre);
          if (ref) {
            const parts = ref[1].split("."), r0 = parts[0], range = wordRange(pos, pos.column - ref[2].length);
            const D = scanDir(dir, model), push = (label, kind, detail, doc) => out.push(item({ label, kind, insertText: label, detail, documentation: doc, range }));
            if (r0 === "var" && parts.length === 1) for (const v of D.variables) push(v.name, K.Variable, "variable", v.desc);
            else if (r0 === "local" && parts.length === 1) for (const l of new Set(D.locals)) push(l, K.Variable, "local value");
            else if (r0 === "each" && parts.length === 1) { push("key", K.Property, "for_each key"); push("value", K.Property, "for_each value"); }
            else if (r0 === "count" && parts.length === 1) push("index", K.Property, "0, 1, 2…");
            else if (r0 === "path" && parts.length === 1) for (const x of ["module", "root", "cwd"]) push(x, K.Property, "path");
            else if (r0 === "module" && parts.length === 1) for (const x of D.modules) push(x.name, K.Module, x.source);
            else if (r0 === "module" && parts.length === 2) {
              const mod = D.modules.find((x) => x.name === parts[1]);
              if (mod) {
                if (/^\.\.?\//.test(mod.source)) { const md = resolveDir(dir, mod.source); for (const t of tfFilesIn(md)) for (const o of scanTf(t).outputs) push(o, K.Property, `output of ${mod.source}`); }
                else for (const o of CAT.modOut[mod.source] || []) push(o, K.Property, `output of ${mod.source}`);
              }
            } else if (r0 === "data" && parts.length === 1) for (const t of new Set(D.data.map((x) => x.type))) push(t, K.Class, "data source");
            else if (r0 === "data" && parts.length === 2) for (const x of D.data.filter((y) => y.type === parts[1])) push(x.name, K.Field, x.type);
            else if (r0 === "data" && parts.length === 3) for (const a of new Set([...(CAT.resAttr[parts[1]] || []), "id", ...[...(CAT.tf[`data.${parts[1]}`] || new Map()).keys()]])) push(a, K.Property, "attribute");
            else if (/^(aws|helm|kubernetes)_/.test(r0) && parts.length === 1) for (const x of D.resources.filter((y) => y.type === r0)) push(x.name, K.Field, r0);
            else if (/^(aws|helm|kubernetes)_/.test(r0) && parts.length === 2) for (const a of new Set(["id", "arn", ...(CAT.resAttr[r0] || []), ...[...(CAT.tf[`resource.${r0}`] || new Map())].filter(([, b]) => !b).map(([k]) => k)])) push(a, K.Property, "attribute");
            return { suggestions: out };
          }
        }
        if (ctx.inStr) return { suggestions: out };
        const lineW = /^(\s*)([\w-]*)$/.exec(pre);
        if (!lineW) {
          // start of an expression after "=": references you can use here
          if ((m = /=\s*([\w-]*)$/.exec(pre))) { const D = scanDir(dir, model); const range = wordRange(pos, pos.column - m[1].length); for (const x of ["var", "local", "module", "data"]) out.push(item({ label: x, kind: K.Keyword, insertText: x + ".", range, command: { id: "editor.action.triggerSuggest" } })); for (const t of new Set(D.resources.map((x) => x.type))) out.push(item({ label: t, kind: K.Class, insertText: t + ".", range, command: { id: "editor.action.triggerSuggest" } })); for (const v of ["true", "false", "null"]) out.push(item({ label: v, kind: K.Value, insertText: v, range })); }
          return { suggestions: out };
        }
        const range = wordRange(pos, lineW[1].length + 1);
        const blocks = ctx.stack.filter((x) => !/^[=[{(]/.test(x.type));
        if (!ctx.stack.length) {
          for (const [k, [snip, doc]] of Object.entries(TF_BLOCKS)) out.push(item({ label: k, kind: K.Snippet, insertText: snip, insertTextRules: SN, documentation: { value: doc }, range, sortText: "0" + k }));
          return { suggestions: out };
        }
        if (top && /^[=[{(]/.test(top.type)) return { suggestions: out };
        // arguments and nested blocks of the enclosing block
        const head = blocks[0]; let key;
        if (head.type === "resource" || head.type === "data") key = `${head.type}.${head.labels[0]}`;
        else if (head.type === "provider") key = `provider.${head.labels[0]}`;
        else if (head.type === "module") {
          const src = (() => { const t = model.getValue().split("\n"); for (let i = head.line; i < t.length && i < head.line + 80; i++) { const s0 = /^\s*source\s*=\s*"([^"]+)"/.exec(t[i]); if (s0) return s0[1]; if (i > head.line && /^\}/.test(t[i])) break; } return ""; })();
          key = `module.${src}`;
          if (blocks.length === 1) {
            out.push(item({ label: "source", kind: K.Property, insertText: 'source = "$0"', insertTextRules: SN, range, sortText: "0source" }), item({ label: "version", kind: K.Property, insertText: 'version = "$0"', insertTextRules: SN, range, sortText: "0version" }));
            if (/^\.\.?\//.test(src)) for (const t of tfFilesIn(resolveDir(dir, src))) for (const v of scanTf(t).variables) out.push(item({ label: v.name, kind: K.Property, insertText: `${v.name} = $0`, insertTextRules: SN, detail: "module input", documentation: v.desc, range, sortText: "0" + v.name }));
          }
        } else key = head.type;
        for (let i = 1; i < blocks.length; i++) key += "/" + blocks[i].type;
        const known = CAT.tf[key] || new Map();
        const extra = { variable: ["type", "description", "default", "sensitive", "nullable", "validation"], output: ["value", "description", "sensitive", "depends_on"], terraform: ["required_version", "required_providers", "backend"], "terraform/backend": ["bucket", "key", "region", "use_lockfile", "encrypt"], "provider.aws": ["region", "profile", "default_tags"], lifecycle: ["create_before_destroy", "prevent_destroy", "ignore_changes"] };
        const names = new Map(known); for (const x of extra[key] || extra[blocks[blocks.length - 1].type] || []) if (!names.has(x)) names.set(x, ["validation", "backend", "required_providers", "default_tags", "lifecycle"].includes(x));
        const seen = new Set(out.map((x) => x.label));
        for (const [n, isBlock] of names) if (!seen.has(n)) out.push(item({ label: n, kind: isBlock ? K.Struct : K.Property, insertText: isBlock ? `${n} {\n\t$0\n}` : `${n} = $0`, insertTextRules: SN, range, sortText: "1" + n }));
        if (blocks.length === 1 && /^(resource|data|module)$/.test(head.type)) for (const [n, d] of Object.entries(TF_META)) out.push(item({ label: n, kind: K.Keyword, insertText: n === "lifecycle" ? "lifecycle {\n\t$0\n}" : `${n} = $0`, insertTextRules: SN, documentation: d, range, sortText: "2" + n }));
        return { suggestions: out };
      },
    });
    monaco.languages.registerHoverProvider("hcl", { provideHover(model, pos) {
      const w = model.getWordAtPosition(pos); if (!w) return null; const L = model.getLineContent(pos.lineNumber);
      const range = new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn);
      if (TF_BLOCKS[w.word] && new RegExp(`^\\s*${w.word}\\b`).test(L)) return { range, contents: [{ value: `**${w.word}** block` }, { value: TF_BLOCKS[w.word][1] }] };
      if (TF_META[w.word]) return { range, contents: [{ value: `**${w.word}** (meta-argument)` }, { value: TF_META[w.word] }] };
      const t = /^(?:aws|helm|kubernetes)_[a-z0-9_]+$/.test(w.word) ? w.word : null;
      if (t) return { range, contents: [{ value: `**${t}**` }, { value: `Terraform ${/^\s*data\b/.test(L) ? "data source" : "resource"} from the ${t.split("_")[0]} provider. Docs: registry.terraform.io → providers → ${t.split("_")[0] === "aws" ? "hashicorp/aws" : t.split("_")[0]} → ${t.replace(/^\w+?_/, "")}` }] };
      return null;
    } });
    monaco.languages.registerDocumentFormattingEditProvider("hcl", { provideDocumentFormattingEdits(model) { const v = model.getValue(); const f = OD.tfFmt ? OD.tfFmt(v) : v; return f === v ? [] : [{ range: model.getFullModelRange(), text: f }]; } });

    // ---------- YAML: GitHub Actions workflows (like the GitHub Actions extension) and Kubernetes manifests
    monaco.languages.registerCompletionItemProvider("yaml", {
      triggerCharacters: [" ", ".", ":", "-", "$", "{"],
      provideCompletionItems(model, pos) {
        const out = [], pre = before(model, pos), lines = model.getValue().split("\n"), idx = pos.lineNumber - 1;
        const gha = /\/\.github\/workflows\//.test(CTX.path) || /^on:|^jobs:/m.test(model.getValue());
        const doc = docAround(lines, idx), kind = kindOf(doc);
        const k8s = !gha && (/\/(k8s|argocd|manifests?)\//.test(CTX.path) || /^(apiVersion|kind):/m.test(doc) || (/\/(k8s|argocd)\//.test(CTX.path) && !doc.trim()));
        let m;
        // ${{ expressions }}
        if ((m = /\$\{\{[^}]*?([\w-]+(?:\.[\w-]+)*\.)?([\w-]*)$/.exec(pre)) && gha) {
          const path = (m[1] || "").replace(/\.$/, ""), range = wordRange(pos, pos.column - m[2].length), push = (label, kind2, detail) => out.push(item({ label, kind: kind2, insertText: label, detail, range }));
          if (!path) for (const c of ["github", "secrets", "env", "vars", "steps", "needs", "inputs", "matrix", "runner", "job", "strategy"]) push(c, K.Module, "context");
          else if (path === "secrets") { const have = new Set([...((CTX.s && CTX.s.gh && CTX.s.gh.secrets) || []).map((x) => x.name || x), "GITHUB_TOKEN"]); for (const x of have) push(x, K.Constant, x === "GITHUB_TOKEN" ? "automatic token" : "repository secret"); }
          else if (path === "steps") for (const x of model.getValue().matchAll(/^\s*(?:-\s+)?id:\s*([\w-]+)/gm)) push(x[1], K.Field, "step id");
          else if (/^steps\.[\w-]+$/.test(path)) { push("outputs", K.Property); push("outcome", K.Property); push("conclusion", K.Property); }
          else if (path === "needs") for (const x of model.getValue().matchAll(/^ {2}([\w-]+):\s*$/gm)) push(x[1], K.Field, "job");
          else if (/^needs\.[\w-]+$/.test(path)) { push("outputs", K.Property); push("result", K.Property); }
          else if (path === "inputs" || path === "github.event.inputs") { const ib = /workflow_dispatch:\s*\n\s+inputs:\s*\n((?:\s{6,}.*\n?)*)/.exec(model.getValue()); if (ib) for (const x of ib[1].matchAll(/^\s{6}([\w-]+):/gm)) push(x[1], K.Field, "input"); }
          else if (path === "env") for (const x of new Set([...model.getValue().matchAll(/^\s+([A-Z_][A-Z0-9_]*):/gm)].map((y) => y[1]))) push(x, K.Variable, "env");
          else if (GH_CTX[path]) for (const x of GH_CTX[path]) push(x, K.Property, path);
          return { suggestions: out };
        }
        const lineM = /^(\s*)(-\s+)?([\w./-]*)$/.exec(pre);
        const valM = /^(\s*)(?:-\s+)?([\w./-]+):\s+(["']?)([^"'#]*)$/.exec(pre);
        if (valM) {
          const key = valM[2], range = wordRange(pos, pos.column - valM[4].length);
          if (key === "uses" && gha) for (const a of Object.keys(ACTIONS)) out.push(item({ label: a, kind: K.Module, insertText: a, range, detail: "action" }));
          else for (const v of K8S_VALUES[key] || []) out.push(item({ label: v, kind: K.Value, insertText: v, range }));
          if (key === "image" && k8s) for (const i of ["neosmemo/memos:stable", "nginx:alpine"]) out.push(item({ label: i, kind: K.Module, insertText: i, range }));
          return { suggestions: out };
        }
        if (!lineM) return { suggestions: out };
        const indent = lineM[1].length + (lineM[2] ? lineM[2].length : 0), range = wordRange(pos, pos.column - lineM[3].length);
        const chain = yamlChain(lines, idx, indent), parent = chain[chain.length - 1] || "";
        const keyItem = (k, nested, doc0, sort = "1") => out.push(item({ label: k, kind: K.Property, insertText: nested ? `${k}:\n\t$0` : `${k}: $0`, insertTextRules: SN, documentation: doc0 ? { value: doc0 } : undefined, range, sortText: sort + k, command: nested ? undefined : (K8S_VALUES[k] || k === "uses" ? { id: "editor.action.triggerSuggest" } : undefined) }));
        const nestedKeys = new Set(["on", "jobs", "permissions", "steps", "with", "env", "strategy", "matrix", "outputs", "inputs", "push", "pull_request", "workflow_run", "workflow_dispatch", "defaults", "concurrency", "metadata", "spec", "template", "selector", "matchLabels", "labels", "annotations", "containers", "ports", "resources", "requests", "limits", "livenessProbe", "readinessProbe", "httpGet", "rules", "http", "paths", "backend", "service", "port", "tls", "source", "destination", "syncPolicy", "automated", "acme", "solvers", "dns01", "route53", "privateKeySecretRef", "data", "securityContext", "volumeMounts", "volumes", "valueFrom"]);
        const derived = (k) => [...(CAT.yaml[k] || new Map()).entries()];
        if (gha) {
          let keys = [];
          if (!chain.length) keys = GHA_KEYS[""];
          else if (chain[0] === "on" && chain.length === 1) keys = GHA_KEYS.on;
          else if (chain[0] === "on" && chain.length === 2) keys = GHA_KEYS[chain[1]] || [];
          else if (chain[0] === "on" && chain[1] === "workflow_dispatch" && chain.length === 4) keys = GHA_KEYS.input;
          else if (parent === "permissions") keys = GHA_KEYS.permissions;
          else if (chain[0] === "jobs" && chain.length === 2) keys = GHA_KEYS.job;
          else if (chain[0] === "jobs" && parent === "steps") keys = GHA_KEYS.step;
          else if (chain[0] === "jobs" && parent === "with") {
            let uses = ""; for (let i = idx; i >= 0; i--) { const u = /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(lines[i]); if (u) { uses = u[1]; break; } if (/^\s*-\s/.test(lines[i]) && i < idx) break; }
            const name = uses.split("@")[0]; keys = [...new Set([...(Object.entries(ACTIONS).find(([a]) => a.split("@")[0] === name) || [null, []])[1], ...(CAT.actions[name] || new Map()).keys()])];
            for (const k of keys) keyItem(k, false, `input of ${name || "the action"}`);
            return { suggestions: out };
          } else if (GHA_KEYS[parent]) keys = GHA_KEYS[parent];
          keys.forEach((k, i) => keyItem(k, nestedKeys.has(k) && !["contents", "id-token"].includes(k), GHA_DOC[k], "1" + String(i).padStart(2, "0")));
          if (!chain.length && !model.getValue().trim()) out.push(item({ label: "workflow", kind: K.Snippet, insertText: "name: ${1:Build}\n\non:\n\tpush:\n\t\tbranches: [main]\n\npermissions:\n\tcontents: read\n\njobs:\n\t${2:build}:\n\t\truns-on: ubuntu-latest\n\t\tsteps:\n\t\t\t- uses: actions/checkout@v4\n\t\t\t$0", insertTextRules: SN, documentation: "A starter workflow", range, sortText: "0" }));
          return { suggestions: out };
        }
        if (k8s) {
          let keys;
          if (!chain.length) {
            keys = K8S[""];
            if (!doc.replace(/^\s*$/gm, "").trim() || /^\s*[\w-]*\s*$/.test(doc)) for (const [k, snip] of Object.entries(K8S_SNIPS)) out.push(item({ label: k, kind: K.Snippet, insertText: snip, insertTextRules: SN, detail: "Kubernetes manifest", range, sortText: "0" + k }));
          } else if (parent === "spec" && chain.length === 1) keys = K8S[`spec:${kind}`] || [];
          else if (parent === "spec" && chain[chain.length - 2] === "template") keys = K8S["spec:pod"];
          else keys = K8S[parent] || [];
          if (parent !== "spec") keys = [...new Set([...keys, ...derived(`k8s:${parent}`).map(([k]) => k)])];
          keys.forEach((k, i) => keyItem(k, nestedKeys.has(k), undefined, "1" + String(i).padStart(2, "0")));
          return { suggestions: out };
        }
        for (const [k, nested] of derived(`yaml:${parent}`)) keyItem(k, nested);
        return { suggestions: out };
      },
    });
    monaco.languages.registerHoverProvider("yaml", { provideHover(model, pos) {
      if (!/\/\.github\/workflows\//.test(CTX.path)) return null;
      const L = model.getLineContent(pos.lineNumber); const m = /^(\s*)(-\s+)?([\w-]+):/.exec(L); if (!m) return null;
      const start = m[1].length + (m[2] ? m[2].length : 0) + 1, end = start + m[3].length;
      if (pos.column < start || pos.column > end || !GHA_DOC[m[3]]) return null;
      return { range: new monaco.Range(pos.lineNumber, start, pos.lineNumber, end), contents: [{ value: `**${m[3]}**` }, { value: GHA_DOC[m[3]] }] };
    } });
  }

  // ------------------------------------------------------------------ red squiggles (the Problems panel, in miniature)
  const DOCKER_OK = new Set(Object.keys(DOCKER).concat(["MAINTAINER"]));
  function problems(lang, text, path) {
    const out = [], mk = (line, msg, sev = 8, c1 = 1, c2 = 1000) => out.push({ startLineNumber: line, endLineNumber: line, startColumn: c1, endColumn: c2, message: msg, severity: sev });
    if (lang === "hcl" && /\.(tf|tfvars)$/.test(path)) {
      try { OD.parseHcl(text, base(path)); } catch (e) { if (e && e.line) mk(e.line, `${e.message}${e.detail ? `: ${e.detail}` : ""}`); }
    } else if ((lang === "yaml" || lang === "github-actions-workflow") && !/\/templates\//.test(path) && !/\{\{/.test(text.replace(/\$\{\{/g, ""))) {
      try { window.jsyaml.loadAll(text); } catch (e) { const line = e && e.mark ? e.mark.line + 1 : 1; mk(line, `YAML: ${String((e && e.reason) || e.message || e).split("\n")[0]}`); }
      if (/\t/.test(text)) { const i = text.split("\n").findIndex((l) => /^\s*\t/.test(l)); if (i >= 0) mk(i + 1, "YAML doesn't allow tabs for indentation. Use spaces.", 8); }
    } else if (lang === "dockerfile") {
      let cont = false, heredoc = null;
      text.split("\n").forEach((L, i) => {
        if (heredoc) { if (L.trim() === heredoc) heredoc = null; return; }
        const t = L.trim();
        if (!cont && t && !t.startsWith("#")) { const w = t.split(/\s+/)[0]; if (!DOCKER_OK.has(w.toUpperCase())) mk(i + 1, `Unknown instruction: ${w.toUpperCase()}`, 8, L.indexOf(w) + 1, L.indexOf(w) + 1 + w.length); else if (w !== w.toUpperCase()) mk(i + 1, `Instructions are usually written in UPPERCASE: ${w.toUpperCase()}`, 2, L.indexOf(w) + 1, L.indexOf(w) + 1 + w.length); }
        const hd = /<<-?\s*["']?([A-Z_]+)["']?\s*$/.exec(t); if (hd) heredoc = hd[1];
        cont = /\\\s*$/.test(L) || (cont && /^\s*#/.test(L));
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ the one editor instance, its files (models), and syncing with the simulated disk
  let ed = null, host = null, cur = null, models = {}, views = {}, pending = null, quiet = false, probeT = null;
  const keyOf = (wid, path) => `${wid}::${path}`;
  function makeEditor() {
    host = document.createElement("div"); host.className = "mhost-in";
    ed = M.editor.create(host, {
      theme: "launchdesk-dark", automaticLayout: true, fontSize: 13, lineHeight: 20, fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono") || "monospace", fontLigatures: false,
      tabSize: 2, insertSpaces: true, detectIndentation: false, minimap: { enabled: window.matchMedia("(min-width: 1200px)").matches }, scrollBeyondLastLine: true, renderWhitespace: "selection",
      bracketPairColorization: { enabled: true }, guides: { bracketPairs: "active", indentation: true }, stickyScroll: { enabled: true }, smoothScrolling: true, cursorBlinking: "smooth",
      quickSuggestions: { other: true, comments: false, strings: true }, suggestOnTriggerCharacters: true, wordBasedSuggestions: "matchingDocuments", suggest: { showWords: true, preview: true, snippetsPreventQuickSuggestions: false }, tabCompletion: "on",
      formatOnPaste: false, autoClosingBrackets: "languageDefined", autoClosingQuotes: "languageDefined", "semanticHighlighting.enabled": true, fixedOverflowWidgets: true, padding: { top: 6 }, model: null,
    });
    ed.onDidChangeModelContent(() => {
      if (quiet || !cur) return;
      const c = cur; clearTimeout(pending && pending.t);
      pending = { c, t: setTimeout(() => flushNow(), 350) };
      if (c.onDirty) c.onDirty();
      clearTimeout(probeT); probeT = setTimeout(() => lint(), 300);
    });
    ed.onDidChangeCursorPosition((e) => { if (cur && cur.onCursor) cur.onCursor(e.position.lineNumber, e.position.column, ed.getModel() ? ed.getModel().getValueInRange(ed.getSelection()).length : 0); });
    ed.onDidBlurEditorText(() => flushNow());
    ed.addCommand(M.KeyMod.CtrlCmd | M.KeyCode.KeyS, () => { flushNow(); if (cur && cur.onSave) cur.onSave(); });
    ed.addCommand(M.KeyMod.CtrlCmd | M.KeyCode.KeyP, () => cur && cur.onQuickOpen && cur.onQuickOpen());
    ed.addCommand(M.KeyMod.CtrlCmd | M.KeyCode.Backquote, () => cur && cur.onTerminal && cur.onTerminal());
  }
  function flushNow() {
    if (!pending) return; const p = pending; pending = null; clearTimeout(p.t);
    const model = models[keyOf(p.c.wid, p.c.path)]; if (!model || model.isDisposed()) return;
    p.c.onChange(model.getValue());
  }
  function lint() {
    if (!cur || !ed) return; const model = ed.getModel(); if (!model) return;
    const marks = problems(cur.lang, model.getValue(), cur.path);
    M.editor.setModelMarkers(model, "launchdesk", marks);
  }
  ED.problemCount = () => { if (!ED.ready || !ed || !ed.getModel()) return { e: 0, w: 0 }; const ms = M.editor.getModelMarkers({ resource: ed.getModel().uri }); return { e: ms.filter((x) => x.severity === 8).length, w: ms.filter((x) => x.severity === 4 || x.severity === 2).length }; };
  // Show file `path` (of world `wid`) in `container`; opts.value is what's on the simulated disk.
  ED.mount = (container, opts) => {
    if (!ED.ready) return false;
    if (!ed) makeEditor();
    flushNow();
    if (cur && ed.getModel()) views[keyOf(cur.wid, cur.path)] = ed.saveViewState();
    // models of other tickets aren't needed any more
    if (cur && cur.wid !== opts.wid) for (const k of Object.keys(models)) if (!k.startsWith(opts.wid + "::")) { models[k].dispose(); delete models[k]; delete views[k]; }
    cur = opts; CTX.s = opts.s; CTX.path = opts.path;
    const k = keyOf(opts.wid, opts.path), lang = OD.langOf(opts.path);
    cur.lang = lang;
    let model = models[k];
    if (!model || model.isDisposed()) { model = models[k] = M.editor.createModel(opts.value, MONACO_LANG[lang] || lang, M.Uri.from({ scheme: "file", path: `/${opts.wid}${opts.path}` })); }
    else if (model.getValue() !== opts.value) { quiet = true; model.pushEditOperations([], [{ range: model.getFullModelRange(), text: opts.value }], () => null); quiet = false; }
    if (ed.getModel() !== model) ed.setModel(model);
    if (host.parentNode !== container) container.appendChild(host);
    if (views[k]) ed.restoreViewState(views[k]);
    ed.updateOptions({ readOnly: !!opts.readOnly });
    ed.layout();
    lint();
    if (opts.focus) ed.focus();
    const p = ed.getPosition(); if (p && cur.onCursor) cur.onCursor(p.lineNumber, p.column, 0);
    return true;
  };
  // The disk changed underneath (a terminal command, "Put in file"): show it, keeping undo history.
  ED.sync = (value) => {
    if (!ed || !cur) return; const model = ed.getModel(); if (!model || model.getValue() === value) return;
    if (pending) return; // the person is typing; their text wins and is saved in a moment
    const vs = ed.saveViewState(); quiet = true; model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value }], () => null); quiet = false; ed.restoreViewState(vs); lint();
  };
  ED.flush = () => flushNow();
  ED.focused = () => !!ed && ed.hasTextFocus();
  ED.current = () => cur;
  ED.editor = () => ed;
  ED.detach = () => { flushNow(); if (cur && ed && ed.getModel()) views[keyOf(cur.wid, cur.path)] = ed.saveViewState(); cur = null; };
  ED._t = { scanTf, tfFilesIn, resolveDir, CTX, hclContext, yamlChain, problems }; // for tests
  ED.run = (action) => { if (ed) { ed.focus(); const a = ed.getAction(action); if (a) a.run(); } };
})();
