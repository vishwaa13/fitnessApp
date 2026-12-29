"""The app's refresh, on Vercel.

GET   the schedule (vercel.json). Anyone could call it, so it only does what is due anyway:
      nothing within 40 minutes of the last refresh, and it says nothing about your data.
POST  "Refresh now", for the owner's Google account only.
"""

import json
import logging
import os
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", force=True)
log = logging.getLogger("refresh")


def is_owner(authorization: str | None) -> bool | None:
    """True for the owner, False for someone else, None when not signed in. Same rule as api/data.js:
    the Google identity itself must carry the owner's verified address."""
    import requests

    owner = os.getenv("APP_OWNER_EMAIL", "").strip().lower()
    if not owner or not (authorization or "").startswith("Bearer "):
        return None
    app = json.loads((ROOT / "app" / "config.json").read_text())
    r = requests.get(f"{app['supabaseUrl']}/auth/v1/user", timeout=10,
                     headers={"apikey": app["supabaseKey"], "Authorization": authorization})
    if r.status_code in (401, 403):
        return None
    r.raise_for_status()
    return any(i.get("provider") == "google" and (i.get("identity_data") or {}).get("email_verified") is True
               and str(i["identity_data"].get("email") or "").strip().lower() == owner for i in r.json().get("identities") or [])


def refresh(asked: bool) -> dict:
    from fitapp import app_refresh
    from fitapp.config import load_config

    how, url = app_refresh.mode(), os.getenv("DATABASE_URL", "").strip()
    if how == "off" or not url:
        return {"status": "off"}
    return app_refresh.run(load_config(), url, how, asked=asked)


class handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict) -> None:
        out = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def _refresh(self, asked: bool) -> dict | None:
        try:
            return refresh(asked)
        except Exception as exc:  # noqa: BLE001 - the message could hold an address or a value
            log.error("Refresh failed: %s", type(exc).__name__)
            return None

    def do_GET(self):  # noqa: N802
        self._send(200, {"ok": self._refresh(False) is not None})

    def do_POST(self):  # noqa: N802
        try:
            owner = is_owner(self.headers.get("Authorization"))
        except Exception as exc:  # noqa: BLE001
            log.error("Sign-in check failed: %s", type(exc).__name__)
            return self._send(502, {"error": "Couldn't check your sign-in just now. Try again in a minute."})
        if not owner:
            return self._send(401 if owner is None else 403, {"error": "Sign in again."})
        out = self._refresh(True)
        if out is None or out["status"] == "error":
            return self._send(502, {"error": (out or {}).get("why") or "The refresh failed. Your last data is still here."})
        return self._send(200, out)

    def log_message(self, *args):
        pass
