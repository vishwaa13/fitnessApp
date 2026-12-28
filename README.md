# Morning Check

A private dashboard for your training and recovery, rebuilt from your Garmin
data every morning and published on GitHub Pages. It has five parts:

| | What it does |
|---|---|
| **Morning readiness swapper** | Reads training readiness, overnight HRV against your baseline band, sleep and resting HR. On a red day it moves today's hard session in Google Calendar to the next good day and puts a light session in its place. |
| **Tournament auto-report** | Groups games by place and date (Viareggio → Burla) and reports per-game load, average and peak HR, how intensity faded across the days, total load, and how many days your HRV took to come back. A season table ranks what each event cost you. |
| **Progressive overload builder** | Reads your Google Keep note **gym logs**, applies double progression to every lift, and uploads the next session to Garmin as a strength workout with the weight and reps for each set, so the watch tells you what to hit. It also writes the lifts you actually did into the matching Garmin activity's description. On the Today tab, **Last time** shows the date and sets of the last session of each of your main lifts (and any pain note since), so you know what to beat: the compound lifts you did 3+ times in the last 8 weeks, or your own list under `overload.main_lifts`. Every other lift is a search away, best match first, then the one you did most recently. |
| **Recovery correlations** | Plots HRV and sleep against alcohol, late training, late bedtimes, travel, tournament days and big training days, then measures each one's effect on your next-morning numbers with a confidence range. Bedtime consistency shows when you fell asleep and woke over the last 28 nights, how much it moves, your weekend shift, and what a late night does to your HRV. |
| **Alcohol by month** | On the Month tab: evenings, drinks and drinks by type for each month against the one before, your biggest evening, and what drinking does to your next-morning HRV. Amounts come from the Food tab's Alcohol section, Garmin's lifestyle log, or lines like `27/10 3 beers` in your recovery tags note (in that order, one source per evening, so nothing counts twice). Evenings you drank get an orange dot on the calendar. |
| **Month view and week in review** | A calendar of 16 weeks of morning colours and daily load; tap any day to see why it got its colour, what you did and what happened the day before. Mornings by weekday shows which days tend to be red (Mondays after weekend tournaments, say). The week in review compares each Monday-to-Sunday week with the one before: load, sessions, rest days, colours, HRV, sleep, bedtime, alcohol, gym sets per body part and the warnings raised. It also shows on the Today tab on Sundays and Mondays. |
| **Injury early-warning** | Scans for the patterns that come before strains: pain and soreness you noted, a load spike (acute:chronic ratio), no rest days, back-to-back hard days, monotony, HRV stuck under baseline, gym sets per body part jumping above their 4-week average, the first session back after two weeks off, and alcohol (from Garmin's lifestyle log or your notes). Add your glute strain date and it shows what the day before it looked like and warns when today matches. |
| **Food log** | A Food tab with breakfast, lunch, dinner, snacks, alcohol and misc. Tap one of your usual meals under each (set in `config.yml`), add anything else with its calories, and save it as a new option if you'll have it again. Calories and protein for the day against your targets, and a Monday-to-Sunday summary with your average calories per day and what you ate. Saved to a Google Sheet you can open, so every device sees the same log. |
| **Upcoming events** | Lists future frisbee events from your calendar (tryouts, Pesca Disco, EBUCC, Gurls Hat…) with a countdown, the venue, and the flights around each one. Optionally looks up each event's venue and surface for free with Gemini and Google Search. |

Until you add your secrets the site shows **demo data** with a banner, so you
can see how it works first.

## How it works

```
GitHub Actions (hourly 06:20–12:20, plus afternoon and evening)
  ├─ Garmin Connect   activities, HRV, sleep, readiness, resting HR, lifestyle log
  ├─ Google Keep      "gym logs" and "recovery tags" notes
  ├─ Google Calendar  this week's sessions
  ├─ analyse          fitapp/*.py
  ├─ act              move the hard session · upload workouts · write activity notes
  └─ publish          encrypted data.enc.json → GitHub Pages → your phone
```

This repository is **public**, so nothing personal is ever committed. The data
file is encrypted with AES-256-GCM using a passphrase only you know. Your
browser decrypts it, and you type the passphrase once per device. The state
cache between runs is encrypted the same way. Action logs only show counts and
error types, never your numbers.

## Setup (about 20 minutes, once)

### 1. Turn on GitHub Pages
Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
Your dashboard will be at `https://<your-username>.github.io/fitnessApp/`.

### 2. Choose a passphrase
**Settings → Secrets and variables → Actions → New repository secret**
- `DASHBOARD_PASSPHRASE`: a long passphrase (four or five random words). It
  is the only thing protecting your health data on a public URL.

### 3. Garmin
On your own computer (Garmin may ask for an MFA code, which a robot can't answer),
from the `fitnessApp` folder. The scripts run in a small virtual environment,
because Homebrew's Python on macOS refuses system-wide `pip install`:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install garminconnect==0.3.2 gkeepapi==0.17.1
python scripts/garmin_login.py
```

In a new terminal window, run `source .venv/bin/activate` again before using
the scripts.

Save the printed line as the secret `GARMIN_TOKENS`. Each run refreshes the
tokens and keeps them in the encrypted cache. If they ever expire, run the
script again. You can also add `GARMIN_EMAIL` and `GARMIN_PASSWORD` as a
fallback, but Garmin sometimes blocks password logins from cloud servers.

**Garmin's official Personal API (recommended).** On Garmin Connect Web, open
the Personal API Key page, choose Create Key, pick an expiry (up to a year), and
save the key as the secret `GARMIN_API_KEY`. Each run swaps it for a 24-hour
token. Activities, HRV, sleep and the daily summary then come from Garmin's
official API; the login above is still needed for training readiness, the
lifestyle log (drinks) and everything that writes to Garmin (workouts, activity
descriptions), because the Personal API only reads and doesn't include those.
If either connection fails, the other keeps working and the dashboard shows a
banner saying what's affected. Garmin emails you a week before the key expires:
make a new one and update the secret.

### 3b. Garmin MCP in Claude Code sessions (optional)
Lets a scheduled Claude Code task use the Garmin MCP server without its login going stale. Garmin replaces
the refresh token each time it's used, so a copy saved in an environment variable stops working after about
a day. Instead, each dashboard run publishes a fresh access token (about 23 hours, no refresh token) as
`data/garmin_session.enc.json`, and the session decrypts it before the MCP server starts.

1. On your own computer, run `python scripts/garmin_session.py key` (needs `pip install cryptography`).
2. Save the printed key as the repository secret `GARMIN_SESSION_KEY`, and as an environment variable with
   the same name in the Claude Code environment.
3. In that environment's setup script, make the Garmin launcher fetch the login first:

```sh
#!/bin/sh
export PATH="$HOME/.local/bin:$PATH"
uv run -q --no-project --python 3.12 --with cryptography==50.0.2 \
  python /home/user/fitnessApp/scripts/garmin_session.py fetch
exec uvx --python 3.12 --from git+https://github.com/Taxuspt/garmin_mcp@<commit> garmin-mcp
```

4. Remove the old `GARMIN_MCP_TOKENS` variable, and run **Refresh dashboard** once.

The token can read and change your Garmin account and the site is public, so the key must be the random one
from step 1; a passphrase is refused. If the key leaks, make a new one in both places and run the workflow.
To turn this off, delete the secret: the next run stops publishing the file.

### 4. Google Calendar (for the readiness swapper)
1. In [Google Cloud Console](https://console.cloud.google.com/) create a project, enable the **Google Calendar API**, then
   **IAM & Admin → Service accounts → Create**. Open it, **Keys → Add key → JSON**.
2. In Google Calendar → your calendar's **Settings and sharing → Share with specific people**, add the
   service account's e-mail (`…@….iam.gserviceaccount.com`) with **Make changes to events**.
3. Secrets: `GOOGLE_SERVICE_ACCOUNT_JSON` = the whole JSON key file, `GOOGLE_CALENDAR_ID` = your Gmail address
   (or the calendar ID shown under *Integrate calendar*).

Sessions count as **hard** when their title contains words like *intervals, tempo, threshold, track, hills,
heavy, gym, lower, squat*, and as **protected** (never moved) for *tournament, game, tryouts, Burla, EBUCC,
hat, race*. Edit both lists, and the light replacements, in `config.yml`. Set `readiness.mode: suggest` if
you'd rather see the swap on the dashboard than have it applied.

Moved sessions keep their time and get a note in the description. The app only moves sessions that haven't
started yet. It acts once per morning, and if the new day turns out red too, the session moves again.

### 5. Google Keep (gym log and recovery tags)
Keep has no official API for personal accounts, so this uses
[gkeepapi](https://github.com/kiwiz/gkeepapi). Follow the steps at the top of
`scripts/keep_token.py` and run it with `python scripts/keep_token.py` inside
the virtual environment from step 3, then save the secrets `GOOGLE_EMAIL` and
`GOOGLE_KEEP_MASTER_TOKEN`. The master token is powerful, so keep it only in
GitHub secrets.

### 5b. Gemini, free (optional, for the Events tab)
The Events tab lists your upcoming frisbee events from the calendar, with the flights around each one
(Gmail adds flight bookings to your calendar automatically). To also look up each event's venue, city and
surface with Google Search:

1. Go to [Google AI Studio](https://aistudio.google.com/) → **Get API key** → **Create API key**. No card needed.
2. Save it as the secret `GEMINI_API_CODE`.

It tries a short list of Gemini Flash models (`events.gemini_models` in `config.yml`) and uses the first
one your free key can run with Google Search. Each event is looked up once and refreshed monthly, a
handful of requests a month. Only the event's
title, dates and calendar location are sent; Google may use free-tier requests to improve its products.
Without the key, the tab shows whatever you type in the calendar entry's location field.

Events are calendar entries whose title contains a word from `events.keywords` in `config.yml`.

### 6. Make it yours
Edit `config.yml`:
- `timezone`, and `athlete.home` if auto-detection picks the wrong place.
- `injury.history`: add your glute strain, e.g. `- {date: 2026-07-14, label: "Glute strain"}`.
- `tournaments.manual`: upcoming events (Team Denmark tryouts is already in; add Pesca Disco Hat and EBUCC
  dates). The swapper never moves a hard session onto these days or the day before.
- `tournaments.names_by_location`: `Viareggio: Burla` is already there.
- `overload.rules`: rep ranges and weight jumps per lift.

### 7. First run
**Actions → Refresh dashboard → Run workflow**, with *dry run* ticked the first
time so nothing changes in Garmin or your calendar. The first real run
backfills 45 days of daily metrics, and later runs fill in the rest of the
180-day history.

## Writing the gym log

One note titled **gym logs** (any note whose title contains that works, so
"Gym logs 2025" counts too). Start each session with a date. A name after the
date is the session's name; sessions are grouped into workouts by that name, or
by the lifts they share. Each lift's target comes from every session it was in.

```
Mon 29/09 – Lower A
Squat 3x5 100kg
RDL (6-10) 3x8 70          ← "(6-10)" sets that lift's rep range
Hip thrust 100x8x3
Bulgarian split squat 3x10 @ 16

1 Oct
Upper A
Bench 80: 8,8,7
Pull-ups bw 10,9,8
DB row 24x12, 24x12, 24x10
```

Weight before or after the sets, `kg`/`lbs`, `3 sets of 5 at 100kg`, and a
name on its own line followed by one set per line all work. Timed holds (`3x60s`) are skipped. Lines the
parser can't read are listed on the Strength tab.

A bare `8 x 15` could be either way round. `overload.set_format: weight_x_reps`
(set in `config.yml`) reads the first number as the weight, so `8 X 15` is 8 kg
for 15 and `0 X 5` is bodyweight. Top singles (`80 X 1` after `75 X 5`) don't set
the working weight. If you log a lift under different names, list them under
`overload.aliases`; word order and plurals are already ignored.

**Pain.** Write it on its own line where it happened:

```
Incline dumbbell bench press
26 X
Left shoulder pain, stopped
```

The dashboard marks injury risk high for a week and caution for the week after,
lists it on the Load & injury tab with the load you had the day before, and
backs off the lifts that load that body part by 10% for two weeks
(`injury.pain_hold_days`; the body part → lifts map is `pain_affects` in
`fitapp/config.py`).

**Recovery tags and soreness** (optional, but the best data you can give it): a
second note titled **recovery tags**, one line each morning:

```
24/10 shoulder 2/5, legs sore, alcohol
25/10 shoulder ok, hamstrings 3/5
26/10 travel, late dinner
```

Body parts with a score (out of 5 or 10), `sore`/`stiff`/`tight`, or `ok` are
soreness: 3/5 is flagged, 4/5 and up counts as pain (lifts for that body part
back off 10% for two weeks), and `ok` records a good day. Everything else is a
tag for the Recovery tab. A `legs sore` line in the gym log counts too. If you
log alcohol in Garmin Connect's lifestyle logging, it's picked up automatically;
alcohol last night, or on 3 of the last 7 evenings, is flagged. Late training,
travel and tournament days are detected from your activities.

**Gym sets per body part.** Garmin's load is heart-rate based and barely counts
lifting, so the Load & injury tab also counts hard sets (70%+ of that day's top
weight for the lift) per body part per week from the gym log, and flags a body
part at 1.5× its 4-week average (2× is high) once the log has four weeks in it.
A lift you haven't done for two weeks (`injury.break_days`) restarts 10% lighter,
15% after four weeks, and the first session back is flagged.

## Food log

The **Food** tab logs what you eat and drink, one section per meal: tap a meal to add it,
or use **Other…** (under Misc, the form is already open) for anything else with
its calories and, optionally, protein. Tick *Add to … options* to keep it as a
one-tap option. **Edit options** removes options you no longer want. The tab
totals the day against `food.targets` and summarises each Monday-to-Sunday week:
average calories and protein per day (counting only the days you logged), the
days against your target, and everything you ate.

**Alcohol** works the same way, per drink: each tap on Beer, Wine, Spirit, Cocktail or
Cider logs one drink at its calories, − and + adjust the count, and **Other…** takes a
drink, its calories per drink and the number of drinks. Drinks count in the day's
calories, get their own tile in the weekly summary, and from the next refresh they're
the alcohol evenings the Month tab, recovery correlations and injury warnings use.

The usual meals, drinks and targets live under `food:` in `config.yml`.

**Where the log is saved: a Google Sheet** (about 5 minutes, once). No sign-in
or token is needed on your devices; unlocking the dashboard is enough.

1. Create a new Google Sheet (any name, e.g. *Food log*), then **Extensions → Apps Script**.
2. Delete the code there, paste in [`apps-script/food-log.gs`](apps-script/food-log.gs), and save.
3. **Deploy → New deployment**, type **Web app**. *Execute as:* **Me**. *Who has access:*
   **Anyone**. Deploy, then allow access when Google asks (it's your own script, so
   choose *Advanced → Go to … (unsafe)* if it warns you).
4. Copy the **Web app URL** (it ends in `/exec`) into a repository secret named
   `FOOD_SHEET_URL` (**Settings → Secrets and variables → Actions**).
5. Run **Actions → Refresh dashboard → Run workflow**, or wait for the next run.

The sheet gets two tabs: `entries`, one row per thing you ate, and `meals`, the
options you added. You can read, sort and sum them in Sheets. Removed items stay
as rows marked `deleted = TRUE`, so your other devices learn about the removal.
Each device keeps its own copy too, so logging works offline and catches up when
you're back online. Meals logged on two phones at once are both kept.

The web app URL is the only key to the sheet. It reaches the page only inside
the encrypted dashboard data and never appears in this public repository. If you
change the script, use **Deploy → Manage deployments → Edit → New version** so the
URL stays the same.

## App database (optional)

The dashboard is becoming an app ([plan](docs/app-move.md)). With the
`APP_DATABASE_URL` secret set to a Postgres connection string, each refresh also
copies its data there. The dashboard itself doesn't change, and a failed copy
never stops it. On Supabase, use the **pooler** connection string: GitHub's
runners can't reach the direct one. The data in the database isn't encrypted with
your passphrase, so treat the connection string like a password.

## Run it locally

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
pytest
python -m fitapp --demo && python -m http.server -d site 8000      # demo at http://localhost:8000
# real data, no writes, readable JSON for debugging (never commit it):
DASHBOARD_PASSPHRASE=… GARMIN_TOKENS=… python -m fitapp --dry-run --plain /tmp/data.plain.json
```

## Good to know

- Garmin Connect and Google Keep are reached through unofficial libraries. If Garmin or Google change
  something, a run may fail until the library is updated. The dashboard keeps showing the last good data
  and marks it **Stale**.
- GitHub pauses scheduled workflows in public repositories after 60 days without any commits. If the
  dashboard stops updating, open **Actions → Refresh dashboard → Enable workflow**.
- The readiness call needs last night's data, so it happens on the first run after your watch syncs. To
  force a refresh, run the workflow from the Actions tab (the GitHub mobile app can do this too).
- Garmin's exercise library has its own names. Common lifts are mapped. Others upload with the name in the
  step note; map them under `overload.garmin_exercise_overrides`.
