"""The app's own refresh, run by Vercel (api/refresh.py) with its state in Postgres.

APP_REFRESH says how far it goes:
  off    (default) nothing runs.
  watch  reads everything and compares its result with the dashboard's newest one. It changes
         nothing on Garmin or in the calendar. The app keeps showing the dashboard's data,
         except after "Refresh now": then it shows that result until something newer comes.
  on     the app does the whole job, and the dashboard's refresh steps back to reading
         (mirror.app_is_writer) unless the app goes quiet.

It needs its own Garmin login: Garmin replaces the refresh token on each use, so sharing the
dashboard's would log both out.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime
from typing import Any

from . import mirror, pipeline
from .crypto import decrypt_json, encrypt_json

log = logging.getLogger(__name__)

MODES = ("off", "watch", "on")
TRIALS_KEPT = 400
# Kept in the app's own state; everything the two refreshes share is in mirror.MEMORY.
OWN_STATE = ("daily", "daily_fetched", "activities", "lifestyle_sample")


def mode() -> str:
    m = os.getenv("APP_REFRESH", "").strip().lower()
    return m if m in MODES else "off"


def _claim(conn, at_least_apart: str) -> bool:
    """One refresh at a time, and not sooner than ``at_least_apart`` after the last one started.
    A crashed run frees itself after six minutes (Vercel stops a function after five)."""
    conn.execute("insert into app.jobs (name) values ('refresh') on conflict do nothing")
    return conn.execute(
        "update app.jobs set started_at = now(), running_until = now() + interval '6 minutes' where name = 'refresh' "
        "and coalesce(running_until, '-infinity') < now() "
        "and coalesce(started_at, '-infinity') < now() - %s::interval returning name", (at_least_apart,)).fetchone() is not None


def _load_state(conn, tokens: str) -> dict[str, Any]:
    state = dict(conn.execute("select key, doc from app.memory where key = any(%s)",
                              ([f"app:{k}" for k in (*OWN_STATE, "login")],)).fetchall())
    state = {k.removeprefix("app:"): v for k, v in state.items()}
    if "daily" not in state:      # the first run starts from what the dashboard already read
        state["daily"] = {str(k): v for k, v in conn.execute("select date, doc from app.daily").fetchall()}
        state["activities"] = dict(conn.execute("select id, doc from app.activities").fetchall())
        # Those days count as read; the last three are read again anyway.
        state["daily_fetched"] = {k: datetime.now().astimezone().isoformat() for k in state["daily"]}
    login = state.pop("login", None)
    if login:
        try:
            state["garmin_tokens"] = decrypt_json(login, tokens)
        except Exception:  # noqa: BLE001 - GARMIN_TOKENS was replaced: start from the new one
            log.info("Garmin login: starting from the new GARMIN_TOKENS")
    state.update(mirror.memory(conn))
    return state


def _save_state(conn, state: dict, tokens: str) -> None:
    from psycopg.types.json import Jsonb

    own = {f"app:{k}": Jsonb(state.get(k)) for k in OWN_STATE}
    if tokens and state.get("garmin_tokens"):
        # Sealed with GARMIN_TOKENS itself: long and random, and a new one there retires the old login here.
        own["app:login"] = Jsonb(encrypt_json(state["garmin_tokens"], tokens, iterations=1000))
    with conn.cursor() as cur:
        mirror._upsert(cur, "memory", "key", ("doc",), list(own.items()))


def _fields(a: Any, b: Any, path: str = "") -> set[str]:
    """Names of the fields that differ, never their values: this ends up in a log."""
    if isinstance(a, dict) and isinstance(b, dict) and a.keys() == b.keys() and not any(k[:1].isdigit() for k in a):
        return set().union(*(_fields(a[k], b[k], k) for k in a)) if a else set()
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        return set().union(*(_fields(x, y, path) for x, y in zip(a, b))) if a else set()
    return set() if a == b else {path or "different entries"}


def compare(ours: dict, theirs: dict) -> list[str]:
    """Which parts of the screens differ, leaving out what may rightly change between two
    refreshes a while apart: today, and whether something was uploaded or applied."""
    today = min(ours["today_date"], theirs["today_date"])

    def lifts(x):
        return [{k: v for k, v in t.items() if k not in ("garmin_status", "garmin_workout_id", "scheduled_for")}
                for t in x["overload"]["templates"]]

    parts = {
        "past days": lambda x: [d for d in x["calendar"]["days"] if d["date"] < today],
        "past weeks": lambda x: [w for w in x["calendar"]["weeks"] if w["end"] < today],
        "alcohol": lambda x: {k: v for k, v in x["alcohol"]["evenings"].items() if k < today},
        "tournaments": lambda x: x["tournaments"],
        "events": lambda x: [e.get("title") for e in x["events"]],
        "gym plan": lifts,
        "last time": lambda x: x["overload"]["last_time"],
        "food settings": lambda x: x["food"],
        "sources": lambda x: sorted(k for k, v in x["sources"].items() if v == "ok"),
    }
    out = []
    for name, part in parts.items():
        try:
            a, b = part(ours), part(theirs)
            if a != b:
                out.append(f"{name} ({', '.join(sorted(_fields(a, b)))})")
        except (KeyError, TypeError):
            out.append(f"{name} (missing)")
    # On different days everything shifts by one: only the same day is a fair comparison.
    return out if ours["today_date"] == theirs["today_date"] else []


def run(cfg: dict, url: str, how: str, *, asked: bool = False, now: datetime | None = None) -> dict[str, Any]:
    """One refresh. ``asked``: you tapped Refresh now, so don't wait for the hour."""
    if how not in ("watch", "on"):
        return {"status": "off"}
    from psycopg.types.json import Json

    with mirror.connect(url, autocommit=True) as conn:
        conn.execute(mirror.SCHEMA)
        if not _claim(conn, "30 seconds" if asked else "40 minutes"):
            return {"status": "skipped"}
        result = "error"
        try:
            tokens = os.getenv("GARMIN_TOKENS", "").strip()
            theirs = conn.execute("select doc from app.memory where key = 'dashboard_login'").fetchone()
            if tokens and theirs and theirs[0] == mirror.login_id(tokens):
                result = "error: same Garmin login"
                log.error("GARMIN_TOKENS is the login the dashboard uses. Make a second one for the app: "
                          "sharing it would log both out.")
                return {"status": "error", "why": "The app needs its own Garmin login; this one belongs to the dashboard."}
            state = _load_state(conn, tokens)
            try:
                done = pipeline.refresh(cfg, state, now=now, dry_run=how == "watch")
            finally:
                # Whatever else went wrong: a renewed Garmin login must not be lost.
                _save_state(conn, state, tokens)
            differs: list[str] = []
            if how == "on":
                mirror.write(conn, done.data, state, done.food_log, {"gym logs": done.gym_text}, who="app")
            else:
                if conn.execute("select 1 from app.memory where key = 'writer' and doc->>'who' = 'app'").fetchone():
                    mirror.set_writer(conn, "dashboard")      # switched back from on: hand the writing back now
                newest = mirror.latest(conn, by_dashboard=True)
                differs = compare(done.data, newest) if newest else []
                conn.execute("insert into app.trials (generated_at, differs, doc) values (%s, %s, %s)",
                             (datetime.fromisoformat(done.data["generated_at"]), differs, Json(done.data)))
                conn.execute("delete from app.trials where id not in (select id from app.trials order by id desc limit %s)", (TRIALS_KEPT,))
                if asked:
                    if done.data["sources"].get("garmin") != "ok":
                        result = "error: Garmin"
                        log.error("App refresh (watch): Garmin didn't answer; what the app shows stays")
                        return {"status": "error", "why": "Garmin didn't answer just now. Your last data is still here."}
                    mirror.show(conn, {**done.data, "refreshed_by": "app"})
            result = "ok" if not differs else "differs: " + ", ".join(differs)
            log.info("App refresh (%s): %s; %s; %d Garmin calls", how, result,
                     ", ".join(f"{k}={v}" for k, v in done.data["sources"].items()), done.garmin.total_calls if done.garmin else 0)
            return {"status": "ok", "differs": differs}
        finally:
            conn.execute("update app.jobs set running_until = null, finished_at = now(), result = %s where name = 'refresh'", (result,))
