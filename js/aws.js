// Launch Desk — the simulated AWS account behind Terraform and the aws CLI.
// What each resource does when it's created or deleted, IAM permission checks for CI roles, the ECS + ALB + ACM
// runtime (are the tasks healthy? does https://tm.myegh.com answer?), tfsec, and the aws CLI with --query/--output.
(() => {
  "use strict";
  const OD = window.OD, C = OD.commands, FS = OD.fs, ok = OD.ok, fail = OD.fail;
  const store = (s, type) => { s.aws.r = s.aws.r || {}; return (s.aws.r[type] = s.aws.r[type] || {}); };
  const all = (s, type) => Object.values(store(s, type));
  const find = (s, type, id) => (id == null ? null : store(s, type)[id] || all(s, type).find((x) => x.out.arn === id || x.out.id === id) || null);
  const roleName = (arn) => String(arn || "").split("/").pop();
  const GLOBAL = new Set(["iam", "route53", "sts", "cloudfront"]);
  const reqId = (seed) => OD.sha(seed).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, "$1-$2-$3-$4-$5");

  // ------------------------------------------------------------------ IAM: may the current identity do this?
  const globCI = (p) => new RegExp("^" + String(p).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  const glob = (p) => new RegExp("^" + String(p).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  function roleStatements(s, role) {
    const st = [];
    for (const p of Object.values(role.inline || {})) st.push(...[].concat(p.Statement || []));
    for (const pa of role.attached || []) {
      if (/policy\/AdministratorAccess$/.test(pa)) st.push({ Effect: "Allow", Action: "*", Resource: "*" });
      else if (/policy\/PowerUserAccess$/.test(pa)) st.push({ Effect: "Allow", NotAction: ["iam:*", "organizations:*", "account:*"], Resource: "*" });
      else if (/AmazonEC2ContainerRegistry(PowerUser|FullAccess)$/.test(pa)) st.push({ Effect: "Allow", Action: "ecr:*", Resource: "*" });
      else if (/AmazonECSTaskExecutionRolePolicy$/.test(pa)) st.push({ Effect: "Allow", Action: ["ecr:GetAuthorizationToken", "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "logs:CreateLogStream", "logs:PutLogEvents"], Resource: "*" });
      else { const pol = (s.aws.iam.policies || {})[pa]; if (pol) st.push(...[].concat(pol.Statement || [])); }
    }
    return st;
  }
  function allows(stmts, action, arn, keys) {
    const applies = (st) => {
      if (st.Action && ![].concat(st.Action).some((a) => a === "*" || globCI(a).test(action))) return false;
      if (st.NotAction && [].concat(st.NotAction).some((a) => globCI(a).test(action))) return false;
      if (![].concat(st.Resource || "*").some((r) => r === "*" || glob(r).test(arn))) return false;
      for (const [op, kv] of Object.entries(st.Condition || {})) for (const [k, v] of Object.entries(kv)) {
        const actual = keys[k], vals = [].concat(v).map(String);
        if (op === "StringEquals" && !vals.includes(String(actual))) return false;
        if (op === "StringNotEquals" && vals.includes(String(actual))) return false;
        if (op === "StringLike" && !vals.some((x) => glob(x).test(String(actual ?? "")))) return false;
        if (op === "Bool" && !vals.includes(String(actual ?? "true"))) return false;
      }
      return true;
    };
    if (stmts.some((st) => st.Effect === "Deny" && applies(st))) return false;
    return stmts.some((st) => st.Effect !== "Deny" && applies(st));
  }
  OD.policyAllows = allows;
  // On your laptop you're signed in as an administrator (SSO). On a CI runner you are whatever role OIDC gave you.
  OD.awsAllowed = (s, action, arn, region) => {
    if (s.host !== "runner") return true;
    const role = s.aws.iam.roles[roleName(s.env.AWS_ROLE_ARN)];
    if (!role) return false;
    const svc = action.split(":")[0];
    return allows(roleStatements(s, role), action, arn, { "aws:RequestedRegion": GLOBAL.has(svc) ? "us-east-1" : region || s.env.AWS_REGION || OD.REGION, "aws:SecureTransport": "true" });
  };
  OD.awsCanDo = (s, roleArn, action, arn = "*", region) => { const role = s.aws.iam.roles[roleName(roleArn)]; if (!role) return false; return allows(roleStatements(s, role), action, arn, { "aws:RequestedRegion": GLOBAL.has(action.split(":")[0]) ? "us-east-1" : region || OD.REGION }); };
  const who = (s) => `arn:aws:sts::${OD.ACCT}:assumed-role/${roleName(s.env.AWS_ROLE_ARN)}/GitHubActions`;
  const denyMsg = (s, svcOp, action, arn) => `operation error ${svcOp}, https response error StatusCode: 403, RequestID: ${reqId(action + arn)}, api error AccessDenied: User: ${who(s)} is not authorized to perform: ${action} on resource: ${arn} because no identity-based policy allows the ${action} action`;

  // What each resource needs permission for (create / update / delete), and on which ARN.
  const ARN = {
    iamRole: (n) => `arn:aws:iam::${OD.ACCT}:role/${n}`,
    ec2: (E, what) => `arn:aws:ec2:${E.region}:${OD.ACCT}:${what}/*`,
  };
  function perms(it, phase, E) {
    const a = it.attrs || {}, o = it.out || {}, t = it.type;
    const C3 = (svc, verb, noun, arn, op) => [{ action: `${svc}:${verb}${noun}`, arn, op: op || `${svc.toUpperCase()}: ${verb}${noun}` }];
    const verb = phase === "delete" ? "Delete" : phase === "update" ? "Modify" : "Create";
    switch (t) {
      case "aws_s3_bucket": return C3("s3", phase === "delete" ? "Delete" : "Create", "Bucket", `arn:aws:s3:::${a.bucket}`, "S3: " + (phase === "delete" ? "DeleteBucket" : "CreateBucket"));
      case "aws_s3_bucket_policy": return [{ action: phase === "delete" ? "s3:DeleteBucketPolicy" : "s3:PutBucketPolicy", arn: `arn:aws:s3:::${a.bucket}`, op: "S3: PutBucketPolicy" }];
      case "aws_s3_bucket_versioning": return [{ action: "s3:PutBucketVersioning", arn: `arn:aws:s3:::${a.bucket}`, op: "S3: PutBucketVersioning" }];
      case "aws_s3_bucket_public_access_block": return [{ action: "s3:PutBucketPublicAccessBlock", arn: `arn:aws:s3:::${a.bucket}`, op: "S3: PutPublicAccessBlock" }];
      case "aws_s3_bucket_server_side_encryption_configuration": return [{ action: "s3:PutEncryptionConfiguration", arn: `arn:aws:s3:::${a.bucket}`, op: "S3: PutBucketEncryption" }];
      case "aws_ecr_repository": return C3("ecr", phase === "delete" ? "Delete" : "Create", "Repository", o.arn);
      case "aws_iam_openid_connect_provider": return [{ action: `iam:${phase === "delete" ? "Delete" : "Create"}OpenIDConnectProvider`, arn: o.arn, op: "IAM: CreateOpenIDConnectProvider" }];
      case "aws_iam_role": return [{ action: phase === "delete" ? "iam:DeleteRole" : phase === "update" ? "iam:UpdateAssumeRolePolicy" : "iam:CreateRole", arn: o.arn, op: `IAM: ${phase === "delete" ? "DeleteRole" : phase === "update" ? "UpdateAssumeRolePolicy" : "CreateRole"}` }];
      case "aws_iam_role_policy": return [{ action: phase === "delete" ? "iam:DeleteRolePolicy" : "iam:PutRolePolicy", arn: ARN.iamRole(roleName(a.role)), op: "IAM: PutRolePolicy" }];
      case "aws_iam_role_policy_attachment": return [{ action: phase === "delete" ? "iam:DetachRolePolicy" : "iam:AttachRolePolicy", arn: ARN.iamRole(roleName(a.role)), op: "IAM: AttachRolePolicy" }];
      case "aws_iam_policy": return [{ action: `iam:${phase === "delete" ? "Delete" : "Create"}Policy`, arn: o.arn, op: "IAM: CreatePolicy" }];
      case "aws_vpc": return C3("ec2", verb, "Vpc", ARN.ec2(E, "vpc"), "EC2: CreateVpc");
      case "aws_subnet": return C3("ec2", verb, "Subnet", ARN.ec2(E, "subnet"), "EC2: CreateSubnet");
      case "aws_internet_gateway": return C3("ec2", verb, "InternetGateway", ARN.ec2(E, "internet-gateway"), "EC2: CreateInternetGateway");
      case "aws_eip": return [{ action: phase === "delete" ? "ec2:ReleaseAddress" : "ec2:AllocateAddress", arn: ARN.ec2(E, "elastic-ip"), op: "EC2: AllocateAddress" }];
      case "aws_nat_gateway": return C3("ec2", verb, "NatGateway", ARN.ec2(E, "natgateway"), "EC2: CreateNatGateway");
      case "aws_route_table": return C3("ec2", verb, "RouteTable", ARN.ec2(E, "route-table"), "EC2: CreateRouteTable");
      case "aws_route_table_association": return [{ action: phase === "delete" ? "ec2:DisassociateRouteTable" : "ec2:AssociateRouteTable", arn: ARN.ec2(E, "route-table"), op: "EC2: AssociateRouteTable" }];
      case "aws_route": return C3("ec2", verb, "Route", ARN.ec2(E, "route-table"), "EC2: CreateRoute");
      case "aws_security_group": return C3("ec2", verb, "SecurityGroup", ARN.ec2(E, "security-group"), "EC2: CreateSecurityGroup");
      case "aws_vpc_security_group_ingress_rule": return [{ action: phase === "delete" ? "ec2:RevokeSecurityGroupIngress" : "ec2:AuthorizeSecurityGroupIngress", arn: ARN.ec2(E, "security-group"), op: "EC2: AuthorizeSecurityGroupIngress" }];
      case "aws_vpc_security_group_egress_rule": return [{ action: phase === "delete" ? "ec2:RevokeSecurityGroupEgress" : "ec2:AuthorizeSecurityGroupEgress", arn: ARN.ec2(E, "security-group"), op: "EC2: AuthorizeSecurityGroupEgress" }];
      case "aws_acm_certificate": return [{ action: phase === "delete" ? "acm:DeleteCertificate" : "acm:RequestCertificate", arn: `arn:aws:acm:${E.region}:${OD.ACCT}:certificate/*`, op: "ACM: RequestCertificate" }];
      case "aws_acm_certificate_validation": return [{ action: "acm:DescribeCertificate", arn: a.certificate_arn, op: "ACM: DescribeCertificate" }];
      case "aws_route53_record": return [{ action: "route53:ChangeResourceRecordSets", arn: `arn:aws:route53:::hostedzone/${a.zone_id}`, op: "Route 53: ChangeResourceRecordSets" }];
      case "aws_lb": return [{ action: `elasticloadbalancing:${phase === "delete" ? "Delete" : phase === "update" ? "Modify" : "Create"}LoadBalancer${phase === "update" ? "Attributes" : ""}`, arn: `arn:aws:elasticloadbalancing:${E.region}:${OD.ACCT}:loadbalancer/*`, op: "Elastic Load Balancing v2: CreateLoadBalancer" }];
      case "aws_lb_target_group": return [{ action: `elasticloadbalancing:${verb}TargetGroup`, arn: `arn:aws:elasticloadbalancing:${E.region}:${OD.ACCT}:targetgroup/*`, op: "Elastic Load Balancing v2: CreateTargetGroup" }];
      case "aws_lb_listener": return [{ action: `elasticloadbalancing:${verb}Listener`, arn: `arn:aws:elasticloadbalancing:${E.region}:${OD.ACCT}:listener/*`, op: "Elastic Load Balancing v2: CreateListener" }];
      case "aws_ecs_cluster": return C3("ecs", phase === "delete" ? "Delete" : phase === "update" ? "Update" : "Create", "Cluster", `arn:aws:ecs:${E.region}:${OD.ACCT}:cluster/${a.name}`, "ECS: CreateCluster");
      case "aws_cloudwatch_log_group": return C3("logs", phase === "delete" ? "Delete" : phase === "update" ? "Put" : "Create", phase === "update" ? "RetentionPolicy" : "LogGroup", `arn:aws:logs:${E.region}:${OD.ACCT}:log-group:${a.name}`, "CloudWatch Logs: CreateLogGroup");
      case "aws_ecs_task_definition": return [{ action: phase === "delete" ? "ecs:DeregisterTaskDefinition" : "ecs:RegisterTaskDefinition", arn: "*", op: "ECS: RegisterTaskDefinition" }, ...(phase === "delete" ? [] : [a.execution_role_arn, a.task_role_arn].filter(Boolean).map((r) => ({ action: "iam:PassRole", arn: r, op: "ECS: RegisterTaskDefinition" })))];
      case "aws_ecs_service": return [{ action: `ecs:${phase === "delete" ? "Delete" : phase === "update" ? "Update" : "Create"}Service`, arn: `arn:aws:ecs:${E.region}:${OD.ACCT}:service/*`, op: "ECS: CreateService" }];
    }
    return [];
  }

  // ------------------------------------------------------------------ apply / destroy hooks for terraform
  const put = (s, it) => { const id = it.out.id || it.out.arn || it.addr; store(s, it.type)[id] = { id, addr: it.addr, attrs: OD.clone(it.attrs), out: OD.clone(it.out), region: it.region }; return store(s, it.type)[id]; };
  const drop = (s, type, id) => { delete store(s, type)[id]; };
  const err = (what, op, code, msg) => ({ err: `${what}: operation error ${op}, https response error StatusCode: ${code}, RequestID: ${reqId(what)}, ${msg}` });
  const ipToInt = (ip) => ip.split(".").reduce((x, o) => x * 256 + Number(o), 0);
  const cidrRange = (c) => { const [ip, b] = String(c).split("/"); const n = ipToInt(ip), size = 2 ** (32 - Number(b)); const start = n - (n % size); return [start, start + size - 1]; };
  const cidrOk = (c) => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(String(c)) && String(c).split("/")[0].split(".").every((x) => Number(x) <= 255);
  const inside = (inner, outer) => { const [a1, a2] = cidrRange(inner), [b1, b2] = cidrRange(outer); return a1 >= b1 && a2 <= b2; };
  const overlaps = (x, y) => { const [a1, a2] = cidrRange(x), [b1, b2] = cidrRange(y); return a1 <= b2 && b1 <= a2; };
  const FARGATE = { 256: [512, 1024, 2048], 512: [1024, 2048, 3072, 4096], 1024: [2048, 3072, 4096, 5120, 6144, 7168, 8192], 2048: Array.from({ length: 13 }, (_, i) => 4096 + i * 1024), 4096: Array.from({ length: 23 }, (_, i) => 8192 + i * 1024) };
  const zoneById = (s, id) => Object.entries(s.aws.route53).find(([, z]) => z.id === id);

  OD.ecsNextRevision = (s, family, hash) => {
    const list = (s.aws.ecs.taskdefs[family] = s.aws.ecs.taskdefs[family] || []);
    const same = list.find((x) => x.hash === hash && x.status === "ACTIVE");
    if (same) return same.rev;
    return (list.length ? Math.max(...list.map((x) => x.rev)) : 0) + 1;
  };

  OD.AWS = {};
  OD.AWS.apply = (s, it, ctx) => {
    if (it.kind === "module") return applyModule(s, it, ctx);
    const E = { region: it.region };
    if (s.host === "runner") for (const p of perms(it, ctx.act === "update" ? "update" : "create", E)) if (!OD.awsAllowed(s, p.action, p.arn, it.region)) return { err: `${ctx.act === "update" ? "updating" : "creating"} ${label(it)}: ${denyMsg(s, p.op, p.action, p.arn)}` };
    const fn = APPLY[it.type];
    const r = fn ? fn(s, it, it.attrs, ctx) : { secs: 1 };
    if (!r.err && !r.noStore) put(s, it);
    return r;
  };
  OD.AWS.destroy = (s, u, ctx) => {
    let secs = 1;
    if (u.module) return destroyModule(s, u, ctx);
    for (const c of u.entries) {
      const cur = c.cur || { type: c.w.type, attrs: c.w.attrs, out: c.w.out };
      const it = { type: cur.type, attrs: cur.attrs, out: cur.out || {}, addr: c.addr, region: cur.region || OD.REGION };
      if (s.host === "runner") for (const p of perms(it, "delete", { region: it.region })) if (!OD.awsAllowed(s, p.action, p.arn, it.region)) return { err: `deleting ${label(it)}: ${denyMsg(s, p.op.replace("Create", "Delete"), p.action, p.arn)}` };
      const fn = DESTROY[it.type];
      const r = fn ? fn(s, it, it.attrs, ctx) : { secs: 1 };
      if (r.err) return r;
      drop(s, it.type, it.out.id || it.out.arn || it.addr);
      secs = Math.max(secs, r.secs || 1);
    }
    return { secs };
  };
  const label = (it) => {
    const L = { aws_vpc: "EC2 VPC", aws_subnet: "EC2 Subnet", aws_internet_gateway: "EC2 Internet Gateway", aws_eip: "EC2 EIP", aws_nat_gateway: "EC2 NAT Gateway", aws_route_table: "Route Table", aws_route_table_association: "Route Table Association", aws_security_group: "Security Group", aws_vpc_security_group_ingress_rule: "VPC Security Group Ingress Rule", aws_vpc_security_group_egress_rule: "VPC Security Group Egress Rule", aws_acm_certificate: "ACM Certificate", aws_acm_certificate_validation: "ACM Certificate validation", aws_route53_record: "Route 53 Record", aws_lb: "ELBv2 Load Balancer", aws_lb_target_group: "ELBv2 Target Group", aws_lb_listener: "ELBv2 Listener", aws_ecs_cluster: "ECS Cluster", aws_ecs_service: "ECS Service", aws_ecs_task_definition: "ECS Task Definition", aws_cloudwatch_log_group: "CloudWatch Logs Log Group", aws_iam_role: "IAM Role", aws_iam_role_policy: "IAM Role Policy", aws_iam_role_policy_attachment: "IAM Role Policy Attachment", aws_s3_bucket: "S3 Bucket", aws_ecr_repository: "ECR Repository", aws_iam_openid_connect_provider: "IAM OIDC Provider" }[it.type] || it.type;
    const a = it.attrs || {};
    return `${L} (${a.name || a.bucket || a.family || a.domain_name || (it.out && it.out.id) || it.addr})`;
  };

  const APPLY = {
    // ---- S3, ECR, IAM (also used by the EKS track)
    aws_s3_bucket: (s, it, a) => {
      if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(a.bucket || "")) return { err: `validating S3 Bucket (${a.bucket}) name: only lowercase alphanumeric characters and hyphens allowed in "${a.bucket}"` };
      if ((OD.TAKEN_BUCKETS || []).includes(a.bucket) && !s.aws.s3[a.bucket]) return err(`creating S3 Bucket (${a.bucket})`, "S3: CreateBucket", 409, "BucketAlreadyExists: The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.");
      const prev = s.aws.s3[a.bucket];
      if (prev && !prev.managed && !it._adopt && ctx0(it)) return err(`creating S3 Bucket (${a.bucket})`, "S3: CreateBucket", 409, "BucketAlreadyOwnedByYou: Your previous request to create the named bucket succeeded and you already own it.");
      s.aws.s3[a.bucket] = { versioning: false, objects: {}, publicBlock: false, encryption: "AES256", ...(prev || {}), region: it.region, forceDestroy: !!a.force_destroy, managed: true };
      return { secs: 2 };
    },
    aws_s3_bucket_versioning: (s, it, a) => { const b = s.aws.s3[a.bucket]; if (!b) return err(`creating S3 Bucket (${a.bucket}) Versioning`, "S3: PutBucketVersioning", 404, `NoSuchBucket: The specified bucket does not exist`); b.versioning = ((a.versioning_configuration || [])[0] || {}).status === "Enabled"; return { secs: 1 }; },
    aws_s3_bucket_server_side_encryption_configuration: (s, it, a) => { const b = s.aws.s3[a.bucket]; if (!b) return err(`creating S3 Bucket (${a.bucket}) Server-side Encryption Configuration`, "S3: PutBucketEncryption", 404, "NoSuchBucket"); b.encryption = ((((a.rule || [])[0] || {}).apply_server_side_encryption_by_default || [{}])[0] || {}).sse_algorithm || "AES256"; return { secs: 1 }; },
    aws_s3_bucket_public_access_block: (s, it, a) => { const b = s.aws.s3[a.bucket]; if (!b) return err(`creating S3 Bucket (${a.bucket}) Public Access Block`, "S3: PutPublicAccessBlock", 404, "NoSuchBucket"); b.publicBlock = !!(a.block_public_acls && a.block_public_policy && a.ignore_public_acls && a.restrict_public_buckets); b.publicBlockParts = { acls: !!a.block_public_acls, policy: !!a.block_public_policy, ignore: !!a.ignore_public_acls, restrict: !!a.restrict_public_buckets }; return { secs: 1 }; },
    aws_s3_bucket_policy: (s, it, a) => { const b = s.aws.s3[a.bucket]; if (!b) return err(`putting S3 Bucket (${a.bucket}) Policy`, "S3: PutBucketPolicy", 404, "NoSuchBucket"); let p; try { p = JSON.parse(a.policy); } catch { return err(`putting S3 Bucket (${a.bucket}) Policy`, "S3: PutBucketPolicy", 400, "MalformedPolicy: Policies must be valid JSON and the first byte must be '{'"); } if (b.publicBlock && [].concat(p.Statement || []).some((x) => x.Effect === "Allow" && (x.Principal === "*" || (x.Principal && x.Principal.AWS === "*")))) return err(`putting S3 Bucket (${a.bucket}) Policy`, "S3: PutBucketPolicy", 403, "AccessDenied: User is not authorized to perform: s3:PutBucketPolicy because public policies are blocked by the BlockPublicPolicy block public access setting."); b.policy = p; return { secs: 1 }; },
    aws_ecr_repository: (s, it, a) => { const prev = s.aws.ecr[a.name]; if (prev && !prev.managed && ctx0(it)) return err(`creating ECR Repository (${a.name})`, "ECR: CreateRepository", 400, `RepositoryAlreadyExistsException: The repository with name '${a.name}' already exists in the registry with id '${OD.ACCT}'`); if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/.test(a.name)) return err(`creating ECR Repository (${a.name})`, "ECR: CreateRepository", 400, "InvalidParameterException: Invalid parameter at 'repositoryName' failed to satisfy constraint: 'must satisfy regular expression '(?:[a-z0-9]+(?:[._-][a-z0-9]+)*/)*[a-z0-9]+(?:[._-][a-z0-9]+)*''"); s.aws.ecr[a.name] = { mutability: a.image_tag_mutability || "MUTABLE", scan: !!((a.image_scanning_configuration || [])[0] || {}).scan_on_push, forceDelete: !!a.force_delete, images: prev ? prev.images : {}, lifecycle: prev ? prev.lifecycle : null, region: it.region, managed: true }; return { secs: 1 }; },
    aws_ecr_lifecycle_policy: (s, it, a) => { const r = s.aws.ecr[a.repository]; if (!r) return { err: `RepositoryNotFoundException: The repository with name '${a.repository}' does not exist` }; try { r.lifecycle = JSON.parse(a.policy); } catch { return { err: "InvalidParameterException: Invalid parameter at 'LifecyclePolicyText' failed to satisfy constraint: 'Lifecycle policy validation failure'" }; } return { secs: 1 }; },
    aws_iam_openid_connect_provider: (s, it, a) => { if (s.aws.iam.oidc[it.out.arn] && !s.aws.iam.oidc[it.out.arn].managed && ctx0(it)) return err("creating IAM OIDC Provider", "IAM: CreateOpenIDConnectProvider", 409, `EntityAlreadyExists: Provider with url ${a.url} already exists.`); s.aws.iam.oidc[it.out.arn] = { url: it.out.url, clients: a.client_id_list || [], thumbprints: a.thumbprint_list || [], managed: true }; return { secs: 1 }; },
    aws_iam_role: (s, it, a, ctx) => {
      let trust; try { trust = JSON.parse(a.assume_role_policy); } catch { return err(`creating IAM Role (${it.out.name})`, "IAM: CreateRole", 400, "MalformedPolicyDocument: This policy contains invalid Json"); }
      for (const st of [].concat(trust.Statement || [])) { const fed = st.Principal && st.Principal.Federated; if (fed && !s.aws.iam.oidc[fed]) return err(`creating IAM Role (${it.out.name})`, "IAM: CreateRole", 400, `MalformedPolicyDocument: Invalid principal in policy: "Federated":"${fed}"`); if (!st.Action || ![].concat(st.Action).some((x) => /^sts:AssumeRole/.test(x))) return err(`creating IAM Role (${it.out.name})`, "IAM: CreateRole", 400, "MalformedPolicyDocument: AssumeRolePolicy policy may only specify STS AssumeRole actions."); }
      if (String(it.out.name).length > 64) return { err: `expected length of name to be in the range (1 - 64), got ${it.out.name}` };
      const prev = s.aws.iam.roles[it.out.name] || {};
      if (prev.arn && !prev.managed && ctx.first) return err(`creating IAM Role (${it.out.name})`, "IAM: CreateRole", 409, `EntityAlreadyExists: Role with name ${it.out.name} already exists.`);
      s.aws.iam.roles[it.out.name] = { arn: it.out.arn, trust, inline: prev.inline || {}, attached: prev.attached || [], policies: prev.policies || [], managed: true };
      return { secs: 1 };
    },
    aws_iam_role_policy: (s, it, a) => { const r = s.aws.iam.roles[roleName(a.role)]; if (!r) return err(`putting IAM Role (${a.role}) Policy (${it.out.name})`, "IAM: PutRolePolicy", 404, `NoSuchEntity: The role with name ${a.role} cannot be found.`); try { r.inline[it.out.name] = JSON.parse(a.policy); } catch { return err("putting IAM Role Policy", "IAM: PutRolePolicy", 400, "MalformedPolicyDocument: This policy contains invalid Json"); } return { secs: 1 }; },
    aws_iam_policy: (s, it, a) => { try { s.aws.iam.policies = s.aws.iam.policies || {}; s.aws.iam.policies[it.out.arn] = JSON.parse(a.policy); } catch { return err("creating IAM Policy", "IAM: CreatePolicy", 400, "MalformedPolicyDocument: This policy contains invalid Json"); } return { secs: 1 }; },
    aws_iam_role_policy_attachment: (s, it, a) => { const r = s.aws.iam.roles[roleName(a.role)]; if (!r) return err(`attaching IAM Policy (${a.policy_arn}) to IAM Role (${a.role})`, "IAM: AttachRolePolicy", 404, `NoSuchEntity: The role with name ${a.role} cannot be found.`); if (!/^arn:aws:iam::(aws|\d{12}):policy\//.test(a.policy_arn)) return err(`attaching IAM Policy (${a.policy_arn}) to IAM Role (${a.role})`, "IAM: AttachRolePolicy", 400, `InvalidInput: ARN ${a.policy_arn} is not valid.`); r.attached = r.attached || []; if (!r.attached.includes(a.policy_arn)) r.attached.push(a.policy_arn); return { secs: 1 }; },
    aws_eks_addon: (s, it, a) => { if (!s.aws.eks || s.aws.eks.name !== a.cluster_name) return { err: `creating EKS Add-On (${a.cluster_name}:${a.addon_name}): ResourceNotFoundException: No cluster found for name: ${a.cluster_name}.` }; s.aws.eks.extraAddons = s.aws.eks.extraAddons || {}; s.aws.eks.extraAddons[a.addon_name] = { role: a.service_account_role_arn || null }; return { secs: 45 }; },
    helm_release: (s, it, a, ctx) => { const r = OD.helmInstall ? OD.helmInstall(s, it, ctx.cfg, ctx.ev, { first: ctx.first }) : { secs: 1 }; return { ...r, noStore: false }; },

    // ---- networking
    aws_vpc: (s, it, a) => { if (!cidrOk(a.cidr_block)) return { err: `"${a.cidr_block}" is not a valid CIDR block: invalid CIDR address: ${a.cidr_block}` }; const b = Number(String(a.cidr_block).split("/")[1]); if (b < 16 || b > 28) return err("creating EC2 VPC", "EC2: CreateVpc", 400, `api error InvalidVpc.Range: The CIDR '${a.cidr_block}' is invalid.`); if (all(s, "aws_vpc").filter((v) => v.addr !== it.addr).length >= 5) return err("creating EC2 VPC", "EC2: CreateVpc", 400, "api error VpcLimitExceeded: The maximum number of VPCs has been reached."); return { secs: 2 }; },
    aws_subnet: (s, it, a) => {
      const v = find(s, "aws_vpc", a.vpc_id); if (!v) return err("creating EC2 Subnet", "EC2: CreateSubnet", 400, `api error InvalidVpcID.NotFound: The vpc ID '${a.vpc_id}' does not exist`);
      if (!cidrOk(a.cidr_block) || !inside(a.cidr_block, v.attrs.cidr_block)) return err("creating EC2 Subnet", "EC2: CreateSubnet", 400, `api error InvalidSubnet.Range: The CIDR '${a.cidr_block}' is invalid.\n\n(A subnet's CIDR has to sit inside the VPC's ${v.attrs.cidr_block}.)`);
      const clash = all(s, "aws_subnet").find((x) => x.attrs.vpc_id === a.vpc_id && x.addr !== it.addr && overlaps(x.attrs.cidr_block, a.cidr_block)); if (clash) return err("creating EC2 Subnet", "EC2: CreateSubnet", 400, `api error InvalidSubnet.Conflict: The CIDR '${a.cidr_block}' conflicts with another subnet`);
      const az = a.availability_zone; if (az && !["a", "b", "c"].map((x) => it.region + x).includes(az)) return err("creating EC2 Subnet", "EC2: CreateSubnet", 400, `api error InvalidParameterValue: Value (${az}) for parameter availabilityZone is invalid. Subnets can currently only be created in the following availability zones: ${it.region}a, ${it.region}b, ${it.region}c.`);
      return { secs: 1 };
    },
    aws_internet_gateway: (s, it, a) => { if (a.vpc_id && !find(s, "aws_vpc", a.vpc_id)) return err("creating EC2 Internet Gateway", "EC2: AttachInternetGateway", 400, `api error InvalidVpcID.NotFound: The vpc ID '${a.vpc_id}' does not exist`); if (a.vpc_id && all(s, "aws_internet_gateway").some((x) => x.attrs.vpc_id === a.vpc_id && x.addr !== it.addr)) return err("attaching EC2 Internet Gateway", "EC2: AttachInternetGateway", 400, `api error Resource.AlreadyAssociated: resource ${a.vpc_id} is already attached to network ${a.vpc_id}`); return { secs: 1 }; },
    aws_eip: () => ({ secs: 1 }),
    aws_nat_gateway: (s, it, a) => { if (!find(s, "aws_subnet", a.subnet_id)) return err("creating EC2 NAT Gateway", "EC2: CreateNatGateway", 400, `api error InvalidSubnetID.NotFound: The subnet ID '${a.subnet_id}' does not exist`); if ((a.connectivity_type || "public") === "public" && !find(s, "aws_eip", a.allocation_id)) return err("creating EC2 NAT Gateway", "EC2: CreateNatGateway", 400, `api error InvalidAllocationID.NotFound: The allocation ID '${a.allocation_id}' does not exist`); return { secs: 104 }; },
    aws_route_table: (s, it, a) => { if (!find(s, "aws_vpc", a.vpc_id)) return err("creating Route Table", "EC2: CreateRouteTable", 400, `api error InvalidVpcID.NotFound: The vpc ID '${a.vpc_id}' does not exist`); for (const r of a.route || []) { if (r.gateway_id && !find(s, "aws_internet_gateway", r.gateway_id)) return err("creating Route in Route Table", "EC2: CreateRoute", 400, `api error InvalidGatewayID.NotFound: The gateway ID '${r.gateway_id}' does not exist`); if (r.nat_gateway_id && !find(s, "aws_nat_gateway", r.nat_gateway_id)) return err("creating Route in Route Table", "EC2: CreateRoute", 400, `api error InvalidNatGatewayID.NotFound: The natGateway ID '${r.nat_gateway_id}' does not exist`); } return { secs: 1 }; },
    aws_route_table_association: (s, it, a) => { if (!find(s, "aws_route_table", a.route_table_id)) return err("creating Route Table Association", "EC2: AssociateRouteTable", 400, `api error InvalidRouteTableID.NotFound: The routeTable ID '${a.route_table_id}' does not exist`); if (a.subnet_id && !find(s, "aws_subnet", a.subnet_id)) return err("creating Route Table Association", "EC2: AssociateRouteTable", 400, `api error InvalidSubnetID.NotFound: The subnet ID '${a.subnet_id}' does not exist`); if (all(s, "aws_route_table_association").some((x) => x.attrs.subnet_id === a.subnet_id && x.addr !== it.addr)) return err("creating Route Table Association", "EC2: AssociateRouteTable", 400, `api error Resource.AlreadyAssociated: the specified association for route table ${a.route_table_id} conflicts with an existing association`); return { secs: 1 }; },
    aws_route: () => ({ secs: 1 }),
    aws_security_group: (s, it, a) => { if (!find(s, "aws_vpc", a.vpc_id)) return err("creating Security Group", "EC2: CreateSecurityGroup", 400, `api error InvalidVpcID.NotFound: The vpc ID '${a.vpc_id}' does not exist`); if (all(s, "aws_security_group").some((x) => x.attrs.vpc_id === a.vpc_id && x.attrs.name === a.name && x.addr !== it.addr)) return err(`creating Security Group (${a.name})`, "EC2: CreateSecurityGroup", 400, `api error InvalidGroup.Duplicate: The security group '${a.name}' already exists for VPC '${a.vpc_id}'`); return { secs: 2 }; },
    aws_vpc_security_group_ingress_rule: (s, it, a) => sgRule(s, it, a, "ingress"),
    aws_vpc_security_group_egress_rule: (s, it, a) => sgRule(s, it, a, "egress"),
    // ---- certificates, DNS, load balancing
    aws_acm_certificate: (s, it, a) => {
      if (!a.domain_name) return { err: 'one of `certificate_body,domain_name,private_key` must be specified' };
      const names = [a.domain_name, ...(a.subject_alternative_names || [])];
      for (const n of names) if (!/^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/i.test(n)) return err("requesting ACM Certificate", "ACM: RequestCertificate", 400, `ValidationException: 1 validation error detected: Value '${n}' at 'domainName' failed to satisfy constraint`);
      s.aws.acm[it.out.arn] = { domain: a.domain_name, sans: a.subject_alternative_names || [], status: "PENDING_VALIDATION", dvo: it.out.domain_validation_options, region: it.region, method: a.validation_method || "NONE" };
      return { secs: 6 };
    },
    aws_route53_record: (s, it, a) => {
      const z = zoneById(s, a.zone_id); if (!z) return err("creating Route 53 Record", "Route 53: ChangeResourceRecordSets", 404, `NoSuchHostedZone: No hosted zone found with ID: ${a.zone_id}`);
      const fq = it.out.fqdn; if (!(fq === z[0] || fq.endsWith("." + z[0]))) return err("creating Route 53 Record", "Route 53: ChangeResourceRecordSets", 400, `InvalidChangeBatch: [RRSet with DNS name ${fq}. is not permitted in zone ${z[0]}.]`);
      const key = `${fq}|${a.type}`; const ex = z[1].records[key];
      if (ex && ex.owner !== it.addr && !a.allow_overwrite) return err("creating Route 53 Record", "Route 53: ChangeResourceRecordSets", 400, `InvalidChangeBatch: [Tried to create resource record set [name='${fq}.', type='${a.type}'] but it already exists]`);
      if (!a.alias && !(a.records || []).length) return { err: 'one of `alias,records` must be specified' };
      if (a.alias && a.ttl != null) return { err: '"ttl": conflicts with alias' };
      z[1].records[key] = { name: fq, type: a.type, ttl: a.ttl, values: a.records || null, alias: a.alias ? { name: a.alias[0].name, zone_id: a.alias[0].zone_id, evaluate: a.alias[0].evaluate_target_health } : null, owner: it.addr };
      return { secs: 31 };
    },
    aws_acm_certificate_validation: (s, it, a) => {
      const c = s.aws.acm[a.certificate_arn]; if (!c) return err("waiting for ACM Certificate", "ACM: DescribeCertificate", 400, `ResourceNotFoundException: Could not find certificate ${a.certificate_arn}.`);
      if (c.method !== "DNS") return { err: `validation_record_fqdns is not valid for ${c.method} validation` };
      const want = (c.dvo || []).map((d) => ({ d, fq: d.resource_record_name.replace(/\.$/, "") }));
      if (a.validation_record_fqdns) { const given = a.validation_record_fqdns.map((x) => String(x).replace(/\.$/, "")); const missing = want.filter((w) => !given.includes(w.fq)); if (missing.length) return { err: `${missing.length} error${missing.length > 1 ? "s" : ""} occurred:\n${missing.map((m) => `\t* missing ${m.d.domain_name} DNS validation record: ${m.fq}`).join("\n")}` }; }
      const published = (w) => Object.values(s.aws.route53).some((z) => { const r = z.records[`${w.fq}|CNAME`]; return r && (r.values || []).some((v) => v.replace(/\.$/, "") === w.d.resource_record_value.replace(/\.$/, "")) && OD.zoneServes(s, z, w.fq); });
      if (!want.every(published)) return { err: `waiting for ACM Certificate (${a.certificate_arn}) to be issued: timeout while waiting for state to become 'ISSUED' (last state: 'PENDING_VALIDATION', timeout: 1h15m0s)\n\n(ACM checks DNS for the validation CNAME records. They aren't all published in a zone that's live on the internet.)`, secs: 4500 };
      c.status = "ISSUED"; c.issued = s.tick || 0;
      return { secs: 47 };
    },
    aws_lb: (s, it, a) => {
      const n = it.out.name; if (n.length > 32 || !/^[A-Za-z0-9-]+$/.test(n) || /^-|-$/.test(n) || /^internal-/.test(n)) return { err: `"name" cannot be longer than 32 characters: "${n}"`.replace(/cannot be longer than 32 characters/, n.length > 32 ? "cannot be longer than 32 characters" : "can only contain alphanumeric characters and hyphens") };
      const subs = (a.subnets || []).map((id) => find(s, "aws_subnet", id));
      if (subs.some((x) => !x)) return err(`creating ELBv2 application Load Balancer (${n})`, "Elastic Load Balancing v2: CreateLoadBalancer", 400, `SubnetNotFound: One or more subnets ('${(a.subnets || []).join("', '")}') not found`);
      if ((a.load_balancer_type || "application") === "application" && new Set(subs.map((x) => x.out.availability_zone)).size < 2) return err(`creating ELBv2 application Load Balancer (${n})`, "Elastic Load Balancing v2: CreateLoadBalancer", 400, "ValidationError: At least two subnets in two different Availability Zones must be specified");
      for (const sg of a.security_groups || []) if (!find(s, "aws_security_group", sg)) return err(`creating ELBv2 application Load Balancer (${n})`, "Elastic Load Balancing v2: CreateLoadBalancer", 400, `InvalidConfigurationRequest: One or more security groups are invalid`);
      if (!a.internal && subs.length && subs.some((x) => !subnetRoute(s, x).igw)) it._warn = "not public";
      if (!s.aws.iam.slr.elb) { if (s.host === "runner" && !OD.awsAllowed(s, "iam:CreateServiceLinkedRole", `arn:aws:iam::${OD.ACCT}:role/aws-service-role/elasticloadbalancing.amazonaws.com/AWSServiceRoleForElasticLoadBalancing`)) return err(`creating ELBv2 application Load Balancer (${n})`, "Elastic Load Balancing v2: CreateLoadBalancer", 400, "AccessDenied: User is not authorized to perform: iam:CreateServiceLinkedRole on resource: AWSServiceRoleForElasticLoadBalancing"); s.aws.iam.slr.elb = true; }
      return { secs: 183, long: true };
    },
    aws_lb_target_group: (s, it, a) => { const n = it.out.name; if (n.length > 32) return { err: `"name" cannot be longer than 32 characters: "${n}"` }; if ((a.target_type || "instance") !== "lambda" && !a.vpc_id) return { err: `vpc_id is required for target_type ${a.target_type || "instance"}` }; if (a.vpc_id && !find(s, "aws_vpc", a.vpc_id)) return err(`creating ELBv2 Target Group (${n})`, "Elastic Load Balancing v2: CreateTargetGroup", 400, `ValidationError: The VPC ID '${a.vpc_id}' is not found`); return { secs: 1 }; },
    aws_lb_listener: (s, it, a) => {
      const lb = find(s, "aws_lb", a.load_balancer_arn); if (!lb) return err("creating ELBv2 Listener", "Elastic Load Balancing v2: CreateListener", 400, `LoadBalancerNotFound: One or more load balancers not found`);
      const proto = a.protocol || "HTTP";
      if (all(s, "aws_lb_listener").some((x) => x.attrs.load_balancer_arn === a.load_balancer_arn && Number(x.attrs.port) === Number(a.port) && x.addr !== it.addr)) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, "DuplicateListener: A listener already exists on this port for this load balancer");
      if (proto === "HTTPS") {
        if (!a.certificate_arn) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, "ValidationError: A certificate must be specified for HTTPS listeners");
        const c = s.aws.acm[a.certificate_arn]; if (!c) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, `CertificateNotFound: Certificate '${a.certificate_arn}' not found`);
        if (c.status !== "ISSUED") return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, `UnsupportedCertificate: The certificate '${a.certificate_arn}' must have a fully-qualified domain name, a supported signature, and a supported key size.\n\n(The certificate is still PENDING_VALIDATION. The listener has to wait until ACM has issued it.)`);
        if (c.region !== it.region) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, `CertificateNotFound: Certificate '${a.certificate_arn}' not found (it's in ${c.region}; a load balancer can only use certificates from its own region)`);
      }
      for (const d of a.default_action || []) if (d.type === "forward") { const tg = find(s, "aws_lb_target_group", d.target_group_arn); if (!tg) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, `TargetGroupNotFound: Target groups '${d.target_group_arn}' not found`); if (tg.attrs.vpc_id && lb.attrs.subnets && find(s, "aws_subnet", lb.attrs.subnets[0]) && find(s, "aws_subnet", lb.attrs.subnets[0]).attrs.vpc_id !== tg.attrs.vpc_id) return err(`creating ELBv2 Listener (${lb.out.arn})`, "Elastic Load Balancing v2: CreateListener", 400, "ValidationError: The target group and load balancer must be in the same VPC"); }
      return { secs: 1 };
    },
    // ---- ECS + logs
    aws_cloudwatch_log_group: (s, it, a) => { if (s.aws.logs[a.name] && s.aws.logs[a.name].owner !== it.addr) return err(`creating CloudWatch Logs Log Group (${a.name})`, "CloudWatch Logs: CreateLogGroup", 400, "ResourceAlreadyExistsException: The specified log group already exists"); const ok7 = [0, 1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653]; if (a.retention_in_days != null && !ok7.includes(Number(a.retention_in_days))) return { err: `expected retention_in_days to be one of [${ok7.join(" ")}], got ${a.retention_in_days}` }; s.aws.logs[a.name] = { ...(s.aws.logs[a.name] || { streams: {} }), retention: a.retention_in_days || null, owner: it.addr, region: it.region }; return { secs: 1 }; },
    aws_ecs_cluster: (s, it, a) => { s.aws.ecs.clusters = s.aws.ecs.clusters || {}; s.aws.ecs.clusters[a.name] = { arn: it.out.arn, insights: ((a.setting || []).find((x) => x.name === "containerInsights") || {}).value || "disabled" }; return { secs: 11 }; },
    aws_ecs_task_definition: (s, it, a) => {
      let defs; try { defs = JSON.parse(a.container_definitions); } catch { return { err: `ECS Task Definition container_definitions is invalid: Error decoding JSON: invalid character` }; }
      if (!Array.isArray(defs) || !defs.length) return err(`creating ECS Task Definition (${a.family})`, "ECS: RegisterTaskDefinition", 400, "ClientException: Container list cannot be empty.");
      const fargate = (a.requires_compatibilities || []).includes("FARGATE");
      const bad = (m) => err(`creating ECS Task Definition (${a.family})`, "ECS: RegisterTaskDefinition", 400, `ClientException: ${m}`);
      if (fargate && (a.network_mode || "bridge") !== "awsvpc") return bad("Fargate only supports network mode 'awsvpc'.");
      if (fargate && (!a.cpu || !a.memory)) return bad("Fargate requires that 'cpu' be defined at the task level.");
      if (fargate && !(FARGATE[Number(a.cpu)] || []).includes(Number(a.memory))) return bad(`No Fargate configuration exists for given values: ${a.cpu} CPU, ${a.memory} memory. See the Amazon ECS documentation for the valid values.`);
      for (const d of defs) {
        if (!d.name || !d.image) return bad("Container.name should not be null or empty. / Container.image should not be null or empty.");
        for (const pm of d.portMappings || []) if (a.network_mode === "awsvpc" && pm.hostPort != null && Number(pm.hostPort) !== Number(pm.containerPort)) return bad("When networkMode=awsvpc, the host ports and container ports in port mappings must match.");
        const lg = d.logConfiguration; if (lg && lg.logDriver === "awslogs" && fargate && !a.execution_role_arn) return bad("Fargate requires task definition to have execution role ARN to support log driver awslogs.");
        if (/\.dkr\.ecr\./.test(d.image) && fargate && !a.execution_role_arn) return bad("Fargate requires task definition to have execution role ARN to support ECR images.");
      }
      for (const r of [a.execution_role_arn, a.task_role_arn].filter(Boolean)) if (!s.aws.iam.roles[roleName(r)]) return bad(`Role is not valid: ${r}`);
      const list = (s.aws.ecs.taskdefs[a.family] = s.aws.ecs.taskdefs[a.family] || []);
      const rev = it.out.revision; if (!list.some((x) => x.rev === rev)) list.push({ rev, hash: OD.hash(JSON.stringify(a)), attrs: OD.clone(a), status: "ACTIVE", arn: it.out.arn });
      else list.find((x) => x.rev === rev).status = "ACTIVE";
      return { secs: 1 };
    },
    aws_ecs_service: (s, it, a, ctx) => {
      const n = a.name, bad = (code, m) => err(`creating ECS Service (${n})`, "ECS: CreateService", 400, `${code}: ${m}`);
      const cl = Object.values(s.aws.ecs.clusters || {}).find((c) => c.arn === a.cluster || roleName(c.arn) === a.cluster); if (!cl) return bad("ClusterNotFoundException", "Cluster not found.");
      const td = taskDefOf(s, a.task_definition); if (!td) return bad("InvalidParameterException", `TaskDefinition not found.`);
      if (ctx.first && Object.values(s.aws.ecs.services).some((x) => x.name === n && x.cluster === cl.arn && x.status === "ACTIVE" && x.addr !== it.addr)) return bad("InvalidParameterException", "Creation of service was not idempotent.");
      if (td.attrs.network_mode === "awsvpc" && !(a.network_configuration || []).length) return bad("InvalidParameterException", "Network Configuration must be provided when networkMode 'awsvpc' is specified.");
      const nc = (a.network_configuration || [])[0] || {};
      for (const id of nc.subnets || []) if (!find(s, "aws_subnet", id)) return bad("InvalidParameterException", `Error retrieving subnet information for [${id}]: The subnet ID '${id}' does not exist (Service: AmazonEC2; Status Code: 400; Error Code: InvalidSubnetID.NotFound)`);
      for (const id of nc.security_groups || []) if (!find(s, "aws_security_group", id)) return bad("InvalidParameterException", `Error retrieving security group information for [${id}]: The security group '${id}' does not exist`);
      const defs = JSON.parse(td.attrs.container_definitions);
      for (const lb of a.load_balancer || []) {
        const tg = find(s, "aws_lb_target_group", lb.target_group_arn); if (!tg) return bad("InvalidParameterException", `Unable to assume role and validate the specified targetGroupArn. Please verify that the ECS service role being passed has the proper permissions.`);
        if (!all(s, "aws_lb_listener").some((l) => (l.attrs.default_action || []).some((d) => d.target_group_arn === tg.out.arn))) return bad("InvalidParameterException", `The target group with targetGroupArn ${tg.out.arn} does not have an associated load balancer.`);
        if (td.attrs.network_mode === "awsvpc" && (tg.attrs.target_type || "instance") !== "ip") return bad("InvalidParameterException", `The provided target group ${tg.out.arn} has target type instance, which is incompatible with the awsvpc network mode specified in the task definition.`);
        const c = defs.find((d) => d.name === lb.container_name); if (!c) return bad("InvalidParameterException", `The container ${lb.container_name} does not exist in the task definition.`);
        if (!(c.portMappings || []).some((p) => Number(p.containerPort) === Number(lb.container_port))) return bad("InvalidParameterException", `The container ${lb.container_name} did not have a container port ${lb.container_port} defined.`);
      }
      if (!s.aws.iam.slr.ecs) { if (s.host === "runner" && !OD.awsAllowed(s, "iam:CreateServiceLinkedRole", `arn:aws:iam::${OD.ACCT}:role/aws-service-role/ecs.amazonaws.com/AWSServiceRoleForECS`)) return bad("InvalidParameterException", "Unable to assume the service linked role. Please verify that the ECS service linked role exists."); s.aws.iam.slr.ecs = true; }
      const prev = s.aws.ecs.services[it.out.arn];
      s.aws.ecs.services[it.out.arn] = { name: n, arn: it.out.arn, cluster: cl.arn, taskDef: td.arn, desired: Number(a.desired_count ?? 0), lb: a.load_balancer || [], net: nc, status: "ACTIVE", addr: it.addr, created: prev ? prev.created : s.tick || 0, deployedAt: s.tick || 0, history: [...((prev && prev.history) || []), td.arn].slice(-10) };
      OD.note(s, "ecs-service-deployed");
      return { secs: ctx.first ? 2 : 1 };
    },
  };
  const ctx0 = () => false;
  function sgRule(s, it, a, dir) {
    const g = find(s, "aws_security_group", a.security_group_id); if (!g) return err(`creating VPC Security Group ${dir === "ingress" ? "Ingress" : "Egress"} Rule`, `EC2: AuthorizeSecurityGroup${dir === "ingress" ? "Ingress" : "Egress"}`, 400, `api error InvalidGroup.NotFound: The security group '${a.security_group_id}' does not exist`);
    const src = ["cidr_ipv4", "cidr_ipv6", "prefix_list_id", "referenced_security_group_id"].filter((k) => a[k] != null);
    if (src.length !== 1) return { err: `Invalid combination of arguments\n\n"${src[0] || "cidr_ipv4"}": one of \`cidr_ipv4,cidr_ipv6,prefix_list_id,referenced_security_group_id\` must be specified${src.length > 1 ? " (only one)" : ""}` };
    if (a.referenced_security_group_id && !find(s, "aws_security_group", a.referenced_security_group_id)) return err("creating VPC Security Group Rule", "EC2: AuthorizeSecurityGroupIngress", 400, `api error InvalidGroup.NotFound: The security group '${a.referenced_security_group_id}' does not exist`);
    if (a.ip_protocol !== "-1" && (a.from_port == null || a.to_port == null)) return err("creating VPC Security Group Rule", "EC2: AuthorizeSecurityGroupIngress", 400, "api error InvalidParameterValue: Invalid value 'null' for fromPort/toPort. You must specify both from and to ports with TCP/UDP.");
    const dup = all(s, it.type).find((x) => x.addr !== it.addr && x.attrs.security_group_id === a.security_group_id && x.attrs.ip_protocol === a.ip_protocol && x.attrs.from_port === a.from_port && x.attrs.to_port === a.to_port && x.attrs.cidr_ipv4 === a.cidr_ipv4 && x.attrs.referenced_security_group_id === a.referenced_security_group_id);
    if (dup) return err("creating VPC Security Group Rule", `EC2: AuthorizeSecurityGroup${dir === "ingress" ? "Ingress" : "Egress"}`, 400, "api error InvalidPermission.Duplicate: the specified rule already exists");
    return { secs: 1 };
  }
  const taskDefOf = (s, ref) => { const m = /task-definition\/([^:]+)(?::(\d+))?$/.exec(String(ref || "")) || /^([^:/]+)(?::(\d+))?$/.exec(String(ref || "")); if (!m) return null; const list = (s.aws.ecs.taskdefs[m[1]] || []).filter((x) => x.status === "ACTIVE" || m[2]); const t = m[2] ? list.find((x) => x.rev === Number(m[2])) : list[list.length - 1]; return t || null; };
  OD.taskDefOf = taskDefOf;

  const DESTROY = {
    aws_s3_bucket: (s, it, a) => { const b = s.aws.s3[a.bucket]; if (b && (Object.keys(b.objects).length || b.versions) && !a.force_destroy) return err(`deleting S3 Bucket (${a.bucket})`, "S3: DeleteBucket", 409, "BucketNotEmpty: The bucket you tried to delete is not empty. You must delete all versions in the bucket."); delete s.aws.s3[a.bucket]; return { secs: 1 }; },
    aws_s3_bucket_versioning: (s, it, a) => { if (s.aws.s3[a.bucket]) s.aws.s3[a.bucket].versioning = "Suspended" === "x"; return { secs: 1 }; },
    aws_s3_bucket_public_access_block: (s, it, a) => { if (s.aws.s3[a.bucket]) s.aws.s3[a.bucket].publicBlock = false; return { secs: 1 }; },
    aws_s3_bucket_policy: (s, it, a) => { if (s.aws.s3[a.bucket]) delete s.aws.s3[a.bucket].policy; return { secs: 1 }; },
    aws_ecr_repository: (s, it, a) => { const r = s.aws.ecr[a.name]; if (r && Object.keys(r.images).length && !a.force_delete) return err(`deleting ECR Repository (${a.name})`, "ECR: DeleteRepository", 400, `RepositoryNotEmptyException: The repository with name '${a.name}' in registry with id '${OD.ACCT}' cannot be deleted because it still contains images`); delete s.aws.ecr[a.name]; return { secs: 1 }; },
    aws_iam_role: (s, it, a) => { const n = it.out.name || a.name; const r = s.aws.iam.roles[n]; if (r && ((r.attached || []).length || Object.keys(r.inline || {}).length) && !a.force_detach_policies) return err(`deleting IAM Role (${n})`, "IAM: DeleteRole", 409, "DeleteConflict: Cannot delete entity, must detach all policies first."); delete s.aws.iam.roles[n]; return { secs: 1 }; },
    aws_iam_role_policy: (s, it, a) => { const r = s.aws.iam.roles[roleName(a.role)]; if (r) delete r.inline[it.out.name || a.name]; return { secs: 1 }; },
    aws_iam_role_policy_attachment: (s, it, a) => { const r = s.aws.iam.roles[roleName(a.role)]; if (r) r.attached = (r.attached || []).filter((x) => x !== a.policy_arn); return { secs: 1 }; },
    aws_iam_policy: (s, it) => { delete (s.aws.iam.policies || {})[it.out.arn]; return { secs: 1 }; },
    aws_iam_openid_connect_provider: (s, it, a) => { for (const k of Object.keys(s.aws.iam.oidc)) if (s.aws.iam.oidc[k].url === String(a.url).replace(/^https:\/\//, "")) delete s.aws.iam.oidc[k]; return { secs: 1 }; },
    aws_eks_addon: (s, it, a) => { if (s.aws.eks && s.aws.eks.extraAddons) delete s.aws.eks.extraAddons[a.addon_name]; return { secs: 20 }; },
    helm_release: (s, it, a) => (OD.helmUninstall ? OD.helmUninstall(s, a) : { secs: 1 }),
    aws_vpc: (s, it) => { const id = it.out.id; const deps = ["aws_subnet", "aws_internet_gateway", "aws_security_group", "aws_route_table"].flatMap((t) => all(s, t).filter((x) => x.attrs.vpc_id === id)); const foreign = (s.aws.elbs || []).filter((x) => !x.terraform && !(x.deleting && x.deleting <= OD.now(s))); if (deps.length || (foreign.length && s.aws.vpc && s.aws.vpc.id === id)) return err(`deleting EC2 VPC (${id})`, "EC2: DeleteVpc", 400, `api error DependencyViolation: The vpc '${id}' has dependencies and cannot be deleted.`); return { secs: 1 }; },
    aws_subnet: (s, it) => { const id = it.out.id; const used = all(s, "aws_lb").some((l) => (l.attrs.subnets || []).includes(id)) || all(s, "aws_nat_gateway").some((n) => n.attrs.subnet_id === id) || Object.values(s.aws.ecs.services).some((x) => x.status === "ACTIVE" && x.desired > 0 && (x.net.subnets || []).includes(id)); if (used) return err(`deleting EC2 Subnet (${id})`, "EC2: DeleteSubnet", 400, `api error DependencyViolation: The subnet '${id}' has dependencies and cannot be deleted.`); return { secs: 1 }; },
    aws_internet_gateway: (s, it, a) => { const id = it.out.id; const mapped = all(s, "aws_nat_gateway").some((n) => { const sub = find(s, "aws_subnet", n.attrs.subnet_id); return sub && sub.attrs.vpc_id === a.vpc_id; }); if (mapped) return { err: `detaching EC2 Internet Gateway (${id}) from VPC (${a.vpc_id}): operation error EC2: DetachInternetGateway, https response error StatusCode: 400, api error DependencyViolation: Network ${a.vpc_id} has some mapped public address(es). Please unmap those public address(es) before detaching the gateway.`, secs: 900, hang: true }; return { secs: 1 }; },
    aws_eip: (s, it) => { if (all(s, "aws_nat_gateway").some((n) => n.attrs.allocation_id === it.out.id)) return err(`releasing EC2 EIP (${it.out.id})`, "EC2: ReleaseAddress", 400, `api error InvalidIPAddress.InUse: Address ${it.out.public_ip} is in use.`); return { secs: 1 }; },
    aws_nat_gateway: () => ({ secs: 61 }),
    aws_route_table: (s, it) => { if (all(s, "aws_route_table_association").some((x) => x.attrs.route_table_id === it.out.id)) return err(`deleting Route Table (${it.out.id})`, "EC2: DeleteRouteTable", 400, `api error DependencyViolation: The routeTable '${it.out.id}' has dependencies and cannot be deleted.`); return { secs: 1 }; },
    aws_security_group: (s, it) => { const id = it.out.id; const usedBy = all(s, "aws_lb").some((l) => (l.attrs.security_groups || []).includes(id)) || Object.values(s.aws.ecs.services).some((x) => x.status === "ACTIVE" && x.desired > 0 && (x.net.security_groups || []).includes(id)) || all(s, "aws_vpc_security_group_ingress_rule").concat(all(s, "aws_vpc_security_group_egress_rule")).some((r) => r.attrs.referenced_security_group_id === id && r.attrs.security_group_id !== id); if (usedBy) return { err: `deleting Security Group (${id}): operation error EC2: DeleteSecurityGroup, https response error StatusCode: 400, api error DependencyViolation: resource ${id} has a dependent object`, secs: 900, hang: true }; return { secs: 1 }; },
    aws_acm_certificate: (s, it) => { if (all(s, "aws_lb_listener").some((l) => l.attrs.certificate_arn === it.out.arn)) return err(`deleting ACM Certificate (${it.out.arn})`, "ACM: DeleteCertificate", 400, `ResourceInUseException: Certificate ${it.out.arn} in account ${OD.ACCT} is in use.`); delete s.aws.acm[it.out.arn]; return { secs: 1 }; },
    aws_acm_certificate_validation: () => ({ secs: 0 }),
    aws_route53_record: (s, it, a) => { const z = zoneById(s, a.zone_id); if (z) delete z[1].records[`${it.out.fqdn}|${a.type}`]; return { secs: 31 }; },
    aws_lb: (s, it) => { if (all(s, "aws_lb_listener").some((l) => l.attrs.load_balancer_arn === it.out.arn)) return err(`deleting ELBv2 Load Balancer (${it.out.arn})`, "Elastic Load Balancing v2: DeleteLoadBalancer", 400, "ResourceInUse: Load balancer has listeners"); return { secs: 3 }; },
    aws_lb_target_group: (s, it) => { if (all(s, "aws_lb_listener").some((l) => (l.attrs.default_action || []).some((d) => d.target_group_arn === it.out.arn))) return err(`deleting ELBv2 Target Group (${it.out.arn})`, "Elastic Load Balancing v2: DeleteTargetGroup", 400, `ResourceInUse: Target group '${it.out.arn}' is currently in use by a listener or a rule`); return { secs: 1 }; },
    aws_cloudwatch_log_group: (s, it, a) => { if (!a.skip_destroy) delete s.aws.logs[a.name]; return { secs: 1 }; },
    aws_ecs_cluster: (s, it, a) => { if (Object.values(s.aws.ecs.services).some((x) => x.cluster === it.out.arn && x.status === "ACTIVE")) return err(`deleting ECS Cluster (${it.out.arn})`, "ECS: DeleteCluster", 400, "ClusterContainsServicesException: The Cluster cannot be deleted while Services are active."); delete (s.aws.ecs.clusters || {})[a.name]; return { secs: 1 }; },
    aws_ecs_task_definition: (s, it, a) => { if (a.skip_destroy) return { secs: 0 }; const t = (s.aws.ecs.taskdefs[a.family] || []).find((x) => x.arn === it.out.arn); if (t) t.status = "INACTIVE"; return { secs: 0 }; },
    aws_ecs_service: (s, it) => { const x = s.aws.ecs.services[it.out.arn]; if (x) { x.status = "INACTIVE"; x.desired = 0; } return { secs: 33 }; },
  };

  // ---- registry modules (EKS track): VPC, EKS and IRSA, as one unit each
  function applyModule(s, it, ctx) {
    const A = s.aws, a = it.attrs;
    if (it.mod === "vpc") {
      A.vpc = { id: it.out.vpc_id, cidr: a.cidr, azs: a.azs || [], private: (a.private_subnets || []).map((c, i) => ({ id: it.out.private_subnets[i], cidr: c, tags: a.private_subnet_tags || {} })), public: (a.public_subnets || []).map((c, i) => ({ id: it.out.public_subnets[i], cidr: c, tags: a.public_subnet_tags || {} })), nat: !!a.enable_nat_gateway, singleNat: !!a.single_nat_gateway, dnsHostnames: a.enable_dns_hostnames !== false, tags: a.tags || {}, name: a.name };
      for (const z of a.azs || []) if (!String(z).startsWith(it.region)) return { err: `creating EC2 Subnet: operation error EC2: CreateSubnet, https response error StatusCode: 400, api error InvalidParameterValue: Value (${z}) for parameter availabilityZone is invalid. Subnets can currently only be created in the following availability zones: ${it.region}a, ${it.region}b, ${it.region}c.`, partial: true };
      return { secs: a.enable_nat_gateway ? 104 : 12 };
    }
    if (it.mod === "eks") {
      const v = String(a.kubernetes_version || ""), minor = Number((/^1\.(\d+)$/.exec(v) || [])[1]);
      if (v && !(minor >= 31 && minor <= 37)) return { err: `creating EKS Cluster (${a.name}): operation error EKS: CreateCluster, https response error StatusCode: 400, InvalidParameterException: unsupported Kubernetes version ${v}` };
      if (!A.vpc || a.vpc_id !== A.vpc.id) return { err: `creating EKS Cluster (${a.name}): InvalidParameterException: The subnet ID or VPC ID isn't valid. Create the VPC first (module.vpc) and pass module.vpc.vpc_id / module.vpc.private_subnets.` };
      const allS = [...A.vpc.private, ...A.vpc.public], subs = (a.subnet_ids || []).map((id) => allS.find((x) => x.id === id)).filter(Boolean);
      if (subs.length < 2) return { err: `creating EKS Cluster (${a.name}): InvalidParameterException: Subnets specified must be in at least two different AZs` };
      const ngs = Object.entries(a.eks_managed_node_groups || {}), onPrivate = subs.every((x) => A.vpc.private.includes(x));
      if (ngs.length && onPrivate && !A.vpc.nat) return { err: `waiting for EKS Node Group (${a.name}:${ngs[0][0]}) create: unexpected state 'CREATE_FAILED', wanted target 'ACTIVE'. last error: NodeCreationFailure: Instances failed to join the kubernetes cluster\n\n(Nodes in private subnets need a NAT gateway to reach the internet and the EKS API. Is enable_nat_gateway = true in the VPC?)`, partial: true };
      const prev = A.eks || {};
      A.eks = { name: a.name, version: v || "1.34", endpoint: it.out.cluster_endpoint, oidc: it.out.oidc_provider, oidcArn: it.out.oidc_provider_arn, adminAccess: !!a.enable_cluster_creator_admin_permissions || Object.keys(a.access_entries || {}).length > 0, irsa: a.enable_irsa !== false, publicEndpoint: !!a.endpoint_public_access, subnets: subs.map((x) => x.id), onPrivate, addons: { ...Object.fromEntries(Object.entries(a.addons || {}).map(([k, x]) => [k, { role: (x && x.service_account_role_arn) || null, beforeCompute: !!(x && x.before_compute) }])) }, nodeGroups: ngs.map(([k, g]) => ({ name: k, instance: (g.instance_types || ["m6i.large"])[0], min: g.min_size ?? 1, max: g.max_size ?? 3, desired: g.desired_size ?? g.min_size ?? 2, ami: g.ami_type || "AL2023_x86_64_STANDARD", capacity: g.capacity_type || "ON_DEMAND" })) };
      if (prev.extraAddons) A.eks.extraAddons = prev.extraAddons;
      A.eks._createdTick = prev.name ? prev._createdTick : s.tick;
      A.iam.oidc[it.out.oidc_provider_arn] = { url: it.out.oidc_provider, clients: ["sts.amazonaws.com"], eks: true };
      if (OD.k8sClusterCreated) OD.k8sClusterCreated(s, !prev.name);
      return { secs: prev.name ? 30 : 561, long: !prev.name };
    }
    if (it.mod === "irsa") {
      const name = a.name || a.role_name, sa = [];
      for (const p of Object.values(a.oidc_providers || {})) for (const x of p.namespace_service_accounts || []) sa.push({ provider: p.provider_arn, sa: x });
      const pol = [];
      if (a.attach_cert_manager_policy) pol.push({ kind: "cert-manager", zones: a.cert_manager_hosted_zone_arns || ["arn:aws:route53:::hostedzone/*"] });
      if (a.attach_external_dns_policy) pol.push({ kind: "external-dns", zones: a.external_dns_hosted_zone_arns || ["arn:aws:route53:::hostedzone/*"] });
      if (a.attach_ebs_csi_policy) pol.push({ kind: "ebs-csi" });
      if (a.attach_load_balancer_controller_policy) pol.push({ kind: "lbc" });
      for (const arn of Object.values(a.policies || a.role_policy_arns || {})) pol.push({ kind: "arn", arn });
      A.iam.roles[name] = { arn: it.out.arn, irsa: sa, policies: pol, trust: null, managed: true };
      return { secs: 2 };
    }
    return { secs: 1 };
  }
  function destroyModule(s, u) {
    const A = s.aws, cur = u.entries[0].cur || {};
    if (cur.mod === "vpc") {
      const lbs = (A.elbs || []).filter((x) => !x.terraform && !(x.deleting && x.deleting <= OD.now(s)));
      if (lbs.length) { if (A.vpc) A.vpc.nat = false; return { err: `deleting EC2 VPC (${A.vpc && A.vpc.id}): operation error EC2: DeleteVpc, https response error StatusCode: 400, api error DependencyViolation: The vpc '${A.vpc && A.vpc.id}' has dependencies and cannot be deleted.\n\n(Something Terraform didn't create is still inside the VPC: the load balancer that Kubernetes made for the ingress controller. Destroy the ingress controller first, then the rest.)`, hang: true }; }
      A.vpc = null; return { secs: 61 };
    }
    if (cur.mod === "eks") { A.eks = null; s.k8s.objects = {}; s.k8s.helm = {}; s.k8s.ctxBroken = true; return { secs: 290 }; }
    if (cur.mod === "irsa") { delete A.iam.roles[(cur.modOut && cur.modOut.name) || ""]; return { secs: 1 }; }
    return { secs: 1 };
  }

  // ------------------------------------------------------------------ DNS: is a hosted zone actually live on the internet?
  // A zone answers the internet only if its parent delegates to it (the registrar for myegh.com; myegh.com's NS record for lab.).
  OD.zoneServes = (s, z, name) => { void name; return z.delegated !== false; };
  const resolveDNS = (s, host) => {
    const zones = Object.entries(s.aws.route53).filter(([n]) => host === n || host.endsWith("." + n)).sort((a, b) => b[0].length - a[0].length);
    if (!zones.length) return null;
    const [, z] = zones[0];
    if (z.delegated === false) return { nx: true };
    return z.records[`${host}|A`] || z.records[`${host}|CNAME`] || { nx: true };
  };
  OD.resolveDNS = resolveDNS;
  // ---- DNS time + negative caching (an NXDOMAIN answer is remembered for min(SOA TTL 900, SOA minimum) seconds)
  OD.now = (s) => (s.tick || 0) * 5 + (s.slept || 0);
  const zoneNameFor = (s, host) => Object.keys(s.aws.route53 || {}).filter((n) => host === n || host.endsWith("." + n)).sort((a, b) => b.length - a.length)[0] || null;
  OD.zoneNameFor = zoneNameFor;
  OD.zoneFor = (s, host) => { const n = zoneNameFor(s, host); return n ? s.aws.route53[n] : null; };
  const soaLine = (zn, z) => `${zn}.\t\t900\tIN\tSOA\t${(z.ns || ["ns-1536.awsdns-00.co.uk."])[0]} awsdns-hostmaster.amazon.com. 1 7200 900 1209600 ${z.soaNeg ?? 86400}`;
  OD.dnsLookup = (s, name, type, o = {}) => {
    s.dnsNeg = s.dnsNeg || {};
    const now = OD.now(s), c = s.dnsNeg[name];
    if (c && c.until > now) return { nx: true, cached: true, left: c.until - now, zone: c.zone, ttl: c.ttl };
    const zn = zoneNameFor(s, name); if (!zn) return { nx: true, noZone: true };
    const z = s.aws.route53[zn];
    if (o.challenge) {
      // cert-manager creates the _acme-challenge TXT record and checks it straight away, before Route 53 has finished
      // publishing it: that first lookup says "doesn't exist", and resolvers remember that answer.
      s.dnsAttempts = s.dnsAttempts || {};
      if (!s.dnsAttempts[name]) {
        s.dnsAttempts[name] = now;
        const neg = z.soaNeg ?? 86400, ttl = Math.min(900, neg);
        if (neg > 60) { s.dnsNeg[name] = { until: now + ttl, zone: zn, ttl }; return { nx: true, first: true, left: ttl, zone: zn, ttl }; }
      }
      return { ok: true, txt: true };
    }
    const r = resolveDNS(s, name);
    if (r && !r.nx) return { ok: true, rec: r };
    return { nx: true, zone: zn };
  };
  C.dig = (s, a) => {
    const short = a.includes("+short"); const args = a.filter((x) => !x.startsWith("+") && !x.startsWith("@"));
    const TYPES = /^(A|AAAA|CNAME|TXT|NS|SOA|MX|CAA|ANY)$/i; if (TYPES.test(args[0] || "") && args[1]) args.reverse();
    const name = String(args[0] || "").replace(/\.$/, ""), type = (args[1] || "A").toUpperCase();
    if (!name) return fail("usage: dig [@server] name [type] [+short]");
    const zn = zoneNameFor(s, name), z = zn && s.aws.route53[zn];
    let ans = [], nx = false, auth = null;
    if (z) {
      if (type === "SOA" && name === zn) ans.push(soaLine(zn, z));
      else if (type === "NS" && name === zn) ans.push(...(z.ns || ["ns-1536.awsdns-00.co.uk.", "ns-512.awsdns-00.net.", "ns-0.awsdns-00.com.", "ns-1024.awsdns-00.org."]).map((v) => `${zn}.\t\t172800\tIN\tNS\t${v}`));
      else {
        const c = (s.dnsNeg || {})[name];
        if (c && c.until > OD.now(s)) { nx = true; auth = soaLine(c.zone, s.aws.route53[c.zone] || z).replace("\t900\t", `\t${c.until - OD.now(s)}\t`); }
        else {
          const r = z.records[`${name}|${type}`] || (type === "A" ? z.records[`${name}|CNAME`] : null);
          if (r && r.alias) { const lb = String(r.alias.name).replace(/\.$/, ""); ans.push(`${name}.\t\t60\tIN\tA\t${["52", "18", "3"][0]}.${parseInt(OD.hash(lb).slice(0, 2), 16)}.${parseInt(OD.hash(lb).slice(2, 4), 16)}.${parseInt(OD.hash(lb).slice(4, 6), 16)}`); }
          else if (r) ans.push(...(r.values || []).map((v) => `${name}.\t\t${r.ttl || 300}\tIN\t${r.type}\t${v}`));
          else if (Object.keys(z.records).some((k) => k.startsWith(name + "|"))) auth = soaLine(zn, z);
          else { nx = true; auth = soaLine(zn, z); }
        }
      }
    } else nx = true;
    OD.note(s, "dig");
    if (short) return ok(ans.map((l) => l.split("\t").pop()).join("\n"));
    return ok(`; <<>> DiG 9.10.6 <<>> ${a.join(" ")}\n;; global options: +cmd\n;; Got answer:\n;; ->>HEADER<<- opcode: QUERY, status: ${nx ? "NXDOMAIN" : "NOERROR"}, id: ${parseInt(OD.hash(name), 16) % 65535}\n;; flags: qr rd ra; QUERY: 1, ANSWER: ${ans.length}, AUTHORITY: ${auth ? 1 : 0}, ADDITIONAL: 1\n\n;; QUESTION SECTION:\n;${name}.\t\t\tIN\t${type}\n${ans.length ? "\n;; ANSWER SECTION:\n" + ans.join("\n") + "\n" : ""}${auth ? "\n;; AUTHORITY SECTION:\n" + auth + "\n" : ""}\n;; Query time: 23 msec\n;; SERVER: 8.8.8.8#53(8.8.8.8)\n;; MSG SIZE  rcvd: 128`);
  };
  C.nslookup = (s, a) => { const r = C.dig(s, [a[0], "+short"]); return r.out ? ok(`Server:\t\t8.8.8.8\nAddress:\t8.8.8.8#53\n\nNon-authoritative answer:\nName:\t${a[0]}\nAddress: ${r.out.split("\n")[0]}`) : fail(`Server:\t\t8.8.8.8\nAddress:\t8.8.8.8#53\n\n** server can't find ${a[0]}: NXDOMAIN`, 1); };

  // ------------------------------------------------------------------ ECS runtime: are the tasks healthy, and why not?
  const subnetRoute = (s, sub) => {
    const assoc = all(s, "aws_route_table_association").find((x) => x.attrs.subnet_id === sub.out.id);
    const rt = assoc ? find(s, "aws_route_table", assoc.attrs.route_table_id) : null;
    const routes = rt ? [...(rt.attrs.route || []), ...all(s, "aws_route").filter((r) => r.attrs.route_table_id === rt.out.id).map((r) => ({ cidr_block: r.attrs.destination_cidr_block, gateway_id: r.attrs.gateway_id, nat_gateway_id: r.attrs.nat_gateway_id }))] : [];
    const def = routes.find((r) => r.cidr_block === "0.0.0.0/0");
    const igw = def && def.gateway_id && find(s, "aws_internet_gateway", def.gateway_id);
    let nat = def && def.nat_gateway_id && find(s, "aws_nat_gateway", def.nat_gateway_id);
    if (nat) { const natSub = find(s, "aws_subnet", nat.attrs.subnet_id); if (!natSub || !subnetRoute(s, natSub).igw) nat = null; }
    return { igw: !!igw, nat: !!nat, rt };
  };
  const rulesFor = (s, sgId, dir) => {
    const t = dir === "ingress" ? "aws_vpc_security_group_ingress_rule" : "aws_vpc_security_group_egress_rule";
    const out = all(s, t).filter((r) => r.attrs.security_group_id === sgId).map((r) => ({ proto: r.attrs.ip_protocol, from: r.attrs.from_port, to: r.attrs.to_port, cidr: r.attrs.cidr_ipv4, sg: r.attrs.referenced_security_group_id }));
    const g = find(s, "aws_security_group", sgId);
    if (g) for (const r of g.attrs[dir] || []) out.push({ proto: r.protocol, from: r.from_port, to: r.to_port, cidr: (r.cidr_blocks || [])[0], sg: (r.security_groups || [])[0] });
    return out;
  };
  const portOk = (r, port) => r.proto === "-1" || r.proto === "all" || ((r.proto === "tcp" || r.proto === "6") && Number(r.from) <= port && port <= Number(r.to));
  const sgAllows = (s, sgIds, dir, port, peer) => sgIds.some((id) => rulesFor(s, id, dir).some((r) => portOk(r, port) && (peer.cidr ? r.cidr === "0.0.0.0/0" || (r.cidr && peer.cidr === r.cidr) : peer.sgs ? r.cidr === "0.0.0.0/0" || (r.cidr && /^10\./.test(r.cidr)) || peer.sgs.includes(r.sg) : r.cidr === "0.0.0.0/0")));
  OD.sgAllows = sgAllows;

  // The memos container, given its image and task-definition environment.
  OD.memosRuntime = (s, image, env) => {
    const img = OD.imageFromRegistry ? OD.imageFromRegistry(s, image) : null;
    if (!img) return { port: 8081, arch: "amd64", crash: null, logs: [], frontend: true };
    const r = OD.imageBoot(s, img, env || {});
    return { port: r.port, arch: img.arch === "multi" ? "multi" : img.arch || "amd64", crash: r.crash, logs: r.logs || [], img, frontend: r.frontend !== false };
  };

  OD.ecsServiceState = (s, svc) => {
    const out = { svc, running: 0, desired: svc.desired, pending: 0, problems: [], targets: [], events: [] };
    if (svc.status !== "ACTIVE" || !svc.desired) return out;
    const td = taskDefOf(s, svc.taskDef); if (!td) { out.problems.push({ code: "TaskDefinitionInactive", msg: "the task definition is inactive" }); return out; }
    const a = td.attrs, defs = JSON.parse(a.container_definitions), c = defs.find((d) => d.essential !== false) || defs[0];
    const fail = (code, msg, extra = {}) => { out.problems.push({ code, msg, ...extra }); out.stopped = msg; return out; };
    const subs = (svc.net.subnets || []).map((id) => find(s, "aws_subnet", id)).filter(Boolean);
    const sgs = svc.net.security_groups || [];
    const publicIp = !!svc.net.assign_public_ip;
    const canInternet = subs.length && subs.every((x) => { const r = subnetRoute(s, x); return r.nat || (r.igw && publicIp); });
    const egress443 = sgAllows(s, sgs, "egress", 443, { cidr: "0.0.0.0/0" });
    const execRole = a.execution_role_arn && s.aws.iam.roles[roleName(a.execution_role_arn)];
    const execOk = execRole && roleStatements(s, execRole).length && allows(roleStatements(s, execRole), "ecr:GetAuthorizationToken", "*", { "aws:RequestedRegion": OD.REGION });
    const img = String(c.image), m = /^(\d{12})\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com\/([^:@]+)(?::([^@]+))?(?:@(.+))?$/.exec(img);
    const ip = `52.${OD.REGION === "eu-west-1" ? 31 : 56}.${parseInt(OD.hash(img).slice(0, 2), 16)}.${parseInt(OD.hash(img).slice(2, 4), 16)}`;
    if (m || /\./.test(img.split("/")[0]) || !/\./.test(img.split("/")[0])) {
      if (!canInternet || !egress443) return fail("ResourceInitializationError", `ResourceInitializationError: unable to pull secrets or registry auth: The task cannot pull registry auth from Amazon ECR: There is a connection issue between the task and Amazon ECR. Check your task network configuration. RequestError: send request failed caused by: Post "https://api.ecr.${OD.REGION}.amazonaws.com/": dial tcp ${ip}:443: i/o timeout`, { why: !canInternet ? "route" : "egress" });
    }
    if (m) {
      if (!execOk) return fail("ResourceInitializationError", `ResourceInitializationError: unable to pull secrets or registry auth: The task cannot pull registry auth from Amazon ECR: There is a connection issue between the task and Amazon ECR. Check your task network configuration. operation error ECR: GetAuthorizationToken, https response error StatusCode: 400, RequestID: ${reqId(img)}, api error AccessDeniedException: User: arn:aws:sts::${OD.ACCT}:assumed-role/${execRole ? roleName(a.execution_role_arn) : "(none)"}/${HEXT(svc.arn)} is not authorized to perform: ecr:GetAuthorizationToken on resource: * because no identity-based policy allows the ecr:GetAuthorizationToken action`, { why: "execrole" });
      const repo = s.aws.ecr[m[3]], tag = m[4] || "latest";
      if (!repo || m[2] !== (repo.region || OD.REGION) || !repo.images[tag]) return fail("CannotPullContainerError", `CannotPullContainerError: pull image manifest has been retried 7 time(s): failed to resolve ref ${m[1]}.dkr.ecr.${m[2]}.amazonaws.com/${m[3]}:${tag}: ${m[1]}.dkr.ecr.${m[2]}.amazonaws.com/${m[3]}:${tag}: not found`, { why: "image", tag });
    }
    const lg = c.logConfiguration && c.logConfiguration.logDriver === "awslogs" ? c.logConfiguration.options || {} : null;
    if (lg && (!s.aws.logs[lg["awslogs-group"]] || (lg["awslogs-region"] && lg["awslogs-region"] !== (s.aws.logs[lg["awslogs-group"]].region || OD.REGION)))) return fail("ResourceInitializationError", `ResourceInitializationError: failed to validate logger args: create stream has been retried 1 times: failed to create Cloudwatch log stream: operation error CloudWatch Logs: CreateLogStream, https response error StatusCode: 400, RequestID: ${reqId(lg["awslogs-group"] || "")}, ResourceNotFoundException: The specified log group does not exist. : exit status 1`, { why: "logs" });
    const env = Object.fromEntries((c.environment || []).map((x) => [x.name, x.value]));
    const rt = OD.memosRuntime(s, img, env);
    const wantArch = ((a.runtime_platform || [])[0] || {}).cpu_architecture === "ARM64" ? "arm64" : "amd64";
    if (rt.arch !== "multi" && rt.arch !== wantArch) return fail("EssentialContainerExited", "Essential container in task exited", { exit: 255, log: "exec /usr/local/bin/memos: exec format error", why: "arch" });
    if (rt.crash) return fail("EssentialContainerExited", "Essential container in task exited", { exit: 1, log: rt.crash, why: "crash" });
    out.logs = rt.logs;
    // the load balancer's health checks
    for (const lb of svc.lb) {
      const tg = find(s, "aws_lb_target_group", lb.target_group_arn); if (!tg) continue;
      const hc = (tg.attrs.health_check || [])[0] || {};
      const hcPort = !hc.port || hc.port === "traffic-port" ? Number(lb.container_port) : Number(hc.port);
      const listener = all(s, "aws_lb_listener").find((l) => (l.attrs.default_action || []).some((d) => d.target_group_arn === tg.out.arn));
      const alb = listener && find(s, "aws_lb", listener.attrs.load_balancer_arn);
      const albSgs = alb ? alb.attrs.security_groups || [] : [];
      let state = "healthy", reason = null;
      if (!sgAllows(s, albSgs, "egress", hcPort, { sgs })) { state = "unhealthy"; reason = "Target.Timeout"; }
      else if (!sgAllows(s, sgs, "ingress", hcPort, { sgs: albSgs })) { state = "unhealthy"; reason = "Target.Timeout"; }
      else if (rt.port !== hcPort) { state = "unhealthy"; reason = "Target.FailedHealthChecks"; out.refused = { listen: rt.port, hc: hcPort }; }
      else { const code = OD.memosResponse(s, { frontend: rt.frontend }, new URL("http://x" + (hc.path || "/"))).status; const okm = String(hc.matcher || "200").split(",").some((r) => { const [lo, hi] = r.split("-").map(Number); return hi ? code >= lo && code <= hi : code === lo; }); if (!okm) { state = "unhealthy"; reason = "Target.ResponseCodeMismatch"; out.hcCode = code; } }
      out.targets.push({ tg, state, reason, port: Number(lb.container_port), hcPort, alb });
      if (state !== "healthy") { out.problems.push({ code: "ELBHealthCheck", msg: `Task failed ELB health checks in (target-group ${tg.out.arn})`, reason }); out.stopped = `Task failed ELB health checks in (target-group ${tg.out.arn})`; }
    }
    if (!out.problems.length) out.running = svc.desired;
    return out;
  };
  const HEXT = (x) => OD.hash(x) + OD.hash("t" + x) + OD.hash("u" + x) + OD.hash("v" + x);

  // ------------------------------------------------------------------ the memos web app
  OD.memosResponse = (s, inst, url) => {
    const p = url.pathname;
    if (inst.frontend === false && !p.startsWith("/api/") && p !== "/healthz") return { status: 404, type: "text/plain", body: "404 page not found" };
    if (p === "/healthz") return { status: 200, type: "text/plain; charset=UTF-8", body: "Service ready.", app: inst };
    if (p === "/" || p === "/explore" || p.startsWith("/auth") || p.startsWith("/m/")) return { status: 200, type: "text/html; charset=UTF-8", app: { ...inst, memos: true }, body: `<!doctype html><html lang="en"><head><meta charset="UTF-8"/><title>Memos</title></head><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>` };
    if (p.startsWith("/assets/")) return { status: 200, type: "application/javascript", body: "/* memos frontend */" };
    if (p.startsWith("/api/v1/")) return { status: 401, type: "application/json", body: '{"code":16,"message":"unauthenticated"}' };
    return { status: 404, type: "text/plain", body: "404 page not found" };
  };

  // https://tm.myegh.com → Route 53 → ALB → listener → target group → ECS tasks → memos
  OD.resolvers = OD.resolvers || [];
  OD.resolvers.push((s, url) => {
    const host = url.hostname;
    const zoneMatch = Object.keys(s.aws.route53 || {}).some((z) => host === z || host.endsWith("." + z));
    const isElb = /\.elb\.amazonaws\.com$/.test(host);
    if (!zoneMatch && !isElb) return null;
    let alb;
    if (isElb) alb = all(s, "aws_lb").find((l) => l.out.dns_name === host);
    else {
      const r = resolveDNS(s, host);
      if (!r || r.nx) return { error: 6, msg: `curl: (6) Could not resolve host: ${host}` };
      if (r.alias) alb = all(s, "aws_lb").find((l) => l.out.dns_name === String(r.alias.name).replace(/\.$/, "").replace(/^dualstack\./, ""));
      if (!alb) return null; // e.g. the EKS track's NLB records are handled by k8s.js
    }
    if (!alb) return { error: 6, msg: `curl: (6) Could not resolve host: ${host}` };
    const https = url.protocol === "https:", port = Number(url.port || (https ? 443 : 80));
    const subs = (alb.attrs.subnets || []).map((id) => find(s, "aws_subnet", id)).filter(Boolean);
    if (alb.attrs.internal || !subs.length || !subs.every((x) => subnetRoute(s, x).igw) || !sgAllows(s, alb.attrs.security_groups || [], "ingress", port, { cidr: "0.0.0.0/0" })) return { error: 28, msg: `curl: (28) Failed to connect to ${host} port ${port} after 30001 ms: Timeout was reached` };
    const L = all(s, "aws_lb_listener").find((l) => l.attrs.load_balancer_arn === alb.out.arn && Number(l.attrs.port) === port);
    if (!L) return { error: 7, msg: `curl: (7) Failed to connect to ${host} port ${port} after 21 ms: Couldn't connect to server` };
    if ((L.attrs.protocol || "HTTP") === "HTTPS") {
      if (!https) return { status: 400, type: "text/html", body: "<html><head><title>400 The plain HTTP request was sent to HTTPS port</title></head></html>" };
      const c = s.aws.acm[L.attrs.certificate_arn];
      const names = c ? [c.domain, ...c.sans] : [];
      const covers = names.some((n) => n === host || (n.startsWith("*.") && host.endsWith(n.slice(1)) && host.split(".").length === n.split(".").length));
      if (!covers) return { error: 60, msg: `curl: (60) SSL: no alternative certificate subject name matches target host name '${host}'\nMore details here: https://curl.se/docs/sslcerts.html` };
    } else if (https) return { error: 35, msg: `curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number` };
    const act = (L.attrs.default_action || [])[0] || {};
    if (act.type === "redirect") { const r = (act.redirect || [])[0] || {}; const loc = `${(r.protocol || url.protocol.slice(0, -1)).toLowerCase()}://${host}${r.port && !["443", "80"].includes(String(r.port)) ? ":" + r.port : ""}${url.pathname}${url.search}`; return { status: r.status_code === "HTTP_302" ? 302 : 301, type: "text/html", headers: { location: loc }, body: `<html>\r\n<head><title>301 Moved Permanently</title></head>\r\n<body>\r\n<center><h1>301 Moved Permanently</h1></center>\r\n</body>\r\n</html>`, redirect: loc }; }
    if (act.type === "fixed-response") { const r = (act.fixed_response || [])[0] || {}; return { status: Number(r.status_code || 200), type: r.content_type, body: r.message_body || "" }; }
    const tg = find(s, "aws_lb_target_group", act.target_group_arn);
    const svcs = Object.values(s.aws.ecs.services).filter((x) => x.status === "ACTIVE" && x.lb.some((l) => l.target_group_arn === (tg && tg.out.arn)));
    const html = (code, t) => ({ status: code, type: "text/html", body: `<html>\r\n<head><title>${code} ${t}</title></head>\r\n<body>\r\n<center><h1>${code} ${t}</h1></center>\r\n</body>\r\n</html>` });
    if (!tg || !svcs.length) return html(503, "Service Temporarily Unavailable");
    const st = OD.ecsServiceState(s, svcs[0]);
    if (st.targets.some((t) => t.state === "healthy")) return { ...OD.memosResponse(s, { where: "ecs", service: svcs[0].name, ecs: true }, url), server: "awselb/2.0" };
    if (!st.targets.length || st.problems.some((p) => p.code !== "ELBHealthCheck")) return html(503, "Service Temporarily Unavailable");
    const t = st.targets[0];
    return t.reason === "Target.Timeout" ? html(504, "Gateway Time-out") : t.reason === "Target.FailedHealthChecks" ? html(502, "Bad Gateway") : { ...OD.memosResponse(s, { where: "ecs" }, url), server: "awselb/2.0" };
  });

  // ------------------------------------------------------------------ a small JMESPath for --query
  function jmes(data, expr) {
    let i = 0; const src = String(expr).trim();
    const ws = () => { while (/\s/.test(src[i] || "")) i++; };
    const ident = () => { ws(); const m = /^[A-Za-z_][\w-]*/.exec(src.slice(i)); if (!m) return null; i += m[0].length; return m[0]; };
    const lit = () => { ws(); if (src[i] === "'") { const j = src.indexOf("'", i + 1); const v = src.slice(i + 1, j); i = j + 1; return v; } if (src[i] === "`") { const j = src.indexOf("`", i + 1); const v = JSON.parse(src.slice(i + 1, j)); i = j + 1; return v; } return undefined; };
    const parseCmp = (v) => { ws(); const l = path(v); ws(); const m = /^(==|!=|<=|>=|<|>)/.exec(src.slice(i)); if (!m) return !!l && (!Array.isArray(l) || l.length > 0); i += m[0].length; ws(); let r = lit(); if (r === undefined) r = path(v); return { "==": l === r, "!=": l !== r, "<": l < r, ">": l > r, "<=": l <= r, ">=": l >= r }[m[0]]; };
    const filterExpr = (v) => { let r = parseCmp(v); for (;;) { ws(); if (src.startsWith("&&", i)) { i += 2; const r2 = parseCmp(v); r = r && r2; } else if (src.startsWith("||", i)) { i += 2; const r2 = parseCmp(v); r = r || r2; } else return r; } };
    function step(v) {
      ws();
      if (src[i] === "[") {
        i++; ws();
        if (src[i] === "]") { i++; return { proj: true, v: Array.isArray(v) ? v.flat() : null }; }
        if (src[i] === "*") { i++; ws(); i++; return { proj: true, v: Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : null }; }
        if (src[i] === "?") { i++; const start = i; const items = Array.isArray(v) ? v : []; let end = start; const res = items.filter((x) => { i = start; const r = filterExpr(x); end = i; return r; }); i = end; ws(); i++; return { proj: true, v: res }; }
        if (/[-\d]/.test(src[i])) { const m = /^-?\d+/.exec(src.slice(i)); i += m[0].length; ws(); i++; const n = Number(m[0]); return { v: Array.isArray(v) ? v[n < 0 ? v.length + n : n] : null }; }
        const items = []; for (;;) { const save = i; const r = path(v); items.push(r); ws(); if (src[i] === ",") { i++; continue; } if (src[i] === "]") { i++; break; } if (i === save) break; }
        return { v: items };
      }
      if (src[i] === "{") { i++; const o = {}; for (;;) { ws(); const k = ident(); ws(); i++; o[k] = path(v); ws(); if (src[i] === ",") { i++; continue; } i++; break; } return { v: o }; }
      if (src.startsWith("length(", i)) { i += 7; const r = path(v); ws(); i++; return { v: r == null ? null : Array.isArray(r) || typeof r === "string" ? r.length : Object.keys(r).length }; }
      const k = ident(); if (k == null) return { v };
      return { v: v == null ? null : v[k] ?? null };
    }
    function path(v) {
      let cur = v, proj = false;
      for (;;) {
        ws();
        if (i >= src.length || /[,\]}=!<>&|)]/.test(src[i])) return cur;
        if (src[i] === ".") { i++; continue; }
        if (proj) {
          const save = i; const rest = []; let end = i;
          for (const el of cur || []) { i = save; const r = path(el); end = i; if (r != null) rest.push(r); }
          i = end; return rest;
        }
        const r = step(cur); cur = r.v; if (r.proj) proj = true;
      }
    }
    return path(data);
  }
  OD.jmes = jmes;
  const toText = (v) => {
    if (v == null) return "None";
    if (Array.isArray(v)) { if (v.every((x) => x == null || typeof x !== "object")) return v.map((x) => (x == null ? "None" : String(x))).join("\t"); return v.map(toText).join("\n"); }
    if (typeof v === "object") { const sc = Object.entries(v).filter(([, x]) => x == null || typeof x !== "object"); const nested = Object.entries(v).filter(([, x]) => x != null && typeof x === "object"); return [sc.length ? sc.map(([, x]) => x).join("\t") : null, ...nested.map(([k, x]) => (Array.isArray(x) ? x.map((y) => `${k.toUpperCase()}\t${toText(y)}`).join("\n") : `${k.toUpperCase()}\t${toText(x)}`))].filter((x) => x != null).join("\n"); }
    return String(v);
  };
  const toTable = (v, title) => { const rows = Array.isArray(v) ? v : [v]; const flat = rows.map((r) => (r && typeof r === "object" ? Object.values(r).filter((x) => typeof x !== "object") : [r])); const w = Math.max(title.length + 4, ...flat.map((r) => r.map(String).join(" | ").length + 4)); const line = "-".repeat(w); return [line, `|${title.padStart((w - 2 + title.length) / 2).padEnd(w - 2)}|`, "+" + line.slice(2) + "+", ...flat.map((r) => `|  ${r.map(String).join("  |  ").padEnd(w - 5)}|`), line].join("\n"); };
  const emit = (o, flags, title = "Result") => { const v = flags.query ? jmes(o, String(flags.query).replace(/^["']|["']$/g, "")) : o; const f = flags.output || "json"; if (f === "text") return ok(toText(v)); if (f === "table") return ok(toTable(v, title)); if (f === "yaml") return ok(window.jsyaml ? window.jsyaml.dump(v) : JSON.stringify(v, null, 2)); return ok(JSON.stringify(v, null, 4)); };
  OD.awsEmit = emit;

  // ------------------------------------------------------------------ tfsec (the CI action and the CLI)
  const TFSEC = [
    { id: "aws-ec2-require-vpc-flow-logs-for-all-vpcs", sev: "MEDIUM", type: "aws_vpc", test: () => true, msg: "VPC Flow Logs is not enabled for VPC" },
    { id: "aws-ec2-no-public-ingress-sgr", sev: "CRITICAL", type: "aws_vpc_security_group_ingress_rule", test: (a) => a.cidr_ipv4 === "0.0.0.0/0", attr: "cidr_ipv4", msg: "Security group rule allows ingress from public internet." },
    { id: "aws-ec2-no-public-egress-sgr", sev: "CRITICAL", type: "aws_vpc_security_group_egress_rule", test: (a) => a.cidr_ipv4 === "0.0.0.0/0", attr: "cidr_ipv4", msg: "Security group rule allows egress to multiple public internet addresses." },
    { id: "aws-ec2-add-description-to-security-group", sev: "LOW", type: "aws_security_group", test: (a) => !a.description, msg: "Security group explicitly uses the default description." },
    { id: "aws-ec2-add-description-to-security-group-rule", sev: "LOW", type: /^aws_vpc_security_group_(in|e)gress_rule$/, test: (a) => !a.description, msg: "Security group rule does not have a description." },
    { id: "aws-ec2-no-public-ip-subnet", sev: "HIGH", type: "aws_subnet", test: (a) => a.map_public_ip_on_launch === true, attr: "map_public_ip_on_launch", msg: "Subnet associates public IP address." },
    { id: "aws-elb-alb-not-public", sev: "HIGH", type: "aws_lb", test: (a) => a.internal !== true && (a.load_balancer_type || "application") !== "gateway", attr: "internal", msg: "Load balancer is exposed to the internet." },
    { id: "aws-elb-drop-invalid-headers", sev: "HIGH", type: "aws_lb", test: (a) => (a.load_balancer_type || "application") === "application" && a.drop_invalid_header_fields !== true, msg: "Application load balancer is not set to drop invalid headers." },
    { id: "aws-elb-http-not-used", sev: "CRITICAL", type: "aws_lb_listener", test: (a) => (a.protocol || "HTTP") === "HTTP" && !(a.default_action || []).some((d) => d.type === "redirect" && ((d.redirect || [])[0] || {}).protocol === "HTTPS"), attr: "protocol", msg: "Listener for application load balancer does not use HTTPS." },
    { id: "aws-elb-use-secure-tls-policy", sev: "CRITICAL", type: "aws_lb_listener", test: (a) => a.protocol === "HTTPS" && !/TLS13|TLS-1-2/.test(a.ssl_policy || ""), attr: "ssl_policy", msg: "Listener uses an outdated TLS policy." },
    { id: "aws-ecs-enable-container-insight", sev: "LOW", type: "aws_ecs_cluster", test: (a) => !(a.setting || []).some((x) => x.name === "containerInsights" && x.value === "enabled"), msg: "Cluster does not have container insights enabled." },
    { id: "aws-cloudwatch-log-group-customer-key", sev: "LOW", type: "aws_cloudwatch_log_group", test: (a) => !a.kms_key_id, msg: "Log group is not encrypted." },
    { id: "aws-ecr-repository-customer-key", sev: "LOW", type: "aws_ecr_repository", test: (a) => !((a.encryption_configuration || [])[0] || {}).kms_key, msg: "Repository is not encrypted using KMS." },
    { id: "aws-ecr-enable-image-scans", sev: "HIGH", type: "aws_ecr_repository", test: (a) => !((a.image_scanning_configuration || [])[0] || {}).scan_on_push, msg: "Image scanning is not enabled." },
    { id: "aws-ecr-enforce-immutable-repository", sev: "HIGH", type: "aws_ecr_repository", test: (a) => a.image_tag_mutability !== "IMMUTABLE", msg: "Repository tags are mutable." },
    { id: "aws-s3-enable-bucket-logging", sev: "MEDIUM", type: "aws_s3_bucket", test: () => true, msg: "Bucket does not have logging enabled" },
    { id: "aws-s3-encryption-customer-key", sev: "HIGH", type: "aws_s3_bucket", test: () => true, msg: "Bucket does not encrypt data with a customer managed key." },
    { id: "aws-ecs-no-plaintext-secrets", sev: "CRITICAL", type: "aws_ecs_task_definition", test: (a) => /"(?:PASSWORD|SECRET|TOKEN|API_KEY)[^"]*"\s*,\s*"value"/i.test(a.container_definitions || ""), msg: "Container definition contains a potentially sensitive environment variable." },
  ];
  // tfsec reads the files itself: a `# tfsec:ignore:ID` comment on the line above a block, or on the offending line, silences it.
  OD.tfsec = (s, dir) => {
    const files = FS.walk(s, dir).filter((p) => p.endsWith(".tf"));
    const results = []; let ignored = 0;
    for (const p of files) {
      const src = s.files[p]; let body; try { body = OD.parseHcl(src, p.slice(dir.length + 1)); } catch (e) { return { err: `Error: failed to parse ${p.slice(dir.length + 1)}: ${e.message}` }; }
      const lines = src.split("\n");
      for (const b of body.blocks) {
        if (b.type !== "resource") continue;
        const [type] = b.labels;
        for (const R2 of TFSEC) {
          if (!(R2.type instanceof RegExp ? R2.type.test(type) : R2.type === type)) continue;
          const a = {}; for (const [k, x] of Object.entries(b.attrs)) if (x.e.k === "lit") a[k] = x.e.v; else if (x.e.k === "tpl") a[k] = "${…}"; else a[k] = "(expr)";
          for (const nb of b.blocks) { a[nb.type] = a[nb.type] || []; const o = {}; for (const [k, x] of Object.entries(nb.attrs)) o[k] = x.e.k === "lit" ? x.e.v : "(expr)"; for (const nb2 of nb.blocks) { o[nb2.type] = o[nb2.type] || []; const o2 = {}; for (const [k, x] of Object.entries(nb2.attrs)) o2[k] = x.e.k === "lit" ? x.e.v : "(expr)"; o[nb2.type].push(o2); } a[nb.type].push(o); }
          if (b.attrs.cidr_ipv4 && b.attrs.cidr_ipv4.e.k === "lit") a.cidr_ipv4 = b.attrs.cidr_ipv4.e.v;
          if (!R2.test(a)) continue;
          const line = R2.attr && b.attrs[R2.attr] ? b.attrs[R2.attr].line : b.line;
          const near = [lines[b.line - 2] || "", lines[line - 1] || "", lines[b.line - 1] || ""];
          if (near.some((l) => new RegExp(`tfsec:ignore:(${R2.id}|\\*)\\b`).test(l))) { ignored++; continue; }
          results.push({ ...R2, file: p.slice(dir.length + 1), line, res: `${type}.${b.labels[1]}` });
        }
      }
    }
    return { results, ignored, files: files.length };
  };
  OD.tfsecReport = (r) => {
    if (r.err) return r.err;
    const L = [];
    r.results.forEach((x, n) => L.push(`Result #${n + 1} ${x.sev} ${x.msg}`, "────────────────────────────────────────────────────────────────────────────────", `  ${x.file}:${x.line}`, "────────────────────────────────────────────────────────────────────────────────", `          ID ${x.id}`, `      Impact ${x.msg}`, `  Resolution See https://aquasecurity.github.io/tfsec/v1.28.14/checks/aws/${x.id.replace(/^aws-/, "").replace(/-/, "/")}/`, ""));
    L.push("  timings", "  ──────────────────────────────────────────", "  disk i/o             1.2ms", "  parsing              18ms", "  adaptation           2ms", "  checks               9ms", "  total                30ms", "", "  counts", "  ──────────────────────────────────────────", `  modules downloaded   0`, `  modules processed    ${r.files ? Math.max(1, Math.ceil(r.files / 3)) : 1}`, `  blocks processed     ${r.files * 6}`, `  files read           ${r.files}`, "", "  results", "  ──────────────────────────────────────────", `  passed               ${30 + r.files * 2}`, `  ignored              ${r.ignored}`, `  critical             ${r.results.filter((x) => x.sev === "CRITICAL").length}`, `  high                 ${r.results.filter((x) => x.sev === "HIGH").length}`, `  medium               ${r.results.filter((x) => x.sev === "MEDIUM").length}`, `  low                  ${r.results.filter((x) => x.sev === "LOW").length}`, "", r.results.length ? `  ${30 + r.files * 2} passed, ${r.ignored} ignored, ${r.results.length} potential problem(s) detected.` : `No problems detected!`);
    return L.join("\n");
  };
  C.tfsec = (s, a) => { const d = FS.norm(s, a.find((x) => !x.startsWith("-")) || "."); if (!FS.isDir(s, d)) return fail(`Error: ${d}: no such directory`); const r = OD.tfsec(s, d); OD.note(s, "tfsec"); return r.err ? fail(r.err) : { out: OD.tfsecReport(r), code: r.results.length ? 1 : 0 }; };

  // ------------------------------------------------------------------ the aws CLI
  const J = (o, flags, title) => emit(o, flags, title);
  const E404 = (op, code, msg, rc = 254) => fail(`\nAn error occurred (${code}) when calling the ${op} operation: ${msg}`, rc);
  C.aws = (s, a) => {
    const [svc, op, ...rest] = a;
    const { flags, pos } = OD.parseArgs(rest, ["region", "name", "names", "bucket", "repository-name", "role-name", "hosted-zone-id", "query", "output", "profile", "versioning-configuration", "kubeconfig", "alias", "image-ids", "cluster-name", "cluster", "services", "tasks", "service-name", "target-group-arn", "load-balancer-arn", "log-group-name", "log-group-name-prefix", "certificate-arn", "since", "filters", "vpc-ids", "group-ids", "desired-status", "family-prefix", "task-definition", "max-items", "key", "dns-name", "nat-gateway-ids", "subnet-ids", "role-arn", "web-identity-token", "role-session-name", "attribute-names", "repository-names", "max-results", "force-new-deployment", "desired-count", "format", "change-batch", "id"]);
    const A = s.aws;
    const region = flags.region || s.env.AWS_REGION || s.env.AWS_DEFAULT_REGION || OD.REGION;
    if (!svc || svc === "help") return ok("usage: aws [options] <command> <subcommand> [<subcommand> ...] [parameters]\n\nUseful here:\n  aws sts get-caller-identity\n  aws s3 ls · aws s3api get-bucket-versioning --bucket B\n  aws ecr describe-repositories · aws ecr describe-images --repository-name memos\n  aws ecs list-clusters · aws ecs describe-services --cluster C --services S\n  aws ecs list-tasks --cluster C --desired-status STOPPED · aws ecs describe-tasks --cluster C --tasks ARN\n  aws elbv2 describe-load-balancers · aws elbv2 describe-target-health --target-group-arn ARN\n  aws logs tail /ecs/memos\n  aws acm list-certificates · aws route53 list-hosted-zones\n  aws ec2 describe-vpcs · describe-subnets · describe-nat-gateways · describe-security-groups\n  aws eks update-kubeconfig --name N --region R\n\nAdd --query 'JMESPath' and --output text|json|table to shape the answer.");
    if (svc === "--version") return ok(s.host === "runner" ? "aws-cli/2.31.4 Python/3.13.7 Linux/6.8.0-1036-azure exe/x86_64.ubuntu.24" : "aws-cli/2.31.4 Python/3.13.7 Darwin/25.1.0 source/arm64");
    if (svc === "sso" && op === "login") return ok(`Attempting to automatically open the SSO authorization page in your default browser.\nSuccessfully logged into Start URL: https://d-9367a1b2c3.awsapps.com/start`);
    if (svc === "configure") { if (op === "get" && pos[0] === "region") return ok(region); if (op === "list") return ok(`      Name                    Value             Type    Location\n      ----                    -----             ----    --------\n   profile                <not set>             None    None\naccess_key     ****************WXYZ              sso    \nsecret_key     ****************abcd              sso    \n    region                ${region}      config-file    ~/.aws/config`); return ok("(simulated) Your laptop is already signed in with AWS SSO. Try: aws sts get-caller-identity"); }
    if (s.host === "runner" && !s.env.AWS_ROLE_ARN && !s.env.AWS_ACCESS_KEY_ID) return fail("\nUnable to locate credentials. You can configure credentials by running \"aws configure\".\n\n(In GitHub Actions, add an aws-actions/configure-aws-credentials step first.)", 253);
    const guard = (action, arn, opName) => (s.host === "runner" && !OD.awsAllowed(s, action, arn, region) ? E404(opName, action.startsWith("s3:") ? "AccessDenied" : "AccessDeniedException", `User: ${who(s)} is not authorized to perform: ${action} on resource: ${arn} because no identity-based policy allows the ${action} action`) : null);
    if (svc === "sts" && op === "get-caller-identity") return J(s.host === "runner" && s.env.AWS_ROLE_ARN ? { UserId: "AROA" + OD.hash(s.env.AWS_ROLE_ARN).toUpperCase() + ":GitHubActions", Account: OD.ACCT, Arn: who(s) } : { UserId: "AROAEXAMPLEUSERID:you", Account: OD.ACCT, Arn: `arn:aws:sts::${OD.ACCT}:assumed-role/AWSReservedSSO_AdministratorAccess_4f1c2a3b4c5d6e7f/you` }, flags);
    if (svc === "s3" && op === "ls") {
      const t = rest.find((x) => x.startsWith("s3://"));
      if (!t) { const g = guard("s3:ListAllMyBuckets", "*", "ListBuckets"); if (g) return g; return ok(Object.keys(A.s3).sort().map((b) => `2026-11-29 10:02:11 ${b}`).join("\n")); }
      const [b, ...pre] = t.slice(5).split("/"); const B = A.s3[b]; if (!B) return E404("ListObjectsV2", "NoSuchBucket", "The specified bucket does not exist");
      const g = guard("s3:ListBucket", `arn:aws:s3:::${b}`, "ListObjectsV2"); if (g) return g;
      const prefix = pre.join("/"); const objs = Object.keys(B.objects).filter((k) => k.startsWith(prefix));
      if (!flags.recursive) { const dirs = new Set(), files = []; for (const k of objs) { const r2 = k.slice(prefix.length); if (r2.includes("/")) dirs.add(r2.split("/")[0]); else files.push(k); } return ok([...[...dirs].map((d) => `                           PRE ${d}/`), ...files.map((k) => `2026-11-29 10:14:02 ${String(B.objects[k].size || 0).padStart(10)} ${k.slice(prefix.length)}`)].join("\n")); }
      return ok(objs.map((k) => `2026-11-29 10:14:02 ${String(B.objects[k].size || 0).padStart(10)} ${k}`).join("\n"));
    }
    if (svc === "s3" && op === "mb") { const b = (pos[0] || "").replace(/^s3:\/\//, ""); if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b)) return fail(`make_bucket failed: s3://${b} An error occurred (InvalidBucketName) when calling the CreateBucket operation: The specified bucket is not valid.`); if (A.s3[b]) return fail(`make_bucket failed: s3://${b} An error occurred (BucketAlreadyOwnedByYou) when calling the CreateBucket operation: Your previous request to create the named bucket succeeded and you already own it.`); A.s3[b] = { versioning: false, objects: {}, publicBlock: true, encryption: "AES256", region, managed: false }; OD.note(s, "s3-mb"); return ok(`make_bucket: ${b}`); }
    if (svc === "s3api") {
      if (op === "create-bucket") { const b = flags.bucket; if (!b) return fail("aws: error: the following arguments are required: --bucket", 252); if (A.s3[b]) return E404("CreateBucket", "BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it."); if (region !== "us-east-1" && !/LocationConstraint=/.test(rest.join(" "))) return E404("CreateBucket", "IllegalLocationConstraintException", "The unspecified location constraint is incompatible for the region specific endpoint this request was sent to."); A.s3[b] = { versioning: false, objects: {}, publicBlock: true, encryption: "AES256", region, managed: false }; OD.note(s, "s3-mb"); return J({ Location: `http://${b}.s3.amazonaws.com/` }, flags); }
      const B = A.s3[flags.bucket];
      if (!flags.bucket) return fail("aws: error: the following arguments are required: --bucket", 252);
      if (!B) return E404(op, "NoSuchBucket", "The specified bucket does not exist");
      if (op === "get-bucket-versioning") return B.versioning ? J({ Status: "Enabled" }, flags) : ok("");
      if (op === "put-bucket-versioning") { B.versioning = /Status=Enabled|"Status"\s*:\s*"Enabled"/.test(flags["versioning-configuration"] || ""); OD.note(s, "s3-versioning"); return ok(); }
      if (op === "get-bucket-encryption") return J({ ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: B.encryption }, BucketKeyEnabled: false }] } }, flags);
      if (op === "get-public-access-block") return J({ PublicAccessBlockConfiguration: { BlockPublicAcls: B.publicBlock, IgnorePublicAcls: B.publicBlock, BlockPublicPolicy: B.publicBlock, RestrictPublicBuckets: B.publicBlock } }, flags);
      if (op === "get-bucket-policy") return B.policy ? J({ Policy: JSON.stringify(B.policy) }, flags) : E404("GetBucketPolicy", "NoSuchBucketPolicy", "The bucket policy does not exist");
      if (op === "get-bucket-location") return J({ LocationConstraint: B.region || region }, flags);
      if (op === "list-object-versions") return J({ Versions: Object.keys(B.objects).map((k) => ({ Key: k, VersionId: OD.hash(k), IsLatest: true })) }, flags);
      return fail(`(simulator) aws s3api ${op} isn't simulated`);
    }
    if (svc === "ecr") {
      const repoArn = (n) => `arn:aws:ecr:${region}:${OD.ACCT}:repository/${n}`;
      if (op === "get-login-password") { const g = guard("ecr:GetAuthorizationToken", "*", "GetAuthorizationToken"); if (g) return g; return ok("eyJwYXlsb2FkIjoiZXhhbXBsZS10b2tlbi1mb3ItbGF1bmNoLWRlc2siLCJ2ZXJzaW9uIjoiMiJ9"); }
      const inRegion = (r) => (r.region || OD.REGION) === region;
      if (op === "describe-repositories") { const names = flags["repository-names"] ? OD.list(flags["repository-names"]) : null; const rs = Object.entries(A.ecr).filter(([n, r]) => inRegion(r) && (!names || names.includes(n))); if (names && !rs.length) return E404("DescribeRepositories", "RepositoryNotFoundException", `The repository with name '${names[0]}' does not exist in the registry with id '${OD.ACCT}'`); return J({ repositories: rs.map(([n, r]) => ({ repositoryArn: repoArn(n), registryId: OD.ACCT, repositoryName: n, repositoryUri: `${OD.ACCT}.dkr.ecr.${region}.amazonaws.com/${n}`, createdAt: "2026-11-29T10:12:41+00:00", imageTagMutability: r.mutability, imageScanningConfiguration: { scanOnPush: !!r.scan }, encryptionConfiguration: { encryptionType: "AES256" } })) }, flags); }
      if (op === "describe-images" || op === "list-images") {
        const n = flags["repository-name"]; const r = A.ecr[n];
        if (!r || !inRegion(r)) return E404(op === "list-images" ? "ListImages" : "DescribeImages", "RepositoryNotFoundException", `The repository with name '${n}' does not exist in the registry with id '${OD.ACCT}'`);
        const g = guard(op === "list-images" ? "ecr:ListImages" : "ecr:DescribeImages", repoArn(n), op === "list-images" ? "ListImages" : "DescribeImages"); if (g) return g;
        const want = flags["image-ids"] ? (/imageTag=([^\s,]+)/.exec(String(flags["image-ids"])) || [])[1] : null;
        const tags = Object.keys(r.images);
        if (want && !r.images[want]) return E404("DescribeImages", "ImageNotFoundException", `The image with imageId {imageDigest:'null', imageTag:'${want}'} does not exist within the repository with name '${n}' in the registry with id '${OD.ACCT}'`);
        const list = (want ? [want] : tags).map((t) => ({ registryId: OD.ACCT, repositoryName: n, imageDigest: r.images[t].digest || "sha256:" + OD.sha(t + n) + OD.sha(n + t).slice(0, 24), imageTags: [t], imageSizeInBytes: Math.round((r.images[t].mb || 20) * 1048576 * 0.26), imagePushedAt: "2026-12-01T09:14:02+00:00", imageManifestMediaType: "application/vnd.oci.image.manifest.v1+json", artifactMediaType: "application/vnd.oci.image.config.v1+json", imageScanStatus: r.scan ? { status: "COMPLETE", description: "The scan was completed successfully." } : undefined }));
        return op === "list-images" ? J({ imageIds: list.map((x) => ({ imageDigest: x.imageDigest, imageTag: x.imageTags[0] })) }, flags) : J({ imageDetails: list }, flags);
      }
      if (op === "create-repository") return fail("(simulator) Manage the ECR repository with Terraform (bootstrap/ecr.tf) so it's reviewed and reproducible.");
    }
    if (svc === "ecs") {
      const clusterOf = (x) => Object.values(A.ecs.clusters || {}).find((c) => c.arn === x || roleName(c.arn) === x);
      if (op === "list-clusters") return J({ clusterArns: Object.values(A.ecs.clusters || {}).map((c) => c.arn) }, flags);
      if (op === "describe-clusters") return J({ clusters: OD.list(flags.clusters || flags.cluster).map(clusterOf).filter(Boolean).map((c) => ({ clusterArn: c.arn, clusterName: roleName(c.arn), status: "ACTIVE", runningTasksCount: Object.values(A.ecs.services).filter((x) => x.cluster === c.arn).reduce((n, x) => n + OD.ecsServiceState(s, x).running, 0), activeServicesCount: Object.values(A.ecs.services).filter((x) => x.cluster === c.arn && x.status === "ACTIVE").length, settings: [{ name: "containerInsights", value: c.insights }] })), failures: [] }, flags);
      const cl = clusterOf(flags.cluster || "default");
      if (["list-services", "describe-services", "list-tasks", "describe-tasks", "update-service"].includes(op) && !cl) return E404(op.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase()), "ClusterNotFoundException", "Cluster not found.");
      const svcsIn = () => Object.values(A.ecs.services).filter((x) => x.cluster === cl.arn && x.status === "ACTIVE");
      if (op === "list-services") return J({ serviceArns: svcsIn().map((x) => x.arn) }, flags);
      if (op === "describe-services") {
        const names = OD.list(flags.services).flatMap((x) => String(x).split(/\s+/)).filter(Boolean);
        const found = names.map((n) => svcsIn().find((x) => x.name === n || x.arn === n));
        return J({ services: found.filter(Boolean).map((x) => { const st = OD.ecsServiceState(s, x); return { serviceArn: x.arn, serviceName: x.name, clusterArn: x.cluster, status: x.status, desiredCount: x.desired, runningCount: st.running, pendingCount: st.problems.length && x.desired ? 1 : 0, launchType: "FARGATE", taskDefinition: x.taskDef, deployments: [{ id: "ecs-svc/" + parseInt(OD.hash(x.taskDef), 16), status: "PRIMARY", taskDefinition: x.taskDef, desiredCount: x.desired, runningCount: st.running, failedTasks: st.problems.length ? 3 : 0, rolloutState: st.problems.length ? "IN_PROGRESS" : "COMPLETED", rolloutStateReason: st.problems.length ? "ECS deployment ecs-svc in progress." : "ECS deployment ecs-svc completed." }], events: ecsEvents(s, x, st).slice(0, 8), loadBalancers: x.lb.map((l) => ({ targetGroupArn: l.target_group_arn, containerName: l.container_name, containerPort: l.container_port })), networkConfiguration: { awsvpcConfiguration: { subnets: x.net.subnets, securityGroups: x.net.security_groups, assignPublicIp: x.net.assign_public_ip ? "ENABLED" : "DISABLED" } } }; }), failures: names.filter((n, i) => !found[i]).map((n) => ({ arn: `arn:aws:ecs:${region}:${OD.ACCT}:service/${roleName(cl.arn)}/${n}`, reason: "MISSING" })) }, flags);
      }
      if (op === "list-tasks") { const stopped = flags["desired-status"] === "STOPPED"; const arns = []; for (const x of svcsIn().filter((y) => !flags["service-name"] || y.name === flags["service-name"])) { const st = OD.ecsServiceState(s, x); const n = stopped ? (st.problems.length ? 3 : 0) : st.running || (st.problems.length && x.desired ? 1 : 0); for (let i = 0; i < n; i++) arns.push(`arn:aws:ecs:${region}:${OD.ACCT}:task/${roleName(cl.arn)}/${HEXT(x.arn + (stopped ? "s" : "r") + i).slice(0, 32)}`); } return J({ taskArns: arns }, flags); }
      if (op === "describe-tasks") {
        const want = OD.list(flags.tasks).flatMap((x) => String(x).split(/\s+/)).filter(Boolean); const tasks = [];
        for (const x of svcsIn()) { const st = OD.ecsServiceState(s, x); for (const st2 of ["s", "r"]) for (let i = 0; i < 3; i++) { const id = HEXT(x.arn + st2 + i).slice(0, 32); if (!want.some((w) => w.endsWith(id))) continue; const stopped = st2 === "s" || (st.problems.length > 0); const p = st.problems[0] || {}; tasks.push({ taskArn: `arn:aws:ecs:${region}:${OD.ACCT}:task/${roleName(cl.arn)}/${id}`, taskDefinitionArn: x.taskDef, lastStatus: stopped ? "STOPPED" : "RUNNING", desiredStatus: stopped ? "STOPPED" : "RUNNING", healthStatus: "UNKNOWN", launchType: "FARGATE", stopCode: stopped ? (p.code === "ELBHealthCheck" ? "ServiceSchedulerInitiated" : p.code === "EssentialContainerExited" ? "EssentialContainerExited" : "TaskFailedToStart") : undefined, stoppedReason: stopped ? st.stopped || p.msg : undefined, containers: [{ name: "memos", image: (JSON.parse((taskDefOf(s, x.taskDef) || { attrs: { container_definitions: "[{}]" } }).attrs.container_definitions)[0] || {}).image, lastStatus: stopped ? "STOPPED" : "RUNNING", exitCode: stopped && p.exit != null ? p.exit : undefined, reason: stopped && p.code === "CannotPullContainerError" ? p.msg : undefined }] }); } }
        return J({ tasks, failures: want.filter((w) => !tasks.some((t) => t.taskArn.endsWith(w.split("/").pop()))).map((w) => ({ arn: w, reason: "MISSING" })) }, flags);
      }
      if (op === "update-service") { const x = svcsIn().find((y) => y.name === flags.service || y.name === flags["service-name"] || y.name === pos[0]); const nm2 = flags.service || pos[0]; if (!x) return E404("UpdateService", "ServiceNotFoundException", "Service not found."); if (flags["desired-count"] != null) x.desired = Number(flags["desired-count"]); if (flags["force-new-deployment"]) x.deployedAt = s.tick || 0; void nm2; OD.note(s, "ecs-update-service"); return J({ service: { serviceName: x.name, desiredCount: x.desired, status: x.status, taskDefinition: x.taskDef } }, flags); }
      if (op === "describe-task-definition") { const t = taskDefOf(s, flags["task-definition"]); if (!t) return E404("DescribeTaskDefinition", "ClientException", "Unable to describe task definition."); const a2 = t.attrs; return J({ taskDefinition: { taskDefinitionArn: t.arn, family: a2.family, revision: t.rev, status: t.status, networkMode: a2.network_mode, requiresCompatibilities: a2.requires_compatibilities, cpu: String(a2.cpu), memory: String(a2.memory), executionRoleArn: a2.execution_role_arn, taskRoleArn: a2.task_role_arn, containerDefinitions: JSON.parse(a2.container_definitions) } }, flags); }
      if (op === "list-task-definitions") return J({ taskDefinitionArns: Object.values(A.ecs.taskdefs).flat().filter((t) => t.status === "ACTIVE" && (!flags["family-prefix"] || t.attrs.family.startsWith(flags["family-prefix"]))).map((t) => t.arn) }, flags);
      if (op === "wait") return fail("Waiter ServicesStable failed: Max attempts exceeded (the simulator's ECS answers right away: use describe-services)");
    }
    if (svc === "elbv2") {
      if (op === "describe-load-balancers") { const names = flags.names ? OD.list(flags.names).flatMap((x) => String(x).split(/\s+/)) : null; const lbs = all(s, "aws_lb").filter((l) => !names || names.includes(l.out.name)); if (names && !lbs.length) return E404("DescribeLoadBalancers", "LoadBalancerNotFound", `Load balancers '[${names.join(", ")}]' not found`); return J({ LoadBalancers: [...lbs.map((l) => ({ LoadBalancerArn: l.out.arn, DNSName: l.out.dns_name, CanonicalHostedZoneId: l.out.zone_id, LoadBalancerName: l.out.name, Scheme: l.attrs.internal ? "internal" : "internet-facing", VpcId: (find(s, "aws_subnet", (l.attrs.subnets || [])[0]) || { attrs: {} }).attrs.vpc_id, State: { Code: "active" }, Type: l.attrs.load_balancer_type || "application", AvailabilityZones: (l.attrs.subnets || []).map((id) => ({ ZoneName: (find(s, "aws_subnet", id) || { out: {} }).out.availability_zone, SubnetId: id })), SecurityGroups: l.attrs.security_groups || [] })), ...(A.elbs || []).filter((l) => !(l.deleting && l.deleting <= OD.now(s))).map((l) => ({ LoadBalancerName: l.name, DNSName: l.dns, Type: l.type, State: { Code: "active" }, Scheme: "internet-facing" }))] }, flags); }
      if (op === "describe-target-groups") return J({ TargetGroups: all(s, "aws_lb_target_group").map((t) => { const hc = (t.attrs.health_check || [])[0] || {}; return { TargetGroupArn: t.out.arn, TargetGroupName: t.out.name, Protocol: t.attrs.protocol, Port: t.attrs.port, VpcId: t.attrs.vpc_id, TargetType: t.attrs.target_type || "instance", HealthCheckPath: hc.path || "/", HealthCheckPort: hc.port || "traffic-port", Matcher: { HttpCode: hc.matcher || "200" }, LoadBalancerArns: all(s, "aws_lb_listener").filter((l) => (l.attrs.default_action || []).some((d) => d.target_group_arn === t.out.arn)).map((l) => l.attrs.load_balancer_arn) }; }) }, flags);
      if (op === "describe-listeners") return J({ Listeners: all(s, "aws_lb_listener").filter((l) => !flags["load-balancer-arn"] || l.attrs.load_balancer_arn === flags["load-balancer-arn"]).map((l) => ({ ListenerArn: l.out.arn, LoadBalancerArn: l.attrs.load_balancer_arn, Port: l.attrs.port, Protocol: l.attrs.protocol, SslPolicy: l.attrs.ssl_policy, Certificates: l.attrs.certificate_arn ? [{ CertificateArn: l.attrs.certificate_arn }] : undefined, DefaultActions: (l.attrs.default_action || []).map((d) => ({ Type: d.type, TargetGroupArn: d.target_group_arn, RedirectConfig: d.redirect ? { Protocol: d.redirect[0].protocol, Port: d.redirect[0].port, StatusCode: d.redirect[0].status_code } : undefined })) })) }, flags);
      if (op === "describe-target-health") {
        const tg = find(s, "aws_lb_target_group", flags["target-group-arn"]); if (!tg) return E404("DescribeTargetHealth", "TargetGroupNotFound", `Target groups '${flags["target-group-arn"]}' not found`);
        const desc = [];
        for (const x of Object.values(A.ecs.services).filter((y) => y.status === "ACTIVE" && y.lb.some((l) => l.target_group_arn === tg.out.arn))) {
          const st = OD.ecsServiceState(s, x); const t = st.targets.find((y) => y.tg.out.arn === tg.out.arn);
          const n = st.running || (t && x.desired ? x.desired : 0);
          for (let i = 0; i < n; i++) desc.push({ Target: { Id: `10.0.${3 + i}.${parseInt(OD.hash(x.arn + i).slice(0, 2), 16) % 200 + 20}`, Port: t ? t.port : 8081, AvailabilityZone: `${region}${"ab"[i % 2]}` }, HealthCheckPort: String(t ? t.hcPort : 8081), TargetHealth: t && t.state === "healthy" ? { State: "healthy" } : { State: "unhealthy", Reason: t ? t.reason : "Target.NotRegistered", Description: t && t.reason === "Target.Timeout" ? "Request timed out" : t && t.reason === "Target.ResponseCodeMismatch" ? `Health checks failed with these codes: [${st.hcCode}]` : "Health checks failed" } });
        }
        return J({ TargetHealthDescriptions: desc }, flags);
      }
    }
    if (svc === "logs") {
      if (op === "describe-log-groups") return J({ logGroups: Object.entries(A.logs).filter(([n]) => !flags["log-group-name-prefix"] || n.startsWith(flags["log-group-name-prefix"])).map(([n, g]) => ({ logGroupName: n, retentionInDays: g.retention || undefined, arn: `arn:aws:logs:${region}:${OD.ACCT}:log-group:${n}:*`, storedBytes: 18233 })) }, flags);
      if (op === "tail" || op === "filter-log-events" || op === "get-log-events") {
        const g = pos[0] || flags["log-group-name"]; if (!A.logs[g]) return E404(op === "tail" ? "StartLiveTail" : "FilterLogEvents", "ResourceNotFoundException", "The specified log group does not exist.");
        const lines = [];
        for (const x of Object.values(A.ecs.services).filter((y) => y.status === "ACTIVE")) {
          const td = taskDefOf(s, x.taskDef); if (!td) continue; const c = JSON.parse(td.attrs.container_definitions)[0] || {}; const lg = (c.logConfiguration || {}).options || {}; if (lg["awslogs-group"] !== g) continue;
          const st = OD.ecsServiceState(s, x); const stream = `${lg["awslogs-stream-prefix"] || "ecs"}/${c.name}/${HEXT(x.arn + "r0").slice(0, 32)}`;
          const p = st.problems[0];
          if (p && (p.code === "CannotPullContainerError" || p.code === "ResourceInitializationError")) continue;
          if (p && p.log) { lines.push(`2026-12-01T09:20:11.204000+00:00 ${stream} ${p.log}`); continue; }
          for (const l of st.logs && st.logs.length ? st.logs : [`2026/12/01 09:20:11 INFO memos started addr="" port=${OD.memosRuntime(s, c.image, {}).port} mode=prod`]) lines.push(`2026-12-01T09:20:11.204000+00:00 ${stream} ${l}`);
          if (st.targets.some((t) => t.state === "healthy")) lines.push(`2026-12-01T09:20:41.553000+00:00 ${stream} {"time":"2026-12-01T09:20:41Z","level":"INFO","msg":"GET /","status":200,"latency":"312µs","remote_ip":"10.0.1.77","user_agent":"ELB-HealthChecker/2.0"}`);
        }
        OD.note(s, "logs-tail");
        return ok(lines.join("\n") || "(no log events yet: tasks haven't started, so nothing has written to this log group)");
      }
    }
    if (svc === "acm") {
      const certs = Object.entries(A.acm).filter(([, c]) => (c.region || OD.REGION) === region);
      if (op === "list-certificates") return J({ CertificateSummaryList: certs.map(([arn, c]) => ({ CertificateArn: arn, DomainName: c.domain, SubjectAlternativeNameSummaries: [c.domain, ...c.sans], Status: c.status, Type: "AMAZON_ISSUED", InUse: all(s, "aws_lb_listener").some((l) => l.attrs.certificate_arn === arn) })) }, flags);
      if (op === "describe-certificate") { const c = A.acm[flags["certificate-arn"]]; if (!c) return E404("DescribeCertificate", "ResourceNotFoundException", `Could not find certificate ${flags["certificate-arn"]}.`); return J({ Certificate: { CertificateArn: flags["certificate-arn"], DomainName: c.domain, SubjectAlternativeNames: [c.domain, ...c.sans], Status: c.status, Type: "AMAZON_ISSUED", DomainValidationOptions: (c.dvo || []).map((d) => ({ DomainName: d.domain_name, ValidationStatus: c.status === "ISSUED" ? "SUCCESS" : "PENDING_VALIDATION", ResourceRecord: { Name: d.resource_record_name, Type: "CNAME", Value: d.resource_record_value }, ValidationMethod: "DNS" })), InUseBy: all(s, "aws_lb_listener").filter((l) => l.attrs.certificate_arn === flags["certificate-arn"]).map((l) => l.attrs.load_balancer_arn) } }, flags); }
    }
    if (svc === "route53") {
      if (op === "get-change") return J({ ChangeInfo: { Id: String(flags.id || pos[0] || ""), Status: "INSYNC", SubmittedAt: "2026-12-01T09:20:11.000Z" } }, flags);
      if (op === "change-resource-record-sets") {
        const id = String(flags["hosted-zone-id"] || "").replace(/^\/hostedzone\//, ""); const z = zoneById(s, id);
        if (!z) return E404("ChangeResourceRecordSets", "NoSuchHostedZone", `No hosted zone found with ID: ${id}`);
        let raw = String(flags["change-batch"] || ""); if (raw.startsWith("file://")) { const c = FS.read(s, FS.norm(s, raw.slice(7))); if (c === null) return fail(`\nError parsing parameter '--change-batch': Unable to load paramfile ${raw}: [Errno 2] No such file or directory: '${raw.slice(7)}'`, 252); raw = c; }
        let batch; try { batch = JSON.parse(raw); } catch (e) { return fail(`\nError parsing parameter '--change-batch': Invalid JSON: ${e.message}\nJSON received: ${raw.slice(0, 80)}`, 252); }
        for (const ch of batch.Changes || []) {
          const rr = ch.ResourceRecordSet || {}, name = String(rr.Name || "").replace(/\.$/, ""), type = rr.Type, act = ch.Action;
          if (!["CREATE", "UPSERT", "DELETE"].includes(act)) return E404("ChangeResourceRecordSets", "InvalidInput", `Invalid request: Expected Action to be CREATE, DELETE or UPSERT`, 254);
          if (name !== z[0] && !name.endsWith("." + z[0])) return E404("ChangeResourceRecordSets", "InvalidChangeBatch", `[RRSet with DNS name ${name}. is not permitted in zone ${z[0]}.]`);
          const vals = (rr.ResourceRecords || []).map((x) => x.Value);
          if (type === "SOA") {
            if (act !== "UPSERT") return E404("ChangeResourceRecordSets", "InvalidChangeBatch", "[A HostedZone must contain exactly one SOA record.]");
            const parts = String(vals[0] || "").trim().split(/\s+/);
            if (parts.length !== 7 || !/^\d+$/.test(parts[6])) return E404("ChangeResourceRecordSets", "InvalidChangeBatch", `[Invalid Resource Record: 'FATAL problem: InvalidSOA (SOA must have 7 fields: primary-ns hostmaster serial refresh retry expire minimum) encountered with '${vals[0] || ""}'']`);
            z[1].soaNeg = Number(parts[6]);
            continue;
          }
          const k = `${name}|${type}`;
          if (act === "DELETE") { if (!z[1].records[k]) return E404("ChangeResourceRecordSets", "InvalidChangeBatch", `[Tried to delete resource record set [name='${name}.', type='${type}'] but it was not found]`); delete z[1].records[k]; continue; }
          if (act === "CREATE" && z[1].records[k]) return E404("ChangeResourceRecordSets", "InvalidChangeBatch", `[Tried to create resource record set [name='${name}.', type='${type}'] but it already exists]`);
          z[1].records[k] = { name, type, ttl: rr.TTL, values: vals.length ? vals : undefined, alias: rr.AliasTarget ? { name: rr.AliasTarget.DNSName, zone_id: rr.AliasTarget.HostedZoneId, evaluate: !!rr.AliasTarget.EvaluateTargetHealth } : undefined, owner: "cli" };
          if (type === "NS") { const child = s.aws.route53[name]; if (child) child.delegated = true; }
        }
        OD.note(s, "route53-change");
        return J({ ChangeInfo: { Id: "/change/C" + OD.hash(raw).toUpperCase().slice(0, 12) + "XYZ", Status: "PENDING", SubmittedAt: "2026-12-01T09:20:11.000Z", Comment: batch.Comment } }, flags);
      }
      if (op === "list-hosted-zones") return J({ HostedZones: Object.entries(A.route53).map(([n, z]) => ({ Id: "/hostedzone/" + z.id, Name: n + ".", Config: { PrivateZone: false }, ResourceRecordSetCount: 2 + Object.keys(z.records).length })) }, flags);
      if (op === "list-resource-record-sets") { const id = String(flags["hosted-zone-id"] || "").replace(/^\/hostedzone\//, ""); const z = zoneById(s, id); if (!z) return E404("ListResourceRecordSets", "NoSuchHostedZone", `No hosted zone found with ID: ${id}`); return J({ ResourceRecordSets: [{ Name: z[0] + ".", Type: "NS", TTL: 172800, ResourceRecords: (z[1].ns || ["ns-1536.awsdns-00.co.uk.", "ns-512.awsdns-00.net.", "ns-0.awsdns-00.com.", "ns-1024.awsdns-00.org."]).map((v) => ({ Value: v })) }, { Name: z[0] + ".", Type: "SOA", TTL: 900, ResourceRecords: [{ Value: `${(z[1].ns || ["ns-1536.awsdns-00.co.uk."])[0]} awsdns-hostmaster.amazon.com. 1 7200 900 1209600 ${z[1].soaNeg ?? 86400}` }] }, ...Object.values(z[1].records).map((r) => ({ Name: r.name + ".", Type: r.type, TTL: r.ttl || undefined, AliasTarget: r.alias ? { HostedZoneId: r.alias.zone_id, DNSName: String(r.alias.name).replace(/\.?$/, "."), EvaluateTargetHealth: !!r.alias.evaluate } : undefined, ResourceRecords: r.values ? r.values.map((v) => ({ Value: v })) : undefined }))] }, flags); }
    }
    if (svc === "ec2") {
      const vpcs = all(s, "aws_vpc").map((v) => ({ VpcId: v.out.id, CidrBlock: v.attrs.cidr_block, IsDefault: false, State: "available", Tags: tagsOf(v) }));
      if (A.vpc) vpcs.push({ VpcId: A.vpc.id, CidrBlock: A.vpc.cidr, IsDefault: false, State: "available", Tags: [{ Key: "Name", Value: A.vpc.name }] });
      if (op === "describe-vpcs") return J({ Vpcs: vpcs }, flags);
      if (op === "describe-subnets") return J({ Subnets: [...all(s, "aws_subnet").map((x) => ({ SubnetId: x.out.id, VpcId: x.attrs.vpc_id, CidrBlock: x.attrs.cidr_block, AvailabilityZone: x.out.availability_zone, MapPublicIpOnLaunch: !!x.attrs.map_public_ip_on_launch, Tags: tagsOf(x) })), ...(A.vpc ? [...A.vpc.public, ...A.vpc.private].map((x) => ({ SubnetId: x.id, VpcId: A.vpc.id, CidrBlock: x.cidr })) : [])] }, flags);
      if (op === "describe-nat-gateways") return J({ NatGateways: [...all(s, "aws_nat_gateway").map((n) => ({ NatGatewayId: n.out.id, SubnetId: n.attrs.subnet_id, State: "available", VpcId: (find(s, "aws_subnet", n.attrs.subnet_id) || { attrs: {} }).attrs.vpc_id, NatGatewayAddresses: [{ AllocationId: n.attrs.allocation_id, PublicIp: (find(s, "aws_eip", n.attrs.allocation_id) || { out: {} }).out.public_ip }], Tags: tagsOf(n) })), ...(A.vpc && A.vpc.nat ? [{ NatGatewayId: "nat-0" + OD.hash(A.vpc.id).slice(0, 16), State: "available", VpcId: A.vpc.id }] : [])] }, flags);
      if (op === "describe-addresses") return J({ Addresses: all(s, "aws_eip").map((e) => ({ AllocationId: e.out.id, PublicIp: e.out.public_ip, Domain: "vpc", AssociationId: all(s, "aws_nat_gateway").some((n) => n.attrs.allocation_id === e.out.id) ? "eipassoc-0" + OD.hash(e.out.id).slice(0, 16) : undefined, Tags: tagsOf(e) })) }, flags);
      if (op === "describe-internet-gateways") return J({ InternetGateways: all(s, "aws_internet_gateway").map((g) => ({ InternetGatewayId: g.out.id, Attachments: g.attrs.vpc_id ? [{ State: "available", VpcId: g.attrs.vpc_id }] : [], Tags: tagsOf(g) })) }, flags);
      if (op === "describe-route-tables") return J({ RouteTables: all(s, "aws_route_table").map((t) => ({ RouteTableId: t.out.id, VpcId: t.attrs.vpc_id, Routes: [{ DestinationCidrBlock: (find(s, "aws_vpc", t.attrs.vpc_id) || { attrs: {} }).attrs.cidr_block, GatewayId: "local", State: "active" }, ...(t.attrs.route || []).map((r) => ({ DestinationCidrBlock: r.cidr_block, GatewayId: r.gateway_id || undefined, NatGatewayId: r.nat_gateway_id || undefined, State: "active" }))], Associations: all(s, "aws_route_table_association").filter((x) => x.attrs.route_table_id === t.out.id).map((x) => ({ SubnetId: x.attrs.subnet_id, RouteTableAssociationId: x.out.id })), Tags: tagsOf(t) })) }, flags);
      if (op === "describe-security-groups") return J({ SecurityGroups: all(s, "aws_security_group").map((g) => ({ GroupId: g.out.id, GroupName: g.out.name, Description: g.out.description, VpcId: g.attrs.vpc_id, IpPermissions: rulesFor(s, g.out.id, "ingress").map(perm), IpPermissionsEgress: rulesFor(s, g.out.id, "egress").map(perm), Tags: tagsOf(g) })) }, flags);
      if (op === "describe-availability-zones") return J({ AvailabilityZones: ["a", "b", "c"].map((x) => ({ ZoneName: region + x, State: "available", RegionName: region })) }, flags);
      if (op === "describe-volumes") return J({ Volumes: (A.volumes || []).map((v) => ({ VolumeId: v.id, Size: v.size, State: v.state || "in-use", VolumeType: "gp3", Tags: [{ Key: "kubernetes.io/created-for/pvc/name", Value: v.pvc }] })) }, flags);
      if (op === "describe-instances") return J({ Reservations: A.eks ? A.eks.nodeGroups.map((g) => ({ Instances: Array.from({ length: g.desired }, (_, i) => ({ InstanceId: "i-0" + OD.hash(g.name + i).slice(0, 16), InstanceType: g.instance, State: { Name: "running" } })) })) : [] }, flags);
    }
    if (svc === "iam") {
      if (op === "get-role") { const r = A.iam.roles[flags["role-name"]]; if (!r) return E404("GetRole", "NoSuchEntity", `The role with name ${flags["role-name"]} cannot be found.`); return J({ Role: { RoleName: flags["role-name"], Arn: r.arn, AssumeRolePolicyDocument: r.trust, CreateDate: "2026-11-29T10:15:02+00:00" } }, flags); }
      if (op === "list-roles") return J({ Roles: Object.entries(A.iam.roles).map(([n, r]) => ({ RoleName: n, Arn: r.arn })) }, flags);
      if (op === "list-attached-role-policies") { const r = A.iam.roles[flags["role-name"]]; if (!r) return E404("ListAttachedRolePolicies", "NoSuchEntity", `The role with name ${flags["role-name"]} cannot be found.`); return J({ AttachedPolicies: (r.attached || []).map((p) => ({ PolicyName: p.split("/").pop(), PolicyArn: p })) }, flags); }
      if (op === "list-role-policies") { const r = A.iam.roles[flags["role-name"]]; if (!r) return E404("ListRolePolicies", "NoSuchEntity", `The role with name ${flags["role-name"]} cannot be found.`); return J({ PolicyNames: Object.keys(r.inline || {}) }, flags); }
      if (op === "list-open-id-connect-providers") return J({ OpenIDConnectProviderList: Object.keys(A.iam.oidc).map((k) => ({ Arn: k })) }, flags);
    }
    if (svc === "eks") {
      if (op === "list-clusters") return J({ clusters: A.eks ? [A.eks.name] : [] }, flags);
      if (op === "describe-cluster") { if (!A.eks || A.eks.name !== flags.name) return E404("DescribeCluster", "ResourceNotFoundException", `No cluster found for name: ${flags.name}.`); return J({ cluster: { name: A.eks.name, version: A.eks.version, status: "ACTIVE", endpoint: A.eks.endpoint, identity: { oidc: { issuer: "https://" + A.eks.oidc } } } }, flags); }
      if (op === "list-addons") { if (!A.eks) return E404("ListAddons", "ResourceNotFoundException", `No cluster found for name: ${flags["cluster-name"]}.`); return J({ addons: [...Object.keys(A.eks.addons || {}), ...Object.keys(A.eks.extraAddons || {})] }, flags); }
      if (op === "list-nodegroups") return J({ nodegroups: A.eks ? A.eks.nodeGroups.map((g) => g.name) : [] }, flags);
      if (op === "get-token") return J({ kind: "ExecCredential", apiVersion: "client.authentication.k8s.io/v1beta1", status: { expirationTimestamp: "2026-12-03T10:14:00Z", token: "k8s-aws-v1.aHR0cHM6Ly9zdHMuZXUtd2VzdC0yLmFtYXpvbmF3cy5jb20v" } }, flags);
      if (op === "update-kubeconfig") {
        if (!flags.name) return fail("aws: error: the following arguments are required: --name", 252);
        if (!A.eks || A.eks.name !== flags.name || region !== OD.REGION) return E404("DescribeCluster", "ResourceNotFoundException", `No cluster found for name: ${flags.name}.${A.eks && region !== OD.REGION ? ` (It's in ${OD.REGION}; you asked ${region}.)` : ""}`);
        s.k8s.ctx = `arn:aws:eks:${OD.REGION}:${OD.ACCT}:cluster/${A.eks.name}`; s.k8s.ctxBroken = false;
        OD.note(s, "kubeconfig");
        return ok(`Added new context ${s.k8s.ctx} to ${OD.HOME}/.kube/config`);
      }
    }
    if (svc === "ce" || svc === "resourcegroupstaggingapi") return J({ note: "(simulated) Cost Explorer isn't simulated. Look for the things that bill by the hour: aws ec2 describe-nat-gateways · aws elbv2 describe-load-balancers · aws ecs list-clusters · aws eks list-clusters · aws ec2 describe-addresses" }, flags);
    return fail(`\naws: error: argument operation: Invalid choice, or not supported by the simulator: ${svc} ${op || ""}\n\nTry: aws help`, 252);
  };
  const tagsOf = (x) => Object.entries(x.out.tags_all || x.attrs.tags || {}).map(([Key, Value]) => ({ Key, Value }));
  const perm = (r) => ({ IpProtocol: r.proto, FromPort: r.from, ToPort: r.to, IpRanges: r.cidr ? [{ CidrIp: r.cidr }] : [], UserIdGroupPairs: r.sg ? [{ GroupId: r.sg }] : [] });
  function ecsEvents(s, x, st) {
    const ev = [];
    const t = "2026-12-01T09:2";
    if (!st.problems.length && x.desired) { ev.push({ message: `(service ${x.name}) has reached a steady state.`, createdAt: `${t}4:11+00:00` }); if (st.targets.length) ev.push({ message: `(service ${x.name}) registered 1 targets in (target-group ${st.targets[0].tg.out.arn})`, createdAt: `${t}1:02+00:00` }); ev.push({ message: `(service ${x.name}) has started 1 tasks: (task ${HEXT(x.arn + "r0").slice(0, 32)}).`, createdAt: `${t}0:09+00:00` }); }
    else if (st.problems.length) {
      const p = st.problems[0];
      if (p.code === "ELBHealthCheck") ev.push({ message: `(service ${x.name}) (port ${st.targets[0].port}) is unhealthy in (target-group ${st.targets[0].tg.out.arn}) due to (reason ${st.targets[0].reason === "Target.Timeout" ? "Request timed out" : st.targets[0].reason === "Target.ResponseCodeMismatch" ? `Health checks failed with these codes: [${st.hcCode}]` : "Health checks failed"}).`, createdAt: `${t}3:40+00:00` }, { message: `(service ${x.name}) has stopped 1 running tasks: (task ${HEXT(x.arn + "s0").slice(0, 32)}).`, createdAt: `${t}3:41+00:00` });
      else if (p.code === "EssentialContainerExited") ev.push({ message: `(service ${x.name}) has stopped 1 running tasks: (task ${HEXT(x.arn + "s0").slice(0, 32)}).`, createdAt: `${t}1:15+00:00` });
      else ev.push({ message: `(service ${x.name}) failed to launch a task with (error ${p.msg.split(":")[0]}).`, createdAt: `${t}1:15+00:00` });
      ev.push({ message: `(service ${x.name}) has started 1 tasks: (task ${HEXT(x.arn + "s1").slice(0, 32)}).`, createdAt: `${t}0:09+00:00` });
      if (x.deployedAt && (s.tick || 0) - x.deployedAt > 3) ev.unshift({ message: `(service ${x.name}) deployment ecs-svc/${parseInt(OD.hash(x.taskDef), 16)} deployment failed: tasks failed to start.`, createdAt: `${t}9:59+00:00` });
    }
    return ev;
  }
})();
