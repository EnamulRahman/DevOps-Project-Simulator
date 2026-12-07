// Builds vendor/material-icons.js: a subset of the Material Icon Theme for VS Code (MIT,
// github.com/material-extensions/vscode-material-icon-theme) holding the icons that files and folders in
// these projects (and common DevOps files) can resolve to, plus the theme's name → icon tables for them.
//   node tools/build-material-icons.js path/to/material-icon-theme/package
const fs = require("fs"), path = require("path");
const pkg = process.argv[2];
if (!pkg) { console.error("usage: node tools/build-material-icons.js <material-icon-theme package dir>"); process.exit(1); }
const M = JSON.parse(fs.readFileSync(path.join(pkg, "dist/material-icons.json"), "utf8"));
const { load } = require("../test/engine.test.js");

// Every path in both projects (the real repos and each portal's starting files).
const paths = new Set();
for (const tr of ["ecs", "eks"]) {
  const OD = load(tr);
  for (const p of Object.keys(OD.TRACK_DEF.real || {})) paths.add(p);
  const s = OD.freshWorld(); for (const p of Object.keys(s.files)) if (p.startsWith(OD.ROOT + "/")) paths.add(p.slice(OD.ROOT.length + 1));
}
const fileNames = new Set(), exts = new Set(), folders = new Set();
for (const p of paths) {
  const parts = p.split("/"), base = parts.pop().toLowerCase();
  fileNames.add(base); const bits = base.split("."); for (let i = 1; i < bits.length; i++) exts.add(bits.slice(i).join("."));
  parts.forEach((d, i) => { folders.add(d.toLowerCase()); if (i) folders.add(`${parts[i - 1]}/${d}`.toLowerCase()); });
}
// Common files you might create yourself.
"dockerfile .dockerignore makefile .gitignore .gitattributes license readme.md changelog.md contributing.md security.md codeowners .pre-commit-config.yaml go.mod go.sum package.json package-lock.json pnpm-lock.yaml yarn.lock tsconfig.json docker-compose.yml docker-compose.yaml compose.yaml compose.yml .env .env.example .editorconfig .tflint.hcl chart.yaml values.yaml kustomization.yaml .golangci.yml .nvmrc renovate.json vite.config.ts .prettierrc .eslintrc.json"
  .split(" ").forEach((x) => fileNames.add(x));
"tf tfvars tfstate hcl yaml yml json md go ts tsx js jsx mjs cjs ps1 sh bash zsh css scss html proto sql toml svg png jpg jpeg gif ico txt lock env tpl ini conf cfg xml py log csv pem key crt zip gz tar tgz pdf rb java rs php c cpp h cs kt swift dart vue lua diff patch"
  .split(" ").forEach((x) => exts.add(x));
".github .github/workflows github/workflows workflows infra terraform modules k8s kubernetes helm charts app web src scripts docs proto server store plugin plugins api cmd bin test tests public assets images config configs lib utils components hooks pages styles locales i18n types internal pkg deploy deployment docker .vscode node_modules dist build .terraform environments envs prod dev staging"
  .split(" ").forEach((x) => folders.add(x));
const langIds = ["dockerfile", "terraform", "github-actions-workflow", "shellscript", "makefile", "plaintext", "yaml", "json", "markdown", "go", "typescript", "powershell", "ignore"];

const pick = (table, keys) => { const o = {}; for (const k of keys) if (table[k]) o[k] = table[k]; return o; };
const out = {
  fileNames: pick(M.fileNames, fileNames), fileExtensions: pick(M.fileExtensions, exts),
  folderNames: pick(M.folderNames, folders), folderNamesExpanded: pick(M.folderNamesExpanded, folders),
  languageIds: pick(M.languageIds, langIds), file: M.file, folder: M.folder, folderExpanded: M.folderExpanded,
};
const used = new Set([out.file, out.folder, out.folderExpanded, ...[out.fileNames, out.fileExtensions, out.folderNames, out.folderNamesExpanded, out.languageIds].flatMap(Object.values)]);
// Also keep the open/closed partner of every folder icon, so a folder looks right either way.
for (const n of [...used]) if (n.startsWith("folder-")) used.add(n.endsWith("-open") ? n.slice(0, -5) : n + "-open");
out.svg = {};
for (const n of [...used].sort()) {
  const def = M.iconDefinitions[n]; if (!def) continue;
  const svg = fs.readFileSync(path.join(pkg, "dist", def.iconPath), "utf8").replace(/\s+/g, " ").trim();
  out.svg[n] = "data:image/svg+xml," + encodeURIComponent(svg);
}
const ver = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version;
fs.writeFileSync(path.join(__dirname, "../vendor/material-icons.js"),
  `// Material Icon Theme ${ver} for VS Code (MIT): a subset, built by tools/build-material-icons.js. License: vendor/MATERIAL-ICON-THEME-LICENSE.\nwindow.MATERIAL_ICONS = ${JSON.stringify(out)};\n`);
console.log(`${Object.keys(out.svg).length} icons, ${Object.keys(out.fileNames).length} file names, ${Object.keys(out.fileExtensions).length} extensions, ${Object.keys(out.folderNames).length} folder names`);
