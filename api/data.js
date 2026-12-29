// GET /api/data: the newest dashboard data, for the owner's Google account only.
//   DATABASE_URL     Postgres (Supabase pooler) connection string
//   APP_OWNER_EMAIL  the one Google account that may read it
const { Pool } = require("pg");
const { supabaseUrl, supabaseKey } = require("../app/config.json");

let pool = null;
function db() {
  if (!pool) {
    const url = new URL(process.env.DATABASE_URL);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    url.searchParams.delete("sslmode");      // set below; pg would let the string override it
    pool = new Pool({ connectionString: url.toString(), max: 2, connectionTimeoutMillis: 8000, query_timeout: 10000,
      // Encrypted; Supabase's pooler certificate is signed by its own authority, which Node doesn't know.
      ssl: local ? false : { rejectUnauthorized: false } });
    pool.on("error", () => {});              // an idle connection dropped by the pooler: the next query opens another
  }
  return pool;
}

const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// Supabase checks the token. The Google identity itself must carry the owner's verified address:
// the account's own email isn't enough, since other sign-in methods could claim it.
async function isOwner(token, owner) {
  const r = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` } });
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new Error(`auth ${r.status}`);
  const user = await r.json();
  return (user.identities || []).some(i => i.provider === "google" && i.identity_data
    && i.identity_data.email_verified === true && same(i.identity_data.email, owner));
}

module.exports = async function handler(req, res) {
  const send = (status, body) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.statusCode = status;
    res.end(JSON.stringify(body));
  };
  if (req.method !== "GET") return send(405, { error: "GET only." });
  const owner = (process.env.APP_OWNER_EMAIL || "").trim();
  if (!owner || !process.env.DATABASE_URL) return send(503, { error: "The app isn't set up yet: add DATABASE_URL and APP_OWNER_EMAIL in Vercel, then redeploy." });
  const token = /^Bearer ([\w.-]+)$/.exec(req.headers.authorization || "");
  if (!token) return send(401, { error: "Sign in first." });
  try {
    const ok = await isOwner(token[1], owner);
    if (ok === null) return send(401, { error: "Sign in again." });
    if (!ok) return send(403, { error: "This Google account can't open the app." });
    const { rows } = await db().query("select doc from app.snapshots order by id desc limit 1");
    if (!rows.length) return send(503, { error: "No data yet: the next refresh fills it in." });
    // The Refresh button needs the app's own refresh to be running (api/refresh.py).
    if (["watch", "on"].includes((process.env.APP_REFRESH || "").trim().toLowerCase())) res.setHeader("X-Can-Refresh", "1");
    return send(200, rows[0].doc);
  } catch (e) {
    console.error("api/data failed:", e.code || e.name);      // never the message: it can hold the address
    return send(502, { error: "The app couldn't read its data just now. Try again in a minute." });
  }
};
