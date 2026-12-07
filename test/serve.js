// Serves this folder to a Playwright browser context at http://launchdesk.test/ (no real server needed),
// so the tests run on an http origin like GitHub Pages: same CSP, web workers, caching rules.
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".json": "application/json", ".png": "image/png" };
const ORIGIN = "http://launchdesk.test";
const URL0 = process.env.LD_URL || `${ORIGIN}/index.html`;
async function serve(context) {
  if (process.env.LD_URL) return;
  await context.route(`${ORIGIN}/**`, (route) => {
    const u = new URL(route.request().url());
    let f = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!f.startsWith(ROOT)) return route.fulfill({ status: 403, body: "forbidden" });
    if (f.endsWith(path.sep)) f = path.join(f, "index.html");
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return route.fulfill({ status: 404, body: "not found" });
    route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || "application/octet-stream" });
  });
}
module.exports = { serve, URL: URL0 };
