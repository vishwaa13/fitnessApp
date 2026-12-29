# Moving from dashboard to app

The GitHub Pages dashboard stays live and unchanged until the app matches it.
Nothing below is switched over by a deploy: each step is turned on separately
and can be turned off again.

## Rule for the overlap

Each system has its own Garmin login, and one system writes. Garmin replaces a
login's refresh token on every use, so two users of the same one log each other
out, and two writers would move sessions or upload workouts twice. Until step 4
the writer is the existing GitHub refresh.

## Steps

1. **Copy** (`fitapp/mirror.py`). Each refresh also writes to Postgres when the
   `APP_DATABASE_URL` secret is set. Off: delete the secret.
2. **App, reading only.** Same screens, Google sign-in, data from the database.
   Food is still saved to the Google Sheet, so both sites show the same log.
3. **Compare.** Both run side by side; every line of the checklist has to match
   for at least 7 days in a row.
4. **Switch the refresh** with `APP_REFRESH` in Vercel (below). The GitHub refresh
   keeps running but only reads, so the old site stays current and the Garmin MCP
   login keeps being handed over. Back: set `APP_REFRESH` to `watch` or `off`.
5. **Retire** the old site once you've stopped opening it. Its refresh also hands
   the Garmin login to the MCP server (`GARMIN_SESSION_KEY`): move that first.

New features (Strava, logging in the app, notifications) come after step 4.

## Step 2: how the app is put together

- `app/build.mjs` builds the app from the dashboard's own files in `site/`, so
  both draw the same screens from the same code. It adds `app/session.js`
  (Google sign-in through Supabase) and stamps the version.
- `api/data.js` returns the newest snapshot, only to the owner's Google account.
- `app/config.json` holds Supabase's address and publishable key. Both are
  public by design and give no access to the data.
- Vercel needs two environment variables: `DATABASE_URL` (the same pooler string
  as the `APP_DATABASE_URL` GitHub secret) and `APP_OWNER_EMAIL`.
- `tests/app/parity.js` opens every tab in both versions with the same data and
  compares them. Run it after changing a screen or the sign-in.

## Step 4: the app's own refresh

`api/refresh.py` runs `fitapp/app_refresh.py`, which uses the same engine as the
dashboard (`pipeline.refresh`) with its memory in Postgres. Vercel calls it once
an hour from 5 to 22 Copenhagen time, within 15 minutes of the set time.
`APP_REFRESH` decides what it does; a change needs a redeploy:

| Value | What happens |
|---|---|
| `off`, or not set | Nothing. |
| `watch` | Reads everything and compares its result with the dashboard's (`app.trials`). Changes nothing on Garmin or in the calendar. The app keeps showing the dashboard's data, except after "Refresh": then it shows that result until something newer comes. |
| `on` | The app does the whole job. The dashboard's refresh only reads. |

- **Nothing happens twice.** Both share the record of moved sessions, uploads and
  descriptions. Switch over between refreshes, not during one.
- **If the app stops,** the dashboard's refresh takes the writing back after 26
  hours, or at its next run if you set `watch`. After `off` it is 26 hours.
- **Its own Garmin login.** Run `python scripts/garmin_login.py` again and save the
  result only in Vercel. The dashboard's login is recognised and refused.
- **Secrets it needs in Vercel:** the same names and values as in GitHub, except
  `GARMIN_TOKENS`, and without `DASHBOARD_PASSPHRASE`, `APP_DATABASE_URL` and
  `GARMIN_SESSION_KEY`.

## Checklist: what must work the same

- [ ] Today: verdict, signals, today's plan, two-week strip, Last time and lift search
- [ ] Food: six sections, options, shared lunch and dinner options, targets, week, offline logging, undo
- [ ] Month: calendar, day details, alcohol, mornings by weekday, week in review
- [ ] Events and flights; Recovery; Tournaments; Strength; Load & injury
- [ ] Calendar swaps on red days (once a day, never an event day)
- [ ] Garmin workout uploads, scheduling and activity descriptions
- [ ] Garmin login handed to the MCP server for the morning recommendation
- [ ] Falls back between Garmin's API and the login, and says so when one is down
- [ ] Opens on a phone in light and dark mode, and from the home screen
- [ ] Private: nobody else can read it
