// The app's data endpoint: who gets in, and what comes back. Needs TEST_DATABASE_URL.
const test = require("node:test");
const assert = require("node:assert");
const { Client } = require("pg");
const OWNER = "owner@example.com", URL_ = process.env.TEST_DATABASE_URL;
const handler = require("../../api/data.js");

const google = (email, verified = true) => ({ provider: "google", identity_data: { email, email_verified: verified } });
const USERS = {
  owner: { email: OWNER, identities: [google("Owner@Example.com")] },
  stranger: { email: "x@example.com", identities: [google("x@example.com")] },
  impostor: { email: OWNER, identities: [{ provider: "email", identity_data: { email: OWNER, email_verified: true } }] },
  linked: { email: OWNER, identities: [{ provider: "email", identity_data: { email: OWNER } }, google("x@example.com")] },
  unverified: { email: OWNER, identities: [google(OWNER, false)] },
};
async function call(token, { method = "GET", env = {}, auth } = {}) {
  Object.assign(process.env, { DATABASE_URL: URL_, APP_OWNER_EMAIL: OWNER }, env);
  global.fetch = async (url, o) => {
    if (auth) return auth();
    const u = USERS[o.headers.Authorization.slice(7)];
    return { ok: !!u, status: u ? 200 : 403, json: async () => u };
  };
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = JSON.parse(b); } };
  await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return res;
}
let db;
test.before(async () => {
  db = new Client({ connectionString: URL_ });
  await db.connect();
  await db.query("drop schema if exists app cascade; create schema app; create table app.snapshots (id bigint generated always as identity, doc json)");
});
test.after(async () => { await db.query("drop schema app cascade"); await db.end(); setImmediate(() => process.exit()); });

test("no data yet is said plainly", async () => assert.strictEqual((await call("owner")).statusCode, 503));
test("the owner gets the newest snapshot, never cached", async () => {
  await db.query(`insert into app.snapshots (doc) values ('{"n":1}'), ('{"n":2,"name":"Kakaomælk"}')`);
  const r = await call("owner");
  assert.deepStrictEqual([r.statusCode, r.body], [200, { n: 2, name: "Kakaomælk" }]);
  assert.match(r.headers["Cache-Control"], /no-store/);
});
for (const who of ["stranger", "impostor", "linked", "unverified"]) {
  test(`${who} is refused and gets no data`, async () => {
    const r = await call(who);
    assert.strictEqual(r.statusCode, 403);
    assert.deepStrictEqual(Object.keys(r.body), ["error"]);
  });
}
test("no token, or a bad one, means sign in", async () => {
  assert.strictEqual((await call(null)).statusCode, 401);
  assert.strictEqual((await call("nobody")).statusCode, 401);
});
test("without an owner set, nobody gets in", async () => assert.strictEqual((await call("owner", { env: { APP_OWNER_EMAIL: "" } })).statusCode, 503));
test("the Refresh button comes only with the app's own refresh, and only for the owner", async () => {
  for (const [mode, shown] of [["watch", "1"], ["on", "1"], ["off", undefined], ["", undefined]]) {
    assert.strictEqual((await call("owner", { env: { APP_REFRESH: mode } })).headers["X-Can-Refresh"], shown, mode);
  }
  assert.strictEqual((await call("stranger", { env: { APP_REFRESH: "watch" } })).headers["X-Can-Refresh"], undefined);
});
test("reading only", async () => assert.strictEqual((await call("owner", { method: "POST" })).statusCode, 405));
test("Supabase being down is an error, not a way in", async () =>
  assert.strictEqual((await call("owner", { auth: async () => ({ ok: false, status: 500 }) })).statusCode, 502));
