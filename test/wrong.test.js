// Tempting-but-wrong fixes must NOT pass the grader.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ["vendor/js-yaml.min.js", "js/core.js", "js/app-files.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref.js", "js/tickets.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const OD = ctx.OD, R = OD.REF;
const T = (id) => OD.TICKETS.find((t) => t.id === id);
let fail = 0;
const cases = [
  ["LD-101", "no .dockerignore (Mac node_modules get copied in)", [{ f: "Dockerfile", c: R.dockerfileBasic }, "kill %1", "docker build -t todo:dev .", "docker run -d --name todo -p 3000:3000 todo:dev"]],
  ["LD-102", "volume mounted on the wrong folder", ["docker rm -f todo", "docker run -d --name todo -p 3000:3000 -v todo-data:/data todo:dev", { todo: "x", url: "localhost:3000" }, "docker rm -f todo", "docker run -d --name todo -p 3000:3000 -v todo-data:/data todo:dev"]],
  ["LD-103", "forgot to copy .next/static", [{ f: "next.config.ts", c: R.nextConfig }, { f: "Dockerfile", c: R.dockerfile.replace(/COPY --from=builder --chown=nextjs:nodejs \/app\/\.next\/static \.\/\.next\/static\n/, "") }, "docker build -t todo:2.0 .", "docker rm -f todo", "docker run --rm -u root -v todo-data:/data todo:2.0 chown -R 1001:1001 /data", "docker run -d --name todo -p 3000:3000 -v todo-data:/data todo:2.0"]],
  ["LD-103", "multi-stage but still root", [{ f: "next.config.ts", c: R.nextConfig }, { f: "Dockerfile", c: R.dockerfile.replace("USER nextjs\n", "") }, "docker build -t todo:2.0 .", "docker rm -f todo", "docker run -d --name todo -p 3000:3000 -v todo-data:/data todo:2.0"]],
  ["LD-201", "state bucket without versioning", [{ f: "terraform/bootstrap/main.tf", c: R.bootstrap.replace(/resource "aws_s3_bucket_versioning"[\s\S]*?\n}\n/, "") }, "cd terraform/bootstrap", "terraform init", "terraform apply -auto-approve", "cd ..", { f: "terraform/versions.tf", c: R.versionsNoHelm }, { f: "terraform/locals.tf", c: R.locals }, "terraform init"]],
  ["LD-302", "trust policy allows any repo in the org", [{ f: "terraform/github-oidc.tf", c: R.githubOidc.replace('test     = "StringEquals"\n      variable = "token.actions.githubusercontent.com:sub"\n      values   = ["repo:listly/todo:ref:refs/heads/main"]', 'test     = "StringLike"\n      variable = "token.actions.githubusercontent.com:sub"\n      values   = ["repo:listly/*"]') }, "cd terraform", "terraform apply -auto-approve", "cd ~/todo", "git switch -c ci/release", { f: ".github/workflows/release.yml", c: R.release() }, "git add .", "git commit -m release", "git push -u origin ci/release", "gh pr create --fill", "gh pr merge --squash"]],
  ["LD-405", "bot commit without [skip ci] loops forever", ["git switch -c cd/bump-tag", { f: ".github/workflows/release.yml", c: R.release(R.bump.replace(" [skip ci]", "")) }, "git add .", "git commit -m bump", "git push -u origin cd/bump-tag", "gh pr create --fill", "gh pr merge --squash"]],
  ["LD-501", "\"fix\" by deleting runAsNonRoot", ["git pull", "git switch -c fix/x", { f: "charts/todo/templates/deployment.yaml", c: R.deployment(R.secHardened.replace("            runAsNonRoot: true\n", "")) }, "git add .", "git commit -m fix", "git push -u origin fix/x", "gh pr create --fill", "gh pr merge --squash"]],
  ["LD-502", "terraform destroy first, app still running", ["cd terraform", "terraform destroy -auto-approve", "terraform destroy -auto-approve"]],
];
for (const [id, what, steps] of cases) {
  const t = T(id), s = t.setup();
  for (const st of steps) OD.applyStep(s, st);
  const res = t.checks(s);
  if (res.every((c) => c.ok)) { console.log(`✗ ${id}: "${what}" was accepted`); fail++; }
  else console.log(`✓ ${id}: "${what}" rejected (${res.filter((c) => !c.ok).map((c) => c.label).join("; ")})`);
}
process.exit(fail ? 1 : 0);
