"""The copy into the app's database, against a real Postgres (TEST_DATABASE_URL)."""

import copy
import json
import os

import pytest

from fitapp import demo, mirror, pipeline
from fitapp.config import load_config
from tests.test_pipeline import NOW, fakes  # noqa: F401 - fixture

URL = os.getenv("TEST_DATABASE_URL", "")
needs_db = pytest.mark.skipif(not URL, reason="TEST_DATABASE_URL is not set")

STATE = {"daily": {"2026-10-01": {"date": "2026-10-01", "hrv": 62}},
         "activities": {"7": {"id": 7, "date": "2026-09-30", "load": 160}},
         "swaps": {"2026-10-01": []}, "garmin_tokens": "SECRET-LOGIN"}
FOOD = {"entries": {"a": {"id": "a", "date": "2026-10-01", "name": "Kakaomælk", "kcal": 140, "deleted": False}},
        "meals": {"m": {"id": "m", "name": "Banana"}}}


@pytest.fixture
def conn():
    import psycopg
    with psycopg.connect(URL, autocommit=True) as c:
        c.execute("drop schema if exists app cascade")
        yield c


@needs_db
def test_the_app_reads_back_exactly_what_the_dashboard_published(conn):
    data = demo.build(load_config(), NOW)
    assert mirror.copy(URL, data, STATE, FOOD, {"gym logs": "1/10\nSquat 100 X 5", "none": None}) == "ok"
    assert json.dumps(mirror.latest(conn)) == json.dumps(data)       # the order too: screens list things in it
    assert conn.execute("select doc from app.food_entries").fetchone()[0] == FOOD["entries"]["a"]
    assert conn.execute("select name, body from app.notes").fetchall() == [("gym logs", "1/10\nSquat 100 X 5")]


@needs_db
def test_a_second_refresh_updates_in_place_and_keeps_older_days(conn):
    data = demo.build(load_config(), NOW)
    mirror.copy(URL, data, STATE, FOOD, {})
    first = conn.execute("select updated_at from app.activities").fetchone()[0]
    later = copy.deepcopy(STATE)
    later["daily"] = {"2026-10-02": {"date": "2026-10-02", "hrv": 70}}      # the older day left the cache
    mirror.copy(URL, data, later, FOOD, {})
    assert conn.execute("select count(*) from app.daily").fetchone()[0] == 2
    assert conn.execute("select updated_at from app.activities").fetchone()[0] == first     # unchanged row untouched
    assert conn.execute("select count(*) from app.snapshots").fetchone()[0] == 2


@needs_db
def test_the_garmin_login_is_never_copied_and_other_roles_are_shut_out(conn):
    mirror.copy(URL, demo.build(load_config(), NOW), STATE, FOOD, {})
    dump = str(conn.execute("select key, doc from app.memory").fetchall()) + str(mirror.latest(conn))
    assert "SECRET-LOGIN" not in dump and "garmin_tokens" not in dump
    tables = conn.execute("select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace "
                          "where n.nspname = 'app' and relkind = 'r'").fetchall()
    assert len(tables) == 9 and all(rls for _, rls in tables)


@needs_db
def test_a_database_from_the_first_version_is_converted_and_keeps_its_snapshots(conn):
    conn.execute(mirror.SCHEMA)
    conn.execute("alter table app.snapshots alter column doc type jsonb using doc::jsonb")
    conn.execute("insert into app.snapshots (generated_at, doc) values (now(), '{\"old\": 1}')")
    data = {"generated_at": NOW.isoformat(), "z": 1, "a": 2}
    assert mirror.copy(URL, data, STATE, FOOD, {}) == "ok"
    assert list(mirror.latest(conn)) == ["generated_at", "z", "a"]
    assert conn.execute("select doc from app.snapshots order by id limit 1").fetchone()[0] == {"old": 1}


@needs_db
def test_a_failed_copy_leaves_nothing_half_written(conn):
    bad = {**STATE, "activities": {"7": {"id": 7, "date": "not a date"}}}
    assert mirror.copy(URL, demo.build(load_config(), NOW), bad, FOOD, {}).startswith("error")
    assert conn.execute("select to_regclass('app.daily')").fetchone()[0] is None


def test_an_unreachable_database_never_stops_the_dashboard(tmp_path, fakes, monkeypatch, caplog):  # noqa: F811
    monkeypatch.setenv("APP_DATABASE_URL", "postgresql://me:s3cret@127.0.0.1:1/none")
    with caplog.at_level("INFO"):
        pipeline.run(load_config(), tmp_path / "site", tmp_path / "c.json", now=NOW)
    assert (tmp_path / "site" / "data.enc.json").exists() and (tmp_path / "c.json").exists()
    assert "App database: copy failed" in caplog.text and "s3cret" not in caplog.text and "127.0.0.1" not in caplog.text


@pytest.mark.parametrize("url, dry_run", [("", False), ("postgresql://x/y", True)])
def test_no_copy_without_a_database_or_on_a_dry_run(tmp_path, fakes, monkeypatch, url, dry_run):  # noqa: F811
    monkeypatch.setenv("APP_DATABASE_URL", url)
    monkeypatch.setattr(mirror, "copy", lambda *a: pytest.fail("copied"))
    pipeline.run(load_config(), tmp_path / "site", tmp_path / "c.json", now=NOW, dry_run=dry_run)
