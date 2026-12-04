// Launch Desk — Kubernetes on EKS: objects, controllers (pods, volumes, ingress, cert-manager, ExternalDNS, ArgoCD), kubectl, helm and argocd CLIs.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;
  const K = (s) => s.k8s;

  // ------------------------------------------------------------------ kinds
  const KINDS = {
    Namespace: { api: ["v1"], cluster: true, short: ["ns", "namespace", "namespaces"] },
    Pod: { api: ["v1"], short: ["po", "pod", "pods"] },
    Deployment: { api: ["apps/v1"], short: ["deploy", "deployment", "deployments"], group: "apps" },
    ReplicaSet: { api: ["apps/v1"], short: ["rs", "replicaset", "replicasets"], group: "apps" },
    StatefulSet: { api: ["apps/v1"], short: ["sts", "statefulset", "statefulsets"], group: "apps" },
    Service: { api: ["v1"], short: ["svc", "service", "services"] },
    ConfigMap: { api: ["v1"], short: ["cm", "configmap", "configmaps"] },
    Secret: { api: ["v1"], short: ["secret", "secrets"] },
    ServiceAccount: { api: ["v1"], short: ["sa", "serviceaccount", "serviceaccounts"] },
    PersistentVolumeClaim: { api: ["v1"], short: ["pvc", "persistentvolumeclaim", "persistentvolumeclaims"] },
    PersistentVolume: { api: ["v1"], cluster: true, short: ["pv", "persistentvolume", "persistentvolumes"] },
    StorageClass: { api: ["storage.k8s.io/v1"], cluster: true, short: ["sc", "storageclass", "storageclasses"], group: "storage.k8s.io" },
    Ingress: { api: ["networking.k8s.io/v1"], short: ["ing", "ingress", "ingresses"], group: "networking.k8s.io" },
    IngressClass: { api: ["networking.k8s.io/v1"], cluster: true, short: ["ingressclass", "ingressclasses"], group: "networking.k8s.io" },
    NetworkPolicy: { api: ["networking.k8s.io/v1"], short: ["netpol", "networkpolicy", "networkpolicies"], group: "networking.k8s.io" },
    HorizontalPodAutoscaler: { api: ["autoscaling/v2"], short: ["hpa", "horizontalpodautoscaler", "horizontalpodautoscalers"], group: "autoscaling" },
    PodDisruptionBudget: { api: ["policy/v1"], short: ["pdb", "poddisruptionbudget", "poddisruptionbudgets"], group: "policy" },
    Job: { api: ["batch/v1"], short: ["job", "jobs"], group: "batch" },
    CronJob: { api: ["batch/v1"], short: ["cj", "cronjob", "cronjobs"], group: "batch" },
    Node: { api: ["v1"], cluster: true, short: ["no", "node", "nodes"] },
    Event: { api: ["v1"], short: ["ev", "event", "events"] },
    ClusterIssuer: { api: ["cert-manager.io/v1"], cluster: true, crd: "cert-manager", short: ["clusterissuer", "clusterissuers"], group: "cert-manager.io" },
    Issuer: { api: ["cert-manager.io/v1"], crd: "cert-manager", short: ["issuer", "issuers"], group: "cert-manager.io" },
    Certificate: { api: ["cert-manager.io/v1"], crd: "cert-manager", short: ["cert", "certs", "certificate", "certificates"], group: "cert-manager.io" },
    Application: { api: ["argoproj.io/v1alpha1"], crd: "argocd", short: ["app", "apps", "application", "applications"], group: "argoproj.io" },
    AppProject: { api: ["argoproj.io/v1alpha1"], crd: "argocd", short: ["appproj", "appprojects"], group: "argoproj.io" },
  };
  const kindOf = (word) => Object.keys(KINDS).find((k) => KINDS[k].short.includes(String(word).toLowerCase()) || k.toLowerCase() === String(word).toLowerCase());
  const lc = (k) => k.toLowerCase();
  const resName = (kind) => `${lc(kind)}${KINDS[kind].group ? "." + KINDS[kind].group : ""}`;
  const key = (kind, ns, name) => `${kind}/${KINDS[kind] && KINDS[kind].cluster ? "" : ns}/${name}`;
  const objs = (s, kind, ns) => Object.entries(K(s).objects).filter(([k]) => k.startsWith(kind + "/") && (ns === undefined || ns === null || KINDS[kind].cluster || k.split("/")[1] === ns)).map(([, v]) => v);
  const getObj = (s, kind, ns, name) => K(s).objects[key(kind, ns, name)];
  OD.k8sGet = getObj; OD.k8sObjs = objs;
  const crdReady = (s, crd) => (crd === "cert-manager" ? !!(K(s).crds || {})["cert-manager"] : crd === "argocd" ? !!(K(s).crds || {}).argocd : true);
  const age = (s, o) => { const t = Math.max(1, (s.tick || 0) - ((o && o._t) || 0)); return t < 60 ? `${t}m` : `${Math.floor(t / 60)}h`; };
  const ev = (s, objRef, type, reason, msg) => { const evs = K(s).events; const k = objRef + reason + msg; const e = evs.find((x) => x.k === k); if (e) { e.n++; e.t = s.tick; return; } evs.push({ k, obj: objRef, type, reason, msg, n: 1, t: s.tick }); if (evs.length > 200) evs.splice(0, evs.length - 200); };

  // ------------------------------------------------------------------ cluster lifecycle
  OD.k8sClusterCreated = (s, fresh) => {
    const k = K(s);
    if (fresh) { k.objects = {}; k.helm = {}; k.events = []; k.crds = {}; k.rev = {}; k.apps = {}; }
    for (const ns of ["default", "kube-system", "kube-public", "kube-node-lease"]) put(s, { apiVersion: "v1", kind: "Namespace", metadata: { name: ns } }, "eks");
    put(s, { apiVersion: "storage.k8s.io/v1", kind: "StorageClass", metadata: { name: "gp2" }, provisioner: "kubernetes.io/aws-ebs", parameters: { type: "gp2", fsType: "ext4" }, volumeBindingMode: "WaitForFirstConsumer", reclaimPolicy: "Delete" }, "eks");
  };
  const hasEbsCsi = (s) => { const e = s.aws.eks; if (!e) return null; const a = (e.addons || {})["aws-ebs-csi-driver"] || (e.extraAddons || {})["aws-ebs-csi-driver"]; if (a) return a; const h = Object.values(K(s).helm).find((r) => r.chart === "aws-ebs-csi-driver"); return h ? { role: OD.get(h.values, "controller.serviceAccount.annotations") ? h.values.controller.serviceAccount.annotations["eks.amazonaws.com/role-arn"] : null } : null; };
  OD.hasEbsCsi = hasEbsCsi;

  function put(s, o, by) {
    const kind = o.kind, ns = KINDS[kind].cluster ? "" : (o.metadata.namespace || "default");
    const k = key(kind, ns, o.metadata.name);
    const prev = K(s).objects[k];
    const copy = OD.clone(o);
    copy.metadata = { ...copy.metadata, namespace: KINDS[kind].cluster ? undefined : ns };
    copy._by = by || (prev && prev._by) || "kubectl";
    copy._t = prev ? prev._t : s.tick || 0;
    copy._gen = prev ? (JSON.stringify(strip(prev)) === JSON.stringify(strip(copy)) ? prev._gen : (prev._gen || 1) + 1) : 1;
    K(s).objects[k] = copy;
    return !prev ? "created" : copy._gen === prev._gen ? "unchanged" : "configured";
  }
  const strip = (o) => { const c = { ...o }; delete c._by; delete c._t; delete c._gen; delete c.status; return c; };
  OD.k8sPut = put;

  // ------------------------------------------------------------------ validation (like the API server's strict field validation)
  const CONTAINER_FIELDS = new Set(["name", "image", "imagePullPolicy", "command", "args", "workingDir", "ports", "env", "envFrom", "resources", "volumeMounts", "livenessProbe", "readinessProbe", "startupProbe", "securityContext", "lifecycle", "terminationMessagePath", "terminationMessagePolicy", "stdin", "tty"]);
  const POD_FIELDS = new Set(["containers", "initContainers", "volumes", "securityContext", "serviceAccountName", "serviceAccount", "nodeSelector", "affinity", "tolerations", "restartPolicy", "terminationGracePeriodSeconds", "imagePullSecrets", "enableServiceLinks", "automountServiceAccountToken", "hostname", "dnsPolicy", "priorityClassName", "topologySpreadConstraints"]);
  const DEPLOY_FIELDS = new Set(["replicas", "selector", "template", "strategy", "revisionHistoryLimit", "minReadySeconds", "progressDeadlineSeconds", "paused"]);
  const POD_SEC = new Set(["runAsUser", "runAsGroup", "runAsNonRoot", "fsGroup", "fsGroupChangePolicy", "supplementalGroups", "seccompProfile", "sysctls", "seLinuxOptions"]);
  const CTR_SEC = new Set(["runAsUser", "runAsGroup", "runAsNonRoot", "readOnlyRootFilesystem", "allowPrivilegeEscalation", "capabilities", "privileged", "seccompProfile", "seLinuxOptions"]);
  function validate(s, o, src) {
    const where = `error when creating "${src}"`;
    if (!o || typeof o !== "object") return `error: error validating "${src}": error validating data: invalid object to validate`;
    if (!o.apiVersion || !o.kind) return `error: error validating "${src}": error validating data: [apiVersion not set, kind not set]; if you choose to ignore these errors, turn validation off with --validate=false`;
    const kind = KINDS[o.kind] ? o.kind : null;
    if (!kind || !KINDS[kind].api.includes(o.apiVersion)) return `error: resource mapping not found for name: "${(o.metadata || {}).name || ""}" namespace: "${(o.metadata || {}).namespace || ""}" from "${src}": no matches for kind "${o.kind}" in version "${o.apiVersion}"\nensure CRDs are installed first${kind ? `\n\n💡 ${o.kind} lives in apiVersion: ${KINDS[kind].api[0]}` : ""}`;
    if (KINDS[kind].crd && !crdReady(s, KINDS[kind].crd)) return `error: resource mapping not found for name: "${(o.metadata || {}).name || ""}" namespace: "" from "${src}": no matches for kind "${o.kind}" in version "${o.apiVersion}"\nensure CRDs are installed first\n\n💡 ${o.kind} is a custom resource. Its CRD comes with ${KINDS[kind].crd === "argocd" ? "ArgoCD" : "cert-manager (set crds.enabled=true in its Helm values)"}.`;
    if (!o.metadata || !o.metadata.name) return `error: error validating "${src}": error validating data: ValidationError(${o.kind}.metadata): missing required field "name"`;
    if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(o.metadata.name)) return `The ${o.kind} "${o.metadata.name}" is invalid: metadata.name: Invalid value: "${o.metadata.name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.'`;
    const bad = (f) => `Error from server (BadRequest): ${where}: ${o.kind} in version "${o.apiVersion.split("/").pop()}" cannot be handled as a ${o.kind}: strict decoding error: unknown field "${f}"`;
    if (kind === "Deployment") {
      const sp = o.spec || {};
      for (const f of Object.keys(sp)) if (!DEPLOY_FIELDS.has(f)) return bad(`spec.${f}`);
      if (!sp.selector || !sp.selector.matchLabels) return `The Deployment "${o.metadata.name}" is invalid: spec.selector: Required value`;
      const tl = OD.get(sp, "template.metadata.labels") || {};
      if (!Object.entries(sp.selector.matchLabels).every(([a, b]) => tl[a] === b)) return `The Deployment "${o.metadata.name}" is invalid: spec.template.metadata.labels: Invalid value: ${JSON.stringify(tl)}: \`selector\` does not match template \`labels\``;
      const ps = OD.get(sp, "template.spec") || {};
      for (const f of Object.keys(ps)) if (!POD_FIELDS.has(f)) return bad(`spec.template.spec.${f}`);
      for (const f of Object.keys(ps.securityContext || {})) if (!POD_SEC.has(f)) return bad(`spec.template.spec.securityContext.${f}`);
      if (!Array.isArray(ps.containers) || !ps.containers.length) return `The Deployment "${o.metadata.name}" is invalid: spec.template.spec.containers: Required value`;
      for (const [i, c] of ps.containers.entries()) {
        for (const f of Object.keys(c)) if (!CONTAINER_FIELDS.has(f)) return bad(`spec.template.spec.containers[${i}].${f}`);
        for (const f of Object.keys(c.securityContext || {})) if (!CTR_SEC.has(f)) return bad(`spec.template.spec.containers[${i}].securityContext.${f}`);
        if (!c.name) return `The Deployment "${o.metadata.name}" is invalid: spec.template.spec.containers[${i}].name: Required value`;
        if (!c.image) return `The Deployment "${o.metadata.name}" is invalid: spec.template.spec.containers[${i}].image: Required value`;
        for (const [j, e] of (c.env || []).entries()) if (e && e.value !== undefined && typeof e.value !== "string") return `Error from server (BadRequest): ${where}: Deployment in version "v1" cannot be handled as a Deployment: json: cannot unmarshal number into Go struct field EnvVar.spec.template.spec.containers.env.value of type string\n\n💡 env values must be strings: put quotes around ${JSON.stringify(e.value)} (containers[${i}].env[${j}])`;
        for (const vm of c.volumeMounts || []) if (!(ps.volumes || []).some((v) => v.name === vm.name)) return `The Deployment "${o.metadata.name}" is invalid: spec.template.spec.containers[${i}].volumeMounts[0].name: Not found: "${vm.name}"`;
      }
      if (sp.strategy && sp.strategy.type && !["Recreate", "RollingUpdate"].includes(sp.strategy.type)) return `The Deployment "${o.metadata.name}" is invalid: spec.strategy.type: Unsupported value: "${sp.strategy.type}": supported values: "Recreate", "RollingUpdate"`;
      if (sp.strategy && sp.strategy.type === "Recreate" && sp.strategy.rollingUpdate) return `The Deployment "${o.metadata.name}" is invalid: spec.strategy.rollingUpdate: Forbidden: may not be specified when strategy \`type\` is 'Recreate'`;
    }
    if (kind === "Service") { const sp = o.spec || {}; if (!sp.ports || !sp.ports.length) return `The Service "${o.metadata.name}" is invalid: spec.ports: Required value`; for (const p of sp.ports) if (!p.port) return `The Service "${o.metadata.name}" is invalid: spec.ports[0].port: Required value`; }
    if (kind === "PersistentVolumeClaim") { const sp = o.spec || {}; if (!sp.accessModes) return `The PersistentVolumeClaim "${o.metadata.name}" is invalid: spec.accessModes: Required value`; if (!OD.get(sp, "resources.requests.storage")) return `The PersistentVolumeClaim "${o.metadata.name}" is invalid: spec.resources[storage]: Required value`; }
    if (kind === "Ingress") { for (const r of OD.get(o, "spec.rules") || []) for (const p of OD.get(r, "http.paths") || []) { if (!p.pathType) return `The Ingress "${o.metadata.name}" is invalid: spec.rules[0].http.paths[0].pathType: Required value: pathType must be specified`; if (p.backend && p.backend.serviceName) return bad("spec.rules[0].http.paths[0].backend.serviceName") + "\n\n💡 That's the old networking.k8s.io/v1beta1 shape. In v1 it's backend: { service: { name: …, port: { number: 80 } } }"; } }
    return null;
  }
  OD.k8sValidate = validate;

  // ------------------------------------------------------------------ IRSA check: can pods using SA ns/name do `kind` things?
  OD.irsaCheck = (s, ns, sa, roleArn, kind, zoneId) => {
    if (!roleArn) return { ok: false, err: `no IAM role on the ServiceAccount ${ns}/${sa} (annotation eks.amazonaws.com/role-arn is missing), so it's using the node's role` };
    const name = String(roleArn).split("/").pop(), r = s.aws.iam.roles[name];
    if (!r) return { ok: false, err: `WebIdentityErr: failed to retrieve credentials: AccessDenied: Not authorized to perform sts:AssumeRoleWithWebIdentity (role ${name} doesn't exist)` };
    const e = s.aws.eks;
    const trusted = (r.irsa || []).some((x) => x.provider === (e && e.oidcArn) && x.sa === `${ns}:${sa}`);
    if (!trusted) return { ok: false, err: `WebIdentityErr: failed to retrieve credentials: AccessDenied: Not authorized to perform sts:AssumeRoleWithWebIdentity (the role trusts ${(r.irsa || []).map((x) => x.sa).join(", ") || "nobody"}, not ${ns}:${sa})` };
    const pol = (r.policies || []).find((p) => p.kind === kind);
    if (!pol) return { ok: false, err: `AccessDenied: User: arn:aws:sts::${OD.ACCT}:assumed-role/${name}/session is not authorized to perform: ${kind === "ebs-csi" ? "ec2:CreateVolume" : "route53:ChangeResourceRecordSets"}` };
    if (zoneId && pol.zones && !pol.zones.some((z) => z.endsWith("/" + zoneId) || z.endsWith("/*"))) return { ok: false, err: `AccessDenied: not authorized to perform: route53:ChangeResourceRecordSets on resource: arn:aws:route53:::hostedzone/${zoneId}` };
    return { ok: true };
  };

  // ------------------------------------------------------------------ Helm releases (from Terraform helm_release or the helm CLI)
  const CHARTS = {
    "ingress-nginx": { repos: ["https://kubernetes.github.io/ingress-nginx"], ns: "ingress-nginx" },
    "nginx-ingress": { repos: ["https://helm.nginx.com/stable"], ns: "nginx-ingress" },
    "cert-manager": { repos: ["https://charts.jetstack.io"], ns: "cert-manager" },
    "external-dns": { repos: ["https://kubernetes-sigs.github.io/external-dns/", "https://kubernetes-sigs.github.io/external-dns"], ns: "external-dns" },
    "argo-cd": { repos: ["https://argoproj.github.io/argo-helm"], ns: "argocd" },
    "aws-ebs-csi-driver": { repos: ["https://kubernetes-sigs.github.io/aws-ebs-csi-driver"], ns: "kube-system" },
  };
  OD.CHARTS = CHARTS;
  function helmValues(s, a, cfg) {
    let v = {};
    for (const t of a.values || []) { try { v = OD.deepMerge(v, window.jsyaml.load(t) || {}); } catch (e) { return { err: `failed to parse values: error converting YAML to JSON: ${e.reason || e.message}` }; } }
    for (const x of [].concat(a.set || [])) if (x && x.name !== undefined) OD.setPath(v, String(x.name), String(x.value));
    return { v };
  }
  OD.helmInstall = (s, it, cfg, evl, opts) => {
    const a = it.attrs;
    const P = (evl && evl.providerCfg && evl.providerCfg.helm) || null;
    if (!s.aws.eks) return { err: `Kubernetes cluster unreachable: Get "https://…/version": dial tcp: lookup on 127.0.0.53:53: no such host (the EKS cluster doesn't exist yet)` };
    if (!P || !(P.kubernetes && (P.kubernetes.host || P.kubernetes.config_path))) return { err: "Kubernetes cluster unreachable: invalid configuration: no configuration has been provided, try setting KUBERNETES_MASTER environment variable\n\n(Add a provider \"helm\" { kubernetes = { host = module.eks.cluster_endpoint … } } block so Helm knows which cluster to talk to.)" };
    if (opts && opts.first && s.aws.eks._createdTick === s.tick && !(a.depends_on || []).some((d) => /^module\.eks$/.test(d))) return { err: `namespaces is forbidden: User "arn:aws:sts::${OD.ACCT}:assumed-role/AWSReservedSSO_PlatformEngineer_4f1c/dev" cannot create resource "namespaces" in API group "" at the cluster scope\n\n(Helm ran before the cluster finished granting you admin access. Add depends_on = [module.eks] to every helm_release, then apply again.)` };
    return helmApply(s, { name: a.name, chart: a.chart, repo: a.repository, ns: a.namespace || "default", createNs: !!a.create_namespace, attrs: a, by: "terraform" });
  };
  function helmApply(s, r) {
    const meta = CHARTS[r.chart];
    if (!meta) return { err: `could not download chart: chart "${r.chart}" not found in ${r.repo || "the default"} repository` };
    if (r.repo && !meta.repos.includes(r.repo.replace(/\/$/, "") ) && !meta.repos.includes(r.repo)) return { err: `could not download chart: chart "${r.chart}" not found in ${r.repo} repository\n\n(${r.chart} lives at ${meta.repos[0]})` };
    if (!r.repo) return { err: `could not download chart: repo not specified for chart "${r.chart}". Set repository = "${meta.repos[0]}"` };
    if (!getObj(s, "Namespace", "", r.ns)) { if (!r.createNs) return { err: `create: failed to create: namespaces "${r.ns}" not found\n\n(Set create_namespace = true, or create the namespace first.)` }; put(s, { apiVersion: "v1", kind: "Namespace", metadata: { name: r.ns } }, "helm:" + r.name); }
    const hv = r.values ? { v: r.values } : helmValues(s, r.attrs, null);
    if (hv.err) return { err: hv.err };
    const v = hv.v;
    K(s).helm[`${r.ns}/${r.name}`] = { name: r.name, ns: r.ns, chart: r.chart, repo: r.repo, values: v, by: r.by, rev: ((K(s).helm[`${r.ns}/${r.name}`] || {}).rev || 0) + 1 };
    const dep = (name, sa, extra = {}) => put(s, { apiVersion: "apps/v1", kind: "Deployment", metadata: { name, namespace: r.ns, labels: { "app.kubernetes.io/instance": r.name } }, spec: { replicas: 1, selector: { matchLabels: { "app.kubernetes.io/name": name } }, template: { metadata: { labels: { "app.kubernetes.io/name": name } }, spec: { serviceAccountName: sa, containers: [{ name, image: extra.image || `registry.k8s.io/${name}:stable` }] } } }, _system: true }, "helm:" + r.name);
    const saObj = (name, ann) => put(s, { apiVersion: "v1", kind: "ServiceAccount", metadata: { name, namespace: r.ns, annotations: ann || {} } }, "helm:" + r.name);
    const saAnn = (path) => { const a = OD.get(v, path); return a && typeof a === "object" ? a : {}; };
    if (r.chart === "ingress-nginx" || r.chart === "nginx-ingress") {
      const cls = r.chart === "ingress-nginx" ? OD.get(v, "controller.ingressClassResource.name") || "nginx" : OD.get(v, "controller.ingressClass.name") || "nginx";
      const isDefault = r.chart === "ingress-nginx" ? !!OD.get(v, "controller.ingressClassResource.default") : !!OD.get(v, "controller.ingressClass.setAsDefaultIngress");
      put(s, { apiVersion: "networking.k8s.io/v1", kind: "IngressClass", metadata: { name: cls, annotations: isDefault ? { "ingressclass.kubernetes.io/is-default-class": "true" } : {} }, spec: { controller: r.chart === "ingress-nginx" ? "k8s.io/ingress-nginx" : "nginx.org/ingress-controller" } }, "helm:" + r.name);
      const svcName = r.chart === "ingress-nginx" ? `${r.name}-controller` : `${r.name}-controller`;
      dep(svcName, r.name);
      const ann = OD.get(v, "controller.service.annotations") || {};
      put(s, { apiVersion: "v1", kind: "Service", metadata: { name: svcName, namespace: r.ns, annotations: ann }, spec: { type: OD.get(v, "controller.service.type") || "LoadBalancer", selector: { "app.kubernetes.io/name": svcName }, ports: [{ name: "http", port: 80 }, { name: "https", port: 443 }] }, _system: true, _ingressController: cls }, "helm:" + r.name);
      return { secs: 45 };
    }
    if (r.chart === "cert-manager") {
      if (OD.get(v, "crds.enabled") || OD.get(v, "installCRDs")) { K(s).crds = K(s).crds || {}; K(s).crds["cert-manager"] = true; }
      saObj("cert-manager", saAnn("serviceAccount.annotations")); dep("cert-manager", "cert-manager", { image: "quay.io/jetstack/cert-manager-controller:v1.19.1" }); dep("cert-manager-webhook", "cert-manager-webhook"); dep("cert-manager-cainjector", "cert-manager-cainjector");
      return { secs: 38 };
    }
    if (r.chart === "external-dns") { saObj("external-dns", saAnn("serviceAccount.annotations")); dep("external-dns", "external-dns", { image: "registry.k8s.io/external-dns/external-dns:v0.19.0" }); return { secs: 20 }; }
    if (r.chart === "argo-cd") {
      K(s).crds = K(s).crds || {}; K(s).crds.argocd = OD.get(v, "crds.install") !== false;
      for (const n of ["argocd-server", "argocd-repo-server", "argocd-applicationset-controller", "argocd-redis", "argocd-dex-server", "argocd-notifications-controller"]) dep(n, n, { image: "quay.io/argoproj/argocd:v3.2.0" });
      put(s, { apiVersion: "apps/v1", kind: "StatefulSet", metadata: { name: "argocd-application-controller", namespace: r.ns }, spec: { replicas: 1 }, _system: true }, "helm:" + r.name);
      put(s, { apiVersion: "v1", kind: "Service", metadata: { name: "argocd-server", namespace: r.ns }, spec: { type: "ClusterIP", selector: { "app.kubernetes.io/name": "argocd-server" }, ports: [{ name: "http", port: 80, targetPort: 8080 }, { name: "https", port: 443, targetPort: 8080 }] }, _system: true, _argo: true }, "helm:" + r.name);
      put(s, { apiVersion: "v1", kind: "Secret", metadata: { name: "argocd-initial-admin-secret", namespace: r.ns }, type: "Opaque", data: { password: typeof btoa === "function" ? btoa("Xq7-launchdesk-9Kp") : "WHE3LWxhdW5jaGRlc2stOUtw" } }, "helm:" + r.name);
      return { secs: 64 };
    }
    if (r.chart === "aws-ebs-csi-driver") { saObj("ebs-csi-controller-sa", saAnn("controller.serviceAccount.annotations")); dep("ebs-csi-controller", "ebs-csi-controller-sa"); return { secs: 30 }; }
    return { secs: 5 };
  }
  OD.helmUninstall = (s, a) => {
    const id = `${a.namespace || "default"}/${a.name}`, rel = K(s).helm[id];
    if (!rel) return { secs: 1 };
    delete K(s).helm[id];
    for (const [k, o] of Object.entries(K(s).objects)) if (o._by === "helm:" + a.name) { delete K(s).objects[k]; }
    for (const lb of s.aws.elbs || []) if (lb.owner === id) lb.deleting = OD.now(s) + 90;
    if (rel.chart === "cert-manager") delete (K(s).crds || {})["cert-manager"];
    if (rel.chart === "argo-cd") delete (K(s).crds || {}).argocd;
    return { secs: 12 };
  };

  // ------------------------------------------------------------------ git (the remote ArgoCD reads)
  OD.remoteFiles = (s, branch) => { const c = s.git.remote[branch]; if (!c) return null; const cm = s.git.commits[c]; if (!cm) return null; const out = {}; for (const [p, h] of Object.entries(cm.tree)) out[p] = s.git.blobs[h]; return out; };

  // ------------------------------------------------------------------ ArgoCD
  function argoRender(s, app) {
    const src = (app.spec || {}).source || {};
    const url = String(src.repoURL || "").replace(/\.git$/, "").replace(/\/$/, "");
    if (url !== OD.REPO_URL.replace(/\.git$/, "")) return { err: `rpc error: code = Unknown desc = failed to list refs: authentication required: Repository not found.\n(repoURL is "${src.repoURL}". Our repo is ${OD.REPO_URL})` };
    const rev = !src.targetRevision || src.targetRevision === "HEAD" ? "main" : src.targetRevision;
    const files = OD.remoteFiles(s, rev);
    if (!files) return { err: `rpc error: code = Unknown desc = unable to resolve '${rev}' to a commit SHA (that branch isn't on GitHub. Did you push it?)` };
    const path = String(src.path || "").replace(/^\.?\//, "").replace(/\/$/, "");
    const inDir = Object.keys(files).filter((p) => path === "" || p.startsWith(path + "/"));
    if (!inDir.length) return { err: `rpc error: code = Unknown desc = ${path}: app path does not exist (on branch ${rev} in GitHub: did you commit and push it?)` };
    const rel = (p) => (path ? p.slice(path.length + 1) : p);
    let docs = [];
    if (files[(path ? path + "/" : "") + "Chart.yaml"] !== undefined) {
      const cf = {}; for (const p of inDir) cf[rel(p)] = files[p];
      const h = src.helm || {};
      const extra = [];
      for (const vf of h.valueFiles || []) { const p = vf.startsWith("$") ? null : rel((path ? path + "/" : "") + vf); if (p === null || cf[p] === undefined) return { err: `rpc error: code = Unknown desc = Manifest generation error (cached): ${vf}: no such file or directory` }; try { extra.push(window.jsyaml.load(cf[p]) || {}); } catch (e) { return { err: `Manifest generation error: failed to parse ${vf}: ${e.reason || e.message}` }; } }
      if (h.values) { try { extra.push(window.jsyaml.load(h.values) || {}); } catch (e) { return { err: `Manifest generation error: failed to parse helm.values: ${e.message}` }; } }
      if (h.valuesObject) extra.push(h.valuesObject);
      const set = {}; for (const p of h.parameters || []) set[p.name] = String(p.value);
      const r = OD.helmRender(cf, { release: h.releaseName || app.metadata.name, namespace: OD.get(app, "spec.destination.namespace") || "default", valueFiles: extra, set });
      if (r.err) return { err: `rpc error: code = Unknown desc = Manifest generation error (cached): \`helm template . --name-template ${app.metadata.name} --namespace ${OD.get(app, "spec.destination.namespace")}\` failed exit status 1: ${r.err}` };
      docs = r.docs;
    } else {
      for (const p of inDir) { if (!/\.ya?ml$/.test(p) || (!OD.get(app, "spec.source.directory.recurse") && rel(p).includes("/"))) continue; try { docs.push(...OD.loadYaml(files[p])); } catch (e) { return { err: `Manifest generation error: failed to unmarshal ${p}: ${e.reason || e.message}` }; } }
    }
    return { docs, rev, sha: s.git.remote[rev] };
  }
  function argoSync(s, app, force) {
    const st = (K(s).apps[app.metadata.name] = K(s).apps[app.metadata.name] || { synced: [], history: [] });
    const r = argoRender(s, app);
    if (r.err) { st.sync = "Unknown"; st.health = "Healthy"; st.cond = r.err; return; }
    st.cond = null; st.rev = r.sha;
    const dest = OD.get(app, "spec.destination.namespace") || "default";
    const auto = OD.get(app, "spec.syncPolicy.automated");
    const createNs = (OD.get(app, "spec.syncPolicy.syncOptions") || []).includes("CreateNamespace=true");
    const want = r.docs.map((d) => { const c = OD.clone(d); c.metadata = c.metadata || {}; if (KINDS[c.kind] && !KINDS[c.kind].cluster) c.metadata.namespace = c.metadata.namespace || dest; return c; });
    const wantKeys = want.map((d) => (KINDS[d.kind] ? key(d.kind, d.metadata.namespace || "", d.metadata.name) : null));
    const diff = want.some((d, i) => { if (!wantKeys[i]) return true; const live = K(s).objects[wantKeys[i]]; return !live || JSON.stringify(strip({ ...live, metadata: { ...live.metadata } })) !== JSON.stringify(strip({ ...d, metadata: { ...d.metadata, namespace: KINDS[d.kind].cluster ? undefined : d.metadata.namespace } })); });
    const extra = st.synced.filter((k) => !wantKeys.includes(k) && K(s).objects[k]);
    const outOfSync = diff || extra.length > 0;
    const gitChanged = st.lastRev !== r.sha;
    st.sync = outOfSync ? "OutOfSync" : "Synced";
    const selfHeal = auto && auto.selfHeal;
    const doSync = force || (auto && outOfSync && (gitChanged || selfHeal || !st.lastRev));
    if (doSync) {
      st.op = null;
      if (!getObj(s, "Namespace", "", dest)) { if (!createNs) { st.op = { phase: "Failed", msg: `namespaces "${dest}" not found\n(add CreateNamespace=true under syncPolicy.syncOptions)` }; st.sync = "OutOfSync"; st.lastRev = r.sha; return; } put(s, { apiVersion: "v1", kind: "Namespace", metadata: { name: dest } }, "argocd:" + app.metadata.name); }
      for (const d of want) { const e = validate(s, d, `${OD.get(app, "spec.source.path")}`); if (e) { st.op = { phase: "Failed", msg: `one or more objects failed to apply, reason: ${e.replace(/^error: |^Error from server \(BadRequest\): /, "")}` }; st.sync = "OutOfSync"; st.lastRev = r.sha; return; } }
      for (const d of want) put(s, d, "argocd:" + app.metadata.name);
      const prune = auto ? auto.prune : force && force.prune;
      for (const k of extra) if (prune) delete K(s).objects[k];
      st.synced = wantKeys.filter(Boolean).concat(prune ? [] : extra);
      st.lastRev = r.sha; st.sync = extra.length && !prune ? "OutOfSync" : "Synced";
      st.op = { phase: "Succeeded", msg: "successfully synced (all tasks run)" };
      st.history.push({ rev: r.sha, tick: s.tick }); if (st.history.length > 10) st.history.shift();
      OD.note(s, "argo-synced");
    }
  }
  function argoHealth(s, app) {
    const st = K(s).apps[app.metadata.name]; if (!st) return "Missing";
    if (st.cond) return st.health = "Unknown";
    let h = "Healthy";
    for (const k of st.synced) {
      const o = K(s).objects[k]; if (!o) { h = "Missing"; continue; }
      if (o.kind === "Deployment") { const ds = depStatus(s, o); if (ds.ready < ds.want) h = ds.degraded ? "Degraded" : h === "Degraded" ? h : "Progressing"; }
      if (o.kind === "PersistentVolumeClaim" && pvcStatus(s, o).phase !== "Bound" && h === "Healthy") h = "Progressing";
      if (o.kind === "Ingress" && !ingressAddr(s, o) && h === "Healthy") h = "Progressing";
    }
    return st.health = h;
  }
  OD.argoApp = (s, name) => { const a = getObj(s, "Application", "argocd", name); if (!a) return null; const st = K(s).apps[name] || {}; return { app: a, sync: st.sync || "Unknown", health: argoHealth(s, a), cond: st.cond, op: st.op, rev: st.rev, synced: st.synced || [] }; };

  // ------------------------------------------------------------------ storage
  function pvcStatus(s, pvc) {
    const ns = pvc.metadata.namespace, name = pvc.metadata.name, id = `${ns}/${name}`;
    const vol = (s.aws.volumes || []).find((v) => v.pvcKey === id);
    if (vol) return { phase: "Bound", vol, sc: vol.sc };
    let scName = OD.get(pvc, "spec.storageClassName");
    const scs = objs(s, "StorageClass");
    if (scName === undefined || scName === null) { const d = scs.find((x) => OD.get(x, "metadata.annotations") && x.metadata.annotations["storageclass.kubernetes.io/is-default-class"] === "true"); if (!d) return { phase: "Pending", reason: "FailedBinding", msg: "no persistent volumes available for this claim and no storage class is set" }; scName = d.metadata.name; }
    const sc = scs.find((x) => x.metadata.name === scName);
    if (!sc) return { phase: "Pending", reason: "ProvisioningFailed", msg: `storageclass.storage.k8s.io "${scName}" not found` };
    const mode = sc.volumeBindingMode || "Immediate";
    const consumer = objs(s, "Deployment", ns).some((d) => (OD.get(d, "spec.template.spec.volumes") || []).some((v) => OD.get(v, "persistentVolumeClaim.claimName") === name) && (OD.get(d, "spec.replicas") ?? 1) > 0);
    if (mode === "WaitForFirstConsumer" && !consumer) return { phase: "Pending", reason: "WaitForFirstConsumer", msg: "waiting for first consumer to be created before binding", sc: scName };
    const prov = sc.provisioner;
    const csi = hasEbsCsi(s);
    if (prov === "kubernetes.io/aws-ebs" || prov === "ebs.csi.aws.com") {
      if (!csi) return { phase: "Pending", reason: "ExternalProvisioning", msg: `waiting for a volume to be created, either by external provisioner "ebs.csi.aws.com" or manually created by system administrator`, sc: scName };
      const irsa = OD.irsaCheck(s, "kube-system", "ebs-csi-controller-sa", csi.role, "ebs-csi");
      if (!irsa.ok) return { phase: "Pending", reason: "ProvisioningFailed", msg: `failed to provision volume with StorageClass "${scName}": rpc error: code = Internal desc = Could not create volume "pvc-${OD.hash(id)}": could not create volume in EC2: operation error EC2: CreateVolume, ${irsa.err.includes("AccessDenied") ? irsa.err : "UnauthorizedOperation: You are not authorized to perform this operation. (" + irsa.err + ")"}`, sc: scName };
      const access = OD.get(pvc, "spec.accessModes") || [];
      if (access.includes("ReadWriteMany")) return { phase: "Pending", reason: "ProvisioningFailed", msg: `failed to provision volume with StorageClass "${scName}": rpc error: code = InvalidArgument desc = Volume capabilities MULTI_NODE_MULTI_WRITER not supported (EBS volumes attach to one node at a time: use ReadWriteOnce)`, sc: scName };
      const v = { id: "vol-0" + OD.hash(id + s.tick).slice(0, 16), pvcKey: id, pvc: name, size: String(OD.get(pvc, "spec.resources.requests.storage") || "1Gi"), sc: scName, pv: `pvc-${OD.hash(id)}-${OD.hash(id + "x").slice(0, 4)}-4d2a-8f5f-${OD.hash(id + "y")}` };
      s.aws.volumes = s.aws.volumes || []; s.aws.volumes.push(v);
      const store = "pvc:" + id; if (!s.stores[store]) s.stores[store] = { memos: [] };
      return { phase: "Bound", vol: v, sc: scName };
    }
    return { phase: "Pending", reason: "ProvisioningFailed", msg: `no volume plugin matched for provisioner ${prov}` };
  }
  OD.pvcStatus = pvcStatus;

  // ------------------------------------------------------------------ pods from deployments
  const tplHash = (d) => OD.hash(JSON.stringify(OD.get(d, "spec.template"))).slice(0, 8) + "c";
  function imageLookup(s, ref) {
    const r = OD.parseRef(ref);
    if (r.repo.startsWith(OD.ECR + "/")) { const repo = s.aws.ecr[r.repo.slice(OD.ECR.length + 1)]; return { img: repo && repo.images[r.tag], ecr: true, repoExists: !!repo }; }
    const pub = OD.publicImage(ref); if (pub) return { img: pub, ecr: false };
    if (/^(registry\.k8s\.io|quay\.io|docker\.io|ghcr\.io)\//.test(ref) || /^(nginx|busybox|redis)(:|$)/.test(ref)) return { img: { generic: true }, ecr: false };
    return { img: null, ecr: false };
  }
  OD.clusterIP = (svc) => { const h = OD.hash(`${svc.metadata.namespace}/${svc.metadata.name}`); return `172.20.${parseInt(h.slice(0, 2), 16)}.${1 + (parseInt(h.slice(2, 4), 16) % 254)}`; };
  function podFor(s, d, hash, idx, prev) {
    const ns = d.metadata.namespace, ps = OD.get(d, "spec.template.spec") || {}, c = (ps.containers || [])[0] || {};
    const name = `${d.metadata.name}-${hash.slice(0, 9)}-${OD.suffix(d.metadata.name + hash + idx + (prev ? "p" : ""), 5)}`;
    const nodes = nodeList(s);
    const node = nodes.length ? nodes[(idx + (prev ? 0 : 1)) % nodes.length].name : null;
    const P = { name, ns, node, phase: "Pending", ready: false, restarts: 0, reason: "", events: [], logs: "", hash, deploy: d.metadata.name, labels: OD.get(d, "spec.template.metadata.labels") || {}, image: c.image, ip: `10.0.${1 + (idx % 3)}.${20 + (parseInt(OD.hash(name), 16) % 200)}` };
    if (d._system) { P.phase = "Running"; P.ready = true; return P; }
    if (!nodes.length) { P.reason = "Pending"; P.events.push(["Warning", "FailedScheduling", "0/0 nodes are available: no nodes available to schedule pods."]); return P; }
    // volumes
    const mounts = [];
    for (const v of ps.volumes || []) {
      const vm = (c.volumeMounts || []).find((m) => m.name === v.name);
      if (v.persistentVolumeClaim) {
        const pvc = getObj(s, "PersistentVolumeClaim", ns, v.persistentVolumeClaim.claimName);
        if (!pvc) { P.events.push(["Warning", "FailedScheduling", `0/${nodes.length} nodes are available: persistentvolumeclaim "${v.persistentVolumeClaim.claimName}" not found.`]); P.reason = "Pending"; return P; }
        const st = pvcStatus(s, pvc);
        if (st.phase !== "Bound") { P.events.push(["Warning", "FailedScheduling", `0/${nodes.length} nodes are available: pod has unbound immediate PersistentVolumeClaims. preemption: 0/${nodes.length} nodes are available: ${nodes.length} Preemption is not helpful for scheduling.`]); P.reason = "Pending"; P.pvcPending = st; return P; }
        if (vm) mounts.push({ target: vm.mountPath, store: "pvc:" + `${ns}/${pvc.metadata.name}`, owner: "root", kind: "pvc", rwo: (OD.get(pvc, "spec.accessModes") || []).includes("ReadWriteOnce"), claim: pvc.metadata.name, pvName: st.vol && st.vol.pv });
      } else if (v.emptyDir && vm) mounts.push({ target: vm.mountPath, store: "pod:" + name + ":" + v.name, writable: true, kind: "empty" });
      else if ((v.configMap || v.secret) && vm) { const ref = v.configMap ? ["ConfigMap", v.configMap.name] : ["Secret", v.secret.secretName]; if (!getObj(s, ref[0], ns, ref[1])) { P.phase = "Pending"; P.reason = "ContainerCreating"; P.events.push(["Warning", "FailedMount", `MountVolume.SetUp failed for volume "${v.name}" : ${lc(ref[0])} "${ref[1]}" not found`]); return P; } }
    }
    P.events.push(["Normal", "Scheduled", `Successfully assigned ${ns}/${name} to ${node}`]);
    // image
    const L = imageLookup(s, c.image || "");
    if (!L.img) {
      P.reason = "ImagePullBackOff";
      P.events.push(["Normal", "Pulling", `Pulling image "${c.image}"`], ["Warning", "Failed", L.ecr ? `Failed to pull image "${c.image}": rpc error: code = NotFound desc = failed to pull and unpack image "${c.image}": failed to resolve reference "${c.image}": ${c.image}: not found` : `Failed to pull image "${c.image}": rpc error: code = Unknown desc = failed to pull and unpack image "docker.io/library/${c.image}": pull access denied, repository does not exist or may require authorization`], ["Warning", "Failed", "Error: ErrImagePull"], ["Normal", "BackOff", `Back-off pulling image "${c.image}"`]);
      return P;
    }
    if (L.img.generic) { P.phase = "Running"; P.ready = true; return P; }
    P.events.push(["Normal", "Pulled", `Successfully pulled image "${c.image}" in 4.1s (4.1s including waiting). Image size: ${Math.round(L.img.size * 0.38 * 1e6)} bytes.`]);
    // env
    const env = {};
    for (const e of c.env || []) {
      if (e.value !== undefined) env[e.name] = String(e.value);
      else if (e.valueFrom && (e.valueFrom.secretKeyRef || e.valueFrom.configMapKeyRef)) { const r = e.valueFrom.secretKeyRef || e.valueFrom.configMapKeyRef, kind = e.valueFrom.secretKeyRef ? "Secret" : "ConfigMap"; const o = getObj(s, kind, ns, r.name); if (!o) { P.reason = "CreateContainerConfigError"; P.events.push(["Warning", "Failed", `Error: ${lc(kind)} "${r.name}" not found`]); return P; } env[e.name] = kind === "Secret" ? (o.stringData || {})[r.key] || "***" : (o.data || {})[r.key]; }
    }
    for (const ef of c.envFrom || []) { const r = ef.configMapRef || ef.secretRef; const kind = ef.configMapRef ? "ConfigMap" : "Secret"; const o = getObj(s, kind, ns, r.name); if (!o) { P.reason = "CreateContainerConfigError"; P.events.push(["Warning", "Failed", `Error: ${lc(kind)} "${r.name}" not found`]); return P; } Object.assign(env, o.data || {}, o.stringData || {}); }
    if (ps.enableServiceLinks !== false) for (const svc of objs(s, "Service", ns)) {
      const n = svc.metadata.name.toUpperCase().replace(/-/g, "_"), ip = OD.clusterIP(svc), p0 = (svc.spec.ports || [{}])[0].port;
      const links = { [`${n}_SERVICE_HOST`]: ip, [`${n}_SERVICE_PORT`]: String(p0), [`${n}_PORT`]: `tcp://${ip}:${p0}`, [`${n}_PORT_${p0}_TCP`]: `tcp://${ip}:${p0}`, [`${n}_PORT_${p0}_TCP_PROTO`]: "tcp", [`${n}_PORT_${p0}_TCP_PORT`]: String(p0), [`${n}_PORT_${p0}_TCP_ADDR`]: ip };
      for (const [k, v] of Object.entries(links)) if (!(c.env || []).some((e) => e.name === k)) env[k] = v;
    }
    const psc = ps.securityContext || {}, csc = c.securityContext || {};
    const runAsUser = csc.runAsUser ?? psc.runAsUser;
    const mem = String(OD.get(c, "resources.limits.memory") || "");
    const memMi = /Gi$/.test(mem) ? parseFloat(mem) * 1024 : /Mi$/.test(mem) ? parseFloat(mem) : /M$/.test(mem) ? parseFloat(mem) : mem ? Number(mem) / 1048576 : 0;
    P.env = { ...(L.img.env || {}), ...env };
    const b = OD.boot(s, L.img, { env, mounts, podName: name, user: runAsUser != null ? String(runAsUser) : null, runAsNonRoot: csc.runAsNonRoot ?? psc.runAsNonRoot, fsGroup: psc.fsGroup, readOnlyRoot: csc.readOnlyRootFilesystem, strictArch: true, nodeArch: "amd64", cmd: c.command ? [...c.command, ...(c.args || [])] : null, hostname: name });
    P.boot = b;
    if (b.createErr) { P.reason = b.reason && b.reason.startsWith("nonroot") ? "CreateContainerConfigError" : "CreateContainerError"; P.events.push(["Warning", "Failed", `Error: ${b.createErr}`]); return P; }
    P.events.push(["Normal", "Created", `Created container: ${c.name}`], ["Normal", "Started", `Started container ${c.name}`]);
    if (!b.ok) { P.phase = "Running"; P.reason = "CrashLoopBackOff"; P.restarts = 5; P.logs = b.logs.join("\n"); P.events.push(["Warning", "BackOff", `Back-off restarting failed container ${c.name} in pod ${name}_${ns}(${OD.hash(name)})`]); return P; }
    if (memMi && memMi < 150) { P.phase = "Running"; P.reason = "OOMKilled"; P.restarts = 4; P.logs = b.logs.join("\n"); P.events.push(["Warning", "BackOff", `Back-off restarting failed container ${c.name} (last state: Terminated, reason: OOMKilled, exit code 137: the app needs ~150Mi but the limit is ${mem})`]); P.reason = "CrashLoopBackOff"; P.oom = true; return P; }
    // RWO volume already attached to another node by the old pod?
    if (prev && prev.node && prev.node !== node && mounts.some((m) => m.rwo)) { const m = mounts.find((x) => x.rwo); P.phase = "Pending"; P.reason = "ContainerCreating"; P.events.splice(1); P.events.push(["Warning", "FailedAttachVolume", `Multi-Attach error for volume "${m.pvName}" Volume is already exclusively attached to one node and can't be attached to another`]); P.multiAttach = true; return P; }
    P.phase = "Running"; P.logs = b.logs.join("\n");
    const ports = c.ports || [];
    const probe = (p) => { if (!p) return { ok: true }; const g = p.httpGet || p.tcpSocket; if (!g) return { ok: true }; let port = g.port; if (typeof port === "string" && !/^\d+$/.test(port)) { const np = ports.find((x) => x.name === port); if (!np) return { ok: false, msg: `port "${port}" isn't a named containerPort` }; port = np.containerPort; } if (Number(port) !== b.port) return { ok: false, msg: `Get "http://${P.ip}:${port}${g.path || "/"}": dial tcp ${P.ip}:${port}: connect: connection refused` }; if (p.httpGet) { const path = g.path || "/"; const code = OD.memosResponse(s, { frontend: b.frontend }, new URL("http://x" + path)).status; if (code >= 400) return { ok: false, msg: `HTTP probe failed with statuscode: ${code}${code === 404 ? ` (${path} doesn't exist in memos; /healthz does)` : ""}` }; } return { ok: true }; };
    const rp = probe(c.readinessProbe), lp = probe(c.livenessProbe);
    if (!lp.ok) { P.reason = "CrashLoopBackOff"; P.restarts = 6; P.events.push(["Warning", "Unhealthy", `Liveness probe failed: ${lp.msg}`], ["Normal", "Killing", `Container ${c.name} failed liveness probe, will be restarted`]); return P; }
    if (!rp.ok) { P.events.push(["Warning", "Unhealthy", `Readiness probe failed: ${rp.msg}`]); return P; }
    P.ready = true;
    P.store = b.store || "pod:" + name;
    if (!s.stores[P.store]) s.stores[P.store] = { memos: [] };
    return P;
  }
  function nodeList(s) {
    const e = s.aws.eks; if (!e) return [];
    const out = [];
    for (const g of e.nodeGroups || []) for (let i = 0; i < g.desired; i++) out.push({ name: `ip-10-0-${1 + (i % 3)}-${30 + ((parseInt(OD.hash(g.name + i), 16) % 200))}.${OD.REGION}.compute.internal`, group: g.name, instance: g.instance, version: `v${e.version}.2-eks-3abbec1` });
    return out;
  }
  // compute (and remember) pods for a deployment, including rollout behaviour
  function depStatus(s, d) {
    const id = `${d.metadata.namespace}/${d.metadata.name}`;
    const want = OD.get(d, "spec.replicas") ?? 1;
    const h = tplHash(d);
    const R = (K(s).rev[id] = K(s).rev[id] || { cur: null, prev: null, prevPods: [], history: [] });
    if (R.cur !== h) {
      if (R.cur) { const old = (R.pods || []); R.prev = R.cur; R.prevPods = old.filter((p) => p.ready || p.phase === "Running"); R.prevTpl = R.tpl; }
      R.cur = h; R.tpl = OD.clone(d.spec.template); R.history.push(h); if (R.history.length > 10) R.history.shift();
    }
    const strategy = OD.get(d, "spec.strategy.type") || "RollingUpdate";
    const pods = [];
    for (let i = 0; i < want; i++) pods.push(podFor(s, d, h, i, strategy === "RollingUpdate" && R.prevPods[i] ? R.prevPods[i] : null));
    let ready = pods.filter((p) => p.ready).length;
    let all = pods;
    if (strategy === "RollingUpdate" && R.prevPods.length && ready < want) { all = [...R.prevPods.map((p) => ({ ...p, old: true })), ...pods]; }
    else if (ready >= want) R.prevPods = [];
    if (strategy === "Recreate") R.prevPods = [];
    R.pods = pods;
    const oldReady = all.filter((p) => p.old && p.ready).length;
    const degraded = pods.some((p) => ["CrashLoopBackOff", "ImagePullBackOff", "CreateContainerConfigError", "CreateContainerError"].includes(p.reason));
    for (const p of all) for (const e of p.events) if (e[0] === "Warning") ev(s, `pod/${p.name}`, e[0], e[1], e[2]);
    return { want, ready: ready + oldReady, updated: ready, pods: all, degraded, h, strategy };
  }
  OD.depStatus = depStatus;
  OD.podsOf = (s, ns, name) => { const d = getObj(s, "Deployment", ns, name); return d ? depStatus(s, d).pods : []; };

  // ------------------------------------------------------------------ services, ingress, DNS, TLS
  function endpoints(s, svc) {
    const ns = svc.metadata.namespace, sel = OD.get(svc, "spec.selector") || {};
    if (!Object.keys(sel).length) return { ready: [], all: [] };
    const all = [];
    for (const d of objs(s, "Deployment", ns)) { const ds = depStatus(s, d); for (const p of ds.pods) if (Object.entries(sel).every(([k, v]) => p.labels[k] === v)) all.push(p); }
    const port = (svc.spec.ports || [])[0] || {};
    const ready = all.filter((p) => p.ready);
    let tp = port.targetPort ?? port.port;
    const tpOf = (p) => { if (typeof tp === "string" && !/^\d+$/.test(tp)) { const d = getObj(s, "Deployment", ns, p.deploy); const cp = (OD.get(d, "spec.template.spec.containers.0.ports") || []).find((x) => x.name === tp); return cp ? cp.containerPort : -1; } return Number(tp); };
    const listening = ready.filter((p) => !p.boot || tpOf(p) === p.boot.port);
    return { ready, all, port, listening, tpOf };
  }
  const lbFor = (s, svc) => (s.aws.elbs || []).find((l) => l.svc === `${svc.metadata.namespace}/${svc.metadata.name}` && !l.deleting);
  function ingressAddr(s, ing) {
    const cls = OD.get(ing, "spec.ingressClassName") || (OD.get(ing, "metadata.annotations") || {})["kubernetes.io/ingress.class"] || (objs(s, "IngressClass").find((c) => (OD.get(c, "metadata.annotations") || {})["ingressclass.kubernetes.io/is-default-class"] === "true") || { metadata: {} }).metadata.name;
    if (!cls || !getObj(s, "IngressClass", "", cls)) return null;
    const ctrl = Object.values(K(s).objects).find((o) => o._ingressController === cls);
    if (!ctrl) return null;
    const lb = lbFor(s, ctrl);
    return lb ? lb.dns : null;
  }
  OD.ingressAddr = ingressAddr;
  function controllers(s) {
    if (!s.aws.eks) return;
    // LoadBalancer services → ELBs
    for (const svc of objs(s, "Service")) {
      if (OD.get(svc, "spec.type") !== "LoadBalancer" || lbFor(s, svc)) continue;
      const pub = ((s.aws.vpc && s.aws.vpc.public) || []).filter((x) => String((x.tags || {})["kubernetes.io/role/elb"]) === "1");
      const ref = `service/${svc.metadata.namespace}/${svc.metadata.name}`;
      if (!pub.length) { ev(s, ref, "Warning", "SyncLoadBalancerFailed", "Error syncing load balancer: failed to ensure load balancer: could not find any suitable subnets for creating the ELB (public subnets need the tag kubernetes.io/role/elb = 1)"); continue; }
      const nlb = (OD.get(svc, "metadata.annotations") || {})["service.beta.kubernetes.io/aws-load-balancer-type"] === "nlb";
      const id = OD.hash(ref).slice(0, 8) + OD.hash(ref + "2").slice(0, 8) + OD.hash(ref + "3").slice(0, 8);
      s.aws.elbs = (s.aws.elbs || []).filter((l) => !(l.deleting && l.deleting <= OD.now(s)));
      s.aws.elbs.push({ name: `a${id}`.slice(0, 32), dns: `a${id}-${parseInt(OD.hash(id), 16) % 2000000000}.elb.${OD.REGION}.amazonaws.com`, type: nlb ? "network" : "classic", svc: `${svc.metadata.namespace}/${svc.metadata.name}`, owner: (svc._by || "").startsWith("helm:") ? `${svc.metadata.namespace}/${svc._by.slice(5)}` : null });
      ev(s, ref, "Normal", "EnsuredLoadBalancer", "Ensured load balancer");
    }
    s.aws.elbs = (s.aws.elbs || []).filter((l) => !(l.deleting && l.deleting <= OD.now(s)));
    // cert-manager: Certificates for annotated ingresses
    const cm = K(s).helm["cert-manager/cert-manager"] || Object.values(K(s).helm).find((r) => r.chart === "cert-manager");
    for (const ing of objs(s, "Ingress")) {
      const ann = OD.get(ing, "metadata.annotations") || {}, issuer = ann["cert-manager.io/cluster-issuer"];
      for (const t of OD.get(ing, "spec.tls") || []) {
        if (!issuer || !t.secretName) continue;
        const ns = ing.metadata.namespace;
        const cert = getObj(s, "Certificate", ns, t.secretName) || { apiVersion: "cert-manager.io/v1", kind: "Certificate", metadata: { name: t.secretName, namespace: ns, ownerReferences: [{ kind: "Ingress", name: ing.metadata.name }] }, spec: { secretName: t.secretName, dnsNames: t.hosts, issuerRef: { name: issuer, kind: "ClusterIssuer" } } };
        let status = { ready: false, msg: "" };
        if (!cm) status.msg = "cert-manager isn't installed, so nothing is issuing this certificate";
        else {
          const ci = getObj(s, "ClusterIssuer", "", issuer);
          if (!ci) status.msg = `Referenced "ClusterIssuer" not found: clusterissuer.cert-manager.io "${issuer}" not found`;
          else {
            const acme = OD.get(ci, "spec.acme") || {}; const solver = (acme.solvers || [])[0] || {};
            if (!acme.server) status.msg = "ClusterIssuer has no spec.acme.server";
            else if (!acme.email) status.msg = "Failed to register ACME account: an email address is required (spec.acme.email)";
            else if (solver.dns01 && solver.dns01.route53) {
              const sa = getObj(s, "ServiceAccount", cm.ns, "cert-manager");
              const host = (t.hosts || [])[0] || "";
              const zone = OD.zoneFor(s, host) || s.aws.route53[OD.ZONE];
              const r = OD.irsaCheck(s, cm.ns, "cert-manager", sa && (OD.get(sa, "metadata.annotations") || {})["eks.amazonaws.com/role-arn"], "cert-manager", zone.id);
              if (!r.ok) status.msg = `Waiting for DNS-01 challenge propagation: error getting route53 credentials: ${r.err}`;
              else {
                const look = OD.dnsLookup(s, `_acme-challenge.${host}`, "TXT", { challenge: true });
                if (look.nx) { status.msg = `The certificate request has failed to complete and will be retried: Failed to wait for order resource "${t.secretName}-1-${OD.hash(host).slice(0, 10)}" to become ready: order is in "errored" state: Failed to finalize Order: 400 urn:ietf:params:acme:error:dns :: DNS problem: NXDOMAIN looking up TXT for _acme-challenge.${host} - check that a DNS record exists for this domain`; status.nx = look; }
                else status.ready = true;
              }
            } else if (solver.http01) {
              const dnsOk = (t.hosts || []).every((h) => { const r = OD.resolveDNS(s, h); return r && !r.nx; });
              if (!dnsOk) status.msg = `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request 'http://${(t.hosts || [])[0]}/.well-known/acme-challenge/…': dial tcp: lookup ${(t.hosts || [])[0]}: no such host`;
              else status.ready = true;
            } else status.msg = "no configured challenge solvers can be used for this challenge";
            if (status.ready) status.staging = /staging/.test(acme.server);
          }
        }
        cert.status = status;
        if ((t.hosts || []).some((h) => !OD.zoneFor(s, h))) { cert.status = { ready: false, msg: `none of your Route 53 hosted zones (${Object.keys(s.aws.route53).join(", ")}) covers this host` }; }
        put(s, cert, "cert-manager");
        K(s).objects[key("Certificate", ns, t.secretName)].status = cert.status;
        if (cert.status.ready && !getObj(s, "Secret", ns, t.secretName)) put(s, { apiVersion: "v1", kind: "Secret", type: "kubernetes.io/tls", metadata: { name: t.secretName, namespace: ns }, data: { "tls.crt": "LS0t…", "tls.key": "LS0t…" }, _staging: cert.status.staging }, "cert-manager");
        if (cert.status.ready) { const sec = getObj(s, "Secret", ns, t.secretName); if (sec) sec._staging = cert.status.staging; }
      }
    }
    // ExternalDNS: A records for ingress hosts
    const xd = Object.values(K(s).helm).find((r) => r.chart === "external-dns");
    K(s).xdnsErr = null;
    if (xd) {
      const v = xd.values || {};
      const provider = OD.get(v, "provider.name") || (typeof v.provider === "string" ? v.provider : null);
      const filters = v.domainFilters || [];
      const sa = getObj(s, "ServiceAccount", xd.ns, "external-dns");
      const zone = s.aws.route53[(filters[0] && s.aws.route53[filters[0]]) ? filters[0] : OD.ZONE] || s.aws.route53[OD.ZONE];
      if (provider !== "aws") K(s).xdnsErr = `provider "${provider || "(not set)"}" isn't aws: set provider.name: aws`;
      else {
        const r = OD.irsaCheck(s, xd.ns, "external-dns", sa && (OD.get(sa, "metadata.annotations") || {})["eks.amazonaws.com/role-arn"], "external-dns", zone.id);
        if (!r.ok) K(s).xdnsErr = `failed to list hosted zones: ${r.err}`;
        else {
          const owner = OD.get(v, "txtOwnerId") || "default", want = {};
          for (const ing of objs(s, "Ingress")) { const addr = ingressAddr(s, ing); if (!addr) continue; for (const rule of OD.get(ing, "spec.rules") || []) { const h = rule.host; if (!h) continue; if (filters.length && !filters.some((f2) => h === f2 || h.endsWith("." + f2))) continue; const z = OD.zoneFor(s, h); if (!z || (filters.length === 0 && z !== zone)) continue; want[h] = { z, addr, ing: `${ing.metadata.namespace}/${ing.metadata.name}` }; } }
          for (const [h, w] of Object.entries(want)) { w.z.records[`${h}|A`] = { name: h, type: "A", alias: { name: w.addr, zone_id: "ZD4D7Y8KGAS4G", evaluate: true }, owner: "external-dns:" + owner }; w.z.records[`${h}|TXT`] = { name: h, type: "TXT", ttl: 300, values: [`"heritage=external-dns,external-dns/owner=${owner},external-dns/resource=ingress/${w.ing}"`], owner: "external-dns:" + owner }; }
          // policy: sync → also deletes records it owns that no Ingress wants any more
          if ((v.policy || "upsert-only") === "sync") for (const z of Object.values(s.aws.route53)) for (const [k, r] of Object.entries(z.records)) if (r.owner === "external-dns:" + owner && !want[r.name]) delete z.records[k];
        }
      }
    }
  }

  // ------------------------------------------------------------------ the after-every-command reconcile loop
  OD.after.push((s) => {
    if (!s.aws || !s.aws.eks) return;
    if (s.k8s.reconciling) return;
    s.k8s.reconciling = true;
    try {
      if ((K(s).crds || {}).argocd) for (const app of objs(s, "Application", "argocd")) argoSync(s, app, false);
      controllers(s);
      for (const d of objs(s, "Deployment")) depStatus(s, d);
    } finally { s.k8s.reconciling = false; }
  });

  // HTTPS to our public hostname, through Route 53 → load balancer → ingress-nginx → Service → pod
  OD.resolvers.push((s, url) => {
    if (!OD.zoneFor(s, url.hostname)) return null;
    const rec = OD.resolveDNS(s, url.hostname);
    const target = rec && rec.alias ? String(rec.alias.name).replace(/\.$/, "") : null;
    if (!target || !(s.aws.elbs || []).some((l) => l.dns === target)) return null;
    if ((s.aws.elbs || []).some((l) => l.dns === target && l.deleting)) return { error: 6, msg: `curl: (6) Could not resolve host: ${url.hostname}` };
    const ings = objs(s, "Ingress").filter((i) => (OD.get(i, "spec.rules") || []).some((r) => r.host === url.hostname) && ingressAddr(s, i) === target);
    const ing = ings[0];
    const https = url.protocol === "https:";
    if (!ing) return { status: 404, type: "text/html", body: "<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center><hr><center>nginx</center></body></html>", server: "nginx" };
    const tls = (OD.get(ing, "spec.tls") || []).find((t) => (t.hosts || []).includes(url.hostname));
    if (https) {
      const sec = tls && getObj(s, "Secret", ing.metadata.namespace, tls.secretName);
      if (!sec) return { error: 60, msg: `curl: (60) SSL certificate problem: self-signed certificate\nMore details here: https://curl.se/docs/sslcerts.html\n\n(nginx is serving its "Kubernetes Ingress Controller Fake Certificate" because the real one doesn't exist yet: kubectl describe certificate -n ${ing.metadata.namespace})`, tlsBad: true };
      if (sec._staging) return { error: 60, msg: "curl: (60) SSL certificate problem: unable to get local issuer certificate\n\n(The certificate came from Let's Encrypt STAGING, which browsers don't trust. Use https://acme-v02.api.letsencrypt.org/directory)", tlsBad: true };
    } else if (tls) return { status: 308, type: "text/html", body: "<html><head><title>308 Permanent Redirect</title></head><body><center><h1>308 Permanent Redirect</h1></center><hr><center>nginx</center></body></html>", server: "nginx" };
    const rule = (OD.get(ing, "spec.rules") || []).find((r) => r.host === url.hostname);
    const path = (OD.get(rule, "http.paths") || []).find((p) => url.pathname.startsWith(p.path || "/")) || (OD.get(rule, "http.paths") || [])[0];
    const be = OD.get(path, "backend.service") || {};
    const svc = getObj(s, "Service", ing.metadata.namespace, be.name);
    if (!svc) return { status: 503, type: "text/html", body: "<html><head><title>503 Service Temporarily Unavailable</title></head><body><center><h1>503 Service Temporarily Unavailable</h1></center><hr><center>nginx</center></body></html>", server: "nginx", why: `the Ingress points at a Service "${be.name}" that doesn't exist` };
    const portOk = (svc.spec.ports || []).some((p) => (be.port && (p.port === be.port.number || p.name === be.port.name)));
    const ep = endpoints(s, svc);
    const bad502 = { status: 502, type: "text/html", body: "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>", server: "nginx" };
    if (portOk && ep.ready.length && !ep.listening.length) { const p0 = ep.ready[0]; return { ...bad502, why: `nginx sends traffic to the pod on port ${ep.tpOf(p0)}, but memos is listening on ${p0.boot.port}${p0.boot.portRaw !== undefined && !/^\d+$/.test(String(p0.boot.portRaw).trim()) ? ` (MEMOS_PORT="${p0.boot.portRaw}" isn't a number)` : ""}: connection refused` }; }
    if (!portOk || !ep.ready.length) return { status: 503, type: "text/html", body: "<html><head><title>503 Service Temporarily Unavailable</title></head><body><center><h1>503 Service Temporarily Unavailable</h1></center><hr><center>nginx</center></body></html>", server: "nginx", why: !portOk ? "the Ingress uses a port the Service doesn't have" : "the Service has no ready pods behind it (kubectl get endpoints)" };
    const p = ep.listening[0];
    return { ...OD.memosResponse(s, { where: "eks", pod: p.name, frontend: p.boot ? p.boot.frontend : true }, url), server: "nginx" };
  });
  // kubectl port-forward → localhost
  OD.resolvers.push((s, url) => {
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return null;
    const pf = (K(s).forwards || []).find((f) => f.local === Number(url.port || 80));
    if (!pf) return null;
    if (pf.argo) return { status: 200, type: "text/html", body: "ArgoCD UI", argoUi: true };
    const svc = getObj(s, "Service", pf.ns, pf.svc); if (!svc) return { error: 52, msg: "curl: (52) Empty reply from server" };
    const ep = endpoints(s, svc); if (!ep.ready.length) return { error: 52, msg: `curl: (52) Empty reply from server\n(error: unable to forward port because pod is not running)` };
    if (!ep.listening.length) return { error: 52, msg: `curl: (52) Empty reply from server\n(E1201 portforward.go:424] an error occurred forwarding ${pf.local} -> ${ep.tpOf(ep.ready[0])}: connect: connection refused)` };
    const p = ep.listening[0];
    return OD.memosResponse(s, { where: "port-forward", pod: p.name, frontend: p.boot ? p.boot.frontend : true }, url);
  });

  // ------------------------------------------------------------------ kubectl
  function api(s) {
    if (!s.k8s.ctx) return 'E1129 10:12:03.512345   48213 memcache.go:265] "Unhandled Error" err="couldn\'t get current server API group list: Get \\"http://localhost:8080/api?timeout=32s\\": dial tcp [::1]:8080: connect: connection refused"\nThe connection to the server localhost:8080 was refused - did you specify the right host or port?\n\n💡 kubectl doesn\'t know about your cluster yet: aws eks update-kubeconfig --name <cluster> --region eu-west-2';
    if (!s.aws.eks || s.k8s.ctxBroken) return `Unable to connect to the server: dial tcp: lookup ${String(s.k8s.ctx).split("/").pop()}.gr7.eu-west-2.eks.amazonaws.com: no such host`;
    if (!s.aws.eks.adminAccess) return "error: You must be logged in to the server (Unauthorized)\n\n💡 Your IAM identity has no access entry on this cluster. Set enable_cluster_creator_admin_permissions = true on the EKS module (or add an access entry) and apply.";
    return null;
  }
  const podStatusText = (p) => (p.reason === "ImagePullBackOff" ? "ImagePullBackOff" : p.reason === "CrashLoopBackOff" ? "CrashLoopBackOff" : p.reason === "CreateContainerConfigError" ? "CreateContainerConfigError" : p.reason === "CreateContainerError" ? "CreateContainerError" : p.reason === "ContainerCreating" ? "ContainerCreating" : p.phase);
  function allPods(s, ns) { const out = []; for (const d of objs(s, "Deployment", ns)) out.push(...depStatus(s, d).pods); return out; }
  function findPod(s, ns, name) { return allPods(s, ns).find((p) => p.name === name) || (name && name.startsWith("deploy/") ? depStatus(s, getObj(s, "Deployment", ns, name.slice(7)) || { metadata: {} }).pods[0] : null); }
  OD.findPod = findPod;
  function dumpYaml(o) { const c = strip(o); if (o.status) c.status = o.status; return window.jsyaml.dump(c, { lineWidth: 200, noRefs: true }).trimEnd(); }

  C.kubectl = (s, a, ctx) => {
    const { flags, pos } = OD.parseArgs(a, ["n", "namespace", "o", "output", "f", "filename", "c", "container", "replicas", "l", "selector", "tail", "image", "type", "from-literal"]);
    const sub = pos[0];
    if (!sub || sub === "help" || flags.help) return ok("kubectl controls the Kubernetes cluster manager.\n\n  get        Display one or many resources (pods, deploy, svc, ingress, pvc, sc, nodes, app, cert…)\n  describe   Show details of a resource (read the Events at the bottom!)\n  logs       Print the logs for a container in a pod\n  apply      Apply a configuration to a resource by file name (-f)\n  delete     Delete resources\n  rollout    Manage the rollout of a resource (status, restart, undo, history)\n  scale      Set a new size for a deployment\n  port-forward  Forward a local port to a service or pod\n\nUse -n NAMESPACE (or -A for all namespaces).");
    if (sub === "version") return ok(`Client Version: v1.34.2\nKustomize Version: v5.7.1${s.aws.eks && s.k8s.ctx ? `\nServer Version: v${s.aws.eks.version}.2-eks-3abbec1` : ""}`);
    if (sub === "config") {
      if (pos[1] === "current-context") return s.k8s.ctx ? ok(s.k8s.ctx) : fail("error: current-context is not set");
      if (pos[1] === "get-contexts") return ok(OD.table([["CURRENT", "NAME", "CLUSTER", "AUTHINFO", "NAMESPACE"], ...(s.k8s.ctx ? [["*", s.k8s.ctx, s.k8s.ctx, s.k8s.ctx, ""]] : [])]));
      return fail("(simulator) kubectl config current-context | get-contexts");
    }
    const e = api(s); if (e) return fail(e);
    const ns = flags.n || flags.namespace || "default", allNs = flags.A || flags["all-namespaces"];
    const out = flags.o || flags.output;
    if (sub === "cluster-info") return ok(`Kubernetes control plane is running at ${s.aws.eks.endpoint}\nCoreDNS is running at ${s.aws.eks.endpoint}/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy`);
    if (sub === "get" || sub === "describe") {
      let what = pos[1], name = pos[2];
      if (!what) return fail(`You must specify the type of resource to ${sub}. Use "kubectl api-resources" for a complete list of supported resources.`);
      if (what.includes("/")) [what, name] = what.split("/");
      if (what === "all") { if (sub === "describe") return fail("error: describe all isn't supported"); return ok(["pod", "svc", "deploy"].map((k) => getTable(s, kindOf(k), allNs ? null : ns, null, allNs, out, true)).filter(Boolean).join("\n\n") || `No resources found in ${ns} namespace.`); }
      if (what === "endpoints" || what === "ep") { const svcs = objs(s, "Service", allNs ? null : ns).filter((x) => !name || x.metadata.name === name); if (name && !svcs.length) return fail(`Error from server (NotFound): endpoints "${name}" not found`); return ok(OD.table([["NAME", "ENDPOINTS", "AGE"], ...svcs.map((x) => { const e2 = endpoints(s, x); return [x.metadata.name, e2.ready.length ? e2.ready.map((p) => `${p.ip}:${e2.tpOf(p)}`).join(",") : "<none>", age(s, x)]; })])); }
      const kind = kindOf(what);
      if (!kind) return fail(`error: the server doesn't have a resource type "${what}"`);
      if (KINDS[kind].crd && !crdReady(s, KINDS[kind].crd)) return fail(`error: the server doesn't have a resource type "${what}"`);
      if (sub === "describe") return describe(s, kind, name, allNs ? null : ns);
      const t = getTable(s, kind, allNs || KINDS[kind].cluster ? null : ns, name, allNs, out);
      return t === null ? fail(`Error from server (NotFound): ${resName(kind).replace(/^(\w+)\b/, (m) => m + "s")} "${name}" not found`) : ok(t || (KINDS[kind].cluster ? "No resources found" : `No resources found in ${ns} namespace.`));
    }
    if (sub === "apply" || sub === "create" && (flags.f || flags.filename)) {
      const files = OD.list(flags.f || flags.filename); if (!files.length) return fail("error: must specify one of -f and -k");
      const res = []; let code = 0;
      for (const f of files) {
        const p = FS.norm(s, f);
        const list = FS.isDir(s, p) ? FS.walk(s, p).filter((x) => /\.(ya?ml|json)$/.test(x) && (flags.R || flags.recursive || FS.parent(x) === p)) : FS.isFile(s, p) ? [p] : null;
        if (!list) return fail(`error: the path "${f}" does not exist`);
        for (const file of list) {
          let docs; try { docs = OD.loadYaml(s.files[file]); } catch (er) { res.push(`error: error parsing ${f}: error converting YAML to JSON: yaml: line ${(er.mark && er.mark.line + 1) || "?"}: ${er.reason || er.message}`); code = 1; continue; }
          if (FS.isDir(s, p) && list.length > 1 && /Chart\.yaml|values\.yaml|templates\//.test(file)) { res.push(`error: error validating "${OD.rel(file)}": that's a Helm chart file. Use helm template / helm install (or ArgoCD) for charts.`); code = 1; continue; }
          for (const d of docs) {
            const v = validate(s, d, OD.rel(file)); if (v) { res.push(v); code = 1; continue; }
            const dns = KINDS[d.kind].cluster ? "" : d.metadata.namespace || (flags.n || flags.namespace) || "default";
            if (!KINDS[d.kind].cluster && !getObj(s, "Namespace", "", dns) && d.kind !== "Namespace") { res.push(`Error from server (NotFound): error when creating "${OD.rel(file)}": namespaces "${dns}" not found`); code = 1; continue; }
            d.metadata.namespace = KINDS[d.kind].cluster ? undefined : dns;
            const r = put(s, d, "kubectl");
            res.push(`${resName(d.kind)}/${d.metadata.name} ${r}`);
            if (d.kind === "Application") OD.note(s, "applied-app");
          }
        }
      }
      return { out: res.join("\n"), code };
    }
    if (sub === "create") {
      if (pos[1] === "namespace" || pos[1] === "ns") { if (!pos[2]) return fail("error: exactly one NAME is required, got 0"); if (getObj(s, "Namespace", "", pos[2])) return fail(`Error from server (AlreadyExists): namespaces "${pos[2]}" already exists`); put(s, { apiVersion: "v1", kind: "Namespace", metadata: { name: pos[2] } }); return ok(`namespace/${pos[2]} created`); }
      if (pos[1] === "secret" && pos[2] === "generic") { const data = {}; for (const l of OD.list(flags["from-literal"])) { const [k, ...v] = String(l).split("="); data[k] = v.join("="); } put(s, { apiVersion: "v1", kind: "Secret", metadata: { name: pos[3], namespace: ns }, type: "Opaque", stringData: data }); return ok(`secret/${pos[3]} created`); }
      return fail("(simulator) kubectl create namespace NAME | kubectl create secret generic NAME --from-literal=k=v | kubectl create -f FILE");
    }
    if (sub === "delete") {
      const res = [];
      if (flags.f || flags.filename) { for (const f of OD.list(flags.f || flags.filename)) { const p = FS.norm(s, f); const list = FS.isDir(s, p) ? FS.walk(s, p).filter((x) => /\.ya?ml$/.test(x)) : [p]; for (const file of list) { const c = FS.read(s, file); if (c === null) { if (!flags["ignore-not-found"]) return fail(`error: the path "${f}" does not exist`); continue; } for (const d of OD.loadYaml(c)) { if (!KINDS[d.kind]) continue; const k = key(d.kind, d.metadata.namespace || ns, d.metadata.name); if (K(s).objects[k]) { deleteObj(s, k); res.push(`${resName(d.kind)} "${d.metadata.name}" deleted`); } else if (!flags["ignore-not-found"]) res.push(`Error from server (NotFound): error when deleting "${f}": ${lc(d.kind)}s "${d.metadata.name}" not found`); } } } return ok(res.join("\n")); }
      let what = pos[1], name = pos[2]; if (what && what.includes("/")) [what, name] = what.split("/");
      const kind = kindOf(what || ""); if (!kind) return fail(`error: the server doesn't have a resource type "${what}"`);
      if (kind === "Pod") { const p = findPod(s, ns, name); if (!p) return fail(`Error from server (NotFound): pods "${name}" not found`); const R = K(s).rev[`${ns}/${p.deploy}`]; if (R) R.bump = (R.bump || 0) + 1; return ok(`pod "${name}" deleted\n(The Deployment notices a pod is missing and starts a replacement.)`); }
      const k = key(kind, ns, name); if (!K(s).objects[k]) return fail(`Error from server (NotFound): ${lc(kind)}s "${name}" not found`);
      deleteObj(s, k);
      return ok(`${resName(kind)} "${name}" deleted`);
    }
    if (sub === "logs") {
      let target = pos[1]; if (!target) return fail("error: expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'");
      let p;
      if (target.startsWith("deploy/") || target.startsWith("deployment/")) { const d = getObj(s, "Deployment", ns, target.split("/")[1]); if (!d) return fail(`error: error from server (NotFound): deployments.apps "${target.split("/")[1]}" not found in namespace "${ns}"`); p = depStatus(s, d).pods.slice(-1)[0]; }
      else p = findPod(s, ns, target.replace(/^pods?\//, ""));
      if (!p) return fail(`error: error from server (NotFound): pods "${target}" not found in namespace "${ns}"`);
      if (p.reason === "ImagePullBackOff" || p.phase === "Pending") return fail(`Error from server (BadRequest): container "${p.deploy}" in pod "${p.name}" is waiting to start: ${p.reason === "ImagePullBackOff" ? "trying and failing to pull image" : "ContainerCreating"}`);
      if (p.reason === "CreateContainerConfigError") return fail(`Error from server (BadRequest): container "${p.deploy}" in pod "${p.name}" is waiting to start: CreateContainerConfigError`);
      OD.note(s, "kubectl-logs");
      return ok(p.logs || "");
    }
    if (sub === "rollout") {
      const act = pos[1]; let target = pos[2] || ""; if (target.includes("/")) target = target.split("/")[1]; else target = pos[3] || target;
      const d = getObj(s, "Deployment", ns, target); if (!d) return fail(`Error from server (NotFound): deployments.apps "${target}" not found`);
      const ds = depStatus(s, d);
      if (act === "status") { if (ds.updated >= ds.want && ds.ready >= ds.want) return ok(`deployment "${target}" successfully rolled out`); return fail(`Waiting for deployment "${target}" rollout to finish: ${ds.updated} of ${ds.want} updated replicas are available...\nerror: timed out waiting for the condition\n\n💡 Look at the new pod: kubectl get pods -n ${ns} · kubectl describe pod <name> -n ${ns}`); }
      if (act === "restart") { d.spec.template.metadata = d.spec.template.metadata || {}; d.spec.template.metadata.annotations = { ...(d.spec.template.metadata.annotations || {}), "kubectl.kubernetes.io/restartedAt": `2026-11-29T10:${String(s.tick % 60).padStart(2, "0")}:00Z` }; return ok(`deployment.apps/${target} restarted`); }
      if (act === "history") { const R = K(s).rev[`${ns}/${target}`] || { history: [] }; return ok(`deployment.apps/${target}\nREVISION  CHANGE-CAUSE\n${R.history.map((h, i) => `${i + 1}         <none>`).join("\n")}`); }
      if (act === "undo") { const R = K(s).rev[`${ns}/${target}`]; if (!R || !R.prevTpl) return fail(`error: no rollout history found for deployment "${target}"`); d.spec.template = OD.clone(R.prevTpl); return ok(`deployment.apps/${target} rolled back`); }
      return fail("(simulator) kubectl rollout status|restart|history|undo deploy/NAME");
    }
    if (sub === "scale") { let target = pos[1] || ""; if (target.includes("/")) target = target.split("/")[1]; else target = pos[2] || target; const d = getObj(s, "Deployment", ns, target); if (!d) return fail(`Error from server (NotFound): deployments.apps "${target}" not found`); d.spec.replicas = Number(flags.replicas); d._gen++; return ok(`deployment.apps/${target} scaled`); }
    if (sub === "set" && pos[1] === "image") { let target = pos[2] || ""; if (target.includes("/")) target = target.split("/")[1]; const d = getObj(s, "Deployment", ns, target); if (!d) return fail(`Error from server (NotFound): deployments.apps "${target}" not found`); const [cn, img] = (pos[3] || "").split("="); const c = d.spec.template.spec.containers.find((x) => x.name === cn); if (!c) return fail(`error: unable to find container named "${cn}"`); c.image = img; d._gen++; return ok(`deployment.apps/${target} image updated`); }
    if (sub === "port-forward") {
      let target = pos[1] || ""; const [lp, rp] = String(pos[2] || "").split(":");
      if (!target.startsWith("svc/") && !target.startsWith("service/")) return fail("(simulator) use: kubectl port-forward svc/NAME LOCAL:REMOTE -n NAMESPACE");
      const svc = getObj(s, "Service", ns, target.split("/")[1]); if (!svc) return fail(`Error from server (NotFound): services "${target.split("/")[1]}" not found`);
      K(s).forwards = (K(s).forwards || []).filter((f) => f.local !== Number(lp));
      K(s).forwards.push({ local: Number(lp), svc: svc.metadata.name, ns, argo: !!svc._argo });
      return ok(`Forwarding from 127.0.0.1:${lp} -> ${rp || lp}\nForwarding from [::1]:${lp} -> ${rp || lp}\n\n(Simulator: this keeps running in the background. Open http://localhost:${lp} in the 🌐 Preview tab.)`);
    }
    if (sub === "exec") { const p = findPod(s, ns, pos[1]); if (!p) return fail(`Error from server (NotFound): pods "${pos[1]}" not found`); const cmd = ctx.words.slice(ctx.words.indexOf("--") + 1); if (!p.boot || !p.boot.ok) return fail(`error: unable to upgrade connection: container not found ("${p.deploy}")`); if (cmd[0] === "whoami") return ok(p.boot.user); if (cmd[0] === "id") return ok(`uid=${p.boot.uid} gid=${p.boot.uid} groups=${p.boot.uid}`); if (cmd[0] === "env" || cmd[0] === "printenv") return ok(Object.entries({ PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOSTNAME: p.name, ...(p.env || {}) }).map(([k, v]) => `${k}=${v}`).join("\n")); return fail("(simulator) kubectl exec POD -n NS -- whoami | id | env"); }
    if (sub === "top") return ok(OD.table([["NAME", "CPU(cores)", "MEMORY(bytes)"], ...allPods(s, allNs ? null : ns).filter((p) => p.ready).map((p) => [p.name, "3m", "142Mi"])]));
    if (sub === "edit") return fail("(The simulator can't open kubectl edit. Change the file in Git and let ArgoCD sync it, or use kubectl scale / set image / apply -f.)");
    if (sub === "api-resources") return ok(OD.table([["NAME", "SHORTNAMES", "APIVERSION", "NAMESPACED", "KIND"], ...Object.entries(KINDS).filter(([, v]) => !v.crd || crdReady(s, v.crd)).map(([k, v]) => [lc(k) + "s", v.short[0], v.api[0], String(!v.cluster), k])]));
    return fail(`error: unknown command "${sub}" for "kubectl"\n\nDid you mean this?\n\tget\n\tapply\n\tdescribe`);
  };
  function deleteObj(s, k) {
    const o = K(s).objects[k]; delete K(s).objects[k];
    if (o && o.kind === "PersistentVolumeClaim") { const id = `${o.metadata.namespace}/${o.metadata.name}`; s.aws.volumes = (s.aws.volumes || []).filter((v) => v.pvcKey !== id); delete s.stores["pvc:" + id]; }
    if (o && o.kind === "Namespace") { for (const kk of Object.keys(K(s).objects)) if (kk.split("/")[1] === o.metadata.name) deleteObj(s, kk); }
    if (o && o.kind === "Application" && (OD.get(o, "metadata.finalizers") || []).includes("resources-finalizer.argocd.argoproj.io")) { const st = K(s).apps[o.metadata.name]; for (const kk of (st && st.synced) || []) if (K(s).objects[kk]) deleteObj(s, kk); }
    if (o && o.kind === "Application") delete K(s).apps[o.metadata.name];
    if (o && o.kind === "Service") for (const l of s.aws.elbs || []) if (l.svc === `${o.metadata.namespace}/${o.metadata.name}`) l.deleting = OD.now(s) + 90;
  }
  OD.k8sDelete = deleteObj;

  function getTable(s, kind, ns, name, allNs, out, prefix) {
    const N = (o) => (allNs ? [o.metadata.namespace || ""] : []);
    const H = (cols) => (allNs ? ["NAMESPACE", ...cols] : cols);
    const pre = (n) => (prefix ? `${lc(kind)}/${n}` : n);
    let list;
    if (kind === "Pod") {
      const pods = allPods(s, ns).filter((p) => !name || p.name === name);
      if (name && !pods.length) return null;
      if (out === "name") return pods.map((p) => `pod/${p.name}`).join("\n");
      if (out === "yaml" || out === "json") return pods.map((p) => window.jsyaml.dump({ apiVersion: "v1", kind: "Pod", metadata: { name: p.name, namespace: p.ns, labels: p.labels }, spec: { nodeName: p.node }, status: { phase: p.phase, reason: p.reason || undefined, podIP: p.ip } })).join("---\n");
      return pods.length ? OD.table([H(["NAME", "READY", "STATUS", "RESTARTS", "AGE", ...(out === "wide" ? ["IP", "NODE"] : [])]), ...pods.map((p) => [...(allNs ? [p.ns] : []), pre(p.name), `${p.ready ? 1 : 0}/1`, podStatusText(p), p.restarts ? `${p.restarts} (${p.restarts * 7}s ago)` : "0", "2m", ...(out === "wide" ? [p.ip, p.node || "<none>"] : [])])]) : "";
    }
    if (kind === "Node") { OD.note(s, "kubectl-nodes"); const nodes = nodeList(s).filter((n) => !name || n.name === name); if (name && !nodes.length) return null; return OD.table([["NAME", "STATUS", "ROLES", "AGE", "VERSION", ...(out === "wide" ? ["INSTANCE-TYPE"] : [])], ...nodes.map((n) => [n.name, "Ready", "<none>", "12m", n.version, ...(out === "wide" ? [n.instance] : [])])]); }
    if (kind === "Event") { const evs = K(s).events.filter((x) => true).slice(-25); return OD.table([["LAST SEEN", "TYPE", "REASON", "OBJECT", "MESSAGE"], ...evs.map((x) => [`${Math.max(1, (s.tick || 0) - x.t)}s`, x.type, x.reason, x.obj, x.msg.split("\n")[0]])]); }
    list = objs(s, kind, ns).filter((o) => (!name || o.metadata.name === name) && !(o._system && kind === "Deployment" && !allNs && ns === "default"));
    if (name && !list.length) return null;
    if (out === "yaml") return list.map(dumpYaml).join("\n---\n");
    if (out === "json") return JSON.stringify(list.length === 1 ? strip(list[0]) : { items: list.map(strip) }, null, 2);
    if (out && String(out).startsWith("jsonpath")) { const m = /\{\.([^}]+)\}/.exec(out); if (!m || !list[0]) return ""; return String(OD.get(list[0], m[1]) ?? ""); }
    if (!list.length) return "";
    const rows = {
      Deployment: () => [H(["NAME", "READY", "UP-TO-DATE", "AVAILABLE", "AGE"]), ...list.map((d) => { const ds = depStatus(s, d); return [...N(d), pre(d.metadata.name), `${Math.min(ds.ready, ds.want)}/${ds.want}`, ds.updated, Math.min(ds.ready, ds.want), age(s, d)]; })],
      Service: () => [H(["NAME", "TYPE", "CLUSTER-IP", "EXTERNAL-IP", "PORT(S)", "AGE"]), ...list.map((x) => { const lb = OD.get(x, "spec.type") === "LoadBalancer" ? lbFor(s, x) : null; return [...N(x), pre(x.metadata.name), OD.get(x, "spec.type") || "ClusterIP", OD.clusterIP(x), OD.get(x, "spec.type") === "LoadBalancer" ? (lb ? lb.dns : "<pending>") : "<none>", (x.spec.ports || []).map((p) => `${p.port}${OD.get(x, "spec.type") === "LoadBalancer" ? ":3" + String(p.port).padStart(4, "1") : ""}/TCP`).join(","), age(s, x)]; })],
      Ingress: () => [H(["NAME", "CLASS", "HOSTS", "ADDRESS", "PORTS", "AGE"]), ...list.map((x) => [...N(x), x.metadata.name, OD.get(x, "spec.ingressClassName") || "<none>", (OD.get(x, "spec.rules") || []).map((r) => r.host || "*").join(","), ingressAddr(s, x) || "", (OD.get(x, "spec.tls") || []).length ? "80, 443" : "80", age(s, x)])],
      PersistentVolumeClaim: () => [H(["NAME", "STATUS", "VOLUME", "CAPACITY", "ACCESS MODES", "STORAGECLASS", "AGE"]), ...list.map((x) => { const st = pvcStatus(s, x); return [...N(x), x.metadata.name, st.phase, st.vol ? st.vol.pv : "", st.vol ? st.vol.size : "", st.phase === "Bound" ? (OD.get(x, "spec.accessModes") || []).map((m) => ({ ReadWriteOnce: "RWO", ReadWriteMany: "RWX", ReadOnlyMany: "ROX", ReadWriteOncePod: "RWOP" }[m] || m)).join(",") : "", OD.get(x, "spec.storageClassName") || st.sc || "<unset>", age(s, x)]; })],
      StorageClass: () => [["NAME", "PROVISIONER", "RECLAIMPOLICY", "VOLUMEBINDINGMODE", "AGE"], ...list.map((x) => [`${x.metadata.name}${(OD.get(x, "metadata.annotations") || {})["storageclass.kubernetes.io/is-default-class"] === "true" ? " (default)" : ""}`, x.provisioner, x.reclaimPolicy || "Delete", x.volumeBindingMode || "Immediate", age(s, x)])],
      Application: () => [H(["NAME", "SYNC STATUS", "HEALTH STATUS"]), ...list.map((x) => { const a2 = OD.argoApp(s, x.metadata.name); return [...N(x), x.metadata.name, a2.sync, a2.health]; })],
      Certificate: () => [H(["NAME", "READY", "SECRET", "AGE"]), ...list.map((x) => [...N(x), x.metadata.name, x.status && x.status.ready ? "True" : "False", x.spec.secretName, age(s, x)])],
      ClusterIssuer: () => [["NAME", "READY", "AGE"], ...list.map((x) => [x.metadata.name, OD.get(x, "spec.acme.email") ? "True" : "False", age(s, x)])],
      Namespace: () => [["NAME", "STATUS", "AGE"], ...list.map((x) => [x.metadata.name, "Active", age(s, x)])],
      IngressClass: () => [["NAME", "CONTROLLER", "PARAMETERS", "AGE"], ...list.map((x) => [x.metadata.name, OD.get(x, "spec.controller"), "<none>", age(s, x)])],
      Secret: () => [H(["NAME", "TYPE", "DATA", "AGE"]), ...list.map((x) => [...N(x), x.metadata.name, x.type || "Opaque", Object.keys(x.data || x.stringData || {}).length, age(s, x)])],
      PersistentVolume: () => [["NAME", "CAPACITY", "ACCESS MODES", "RECLAIM POLICY", "STATUS", "CLAIM", "STORAGECLASS"], ...(s.aws.volumes || []).map((v) => [v.pv, v.size, "RWO", "Delete", "Bound", v.pvcKey, v.sc])],
    };
    if (kind === "PersistentVolume") return (s.aws.volumes || []).length ? OD.table(rows.PersistentVolume()) : "";
    const f = rows[kind] || (() => [H(["NAME", "AGE"]), ...list.map((x) => [...N(x), pre(x.metadata.name), age(s, x)])]);
    return OD.table(f());
  }

  function describe(s, kind, name, ns) {
    const E = (ref) => { const evs = K(s).events.filter((x) => x.obj === ref); return `Events:\n${evs.length ? OD.table([["  Type", "Reason", "Age", "From", "Message"], ["  ----", "------", "----", "----", "-------"], ...evs.map((x) => [`  ${x.type}`, x.reason, `${Math.max(1, (s.tick || 0) - x.t)}s${x.n > 1 ? ` (x${x.n})` : ""}`, x.reason.includes("Scheduling") ? "default-scheduler" : "kubelet", x.msg])]) : "  <none>"}`; };
    if (kind === "Pod") {
      const p = findPod(s, ns, name) || (!name ? allPods(s, ns)[0] : null); if (!p) return fail(`Error from server (NotFound): pods "${name}" not found`);
      const d = getObj(s, "Deployment", p.ns, p.deploy); const c = OD.get(d, "spec.template.spec.containers.0") || {};
      OD.note(s, "describe-pod");
      const evs = p.events.map((e) => [`  ${e[0]}`, e[1], "1m", e[1] === "Scheduled" || e[1] === "FailedScheduling" ? "default-scheduler" : e[1] === "FailedAttachVolume" ? "attachdetach-controller" : "kubelet", e[2]]);
      const state = p.reason === "CrashLoopBackOff" ? `    State:          Waiting\n      Reason:       CrashLoopBackOff\n    Last State:     Terminated\n      Reason:       ${p.oom ? "OOMKilled" : "Error"}\n      Exit Code:    ${p.oom ? 137 : 1}` : p.phase === "Running" ? "    State:          Running" : `    State:          Waiting\n      Reason:       ${podStatusText(p)}`;
      return ok(`Name:             ${p.name}\nNamespace:        ${p.ns}\nNode:             ${p.node || "<none>"}\nLabels:           ${Object.entries(p.labels).map(([k, v]) => `${k}=${v}`).join("\n                  ")}\nStatus:           ${p.phase}\nIP:               ${p.ip}\nControlled By:    ReplicaSet/${p.deploy}-${p.hash.slice(0, 9)}\nContainers:\n  ${c.name}:\n    Image:          ${c.image}\n    Port:           ${((c.ports || [])[0] || {}).containerPort || "<none>"}/TCP\n${state}\n    Ready:          ${p.ready ? "True" : "False"}\n    Restart Count:  ${p.restarts}\n    Limits:         ${JSON.stringify(OD.get(c, "resources.limits") || {}).replace(/"/g, "")}\n    Readiness:      ${c.readinessProbe ? `http-get ${OD.get(c, "readinessProbe.httpGet.path") || "/"} :${OD.get(c, "readinessProbe.httpGet.port")}` : "<none>"}\n    Mounts:\n${(c.volumeMounts || []).map((m) => `      ${m.mountPath} from ${m.name}`).join("\n") || "      <none>"}\nVolumes:\n${(OD.get(d, "spec.template.spec.volumes") || []).map((v) => `  ${v.name}:\n    Type:       ${v.persistentVolumeClaim ? "PersistentVolumeClaim\n    ClaimName:  " + v.persistentVolumeClaim.claimName : v.emptyDir ? "EmptyDir" : "Other"}`).join("\n") || "  <none>"}\nEvents:\n${evs.length ? OD.table([["  Type", "Reason", "Age", "From", "Message"], ["  ----", "------", "----", "----", "-------"], ...evs]) : "  <none>"}`);
    }
    const o = name ? objs(s, kind, ns).find((x) => x.metadata.name === name) : objs(s, kind, ns)[0];
    if (!o) return fail(`Error from server (NotFound): ${lc(kind)}s "${name}" not found`);
    const head = `Name:         ${o.metadata.name}\n${KINDS[kind].cluster ? "" : `Namespace:    ${o.metadata.namespace}\n`}Labels:       ${Object.entries(OD.get(o, "metadata.labels") || {}).map(([k, v]) => `${k}=${v}`).join(",") || "<none>"}\nAnnotations:  ${Object.entries(OD.get(o, "metadata.annotations") || {}).map(([k, v]) => `${k}: ${v}`).join("\n              ") || "<none>"}\n`;
    if (kind === "PersistentVolumeClaim") { const st = pvcStatus(s, o); OD.note(s, "describe-pvc"); const evs = st.phase === "Bound" ? "  <none>" : OD.table([["  Type", "Reason", "Age", "From", "Message"], ["  ----", "------", "----", "----", "-------"], [`  ${st.reason === "WaitForFirstConsumer" ? "Normal" : "Warning"}`, st.reason, "12s (x8)", st.reason === "FailedBinding" ? "persistentvolume-controller" : "persistentvolume-controller", st.msg]]); return ok(`${head}StorageClass:  ${OD.get(o, "spec.storageClassName") || st.sc || ""}\nStatus:        ${st.phase}\nVolume:        ${st.vol ? st.vol.pv : ""}\nCapacity:      ${st.vol ? st.vol.size : ""}\nAccess Modes:  ${(OD.get(o, "spec.accessModes") || []).join(",")}\nUsed By:       ${allPods(s, o.metadata.namespace).filter((p) => (OD.get(getObj(s, "Deployment", p.ns, p.deploy), "spec.template.spec.volumes") || []).some((v) => OD.get(v, "persistentVolumeClaim.claimName") === o.metadata.name)).map((p) => p.name).join(", ") || "<none>"}\nEvents:\n${evs}`); }
    if (kind === "Deployment") { const ds = depStatus(s, o); const c = OD.get(o, "spec.template.spec.containers.0") || {}; return ok(`${head}Replicas:           ${ds.want} desired | ${ds.updated} updated | ${ds.pods.length} total | ${Math.min(ds.ready, ds.want)} available | ${Math.max(0, ds.want - ds.ready)} unavailable\nStrategyType:       ${ds.strategy}\nPod Template:\n  Containers:\n   ${c.name}:\n    Image:      ${c.image}\n    Port:       ${((c.ports || [])[0] || {}).containerPort || "<none>"}/TCP\n    Environment:\n${(c.env || []).map((e2) => `      ${e2.name}:  ${e2.value ?? "<from ref>"}`).join("\n") || "      <none>"}\nConditions:\n  Type           Status  Reason\n  ----           ------  ------\n  Available      ${ds.ready >= ds.want ? "True    MinimumReplicasAvailable" : "False   MinimumReplicasUnavailable"}\n  Progressing    ${ds.degraded ? "False   ProgressDeadlineExceeded" : "True    NewReplicaSetAvailable"}\nEvents:          <none>`); }
    if (kind === "Ingress") { const addr = ingressAddr(s, o); return ok(`${head}Ingress Class:    ${OD.get(o, "spec.ingressClassName") || "<none>"}\nAddress:          ${addr || ""}\nTLS:\n${(OD.get(o, "spec.tls") || []).map((t) => `  ${t.secretName} terminates ${(t.hosts || []).join(",")}`).join("\n") || "  <none>"}\nRules:\n  Host                 Path  Backends\n  ----                 ----  --------\n${(OD.get(o, "spec.rules") || []).map((r) => (OD.get(r, "http.paths") || []).map((p) => `  ${(r.host || "*").padEnd(20)} ${p.path || "/"}     ${OD.get(p, "backend.service.name")}:${OD.get(p, "backend.service.port.number") || OD.get(p, "backend.service.port.name")} (${(() => { const sv = getObj(s, "Service", o.metadata.namespace, OD.get(p, "backend.service.name")); if (!sv) return "<error: service not found>"; const e2 = endpoints(s, sv); return e2.ready.length ? e2.ready.map((x) => `${x.ip}:${x.boot ? x.boot.port : 80}`).join(",") : "<none>"; })()})`).join("\n")).join("\n")}\n${!addr ? `Events:\n  Warning  NoAddress  ${!getObj(s, "IngressClass", "", OD.get(o, "spec.ingressClassName") || "") ? `ingress class "${OD.get(o, "spec.ingressClassName") || "(none)"}" not found: no ingress controller will pick this up` : "waiting for the ingress controller's load balancer"}` : "Events:  <none>"}`); }
    if (kind === "Certificate") return ok(`${head}Spec:\n  Dns Names:   ${(o.spec.dnsNames || []).join(", ")}\n  Issuer Ref:  ${o.spec.issuerRef.kind}/${o.spec.issuerRef.name}\n  Secret Name: ${o.spec.secretName}\nStatus:\n  Conditions:\n    Type:    Ready\n    Status:  ${o.status && o.status.ready ? "True" : "False"}\n    Message: ${o.status && o.status.ready ? "Certificate is up to date and has not expired" : (o.status && o.status.msg) || "Issuing certificate as Secret does not exist"}`);
    if (kind === "Service") { const e2 = endpoints(s, o); const lb = lbFor(s, o); return ok(`${head}Selector:          ${Object.entries(OD.get(o, "spec.selector") || {}).map(([k, v]) => `${k}=${v}`).join(",") || "<none>"}\nType:              ${OD.get(o, "spec.type") || "ClusterIP"}\nPort:              ${(o.spec.ports || []).map((p) => `${p.name || "<unset>"}  ${p.port}/TCP`).join("\n                   ")}\nTargetPort:        ${(o.spec.ports || []).map((p) => `${p.targetPort ?? p.port}/TCP`).join(", ")}\n${lb ? `LoadBalancer Ingress:  ${lb.dns}\n` : ""}Endpoints:         ${e2.ready.map((p) => `${p.ip}:${p.boot ? p.boot.port : 80}`).join(",") || "<none>"}\n${E(`service/${o.metadata.namespace}/${o.metadata.name}`)}`); }
    if (kind === "Application") { const a2 = OD.argoApp(s, o.metadata.name); return ok(`${head}Spec:\n  Source:\n    Repo URL:         ${OD.get(o, "spec.source.repoURL")}\n    Target Revision:  ${OD.get(o, "spec.source.targetRevision")}\n    Path:             ${OD.get(o, "spec.source.path")}\n  Destination:\n    Namespace:        ${OD.get(o, "spec.destination.namespace")}\nStatus:\n  Sync:    ${a2.sync}\n  Health:  ${a2.health}\n${a2.cond ? `  Conditions:\n    Type:     ComparisonError\n    Message:  ${a2.cond}\n` : ""}${a2.op ? `  Operation State:\n    Phase:    ${a2.op.phase}\n    Message:  ${a2.op.msg}` : ""}`); }
    return ok(head + "\n" + dumpYaml(o));
  }

  // ------------------------------------------------------------------ helm CLI
  C.helm = (s, a) => {
    if (s.host === "runner" && s.tools && !s.tools.helm) return fail("helm: command not found\n(add uses: azure/setup-helm@v4 before this step)", 127);
    const { flags, pos } = OD.parseArgs(a, ["n", "namespace", "f", "values", "set", "version", "o", "output"]);
    const sub = pos[0];
    const chartDir = (p) => FS.norm(s, p || ".");
    const load = (p) => { const dir = chartDir(p); if (!FS.isDir(s, dir)) return { err: `Error: path "${p}" not found` }; const files = {}; for (const f of FS.walk(s, dir)) files[f.slice(dir.length + 1)] = s.files[f]; return { files, dir }; };
    const extraValues = () => { const out = []; for (const f of OD.list(flags.f || flags.values)) { const c = FS.read(s, FS.norm(s, f)); if (c === null) return { err: `Error: open ${f}: no such file or directory` }; try { out.push(window.jsyaml.load(c) || {}); } catch (e) { return { err: `Error: failed to parse ${f}: error converting YAML to JSON: ${e.reason || e.message}` }; } } return { out }; };
    const sets = () => { const o = {}; for (const x of OD.list(flags.set)) for (const kv of String(x).split(",")) { const [k, ...v] = kv.split("="); o[k] = v.join("="); } return o; };
    if (!sub || sub === "help") return ok("Usage: helm [command]\n\n  create     create a new chart with the given name\n  lint       examine a chart for possible issues\n  template   locally render templates\n  install    install a chart\n  upgrade    upgrade a release (--install to create it)\n  list       list releases (-A for all namespaces)\n  uninstall  uninstall a release\n  repo       add, list, update chart repositories");
    if (sub === "version") return ok('version.BuildInfo{Version:"v3.19.0", GitCommit:"3d8990f0836691f0229297773f3524598f46bda6", GoVersion:"go1.24.7"}');
    if (sub === "repo") return ok(pos[1] === "add" ? `"${pos[2]}" has been added to your repositories` : pos[1] === "update" ? "Hang tight while we grab the latest from your chart repositories...\nUpdate Complete. ⎈Happy Helming!⎈" : "NAME\tURL");
    if (sub === "create") {
      const name = pos[1]; if (!name) return fail("Error: \"helm create\" requires 1 argument\n\nUsage:  helm create NAME [flags]");
      const dir = chartDir(name); if (FS.exists(s, dir) && FS.list(s, dir).length) return fail(`Error: file '${name}' already exists`);
      const n = FS.base(dir);
      FS.write(s, `${dir}/Chart.yaml`, `apiVersion: v2\nname: ${n}\ndescription: A Helm chart for Kubernetes\ntype: application\nversion: 0.1.0\nappVersion: "1.16.0"\n`);
      FS.write(s, `${dir}/values.yaml`, `# Default values for ${n}.\nreplicaCount: 1\n\nimage:\n  repository: nginx\n  tag: ""\n  pullPolicy: IfNotPresent\n\nservice:\n  type: ClusterIP\n  port: 80\n\nresources: {}\n`);
      FS.write(s, `${dir}/templates/_helpers.tpl`, `{{- define "${n}.fullname" -}}\n{{- .Release.Name | trunc 63 | trimSuffix "-" }}\n{{- end }}\n\n{{- define "${n}.labels" -}}\napp.kubernetes.io/name: {{ .Chart.Name }}\napp.kubernetes.io/instance: {{ .Release.Name }}\n{{- end }}\n\n{{- define "${n}.selectorLabels" -}}\napp.kubernetes.io/name: {{ .Chart.Name }}\napp.kubernetes.io/instance: {{ .Release.Name }}\n{{- end }}\n`);
      FS.write(s, `${dir}/templates/deployment.yaml`, `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ include "${n}.fullname" . }}\n  labels:\n    {{- include "${n}.labels" . | nindent 4 }}\nspec:\n  replicas: {{ .Values.replicaCount }}\n  selector:\n    matchLabels:\n      {{- include "${n}.selectorLabels" . | nindent 6 }}\n  template:\n    metadata:\n      labels:\n        {{- include "${n}.selectorLabels" . | nindent 8 }}\n    spec:\n      containers:\n        - name: {{ .Chart.Name }}\n          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"\n          imagePullPolicy: {{ .Values.image.pullPolicy }}\n          ports:\n            - name: http\n              containerPort: 80\n          resources:\n            {{- toYaml .Values.resources | nindent 12 }}\n`);
      FS.write(s, `${dir}/templates/service.yaml`, `apiVersion: v1\nkind: Service\nmetadata:\n  name: {{ include "${n}.fullname" . }}\n  labels:\n    {{- include "${n}.labels" . | nindent 4 }}\nspec:\n  type: {{ .Values.service.type }}\n  ports:\n    - port: {{ .Values.service.port }}\n      targetPort: http\n      name: http\n  selector:\n    {{- include "${n}.selectorLabels" . | nindent 4 }}\n`);
      return ok(`Creating ${name}\n(Simulator: a trimmed-down version of the real scaffold, with only the files you need.)`);
    }
    if (sub === "lint" || sub === "template" || sub === "install" || sub === "upgrade") {
      const isT = sub === "template", isLint = sub === "lint";
      let rel, chartP;
      if (isLint) chartP = pos[1] || "."; else if (pos.length >= 3) { rel = pos[1]; chartP = pos[2]; } else { chartP = pos[1]; rel = isT ? "release-name" : null; }
      if (!chartP) return fail(`Error: "helm ${sub}" requires ${isT ? "at least 1 argument" : "2 arguments"}`);
      if (!rel && !isLint) return fail(`Error: "helm ${sub}" requires 2 arguments\n\nUsage:  helm ${sub} [NAME] [CHART] [flags]`);
      if (!chartP.startsWith(".") && !chartP.startsWith("/") && !FS.isDir(s, chartDir(chartP)) && /\//.test(chartP)) { if (isT || isLint) return fail("Error: (simulator) only local chart folders can be templated"); const [, chart] = chartP.split("/"); if (!CHARTS[chart]) return fail(`Error: INSTALLATION FAILED: chart "${chart}" not found`); if (api(s)) return fail("Error: INSTALLATION FAILED: Kubernetes cluster unreachable"); const ns2 = flags.n || flags.namespace || "default"; const r = helmApply(s, { name: rel, chart, repo: CHARTS[chart].repos[0], ns: ns2, createNs: !!flags["create-namespace"], attrs: {}, values: {}, by: "helm" }); return r.err ? fail("Error: INSTALLATION FAILED: " + r.err) : ok(`NAME: ${rel}\nNAMESPACE: ${ns2}\nSTATUS: deployed\nREVISION: 1`); }
      const L = load(chartP); if (L.err) return fail(L.err);
      const ev2 = extraValues(); if (ev2.err) return fail(ev2.err);
      const ns2 = flags.n || flags.namespace || "default";
      const r = OD.helmRender(L.files, { release: rel || "release-name", namespace: ns2, valueFiles: ev2.out, set: sets() });
      if (isLint) {
        OD.note(s, "helm-lint");
        if (r.err) return fail(`==> Linting ${chartP}\n[ERROR] ${r.file ? "templates/: " : "Chart.yaml: "}${r.err.replace(/^Error: /, "")}\n\nError: 1 chart(s) linted, 1 chart(s) failed`);
        const warns = []; for (const [i, d] of r.docs.entries()) { const v = validate({ ...s, k8s: { ...s.k8s, crds: { "cert-manager": true, argocd: true } } }, d, r.sources[i]); if (v) warns.push(`[ERROR] ${r.sources[i]}: ${v.split("\n")[0].replace(/^error: |^Error from server \(BadRequest\): /, "")}`); }
        return warns.length ? fail(`==> Linting ${chartP}\n${warns.join("\n")}\n\nError: 1 chart(s) linted, 1 chart(s) failed`) : ok(`==> Linting ${chartP}\n[INFO] Chart.yaml: icon is recommended\n\n1 chart(s) linted, 0 chart(s) failed`);
      }
      if (r.err) return fail(r.err + (r.rendered ? `\n\n💡 Render it with --debug to see the broken YAML:\n${r.rendered.split("\n").map((l, i) => `${String(i + 1).padStart(3)} ${l}`).join("\n")}` : ""));
      if (isT) { OD.note(s, "helm-template"); return ok(Object.entries(r.texts).map(([f, t]) => `---\n# Source: ${r.chart.name}/${f}\n${t.trim()}`).join("\n")); }
      const e = api(s); if (e) return fail("Error: INSTALLATION FAILED: Kubernetes cluster unreachable: " + e.split("\n")[0]);
      if (!getObj(s, "Namespace", "", ns2)) { if (!flags["create-namespace"]) return fail(`Error: INSTALLATION FAILED: create: failed to create: namespaces "${ns2}" not found`); put(s, { apiVersion: "v1", kind: "Namespace", metadata: { name: ns2 } }); }
      for (const [i, d] of r.docs.entries()) { const v = validate(s, d, r.sources[i]); if (v) return fail(`Error: INSTALLATION FAILED: ${v}`); }
      for (const d of r.docs) { if (!KINDS[d.kind].cluster) d.metadata.namespace = d.metadata.namespace || ns2; put(s, d, "helm:" + rel); }
      K(s).helm[`${ns2}/${rel}`] = { name: rel, ns: ns2, chart: r.chart.name, local: true, by: "helm", values: r.values, rev: ((K(s).helm[`${ns2}/${rel}`] || {}).rev || 0) + 1 };
      return ok(`Release "${rel}" has been ${sub === "upgrade" ? "upgraded" : "installed"}. Happy Helming!\nNAME: ${rel}\nNAMESPACE: ${ns2}\nSTATUS: deployed\nREVISION: ${K(s).helm[`${ns2}/${rel}`].rev}\n\n💡 Heads up: the team deploys with ArgoCD, not by hand. A manual helm install isn't tracked in Git.`);
    }
    if (sub === "list" || sub === "ls") { const e = api(s); if (e) return fail("Error: Kubernetes cluster unreachable: " + e.split("\n")[0]); const ns2 = flags.n || flags.namespace || "default"; const rs = Object.values(K(s).helm).filter((r) => flags.A || flags["all-namespaces"] || r.ns === ns2); return ok(OD.table([["NAME", "NAMESPACE", "REVISION", "STATUS", "CHART", "APP VERSION"], ...rs.map((r) => [r.name, r.ns, r.rev || 1, "deployed", `${r.chart}-${{ "ingress-nginx": "4.13.3", "nginx-ingress": "2.3.1", "cert-manager": "v1.19.1", "external-dns": "1.19.0", "argo-cd": "9.1.0", "aws-ebs-csi-driver": "2.51.0" }[r.chart] || "0.1.0"}`, { "ingress-nginx": "1.13.3", "nginx-ingress": "5.2.1", "cert-manager": "v1.19.1", "external-dns": "0.19.0", "argo-cd": "v3.2.0" }[r.chart] || ""])])); }
    if (sub === "uninstall" || sub === "delete") { const ns2 = flags.n || flags.namespace || "default"; const id = `${ns2}/${pos[1]}`; const rel = K(s).helm[id]; if (!rel) return fail(`Error: uninstall: Release not loaded: ${pos[1]}: release: not found`); if (rel.by === "terraform") return fail(`(This release is managed by Terraform. Remove or -target destroy the helm_release instead, or Terraform will just put it back.)`); OD.helmUninstall(s, { name: pos[1], namespace: ns2 }); return ok(`release "${pos[1]}" uninstalled`); }
    return fail(`Error: unknown command "${sub}" for "helm"`);
  };

  // ------------------------------------------------------------------ argocd CLI
  C.argocd = (s, a) => {
    const { flags, pos } = OD.parseArgs(a, ["username", "password", "o", "output"]);
    const [sub, act, name] = pos;
    if (!sub || sub === "help") return ok("argocd controls an Argo CD server\n\n  argocd login --core            use your kubeconfig (no UI login needed)\n  argocd app list                list applications\n  argocd app get NAME            show sync + health status and resources\n  argocd app sync NAME           sync now (pull from Git and apply)\n  argocd app diff NAME           what would change\n  argocd app history NAME        past syncs");
    if (sub === "version") return ok("argocd: v3.2.0+66b2f30\n  BuildDate: 2025-11-04T15:22:00Z");
    if (sub === "login") {
      if (!(K(s).crds || {}).argocd) return fail("FATA[0000] dial tcp: lookup argocd-server: no such host (ArgoCD isn't installed on the cluster yet)");
      if (flags.core) { s.k8s.argoLogin = "core"; return ok("Context 'kubernetes' updated"); }
      const host = act || ""; const pf = (K(s).forwards || []).find((f) => f.argo && host.includes(String(f.local)));
      if (!pf) return fail(`FATA[0000] dial tcp ${host || "?"}: connect: connection refused\n\n💡 Port-forward first: kubectl port-forward svc/argocd-server -n argocd 8080:443\n   (or skip the UI: argocd login --core)`);
      if (flags.password !== "Xq7-launchdesk-9Kp") return fail("FATA[0000] rpc error: code = Unauthenticated desc = Invalid username or password\n\n💡 kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath=\"{.data.password}\" | base64 -d");
      s.k8s.argoLogin = host; return ok(`'admin:login' logged in successfully\nContext '${host}' updated`);
    }
    if (sub !== "app") return fail(`(simulator) argocd login | app list|get|sync|diff|history`);
    if (!s.k8s.argoLogin) return fail("FATA[0000] Argo CD server address unspecified\n\n💡 argocd login --core   (uses your kubeconfig)");
    const e = api(s); if (e) return fail(e);
    if (!(K(s).crds || {}).argocd) return fail("FATA[0000] the server could not find the requested resource (ArgoCD isn't installed)");
    if (act === "list") return ok(OD.table([["NAME", "CLUSTER", "NAMESPACE", "PROJECT", "STATUS", "HEALTH", "SYNCPOLICY", "CONDITIONS", "REPO", "PATH", "TARGET"], ...objs(s, "Application", "argocd").map((x) => { const a2 = OD.argoApp(s, x.metadata.name); return [`argocd/${x.metadata.name}`, "https://kubernetes.default.svc", OD.get(x, "spec.destination.namespace") || "", OD.get(x, "spec.project") || "default", a2.sync, a2.health, OD.get(x, "spec.syncPolicy.automated") ? "Auto-Prune" : "Manual", a2.cond ? "ComparisonError" : "<none>", OD.get(x, "spec.source.repoURL"), OD.get(x, "spec.source.path"), OD.get(x, "spec.source.targetRevision") || "HEAD"]; })]));
    const app = name && getObj(s, "Application", "argocd", name);
    if (!app) return fail(`FATA[0000] rpc error: code = NotFound desc = applications.argoproj.io "${name || ""}" not found`);
    if (act === "sync") { argoSync(s, app, { prune: !!flags.prune }); const a2 = OD.argoApp(s, name); OD.note(s, "argo-manual-sync"); if (a2.cond) return fail(`FATA[0000] ${a2.cond}`); if (a2.op && a2.op.phase === "Failed") return fail(`Operation:          Sync\nPhase:              Failed\nMessage:            ${a2.op.msg}`); return ok(`Name:               argocd/${name}\nSync Status:        ${a2.sync} to ${OD.get(app, "spec.source.targetRevision") || "HEAD"} (${String(a2.rev || "").slice(0, 7)})\nHealth Status:      ${a2.health}\n\nOperation:          Sync\nPhase:              Succeeded\nMessage:            successfully synced (all tasks run)`); }
    if (act === "get") { const a2 = OD.argoApp(s, name); OD.note(s, "argo-get"); return ok(`Name:               argocd/${name}\nProject:            ${OD.get(app, "spec.project") || "default"}\nServer:             https://kubernetes.default.svc\nNamespace:          ${OD.get(app, "spec.destination.namespace")}\nRepo:               ${OD.get(app, "spec.source.repoURL")}\nTarget:             ${OD.get(app, "spec.source.targetRevision") || "HEAD"}\nPath:               ${OD.get(app, "spec.source.path")}\nSync Policy:        ${OD.get(app, "spec.syncPolicy.automated") ? "Automated" + (OD.get(app, "spec.syncPolicy.automated.prune") ? " (Prune)" : "") : "Manual"}\nSync Status:        ${a2.sync}${a2.rev ? ` to ${OD.get(app, "spec.source.targetRevision") || "HEAD"} (${a2.rev.slice(0, 7)})` : ""}\nHealth Status:      ${a2.health}\n${a2.cond ? `\nCONDITION        MESSAGE\nComparisonError  ${a2.cond}\n` : ""}${a2.op && a2.op.phase === "Failed" ? `\nOperation:          Sync\nPhase:              Failed\nMessage:            ${a2.op.msg}\n` : ""}\n${OD.table([["GROUP", "KIND", "NAMESPACE", "NAME", "STATUS", "HEALTH"], ...a2.synced.map((k) => { const [kind, ns2, n] = k.split("/"); const o = K(s).objects[k]; let h = ""; if (o && kind === "Deployment") { const ds = depStatus(s, o); h = ds.ready >= ds.want ? "Healthy" : ds.degraded ? "Degraded" : "Progressing"; } if (o && kind === "PersistentVolumeClaim") h = pvcStatus(s, o).phase === "Bound" ? "Healthy" : "Progressing"; if (o && kind === "Service") h = "Healthy"; if (o && kind === "Ingress") h = ingressAddr(s, o) ? "Healthy" : "Progressing"; return [KINDS[kind].group || "", kind, ns2, n, o ? "Synced" : "OutOfSync", h]; })])}`); }
    if (act === "diff") { const a2 = OD.argoApp(s, name); return a2.sync === "Synced" ? ok("") : { out: `===== apps/Deployment ${OD.get(app, "spec.destination.namespace")}/${name} ======\n(live state differs from Git)`, code: 1 }; }
    if (act === "history") { const st = K(s).apps[name] || { history: [] }; return ok(OD.table([["ID", "DATE", "REVISION"], ...st.history.map((h, i) => [i, `2026-11-29 10:${String(h.tick % 60).padStart(2, "0")}:00 +0000 GMT`, `${OD.get(app, "spec.source.targetRevision") || "HEAD"} (${String(h.rev).slice(0, 7)})`])])); }
    if (act === "delete") { OD.k8sDelete(s, key("Application", "argocd", name)); return ok(`application '${name}' deleted`); }
    return fail(`(simulator) argocd app list|get|sync|diff|history|delete NAME`);
  };
  C.base64 = (s, a, ctx) => { const dec = a.includes("-d") || a.includes("--decode") || a.includes("-D"); const t = String(ctx.stdin || "").trim(); try { return ok(dec ? (typeof atob === "function" ? atob(t) : t) : (typeof btoa === "function" ? btoa(t) : t)); } catch { return fail("base64: invalid input"); } };
})();
