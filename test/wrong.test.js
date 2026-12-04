// Tempting-but-wrong fixes must NOT pass the grader.
const { load } = require("./engine.test.js");
let fail = 0;
const expectFail = (OD, id, steps, label) => {
  const t = OD.TICKETS.find((x) => x.id === id), s = t.setup();
  for (const st of steps) OD.applyStep(s, st);
  const res = t.checks(s), passed = res.every((c) => c.ok);
  console.log(passed ? "✗" : "✓", `${id}: ${label}${passed ? " (wrongly passed!)" : ` → blocked by: ${res.filter((c) => !c.ok).map((c) => c.label).join(" | ")}`}`);
  if (passed) fail++;
};
let OD = load("ecs");
const DF = OD.REAL_ECS.Dockerfile, ECR = OD.ECR;
expectFail(OD, "ECS-102", [{ f: "Dockerfile", c: DF.replace("FROM alpine:3.21 AS runtime", "FROM golang:1.25-alpine AS runtime") }, { f: ".dockerignore", c: OD.REAL_ECS[".dockerignore"] }, "docker rm -f memos-single", "docker build -t memos:multi .", "docker run -d --name memos -p 8081:8081 memos:multi"], "final stage on the Go image (huge)");
expectFail(OD, "ECS-102", [{ f: "Dockerfile", c: DF.replace("USER 1001:1001\n", "") }, { f: ".dockerignore", c: OD.REAL_ECS[".dockerignore"] }, "docker rm -f memos-single", "docker build -t memos:multi .", "docker run -d --name memos -p 8081:8081 memos:multi"], "runs as root");
expectFail(OD, "ECS-102", [{ f: "Dockerfile", c: DF }, "docker rm -f memos-single", "docker build -t memos:multi .", "docker run -d --name memos -p 8081:8081 memos:multi"], "no .dockerignore");
expectFail(OD, "ECS-203", ["docker build -t memos:v1 .", `aws ecr get-login-password --region eu-west-1 | docker login --username AWS --password-stdin ${ECR}`, `docker tag memos:v1 ${ECR}/memos:v1`, `docker push ${ECR}/memos:v1`], "pushed an arm64 image from the Mac");
expectFail(OD, "ECS-202", [{ f: "bootstrap/oidc.tf", c: OD.REAL_ECS["bootstrap/oidc.tf"] }, { f: "bootstrap/outputs.tf", c: OD.REAL_ECS["bootstrap/outputs.tf"] }, "cd bootstrap", "terraform apply", "cd ..", `gh secret set AWS_BUILD_ROLE_ARN --body arn:aws:iam::${OD.ACCT}:role/github-actions-deploy-role`, `gh secret set AWS_ROLE_ARN --body arn:aws:iam::${OD.ACCT}:role/github-actions-build-role`], "secrets swapped");
{ const t = OD.TICKETS.find((x) => x.id === "ECS-302"); const steps = OD.solutionOf(t, t.setup()).map((x) => (typeof x === "string" && x.startsWith("terraform apply") ? "terraform apply" : x)); expectFail(OD, "ECS-302", steps, "applied without image_url (:latest doesn't exist)"); }
expectFail(OD, "ECS-403", ["gh run list"], "did nothing");
OD = load("eks");
expectFail(OD, "EKS-202", [{ f: "terraform/backend.tf", c: OD.REAL_EKS["terraform/backend.tf"] }, { f: "terraform/helm.tf", c: OD.REAL_EKS["terraform/helm.tf"].replace(/  depends_on {7}= \[module\.eks\]\n/g, "") }, ...["nginx-ingress", "cert-manager", "external-dns", "argocd"].map((n) => ({ f: `helm/${n}.yaml`, c: OD.REAL_EKS[`helm/${n}.yaml`] })), "terraform -chdir=terraform init", "terraform -chdir=terraform apply"], "helm releases without depends_on");
expectFail(OD, "EKS-302", ["kubectl delete certificate memos-tls -n memos", "kubectl get certificate -n memos"], "recreated the certificate without fixing DNS caching");
expectFail(OD, "EKS-303", ["kubectl delete pod -n memos --all", "kubectl get pods -n memos"], "restarted the pod (the env var comes back)");
expectFail(OD, "EKS-501", [{ f: "README.md", c: OD.REAL_EKS["README.md"] }, "git add -A", "git commit -m readme", "git push", "terraform -chdir=terraform destroy -auto-approve"], "plain terraform destroy (NLB still in the VPC)");
process.exit(fail ? 1 : 0);
