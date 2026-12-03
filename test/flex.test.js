// Reasonable variations on the reference answer must pass too: other laptop ports, names, tags and tools.
const { load } = require("./engine.test.js");
let fail = 0;
const expectPass = (OD, id, steps, label) => {
  const t = OD.TICKETS.find((x) => x.id === id), s = t.setup();
  for (const st of typeof steps === "function" ? steps(s) : steps) OD.applyStep(s, st);
  const bad = t.checks(s).filter((c) => !c.ok);
  console.log(bad.length ? "✗" : "✓", `${id}: ${label}${bad.length ? " → " + bad.map((c) => c.label).join(" | ") : ""}`);
  if (bad.length) fail++;
};
let OD = load("ecs");
const E = OD.REAL_ECS, ECR = OD.ECR;
expectPass(OD, "ECS-001", ["docker run -d --name notes -p 9000:5230 neosmemo/memos:stable", "curl -s localhost:9000/healthz"], "other name and laptop port");
expectPass(OD, "ECS-101", [{ f: "Dockerfile.single-stage", c: E["Dockerfile.single-stage"] }, "docker stop memos", "docker build -f Dockerfile.single-stage -t memos-big .", "docker run -d -p 9001:8081 memos-big", "curl -s localhost:9001/healthz"], "stop instead of rm, other tag and port");
expectPass(OD, "ECS-102", [{ f: "Dockerfile", c: E.Dockerfile }, { f: ".dockerignore", c: ".git\nnode_modules\n**/node_modules\n" }, "docker build -t memos:small .", "docker run -d --name small -p 9002:8081 memos:small", "curl -s localhost:9002/healthz"], "minimal .dockerignore, other port (single-stage still running)");
expectPass(OD, "ECS-203", ["docker build --platform linux/amd64 -t memos:first .", `aws ecr get-login-password --region eu-west-1 | docker login --username AWS --password-stdin ${ECR}`, `docker tag memos:first ${ECR}/memos:first`, `docker push ${ECR}/memos:first`], "another tag");
expectPass(OD, "ECS-403", (s) => { const b = s.gh.runs.filter((r) => r.name === "Build and Push" && r.conclusion === "success"); return [{ fn: (w) => OD.ciDispatch(w, "Deploy", "main", { image_tag: b[0].sha }) }]; }, "rollback from the GitHub tab (by workflow name)");
OD = load("eks");
expectPass(OD, "EKS-302", (s) => { const z = s.aws.route53["lab.myegh.com"].id; return [{ fn: (w) => OD.fs.write(w, "/tmp/soa.json", JSON.stringify({ Changes: [{ Action: "UPSERT", ResourceRecordSet: { Name: "lab.myegh.com.", Type: "SOA", TTL: 900, ResourceRecords: [{ Value: "ns-1536.awsdns-00.co.uk. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 30" }] } }] })) }, `aws route53 change-resource-record-sets --hosted-zone-id ${z} --change-batch file:///tmp/soa.json`, "sleep 1000"]; }, "SOA 30 s, file in /tmp, trailing-dot name");
expectPass(OD, "EKS-303", [{ f: "k8s/memos.yaml", c: OD.REAL_EKS["k8s/memos.yaml"].replace(/      enableServiceLinks: false.*\n/, "") }, "git add -A", "git commit -m fix", "git push"], "fix with MEMOS_PORT only");
expectPass(OD, "EKS-303", [{ f: "k8s/memos.yaml", c: OD.REAL_EKS["k8s/memos.yaml"].replace(/          env:\n            - name: MEMOS_PORT\n              value: "5230"\n/, "") }, "git add -A", "git commit -m fix", "git push"], "fix with enableServiceLinks only");
process.exit(fail ? 1 : 0);
