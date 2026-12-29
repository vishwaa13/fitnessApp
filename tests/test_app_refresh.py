"""The app's own refresh against a real Postgres, with the pipeline's fake Garmin, Keep and Calendar."""

import json
import os
import re
from datetime import timedelta

import pytest

from fitapp import app_refresh, mirror, pipeline
from fitapp.config import load_config
from tests.test_mirror import URL, conn, needs_db  # noqa: F401 - fixture
from tests.test_pipeline import NOW, TODAY, FakeCalendar, FakeGarmin, fakes  # noqa: F401 - fixture

pytestmark = needs_db


@pytest.fixture
def cfg(fakes, monkeypatch):  # noqa: F811
    monkeypatch.setenv("GARMIN_TOKENS", "the app's own login, long and random")
    monkeypatch.setenv("APP_DATABASE_URL", "")
    c = load_config()
    c["tournaments"]["manual"] = []
    c["overload"].update(upload_to_garmin=True, schedule_on_calendar=True)      # so that a write would show
    return c


def app(cfg, how, now=NOW, **kw):
    return app_refresh.run(cfg, URL, how, asked=True, now=now, **kw)


def dashboard(cfg, tmp_path, monkeypatch, now=NOW, login="the dashboard's login"):
    monkeypatch.setenv("APP_DATABASE_URL", URL)
    monkeypatch.setenv("GARMIN_TOKENS", login)
    data = pipeline.run(cfg, tmp_path / "site", tmp_path / "state.enc.json", now=now)
    monkeypatch.setenv("GARMIN_TOKENS", "the app's own login, long and random")
    return data


def later(conn):  # noqa: F811
    conn.execute("update app.jobs set started_at = started_at - interval '2 hours'")


def age(conn, interval):  # noqa: F811
    conn.execute("update app.memory set updated_at = now() - %s::interval where key = 'writer'", (interval,))


def writes():
    return len(FakeCalendar.applied), [n for g in FakeGarmin.instances for n in g.uploaded], [s for g in FakeGarmin.instances for s in g.scheduled]


def test_watching_changes_nothing_and_what_you_see_stays_the_dashboards(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    dashboard(cfg, tmp_path, monkeypatch)
    seen, done = json.dumps(mirror.latest(conn)), writes()
    out = app_refresh.run(cfg, URL, "watch", now=NOW + timedelta(hours=1))
    assert out == {"status": "ok", "differs": []}              # same engine, same data: no difference
    assert writes() == done and json.dumps(mirror.latest(conn)) == seen
    assert conn.execute("select count(*), max(array_length(differs, 1)) from app.trials").fetchone() == (1, None)


def test_refresh_now_while_watching_shows_new_data_and_still_changes_nothing(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    published = dashboard(cfg, tmp_path, monkeypatch)
    done, at = writes(), NOW + timedelta(hours=1)
    assert app_refresh.run(cfg, URL, "watch", now=at)["status"] == "ok"         # the hourly one isn't shown
    assert mirror.latest(conn)["generated_at"] == published["generated_at"]
    later(conn)
    assert app(cfg, "watch", at)["status"] == "ok"
    shown = mirror.latest(conn)
    assert shown["generated_at"] == at.isoformat(timespec="minutes") and writes() == done
    status = [(t["id"], t["garmin_status"], t.get("scheduled_for")) for t in shown["overload"]["templates"]]
    assert status == [(t["id"], t["garmin_status"], t.get("scheduled_for")) for t in published["overload"]["templates"]]
    assert "uploaded" in {s for _, s, _ in status} and shown["today"]["actions"] == published["today"]["actions"]
    # The comparison is still with the dashboard, not with the app's own result.
    assert mirror.latest(conn, by_dashboard=True)["generated_at"] == published["generated_at"]
    dashboard(cfg, tmp_path, monkeypatch, NOW + timedelta(hours=2))
    assert mirror.latest(conn)["generated_at"] == (NOW + timedelta(hours=2)).isoformat(timespec="minutes")


def test_refresh_now_without_garmin_keeps_what_you_had(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    published = dashboard(cfg, tmp_path, monkeypatch)
    def down(self):
        raise RuntimeError("down")
    monkeypatch.setattr(FakeGarmin, "connect", down)
    out = app(cfg, "watch", NOW + timedelta(hours=1))
    assert out["status"] == "error" and "Garmin didn't answer" in out["why"]
    assert mirror.latest(conn)["generated_at"] == published["generated_at"]


def test_a_difference_is_named_without_its_values(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    data = dashboard(cfg, tmp_path, monkeypatch)
    other = json.loads(json.dumps(data))
    other["overload"]["last_time"] = []
    other["calendar"]["days"][3]["load"] = 999
    assert app_refresh.compare(other, data) == ["past days (load)", "last time (different entries)"]
    other["today_date"] = "2026-10-02"
    assert app_refresh.compare(other, data) == []              # different days can't be compared


def test_switching_on_takes_over_without_doing_anything_twice(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    dashboard(cfg, tmp_path, monkeypatch)
    done = writes()
    assert done[0] == 1 and done[1]                             # the dashboard moved a session and uploaded
    assert app(cfg, "on", NOW + timedelta(hours=1))["status"] == "ok"
    assert writes() == done                                     # the app knew, and repeated none of it
    assert mirror.latest(conn)["generated_at"] == (NOW + timedelta(hours=1)).isoformat(timespec="minutes")
    snapshots = conn.execute("select count(*) from app.snapshots").fetchone()[0]
    dashboard(cfg, tmp_path, monkeypatch, NOW + timedelta(days=1))
    assert writes() == done                                     # a new red day, but the app has the job now
    assert conn.execute("select count(*) from app.snapshots").fetchone()[0] == snapshots


@pytest.mark.parametrize("how", ["quiet", "switched back"])
def test_the_dashboard_takes_the_writing_back(cfg, conn, tmp_path, monkeypatch, how):  # noqa: F811
    dashboard(cfg, tmp_path, monkeypatch)
    app(cfg, "on", NOW + timedelta(hours=1))
    dashboard(cfg, tmp_path, monkeypatch, NOW + timedelta(hours=2))      # sees the app has it
    later(conn)
    tomorrow = NOW + timedelta(days=1)
    app(cfg, "on", tomorrow)                                     # the app does tomorrow's work
    done = writes()
    later(conn)
    if how == "quiet":
        age(conn, "27 hours")
    else:
        app(cfg, "watch", tomorrow + timedelta(hours=1))
    dashboard(cfg, tmp_path, monkeypatch, tomorrow + timedelta(hours=2))
    assert writes() == done                                     # with the app's memory: not again
    before = len(FakeCalendar.applied)
    dashboard(cfg, tmp_path, monkeypatch, tomorrow + timedelta(days=1))
    assert conn.execute("select doc->>'who' from app.memory where key = 'writer'").fetchone()[0] == "dashboard"
    assert len(FakeCalendar.applied) >= before


def test_if_the_database_is_down_the_dashboard_goes_by_the_last_answer(cfg, tmp_path, monkeypatch):
    down = "postgresql://x@127.0.0.1:1/none"
    assert mirror.app_is_writer(down, {"app_is_writer": True}) is True
    assert mirror.app_is_writer(down, {}) is False


def test_the_dashboards_own_login_is_refused(cfg, conn, tmp_path, monkeypatch):  # noqa: F811
    dashboard(cfg, tmp_path, monkeypatch)
    monkeypatch.setenv("GARMIN_TOKENS", " the dashboard's login\n")
    n = len(FakeGarmin.instances)
    out = app(cfg, "watch")
    assert out["status"] == "error" and "its own Garmin login" in out["why"] and len(FakeGarmin.instances) == n


def test_the_garmin_login_is_kept_sealed_even_when_a_refresh_fails(cfg, conn, monkeypatch):  # noqa: F811
    real = pipeline.analyze
    monkeypatch.setattr(pipeline, "analyze", lambda **k: 1 / 0)
    monkeypatch.setattr(FakeGarmin, "connect", lambda self: (setattr(self, "api", object()), self.save_tokens())[0])
    monkeypatch.setattr(FakeGarmin, "save_tokens", lambda self: self.cache.__setitem__("garmin_tokens", "RENEWED-LOGIN"))
    with pytest.raises(ZeroDivisionError):
        app(cfg, "watch")
    everything = str(conn.execute("select key, doc from app.memory").fetchall())
    assert "app:login" in everything and "RENEWED-LOGIN" not in everything
    assert app_refresh._load_state(conn, os.environ["GARMIN_TOKENS"])["garmin_tokens"] == "RENEWED-LOGIN"
    assert "garmin_tokens" not in app_refresh._load_state(conn, "a replaced login")
    monkeypatch.setattr(pipeline, "analyze", real)
    later(conn)
    assert app(cfg, "watch")["status"] == "ok"                  # and the next one isn't blocked


def test_one_at_a_time_and_the_schedule_cant_be_hurried(cfg, conn, monkeypatch):  # noqa: F811
    assert app(cfg, "watch")["status"] == "ok"
    assert app(cfg, "watch")["status"] == "skipped"             # just ran
    conn.execute("update app.jobs set started_at = now() - interval '39 minutes'")
    assert app_refresh.run(cfg, URL, "watch", now=NOW)["status"] == "skipped"
    conn.execute("update app.jobs set running_until = now() + interval '1 minute'")
    assert app(cfg, "watch")["status"] == "skipped"             # still running
    conn.execute("update app.jobs set running_until = now() - interval '1 second', started_at = now() - interval '41 minutes'")
    assert app_refresh.run(cfg, URL, "watch", now=NOW)["status"] == "ok"       # a crashed run frees itself


def test_off_is_the_default_and_touches_nothing(cfg, conn, monkeypatch):  # noqa: F811
    for value in ("", "yes", "OFF"):
        monkeypatch.setenv("APP_REFRESH", value)
        assert app_refresh.mode() == "off"
    assert app(cfg, "off") == {"status": "off"}
    assert conn.execute("select to_regclass('app.jobs')").fetchone()[0] is None


# ---- the endpoint ----
@pytest.fixture
def api(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location("api_refresh", pipeline.Path(__file__).parent.parent / "api" / "refresh.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    monkeypatch.setenv("APP_OWNER_EMAIL", "owner@example.com")
    ran = []
    monkeypatch.setattr(m, "refresh", lambda asked: (ran.append(asked), {"status": "ok", "differs": ["secret part"]})[1])

    def call(method, user=None, status=200):
        class R:
            status_code = status
            json = staticmethod(lambda: user)
            raise_for_status = staticmethod(lambda: None)
        monkeypatch.setattr("requests.get", lambda *a, **k: R)
        h = m.handler.__new__(m.handler)
        h.headers, sent = ({"Authorization": "Bearer t"} if user is not None or status != 200 else {}), []
        h._send = lambda code, body: sent.append((code, body))
        getattr(h, method)()
        return (*sent[0], list(ran))
    return call


def google(email, verified=True):
    return {"identities": [{"provider": "google", "identity_data": {"email": email, "email_verified": verified}}]}


def test_only_the_owner_can_refresh_now_and_the_schedule_says_nothing(api):
    assert api("do_POST")[0] == 401
    assert api("do_POST", status=403)[0] == 401
    assert api("do_POST", google("x@example.com"))[0] == 403
    assert api("do_POST", google("owner@example.com", verified=False))[0] == 403
    code, _, ran = api("do_POST", {"identities": [{"provider": "email", "identity_data": {"email": "owner@example.com", "email_verified": True}}]})
    assert code == 403 and ran == []
    assert api("do_POST", google("Owner@example.com"))[0::2] == (200, [True])
    code, body, _ = api("do_GET")
    assert (code, body) == (200, {"ok": True}) and not re.search("secret", str(body))
