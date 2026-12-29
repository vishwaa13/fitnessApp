"""One time: copy the refresh's secrets from GitHub to the app's Vercel project.

Run by .github/workflows/copy-secrets.yml. Prints names only, never values
(this repository's logs are public). Existing values in Vercel are replaced.
Not copied: GARMIN_TOKENS, because the app needs a Garmin login of its own.
"""

import json
import os
import urllib.error
import urllib.request

PROJECT, TEAM = "prj_RlVLmtt3nDewTEtTEpz5c9rROCOx", "team_KTZ7v21KoY98yCCvJUOp5x0W"
NAMES = ("GARMIN_API_KEY", "GOOGLE_EMAIL", "GOOGLE_KEEP_MASTER_TOKEN", "GOOGLE_SERVICE_ACCOUNT_JSON",
         "GOOGLE_CALENDAR_ID", "FOOD_SHEET_URL", "GEMINI_API_CODE")


def main() -> None:
    token = os.getenv("VERCEL_TOKEN", "").strip()
    if not token:
        raise SystemExit("Add the VERCEL_TOKEN secret first.")
    found = [n for n in NAMES if os.getenv(n, "").strip()]
    if not found:
        raise SystemExit("None of the secrets are set in GitHub.")
    body = [{"key": n, "value": os.environ[n], "type": "sensitive", "target": ["production"]} for n in found]
    req = urllib.request.Request(f"https://api.vercel.com/v10/projects/{PROJECT}/env?upsert=true&teamId={TEAM}",
                                 data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            failed = json.load(r).get("failed") or []
    except urllib.error.HTTPError as e:      # only the status: the reply could repeat a value
        raise SystemExit(f"Vercel refused ({e.code}). " + ("Check the token and that it covers the BugBase team."
                                                           if e.code in (401, 403) else "Nothing may have been copied.")) from None
    if failed:
        raise SystemExit(f"Vercel didn't accept {len(failed)} of {len(found)} values.")
    print("Copied to Vercel:", ", ".join(found))
    missing = [n for n in NAMES if n not in found]
    if missing:
        print("Not set in GitHub, so not copied:", ", ".join(missing))


if __name__ == "__main__":
    main()
