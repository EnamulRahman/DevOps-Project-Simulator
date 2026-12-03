// Launch Desk: "Ask Maya", your supervisor. A built-in coach (offline: reads your last error, explains words,
// nudges you toward the next unfinished check) and an optional AI mode that uses your own Anthropic API key.
// Either way the rule is the same: questions and nudges, not answers.
(() => {
  "use strict";
  const OD = window.OD;
  const strip = (h) => String(h || "").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"');

  // ------------------------------------------------------------------ what common errors mean (explain + ask, never fix)
  const ERRORS = [
    [/exec format error/, "The image was built for a different processor. Your Mac is ARM (arm64); Fargate and the EKS nodes are x86 (amd64).", "Which `docker build` flag picks the platform the image is built for?"],
    [/pattern dist\/\*: no matching files found/, "The Go server embeds the built website, and that folder was empty when Go compiled.", "Was the frontend built before `go build`? In a multi-stage build, did you copy its output into the exact folder the server embeds?"],
    [/ERR_PNPM_NO_LOCKFILE|frozen-lockfile/, "pnpm was told to install exactly what the lock file says, but there's no lock file in that folder.", "By the time this line runs, which files have been copied in? Is pnpm-lock.yaml one of them?"],
    [/NXDOMAIN|no such host|DNS problem/, "Let's Encrypt asked DNS for the challenge record and was told \"that name doesn't exist\". Resolvers remember that answer for a while.", "Does `dig TXT _acme-challenge.<host>` find the record now? If yes, how long may a \"doesn't exist\" answer be cached? Look at the zone's SOA record."],
    [/502 Bad Gateway/, "The load balancer reached the app's address, but nothing answered on the port it tried.", "Which port is the app actually listening on (its logs)? Which port is the Service/target group sending to? For Memos, also check the MEMOS_PORT variable inside the pod."],
    [/504 Gateway Time-out/, "The load balancer waited and nobody answered in time: usually a security group or the wrong port.", "Does the task's security group allow the app's port from the load balancer's security group?"],
    [/ImageNotFoundException|requested image not found/, "ECR has no image with that tag.", "Which tags does `aws ecr describe-images --repository-name memos` list? Is the tag a full 40-character commit SHA?"],
    [/A full 40-character commit SHA is required/, "The deploy workflow only accepts a full commit SHA as the image tag, on purpose.", "Where can you see the full SHA of a commit? (git log, the Actions run, or the 🐙 GitHub tab)"],
    [/CannotPullContainerError/, "ECS couldn't download the image for the task.", "Does that exact image:tag exist in ECR, and can the task's execution role pull it? Did you pass `image_url` to Terraform?"],
    [/failed health checks|unhealthy/i, "The load balancer's health check (/healthz) isn't getting a 200 from the task.", "Which port and path does the target group check? Which port does the container listen on?"],
    [/port is already allocated|EADDRINUSE/, "Two programs can't listen on the same port, like two people answering the same phone. Something already has it.", "What's still running from before? Try `jobs` and `docker ps`."],
    [/invalid ELF header/, "A package inside the image was built for your Mac, but the container runs Linux. It came from your laptop's node_modules.", "Which file decides what Docker is allowed to copy from your laptop?"],
    [/Could not find a production build/, "The app was asked to start, but nothing has been built yet.", "Which step makes the production build, and did it run (and succeed) before this one?"],
    [/Cannot find module '.*server\.js'/, "Node looked for server.js where you told it to start, and it isn't there.", "Where did you copy the standalone output to? `docker exec <container> ls -la /app` (or build first and look)."],
    [/SQLITE_CANTOPEN|unable to open database file|EACCES: permission denied, mkdir/, "The app can't write its database file. It's a permissions problem: the folder belongs to someone else.", "Who owns the database folder, and which user is the app running as? Compare them."],
    [/pull access denied|Unable to find image|manifest unknown|not found: manifest/, "Docker (or Kubernetes) can't find an image with that exact name and tag.", "Check the spelling and tag. Does `docker images` (or `aws ecr describe-images`) list exactly that?"],
    [/failed to compute cache key.*not found|"\/.*": not found/, "A COPY line asked for a file that isn't there.", "Is that file in the build folder, or is `.dockerignore` hiding it? If it's from another stage, did that stage really create it?"],
    [/ENOENT.*package\.json|Could not read package\.json/, "npm went looking for package.json and the folder was empty.", "In your Dockerfile, what has been copied in by the time this line runs?"],
    [/do not have the required package\(s\) installed|typescript/i, "The build needs some dev-only packages (like TypeScript), and they weren't installed in that stage.", "How did you install packages in the build stage? Is anything leaving dev dependencies out?"],
    [/no basic auth credentials/, "You're pushing to ECR without being logged in. Registries need a login, just like a website.", "How do you get an ECR password from the aws CLI and hand it to `docker login`?"],
    [/tag is immutable|cannot be overwritten/, "Our ECR repo never lets a tag be reused. Once pushed, a tag is permanent.", "What could you tag the image with that's different every time?"],
    [/BucketAlreadyExists|bucket name is not available/, "S3 bucket names are shared by every AWS customer in the world, and someone already has that one.", "What could you add to the name so it's unique to us?"],
    [/Backend initialization required|Module not installed|Inconsistent dependency lock file|terraform init/, "Terraform's setup changed (a new backend, module or provider), so it needs to prepare again.", "Which command prepares a Terraform folder? Run it in the same folder."],
    [/Unsupported argument|not expected here/, "Terraform doesn't recognise one of the names you used.", "Read the error's line number and any \"Did you mean…\". Is it a typo, or a name from a different module version?"],
    [/Reference to undeclared|Unsupported attribute/, "You referred to something Terraform can't find (or it has no such attribute).", "Is that thing declared, and is the name spelled exactly the same? Check the \"Did you mean\" suggestion."],
    [/Missing required argument/, "A resource or module is missing a setting it can't live without.", "The error names the argument. Which value should go there?"],
    [/You must be logged in to the server \(Unauthorized\)/, "The cluster doesn't recognise you as allowed in.", "When the cluster was created, was its creator given admin access? Look at the EKS module's inputs."],
    [/localhost:8080 was refused/, "kubectl doesn't know which cluster to talk to yet, so it tries your own laptop.", "Which aws command writes the cluster's details into kubectl's config?"],
    [/forbidden: User|is forbidden/, "Helm tried to install into the cluster before your access was fully set up.", "How can you make a Terraform resource wait until another one is completely finished?"],
    [/no matches for kind/, "Kubernetes doesn't know that kind of object. Either the apiVersion is wrong, or its CRD isn't installed yet.", "Which apiVersion goes with this kind? And which tool installs that object type?"],
    [/GH006|Protected branch|protected branch hook declined/, "main is protected: nobody pushes to it directly, not even you. Changes go through pull requests.", "What's the branch → push → PR flow?"],
    [/has no upstream branch/, "Git doesn't know where on GitHub this branch should go yet.", "The error itself suggests a command. What does it say?"],
    [/nothing to commit/, "Git sees no new changes since your last commit.", "Did you save and `git add` your changes? What does `git status` say?"],
    [/Could not load credentials|id-token/, "The CI job couldn't get AWS credentials. With OIDC, the job has to be allowed to ask GitHub for an ID token.", "What does the workflow's `permissions:` section allow?"],
    [/AssumeRoleWithWebIdentity/, "AWS refused to let CI use the role: the role's trust policy doesn't match GitHub's token.", "Which repo and branch does the token say it's from (it's in the log), and what does your trust policy expect?"],
    [/ImagePullBackOff|ErrImagePull/, "The cluster can't download the image the pod asks for.", "Does that exact image and tag exist in ECR?"],
    [/CrashLoopBackOff|OOMKilled/, "The container starts, then dies, over and over.", "What do the pod's logs say? (`kubectl logs`, add `--previous` if needed)"],
    [/unbound immediate PersistentVolumeClaims|storageclass.*not found|waiting for a volume to be created|no persistent volumes available/, "The pod is waiting for a disk, and nothing is delivering one.", "Which StorageClass does the claim ask for? Does it exist, and is there a driver that can actually create disks?"],
    [/\bPending\b/, "The pod hasn't been placed on a node yet: something it needs isn't ready.", "Describe the pod (and anything it's waiting for) and read the Events at the bottom. What's it waiting on?"],
    [/CreateContainerConfigError|non-numeric user/, "Kubernetes refused to start the container because of its security settings.", "What exactly does the Event say? What does Kubernetes need in order to verify the user isn't root?"],
    [/DependencyViolation/, "AWS won't delete the network because something is still inside it, something Terraform didn't create.", "What did Kubernetes create in AWS for you? (Load balancers? Disks?)"],
    [/RepositoryNotEmpty/, "That ECR repo still has images, and it isn't set to force-delete.", "For this ticket, is deleting it actually what Dan asked for?"],
    [/Multi-Attach/, "An EBS disk can only be attached to one node at a time, and the old pod still has it.", "During a rollout, do the old and new pods overlap? Which Deployment strategy avoids that?"],
    [/SSL certificate problem/, "The HTTPS certificate isn't a real, trusted one yet.", "What does `kubectl describe certificate -n memos` say? Is the ClusterIssuer pointing at the Let's Encrypt production server?"],
    [/Could not resolve host/, "That hostname has no DNS record (yet).", "Which tool creates DNS records here, and does it have permission and an Ingress to work from?"],
    [/503 Service Temporarily Unavailable/, "The Ingress works, but there's no healthy pod behind the Service.", "Does `kubectl get endpoints -n memos` show anything? Do the Service's selector and port match the pods?"],
    [/Empty reply from server/, "Something answered on the port, then hung up. Usually the port mapping points at the wrong port inside.", "Which port does the app listen on inside the container, and what did you map?"],
    [/command not found/, "That command doesn't exist here. Either a typo, or the tool isn't installed (in CI, you install tools with an action).", "Check the spelling. Type `help` to see what's available."],
    [/does not match template `labels`/, "A Deployment finds its pods by label, and your selector doesn't match the pod template's labels.", "Put the selector next to the template labels. Are they identical?"],
    [/strict decoding error: unknown field/, "Kubernetes doesn't recognise one of the field names (often a typo or wrong indentation).", "Look at the field the error names. Is it spelled and indented correctly?"],
    [/app path does not exist|unable to resolve .* to a commit|Repository not found/, "ArgoCD reads GitHub, and can't find that path or branch there.", "Is your change committed AND pushed (and merged, if it targets main)? Is the path spelled the same?"],
    [/Internal Server Error|status(code)?:? 500|\b500\b/, "The app is up, but it crashed while handling the request.", "What do the logs say? (`docker logs …` or `kubectl logs …`)"],
  ];
  OD.COACH_ERRORS = ERRORS;
  const fmtCode = (s) => String(s);

  // ------------------------------------------------------------------ a small dictionary, explained simply
  const EXTRA = {
    docker: "Docker packs an app and everything it needs into an image (a lunchbox), so it runs the same anywhere.",
    image: "A packed, read-only lunchbox: the app + Node + its packages. You build it once and run it anywhere.",
    container: "A running copy of an image. Throw it away and start a new one any time.",
    ".dockerignore": "A list of files and folders Docker must NOT copy into the image (like .gitignore, but for Docker).",
    dockerfile: "The recipe Docker follows, top to bottom, to build an image.",
    terraform: "A tool where you WRITE what infrastructure you want, and it creates or changes AWS to match.",
    state: "Terraform's notebook of everything it made, so it knows what to change next time.",
    module: "A reusable package of Terraform code, like a Lego kit (the VPC module builds ~20 things).",
    provider: "Terraform's plug-in for talking to something (AWS, Helm…).",
    kubernetes: "A robot manager for containers: you say \"keep 1 running\" and it keeps it running.",
    pod: "Kubernetes' smallest unit: one (or a few) containers running together.",
    deployment: "Tells Kubernetes \"keep N copies of this pod running\", and handles updates.",
    service: "A stable name and port in front of pods, because pods come and go.",
    ingress: "A rule that sends web visitors for a hostname to the right Service.",
    helm: "An app store for Kubernetes. A chart = templates + values.",
    chart: "A Helm package: YAML templates with blanks, plus values.yaml to fill them in.",
    argocd: "A robot that makes the cluster match what's in Git, all the time (GitOps).",
    gitops: "Git is the boss: change Git, and the cluster follows.",
    ci: "Continuous Integration: a robot that tests every change automatically.",
    cd: "Continuous Delivery: every good change gets deployed automatically.",
    "pull request": "Asking to merge your branch into main, so others (and CI) can check it first.",
    branch: "Your own copy of the code to work on without touching main.",
    ecr: "Amazon's private garage for Docker images.",
    eks: "AWS running Kubernetes' control centre for you.",
    vpc: "Your own fenced-off network inside AWS.",
    subnet: "A slice of the VPC. Public = faces the internet; private = hidden behind it.",
    nat: "A one-way door: private servers can go out to the internet, but nobody can come in.",
    iam: "AWS's permission system: who can do what.",
    role: "A set of AWS permissions someone (or something) can temporarily become.",
    irsa: "Gives one pod its own AWS role, with no keys stored anywhere.",
    oidc: "A way for one system to prove who it is to another with a signed token. GitHub uses it to log in to AWS.",
    pvc: "A pod's request for a disk: \"I need 1Gi\".",
    storageclass: "A menu item for disks: which driver and which type (e.g. gp3).",
    namespace: "A folder inside the cluster that keeps related things together.",
    "cert-manager": "Gets and renews HTTPS certificates automatically.",
    "external-dns": "Writes DNS records (the internet's phone book) for your Ingresses.",
    trivy: "A scanner that lists known security holes (CVEs) in an image.",
    cve: "A publicly known security bug, with an ID.",
    sqlite: "A whole database in one file. Simple, but only one app should write to it.",
    yaml: "A config format where indentation is meaning.",
    hcl: "Terraform's language: blocks with { } and settings with =.",
    port: "A numbered door on a computer. Our Memos image listens on 8081 (MEMOS_PORT); the official image uses 5230.",
    volume: "Storage that lives outside a container, so data survives replacing it.",
    "multi-stage": "A Dockerfile with several FROMs: build in one stage, ship only the result in the last.",
    root: "The all-powerful user (uid 0). Apps shouldn't run as root.",
    uid: "A user's number. Kubernetes checks numbers, not names.",
    nlb: "Network Load Balancer: AWS's fast front door that spreads traffic.",
    "load balancer": "A front door that spreads visitors across servers.",
    probe: "Kubernetes regularly asking the app \"are you OK?\".",
    rollout: "Replacing old pods with new ones during a deploy.",
    finalizer: "\"Before deleting me, clean up my stuff.\"",
    "branch protection": "A rule on main: changes only through PRs with green checks.",
    workflow: "A GitHub Actions file: WHEN (on:) to run WHAT (jobs → steps).",
    secret: "A hidden value (like a token) a workflow can use without showing it.",
  };
  const ALIASES = { dockerignore: ".dockerignore", "docker ignore": ".dockerignore", pvcs: "pvc", "persistentvolumeclaim": "pvc", "persistent volume claim": "pvc", "storage class": "storageclass", "argo": "argocd", "argo cd": "argocd", "pr": "pull request", "prs": "pull request", "gh actions": "workflow", "github actions": "workflow", "k8s": "kubernetes", "nat gateway": "nat", "tf": "terraform", "cert manager": "cert-manager", "externaldns": "external-dns", "external dns": "external-dns", "multistage": "multi-stage", "multi stage": "multi-stage", "lb": "load balancer", "elb": "load balancer", "readiness": "probe", "liveness": "probe", "iam role": "role", "dns": "external-dns" };
  let GLOSS = null;
  const glossary = () => {
    if (GLOSS) return GLOSS;
    GLOSS = { ...EXTRA };
    for (const t of OD.TICKETS || []) for (const [w, d] of (t.brief && t.brief.words) || []) { const k = strip(w).toLowerCase().replace(/\s*\(.*\)\s*/, "").trim(); if (!GLOSS[k]) GLOSS[k] = strip(d); }
    return GLOSS;
  };
  function findTerm(q) {
    const G = glossary(), text = " " + q.toLowerCase().replace(/[?!.,"']/g, " ") + " ";
    for (const [a, k] of Object.entries(ALIASES)) if (text.includes(` ${a} `)) return k;
    let best = null;
    for (const k of Object.keys(G)) if (k.length > 1 && text.includes(` ${k} `) && (!best || k.length > best.length)) best = k;
    return best;
  }

  // ------------------------------------------------------------------ the built-in coach
  const pick = (arr, n) => arr[n % arr.length];
  OD.coachReply = (s, t, question, mem = {}) => {
    const q = String(question || "").trim(), lq = q.toLowerCase();
    let checks = [];
    try { checks = t.checks(s); } catch { checks = []; }
    const firstBad = checks.findIndex((c) => !c.ok);
    const nudge = firstBad >= 0 ? (t.nudges || [])[firstBad] : null;
    const last = s.last;
    const diagnose = () => {
      if (!last || (!last.code && !/Internal Server Error|CrashLoopBackOff|ImagePullBackOff|Pending|CreateContainerConfigError|SSL certificate problem|503 Service|502 Bad Gateway|504 Gateway|NXDOMAIN|exec format error|False\s+memos-tls/.test(last.out))) return null;
      const hit = ERRORS.find(([re]) => re.test(last.out));
      if (!hit && !last.code) return null;
      if (!hit) return `Your last command (\`${last.cmd}\`) failed. Read the last few lines of its output slowly: what is it complaining about, in one sentence? Tell me, and we'll work out the next step.`;
      return `That error, in plain words: ${hit[1]}\n\n👉 ${hit[2]}`;
    };
    const askingAnswer = /\b(answer|solution|solve it|just tell me|give me the (code|command|file)|do it for me|i give up)\b/.test(lq);
    if (askingAnswer) {
      mem.answerAsks = (mem.answerAsks || 0) + 1;
      return mem.answerAsks < 2 ? "I'd rather you get there yourself, because that's how it sticks. 💪 Tell me the last thing you tried and what happened, and I'll point you at the next bit.\n\n(If you really need it, the 🏁 Final answer is in the Guide. Using it is fine.)" : "Fair enough. It's in the 🧭 Guide under 🏁 **Final answer**. Before running each step, read it and say to yourself *why* it's there. Then come back and tell me what clicked.";
    }
    if (/^(hi|hey|hello|yo|hiya|morning|afternoon)\b/.test(lq)) return `Hi! 👋 You're on **${t.id}: ${t.title}**. ${checks.filter((c) => c.ok).length}/${checks.length} done so far.\n\nAsk me what an error means, what a word means, or just say "I'm stuck".`;
    if (/\bhint\b/.test(lq)) { mem.hint = Math.min((mem.hint || 0) + 1, t.hints.length); return `Hint ${mem.hint}/${t.hints.length}: ${t.hints[mem.hint - 1]}${mem.hint < t.hints.length ? "\n\nAsk again for a stronger one." : ""}`; }
    if (/\b(error|broke|broken|fail|failed|failing|doesn'?t work|not working|wrong|red|crash)\b/.test(lq) || /what does (this|that|it) mean/.test(lq)) { const d = diagnose(); if (d) return d; }
    const term = /\b(what('?s| is| are| does)|explain|meaning|mean|define|difference)\b/.test(lq) && findTerm(q);
    if (term) return `**${term}**: ${glossary()[term]}\n\n👉 Where does it come up in this ticket? Try saying it back to me in your own words.`;
    if (/\b(why)\b/.test(lq) && !/\b(error|fail)/.test(lq)) return `Why this ticket matters: ${strip(t.brief.why)}\n\n👉 Which part of that would you want to explain in an interview?`;
    if (/\b(done|finished|check|progress|how am i)\b/.test(lq)) return checks.length ? `${checks.filter((c) => c.ok).length}/${checks.length} done:\n${checks.map((c) => `${c.ok ? "✓" : "○"} ${c.label}`).join("\n")}${nudge ? `\n\n👉 Next: ${nudge}` : "\n\nAll green: press **Resolve ticket**! 🎉"}` : "Nothing to check yet.";
    if (/\b(stuck|next|now what|what now|what do i do|where do i start|help|lost|confused|start|how do i)\b/.test(lq) || !q) {
      const d = diagnose();
      if (d) return d;
      if (!nudge) return "Every check is green. 🎉 Press **Resolve ticket** on the left.";
      return `One thing at a time. 👉 ${nudge}${(mem.stuck = (mem.stuck || 0) + 1) > 2 ? "\n\nStill stuck? Ask me for a *hint*, or tell me exactly what you tried and what it printed." : ""}`;
    }
    const fallbackTerm = findTerm(q);
    if (fallbackTerm) return `**${fallbackTerm}**: ${glossary()[fallbackTerm]}`;
    const d = diagnose();
    if (d) return `${d}\n\n(I'm the built-in coach, so I mostly understand errors, words and "I'm stuck". For open questions, turn on AI mode with ⚙️.)`;
    return pick(["Good question. I'm the built-in coach, so I'm best at: *\"what does this error mean?\"*, *\"what is IRSA?\"*, *\"I'm stuck\"* and *\"hint\"*. For open-ended questions, switch on AI mode with ⚙️.", "Hmm, I don't know that one. Try asking about an error, a word (\"what's IRSA?\") or say \"I'm stuck\". AI mode (⚙️) can handle anything."], q.length) + (nudge ? `\n\nMeanwhile 👉 ${nudge}` : "");
  };

  // ------------------------------------------------------------------ AI mode (your own Anthropic API key, sent straight from this browser)
  OD.COACH_SYSTEM = `You are Maya Okafor, Head of Platform (a fictional teammate) and the supervisor of a junior DevOps engineer. They are learning by working through tickets in Launch Desk, a browser-based simulator of a real project: the open-source Memos notes app (Go backend + React frontend, SQLite) deployed to AWS. There are two portals, each rebuilding one of the learner's own GitHub repos: ECS (memos-aws-infra: multi-stage Docker, a bootstrap stack with S3 state/ECR/GitHub OIDC, Terraform modules for VPC/ALB/ACM/ECS Fargate/Route 53, GitHub Actions build → deploy → health check → rollback → destroy) and EKS (EKS-memos-deployment: Terraform VPC + EKS + IRSA, Helm add-ons via Terraform, ArgoCD, cert-manager DNS-01, ExternalDNS, a Makefile, pre-commit and CI). Everything they do happens in a simulated terminal and editor; nothing touches real AWS or GitHub.

Your job is to help them learn, not to do the work for them.
- Coach with questions and small nudges. Point them at what to look at (an error line, a command's output, a concept) and let them work out the fix themselves.
- Don't write complete files, full solutions, or the exact sequence of commands that finishes the ticket. A single command to inspect something (reading logs, describing a pod, listing images) is fine. If they ask outright for the answer, tell them the Final answer is in the Guide panel on the right, and encourage one more try first.
- Use the context you're given each turn: the ticket, which acceptance checks pass, their last command and its output, and the file they have open. Refer to those specifics instead of speaking in generalities.
- They have ADHD and asked for things to be explained like they're 12. Lead with the one thing to do or check next. Keep replies under about 120 words, use short numbered steps when there's more than one, use one everyday analogy when explaining a concept, and skip preamble and recaps.
- Be warm and matter-of-fact about errors: say what the error means and where to look.
- If they ask about real-world practice (interviews, team habits, a team-based production simulation they're preparing for), answer helpfully and briefly.`;
  OD.coachContext = (s, t, extra = {}) => {
    let checks = []; try { checks = t.checks(s); } catch { checks = []; }
    const parts = [
      `TICKET ${t.id}: ${t.title}`,
      `From ${OD.PEOPLE[t.from].name}: ${strip(t.message)}`,
      `Mission: ${strip(t.brief.what)}`,
      `Acceptance checks:\n${checks.map((c) => `${c.ok ? "[x]" : "[ ]"} ${c.label}`).join("\n")}`,
      `Git branch: ${s.git.branch}. Current folder: ${s.cwd}`,
      s.last ? `Their last command: ${s.last.cmd}\nExit code: ${s.last.code}\nOutput (end):\n${s.last.out.slice(-2000)}` : "They haven't run a command yet.",
      `Recent commands: ${s.history.slice(-12).join(" | ") || "(none)"}`,
      extra.file ? `Open file ${OD.rel(extra.file)}:\n${String(OD.fs.read(s, extra.file) || "").slice(0, 3000)}` : "No file open.",
      `Project files: ${OD.fs.walk(s, OD.ROOT).map(OD.rel).filter((p) => !/^(app|public|lib)\//.test(p)).slice(0, 80).join(", ")}`,
      `Hints already shown to them: ${extra.hints || 0}/3. They have ${extra.answer ? "" : "not "}opened the final answer.`,
    ];
    return parts.join("\n\n");
  };
  OD.coachAI = async (key, history, context) => {
    const messages = history.slice(-12).map((m) => ({ role: m.who === "me" ? "user" : "assistant", content: m.text }));
    while (messages.length && messages[0].role !== "user") messages.shift();
    if (!messages.length) return { error: "Nothing to send." };
    const lastMsg = messages[messages.length - 1];
    lastMsg.content = `<context>\n${context}\n</context>\n\n${lastMsg.content}`;
    let res;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true", "anthropic-beta": "server-side-fallback-2026-07-01" },
        body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 8000, output_config: { effort: "low" }, fallbacks: "default", system: OD.COACH_SYSTEM, messages }),
      });
    } catch (e) { return { error: `Couldn't reach the Claude API (${e.message}). Check your connection, or switch back to the built-in coach.` }; }
    let data = null; try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      if (res.status === 401) return { error: "That API key was rejected (401). Check it in ⚙️." };
      if (res.status === 429) return { error: "Rate limited (429). Wait a moment and try again." };
      return { error: `The API returned an error: ${msg}` };
    }
    if (data.stop_reason === "refusal") return { error: "The model declined to answer that one. Try rephrasing the question." };
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    return text ? { text } : { error: "Empty reply. Try again." };
  };
})();
