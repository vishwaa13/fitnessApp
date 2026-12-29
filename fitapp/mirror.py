"""Copy each refresh into the app's Postgres database (optional).

The dashboard is moving to an app with its own backend. Until the app matches
it, this refresh stays the only thing that signs in to Garmin (Garmin replaces
the login's refresh token on every use, so two users of it log each other out)
and the only thing that writes to Garmin and the calendar. With APP_DATABASE_URL
set, it also copies what it read and published to the database, and the app
reads that. Without it nothing here runs.

The copy never holds up or fails a refresh, and it leaves out the Garmin login.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

log = logging.getLogger(__name__)

SNAPSHOTS_KEPT = 200
# What the refresh remembers between runs. Never garmin_tokens: see above.
MEMORY = ("event_info", "swaps", "workouts", "descriptions")

# Its own schema, not "public": Supabase serves "public" through a web API. Row level
# security with no policies also shuts out every role but the owner.
SCHEMA = """
create schema if not exists app;
create table if not exists app.daily (
  date date primary key, doc jsonb not null, updated_at timestamptz not null default now());
create table if not exists app.activities (
  id text primary key, date date not null, doc jsonb not null, updated_at timestamptz not null default now());
create index if not exists activities_date on app.activities (date);
create table if not exists app.food_entries (
  id text primary key, date date, doc jsonb not null, updated_at timestamptz not null default now());
create table if not exists app.food_options (
  id text primary key, doc jsonb not null, updated_at timestamptz not null default now());
create table if not exists app.notes (
  name text primary key, body text not null, updated_at timestamptz not null default now());
create table if not exists app.memory (
  key text primary key, doc jsonb not null, updated_at timestamptz not null default now());
create table if not exists app.snapshots (
  id bigint generated always as identity primary key, generated_at timestamptz not null, doc json not null);
-- json, not jsonb: jsonb reorders keys, and the screens list things in the order they were written.
do $$ begin
  if (select data_type from information_schema.columns
      where table_schema = 'app' and table_name = 'snapshots' and column_name = 'doc') = 'jsonb' then
    alter table app.snapshots alter column doc type json using doc::json;
  end if;
end $$;
alter table app.daily enable row level security;
alter table app.activities enable row level security;
alter table app.food_entries enable row level security;
alter table app.food_options enable row level security;
alter table app.notes enable row level security;
alter table app.memory enable row level security;
alter table app.snapshots enable row level security;
"""


def _upsert(cur, table: str, key: str, columns: tuple[str, ...], rows: list[tuple]) -> None:
    """Insert or update; a row that hasn't changed keeps its updated_at."""
    if not rows:
        return
    names = (key, *columns)
    cur.executemany(
        f"insert into app.{table} ({', '.join(names)}) values ({', '.join(['%s'] * len(names))}) "
        f"on conflict ({key}) do update set {', '.join(f'{c} = excluded.{c}' for c in columns)}, updated_at = now() "
        f"where ({', '.join(f'{table}.{c}' for c in columns)}) is distinct from "
        f"({', '.join(f'excluded.{c}' for c in columns)})", rows)


def write(conn, data: dict, state: dict, food_log: dict, notes: dict[str, str | None]) -> dict[str, int]:
    """Copy one refresh in a single transaction: all of it lands, or none."""
    from psycopg.types.json import Json, Jsonb

    daily = [(k, Jsonb(v)) for k, v in (state.get("daily") or {}).items()]
    activities = [(str(k), v["date"], Jsonb(v)) for k, v in (state.get("activities") or {}).items()]
    entries = [(k, (v.get("date") or None), Jsonb(v)) for k, v in (food_log.get("entries") or {}).items()]
    options = [(k, Jsonb(v)) for k, v in (food_log.get("meals") or {}).items()]
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(SCHEMA)
        _upsert(cur, "daily", "date", ("doc",), daily)
        _upsert(cur, "activities", "id", ("date", "doc"), activities)
        _upsert(cur, "food_entries", "id", ("date", "doc"), entries)
        _upsert(cur, "food_options", "id", ("doc",), options)
        _upsert(cur, "notes", "name", ("body",), [(k, v) for k, v in notes.items() if v])
        _upsert(cur, "memory", "key", ("doc",), [(k, Jsonb(state[k])) for k in MEMORY if k in state])
        cur.execute("insert into app.snapshots (generated_at, doc) values (%s, %s)",
                    (datetime.fromisoformat(data["generated_at"]), Json(data)))
        cur.execute("delete from app.snapshots where id not in (select id from app.snapshots order by id desc limit %s)",
                    (SNAPSHOTS_KEPT,))
    return {"days": len(daily), "activities": len(activities), "food entries": len(entries)}


def latest(conn) -> dict[str, Any] | None:
    """The newest published data, exactly as the dashboard got it."""
    row = conn.execute("select doc from app.snapshots order by id desc limit 1").fetchone()
    return row[0] if row else None


def copy(url: str, data: dict, state: dict, food_log: dict, notes: dict[str, str | None]) -> str:
    """Connect and write; returns "ok" or the kind of error (the log is public, so never the message)."""
    try:
        import psycopg

        # prepare_threshold=None: Supabase's connection pooler doesn't keep prepared statements.
        host = psycopg.conninfo.conninfo_to_dict(url).get("host")
        # Insist on encryption: psycopg would otherwise quietly fall back to a plain connection.
        secure = {} if host in ("localhost", "127.0.0.1") else {"sslmode": "require"}
        with psycopg.connect(url, connect_timeout=10, prepare_threshold=None, **secure,
                             options="-c statement_timeout=30000") as conn:
            counts = write(conn, data, state, food_log, notes)
    except Exception as exc:  # noqa: BLE001 - the dashboard must publish whatever happens here
        log.error("App database: copy failed (%s)", type(exc).__name__)
        return f"error: {type(exc).__name__}"
    log.info("App database: ok, %s", ", ".join(f"{n} {what}" for what, n in counts.items()))
    return "ok"
