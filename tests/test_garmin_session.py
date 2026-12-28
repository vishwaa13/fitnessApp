import base64
import json
from pathlib import Path

import pytest

from fitapp import garmin_session as gs

NOW = 1_800_000_000
SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "garmin_session.py"


def jwt(exp):
    return "h." + base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=") + ".s"


class Client:
    def __init__(self, exp, renewed=None):
        self.di_token, self.di_refresh_token, self.renewed, self.refreshes = jwt(exp), "old-refresh", renewed, 0

    def _refresh_di_token(self):
        self.refreshes += 1
        if not self.renewed:
            raise RuntimeError("rejected")
        self.di_token, self.di_refresh_token = jwt(self.renewed), "new-refresh"

    def dumps(self):
        return json.dumps({"di_token": self.di_token, "di_refresh_token": self.di_refresh_token, "di_client_id": "c"})


class Garmin:
    def __init__(self, client):
        self.api, self.saved = type("Api", (), {"client": client})(), None

    def save_tokens(self):
        self.saved = json.loads(self.api.client.dumps())


def test_publishes_only_the_access_token(tmp_path):
    key, garmin = gs.new_key(), Garmin(Client(NOW + 20 * 3600))
    assert gs.publish(garmin, tmp_path, key, now=NOW)
    text = (tmp_path / gs.FILE_NAME).read_text()
    assert gs.unseal(json.loads(text), key) == {"di_token": jwt(NOW + 20 * 3600), "di_client_id": "c"}
    assert garmin.api.client.refreshes == 0
    with pytest.raises(Exception):
        gs.unseal(json.loads(text), gs.new_key())


def test_renews_a_token_that_would_run_out_and_keeps_the_new_refresh_token(tmp_path):
    key, garmin = gs.new_key(), Garmin(Client(NOW + 3600, renewed=NOW + 23 * 3600))
    assert gs.publish(garmin, tmp_path, key, now=NOW)
    assert garmin.saved["di_refresh_token"] == "new-refresh"
    published = gs.unseal(json.loads((tmp_path / gs.FILE_NAME).read_text()), key)
    assert gs.expires_at(published["di_token"]) == NOW + 23 * 3600


def test_failed_renewal_publishes_what_is_left_but_never_an_expired_token(tmp_path):
    key = gs.new_key()
    assert gs.publish(Garmin(Client(NOW + 3600)), tmp_path / "a", key, now=NOW)
    assert not gs.publish(Garmin(Client(NOW - 1)), tmp_path / "b", key, now=NOW)
    assert not (tmp_path / "b" / gs.FILE_NAME).exists()


@pytest.mark.parametrize("key", ["four random words here", "c2hvcnQ=", ""])
def test_guessable_keys_are_refused_before_the_login_is_touched(tmp_path, key):
    garmin = Garmin(Client(NOW + 60, renewed=NOW + 23 * 3600))
    with pytest.raises(ValueError):
        gs.publish(garmin, tmp_path, key, now=NOW)
    assert garmin.api.client.refreshes == 0


def test_fetch_script_saves_a_private_file_and_rejects_an_expired_login(tmp_path, monkeypatch):
    import importlib.util
    import io
    import time
    spec = importlib.util.spec_from_file_location("garmin_session_script", SCRIPT)
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    key, out = gs.new_key(), tmp_path / "home" / "garmin_tokens.json"
    monkeypatch.setenv("GARMIN_SESSION_KEY", key)

    def serve(exp):
        body = json.dumps(gs.seal({"di_token": jwt(exp), "di_refresh_token": "r", "di_client_id": "c"}, key))
        monkeypatch.setattr(script.urllib.request, "urlopen", lambda url, timeout: io.StringIO(body))

    serve(int(time.time()) + 7200)
    script.fetch("https://example.test/", out)
    assert "di_refresh_token" not in json.loads(out.read_text())
    assert out.stat().st_mode & 0o777 == 0o600
    before = out.read_text()
    serve(int(time.time()) - 10)
    with pytest.raises(RuntimeError, match="expired"):
        script.fetch("https://example.test/", out)
    assert out.read_text() == before
