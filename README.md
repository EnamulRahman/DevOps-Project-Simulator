# Launch Desk

**A whole-project DevOps simulator with two portals.** Pick a portal and rebuild a real project, one ticket at a time, from "works on my machine" to production on AWS and back down again:

- **🟧 ECS portal**, based on [EnamulRahman/memos-aws-infra](https://github.com/EnamulRahman/memos-aws-infra): Memos on ECS Fargate behind an ALB with HTTPS, Terraform modules, GitHub OIDC, build → deploy → rollback → destroy workflows.
- **☸️ EKS portal**, based on [EnamulRahman/EKS-memos-deployment](https://github.com/EnamulRahman/EKS-memos-deployment): a three-AZ VPC, EKS with managed nodes, IRSA, NGINX Ingress + cert-manager + ExternalDNS + ArgoCD via `helm_release`, GitOps manifests, a Makefile, pre-commit and CI.

When you finish the last ticket, your repo on the simulated GitHub has **the same files, with the same content, as the real one**. The last ticket lists any file that still differs.

You're the DevOps engineer in a small team. Coworkers send you tickets. You work in a **VS Code-style editor** (file explorer, tabs, syntax highlighting, a 🌐 browser preview of Memos) and a **terminal**. A grader checks the *state of the world*, not what you typed: is the image under 100 MB and non-root? Does `https://…/healthz` answer? Did the deploy workflow really run after a good build?

Everything runs in your browser. There are no real servers, no AWS account, no bill and no build step. Each portal saves its progress separately, and you can switch portals from the ☰ menu.

## The projects, sprint by sprint

**ECS portal (12 tickets)**

| Sprint | Rank | Tickets |
|---|---|---|
| Day 1 · Onboarding | DevOps Trainee | Run `neosmemo/memos:stable` on your laptop |
| 1 · Containers | Junior DevOps Engineer | Single-stage build from source (2.79 GB) · **multi-stage** + `.dockerignore`, non-root, < 100 MB |
| 2 · Foundations | DevOps Engineer | Bootstrap state bucket + ECR · GitHub **OIDC** roles (no stored keys) + `gh secret set` · push the first amd64 image |
| 3 · Infrastructure as Code | Platform Engineer | VPC, NAT and security groups · ACM, ALB, ECS Fargate, Route 53: go live on HTTPS with an http→https redirect |
| 4 · CI/CD | Senior DevOps Engineer | `build.yml` · `deploy.yml` after a good build + health check · *incident drill:* roll back to the previous image |
| 5 · Production | DevOps Lead | `destroy.yml` and the README |

**EKS portal (11 tickets)**

| Sprint | Rank | Tickets |
|---|---|---|
| Day 1 · Onboarding | DevOps Trainee | A versioned S3 bucket for Terraform state |
| 1 · Network + cluster | Junior DevOps Engineer | Three-AZ VPC module · EKS cluster, `update-kubeconfig` |
| 2 · Add-ons | DevOps Engineer | IRSA for cert-manager/ExternalDNS · NGINX Ingress, cert-manager, ExternalDNS and ArgoCD with `helm_release` |
| 3 · GitOps + incidents | Platform Engineer | ClusterIssuer + Memos + ArgoCD Application · *incident:* certificate never Ready (NXDOMAIN cached by the SOA) · *incident:* 502 because Kubernetes injected `MEMOS_PORT` |
| 4 · Automation | Senior DevOps Engineer | Makefile + cost check · pre-commit + CI |
| 5 · Teardown | DevOps Lead | Delete in the safe order, prove nothing's left, write the README |

**⌨ A real VS Code editor.** The editor is Monaco, the editor inside VS Code, with the Dark+ colours and the **Material Icon Theme** (Dockerfiles get the Docker icon, `.github/workflows` its own folder, and so on). Like VS Code with the Docker, HashiCorp Terraform, GitHub Actions and Kubernetes extensions installed, it gives you:

- **Suggestions and autocomplete** as you type: Dockerfile instructions, base images and `--from=` stage names; Terraform blocks, resource types, arguments, `var.`/`local.`/`module.`/resource references and your local modules' inputs and outputs; workflow keys, actions and their inputs, `${{ secrets. }}` from your repo; Kubernetes manifest snippets and keys.
- **Red squiggles** for mistakes (Terraform syntax, YAML errors, Dockerfile typos), counted in the status bar (⊗ errors ⚠ warnings; click to jump).
- **Format Document** (Shift+Alt+F; `terraform fmt` for .tf), find/replace (Ctrl+F/Ctrl+H), the command palette (F1), multi-cursor, bracket colours, sticky scroll, minimap and undo across terminal changes.
- **Ctrl+P** to open any file by name, and a VS Code status bar (Ln/Col, spaces, encoding, language).

On phones the simple editor is used, since Monaco is hard to type in on a touch keyboard. The **⌨ VS Code editor / ✎ Simple editor** button in the status bar switches between them on any device.

**🐙 The GitHub tab** (open it from the editor's tab bar) is a small GitHub: browse the repo's code, commits and pull requests, set **Actions secrets**, press **Run workflow** on any `workflow_dispatch` workflow, and watch runs → jobs → steps with logs you can expand, as on github.com.

**Your work carries forward, like a real job.** When you resolve a ticket, the next one starts from *your* files, git history, laptop and (simulated) cloud. If you jump ahead (tick **Unlock every ticket**) or get stuck, a ticket can start from the team's reference version of everything before it instead. The banner above "Done when" lets you switch.

## Built for learning (and for ADHD brains)

Every ticket has, in the 🧭 Guide on the right:

- **🧒 Explain it like I'm 12**: an everyday analogy first.
- **🎯 Your mission** and **⏱ a time estimate**.
- **🧭 Steps** written as guiding questions (they point you in the right direction, they don't hand you commands), **📚 words you'll meet**, and **⚠️ watch out for** (symptoms, not fixes).
- **💡 Three hints** (nudge → closer → almost there), revealed one at a time.
- **🏁 The final answer**, hidden behind a button, for when you're truly stuck.

**💬 Ask Maya**, your supervisor, is a chat panel (top bar). She coaches with questions instead of answers:

- **Built-in coach** (free, offline): reads your last command's output and explains common errors in plain words (exec format error, NXDOMAIN, 502, CannotPullContainerError…), explains terms ("what's IRSA?"), gives the next nudge for whichever "Done when" check is still open ("I'm stuck"), and hands out hints on request.
- **AI mode** (optional): paste your own Anthropic API key in ⚙️ and Maya becomes a real conversation powered by Claude. She sees the ticket, your checks, your last command and output, and the open file, and is instructed not to write your solution for you. The key stays in that browser (it isn't synced) and is sent only to `api.anthropic.com`; usage is billed to your account.

The left panel shows a live **✅ Done when** checklist that ticks itself as you work. After you resolve a ticket you get a senior's debrief, a **🎤 one-line interview story** (collected under *Stories*) and a **🧑‍🤝‍🧑 team habit** (standups, PR descriptions, incident notes), useful prep for a team-based production simulation.

## Use it on your phone, personal laptop and work laptop

Progress and the work on each ticket save automatically in the browser. Press **☁️ Sync** to move between devices:

- **GitHub Gist sync (automatic):** paste a GitHub token that has *only* the `gist` scope. Your save goes into a secret gist, and every connected device pulls and merges it when it opens and pushes after you work. The token stays in that browser's local storage and is never put in links.
- **A link:** a short link (with a QR code) carries your progress; a longer link also carries your files and terminal for the current ticket.
- **A save file:** download it, put it in your cloud drive or email, and load it on the other device.

Loading always **merges**: resolved tickets are never lost, and for each ticket the most recently worked-on version wins.

## What's simulated

- **Shell:** files, pipes, `&&`/`||`, redirects, `$(…)`, bash `if`/`[[ ]]`, `grep`, `sed -i`, `curl`, `sleep`, `make`, `pre-commit`, `code FILE` (opens the editor), `open URL` (opens the preview).
- **Memos + Docker:** a Dockerfile analyser that really "builds" an image: Go and pnpm stages, `COPY --from`, users, `.dockerignore`, the layer cache, image size and CPU architecture (an arm64 image on Fargate → `exec format error`). Plus `run`, `ps`, `logs`, `push`/`pull` to ECR, `buildx --platform`.
- **Terraform:** a real HCL parser and evaluator (references, `count`, `for_each`, `for`, splats, `jsonencode`, `file()`, local and registry modules), `init/plan/apply/destroy/fmt/validate/output/state`, S3 backends with locking, and a simulated AWS behind it: S3, ECR, IAM + OIDC, VPC/NAT/security groups, ACM, ALB, ECS Fargate, Route 53, CloudWatch, EKS. Plus the `aws` CLI.
- **Kubernetes on EKS:** Deployments → pods, Services (including the service-link env vars), Ingress via NGINX + an NLB, cert-manager certificates and ACME DNS checks, ExternalDNS records, IRSA, and `kubectl get/describe/logs/apply/delete/rollout`.
- **Helm + ArgoCD:** `helm_release` from Terraform; ArgoCD Applications that read *GitHub* (not your laptop), with automated sync, prune and self-heal.
- **Git + GitHub:** branches, commits, push, pull, `gh secret set`, `gh workflow run`, `gh run list/view`, and the 🐙 GitHub tab.
- **GitHub Actions:** workflows run from the pushed commit in a fresh runner: `push` with `paths`, `workflow_run`, `workflow_dispatch` with inputs, `needs`, `if`, outputs, OIDC role assumption (trust policies are actually evaluated), ECR login, Terraform and ECS deploy steps.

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
node test/engine.test.js      # both portals: every ticket starts unsolved, its reference solution passes, and the final repo equals the real one (-v for output)
node test/wrong.test.js       # tempting-but-wrong fixes are rejected
node test/ui.test.js          # plays all 23 tickets + the GitHub tab through the real UI (Playwright)
node test/sync.test.js        # two browsers sync both ways; each portal keeps its own progress
node test/editor.test.js      # the VS Code editor: icons, suggestions per file type, squiggles, Ctrl+P, saving
node test/coach.test.js       # the built-in coach explains and nudges without leaking solutions
node test/flex.test.js        # reasonable variations (other ports, names, file names) are accepted
node test/carry.test.js       # the whole project as one continuous world (each ticket starts from your previous one)
```

The Playwright tests need no server: `test/serve.js` serves this folder to the browser at `http://launchdesk.test/`. To test a deployed copy instead, set `LD_URL` (e.g. `LD_URL=https://…/index.html`).

## Project layout

```
index.html          page shell
css/style.css       styles
js/core.js          helpers, tokenizer, JSON virtual filesystem, command runner, HTTP routing
js/shell.js         shell commands, npm, the app on your laptop, curl
js/docker.js        Dockerfile analyser, images, containers, volumes, registry, Trivy
js/terraform.js     HCL parser/evaluator, plan/apply/destroy, fmt
js/aws.js           simulated AWS (VPC, ALB, ECS, ACM, Route 53, …) and the aws CLI
js/helm.js          Go-template engine and chart rendering
js/k8s.js           Kubernetes objects and controllers, kubectl, helm, argocd, ingress/DNS/TLS
js/git.js           git and the gh CLI, pull requests, branch protection
js/ci.js            GitHub Actions runner
js/ref-ecs.js       every file of memos-aws-infra (the ECS portal's answers + the Memos source)
js/ref-eks.js       every file of EKS-memos-deployment (the EKS portal's answers)
js/tickets.js       ticket framework shared by both portals (grader helpers, world building, carry-over)
js/tickets-ecs.js   ECS portal tickets: briefings, hints, nudges, graders, debriefs, interview lines
js/tickets-eks.js   EKS portal tickets
js/coach.js         Ask Maya: built-in coach (errors, words, nudges) and optional AI mode
js/editor.js        the VS Code editor: Monaco, Material icons, suggestions, hovers, squiggles, formatting
js/game.js          UI: portal picker, desk, VS Code mock, Memos preview, GitHub tab, terminal, grading, saving, sync
vendor/             js-yaml, qrcode-generator, Monaco Editor 0.52.2 and a Material Icon Theme subset (all MIT)
tools/              build-material-icons.js (rebuilds vendor/material-icons.js from the icon theme package)
```

## Adding a ticket

Add an object to the `tickets` list in `js/tickets-ecs.js` or `js/tickets-eks.js` with a `brief` (eli12, what, why, words, steps, traps), three `hints`, a `solution` (commands, `{ f, c }` repo-file writes and `{ h, c }` home-folder writes), `checks(state)` returning `{ label, ok }`, a `debrief`, an `interview` line and a `team` habit. Use `pre(state)` to plant a problem. Then run `node test/engine.test.js` (it also checks the final repo still equals the real one).

---

The team, its people and its AWS account are fictional; the two projects are EnamulRahman's. Launch Desk is an independent learning project in the style of [Ops Desk](https://github.com/EnamulRahman/ops-desk).
