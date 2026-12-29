/* Morning Check: renders the JSON written by `python -m fitapp`.
   Real data arrives encrypted (data/data.enc.json) and is decrypted here with
   the passphrase; without it the page falls back to data/demo.json. */
(function () {
  const C = window.Charts;
  const app = document.getElementById("app");
  const PASS_KEY = "morningcheck.pass";
  const TABS = [["today", "Today"], ["food", "Food"], ["month", "Month"], ["events", "Events"], ["recovery", "Recovery"], ["tournaments", "Tournaments"], ["strength", "Strength"], ["load", "Load & injury"]];
  let DATA = null;
  let CAN_REFRESH = false;  // only in the app, which can refresh itself
  let PASS = null;          // kept in memory to seal the food log with the same passphrase
  let recRange = 90;
  let recMetric = "hrv";
  let monthIdx = null, monthPick = null, weekIdx = null;

  // ---------- tiny DOM helper (strings always go in as text) ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    kids.flat(Infinity).forEach(c => {
      if (c == null || c === false) return;
      el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    });
    return el;
  }
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? "–" : Number(v).toFixed(d));
  const signed = (v, d = 1) => (v == null ? "–" : (v > 0 ? "+" : "") + Number(v).toFixed(d));
  const day = s => C.fmtDayLong(String(s).slice(0, 10));
  const STATUS_WORD = { red: "Red day", amber: "Amber day", green: "Green day", unknown: "No reading yet" };
  const STATUS_CHIP = { red: "Take it easy", amber: "Train with a cap", green: "Go hard", unknown: "Waiting for sync" };
  const STATUS_MARK = { red: "✕", amber: "!", green: "✓", unknown: "·" };
  const chip = (cls, label) => h("span", { class: "chip " + cls }, label);
  // replaceChildren, but with h()'s rules: nested lists flatten, null and false are skipped.
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

  // ---------- loading + decryption ----------
  function b64(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }
  async function decrypt(env, pass) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: b64(env.salt), iterations: env.iter, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(env.iv) }, key, b64(env.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async function fetchJson(path) {
    try {
      const r = await fetch(path, { cache: "no-store" });
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  }
  // After a deploy the browser may still have the old page for up to 10 minutes: if version.json
  // (fetched uncached) names a newer version, reload once at an address it hasn't cached.
  async function fresh() {
    const meta = document.querySelector('meta[name="site-version"]');
    if (!meta) return true;                                    // running locally, not deployed
    if (/[?&](code|error)=/.test(location.search)) return true;  // back from the app's sign-in: a reload would lose it
    const v = await fetchJson("version.json?t=" + Date.now());
    if (!v || !v.version || v.version === meta.content) return true;
    const tried = "morningcheck.reloaded." + v.version;
    try { if (sessionStorage.getItem(tried)) return true; sessionStorage.setItem(tried, "1"); } catch (e) { return true; }
    location.replace(location.pathname + "?v=" + encodeURIComponent(v.version) + location.hash);
    return false;
  }
  async function boot() {
    if (window.__MORNING_CHECK_DATA__) return start(window.__MORNING_CHECK_DATA__);
    if (!(await fresh())) return;
    if (window.AppSession) return openApp();                   // the app (app/session.js); never on the dashboard
    const forceDemo = location.hash === "#demo";
    const env = forceDemo ? null : await fetchJson("data/data.enc.json");
    if (env && env.ct) {
      const saved = store.get(PASS_KEY);
      if (saved) {
        try { const data = await decrypt(env, saved); PASS = saved; return start(data); } catch (e) { store.del(PASS_KEY); }
      }
      return lockScreen(env);
    }
    const demo = await fetchJson("data/demo.json");
    if (demo) return start(demo);
    app.replaceChildren(h("div", { class: "lock" }, h("h2", null, "No data yet"),
      h("p", { class: "note" }, "The daily GitHub Action hasn't published anything. Run the \"Refresh dashboard\" workflow once from the Actions tab.")));
  }
  function refreshButton() {
    const say = h("span", { role: "status" });
    const label = h("span", null, "Refresh");
    const btn = h("button", { class: "refresh", onclick: async () => {
      btn.disabled = true; label.textContent = "Refreshing…"; say.textContent = "Takes about 20 seconds.";
      const problem = await window.AppSession.refresh();
      if (!problem) return location.reload();
      btn.disabled = false; label.textContent = "Refresh"; say.textContent = problem;
    } }, h("span", { class: "spin", "aria-hidden": "true" }, "↻"), label);
    return [btn, say];
  }
  async function openApp() {
    const { data, problem, signIn, canRefresh } = await window.AppSession.load();
    if (data) { CAN_REFRESH = canRefresh; return start(data); }
    app.replaceChildren(h("div", { class: "lock" },
      h("p", { class: "eyebrow" }, "Morning Check"), h("h2", null, signIn ? "Sign in to your app" : "Can't open the app right now"),
      problem ? h("p", { class: "note", role: "alert" }, problem) : null,
      h("button", { class: "btn", type: "button", onclick: () => (signIn ? window.AppSession.signIn() : location.reload()) },
        signIn ? "Sign in with Google" : "Try again")));
  }
  function lockScreen(env) {
    const input = h("input", { type: "password", id: "pass", autocomplete: "current-password", placeholder: "Passphrase", "aria-label": "Passphrase" });
    const remember = h("input", { type: "checkbox", id: "remember", checked: true });
    const err = h("p", { class: "err", role: "alert" });
    const btn = h("button", { class: "btn", type: "submit" }, "Unlock");
    const form = h("form", { class: "lock" },
      h("p", { class: "eyebrow" }, "Morning Check"),
      h("h2", null, "Your recovery data is locked"),
      h("p", { class: "note" }, "It is encrypted before it leaves GitHub. Enter the DASHBOARD_PASSPHRASE you saved as a repository secret."),
      input, h("label", { class: "check", for: "remember" }, remember, "Remember on this device"), btn, err,
      h("a", { href: "#demo", onclick: () => setTimeout(() => location.reload(), 0) }, "Look at the demo instead"));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      btn.disabled = true; err.textContent = "";
      try {
        const data = await decrypt(env, input.value);
        if (remember.checked) store.set(PASS_KEY, input.value);
        PASS = input.value;
        start(data);
      } catch (x) {
        err.textContent = "That passphrase didn't unlock the data. Check it matches the DASHBOARD_PASSPHRASE secret exactly.";
        btn.disabled = false;
      }
    });
    app.replaceChildren(form);
    input.focus();
  }

  // ---------- shell ----------
  function start(data) {
    DATA = data;
    render();
    window.addEventListener("hashchange", render);
    let t;
    // A phone's keyboard opening is a resize, and redrawing would wipe what you're typing.
    const typing = () => currentTab() === "food" || (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));
    window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (!typing()) renderTab(); }, 150); });
    // Back on the page: pick up meals logged on another device.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") foodSync(); });
  }
  function currentTab() {
    const id = location.hash.replace("#", "");
    return TABS.some(([k]) => k === id) ? id : "today";
  }
  function render() {
    const d = DATA;
    const gen = new Date(d.generated_at);
    const ageH = (Date.now() - gen.getTime()) / 36e5;
    const top = h("header", { class: "top" },
      h("div", { class: "brand" }, "Morning Check ", h("span", null, "· " + day(d.today_date))),
      h("div", { class: "top-meta" },
        h("span", null, "Updated " + gen.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })),
        ageH > 26 && !d.demo ? chip("amber", "Stale") : null,
        CAN_REFRESH ? refreshButton() : null,
        window.AppSession ? h("button", { class: "linkbtn", onclick: () => window.AppSession.signOut() }, "Sign out") : null,
        !d.demo && store.get(PASS_KEY) ? h("button", { class: "linkbtn", onclick: () => { store.del(PASS_KEY); location.reload(); } }, "Lock") : null));
    const banner = d.demo
      ? h("div", { class: "banner" }, h("strong", null, "Demo data. "), "Nothing here is yours yet. Add your Garmin, Keep and Calendar secrets (see the README) and the next run publishes your real numbers.")
      : garminBanner(d.sources || {});
    const tabs = h("nav", { class: "tabs", role: "tablist", "aria-label": "Sections" },
      TABS.map(([id, label]) => h("button", {
        class: "tab", role: "tab", "aria-selected": String(currentTab() === id),
        onclick: () => { if (location.hash !== "#" + id) location.hash = id; else renderTab(); },
      }, label)));
    const panel = h("main", { id: "panel", class: "tabpanel", role: "tabpanel" });
    const footer = h("footer", { class: "footer" },
      Object.entries(d.sources || {}).map(([k, v]) => h("span", null, `${SOURCE_NAMES[k] || k[0].toUpperCase() + k.slice(1)}: ${v}`)),
      h("span", null, "Max HR used: " + fmt(d.athlete && d.athlete.max_hr)));
    app.replaceChildren(...[top, banner, verdictCard(d.today), tabs, panel, footer].filter(Boolean));
    renderTab();
  }
  const SOURCE_NAMES = { garmin: "Garmin", garmin_api: "Garmin API", garmin_login: "Garmin login", keep: "Keep",
    calendar: "Calendar", event_lookup: "Event lookup", food_sheet: "Food sheet" };
  // Two Garmin connections: the official API (reads) and the login (readiness, drinks, workout uploads).
  function garminBanner(src) {
    const api = src.garmin_api, login = src.garmin_login;
    const loginOk = login === "ok", apiOk = api === "ok";
    const box = (title, text) => h("div", { class: "banner" }, h("strong", null, title + " "), text);
    if (api === "key rejected") {
      return box("Garmin API key rejected.", "It has probably expired or been deleted. Create a new one on Garmin Connect Web (Personal API Key) and update the GARMIN_API_KEY secret. "
        + (loginOk ? "HRV, sleep and activities come from the Garmin login meanwhile." : "No new Garmin data until then."));
    }
    if (login && !loginOk && login !== "not tried") {
      return box("Garmin login failed.", apiOk
        ? "HRV, sleep and activities still come from Garmin's official API, but training readiness, drinks and workout uploads are paused until the GARMIN_TOKENS secret is refreshed (README, step 3)."
        : "No new Garmin data this run. Refresh the GARMIN_TOKENS secret (README, step 3).");
    }
    return null;
  }
  function renderTab() {
    const panel = document.getElementById("panel");
    if (!panel) return;
    const tab = currentTab();
    document.querySelectorAll(".tab").forEach((b, i) => b.setAttribute("aria-selected", String(TABS[i][0] === tab)));
    panel.replaceChildren();
    ({ today: renderToday, food: renderFood, month: renderMonth, events: renderEvents, recovery: renderRecovery, tournaments: renderTournaments, strength: renderStrength, load: renderLoad })[tab](panel);
  }
  const go = id => h("a", { href: "#" + id }, "Open");

  // ---------- verdict ----------
  function verdictCard(t) {
    const st = t.status || "unknown";
    return h("section", { class: "verdict " + st, "aria-label": "This morning's verdict" },
      h("div", { class: "verdict-head" },
        h("h1", { class: "verdict-word" }, STATUS_WORD[st]),
        chip(st, STATUS_CHIP[st])),
      h("p", { class: "verdict-sum" }, t.summary),
      t.signals && t.signals.length ? h("div", { class: "tiles" }, t.signals.map(sg =>
        h("div", { class: "tile" },
          h("span", { class: "tile-label" }, sg.label),
          h("span", { class: "tile-value" }, sg.display),
          chip(sg.level, { red: "Low", amber: "Watch", green: "Good" }[sg.level] || sg.level),
          sg.detail ? h("span", { class: "tile-detail" }, sg.detail) : null))) : null);
  }

  // ---------- Today ----------
  function renderToday(panel) {
    const d = DATA, t = d.today;
    // Each morning is a button: picking one shows why it got its colour and what you did.
    const detail = h("div", { class: "day-detail", "aria-live": "polite" });
    const cells = t.strip.map((s, i) => h("button", {
      type: "button", class: "strip-cell" + (i === t.strip.length - 1 ? " today" : ""),
      "aria-label": `${day(s.date)}: ${STATUS_WORD[s.status]}. Show details`, title: `${day(s.date)}: ${STATUS_WORD[s.status]}`,
      onclick: () => pick(i),
      onkeydown: e => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (step && cells[i + step]) { e.preventDefault(); cells[i + step].focus(); pick(i + step); }
      },
    },
      h("span", { class: "strip-dot " + s.status, "aria-hidden": "true" }, STATUS_MARK[s.status]),
      h("span", { "aria-hidden": "true" }, C.parseDay(s.date).toLocaleDateString(undefined, { weekday: "narrow" }))));
    const strip = h("div", { class: "strip", role: "group", "aria-label": "Last 14 mornings" }, cells);
    function pick(i) {
      cells.forEach((c, j) => c.setAttribute("aria-pressed", j === i ? "true" : "false"));
      detail.replaceChildren(...dayDetail(t.strip[i]));
    }
    pick(t.strip.length - 1);
    const counts = t.strip.reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {});

    panel.append(h("div", { class: "grid2" },
      h("div", { class: "stack" }, calendarCard(t), stripCard()),
      h("div", { class: "stack" }, reviewOnToday(d), injurySummary(d.injury), lastTimeCard(d.overload), latestTournament(d.tournaments))));

    function stripCard() {
      return h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, "Last two weeks"),
          h("span", { class: "small muted" }, `${counts.green || 0} green · ${counts.amber || 0} amber · ${counts.red || 0} red`)),
        strip, h("p", { class: "small muted" }, "Tap a day to see why it got its colour."), detail);
    }
  }
  const SIGNAL_CHIP = { red: "Low", amber: "Watch", green: "Good" };
  function activityLine(a) {
    const bits = [timeOf(a.start), a.duration_min ? `${Math.round(a.duration_min)} min` : null,
      a.distance_km ? `${fmt(a.distance_km, 1)} km` : null, a.avg_hr ? `avg ${Math.round(a.avg_hr)} bpm` : null].filter(Boolean);
    return h("div", { class: "row" },
      h("div", null, h("span", { class: "row-title" }, a.name || a.type), h("div", { class: "small muted" }, bits.join(" · "))),
      a.load != null ? h("span", { class: "num small" }, `load ${Math.round(a.load)}${a.load_estimated ? " (est.)" : ""}`) : null);
  }
  function dayDetail(s, withHead = true) {
    const out = withHead ? [h("div", { class: "card-head" }, h("h3", null, day(s.date)), chip(s.status, STATUS_WORD[s.status]))] : [];
    if (s.summary) out.push(h("p", { class: "lede" }, s.summary));
    if (s.signals && s.signals.length) {
      out.push(sect("Why"), h("div", { class: "rows" }, s.signals.map(sg => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, sg.label), " ", h("span", { class: "num" }, sg.display),
          sg.detail ? h("div", { class: "small muted" }, sg.detail) : null),
        chip(sg.level, SIGNAL_CHIP[sg.level] || sg.level)))));
    }
    const b = s.before || {};
    const tags = b.tags || [];
    const trained = [b.activities && b.activities.length ? b.activities.join(", ") + (b.load ? ` · load ${b.load}` : "") : null,
      b.gym && b.gym.length ? "Gym: " + b.gym.join(", ") : null].filter(Boolean);
    out.push(sect("The day before"));
    if (tags.length) out.push(h("div", { class: "pills" }, tags.map(t => h("span", { class: "pill" + (/^alcohol/i.test(t) ? " drink" : "") }, t))));
    if (trained.length) out.push(h("p", { class: "note" }, trained.join(" · ")));
    if (!tags.length && !trained.length) out.push(h("p", { class: "note" }, "Rest day, nothing tagged."));
    out.push(h("p", { class: "small muted" }, "The morning colour comes from that night's sleep and HRV, so the day before is usually the cause."));
    out.push(sect("What you did that day"));
    const did = [];
    if (s.activities && s.activities.length) did.push(h("div", { class: "rows" }, s.activities.map(activityLine)));
    if (s.gym && s.gym.length) did.push(h("div", { class: "rows" }, s.gym.map(g => h("div", { class: "row" },
      h("span", { class: "row-title" }, g.name), h("span", { class: "num small muted" }, g.sets)))));
    if (s.notes && s.notes.length) did.push(h("p", { class: "note" }, h("strong", null, "Noted: "), s.notes.join(" · ")));
    out.push(...(did.length ? did : [h("p", { class: "note" }, "Nothing recorded: a rest day, or the watch hasn't synced it yet.")]));
    return out;
  }
  function timeOf(v, allDay) {
    if (allDay || String(v).length <= 10) return "All day";
    return new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  function calendarCard(t) {
    const card = h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", null, "Today's plan"),
      t.calendar ? chip("plain accent", { apply: "Auto-swap on", suggest: "Suggest only", off: "Swapper off" }[t.mode] || t.mode) : null));
    if (!t.calendar) {
      card.append(h("p", { class: "note" }, t.status === "red"
        ? "Today is red. Swap any intervals, tempo or heavy lifting for an easy Z2 session or mobility. Connect Google Calendar (README, step 4) and this happens automatically."
        : "Connect Google Calendar (README, step 4) to let the readiness swapper move hard sessions off red days."));
      return card;
    }
    if (t.actions.length) {
      card.append(h("div", { class: "rows" }, t.actions.map(a => h("div", { class: "row" },
        h("div", null,
          h("span", { class: "strike" }, a.title), h("span", { class: "arrow" }, "→"),
          h("span", { class: "row-title" }, a.light.title)),
        chip(String(a.status).startsWith("applied") ? "green" : String(a.status).startsWith("failed") ? "red" : "plain", a.status),
        h("p", { class: "row-sub" }, (a.moved_to ? `Hard session moved to ${day(a.moved_to)} at ${timeOf(a.start, a.all_day)}. ` : "No free day this week, so it was replaced, not moved. ") + (a.light.description || ""))))));
    } else {
      card.append(h("p", { class: "note" }, t.status === "red" ? "Red day, but there's no hard session left on today's calendar." : "Nothing to change today."));
    }
    if (t.week && t.week.length) {
      card.append(h("h3", null, "Coming up"), h("div", { class: "rows" }, t.week.slice(0, 8).map(ev => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, ev.title), h("span", { class: "muted small" }, " · " + day(ev.start) + ", " + timeOf(ev.start, ev.all_day))),
        chip(ev.kind === "protected" ? "plain accent" : ev.kind === "hard" ? "amber" : "green",
          ev.kind === "protected" ? "Event" : ev.kind === "hard" ? "Hard" : ev.role === "light" ? "Swapped in" : "Easy")))));
    }
    return card;
  }
  const FLAG_WORDS = { acwr: "load spike", rest: "too few rest days", b2b: "back-to-back hard days", monotony: "monotony",
    hrv: "low HRV", volume: "gym volume jump", return: "first session after a break", soreness: "soreness", alcohol: "alcohol", pain: "pain" };
  function injurySummary(inj) {
    const c = inj.current;
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Injury risk"), chip(c.risk, c.risk + " risk")),
      c.flags.length ? h("div", { class: "rows" }, c.flags.map(f => h("div", { class: "row" }, h("span", null, f.text), chip(f.level, f.level))))
        : h("p", { class: "note" }, "No warning patterns this week: enough rest, no load spike, no back-to-back hard days."),
      inj.matches_past && inj.matches_past.length ? h("p", { class: "note" },
        h("strong", null, "Looks like before your " + inj.matches_past[0].label.toLowerCase() + ": "),
        inj.matches_past[0].shared.map(k => FLAG_WORDS[k] || k).join(", ") + (inj.matches_past[0].shared.length > 1 ? " all match." : " matches.")) : null,
      restedNote(inj),
      h("p", { class: "small muted" }, `Load ratio ${fmt(c.acwr, 2)} · ${c.rest_days_7} rest day${c.rest_days_7 === 1 ? "" : "s"} in 7 · `, go("load")));
  }
  function restedNote(inj) {
    const back = inj.coming_back || [];
    if (!back.length) return null;
    return h("p", { class: "note" }, h("strong", null, "Rested 2+ weeks: "),
      back.map(b => `${b.part} (${b.days} days)`).join(", ") + ". Start 10–15% lighter when you go back; the Strength targets already do.");
  }
  // What you did the last time you did each lift, so today's session can beat it.
  function lastTimeCard(ov) {
    const all = ov.last_time || [];
    const card = h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", null, "Last time"),
      all.length ? h("span", { class: "small muted" }, "Beat it today") : null));
    if (!all.length) {
      card.append(h("p", { class: "note" }, ov.sessions_logged ? "No sets in the gym log yet." : "No gym log found yet. Check the Keep note title in config.yml."));
      return card;
    }
    const today = C.parseDay(DATA.today_date);
    const ago = iso => { const n = Math.round((today - C.parseDay(iso)) / 864e5); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
    const row = x => h("div", { class: "row" },
      h("div", null, h("span", { class: "row-title" }, x.name), h("div", { class: "small muted nowrap" }, `${day(x.date)} · ${ago(x.date)}`)),
      h("span", { class: "last-sets num" }, setGroups(x.sets).map(g => h("span", { class: "set-group" }, g))),
      x.note ? h("p", { class: "row-sub pain-note" }, `${C.fmtDay(x.note.date)}: ${x.note.text}`) : null);
    // Your main lifts (compound ones you do often, or main_lifts in config.yml) first; the rest by search.
    const main = all.filter(x => x.main).sort((a, b) => a.main - b.main);
    const others = all.filter(x => !x.main);
    if (main.length) card.append(h("div", { class: "rows" }, main.map(row)));
    if (others.length) {
      const results = h("div", { class: "rows lift-results" });
      const status = h("p", { class: "small muted lift-status", role: "status" });
      const input = h("input", { type: "search", class: "lift-search", autocomplete: "off", spellcheck: "false", enterkeyhint: "search",
        placeholder: `Search ${others.length} other lift${others.length === 1 ? "" : "s"}`, "aria-label": "Search your other lifts" });
      const showAll = h("button", { type: "button", class: "linkbtn small" }, "Show all");
      const show = (list, msg) => { results.replaceChildren(...list.map(row)); status.textContent = msg; };
      input.addEventListener("input", () => {
        const q = input.value.trim();
        if (!q) return show([], "");
        const hits = rankLifts(others, q);
        const above = hits.length ? [] : rankLifts(main, q);
        show(hits, hits.length ? `${hits.length} match${hits.length === 1 ? "" : "es"}, best first`
          : above.length ? `${above[0].name} is in the list above.` : `No lift matches “${q}”.`);
      });
      showAll.addEventListener("click", () => {
        input.value = "";
        show([...others].sort((a, b) => b.date.localeCompare(a.date)), `All ${others.length}, most recently done first`);
      });
      card.append(h("div", { class: "lift-find" }, input, showAll), status, results);
    }
    card.append(h("p", { class: "small muted" }, "From your gym log in Keep · ", go("strength")));
    return card;
  }
  // lift-search.js ranks; if it didn't load, a plain "name contains it" search still works.
  const rankLifts = (items, q) => (window.LiftSearch ? window.LiftSearch.rank(items, q)
    : items.filter(x => x.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => b.date.localeCompare(a.date)));
  // ["60 kg × 8, 8, 7", "62.5 kg × 5"]: back-to-back sets at one weight share it.
  function setGroups(sets) {
    const groups = [];
    for (const st of sets) {
      const g = groups[groups.length - 1];
      if (g && g.w === st.w) g.r.push(st.r); else groups.push({ w: st.w, r: [st.r] });
    }
    return groups.map(g => `${g.w ? (g.w % 1 ? g.w : g.w.toFixed(0)) + " kg" : "Bodyweight"} × ${g.r.join(", ")}`);
  }
  function latestTournament(ts) {
    if (!ts || !ts.length) return null;
    const t = ts[0];
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, t.name), h("span", { class: "small muted" }, `${day(t.start)}${t.days > 1 ? " – " + day(t.end) : ""}`)),
      h("p", { class: "note" }, `${t.games.length} games, load ${fmt(t.total_load)}. ` + reboundText(t)),
      h("p", { class: "small muted" }, go("tournaments")));
  }
  function reboundText(t) {
    if (t.rebound_status === "rebounded") return `HRV back to baseline after ${t.rebound_days} day${t.rebound_days === 1 ? "" : "s"}.`;
    if (t.rebound_status === "pending") return "HRV hasn't rebounded yet.";
    if (t.rebound_status === "not_within_14d") return "HRV stayed below baseline for two weeks.";
    return "No HRV data around this event.";
  }

  // ---------- Events ----------
  const SURFACE = { beach: "Beach", grass: "Grass", turf: "Turf", indoor: "Indoor" };
  function countdown(n) {
    if (n <= 0) return "Now";
    if (n === 1) return "Tomorrow";
    return n < 21 ? `In ${n} days` : `In ${Math.round(n / 7)} weeks`;
  }
  function flightRows(list) {
    return h("div", { class: "rows flights" }, list.map(f => {
      const dep = new Date(f.depart), arr = new Date(f.arrive);
      const t = x => x.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      const overnight = arr.toDateString() !== dep.toDateString();
      return h("div", { class: "row" },
        h("div", null,
          h("span", { class: "row-title" }, "✈ " + (f.to ? "To " + f.to : f.title)),
          h("span", { class: "muted small" }, " · " + day(f.depart.slice(0, 10)))),
        h("span", { class: "num" }, `${t(dep)} → ${t(arr)}${overnight ? " +1" : ""}`),
        h("p", { class: "row-sub" }, [f.code, f.from ? "from " + f.from : null].filter(Boolean).join(" · ")));
    }));
  }
  function renderEvents(panel) {
    const evs = DATA.events || [];
    const travel = DATA.travel || [];
    const travelCard = travel.length ? h("section", { class: "card" }, h("h2", null, "Other flights"), flightRows(travel),
      h("p", { class: "small muted" }, "Times are shown in your phone's time zone.")) : null;
    if (!evs.length) {
      const cal = (DATA.sources || {}).calendar || "";
      panel.append(h("section", { class: "card" }, h("h2", null, "No upcoming events"),
        h("p", { class: "note" }, cal.startsWith("ok")
          ? "Nothing in the next year matches your event words (tryouts, Pesca, Disco, EBUCC, hat…). Add more words under events.keywords in config.yml."
          : "Events come from your Google Calendar, which isn't connected yet. Fix the calendar connection (see the footer for the error), then the next run fills this tab.")), travelCard);
      return;
    }
    panel.append(h("div", { class: "stack" },
      h("p", { class: "note" }, "Future frisbee events from your calendar. Put the venue or town in a calendar entry's location field and it shows here. Hard sessions are never moved onto these days or the day before."),
      h("div", { class: "grid2" }, evs.map(eventCard)), travelCard));
  }
  function eventCard(e) {
    const i = e.info;
    const dates = day(e.start) + (e.days > 1 ? " – " + day(e.end) : "");
    const place = i ? [i.venue, [i.city, i.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ") : null;
    const facts = i ? [i.surface && i.surface !== "unknown" ? SURFACE[i.surface] : null, i.division,
      e.distance_km != null ? `${e.distance_km.toLocaleString()} km from home` : null].filter(Boolean) : [];
    return h("section", { class: "card event" },
      h("div", { class: "card-head" },
        h("div", null, h("h2", null, e.title), h("span", { class: "small muted" }, dates)),
        chip(e.days_until <= 7 ? "amber" : "plain accent", countdown(e.days_until))),
      i ? h("div", { class: "event-body" },
        i.full_name && i.full_name.toLowerCase() !== e.title.toLowerCase() ? h("p", { class: "row-title" }, i.full_name) : null,
        place ? h("p", { class: "event-place" }, place) : h("p", { class: "muted" }, "Location not confirmed"),
        facts.length ? h("p", { class: "small muted" }, facts.join(" · ")) : null,
        i.summary ? h("p", { class: "note" }, i.summary) : null,
        h("p", { class: "small" },
          i.website && /^https?:\/\//.test(i.website) ? h("a", { href: i.website, target: "_blank", rel: "noopener noreferrer" }, "Event page") : null,
          i.website ? " · " : null,
          h("span", { class: "muted" }, `Found with web search · ${i.confidence} confidence`)))
        : e.calendar_location ? h("p", { class: "event-place" }, e.calendar_location)
        : h("p", { class: "note muted" }, e.source === "config"
          ? "From config.yml. Add it to your calendar with a location to show where it is."
          : "No location yet. Add the venue or town to this calendar entry's location field."),
      e.flights && e.flights.length ? [h("h3", null, "Flights"), flightRows(e.flights),
        h("p", { class: "small muted" }, "Times are shown in your phone's time zone.")] : null);
  }

  // ---------- Recovery ----------
  function renderRecovery(panel) {
    const rec = DATA.recovery;
    const rows = rec.timeline.slice(-recRange);
    const tags = Object.keys(rec.tag_labels || {}).filter(k => rows.some(r => r.tags.includes(k)));
    const rangeSeg = h("div", { class: "seg", role: "group", "aria-label": "Date range" },
      [30, 90, 180].map(n => h("button", { "aria-pressed": String(recRange === n), onclick: () => { recRange = n; renderTab(); } }, `${n} days`)));
    const hrvChart = h("div", { class: "chart" });
    const sleepChart = h("div", { class: "chart" });
    panel.append(h("div", { class: "filters" }, rangeSeg), h("div", { class: "stack", style: "margin-top:14px" },
      h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, "Overnight HRV"), h("span", { class: "small muted" }, "Ticks mark the evening before")),
        h("div", { class: "legend" }, h("span", null, h("i", { style: "background:var(--accent)" }), "HRV (ms)"), h("span", null, h("i", { class: "box", style: "background:var(--accent)" }), "Garmin baseline band")),
        hrvChart),
      h("section", { class: "card" }, h("h2", null, "Sleep score"), sleepChart),
      bedtimeCard(rec),
      effectsCard(rec)));
    const extraTip = r => r.tags.length ? [{ label: "After: " + r.tags.map(k => rec.tag_labels[k] || k).join(", ") }] : [];
    C.line(hrvChart, {
      data: rows, label: "Overnight HRV", height: 230, fmt: v => Math.round(v),
      series: [{ key: "hrv", label: "HRV", color: "var(--accent)", unit: "ms" }],
      band: { low: "hrv_low", high: "hrv_high", label: "Baseline band" },
      rugs: tags.map(k => ({ label: rec.tag_labels[k], test: r => r.tags.includes(k) })),
      extraTip,
    });
    C.line(sleepChart, {
      data: rows, label: "Sleep score", height: 180, fmt: v => Math.round(v), yMax: 100,
      series: [{ key: "sleep_score", label: "Sleep score", color: "var(--sleep)" }], extraTip,
    });
  }
  function effectsCard(rec) {
    const metricInfo = { hrv: ["HRV", "ms", false], sleep_score: ["Sleep score", "pts", false], rhr: ["Resting HR", "bpm", true] };
    const [mLabel, unit, higherIsWorse] = metricInfo[recMetric];
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Metric" },
      Object.entries(metricInfo).map(([k, v]) => h("button", { "aria-pressed": String(recMetric === k), onclick: () => { recMetric = k; renderTab(); } }, v[0])));
    const chart = h("div", { class: "chart" });
    const effects = rec.effects.slice().sort((a, b) => ((a[recMetric] || {}).delta ?? 99) - ((b[recMetric] || {}).delta ?? 99));
    const table = h("table", null,
      h("thead", null, h("tr", null, h("th", null, "Evening before"), h("th", { class: "num" }, "Nights"), h("th", { class: "num" }, "HRV"), h("th", { class: "num" }, "Sleep"), h("th", { class: "num" }, "RHR"), h("th", null, "Read"))),
      h("tbody", null, rec.effects.map(e => h("tr", null,
        h("td", null, e.label, e.overlaps && e.overlaps.length ? h("div", { class: "small muted" }, "Mostly with " + e.overlaps.map(o => (rec.tag_labels[o.key] || o.key).toLowerCase()).join(", ")) : null),
        h("td", { class: "num" }, e.hrv.n),
        h("td", { class: "num" }, e.hrv.delta != null ? signed(e.hrv.delta) + " ms" : "–"),
        h("td", { class: "num" }, e.sleep_score.delta != null ? signed(e.sleep_score.delta) : "–"),
        h("td", { class: "num" }, e.rhr.delta != null ? signed(e.rhr.delta) : "–"),
        h("td", null, confidenceText(e.hrv.confidence))))));
    const card = h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "What hits your recovery"), seg),
      h("p", { class: "note" }, `Next-morning ${mLabel === "HRV" ? mLabel : mLabel.toLowerCase()} after each kind of evening, compared with your own 21-day baseline. Whiskers show the 90% range; bars that cross zero aren't a reliable effect yet.`),
      chart, h("div", { class: "tablewrap" }, table),
      h("p", { class: "small muted" }, "Alcohol comes from Garmin lifestyle logging or your \"recovery tags\" Keep note (lines like \"27/09 alcohol\"). Late training, travel and tournament days are detected from your activities."));
    requestAnimationFrame(() => C.diverging(chart, {
      label: "Effect on " + mLabel, unit, higherIsWorse,
      rows: effects.map(e => {
        const m = e[recMetric] || {};
        return {
          label: e.label, value: m.confidence === "too_few" ? null : m.delta,
          lo: m.ci ? m.ci[0] : null, hi: m.ci ? m.ci[1] : null, muted: m.confidence !== "clear",
          tip: [{ head: true, label: e.label }, { value: signed(m.delta) + " " + unit, label: mLabel + " vs baseline" },
            { value: m.ci ? `${signed(m.ci[0])} to ${signed(m.ci[1])}` : "–", label: "90% range" }, { value: String(m.n), label: "tagged nights" }],
        };
      }),
    }));
    return card;
  }
  // ---------- Bedtime consistency ----------
  function hm(minutes) {
    const m = Math.abs(Math.round(minutes));
    return m >= 60 ? `${Math.floor(m / 60)}h` + (m % 60 ? String(m % 60).padStart(2, "0") : "") : `${m} min`;
  }
  function bedtimeCard(rec) {
    const b = rec.bedtime;
    if (!b || !b.nights || b.nights.length < 3) {
      return h("section", { class: "card" }, h("h2", null, "Bedtime consistency"),
        h("p", { class: "note" }, "Waiting for sleep times from Garmin. They fill in over the next few refreshes, going back four months."));
    }
    const chart = h("div", { class: "chart" });
    const late = (rec.effects || []).find(e => e.key === "late_bed");
    let effect = "Not enough late nights yet to say what they do to your HRV.";
    if (late && late.hrv && late.hrv.delta != null && late.hrv.confidence !== "too_few") {
      effect = `Mornings after a late bedtime: HRV ${signed(late.hrv.delta)} ms (${signed(late.hrv.delta_pct, 0)}%) and sleep score ${signed(late.sleep_score.delta)} against your baseline, over ${late.hrv.n} nights. ${confidenceText(late.hrv.confidence)}.`
        + (late.overlaps && late.overlaps.length ? ` These nights mostly come with ${late.overlaps.map(o => (rec.tag_labels[o.key] || o.key).toLowerCase()).join(" and ")}, so that's part of it.` : "");
    }
    const card = h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Bedtime consistency"), h("span", { class: "small muted" }, `Last ${b.n} nights`)),
      h("div", { class: "tiles" },
        tile("Usual bedtime", b.usual_bed || "–", "median"),
        tile("Usual wake time", b.usual_wake || "–", "median"),
        tile("Bedtime spread", b.bed_sd != null ? "±" + hm(b.bed_sd) : "–", "under 30 min is steady"),
        tile("Weekend shift", b.weekend_shift != null ? (b.weekend_shift >= 0 ? "+" : "−") + hm(b.weekend_shift) : "–", "Fri/Sat nights vs the rest"),
        tile("Late nights", `${b.late_nights} / ${b.n}`, `${hm(b.late_by)}+ after your usual time`)),
      h("div", { class: "legend" }, h("span", null, h("i", { class: "box", style: "background:var(--accent);opacity:1" }), "Asleep → awake"),
        h("span", null, h("i", { class: "box", style: "background:var(--seq2);opacity:1" }), `Late bedtime (${hm(b.late_by)}+ after usual)`),
        b.usual_bed ? h("span", null, h("i", { class: "line-key" }), `Usual bedtime ${b.usual_bed}`) : null),
      chart,
      h("p", { class: "note" }, effect));
    const usual = b.nights.map(n => n.bed_m).sort((x, y) => x - y)[Math.floor(b.nights.length / 2)];
    requestAnimationFrame(() => C.ranges(chart, {
      data: b.nights, label: "Sleep times", height: 220,
      refLine: b.usual_bed ? { y: usual, label: "" } : null,
      tip: n => [{ head: true, label: day(n.date) }, { value: `${n.bed} → ${n.wake}`, label: "asleep → awake" },
        { value: hm(n.hours * 60), label: "in bed asleep" }].concat(n.late ? [{ label: "Late bedtime" }] : []),
    }));
    return card;
  }

  // ---------- Card pieces ----------
  // Head band: a tinted strip with a kicker naming what the card is about (styles: .kind-*).
  function band(kicker, title, sub, right) {
    return h("header", { class: "band" },
      h("div", { class: "band-text" }, h("span", { class: "kicker" }, kicker), h("h2", null, title), sub ? h("span", { class: "sub" }, sub) : null),
      right || null);
  }
  const sect = text => h("h3", { class: "sect" }, text);
  // A change against the period before: arrow and size, green/red only when one direction is better
  // (dir +1: up is better, -1: down is better, 0: neither).
  function change(d, text, dir = 0) {
    if (d == null || Number.isNaN(d)) return null;
    if (!d) return h("span", { class: "delta" }, "same");
    const better = dir ? d * dir > 0 : null;
    return h("span", { class: "delta" + (better === true ? " better" : better === false ? " worse" : "") },
      h("span", { "aria-hidden": "true" }, d > 0 ? "▲ " : "▼ "), h("span", { class: "sr" }, d > 0 ? "up " : "down "), text,
      better == null ? null : h("span", { class: "sr" }, better ? " (better)" : " (worse)"));
  }
  const statusSwatch = (k, cls = "") => h("span", { class: `sw ${k} ${cls}`, "aria-hidden": "true" }, STATUS_MARK[k]);
  const statusLegend = () => ["green", "amber", "red"].map(k => h("span", null, statusSwatch(k), cap(k)));

  // ---------- Month ----------
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const WEEKDAYS_FULL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const isoDay = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  function renderMonth(panel) {
    const cal = DATA.calendar;
    if (!cal || !cal.days || !cal.days.length) {
      panel.append(h("section", { class: "card" }, h("h2", null, "No mornings yet"), h("p", { class: "note" }, "The month view fills in once Garmin data arrives.")));
      return;
    }
    const days = cal.days;
    const byDate = Object.fromEntries(days.map(x => [x.date, x]));
    const months = [...new Set(days.map(x => x.date.slice(0, 7)))];
    if (monthIdx == null || monthIdx >= months.length) monthIdx = months.length - 1;
    const ym = months[monthIdx];
    const inMonth = days.filter(x => x.date.startsWith(ym));
    if (!monthPick || !monthPick.startsWith(ym) || !byDate[monthPick]) monthPick = inMonth[inMonth.length - 1].date;
    const first = C.parseDay(ym + "-01");
    const lead = (first.getDay() + 6) % 7;
    const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const dayCard = h("section", { class: "card kind", "aria-live": "polite" });
    const cells = [];
    const grid = h("div", { class: "month-grid", role: "group", "aria-label": first.toLocaleDateString(undefined, { month: "long", year: "numeric" }) },
      WEEKDAYS.map(w => h("div", { class: "month-wd", "aria-hidden": "true" }, w)),
      Array.from({ length: lead }, () => h("div", { class: "mcell blank" })),
      Array.from({ length: count }, (_, i) => {
        const iso = `${ym}-${String(i + 1).padStart(2, "0")}`, x = byDate[iso];
        if (!x) return h("div", { class: "mcell blank" }, h("span", { class: "mnum" }, String(i + 1)));
        const drank = DATA.alcohol && DATA.alcohol.evenings[iso];
        const btn = h("button", {
          type: "button", class: "mcell " + x.status + (iso === DATA.today_date ? " today" : ""),
          "aria-pressed": String(iso === monthPick),
          "aria-label": `${day(iso)}: ${STATUS_WORD[x.status]}, training load ${x.load}${drank ? ", alcohol that evening" : ""}. Show details`,
          onclick: () => { pick(iso); reveal(dayCard); },
        }, drank ? h("span", { class: "mdrink", "aria-hidden": "true", title: "Alcohol that evening" }) : null,
          h("span", { class: "mnum" }, String(i + 1)),
          h("span", { class: "mmark", "aria-hidden": "true" }, STATUS_MARK[x.status]),
          h("span", { class: "mload num", "aria-hidden": "true" }, x.load ? String(x.load) : ""));
        cells.push([iso, btn]);
        return btn;
      }));
    function pick(iso) {
      monthPick = iso;
      cells.forEach(([k, b]) => b.setAttribute("aria-pressed", String(k === iso)));
      const x = byDate[iso];
      dayCard.className = "card kind kind-" + (STATUS_MARK[x.status] ? x.status : "unknown");
      dayCard.replaceChildren(band("Selected day", day(iso), null, chip(x.status, STATUS_WORD[x.status])), ...dayDetail(x, false));
    }
    pick(monthPick);
    const nav = (step, label) => h("button", { type: "button", class: "nav-btn", "aria-label": label, disabled: !months[monthIdx + step],
      onclick: () => { monthIdx += step; monthPick = null; renderTab(); } }, step < 0 ? "‹" : "›");
    const n = k => inMonth.filter(x => x.status === k).length;
    const calCard = h("section", { class: "card kind kind-calendar" },
      band("Calendar", first.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
        `${n("green")} green · ${n("amber")} amber · ${n("red")} red`,
        h("div", { class: "nav-pair" }, nav(-1, "Previous month"), nav(1, "Next month"))),
      grid,
      h("div", { class: "legend cal-legend" }, statusLegend(),
        h("span", null, h("span", { class: "mdrink inline", "aria-hidden": "true" }), "Alcohol"),
        h("span", null, "Number: training load")),
      h("p", { class: "small muted" }, "Tap a day for the details."));
    panel.append(h("div", { class: "month-layout" },
      calCard, dayCard, alcoholCard(ym), lifestyleSampleCard(), weekdayCard(days), weekCard(cal.weeks, true)));
  }
  // On a phone the picked day's card sits below the calendar: bring it into view if it's off screen.
  function reveal(el) {
    const r = el.getBoundingClientRect();
    if (r.top > window.innerHeight * 0.6) {
      el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }
  function alcoholCard(ym) {
    const al = DATA.alcohol;
    if (!al || !al.months) return null;
    const i = al.months.findIndex(m => m.month === ym);
    if (i < 0) return null;
    const m = al.months[i], p = al.months[i + 1];
    const name = C.parseDay(ym + "-01").toLocaleDateString(undefined, { month: "long" });
    const vs = (a, b, unit) => (b == null ? null : a === b ? `same as ${unit}` : [change(a - b, fmt(Math.abs(a - b)), -1), ` vs ${unit}`]);
    const prevName = p ? C.parseDay(p.month + "-01").toLocaleDateString(undefined, { month: "long" }) : null;
    const plural = (k, v) => (v === 1 ? k : ({ beer: "beers", cocktail: "cocktails", cider: "ciders" }[k] || k));
    const types = Object.entries(m.types || {});
    const rec = (DATA.recovery.effects || []).find(e => e.key === "alcohol");
    const effect = rec && rec.hrv && rec.hrv.delta != null && rec.hrv.confidence !== "too_few"
      ? h("div", { class: "callout" }, h("span", { class: "callout-k" }, "The morning after drinking, against your baseline"),
        h("div", { class: "callout-v" },
          h("span", null, h("b", { class: "num" }, signed(rec.hrv.delta) + " ms"), " HRV"),
          rec.sleep_score && rec.sleep_score.delta != null ? h("span", null, h("b", { class: "num" }, signed(rec.sleep_score.delta)), " sleep score") : null),
        h("span", { class: "small muted" }, `${confidenceText(rec.hrv.confidence)}, ${rec.hrv.n} nights`)) : null;
    return h("section", { class: "card kind kind-drinks" },
      band("Drinks", `Alcohol in ${name}`, m.partial ? "So far this month" : null),
      m.evenings ? h("div", { class: "tiles two" },
        tile("Evenings", m.evenings, p ? vs(m.evenings, p.evenings, prevName) : null),
        tile("Drinks", fmt(m.drinks), [p ? vs(m.drinks, p.drinks, prevName) : null, m.unknown ? ` · ${m.unknown} evening${m.unknown === 1 ? "" : "s"} without an amount` : null]),
        tile("Per drinking evening", m.per_evening != null ? fmt(m.per_evening, 1) : "–", "where the amount was logged"),
        tile("Biggest evening", m.biggest ? fmt(m.biggest.total) : "–", m.biggest ? day(m.biggest.date) : ""))
        : h("p", { class: "note" }, `No alcohol logged in ${name}` + (p && p.evenings ? ` (${p.evenings} evening${p.evenings === 1 ? "" : "s"} in ${prevName}).` : ".")),
      types.length ? h("div", { class: "pills", "aria-label": "Drinks by type" }, types.map(([k, v]) => h("span", { class: "pill drink" }, h("b", null, fmt(v)), plural(k, v)))) : null,
      effect,
      h("p", { class: "small muted" }, "From the Food tab's Alcohol section, Garmin's lifestyle log, and lines like \u201c27/10 3 beers\u201d in your recovery tags note. One source per evening: the Food tab first, then Garmin, so nothing counts twice. Food tab drinks show up after the next refresh."));
  }
  // Garmin's raw drinks log for a day the reader couldn't make sense of; gone once the reader handles it.
  function lifestyleSampleCard() {
    const raw = DATA.garmin_lifestyle_sample;
    if (!raw) return null;
    const text = JSON.stringify(raw, null, 1);
    const pre = h("pre", { class: "raw", tabindex: "0" }, text);
    const status = h("span", { class: "small muted", role: "status" });
    const copy = () => {
      const done = () => { status.textContent = "Copied."; };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => { selectAll(pre); status.textContent = "Selected: copy it with your usual shortcut."; });
      else { selectAll(pre); status.textContent = "Selected: copy it with your usual shortcut."; }
    };
    return h("section", { class: "card kind kind-drinks wide" },
      band("Drinks", "Garmin drinks log: not read yet"),
      h("p", { class: "note" }, `Garmin says you logged something in its lifestyle log${raw.calendarDate ? " on " + day(raw.calendarDate) : ""}, but in a format the dashboard can't read yet, so drinks logged in Garmin aren't counted above. Below is exactly what Garmin sent for that day. Copy it into your chat with Claude so the reader can be fixed. It only appears here, behind your passphrase, never in the public run logs.`),
      h("div", { class: "row-gap" }, h("button", { type: "button", class: "btn", onclick: copy }, "Copy"), status),
      pre);
  }
  function selectAll(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  function weekdayCard(days) {
    const rows = WEEKDAYS.map((w, i) => {
      const xs = days.filter(x => (C.parseDay(x.date).getDay() + 6) % 7 === i && x.status !== "unknown");
      const n = k => xs.filter(x => x.status === k).length;
      const before = xs.map(x => (x.before || {}).load || 0);
      return { w, full: WEEKDAYS_FULL[i], total: xs.length, green: n("green"), amber: n("amber"), red: n("red"),
        before: before.length ? Math.round(before.reduce((a, b) => a + b, 0) / before.length) : null };
    });
    const worst = rows.filter(r => r.total).sort((a, b) => b.red / b.total - a.red / a.total || b.amber - a.amber)[0];
    const hl = r => !!(worst && r === worst && r.red);
    const weeks = Math.round(days.length / 7);
    const most = Math.max(1, ...rows.map(r => r.total));
    const COLOR = { green: "var(--good)", amber: "var(--warn)", red: "var(--bad)" };
    const seg = (r, k) => r[k] ? h("i", { class: k, style: `flex-grow:${r[k]}`,
      onmousemove: e => C.showTip(e, [{ head: true, label: `${r.full}s` }, { value: String(r[k]), label: `${k} of ${r.total} mornings`, color: COLOR[k] }]),
      onmouseleave: C.hideTip }) : null;
    // The bars are for the eye; the hidden table carries the same numbers for screen readers.
    const bars = h("div", { class: "wd", "aria-hidden": "true" },
      h("span", null), h("span", { class: "wd-h" }, "Mornings"), h("span", { class: "wd-h num" }, "Red"), h("span", { class: "wd-h num", title: "Average training load the day before" }, "Load"),
      rows.map(r => [
        h("span", { class: "wd-day" + (hl(r) ? " hl" : "") }, r.w),
        h("div", { class: "wd-track" }, r.total ? h("div", { class: "wd-bar", style: `width:${(r.total / most) * 100}%` }, seg(r, "green"), seg(r, "amber"), seg(r, "red")) : null),
        h("span", { class: "num" + (hl(r) ? " hl" : "") }, String(r.red)),
        h("span", { class: "num" }, r.before == null ? "–" : String(r.before))]));
    const table = h("div", { class: "sr" }, h("table", null,
      h("thead", null, h("tr", null, ["Weekday", "Green", "Amber", "Red", "Load the day before"].map(t => h("th", null, t)))),
      h("tbody", null, rows.map(r => h("tr", null, [r.full, r.green, r.amber, r.red, r.before == null ? "–" : r.before].map(v => h("td", null, String(v))))))));
    return h("section", { class: "card kind kind-pattern" },
      band("Pattern", "Mornings by weekday", `Last ${weeks} weeks`),
      worst && worst.red ? h("p", { class: "lede" }, h("strong", null, `Most red mornings: ${worst.full}s`), ` (${worst.red} of ${worst.total}), after an average load of ${worst.before} the day before.`)
        : h("p", { class: "lede" }, "No red mornings in this period."),
      h("div", { class: "legend cal-legend" }, statusLegend()),
      bars, table,
      h("p", { class: "small muted" }, "Each bar is one weekday's mornings. Load is the average training load the day before."));
  }

  // ---------- Week in review ----------
  function latestFullWeek(weeks) { return weeks.length > 1 && weeks[0].partial ? 1 : 0; }
  function reviewOnToday(d) {
    const dow = C.parseDay(d.today_date).getDay();   // 0 Sunday, 1 Monday
    if (!d.calendar || !d.calendar.weeks || (dow !== 0 && dow !== 1)) return null;
    return weekCard(d.calendar.weeks, false);
  }
  function bedMin(t) { if (!t) return null; const [hh, mm] = t.split(":").map(Number); return ((hh * 60 + mm) - 18 * 60 + 1440) % 1440; }
  function weekCard(weeks, withNav) {
    if (!weeks || !weeks.length) return null;
    if (withNav && (weekIdx == null || !weeks[weekIdx])) weekIdx = latestFullWeek(weeks);
    const i = withNav ? weekIdx : latestFullWeek(weeks);
    const w = weeks[i], p = weeks[i + 1];
    const range = `${C.fmtDay(w.start)} – ${C.fmtDay(w.end)}` + (w.partial ? ` (so far, ${w.days} day${w.days === 1 ? "" : "s"})` : "");
    // dir: +1 when up is better, -1 when down is better, 0 when neither (load, sessions).
    const diff = (a, b, dp = 0, unit = "", dir = 0) => (a == null || b == null) ? null
      : change(+(a - b).toFixed(dp), fmt(Math.abs(a - b), dp) + unit, dir);
    const cols = c => h("span", { class: "mini" }, ["green", "amber", "red"].map(k =>
      h("span", { class: "mini-s" }, statusSwatch(k, "sm"), String(c[k]), h("span", { class: "sr" }, ` ${k}`))));
    const bed = x => x.bedtime && x.bedtime.usual_bed ? x.bedtime.usual_bed + (x.bedtime.bed_sd != null ? ` ±${hm(x.bedtime.bed_sd)}` : "") : "–";
    const bedDiff = (a, b) => {
      const x = bedMin(a.bedtime && a.bedtime.usual_bed), y = b && bedMin(b.bedtime && b.bedtime.usual_bed);
      return x == null || y == null ? null : change(x - y, hm(x - y) + (x > y ? " later" : " earlier"), -1);
    };
    // b is the week before; on phones its column folds into a "was" line under the change.
    const row = (label, a, b, delta) => {
      const before = () => (typeof b === "function" ? b() : String(b));
      return h("tr", null, h("td", null, label),
        h("td", { class: "num" }, typeof a === "object" ? a : h("span", { class: "wv" }, String(a)), delta ? h("div", null, delta) : null,
          p ? h("div", { class: "was small muted" }, "was ", before()) : null),
        h("td", { class: "num muted" }, before()));
    };
    const table = h("table", { class: "week-table" },
      h("thead", null, h("tr", null, h("th", null, h("span", { class: "sr" }, "Measure")), h("th", { class: "num" }, w.partial ? "This week" : "Week"), h("th", { class: "num" }, "Week before"))),
      h("tbody", null,
        row("Training load", fmt(w.load), p ? fmt(p.load) : "–", p && diff(w.load, p.load)),
        row("Activities", `${w.sessions} (${w.gym_sessions} gym)`, p ? `${p.sessions} (${p.gym_sessions} gym)` : "–", p && diff(w.sessions, p.sessions)),
        row("Rest days", w.rest_days, p ? p.rest_days : "–", p && diff(w.rest_days, p.rest_days)),
        row("Mornings", cols(w.colours), p ? () => cols(p.colours) : "–", null),
        row("Average HRV", w.hrv != null ? `${fmt(w.hrv)} ms` : "–", p && p.hrv != null ? `${fmt(p.hrv)} ms` : "–", p && diff(w.hrv, p.hrv, 0, " ms", 1)),
        row("Average sleep", w.sleep_score != null ? `${fmt(w.sleep_score)} · ${fmt(w.sleep_hours, 1)} h` : "–", p && p.sleep_score != null ? `${fmt(p.sleep_score)} · ${fmt(p.sleep_hours, 1)} h` : "–", p && diff(w.sleep_score, p.sleep_score, 0, "", 1)),
        row("Resting HR", w.rhr != null ? `${fmt(w.rhr)} bpm` : "–", p && p.rhr != null ? `${fmt(p.rhr)} bpm` : "–", p && diff(w.rhr, p.rhr, 0, " bpm", -1)),
        row("Bedtime", bed(w), p ? bed(p) : "–", p ? bedDiff(w, p) : null),
        row("Alcohol evenings", w.alcohol + (w.drinks ? ` · ${fmt(w.drinks)} drinks` : ""),
          p ? p.alcohol + (p.drinks ? ` · ${fmt(p.drinks)} drinks` : "") : "–", p && diff(w.drinks || 0, p.drinks || 0, 0, " drinks", -1))));
    const parts = [...new Set([...Object.keys(w.sets || {}), ...Object.keys((p && p.sets) || {})])];
    const sets = parts.map(k => {
      const a = (w.sets || {})[k] || 0, b = ((p && p.sets) || {})[k] || 0;
      return h("span", { class: "pill" }, cap(k), h("b", null, String(a)), p && a !== b ? change(a - b, String(Math.abs(a - b))) : null);
    });
    const nav = (step, label) => h("button", { type: "button", class: "nav-btn", "aria-label": label, disabled: !weeks[weekIdx + step],
      onclick: () => { weekIdx += step; renderTab(); } }, step > 0 ? "‹" : "›");
    return h("section", { class: "card kind kind-review wide" },
      band("Week in review", range, null, withNav ? h("div", { class: "nav-pair" }, nav(1, "Earlier week"), nav(-1, "Later week")) : null),
      h("div", { class: "review-body" },
        h("div", { class: "tablewrap" }, table),
        h("div", { class: "review-side" },
          sets.length ? [sect("Hard gym sets"), h("div", { class: "pills" }, sets)] : null,
          sect("Warnings raised"),
          w.flags && w.flags.length ? h("div", { class: "rows" }, w.flags.map(f => h("div", { class: "row" },
            h("div", null, h("span", { class: "row-title" }, cap(FLAG_WORDS[f.key] || f.key)),
              h("span", { class: "muted small" }, ` · ${f.days} day${f.days === 1 ? "" : "s"}, first ${C.fmtDay(f.date)}`),
              h("div", { class: "small muted" }, f.text)),
            chip(f.level, f.level))))
            : h("p", { class: "note" }, "None this week."))),
      withNav ? null : h("p", { class: "small muted" }, "Earlier weeks are on the ", go("month"), " tab."));
  }

  function confidenceText(c) {
    return { clear: "Clear effect", possible: "Possible", none: "No effect seen", too_few: "Too few nights" }[c] || c;
  }

  // ---------- Food ----------
  // The log lives in a Google Sheet behind a small Apps Script web app (apps-script/food-log.gs);
  // its URL reaches the page only inside the encrypted data (DATA.food.store.url), so no sign-in or
  // token is needed on your devices. This device keeps a copy, so logging works offline and syncs
  // later: each sync sends what changed here and gets the whole log back. Entries and meal options
  // merge by id (newest edit wins, removals included), so two phones logging at once don't clash.
  const FOOD_KEY = "morningcheck.food";
  const SLOTS = [["breakfast", "Breakfast"], ["lunch", "Lunch"], ["dinner", "Dinner"], ["snacks", "Snacks"], ["alcohol", "Alcohol"], ["misc", "Misc"]];
  // Alcohol is logged one row per drink, so "3 beers" is three taps (or 3 in the form) and the sheet counts them.
  const drinksText = n => `${n} drink${n === 1 ? "" : "s"}`;
  const food = { log: null, dirty: null, syncedAt: null, sheet: null, state: "local", error: "",
    loaded: null, busy: null, again: false, timer: null };
  let foodDay = null, foodWeekOffset = 0, foodView = null;
  const kc = v => Math.round(v || 0).toLocaleString();
  const emptyLog = () => ({ v: 1, entries: {}, meals: {} });
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const hhmm = dt => `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
  const localToday = () => isoDay(new Date());
  const addDays = (iso, n) => { const dt = C.parseDay(iso); dt.setDate(dt.getDate() + n); return isoDay(dt); };
  const mondayOf = iso => addDays(iso, -((C.parseDay(iso).getDay() + 6) % 7));
  const sheetUrl = () => (!DATA.demo && DATA.food && DATA.food.store && DATA.food.store.url) || "";
  const pendingCount = () => food.dirty ? Object.keys(food.dirty.entries).length + Object.keys(food.dirty.meals).length : 0;

  // The first version kept the log on the device encrypted with the passphrase; still read those copies.
  async function openLocal(raw) {
    const j = raw && JSON.parse(raw);
    if (!j || !j.ct) return j;
    if (!PASS) return null;
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(PASS), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(j.salt), iterations: j.iter, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(j.iv) }, key, b64(j.ct))));
  }
  function foodLoad() {
    if (!food.loaded) food.loaded = (async () => {
      let body = null;
      try { body = await openLocal(store.get(FOOD_KEY)); } catch (e) { body = null; }
      food.log = (body && body.log) || emptyLog();
      food.dirty = body && body.dirty;
      if (!food.dirty) {
        // Logged before the sheet existed (or on the GitHub version): it all still needs uploading.
        food.dirty = { entries: {}, meals: {} };
        for (const kind of ["entries", "meals"]) for (const x of Object.values(food.log[kind])) food.dirty[kind][x.id] = x.updated;
      }
      food.syncedAt = (body && body.dirty && body.syncedAt) || null;
      food.sheet = (body && body.sheet) || null;
      food.state = sheetUrl() ? (pendingCount() ? "pending" : "synced") : "local";
      store.del("morningcheck.foodsync");          // the GitHub token from the first version, if one was saved
    })();
    return food.loaded;
  }
  function foodSaveLocal() {
    store.set(FOOD_KEY, JSON.stringify({ log: food.log, dirty: food.dirty, syncedAt: food.syncedAt, sheet: food.sheet }));
  }
  function foodPut(kind, item) {
    food.log[kind][item.id] = item;
    food.dirty[kind][item.id] = item.updated;
    if (sheetUrl() && food.state !== "error") food.state = "pending";
    foodSaveLocal();
    paintFood();
    clearTimeout(food.timer);
    food.timer = setTimeout(foodSync, 1200);
  }
  const stamp = () => new Date().toISOString();
  function logItem(date, slot, item) {
    foodPut("entries", { id: newId(), date, slot, name: item.name, kcal: +item.kcal || 0, protein: +item.protein || 0,
      meal: item.id || null, time: date === localToday() ? hhmm(new Date()) : null, updated: stamp(), deleted: false });
  }
  const setEntry = (id, deleted) => foodPut("entries", { ...food.log.entries[id], deleted, updated: stamp() });
  // Lunch and dinner share their options (not what you ate): an option added to one shows under both.
  const MIRRORED = ["lunch", "dinner"];
  const slotsFor = slot => (MIRRORED.includes(slot) ? MIRRORED : [slot]);
  function saveOption(slot, item) {
    const id = "m-" + newId();
    foodPut("meals", { id, name: item.name, kcal: +item.kcal || 0, protein: +item.protein || 0, slots: slotsFor(slot), updated: stamp(), deleted: false });
    return id;
  }
  // Removing a lunch/dinner option removes it from both, including a same-named copy saved to the other.
  const removeOption = m => (m.twins || [m]).forEach(x => foodPut("meals", { ...x, deleted: true, updated: stamp() }));
  function mealOptions(slot) {
    const all = {};
    for (const m of (DATA.food && DATA.food.meals) || []) all[m.id] = { ...m };
    for (const [id, m] of Object.entries(food.log.meals || {})) all[id] = { ...(all[id] || {}), ...m };
    const want = slotsFor(slot);
    const byName = new Map();
    for (const m of Object.values(all)) {
      if (m.deleted || !(m.slots || ["misc"]).some(s => want.includes(s))) continue;
      const k = m.name.trim().toLowerCase();
      const seen = byName.get(k);
      if (!seen) byName.set(k, { ...m, twins: [m] });
      else { seen.twins.push(m); if (String(m.updated || "") > String(seen.updated || "")) Object.assign(seen, m, { twins: seen.twins }); }
    }
    return [...byName.values()];
  }
  const entriesOn = date => Object.values(food.log.entries).filter(e => !e.deleted && e.date === date)
    .sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")) || String(a.updated).localeCompare(String(b.updated)));
  const sum = (xs, k) => xs.reduce((a, x) => a + (+x[k] || 0), 0);

  // ----- the sheet -----
  class SyncError extends Error {}
  // Plain fetches with a text body: no preflight, which Apps Script web apps can't answer.
  async function sheetCall(body) {
    let r;
    try {
      r = body ? await fetch(sheetUrl(), { method: "POST", body: JSON.stringify(body), redirect: "follow" })
        : await fetch(sheetUrl(), { cache: "no-store", redirect: "follow" });
    } catch (e) {
      // Offline, or Google sent a sign-in page instead of data (the deployment isn't open to "Anyone").
      throw new SyncError(navigator.onLine === false ? "offline"
        : "Couldn't reach your food sheet. If it keeps happening, check the Apps Script deployment's “Who has access” is Anyone.");
    }
    let j = null;
    try { j = JSON.parse(await r.text()); } catch (e) { j = null; }
    if (!j) throw new SyncError("Your food sheet didn't answer with data. Check the FOOD_SHEET_URL secret is the web app URL ending in /exec.");
    if (!r.ok || !j.ok) throw new SyncError(j.error || `Your food sheet answered ${r.status}.`);
    return j;
  }
  // Send what changed here (in batches), take the sheet's log, keep anything newer on this device.
  async function foodSyncOnce() {
    for (let round = 0; round < 20; round++) {
      const send = {};
      for (const kind of ["entries", "meals"]) send[kind] = Object.keys(food.dirty[kind]).slice(0, 400).map(id => food.log[kind][id]).filter(Boolean);
      const sending = send.entries.length + send.meals.length;
      const res = await sheetCall(sending ? send : null);
      for (const kind of ["entries", "meals"]) {
        for (const [id, x] of Object.entries(res[kind] || {})) {
          const mine = food.log[kind][id];
          if (!mine || String(x.updated || "") > String(mine.updated || "")) food.log[kind][id] = x;
        }
        for (const x of send[kind]) if (food.dirty[kind][x.id] === x.updated) delete food.dirty[kind][x.id];
      }
      food.sheet = res.sheet || food.sheet;
      food.syncedAt = stamp();
      if (!sending || !pendingCount()) return;
    }
  }
  async function foodSync() {
    if (!food.loaded || !sheetUrl()) return;
    await food.loaded;
    if (food.busy) { food.again = true; return food.busy; }
    food.state = "syncing";
    paintSync();
    food.busy = (async () => {
      try {
        await foodSyncOnce();
        food.state = pendingCount() ? "pending" : "synced";
        food.error = "";
      } catch (e) {
        food.state = e.message === "offline" ? "offline" : "error";
        food.error = e instanceof SyncError ? (e.message === "offline" ? "" : e.message) : "Couldn't sync: " + e.message;
      }
      foodSaveLocal();
      food.busy = null;
      paintFood();
      if (food.again) { food.again = false; foodSync(); }
    })();
    return food.busy;
  }

  // ----- the tab -----
  async function renderFood(panel) {
    if (!foodDay) foodDay = localToday();
    if (food.loaded === null || !food.log) {
      panel.append(h("p", { class: "muted" }, "Opening your food log…"));
      await foodLoad();
      if (currentTab() !== "food") return;
      panel.replaceChildren();
    }
    foodView = { panel, dayCard: h("section", { class: "card kind kind-food" }), weekCard: h("section", { class: "card kind kind-food" }),
      syncCard: h("section", { class: "card kind kind-review" }), forms: {} };
    buildDay();
    buildSync();
    panel.append(h("div", { class: "food-layout" }, foodView.dayCard, foodView.weekCard, foodView.syncCard));
    paintFood();
    foodSync();
  }
  const foodShown = () => foodView && document.body.contains(foodView.dayCard);
  function paintFood() {
    if (!foodShown()) return;
    paintDay();
    paintWeek();
    paintSync();
  }
  // "2,500" for a single target, "2,850–3,100" for a range.
  const goalText = r => (r[0] === r[1] ? kc(r[0]) : `${kc(r[0])}–${kc(r[1])}`);
  function meter(label, value, range, unit) {
    const head = h("div", { class: "meter-head" }, h("span", { class: "tile-label" }, label),
      h("span", { class: "meter-val" }, h("b", null, kc(value) + unit), range ? ` of ${goalText(range)}${unit}` : ""));
    if (!range) return h("div", { class: "meter" }, head);
    const [lo, hi] = range, top = Math.max(hi * 1.15, value);
    const togo = lo === hi ? kc(lo - value) : `${kc(lo - value)}–${kc(hi - value)}`;
    const state = value < lo ? `${togo}${unit} to go` : value > hi ? `${kc(value - hi)}${unit} over your target` : lo === hi ? "On target" : "In your target range";
    return h("div", { class: "meter" }, head,
      h("div", { class: "meter-track", role: "img", "aria-label": `${label} ${kc(value)}${unit}, target ${goalText(range)}${unit}` },
        h("span", { class: "meter-band", style: `left:${(lo / top) * 100}%;width:${Math.max(0.8, ((hi - lo) / top) * 100)}%` }),
        h("span", { class: "meter-fill", style: `width:${Math.min(100, (value / top) * 100)}%` })),
      h("span", { class: "tile-detail" }, state));
  }
  const macro = x => `${kc(x.kcal)} kcal` + (x.protein ? ` · ${kc(x.protein)} g protein` : "");
  function buildDay() {
    const v = foodView, today = localToday();
    const nav = (step, label) => h("button", { type: "button", class: "nav-btn", "aria-label": label, disabled: step > 0 && foodDay >= today,
      onclick: () => { foodDay = addDays(foodDay, step); buildDay(); paintFood(); } }, step < 0 ? "‹" : "›");
    v.title = h("h2", null, foodDay === today ? "Today" : day(foodDay));
    v.sub = h("span", { class: "sub" });
    v.meters = h("div", { class: "meters" });
    v.note = h("p", { class: "small muted food-note", role: "status" });
    v.slots = {};
    const sections = SLOTS.map(([slot, name]) => {
      const total = h("span", { class: "slot-total" });
      const opts = h("div", { class: "opts" });
      const items = h("div", { class: "rows slot-items" });
      const form = otherForm(slot, name);
      v.slots[slot] = { total, opts, items, form };
      return h("section", { class: "slot", "aria-label": name },
        h("div", { class: "slot-head" }, h("h3", null, name), total), opts, items, form.el);
    });
    const edit = h("button", { type: "button", class: "linkbtn small", "aria-pressed": String(!!v.editing), onclick: () => {
      v.editing = !v.editing;
      v.dayCard.classList.toggle("editing", v.editing);
      edit.setAttribute("aria-pressed", String(v.editing));
      edit.textContent = v.editing ? "Done editing" : "Edit options";
    } }, v.editing ? "Done editing" : "Edit options");
    v.dayCard.classList.toggle("editing", !!v.editing);
    v.dayCard.replaceChildren(
      h("header", { class: "band" }, h("div", { class: "band-text" }, h("span", { class: "kicker" }, "Food"), v.title, v.sub),
        h("div", { class: "nav-pair" }, nav(-1, "Previous day"), nav(1, "Next day"))),
      v.meters, ...sections,
      h("div", { class: "row-gap food-foot" }, edit, v.note));
  }
  // "Other…" under each meal: log a one-off food, or keep it as an option for that meal. Misc shows it open.
  function otherForm(slot, slotName) {
    const misc = slot === "misc", drink = slot === "alcohol";
    const name = h("input", { type: "text", maxlength: "80", required: true, placeholder: misc ? "What did you eat?" : drink ? "Drink" : "Food",
      "aria-label": `${slotName}: ${drink ? "drink" : "food"} name`, autocomplete: "off" });
    const kcal = h("input", { type: "number", inputmode: "numeric", min: "0", max: "5000", step: "1", required: true,
      placeholder: drink ? "e.g. 140" : "kcal", "aria-label": `${slotName}: calories${drink ? " per drink" : ""}` });
    const protein = drink ? null : h("input", { type: "number", inputmode: "decimal", min: "0", max: "400", step: "0.5", placeholder: "Protein g", "aria-label": `${slotName}: protein in grams (optional)` });
    const count = drink ? h("input", { type: "number", inputmode: "numeric", min: "1", max: "30", step: "1", value: "1", required: true, "aria-label": `${slotName}: number of drinks` }) : null;
    const total = drink ? h("span", { class: "small muted", "aria-live": "polite" }) : null;
    const showTotal = () => {
      if (!total) return;
      const k = kcal.valueAsNumber, n = count.valueAsNumber;
      total.textContent = Number.isFinite(k) && Number.isFinite(n) && n > 1 ? `${n} × ${kc(k)} = ${kc(n * k)} kcal` : "";
    };
    const keep = h("input", { type: "checkbox", id: `keep-${slot}` });
    const err = h("span", { class: "err small", role: "alert" });
    const form = h("form", { class: "other", hidden: !misc },
      h("div", { class: "other-fields" + (drink ? " drink-fields" : "") }, name,
        drink ? h("label", { class: "count-field" }, h("span", { class: "small muted" }, "kcal per drink"), kcal) : kcal,
        drink ? h("label", { class: "count-field" }, h("span", { class: "small muted" }, "Number of drinks"), count) : protein),
      total,
      h("div", { class: "row-gap" },
        h("label", { class: "check small", for: `keep-${slot}` }, keep, misc ? " Keep as a misc option" : ` Add to ${slotName.toLowerCase()} options`),
        h("button", { type: "submit", class: "btn sm" }, "Add"), err));
    if (drink) { kcal.addEventListener("input", showTotal); count.addEventListener("input", showTotal); }
    form.addEventListener("submit", e => {
      e.preventDefault();
      const item = { name: name.value.trim(), kcal: kcal.valueAsNumber, protein: !protein || protein.value === "" ? 0 : protein.valueAsNumber };
      const n = drink ? count.valueAsNumber : 1;
      if (!item.name || !Number.isFinite(item.kcal) || item.kcal < 0 || !Number.isFinite(item.protein) || item.protein < 0) {
        err.textContent = drink ? "Give the drink a name and its calories." : "Give it a name and its calories.";
        return;
      }
      if (!Number.isInteger(n) || n < 1 || n > 30) { err.textContent = "Number of drinks: 1 to 30."; return; }
      err.textContent = "";
      if (keep.checked) item.id = saveOption(slot, item);
      for (let i = 0; i < n; i++) logItem(foodDay, slot, item);
      form.reset();
      showTotal();
      if (!misc) toggle(false);
    });
    const opener = misc ? null : h("button", { type: "button", class: "opt other-btn", "aria-expanded": "false", onclick: () => toggle(form.hidden) }, "Other…");
    function toggle(open) {
      form.hidden = !open;
      if (opener) opener.setAttribute("aria-expanded", String(open));
      if (open) name.focus();
    }
    return { el: form, opener };
  }
  function paintDay() {
    const v = foodView, xs = entriesOn(foodDay), t = (DATA.food && DATA.food.targets) || {};
    v.sub.textContent = xs.length ? `${xs.length} item${xs.length === 1 ? "" : "s"} logged` : "Nothing logged yet";
    v.meters.replaceChildren(meter("Calories", sum(xs, "kcal"), t.kcal, " kcal"), meter("Protein", sum(xs, "protein"), t.protein, " g"));
    for (const [slot, name] of SLOTS) {
      const s = v.slots[slot], mine = xs.filter(e => e.slot === slot), drink = slot === "alcohol";
      s.total.textContent = !mine.length ? "" : drink ? `${drinksText(mine.length)} · ${kc(sum(mine, "kcal"))} kcal`
        : macro({ kcal: sum(mine, "kcal"), protein: sum(mine, "protein") });
      const optText = m => (drink ? `${kc(m.kcal)} kcal each` : macro(m));
      fill(s.opts, mealOptions(slot).map(m => h("span", { class: "opt-wrap" },
        h("button", { type: "button", class: "opt", onclick: () => logItem(foodDay, slot, m), "aria-label": drink ? `Add one ${m.name}, ${optText(m)}` : `Add ${m.name} to ${name}, ${macro(m)}` },
          h("span", { class: "opt-plus", "aria-hidden": "true" }, "+"), h("span", { class: "opt-name" }, m.name), h("span", { class: "opt-macro" }, optText(m))),
        h("button", { type: "button", class: "opt-x", title: `Remove ${m.name} from ${name} options`, "aria-label": `Remove ${m.name} from ${name} options`,
          onclick: () => { removeOption(m); v.note.replaceChildren(`Removed ${m.name} from the ${name.toLowerCase()} options.`); } }, "×"))),
        s.form.opener);
      if (drink) { fill(s.items, drinkRows(mine)); continue; }
      fill(s.items, mine.map(e => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, e.name), h("div", { class: "small muted" }, [e.time, macro(e)].filter(Boolean).join(" · "))),
        h("button", { type: "button", class: "linkbtn small", "aria-label": `Remove ${e.name}`, onclick: () => {
          setEntry(e.id, true);
          v.note.replaceChildren(`Removed ${e.name}. `, h("button", { type: "button", class: "linkbtn", onclick: () => { setEntry(e.id, false); v.note.replaceChildren(); } }, "Undo"));
        } }, "Remove"))));
    }
  }
  // Logged drinks, one row per kind: "Beer (33 cl) × 3 · 420 kcal  [−] 3 [+]".
  function drinkRows(mine) {
    const v = foodView, groups = new Map();
    for (const e of mine) {
      const k = `${e.name}|${e.kcal}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    return [...groups.values()].map(es => {
      const last = es[es.length - 1], n = es.length;
      const times = [...new Set(es.map(e => e.time).filter(Boolean))].sort();
      const when = times.length > 1 ? `${times[0]}–${times[times.length - 1]}` : times[0];
      return h("div", { class: "row drink-row" },
        h("div", null, h("span", { class: "row-title" }, last.name),
          h("div", { class: "small muted" }, [`${drinksText(n)} · ${kc(sum(es, "kcal"))} kcal`, when].filter(Boolean).join(" · "))),
        h("div", { class: "stepper", role: "group", "aria-label": `${last.name}: ${drinksText(n)}` },
          h("button", { type: "button", class: "step", "aria-label": `One ${last.name} fewer`, onclick: () => {
            setEntry(last.id, true);
            v.note.replaceChildren(`Removed one ${last.name}. `, h("button", { type: "button", class: "linkbtn", onclick: () => { setEntry(last.id, false); v.note.replaceChildren(); } }, "Undo"));
          } }, "−"),
          h("span", { class: "step-n num", "aria-hidden": "true" }, String(n)),
          h("button", { type: "button", class: "step", "aria-label": `One more ${last.name}`,
            onclick: () => logItem(foodDay, "alcohol", { name: last.name, kcal: last.kcal, protein: last.protein, id: last.meal }) }, "+")));
    });
  }
  function paintWeek() {
    const v = foodView, today = localToday();
    const start = addDays(mondayOf(today), -7 * foodWeekOffset), end = addDays(start, 6);
    const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const rows = dates.map(d => { const xs = entriesOn(d); return { d, xs, kcal: sum(xs, "kcal"), protein: sum(xs, "protein") }; });
    const logged = rows.filter(r => r.xs.length);
    const avg = k => logged.length ? sum(logged, k) / logged.length : null;
    const t = (DATA.food && DATA.food.targets) || {};
    const top = Math.max(1, ...rows.map(r => r.kcal), t.kcal ? t.kcal[1] * 1.15 : 0);
    const nav = (step, label) => h("button", { type: "button", class: "nav-btn", "aria-label": label, disabled: step < 0 && foodWeekOffset === 0,
      onclick: () => { foodWeekOffset += step; paintWeek(); } }, step > 0 ? "‹" : "›");
    const eaten = {};
    for (const r of logged) for (const e of r.xs) {
      const k = e.name.toLowerCase();
      eaten[k] = eaten[k] || { name: e.name, n: 0, kcal: 0, protein: 0 };
      eaten[k].n++; eaten[k].kcal += +e.kcal || 0; eaten[k].protein += +e.protein || 0;
    }
    const items = Object.values(eaten).sort((a, b) => b.kcal - a.kcal);
    const avgK = avg("kcal");
    const drinks = logged.flatMap(r => r.xs.filter(e => e.slot === "alcohol"));
    const drinkDays = new Set(drinks.map(e => e.date)).size;
    fill(v.weekCard,
      band("Food this week", `${C.fmtDay(start)} – ${C.fmtDay(end)}`,
        avgK == null ? "Nothing logged this week" : `Average ${kc(avgK)} kcal a day over ${logged.length} logged day${logged.length === 1 ? "" : "s"}`,
        h("div", { class: "nav-pair" }, nav(1, "Earlier week"), nav(-1, "Later week"))),
      logged.length ? h("div", { class: "tiles" },
        tile("Average calories", `${kc(avgK)}`, t.kcal ? `kcal a day · target ${goalText(t.kcal)}` : "kcal a day"),
        tile("Average protein", `${kc(avg("protein"))} g`, t.protein ? `a day · target ${goalText(t.protein)} g` : "a day"),
        tile("Days logged", `${logged.length} of ${dates.filter(d => d <= today).length}`, "averages count only these days"),
        drinks.length ? tile("Alcohol", drinksText(drinks.length), `${kc(sum(drinks, "kcal"))} kcal · ${drinkDays} evening${drinkDays === 1 ? "" : "s"}`) : null) : null,
      h("div", { class: "fw" },
        h("span", null), h("span", { class: "wd-h" }, "Calories"), h("span", { class: "wd-h num" }, "kcal"), h("span", { class: "wd-h num" }, "Protein"),
        rows.map(r => [
          h("span", { class: "wd-day" + (r.d === today ? " hl" : "") }, WEEKDAYS[(C.parseDay(r.d).getDay() + 6) % 7]),
          h("div", { class: "fw-track", "aria-hidden": "true" },
            t.kcal ? h("span", { class: "meter-band", style: `left:${(t.kcal[0] / top) * 100}%;width:${Math.max(0.8, ((t.kcal[1] - t.kcal[0]) / top) * 100)}%` }) : null,
            r.kcal ? h("span", { class: "meter-fill", style: `width:${(r.kcal / top) * 100}%` }) : null),
          h("span", { class: "num" }, r.xs.length ? kc(r.kcal) : (r.d > today ? "" : "–")),
          h("span", { class: "num muted" }, r.xs.length ? `${kc(r.protein)} g` : "")])),
      t.kcal ? h("div", { class: "legend" }, h("span", null, h("i", { class: "box", style: "background:var(--accent);opacity:.25" }), `Target ${goalText(t.kcal)} kcal`)) : null,
      items.length ? [sect(drinks.length ? "What you ate and drank" : "What you ate"), h("div", { class: "rows" }, items.map(x => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, x.name), h("span", { class: "muted small" }, ` × ${x.n}`)),
        h("span", { class: "num small" }, macro(x)))))] : null);
  }
  function syncLine() {
    if (DATA.demo) return "Demo: what you log stays in this browser.";
    if (!sheetUrl()) return "";
    const ago = food.syncedAt ? ` · last synced ${new Date(food.syncedAt).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "";
    const n = pendingCount();
    return { syncing: "Syncing…", synced: "Up to date" + ago,
      pending: `${n} change${n === 1 ? "" : "s"} saved on this device, syncing shortly` + ago,
      offline: "Offline: saved on this device, it syncs when you're back online" + ago,
      error: food.error + (n ? ` ${n} change${n === 1 ? " is" : "s are"} saved on this device until then.` : ""), local: "" }[food.state] || "";
  }
  function paintSync() {
    if (!foodShown() || !foodView.status) return;
    foodView.status.textContent = syncLine();
    foodView.status.className = "sync-status small " + (food.state === "error" ? "err" : "muted");
    if (foodView.open) {
      foodView.open.hidden = !food.sheet;
      if (food.sheet) foodView.open.href = food.sheet;
    }
  }
  function buildSync() {
    const v = foodView;
    v.status = h("p", { class: "sync-status small muted", role: "status" });
    if (DATA.demo) {
      v.syncCard.replaceChildren(band("Sync", "Demo mode"), v.status);
      return;
    }
    if (!sheetUrl()) {
      const n = pendingCount();
      v.syncCard.replaceChildren(band("Sync", "Not syncing yet"), v.status,
        h("p", { class: "note" }, "What you log stays on this device until your food sheet is set up (README → Food log: a Google Sheet and the FOOD_SHEET_URL secret, about 5 minutes, once)."
          + (n ? ` The ${n} item${n === 1 ? "" : "s"} logged here so far upload on the first sync.` : "")));
      return;
    }
    v.open = h("a", { class: "small", target: "_blank", rel: "noopener", hidden: true }, "Open in Google Sheets");
    v.syncCard.replaceChildren(band("Sync", "Saved to your Google Sheet", "Every device you log from sees the same meals"), v.status,
      h("div", { class: "row-gap" }, h("button", { type: "button", class: "btn sm", onclick: () => foodSync() }, "Sync now"), v.open));
  }

  // ---------- Tournaments ----------
  function renderTournaments(panel) {
    const ts = DATA.tournaments || [];
    if (!ts.length) {
      panel.append(h("section", { class: "card" }, h("h2", null, "No tournaments found yet"),
        h("p", { class: "note" }, "A tournament is two or more games on consecutive days away from home (or three games, or two in one day). Games are activities of a team-sport type or with words like \"game\" or \"Burla\" in the name. Add missed ones under tournaments.manual in config.yml.")));
      return;
    }
    const maxReb = Math.max(1, ...ts.map(t => t.rebound_days || 0));
    const season = h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Season so far"), h("span", { class: "small muted" }, `${ts.length} tournament${ts.length > 1 ? "s" : ""}`)),
      h("div", { class: "tablewrap" }, h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Tournament"), h("th", { class: "num" }, "Games"), h("th", { class: "num" }, "Load"), h("th", { class: "num" }, "Fade"), h("th", { class: "num" }, "HRV drop"), h("th", null, "Rebound"))),
        h("tbody", null, ts.map(t => h("tr", { class: "clickable", onclick: () => { const el = document.getElementById("t-" + t.id); if (el) { el.open = true; el.scrollIntoView({ behavior: "smooth", block: "start" }); } } },
          h("td", null, h("strong", null, t.name), h("div", { class: "small muted" }, day(t.start) + (t.days > 1 ? " – " + day(t.end) : ""))),
          h("td", { class: "num" }, t.games.length), h("td", { class: "num" }, fmt(t.total_load)),
          h("td", { class: "num" }, t.fade_pct != null ? signed(t.fade_pct) + "%" : "–"),
          h("td", { class: "num" }, t.hrv_drop_pct != null ? signed(t.hrv_drop_pct) + "%" : "–"),
          h("td", { class: "num", style: "text-align:left" }, t.rebound_days != null
            ? [h("span", { class: "databar", style: `width:${Math.round((t.rebound_days / maxReb) * 60)}px` }), `${t.rebound_days} d`]
            : h("span", { class: "muted" }, { pending: "not yet", not_within_14d: "> 14 d", no_hrv: "no HRV" }[t.rebound_status]))))))),
      h("p", { class: "small muted" }, "Fade compares the last day with the first (heart rate as % of max). Rebound counts mornings until HRV is back within 5% of the week before."));
    panel.append(h("div", { class: "stack" }, season, ts.map((t, i) => tournamentDetail(t, i === 0))));
  }
  function tournamentDetail(t, open) {
    const chart = h("div", { class: "chart" });
    const det = h("details", { class: "t", id: "t-" + t.id, open },
      h("summary", null, h("div", null, h("h2", null, t.name), h("span", { class: "small muted" }, `${t.location || ""} · ${day(t.start)}${t.days > 1 ? " – " + day(t.end) : ""}`))),
      h("div", { class: "t-body" },
        h("div", { class: "tiles" },
          tile("Games", t.games.length, `${fmt(t.total_minutes)} min played`),
          tile("Total load", fmt(t.total_load), `${t.days} day${t.days > 1 ? "s" : ""}`),
          tile("Peak HR", t.peak_hr ? fmt(t.peak_hr) + " bpm" : "–", ""),
          tile("Intensity fade", t.fade_pct != null ? signed(t.fade_pct) + "%" : "–", t.fade_basis),
          tile("HRV low point", t.hrv_nadir ? fmt(t.hrv_nadir) + " ms" : "–", t.hrv_drop_pct != null ? `${signed(t.hrv_drop_pct)}% vs ${fmt(t.hrv_baseline)} ms before` : ""),
          tile("Rebound", t.rebound_days != null ? `${t.rebound_days} day${t.rebound_days > 1 ? "s" : ""}` : "–", reboundText(t))),
        h("h3", null, "HRV around the event"), chart,
        h("h3", null, "Day by day"),
        h("div", { class: "tablewrap" }, h("table", { class: "compact" },
          h("thead", null, h("tr", null, h("th", null, "Day"), h("th", { class: "num" }, "Games"), h("th", { class: "num" }, "Minutes"), h("th", { class: "num" }, "Load"), h("th", { class: "num" }, "HR % max"), h("th", { class: "num" }, "Peak HR"))),
          h("tbody", null, t.per_day.map(p => h("tr", null, h("td", null, `Day ${p.day}`, h("div", { class: "small muted" }, day(p.date))), h("td", { class: "num" }, p.games), h("td", { class: "num" }, fmt(p.minutes)),
            h("td", { class: "num" }, fmt(p.load)), h("td", { class: "num" }, fmt(p.avg_intensity_pct, 1)), h("td", { class: "num" }, fmt(p.peak_hr))))))),
        h("h3", null, "Per game"),
        h("div", { class: "tablewrap" }, h("table", { class: "compact" },
          h("thead", null, h("tr", null, h("th", null, "Game"), h("th", { class: "num" }, "Min"), h("th", { class: "num" }, "Avg HR"), h("th", { class: "num" }, "Peak HR"), h("th", { class: "num" }, "Load"), h("th", { class: "num" }, "Load/min"), h("th", { class: "num" }, "Anaerobic TE"))),
          h("tbody", null, t.games.map(g => h("tr", null, h("td", null, g.name || `Game ${g.n}`, h("div", { class: "small muted" }, `Day ${g.day} · ${new Date(g.start).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`)),
            h("td", { class: "num" }, fmt(g.duration_min)), h("td", { class: "num" }, fmt(g.avg_hr)), h("td", { class: "num" }, fmt(g.max_hr)), h("td", { class: "num" }, fmt(g.load)),
            h("td", { class: "num" }, fmt(g.load_per_min, 2)), h("td", { class: "num" }, fmt(g.anaerobic_te, 1)))))))));
    const draw = () => C.line(chart, {
      data: t.hrv_series, label: "HRV around " + t.name, height: 170, fmt: v => Math.round(v),
      series: [{ key: "hrv", label: "HRV", color: "var(--accent)", unit: "ms" }],
      refLines: t.hrv_baseline ? [{ y: t.hrv_baseline, label: "Pre-event " + fmt(t.hrv_baseline) }] : [],
      rugs: [{ label: "Event", test: r => r.phase === "during" }],
    });
    if (open) requestAnimationFrame(draw);
    det.addEventListener("toggle", () => { if (det.open) draw(); });
    return det;
  }
  function tile(label, value, detail) {
    return h("div", { class: "tile" }, h("span", { class: "tile-label" }, label), h("span", { class: "tile-value" }, String(value)), detail ? h("span", { class: "tile-detail" }, detail) : null);
  }

  // ---------- Strength ----------
  function targetText(n) {
    const w = n.weight ? `${n.weight % 1 ? n.weight : n.weight.toFixed(0)} kg` : "BW";
    const reps = n.reps.every(r => r === n.reps[0]) ? `${n.reps.length}×${n.reps[0]}` : n.reps.join("/");
    return `${w} · ${reps}`;
  }
  function lastText(sets) {
    return sets.map(s => (s.w ? `${s.w}×${s.r}` : `BW×${s.r}`)).join(", ");
  }
  function garminLine(t) {
    const st = t.garmin_status || "not uploaded";
    if (st === "uploaded") return t.scheduled_for ? `On your watch, scheduled ${day(t.scheduled_for)}` : "On your watch (Garmin workouts)";
    return "Garmin: " + st;
  }
  const ACTION = { add_weight: ["green", "Add weight"], add_reps: ["plain accent", "Add reps"], hold: ["amber", "Hold"], deload: ["red", "Deload"], add_load: ["green", "Add load"], pain: ["red", "Back off: pain"], return: ["amber", "Back after a break"] };
  function renderStrength(panel) {
    const ov = DATA.overload;
    if (!ov.templates || !ov.templates.length) {
      panel.append(h("section", { class: "card" }, h("h2", null, "No gym sessions yet"),
        h("p", { class: "note" }, "The builder reads your Google Keep note titled \"gym logs\". Start each session with a date line (\"29/09 Lower A\") and one line per lift (\"Squat 3x5 100kg\", \"Bench 80: 8,8,7\")."),
        ov.unparsed && ov.unparsed.length ? unparsedCard(ov) : null));
      return;
    }
    const cards = ov.templates.map(t => h("section", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null, h("h2", null, t.name), h("span", { class: "small muted" }, `Last done ${day(t.last_date)} · ${t.times_done} time${t.times_done > 1 ? "s" : ""}`)),
        t.up_next ? chip("plain accent", "Up next") : null),
      h("div", { class: "lifts" }, t.exercises.map(e => {
        const [cls, label] = ACTION[e.next.action] || ["plain", e.next.action];
        return h("div", { class: "lift" },
          h("div", null, h("div", { class: "lift-name" }, e.name), h("div", { class: "small muted" }, `Range ${e.rep_range[0]}–${e.rep_range[1]}`)),
          h("div", { class: "lift-last small" }, h("div", { class: "muted" }, "Last " + C.fmtDay(e.last.date)), h("div", { class: "num" }, lastText(e.last.sets))),
          h("div", null, h("div", { class: "lift-target num" }, targetText(e.next)), chip(cls, label), h("div", { class: "lift-note" }, e.next.note)));
      })),
      h("p", { class: "small muted" }, garminLine(t))));
    const multiples = h("div", { class: "multiples" }, (ov.lifts || []).filter(l => l.history.length >= 2).map(l => {
      const useE1 = l.history.some(x => x.best_e1rm);
      const vals = l.history.map(x => (useE1 ? x.best_e1rm : x.total_reps));
      const cell = h("div", { class: "spark-cell" });
      C.spark(cell, vals, { width: 170, height: 34 });
      const last = vals[vals.length - 1], first = vals[0];
      return h("div", { class: "mult" }, h("span", { class: "mult-name" }, l.name),
        h("span", { class: "mult-val num" }, useE1 ? `${fmt(last)} kg` : `${last} reps`),
        h("span", { class: "small muted" }, (useE1 ? "Est. 1RM " : "Total reps ") + `${signed(last - first, useE1 ? 1 : 0)} over ${l.history.length} sessions`), cell);
    }));
    panel.append(h("div", { class: "stack" },
      h("p", { class: "note" }, "Double progression: keep the weight until every set reaches the top of the rep range, then add weight and drop to the bottom. Targets are uploaded to Garmin as strength workouts, so your watch shows the weight and reps for each set."),
      h("div", { class: "grid2" }, cards),
      ov.stalled && ov.stalled.length ? h("section", { class: "card" }, h("h3", null, "Not moving lately"),
        h("p", { class: "note" }, ov.stalled.join(", ") + ": the last session didn't beat any of the three before it. Check sleep and load around those days, or change the rep range in config.yml.")) : null,
      h("section", { class: "card" }, h("h2", null, "Progress by lift"), multiples),
      ov.unparsed && ov.unparsed.length ? unparsedCard(ov) : null));
  }
  function unparsedCard(ov) {
    return h("section", { class: "card" }, h("h3", null, "Lines the parser couldn't read"),
      h("p", { class: "note" }, "These were skipped. Rewrite them like \"Squat 3x5 100kg\" if they were lifts."),
      h("div", { class: "rows" }, ov.unparsed.map(u => h("div", { class: "row" }, h("span", null, u.lines.join(" · ")), h("span", { class: "small muted" }, C.fmtDay(u.date))))));
  }

  // ---------- Load & injury ----------
  function renderLoad(panel) {
    const inj = DATA.injury, c = inj.current, th = inj.thresholds;
    const loadChart = h("div", { class: "chart" }), acwrChart = h("div", { class: "chart" });
    panel.append(h("div", { class: "stack" },
      h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, "Risk this week"), chip(c.risk, c.risk + " risk")),
        h("div", { class: "tiles" },
          tile("Load ratio (7d ÷ 28d)", fmt(c.acwr, 2), `caution ≥ ${th.acwr_caution}, high ≥ ${th.acwr_high}`),
          tile("Last 7 days load", fmt(c.acute), `4-week weekly avg ${fmt(c.chronic)}`),
          tile("Rest days", `${c.rest_days_7} / 7`, `${c.rest_days_14} in the last 14`),
          tile("Back-to-back hard days", c.back_to_back, `hard = load ≥ ${th.high_day_load}`),
          tile("Monotony", fmt(c.monotony, 1), "above 2 means every day looks the same"),
          tile("Alcohol evenings", `${c.alcohol_7 || 0} / 7`, "Garmin lifestyle log + recovery tags")),
        c.flags.length ? h("div", { class: "rows" }, c.flags.map(f => h("div", { class: "row" }, h("span", null, f.text), chip(f.level, f.level)))) : h("p", { class: "note" }, "No warning patterns right now.")),
      painCard(inj.pain || []),
      bodyPartsCard(inj),
      sorenessCard(inj),
      h("section", { class: "card" }, h("h2", null, "Daily training load"),
        h("div", { class: "legend" }, h("span", null, h("i", { class: "box", style: "background:var(--accent);opacity:1" }), "Normal day"), h("span", null, h("i", { class: "box", style: "background:var(--div-bad);opacity:1" }), `High-intensity day (≥ ${th.high_day_load})`)),
        loadChart),
      h("section", { class: "card" }, h("h2", null, "Load ratio"), h("p", { class: "note" }, "Last 7 days of load divided by your 4-week weekly average. Sharp climbs above 1.3 are when strains tend to happen."), acwrChart),
      h("section", { class: "card" }, h("h2", null, "Weekly scan"), h("div", { class: "tablewrap" }, h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Week ending"), h("th", { class: "num" }, "Load"), h("th", { class: "num" }, "Ratio"), h("th", { class: "num" }, "Rest days"), h("th", { class: "num" }, "Back-to-back"), h("th", null, "Risk"))),
        h("tbody", null, inj.weeks.slice().reverse().map(w => h("tr", null, h("td", null, day(w.week_ending)), h("td", { class: "num" }, fmt(w.load)), h("td", { class: "num" }, fmt(w.acwr, 2)),
          h("td", { class: "num" }, w.rest_days), h("td", { class: "num" }, w.back_to_back), h("td", null, chip(w.risk, w.risk)))))))),
      pastInjuries(inj)));
    requestAnimationFrame(() => {
      C.columns(loadChart, {
        data: inj.daily_load, key: "load", label: "Daily load", unitLabel: "training load", height: 190,
        classify: r => (r.load >= th.high_day_load ? "high" : ""),
        refLines: [{ y: th.high_day_load, label: "High-intensity", cls: "bad" }],
      });
      const acwr = inj.acwr_series.filter(r => r.acwr != null);
      C.line(acwrChart, {
        data: acwr, label: "Load ratio", height: 180, fmt: v => v.toFixed(1), yMin: 0,
        series: [{ key: "acwr", label: "Load ratio", color: "var(--accent)" }],
        refLines: [{ y: th.acwr_caution, label: "Caution " + th.acwr_caution, cls: "warn" }, { y: th.acwr_high, label: "High " + th.acwr_high, cls: "bad" }],
      });
    });
  }
  function painCard(pain) {
    if (!pain.length) return null;
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Pain from your gym log")),
      h("div", { class: "rows" }, pain.map(p => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, p.label), h("span", { class: "muted small" }, " · " + day(p.date) + (p.exercise ? " · " + p.exercise : ""))),
        p.active ? chip("red", "Until " + day(p.until)) : chip("plain", "Past"),
        h("p", { class: "row-sub" }, "\u201c" + p.text + "\u201d" + (p.returning
          ? ` It came on your first ${p.body_part} session in ${p.returning.gap} days (last ${C.fmtDay(p.returning.last)}).` : "")
          + (p.active && p.affects.length
          ? ` Lifts that load the ${p.body_part} are backed off 10% until ${day(p.until)}; see Strength.` : ""))))),
      h("p", { class: "small muted" }, "A pain line in the gym log raises the risk for two weeks. If it doesn't settle, get it looked at."));
  }
  // A heat cell: one sequential hue, light (few) to dark (many); the number is always printed.
  function heatCell(value, max, hue, tipRows, aria, zero = "·") {
    const t = value ? Math.min(1, value / max) : 0;
    const pct = Math.round(14 + 71 * t);
    const style = value ? `background:color-mix(in oklab, var(${hue}) ${pct}%, var(--surface))` : null;
    const deep = hue === "--accent" && pct >= 65;   // white reads better than ink on the darkest blues (APCA)
    const show = e => {
      const r = e.currentTarget.getBoundingClientRect();
      C.showTip(e.clientX != null ? e : { clientX: r.right, clientY: r.bottom }, tipRows);
    };
    return h("td", null, h("span", { class: "hc" + (value ? "" : " zero") + (deep ? " deep" : ""), style, tabindex: "0", role: "img", "aria-label": aria,
      onpointermove: show, onfocus: show, onpointerleave: C.hideTip, onblur: C.hideTip }, value == null ? "" : value ? String(value) : zero));
  }
  function rampLegend(hue, lo, hi) {
    return h("span", { class: "ramp-legend small muted" }, lo,
      h("span", { class: "ramp", "aria-hidden": "true" }, [0.15, 0.4, 0.65, 0.9].map(t =>
        h("i", { style: `background:color-mix(in oklab, var(${hue}) ${Math.round(14 + 71 * t)}%, var(--surface))` }))), hi);
  }
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  function bodyPartsCard(inj) {
    const bp = inj.body_parts;
    if (!bp || !bp.rows.length) return null;
    const max = Math.max(6, ...bp.rows.flatMap(r => r.sets));
    const head = h("tr", null, h("th", { class: "row-h" }, "Body part"),
      bp.week_ends.map((w, i) => h("th", { scope: "col" }, i === bp.week_ends.length - 1 ? "This week" : C.fmtDay(w))),
      h("th", { class: "num", scope: "col" }, "vs 4-wk avg"));
    const rows = bp.rows.map(r => h("tr", null, h("th", { class: "row-h part", scope: "row" }, cap(r.part)),
      r.sets.map((n, i) => heatCell(n, max, "--accent",
        [{ head: true, label: `${cap(r.part)} · 7 days to ${C.fmtDay(bp.week_ends[i])}` }, { value: String(n), label: n === 1 ? "hard set" : "hard sets" }],
        `${r.part}, 7 days to ${C.fmtDay(bp.week_ends[i])}: ${n} hard sets`)),
      h("td", { class: "num" }, r.acute ? `${fmt(r.ratio, 1)}×` : "–")));
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Gym sets per body part"), rampLegend("--accent", "fewer", "more")),
      h("p", { class: "note" }, "Hard sets in each 7-day block, from your gym log: sets at 70% or more of that day's top weight for the lift, so warm-ups don't count. A body part well above its 4-week average is flagged in the risk list. Garmin's load misses most of this."),
      heatWrap(h("table", { class: "heat" }, h("thead", null, head), h("tbody", null, rows))),
      restedNote(inj));
  }
  function sorenessCard(inj) {
    const so = inj.soreness;
    if (!inj.soreness_logged || !so || !so.rows.length) {
      return h("section", { class: "card" }, h("h2", null, "Soreness"),
        h("p", { class: "note" }, "Add a Google Keep note titled \u201crecovery tags\u201d and jot one line each morning: ",
          h("code", null, "24/10 shoulder 2/5, legs sore"), ". Scores are out of 5 (or 10). 3/5 is flagged; 4/5 and up is treated as pain and backs off the lifts for that body part. ",
          h("code", null, "shoulder ok"), " records a good day. Alcohol and travel go on the same lines."));
    }
    const head = h("tr", null, h("th", { class: "row-h" }, "Body part"),
      so.dates.map(x => h("th", { scope: "col", title: day(x) }, C.parseDay(x).toLocaleDateString(undefined, { day: "numeric" }))));
    const rows = so.rows.map(r => h("tr", null, h("th", { class: "row-h part", scope: "row" }, cap(r.part)),
      r.scores.map((v, i) => heatCell(v, 5, "--seq2",
        [{ head: true, label: `${cap(r.part)} · ${day(so.dates[i])}` }, { value: v == null ? "–" : `${v}/5`, label: v == null ? "nothing logged" : "soreness" }],
        `${r.part}, ${day(so.dates[i])}: ${v == null ? "nothing logged" : v + " out of 5"}`, "0"))));
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, "Soreness, last 14 days"), rampLegend("--seq2", "1", "5")),
      h("p", { class: "note" }, "From your recovery tags note and sore lines in the gym log. 0 means you wrote it felt fine."),
      heatWrap(h("table", { class: "heat" }, h("thead", null, head), h("tbody", null, rows))));
  }
  // Newest data is on the right; on a narrow screen start scrolled there.
  function heatWrap(table) {
    const wrap = h("div", { class: "tablewrap" }, table);
    requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
    return wrap;
  }
  function pastInjuries(inj) {
    if (!inj.history || !inj.history.length) {
      return h("section", { class: "card" }, h("h2", null, "Past injuries"),
        h("p", { class: "note" }, "Write pain into your gym log (\u201cLeft shoulder pain, stopped\u201d) and it lands here, or add older injuries like your glute strain under injury.history in config.yml. The dashboard then shows what your load looked like the day before each one, and warns when today matches."));
    }
    return h("section", { class: "card" }, h("h2", null, "Before past injuries"),
      h("div", { class: "rows" }, inj.history.map(x => h("div", { class: "row" },
        h("div", null, h("span", { class: "row-title" }, x.label), h("span", { class: "muted small" }, " · " + day(x.date) + (x.source === "gym log" ? " · from gym log" : ""))),
        chip(x.scan.risk, x.scan.risk + " risk"),
        h("p", { class: "row-sub" }, x.scan.flags.length ? "The day before: " + x.scan.flags.map(f => f.text.toLowerCase()).join("; ") + "." : "No warning pattern the day before.")))));
  }

  boot();
})();
