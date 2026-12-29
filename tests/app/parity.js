// Every tab, same data: the dashboard and the app must show the same thing.
//   npm run build && python -m fitapp --demo --out site/data && node tests/app/parity.js
// Needs Playwright and TEST_DATABASE_URL. Supabase and Google are played by this script.
const { chromium } = require("playwright");
const { Client } = require("pg");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = path.join(__dirname, "../.."), OWNER = "owner@example.com";
const demo = { ...JSON.parse(fs.readFileSync(root + "/site/data/demo.json")), demo: false };
const { supabaseUrl } = require("../../app/config.json");
Object.assign(process.env, { DATABASE_URL: process.env.TEST_DATABASE_URL, APP_OWNER_EMAIL: OWNER });
const api = require("../../api/data.js");
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };

function seal(obj, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), key = crypto.pbkdf2Sync(pass, salt, 1000, 32, "sha256");
  const c = crypto.createCipheriv("aes-256-gcm", key, iv), ct = Buffer.concat([c.update(JSON.stringify(obj)), c.final(), c.getAuthTag()]);
  return { iter: 1000, salt: salt.toString("base64"), iv: iv.toString("base64"), ct: ct.toString("base64") };
}
const auth = { who: OWNER, access: null, refresh: null, n: 0, challenge: null, renewals: 0 };
const grant = () => ({ access_token: auth.access = `a${++auth.n}`, refresh_token: auth.refresh = `r${auth.n}`, expires_in: 3600 });
const user = t => t === auth.access && { identities: [{ provider: "google", identity_data: { email: auth.who, email_verified: true } }] };
global.fetch = async (u, o) => { const x = user(o.headers.Authorization.slice(7)); return { ok: !!x, status: x ? 200 : 403, json: async () => x }; };

async function open(browser, dir, opts) {
  const ctx = await browser.newContext(opts), isApp = dir === "dist";
  const sealed = seal(demo, "pw");
  await ctx.route("**/*", async route => {
    const req = route.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (u.origin === supabaseUrl) {
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (u.pathname.endsWith("/authorize")) {
        auth.challenge = u.searchParams.get("code_challenge");
        // a page, not a 302: Playwright can't intercept a redirect it served
        return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(u.searchParams.get("redirect_to") + "?code=c0de")})</script>` });
      }
      if (u.pathname.endsWith("/logout")) return route.fulfill({ status: 204, headers: cors });
      const b = JSON.parse(req.postData() || "{}");
      const s256 = v => crypto.createHash("sha256").update(v).digest("base64url");
      const ok = u.searchParams.get("grant_type") === "pkce" ? b.auth_code === "c0de" && s256(b.code_verifier) === auth.challenge : b.refresh_token === auth.refresh && ++auth.renewals;
      return route.fulfill({ status: ok ? 200 : 400, headers: cors, contentType: "application/json", body: JSON.stringify(ok ? grant() : {}) });
    }
    if (u.hostname !== "localhost") return route.fulfill({ contentType: "text/css", body: "" });
    if (isApp && u.pathname === "/api/data") {
      const r = { h: {}, setHeader(k, v) { this.h[k] = v; }, end(b) { this.b = b; } };
      await api({ method: req.method(), headers: req.headers() }, r);
      return route.fulfill({ status: r.statusCode, headers: r.h, body: r.b });
    }
    if (isApp && u.pathname === "/api/refresh") {
      auth.asked = [...(auth.asked || []), [req.method(), user((req.headers().authorization || "").slice(7)) ? "signed in" : "no"].join(" ")];
      await new Promise(r => setTimeout(r, 300));
      if (auth.fail) return route.fulfill({ status: 502, json: { error: "The refresh failed. Your last data is still here." } });
      await db.query("insert into app.snapshots (doc) values ($1)", [{ ...demo, generated_at: new Date().toISOString() }]);
      return route.fulfill({ json: { status: "ok" } });
    }
    if (u.pathname === "/data/data.enc.json" && !isApp) return route.fulfill({ json: sealed });
    const p = path.join(root, dir, u.pathname === "/" ? "index.html" : u.pathname);
    return fs.existsSync(p) ? route.fulfill({ path: p }) : route.fulfill({ status: 404, body: "" });
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", e => page.errors.push(String(e)));
  page.on("console", m => { if (/Content Security Policy/.test(m.text())) page.errors.push(m.text()); });
  await page.goto("http://localhost/#food");
  return page;
}
const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
(async () => {
  await db.connect();
  await db.query("drop schema if exists app cascade; create schema app; create table app.snapshots (id bigint generated always as identity, doc json)");
  await db.query("insert into app.snapshots (doc) values ($1)", [demo]);
  const browser = await chromium.launch();
  const TABS = ["today", "food", "month", "events", "recovery", "tournaments", "strength", "load"];
  for (const [name, opts] of [["phone", { viewport: { width: 390, height: 844 } }], ["desktop, dark", { viewport: { width: 1200, height: 900 }, colorScheme: "dark" }]]) {
    const dash = await open(browser, "site", opts), app = await open(browser, "dist", opts);
    await dash.fill("#pass", "pw"); await dash.click("button[type=submit]"); await dash.waitForSelector(".tabs");
    await app.click("text=Sign in with Google"); await app.waitForSelector(".tabs");
    check(app.url() === "http://localhost/#food", `${name}: signed in, back on the same tab, code gone from the address`);
    const look = async p => p.evaluate(() => { const c = document.getElementById("app").cloneNode(true); c.querySelectorAll(".top-meta .linkbtn, .top-meta .refresh").forEach(b => b.remove()); return c.innerHTML; });
    for (const tab of TABS) {
      for (const p of [dash, app]) await p.evaluate(t => { location.hash = t; }, tab);
      await app.waitForTimeout(250);
      const [a, b] = [await look(dash), await look(app)];
      // DIFF=1 shows where
      if (a !== b && process.env.DIFF) { let i = 0; while (a[i] === b[i]) i++; console.log("  dashboard: " + a.slice(i - 60, i + 80) + "\n  app:       " + b.slice(i - 60, i + 80)); }
      check(a === b && a.length > 2000, `${name}: ${tab} is identical (${Math.round(b.length / 1024)} KB)`);
      if (process.env.SHOTS) await app.screenshot({ path: `${process.env.SHOTS}/${name.split(",")[0]}-${tab}.png` });
    }
    check(!dash.errors.length && !app.errors.length, `${name}: no errors ${[...dash.errors, ...app.errors].join(" | ")}`);
    if (name === "phone") {
      await app.reload(); await app.waitForSelector(".tabs"); check(true, "stays signed in after a reload");
      await app.evaluate(() => { const k = "morningcheck.session", s = JSON.parse(localStorage[k]); s.until = 0; localStorage[k] = JSON.stringify(s); });
      await app.reload(); await app.waitForSelector(".tabs"); check(auth.renewals === 1, "an expired session renews itself, once");
      check(await app.locator("button.refresh").count() === 0, "no Refresh button while the app's refresh is off");
      process.env.APP_REFRESH = "watch"; await app.reload(); await app.waitForSelector("button.refresh");
      auth.fail = true; await app.click("button.refresh"); await app.waitForSelector("text=Refreshing…");
      await app.waitForSelector("text=The refresh failed. Your last data is still here.");
      check(await app.locator(".tabs").count() === 1 && await app.locator("button.refresh").isEnabled(), "a failed refresh says so and keeps the screens");
      const updated = () => app.locator(".top-meta span").first().textContent(), was = await updated();
      if (process.env.SHOTS) await app.screenshot({ path: `${process.env.SHOTS}/refresh.png` });
      auth.fail = false; await app.click("button.refresh"); await app.waitForFunction(w => { const e = document.querySelector(".top-meta span"); return e && e.textContent !== w; }, was);
      check(auth.asked.join() === "POST signed in,POST signed in", "Refresh asks once, signed in, and shows the new data");
      delete process.env.APP_REFRESH;
      await db.query("delete from app.snapshots where id > 1");      // the next round compares the same data again
      await app.click("text=Sign out"); await app.waitForSelector("text=Sign in with Google");
      check(await app.evaluate(() => !localStorage["morningcheck.session"]) && !(await app.content()).includes("Resting HR"), "signing out clears the session and the data");
      auth.who = "stranger@example.com"; await app.click("text=Sign in with Google"); await app.waitForSelector("text=can't open the app");
      check(await app.locator(".tabs").count() === 0, "another Google account sees nothing"); auth.who = OWNER;
    }
  }
  await browser.close(); await db.query("drop schema app cascade"); await db.end();
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
