"""Hand a short-lived Garmin login to the Garmin MCP server in Claude Code sessions.

Garmin replaces the refresh token each time it is used, so two places holding
the same one log each other out. This app stays the only one that refreshes.
Each run publishes just the access token (it lasts about a day) next to the
dashboard data, and a session decrypts it before its MCP server starts.

The file is on a public site and the token can read and write the Garmin
account, so it is encrypted with a random 256-bit key (GARMIN_SESSION_KEY)
rather than the dashboard passphrase: there is nothing to guess.
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import time
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

log = logging.getLogger(__name__)

FILE_NAME = "garmin_session.enc.json"
CONTEXT = b"fitnessApp garmin session v1"
# The longest gap between runs is overnight (18:20 to 04:20 UTC, plus GitHub's delays).
MIN_LIFE_SECONDS = 16 * 3600


def new_key() -> str:
    return base64.b64encode(os.urandom(32)).decode("ascii")


def _cipher(key: str) -> AESGCM:
    try:
        raw = base64.b64decode(key.strip(), validate=True)
    except binascii.Error:
        raw = b""
    if len(raw) != 32:
        raise ValueError("GARMIN_SESSION_KEY must be 32 random bytes in base64 (python scripts/garmin_session.py key)")
    return AESGCM(raw)


def expires_at(token: str | None) -> int:
    """Expiry of a Garmin access token (a JWT) in epoch seconds, 0 if unreadable."""
    try:
        part = token.split(".")[1]
        return int(json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))["exp"])
    except Exception:  # noqa: BLE001 - anything unreadable counts as expired
        return 0


def seal(tokens: dict, key: str) -> dict:
    """Encrypt the access token. The refresh token is left out on purpose."""
    payload = {k: tokens.get(k) for k in ("di_token", "di_client_id")}
    iv = os.urandom(12)
    ct = _cipher(key).encrypt(iv, json.dumps(payload).encode("utf-8"), CONTEXT)
    return {"v": 1, "iv": base64.b64encode(iv).decode("ascii"), "ct": base64.b64encode(ct).decode("ascii")}


def unseal(envelope: dict, key: str) -> dict:
    iv, ct = base64.b64decode(envelope["iv"]), base64.b64decode(envelope["ct"])
    return json.loads(_cipher(key).decrypt(iv, ct, CONTEXT))


def publish(garmin, out_dir: Path, key: str, now: float | None = None) -> bool:
    """Write the encrypted session file, renewing the login first if it would run out overnight."""
    now = time.time() if now is None else now
    _cipher(key)  # a bad key must fail before the login is touched
    client = garmin.api.client
    if expires_at(client.di_token) - now < MIN_LIFE_SECONDS:
        try:
            client._refresh_di_token()
        except Exception as exc:  # noqa: BLE001 - the current token may still have hours left
            log.warning("Garmin session: renewal failed (%s)", type(exc).__name__)
        finally:
            garmin.save_tokens()
    if expires_at(client.di_token) <= now:
        log.warning("Garmin session: no valid access token to publish")
        return False
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / FILE_NAME).write_text(json.dumps(seal(json.loads(client.dumps()), key)))
    log.info("Garmin session: published")
    return True
