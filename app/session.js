/* The app's way in: sign in with Google (through Supabase), then get the data from
   /api/data. Loaded before app.js, which draws the same screens as the dashboard.
   Plain fetches, no library: Supabase's PKCE sign-in is one redirect and one POST. */
(function (root) {
  const cfg = root.MORNING_CHECK_APP;            // written by app/build.mjs from app/config.json
  const KEY = "morningcheck.session", VERIFIER = "morningcheck.verifier";
  const read = (s, k) => { try { return s.getItem(k); } catch (e) { return null; } };
  const write = (s, k, v) => { try { v === null ? s.removeItem(k) : s.setItem(k, v); } catch (e) { /* private mode */ } };
  const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const home = () => location.origin + location.pathname;

  let session = null, renewing = null;
  function save(s) {
    session = s && { access: s.access_token, refresh: s.refresh_token, until: Date.now() + (s.expires_in || 3600) * 1000 };
    write(localStorage, KEY, session && JSON.stringify(session));
  }
  async function token(grant, body) {
    const r = await fetch(`${cfg.supabaseUrl}/auth/v1/token?grant_type=${grant}`, {
      method: "POST", headers: { apikey: cfg.supabaseKey, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return save(await r.json());
    if (r.status < 500 && r.status !== 429) save(null);      // refused for good; a server hiccup keeps the session
    throw new Error(`sign-in ${r.status}`);
  }
  async function signIn() {
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    write(localStorage, VERIFIER, verifier);
    write(sessionStorage, "morningcheck.tab", location.hash);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    location.assign(`${cfg.supabaseUrl}/auth/v1/authorize?` + new URLSearchParams({
      provider: "google", redirect_to: home(), code_challenge: b64url(hash), code_challenge_method: "s256" }));
  }
  // Back from Google: swap the one-time code for a session and tidy the address bar.
  async function finish() {
    const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
    const code = q.get("code"), problem = q.get("error_description") || h.get("error_description");
    if (!code && !problem) return null;
    history.replaceState(null, "", location.pathname + (read(sessionStorage, "morningcheck.tab") || ""));
    if (problem) return `Google sign-in didn't work: ${problem}`;
    try {
      await token("pkce", { auth_code: code, code_verifier: read(localStorage, VERIFIER) || "" });
      return null;
    } catch (e) {
      return "Google sign-in didn't finish. Try once more.";
    } finally { write(localStorage, VERIFIER, null); }
  }
  async function access(force) {
    if (!session) return null;
    if (force || session.until - Date.now() < 60000) {
      renewing = renewing || token("refresh_token", { refresh_token: session.refresh }).finally(() => { renewing = null; });
      await renewing;
    }
    return session && session.access;
  }
  // {data} or {problem, signIn}: signIn says whether signing in again could help.
  async function load() {
    try { session = JSON.parse(read(localStorage, KEY)); } catch (e) { session = null; }
    const failed = await finish();
    if (failed) return { problem: failed, signIn: true };
    if (!session) return { problem: "", signIn: true };
    const get = async force => {
      const t = await access(force);
      return t && fetch("api/data", { cache: "no-store", headers: { Authorization: `Bearer ${t}` } });
    };
    try {
      let r = await get(false);
      if (r && r.status === 401) r = await get(true);
      if (!r || r.status === 401) { save(null); return { problem: "You've been signed out. Sign in again.", signIn: true }; }
      if (r.ok) return { data: await r.json(), canRefresh: r.headers.get("X-Can-Refresh") === "1" };
      const why = await r.json().catch(() => ({}));
      if (r.status === 403) { save(null); return { problem: why.error || "This Google account can't open the app.", signIn: true }; }
      return { problem: why.error || `The app's server answered ${r.status}. Try again in a minute.`, signIn: false };
    } catch (e) {
      if (!session) return { problem: "You've been signed out. Sign in again.", signIn: true };
      return { problem: "Couldn't reach the app. Check your connection and try again.", signIn: false };
    }
  }
  async function signOut() {
    const t = session && session.access;
    save(null);
    if (t) await fetch(`${cfg.supabaseUrl}/auth/v1/logout?scope=local`, { method: "POST", headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${t}` } }).catch(() => {});
    location.reload();
  }
  // Fetch everything again now; resolves to "" or what went wrong. Takes up to a minute.
  async function refresh() {
    try {
      const t = await access(false);
      const r = t && await fetch("api/refresh", { method: "POST", headers: { Authorization: `Bearer ${t}` } });
      if (!r) return "You've been signed out. Reload the page.";
      const j = await r.json().catch(() => ({}));
      return r.ok ? (j.status === "skipped" ? "A refresh is already running. Try again in a minute." : "") : j.error || "The refresh failed.";
    } catch (e) { return "Couldn't reach the app. Check your connection."; }
  }
  root.AppSession = { load, signIn, signOut, refresh };
})(window);
