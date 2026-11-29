// Launch Desk — the reference ("final answer") files for every ticket. Ticket setups replay these, so later tickets start
// from a working version of everything before them, exactly like joining a team with a working main branch.
(() => {
  "use strict";
  const OD = window.OD;
  const R = (OD.REF = {});

  R.dockerignore = `# Things Docker should NOT copy into the image
node_modules
.next
data
*.db
.git
.github
terraform
charts
argocd
platform
Dockerfile
.dockerignore
.env*
npm-debug.log*
`;

  R.dockerfileBasic = `# Start from an image that already has Node.js installed
FROM node:22

# Work inside /app in the image
WORKDIR /app

# 1) Copy only the dependency list first, then install.
#    Docker caches this step, so it only re-runs when package*.json changes.
COPY package.json package-lock.json ./
RUN npm ci

# 2) Copy the rest of the code and build the app
COPY . .
RUN npm run build

# The app listens on port 3000
EXPOSE 3000
CMD ["npm", "start"]
`;

  R.nextConfig = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Build a self-contained server (.next/standalone) that only includes the files it needs
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
`;

  R.dockerfile = `# ---------- Stage 1: deps — install ALL dependencies (the build needs the dev ones too)
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---------- Stage 2: builder — compile the app
FROM node:22-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---------- Stage 3: runner — only what's needed to RUN it (this is the image we ship)
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \\
    PORT=3000 \\
    HOSTNAME=0.0.0.0 \\
    DATABASE_PATH=/data/todos.db

# A normal (non-root) user, and a /data folder it owns for the SQLite file
RUN groupadd --system --gid 1001 nodejs \\
 && useradd --system --uid 1001 --gid nodejs nextjs \\
 && mkdir -p /data && chown nextjs:nodejs /data

# The standalone server + the static files (CSS/JS) + public/ (icons)
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
`;

  // ---------------------------------------------------------------- Terraform
  R.bootstrap = `# Creates the S3 bucket that stores Terraform's state for the main config.
# Run this ONCE, with local state (it can't store its own state in a bucket that doesn't exist yet).
terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "eu-west-2"
}

data "aws_caller_identity" "current" {}

resource "aws_s3_bucket" "state" {
  # Bucket names are global across ALL of AWS, so add the account ID to make it unique
  bucket = "listly-tfstate-\${data.aws_caller_identity.current.account_id}"
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
`;

  R.versions = `terraform {
  required_version = ">= 1.10"

  backend "s3" {
    bucket       = "listly-tfstate-111122223333"
    key          = "todo/terraform.tfstate"
    region       = "eu-west-2"
    encrypt      = true
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.0"
    }
  }
}

provider "aws" {
  region = local.region
}
`;
  R.versionsNoHelm = R.versions.replace(/    helm = \{\n      source  = "hashicorp\/helm"\n      version = "~> 3.0"\n    \}\n/, "");

  R.locals = `locals {
  name   = "todo-eks"
  region = "eu-west-2"
  domain = "lab.listly.dev"

  tags = {
    Project     = "todo"
    Environment = "lab"
    ManagedBy   = "terraform"
  }
}
`;

  R.vpc = `module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.0"

  name = local.name
  cidr = "10.0.0.0/16"

  azs             = ["\${local.region}a", "\${local.region}b", "\${local.region}c"]
  private_subnets = ["10.0.1.0/24", "10.0.2.0/24", "10.0.3.0/24"]
  public_subnets  = ["10.0.4.0/24", "10.0.5.0/24", "10.0.6.0/24"]

  enable_nat_gateway   = true
  single_nat_gateway   = true
  enable_dns_hostnames = true

  # Tell Kubernetes which subnets it may put load balancers in
  public_subnet_tags = {
    "kubernetes.io/role/elb" = 1
  }

  private_subnet_tags = {
    "kubernetes.io/role/internal-elb" = 1
  }

  tags = local.tags
}
`;

  R.eks = (addons = "") => `module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.0"

  name               = local.name
  kubernetes_version = "1.34"

  endpoint_public_access                   = true
  enable_cluster_creator_admin_permissions = true
  enable_irsa                              = true

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets

  addons = {
    coredns    = {}
    kube-proxy = {}
    vpc-cni = {
      before_compute = true
    }${addons}
  }

  eks_managed_node_groups = {
    default = {
      ami_type       = "AL2023_x86_64_STANDARD"
      instance_types = ["t3.large"]

      min_size     = 1
      max_size     = 3
      desired_size = 2
    }
  }

  tags = local.tags
}
`;
  R.ebsAddon = `
    aws-ebs-csi-driver = {
      service_account_role_arn = module.ebs_csi_irsa.arn
    }`;

  R.ecr = `resource "aws_ecr_repository" "todo" {
  name                 = "todo"
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  tags = local.tags
}

output "ecr_repository_url" {
  value = aws_ecr_repository.todo.repository_url
}
`;

  R.helmProvider = `# Lets Terraform install Helm charts into the EKS cluster
provider "helm" {
  kubernetes = {
    host                   = module.eks.cluster_endpoint
    cluster_ca_certificate = base64decode(module.eks.cluster_certificate_authority_data)

    exec = {
      api_version = "client.authentication.k8s.io/v1beta1"
      command     = "aws"
      args        = ["eks", "get-token", "--cluster-name", module.eks.cluster_name]
    }
  }
}

resource "helm_release" "nginx_ingress" {
  name             = "nginx-ingress"
  repository       = "https://helm.nginx.com/stable"
  chart            = "nginx-ingress"
  namespace        = "nginx-ingress"
  create_namespace = true
  depends_on       = [module.eks]

  values = [file("\${path.module}/../helm/nginx-ingress.yaml")]
}

resource "helm_release" "argocd" {
  name             = "argocd"
  repository       = "https://argoproj.github.io/argo-helm"
  chart            = "argo-cd"
  namespace        = "argocd"
  create_namespace = true
  depends_on       = [module.eks]

  values = [file("\${path.module}/../helm/argocd.yaml")]
}
`;
  R.helmDns = `
resource "helm_release" "cert_manager" {
  name             = "cert-manager"
  repository       = "https://charts.jetstack.io"
  chart            = "cert-manager"
  namespace        = "cert-manager"
  create_namespace = true
  depends_on       = [module.eks]

  values = [file("\${path.module}/../helm/cert-manager.yaml")]

  set = [
    {
      name  = "serviceAccount.annotations.eks\\\\.amazonaws\\\\.com/role-arn"
      value = module.cert_manager_irsa.arn
    }
  ]
}

resource "helm_release" "external_dns" {
  name             = "external-dns"
  repository       = "https://kubernetes-sigs.github.io/external-dns/"
  chart            = "external-dns"
  namespace        = "external-dns"
  create_namespace = true
  depends_on       = [module.eks]

  values = [file("\${path.module}/../helm/external-dns.yaml")]

  set = [
    {
      name  = "serviceAccount.annotations.eks\\\\.amazonaws\\\\.com/role-arn"
      value = module.external_dns_irsa.arn
    }
  ]
}
`;
  R.valuesNginx = `controller:
  ingressClass:
    name: nginx
    setAsDefaultIngress: true
  service:
    type: LoadBalancer
    annotations:
      service.beta.kubernetes.io/aws-load-balancer-type: "nlb"
`;
  R.valuesArgo = `configs:
  params:
    server.insecure: true
`;
  R.valuesCertManager = `crds:
  enabled: true
`;
  R.valuesExternalDns = `provider:
  name: aws

env:
  - name: AWS_DEFAULT_REGION
    value: eu-west-2

domainFilters:
  - lab.listly.dev

policy: sync
registry: txt
txtOwnerId: todo-eks
`;
  R.irsa = `data "aws_route53_zone" "lab" {
  name = local.domain
}

# IRSA = "IAM Roles for Service Accounts": a pod gets an AWS role, with no keys stored anywhere
module "cert_manager_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts"
  version = "~> 6.0"

  name            = "cert-manager"
  use_name_prefix = false

  attach_cert_manager_policy    = true
  cert_manager_hosted_zone_arns = [data.aws_route53_zone.lab.arn]

  oidc_providers = {
    this = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["cert-manager:cert-manager"]
    }
  }

  tags = local.tags
}

module "external_dns_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts"
  version = "~> 6.0"

  name            = "external-dns"
  use_name_prefix = false

  attach_external_dns_policy    = true
  external_dns_hosted_zone_arns = [data.aws_route53_zone.lab.arn]

  oidc_providers = {
    this = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["external-dns:external-dns"]
    }
  }

  tags = local.tags
}
`;
  R.ebsIrsa = `
module "ebs_csi_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts"
  version = "~> 6.0"

  name            = "ebs-csi"
  use_name_prefix = false

  attach_ebs_csi_policy = true

  oidc_providers = {
    this = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["kube-system:ebs-csi-controller-sa"]
    }
  }

  tags = local.tags
}
`;
  R.clusterIssuer = `apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: platform@listly.dev
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
      - dns01:
          route53:
            region: eu-west-2
        selector:
          dnsZones:
            - lab.listly.dev
`;
  R.storageClass = `apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: ebs.csi.aws.com
parameters:
  type: gp3
  encrypted: "true"
volumeBindingMode: WaitForFirstConsumer
reclaimPolicy: Delete
allowVolumeExpansion: true
`;
  R.githubOidc = `# Lets GitHub Actions log in to AWS with a short-lived token instead of stored keys
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "github_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Only workflows running on main in listly/todo may use this role
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:listly/todo:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "github_ci" {
  name               = "github-ci-todo"
  assume_role_policy = data.aws_iam_policy_document.github_trust.json
}

resource "aws_iam_role_policy" "ecr_push" {
  name = "ecr-push"
  role = aws_iam_role.github_ci.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:PutImage",
        ]
        Resource = aws_ecr_repository.todo.arn
      },
    ]
  })
}

output "github_ci_role_arn" {
  value = aws_iam_role.github_ci.arn
}
`;
  R.outputsMessy = `output "cluster_name" {
    value = module.eks.cluster_name
}
output "vpc_id" {
value=module.vpc.vpc_id
}
`;
  R.outputsTidy = `output "cluster_name" {
  value = module.eks.cluster_name
}
output "vpc_id" {
  value = module.vpc.vpc_id
}
`;

  // ---------------------------------------------------------------- GitHub Actions
  R.ci = `name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  app:
    name: Lint & build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npm run build

  image:
    name: Docker build & scan
    runs-on: ubuntu-latest
    needs: app
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/build-push-action@v6
        with:
          context: .
          load: true
          tags: todo:ci-\${{ github.sha }}
      - uses: aquasecurity/trivy-action@0.33.1
        with:
          image-ref: todo:ci-\${{ github.sha }}
          severity: CRITICAL,HIGH
          ignore-unfixed: true
          exit-code: "1"
`;
  R.ciTerraform = `
  terraform:
    name: Terraform checks
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: terraform
    steps:
      - uses: actions/checkout@v4
      - uses: hashicorp/setup-terraform@v3
      - run: terraform fmt -check -recursive
      - run: terraform init -backend=false
      - run: terraform validate
`;
  R.release = (bump = "") => `name: Release

on:
  push:
    branches: [main]

permissions:
  contents: read
  id-token: write   # lets the job ask GitHub for an OIDC token

env:
  AWS_REGION: eu-west-2
  ECR_REPOSITORY: todo

jobs:
  push-image:
    name: Build & push to ECR
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::111122223333:role/github-ci-todo
          aws-region: \${{ env.AWS_REGION }}

      - id: ecr
        uses: aws-actions/amazon-ecr-login@v2

      - uses: docker/setup-buildx-action@v3

      - uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: \${{ steps.ecr.outputs.registry }}/\${{ env.ECR_REPOSITORY }}:\${{ github.sha }}
${bump}`;
  R.bump = `
  deploy:
    name: Point the Helm chart at the new image
    runs-on: ubuntu-latest
    needs: push-image
    steps:
      - uses: actions/checkout@v4
        with:
          token: \${{ secrets.GITOPS_TOKEN }}   # the deploy bot may push to main

      - name: Bump image.tag
        run: |
          yq -i '.image.tag = "\${{ github.sha }}"' charts/todo/values.yaml
          git config user.name "listly-deploy-bot"
          git config user.email "deploy-bot@listly.dev"
          git add charts/todo/values.yaml
          git commit -m "deploy: todo \${{ github.sha }} [skip ci]"
          git push origin main
`;

  // ---------------------------------------------------------------- Helm chart
  R.chartYaml = `apiVersion: v2
name: todo
description: The Listly todo app
type: application
version: 0.1.0
appVersion: "0.1.0"
`;
  R.values = (tag) => `image:
  repository: 111122223333.dkr.ecr.eu-west-2.amazonaws.com/todo
  tag: "${tag}"
  pullPolicy: IfNotPresent

# SQLite = one file on one disk = ONE replica. Don't scale this up.
replicaCount: 1

service:
  port: 80

persistence:
  size: 1Gi
  storageClass: gp3

resources:
  requests:
    cpu: 100m
    memory: 192Mi
  limits:
    memory: 384Mi

ingress:
  enabled: false
  host: todo.lab.listly.dev
`;
  R.deployment = (sec = "") => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}
  labels:
    app: {{ .Release.Name }}
spec:
  replicas: {{ .Values.replicaCount }}
  strategy:
    type: Recreate   # stop the old pod before starting the new one: the disk can only attach to one node
  selector:
    matchLabels:
      app: {{ .Release.Name }}
  template:
    metadata:
      labels:
        app: {{ .Release.Name }}
    spec:
      securityContext:
        fsGroup: 1001   # makes the volume writable for the app's group
      containers:
        - name: todo
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports:
            - name: http
              containerPort: 3000
          env:
            - name: DATABASE_PATH
              value: /data/todos.db
          readinessProbe:
            httpGet:
              path: /
              port: http
          livenessProbe:
            httpGet:
              path: /
              port: http
            initialDelaySeconds: 10
          resources:
            {{- toYaml .Values.resources | nindent 12 }}${sec}
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: {{ .Release.Name }}-data
`;
  R.secHardened = `
          securityContext:
            runAsNonRoot: true
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]`;
  R.secFixed = `
          securityContext:
            runAsNonRoot: true
            runAsUser: 1001
            runAsGroup: 1001
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]`;
  R.service = `apiVersion: v1
kind: Service
metadata:
  name: {{ .Release.Name }}
  labels:
    app: {{ .Release.Name }}
spec:
  selector:
    app: {{ .Release.Name }}
  ports:
    - name: http
      port: {{ .Values.service.port }}
      targetPort: http
`;
  R.pvc = `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ .Release.Name }}-data
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: {{ .Values.persistence.storageClass }}
  resources:
    requests:
      storage: {{ .Values.persistence.size }}
`;
  R.ingress = `{{- if .Values.ingress.enabled }}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ .Release.Name }}
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - {{ .Values.ingress.host }}
      secretName: {{ .Release.Name }}-tls
  rules:
    - host: {{ .Values.ingress.host }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: {{ .Release.Name }}
                port:
                  number: {{ .Values.service.port }}
{{- end }}
`;
  R.argoApp = `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: todo
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io   # deleting the app also deletes what it deployed
spec:
  project: default
  source:
    repoURL: https://github.com/listly/todo.git
    targetRevision: main
    path: charts/todo
    helm:
      valueFiles:
        - values.yaml
  destination:
    server: https://kubernetes.default.svc
    namespace: todo
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
`;
})();
