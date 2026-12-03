# Launch Desk

**A whole-project DevOps simulator.** Ops Desk gives you on-call tickets. Launch Desk gives you a *project*: take one real app, [Tchatchouang-David/TODO](https://github.com/Tchatchouang-David/TODO) (Next.js + SQLite), from "works on my machine" all the way to production on AWS EKS, then tear it down safely.

You join *Listly*, a fictional startup, as their DevOps engineer. Coworkers send you tickets. You work in a **VS Code-style editor** (file explorer, tabs, syntax highlighting, a 🌐 browser preview) and a **terminal**. A grader checks the *state of the world*, not what you typed: is the image under 300 MB? Is the pod Ready? Is the site on trusted HTTPS? Did CI really run on your PR?

Everything runs in your browser. There are no real servers, no AWS account, no bill and no build step.

## The project, sprint by sprint

| Sprint | Rank | Tickets |
|---|---|---|
| Day 1 · Onboarding | DevOps Trainee | Run the app locally: `npm ci`, build, start, look at it |
| 1 · Containers | Junior DevOps Engineer | Dockerfile + .dockerignore · volumes so data survives · **multi-stage**, non-root, < 300 MB |
| 2 · Infrastructure as Code | DevOps Engineer | Terraform remote state (S3 + `use_lockfile`) · VPC module · EKS v21 + ECR · NGINX Ingress + ArgoCD via `helm_release` · cert-manager + ExternalDNS with IRSA |
| 3 · CI/CD | Platform Engineer | GitHub Actions: lint/build/Docker/Trivy on every PR · push to ECR with **GitHub OIDC** (no keys) · Terraform fmt/validate in CI |
| 4 · GitOps on EKS | Senior DevOps Engineer | Helm chart · ArgoCD Application · *incident:* pod stuck Pending (EBS CSI + gp3) · Ingress + Let's Encrypt · the full CI → CD loop |
| 5 · Production | DevOps Lead | *incident:* `runAsNonRoot` hardening breaks prod · teardown in the right order, nothing left billing |

The stack mirrors [EKS-memos-deployment](https://github.com/EnamulRahman/EKS-memos-deployment): Terraform modules for VPC/EKS/IRSA, `helm_release` for NGINX Ingress, cert-manager, ExternalDNS and ArgoCD, an ArgoCD Application, GitHub Actions, and a safe teardown order.

**Your work carries forward, like a real job.** When you resolve a ticket, the next one starts from *your* files, branch, laptop and (simulated) cloud. Teammates' changes arrive on GitHub the way real ones do, and you `git pull` them. If you jump ahead (tick **Unlock every ticket**) or get stuck, a ticket can start from the team's reference version of everything before it instead; the banner above "Done when" lets you switch.

## Built for learning (and for ADHD brains)

Every ticket has, in the 🧭 Guide on the right:

- **🧒 Explain it like I'm 12**: an everyday analogy first.
- **🎯 Your mission** and **⏱ a time estimate**.
- **🧭 Steps** written as guiding questions (they point you in the right direction, they don't hand you commands), **📚 words you'll meet**, and **⚠️ watch out for** (symptoms, not fixes).
- **💡 Three hints** (nudge → closer → almost there), revealed one at a time.
- **🏁 The final answer**, hidden behind a button, for when you're truly stuck.

**💬 Ask Maya**, your supervisor, is a chat panel (top bar). She coaches with questions instead of answers:

- **Built-in coach** (free, offline): reads your last command's output and explains ~40 common errors in plain words, explains terms ("what's a PVC?"), gives the next nudge for whichever "Done when" check is still open ("I'm stuck"), and hands out hints on request.
- **AI mode** (optional): paste your own Anthropic API key in ⚙️ and Maya becomes a real conversation powered by Claude. She sees the ticket, your checks, your last command and output, and the open file, and is instructed not to write your solution for you. The key stays in that browser (it isn't synced) and is sent only to `api.anthropic.com`; usage is billed to your account.

The left panel shows a live **✅ Done when** checklist that ticks itself as you work. After you resolve a ticket you get a senior's debrief, a **🎤 one-line interview story** (collected under *Stories*) and a **🧑‍🤝‍🧑 team habit** (standups, PR descriptions, incident notes), useful prep for a team-based production simulation.

## Use it on your phone, personal laptop and work laptop

Progress and the work on each ticket save automatically in the browser. Press **☁️ Sync** to move between devices:

- **GitHub Gist sync (automatic):** paste a GitHub token that has *only* the `gist` scope. Your save goes into a secret gist, and every connected device pulls and merges it when it opens and pushes after you work. The token stays in that browser's local storage and is never put in links.
- **A link:** a short link (with a QR code) carries your progress; a longer link also carries your files and terminal for the current ticket.
- **A save file:** download it, put it in your cloud drive or email, and load it on the other device.

Loading always **merges**: resolved tickets are never lost, and for each ticket the most recently worked-on version wins.

## What's simulated

- **Shell:** files, pipes, `&&`/`||`, redirects, `$(…)`, `grep`, `sed -i`, `yq -i`, `curl`, `code FILE` (opens the editor), `open URL` (opens the preview).
- **npm + the app:** `npm ci`, `npm run build` (knows about `output: "standalone"`), `npm start` on port 3000.
- **Docker:** a Dockerfile analyser that really "builds" an image filesystem: multi-stage, `COPY --from`, `--chown`, users, `.dockerignore`, the layer cache, image size and architecture. The app's runtime behaviour follows from it: missing `.next/static` → unstyled page; macOS `node_modules` copied in → `invalid ELF header`; a root-owned data folder → `SQLITE_CANTOPEN`. Plus volumes, `push`/`pull` to ECR and `trivy`.
- **Terraform:** a real HCL parser and evaluator (references, `jsonencode`, `file()`, policy documents, modules), `init/plan/apply/destroy/fmt/validate/output/state`, an S3 backend with locking, and a simulated AWS behind it (S3, ECR, IAM + OIDC, VPC, EKS, Route 53). The terraform-aws-modules VPC, EKS (v21, with its renamed inputs) and IRSA modules are modelled.
- **Kubernetes on EKS:** Deployments → pods (ImagePullBackOff, CrashLoopBackOff, OOMKilled, CreateContainerConfigError, probes, Multi-Attach), PVCs and StorageClasses with the EBS CSI driver and IRSA, Services, Ingress via NGINX + an NLB, cert-manager certificates, ExternalDNS records, and `kubectl get/describe/logs/apply/delete/rollout/scale/port-forward/exec`.
- **Helm:** a Go-template engine (`include`, `toYaml | nindent`, `if/range/with`, helpers), `helm create/lint/template/install/list`.
- **ArgoCD:** Applications that read *GitHub* (not your laptop), render Helm charts, automated sync, prune, self-heal and health; `argocd login/app get/sync/history`.
- **Git + GitHub:** branches, commits, push, pull, a protected `main`, push protection for secrets, `gh pr create/checks/merge`, `gh run list/view --log-failed`, secrets.
- **GitHub Actions:** workflows run on push/PR from the pushed commit in a fresh runner: `actions/checkout`, `setup-node`, `docker/build-push-action`, `aws-actions/configure-aws-credentials` (OIDC trust policies are actually evaluated), `amazon-ecr-login`, `trivy-action`, `setup-terraform` and more, with `needs`, `if`, `permissions`, outputs, and loop detection for bots that push.

Type `help` in the terminal, or open the 📒 Binder, for a cheat sheet.

**Layout (desktop):** hide the left **◧ Task** and right **Guide ◨** panels from the top bar, drag the bar between the editor and the terminal (or use the arrow keys on it; double-click resets), press **▢** on either one to maximise it, and **⛶** for full screen. Your layout is remembered on that device.

## Security & privacy

- **No real credentials are in this repo.** Every key, token, password and AWS account ID you see in the simulator (e.g. account `111122223333`, AWS's documentation example) is fake.
- **Your own tokens stay in your browser.** The optional GitHub token (Gist sync) and Anthropic API key (Ask Maya AI mode) are kept in that browser's local storage, are never put in sync links or save files, and are only sent to `api.github.com` and `api.anthropic.com`. Use a GitHub token with only the `gist` scope, and an Anthropic key with a spend limit. Don't save them on a shared computer.
- **Sync links and save files are treated as untrusted.** Loading one asks first, and its contents are cleaned so they can't inject anything into the page. A strict Content-Security-Policy blocks scripts and connections to any other site, and the app refuses to run inside another site's frame.

## Run it

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

To host it on GitHub Pages: Settings → Pages → *Deploy from a branch* → `main` / root.

When you change any CSS or JS, bump the `?v=` number on the links in `index.html`, so browsers load the new files together instead of mixing cached old ones.

## Tests

```bash
node test/engine.test.js      # every ticket starts unsolved and its reference solution passes the grader (-v to see output)
node test/wrong.test.js       # tempting-but-wrong fixes are rejected
node test/ui.test.js          # plays all 19 tickets through the real UI (Playwright; serve the folder on :8765 first)
node test/sync.test.js        # two browsers sync progress and work both ways (serve on :8765 first)
node test/coach.test.js       # the built-in coach explains and nudges without leaking solutions
node test/flex.test.js        # reasonable variations (other ports, names, file names) are accepted
node test/carry.test.js       # the whole project as one continuous world (each ticket starts from your previous one)
```

## Project layout

```
index.html          page shell
css/style.css       styles
js/core.js          helpers, tokenizer, JSON virtual filesystem, command runner, HTTP routing
js/app-files.js     the TODO app's source, as it appears in your editor
js/shell.js         shell commands, npm, the app on your laptop, curl
js/docker.js        Dockerfile analyser, images, containers, volumes, registry, Trivy
js/terraform.js     HCL parser/evaluator, plan/apply/destroy, fmt, simulated AWS, aws CLI
js/helm.js          Go-template engine and chart rendering
js/k8s.js           Kubernetes objects and controllers, kubectl, helm, argocd, ingress/DNS/TLS
js/git.js           git and the gh CLI, pull requests, branch protection
js/ci.js            GitHub Actions runner
js/ref.js           reference answers (Dockerfile, Terraform, workflows, Helm chart, ArgoCD app)
js/tickets.js       the Listly story: tickets, briefings, hints, nudges, graders, debriefs, interview lines
js/coach.js         Ask Maya: built-in coach (errors, words, nudges) and optional AI mode
js/game.js          UI: landing, desk, VS Code mock, preview, terminal, grading, saving, sync
vendor/             js-yaml and qrcode-generator (MIT)
```

## Adding a ticket

Add an object to `OD.TICKETS` in `js/tickets.js` with a `brief` (eli12, what, why, words, steps, traps), three `hints`, a `solution` (commands and `{ f, c }` file writes), `checks(state)` returning `{ label, ok }`, a `debrief`, an `interview` line and a `team` habit. Use `pre(state)` to plant a problem. Then run `node test/engine.test.js`.

---

Listly, its people, its AWS account and its domain are fictional. Launch Desk is an independent learning project in the style of [Ops Desk](https://github.com/EnamulRahman/ops-desk).
