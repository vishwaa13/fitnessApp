"""Give the Garmin MCP server in a Claude Code session a working login.

    python scripts/garmin_session.py key      # print a new GARMIN_SESSION_KEY
    python scripts/garmin_session.py fetch    # save the login the dashboard last published

See README -> Garmin MCP in Claude Code sessions.
"""

import argparse
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fitapp.garmin_session import FILE_NAME, expires_at, new_key, unseal  # noqa: E402

SITE = "https://vishwaa13.github.io/fitnessApp/"


def fetch(site: str, out: Path) -> str:
    """Save the published login to ``out``; return how long it lasts."""
    key = os.getenv("GARMIN_SESSION_KEY", "")
    if not key:
        raise RuntimeError("GARMIN_SESSION_KEY is not set in this environment")
    url = f"{site.rstrip('/')}/data/{FILE_NAME}?t={int(time.time())}"
    with urllib.request.urlopen(url, timeout=10) as response:  # noqa: S310 - fixed https site
        tokens = unseal(json.load(response), key)
    left = expires_at(tokens.get("di_token")) - time.time()
    if left <= 0:
        raise RuntimeError("the published login has expired; run the Refresh dashboard workflow, then start a new session")
    out.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    out.unlink(missing_ok=True)
    with os.fdopen(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        json.dump(tokens, f)
    return f"{left / 3600:.1f} h"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["key", "fetch"])
    parser.add_argument("--site", default=SITE)
    parser.add_argument("--out", type=Path, default=Path.home() / ".garminconnect" / "garmin_tokens.json")
    args = parser.parse_args()
    if args.command == "key":
        print(new_key())
        return 0
    try:
        left = fetch(args.site, args.out)
    except Exception as exc:  # noqa: BLE001 - one clear line in the MCP log, no traceback
        print(f"Garmin session: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    print(f"Garmin session: ready, valid for {left}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
