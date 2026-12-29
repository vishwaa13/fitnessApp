// Builds the app from the dashboard's own files (site/), so both always draw the same screens:
// copies them, adds the sign-in script, allows it to reach Supabase, and stamps the version.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");
const cfg = JSON.parse(readFileSync(join(root, "app/config.json"), "utf8"));
const version = (process.env.VERCEL_GIT_COMMIT_SHA || `local${Date.now()}`).slice(0, 12);

rmSync(out, { recursive: true, force: true });
cpSync(join(root, "site"), out, { recursive: true, filter: src => src !== join(root, "site/data") });   // no published data here
writeFileSync(join(out, "session.js"),
  `window.MORNING_CHECK_APP = ${JSON.stringify(cfg)};\n${readFileSync(join(root, "app/session.js"), "utf8")}`);

const file = join(out, "index.html");
let html = readFileSync(file, "utf8");
const swap = (from, to) => {
  if (html.split(from).length !== 2) throw new Error(`site/index.html changed: expected one ${from}`);
  html = html.replace(from, () => to);
};
swap("connect-src 'self'", `connect-src 'self' ${cfg.supabaseUrl}`);
swap('<script src="app.js"></script>', '<script src="session.js"></script>\n  <script src="app.js"></script>');
swap('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="site-version" content="${version}">`);
html = html.replace(/((?:src|href)="(?!https?:)[^"?]+\.(?:js|css))"/g, `$1?v=${version}"`);
writeFileSync(file, html);
writeFileSync(join(out, "version.json"), JSON.stringify({ version }));
console.log(`app built, version ${version}`);
