// Reasonable variations on the reference answer must pass too: other laptop ports, names and file names.
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const ctx = { console, atob: (x) => Buffer.from(x, "base64").toString("binary"), btoa: (x) => Buffer.from(x, "binary").toString("base64"), URL, Date };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ["vendor/js-yaml.min.js", "js/core.js", "js/app-files.js", "js/shell.js", "js/docker.js", "js/terraform.js", "js/aws.js", "js/helm.js", "js/k8s.js", "js/git.js", "js/ci.js", "js/ref.js", "js/tickets.js"]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
const OD = ctx.OD, R = OD.REF, T = (id) => OD.TICKETS.find((t) => t.id === id);
let fail = 0;
const cases = [
  ["LD-101", "port 3000 busy (npm start still running), so -p 3001:3000", [{ f: "Dockerfile", c: R.dockerfileBasic }, { f: ".dockerignore", c: R.dockerignore }, "docker build -t todo:dev .", "docker run -d --name todo -p 3001:3000 todo:dev"]],
  ["LD-101", "different container name and laptop port", [{ f: "Dockerfile", c: R.dockerfileBasic }, { f: ".dockerignore", c: R.dockerignore }, "docker build -t todo:dev .", "docker run -d --name web -p 8080:3000 todo:dev"]],
  ["LD-102", "other port, other names", ["docker rm -f todo", "docker run -d --name app -p 3001:3000 -v mydata:/app/data todo:dev", { todo: "x", url: "localhost:3001" }, "docker rm -f app", "docker run -d --name app -p 3001:3000 -v mydata:/app/data todo:dev"]],
  ["LD-103", "-p 8080:3000 and a different name", [{ f: "next.config.ts", c: R.nextConfig }, { f: "Dockerfile", c: R.dockerfile }, "docker build -t todo:2.0 .", "docker rm -f todo", "docker run --rm -u root -v todo-data:/data todo:2.0 chown -R 1001:1001 /data", "docker run -d --name web -p 8080:3000 -v todo-data:/data todo:2.0"]],
  ["LD-301", "workflow file called pr.yml", [{ f: ".github/workflows/pr.yml", c: R.ci }, "git switch -c ci/x", "git add .", "git commit -m ci", "git push -u origin ci/x", "gh pr create --fill", "gh pr merge --squash"]],
  ["LD-303", "Terraform checks in their own workflow file", ["git switch -c ci/tf", { f: ".github/workflows/terraform.yml", c: "name: Terraform\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:" + R.ciTerraform }, "cd terraform", "terraform fmt -recursive", "cd ~/todo", "git add .", "git commit -m tf", "git push -u origin ci/tf", "gh pr create --fill", "gh pr merge --squash"]],
];
for (const [id, what, steps] of cases) {
  const t = T(id), s = t.setup();
  for (const st of steps) OD.applyStep(s, st);
  const bad = t.checks(s).filter((c) => !c.ok);
  if (bad.length) { console.log(`✗ ${id}: "${what}" rejected: ${bad.map((c) => c.label).join("; ")}`); fail++; }
  else console.log(`✓ ${id}: "${what}" accepted`);
}
process.exit(fail ? 1 : 0);
