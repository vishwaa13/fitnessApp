"""Fetch → analyse → act → publish."""

from __future__ import annotations

import json
import logging
import os
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from . import cache as cache_mod
from . import alcohol as alcohol_mod
from . import food, garmin_session, gymload, injury, mirror, overload, readiness, recovery, sleep, tournaments, weekly
from .crypto import encrypt_json
from .gymlog import Session, parse_drinks, parse_gym_log, parse_soreness, parse_tags_note
from .util import d, has_keyword

log = logging.getLogger(__name__)


def detect_home(activities: list[dict], cfg: dict) -> tuple[float, float] | None:
    home = (cfg.get("athlete") or {}).get("home")
    if home and home.get("lat") is not None:
        return (float(home["lat"]), float(home["lon"]))
    # Oldest first, so a tie doesn't depend on the order the activities were stored in.
    pts = Counter((round(a["lat"], 1), round(a["lon"], 1)) for a in sorted(activities, key=lambda a: a["start"])
                  if a.get("lat") is not None and a.get("lon") is not None)
    return pts.most_common(1)[0][0] if pts else None


def resolve_max_hr(cfg: dict, activities: list[dict], profile_max: float | None = None) -> float | None:
    configured = (cfg.get("athlete") or {}).get("max_hr")
    if configured:
        return float(configured)
    observed = max((a.get("max_hr") or 0 for a in activities), default=0)
    return float(max(observed, profile_max or 0)) or None


def protected_days(cfg: dict, upcoming_events: list[dict] | None = None) -> set[date]:
    """Days of upcoming events (config and calendar): never swap a hard session onto them."""
    ranges = [(m["start"], m.get("end") or m["start"]) for m in cfg["tournaments"].get("manual") or []]
    ranges += [(e["start"], e["end"]) for e in upcoming_events or []]
    days = set()
    for start, end in ranges:
        day = d(start)
        while day <= d(end):
            days.add(day)
            day += timedelta(days=1)
    return days


def _jsonable(value: Any) -> Any:
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, set):
        return sorted(_jsonable(v) for v in value)
    return value


def parse_sessions(gym_text: str | None, today: date, ov: dict) -> list[Session]:
    if not gym_text:
        return []
    return parse_gym_log(gym_text, today, ov["date_order"], ov["weight_unit"],
                         ov.get("set_format", "auto"), ov.get("aliases"))


CALENDAR_DAYS = 112   # 16 weeks of mornings for the Month tab


def _sets_text(sets: list[dict]) -> str:
    return ", ".join(f"{x['w']:g}×{x['r']}" if x["w"] else f"BW×{x['r']}" for x in sets)


def _days(today: date, daily: list[dict], activities: list[dict], sessions: list[Session],
          soreness: list[dict], tags: dict[date, set[str]], cfg: dict, n: int = 14,
          drinks: dict[str, dict] | None = None) -> list[dict]:
    """The last ``n`` mornings, each with why it got its colour, what you did that
    day, and what happened the day before (which usually explains the morning)."""
    by_date = {r["date"]: r for r in daily}
    acts: dict[str, list[dict]] = {}
    for a in activities:
        acts.setdefault(a["date"], []).append(a)
    gym: dict[str, list[Session]] = {}
    for s in sessions:
        gym.setdefault(s.date.isoformat(), []).append(s)

    def load(day: str) -> int:
        return round(sum(a.get("load") or 0 for a in acts.get(day, [])))

    drinks = drinks or {}

    def tag_names(day: str) -> list[str]:
        names = []
        for t in sorted(tags.get(d(day), ())):
            name = recovery.TAG_LABELS.get(t, t.replace("_", " ").capitalize())
            if t == "alcohol" and (drinks.get(day) or {}).get("types"):
                name += f" ({alcohol_mod.describe(drinks[day])})"
            names.append(name)
        return names

    out = []
    for k in range(n - 1, -1, -1):
        day = (today - timedelta(days=k)).isoformat()
        prev = (today - timedelta(days=k + 1)).isoformat()
        v = readiness.assess(by_date.get(day), [r for r in daily if r["date"] < day], cfg["readiness"]["thresholds"])
        out.append({
            "date": day, "status": v["status"], "summary": v["summary"],
            "signals": [{x: sg[x] for x in ("label", "level", "display", "detail")} for sg in v["signals"]],
            "activities": [{x: a.get(x) for x in ("name", "type", "start", "duration_min", "distance_km", "avg_hr",
                                                   "load", "load_estimated")} for a in acts.get(day, [])],
            "load": load(day),
            "gym": [{"name": e.name, "sets": _sets_text(e.sets)} for s in gym.get(day, []) for e in s.exercises],
            "notes": [n["text"] for s in gym.get(day, []) for n in s.notes]
                     + [f"{e['body_part'].capitalize()} " + (f"sore {e['score']:g}/5" if e["score"] else "fine")
                        for e in soreness if e["date"] == day]
                     + ([f"Alcohol: {alcohol_mod.describe(drinks[day])}"] if day in drinks else []),
            "before": {"date": prev, "load": load(prev), "tags": tag_names(prev),
                       "activities": [a.get("name") or a.get("type") for a in acts.get(prev, [])],
                       "gym": [e.name for s in gym.get(prev, []) for e in s.exercises]},
        })
    return out


def analyze(*, activities: list[dict], daily: list[dict], gym_text: str | None,
            manual_tags: dict[str, list[str]], cfg: dict, now: datetime,
            calendar_events: list[dict] | None, sources: dict[str, str],
            profile_max_hr: float | None = None,
            upcoming_events: list[dict] | None = None,
            soreness: list[dict] | None = None, drinks: dict[str, dict[str, float]] | None = None,
            food_url: str | None = None, logged_drinks: dict[str, dict[str, float]] | None = None) -> dict[str, Any]:
    today = now.date()
    activities = sorted((dict(a) for a in activities), key=lambda a: a["start"])
    daily = sorted(daily, key=lambda r: r["date"])
    home = detect_home(activities, cfg)
    max_hr = resolve_max_hr(cfg, activities, profile_max_hr)

    # Fill in a load for activities Garmin didn't score, so load totals add up.
    from .sources.garmin import estimate_load
    for a in activities:
        if a.get("load") is None:
            est = estimate_load(a.get("duration_min") or 0, a.get("avg_hr"), max_hr)
            if est is not None:
                a["load"], a["load_estimated"] = round(est), True

    tourneys = tournaments.build(activities, daily, cfg["tournaments"], home, max_hr, today)

    ov = cfg["overload"]
    sessions = parse_sessions(gym_text, today, ov)
    soreness = sorted((soreness or []) + [{"date": s.date.isoformat(), **e} for s in sessions for e in s.soreness],
                      key=lambda e: e["date"])
    sets = gymload.daily_sets(sessions, cfg["injury"])
    pain = injury.pain_reports(sessions, cfg["injury"], today, soreness, sets)
    plan = overload.build_plan(sessions, ov, today, pain, int(cfg["injury"]["break_days"]))
    plan["unparsed"] = [{"date": s.date.isoformat(), "lines": s.unparsed} for s in sessions[-10:] if s.unparsed]
    plan["recent_sessions"] = [s.to_dict() for s in sessions[-8:]][::-1]

    # Drinks logged on the Food tab make that evening an alcohol evening too.
    manual_tags = {k: list(v) for k, v in manual_tags.items()}
    for iso in logged_drinks or {}:
        manual_tags.setdefault(iso, []).append("alcohol")
    tags = recovery.evening_tags(daily, activities, tourneys, manual_tags, cfg["recovery"], home,
                                 cfg["injury"]["high_day_load"])
    rec = recovery.analyse(daily, tags, int(cfg["recovery"]["window_days"]), today)

    alcohol = {day for day, items in tags.items() if "alcohol" in items}
    evenings = alcohol_mod.evenings(daily, tags, drinks or {}, today, logged=logged_drinks)
    inj = injury.build(activities, daily, cfg["injury"], today,
                       injury.Signals(pain=pain, sets=sets, soreness=soreness, alcohol=alcohol))

    by_date = {r["date"]: r for r in daily}
    today_row = by_date.get(today.isoformat())
    previous = [r for r in daily if r["date"] < today.isoformat()]
    verdict = readiness.assess(today_row, previous, cfg["readiness"]["thresholds"])
    days = _days(today, daily, activities, sessions, soreness, tags, cfg, n=CALENDAR_DAYS, drinks=evenings)
    strip = days[-14:]
    weeks = weekly.build(today, days, daily, activities, {x.date.isoformat() for x in sessions if x.exercises},
                         sets, alcohol, inj.pop("flags_by_day"), float(cfg["injury"]["rest_day_load"]), drinks=evenings)

    protected = protected_days(cfg, upcoming_events)
    swaps: list[dict] = []
    week: list[dict] = []
    if calendar_events is not None:
        swaps = readiness.plan_swaps(calendar_events, verdict["status"], cfg["readiness"], now, protected)
        for ev in sorted(calendar_events, key=lambda e: str(e["start"])):
            kind = readiness.classify(ev, cfg["readiness"])
            if kind in {"hard", "protected", "light"} or ev.get("role"):
                week.append({"title": ev["title"], "start": ev["start"], "all_day": ev.get("all_day", False),
                             "kind": kind, "role": ev.get("role")})
    for a in swaps:
        a["status"] = "planned"

    recent = [{k: a.get(k) for k in ("id", "name", "type", "date", "start", "duration_min", "distance_km",
                                     "avg_hr", "max_hr", "load", "aerobic_te", "anaerobic_te")}
              for a in activities if d(a["date"]) >= today - timedelta(days=28)][::-1]

    return _jsonable({
        "generated_at": now.isoformat(timespec="minutes"),
        "today_date": today.isoformat(),
        "timezone": cfg["timezone"],
        "sources": sources,
        "athlete": {"max_hr": max_hr, "home_known": home is not None},
        "today": {**verdict, "date": today.isoformat(), "row": today_row, "strip": strip,
                  "mode": cfg["readiness"]["mode"], "calendar": calendar_events is not None,
                  "actions": swaps, "week": week},
        "tournaments": tourneys,
        "overload": plan,
        "recovery": {**rec, "bedtime": sleep.schedule(daily, today, 28, int(cfg["recovery"].get("late_bed_minutes", 60)))},
        "injury": inj,
        "calendar": {"days": days, "weeks": weeks},
        "alcohol": {"evenings": evenings, "months": alcohol_mod.months(evenings, today)},
        "recent_activities": recent,
        "events": upcoming_events or [],
        "food": food.settings(cfg, food_url),
    })


# --------------------------------------------------------------------------
# Real run
# --------------------------------------------------------------------------

def _write_outputs(data: dict, out_dir: Path, passphrase: str | None, plain_path: Path | None) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    if passphrase:
        (out_dir / "data.enc.json").write_text(json.dumps(encrypt_json(data, passphrase)))
    if plain_path:
        plain_path.parent.mkdir(parents=True, exist_ok=True)
        plain_path.write_text(json.dumps(data, indent=1))


@dataclass
class Refreshed:
    """One refresh: what the screens show, and what it read along the way."""
    data: dict
    garmin: Any
    food_log: dict
    gym_text: str | None


def run(cfg: dict, out_dir: Path, cache_path: Path, *, dry_run: bool = False,
        plain_path: Path | None = None, now: datetime | None = None) -> dict:
    """The dashboard's refresh: state from the encrypted cache, output to the GitHub Pages site."""
    passphrase = os.getenv("DASHBOARD_PASSPHRASE")
    if not passphrase and not plain_path:
        raise SystemExit("DASHBOARD_PASSPHRASE is not set. Refusing to publish unencrypted health data.")
    state = cache_mod.load(cache_path, passphrase) if passphrase else {}
    app_db = "" if dry_run else os.getenv("APP_DATABASE_URL", "").strip()
    # Once the app does the writing, this refresh only reads, until the app goes quiet for a day.
    standing_down = bool(app_db) and mirror.app_is_writer(app_db, state)
    done = refresh(cfg, state, now=now, dry_run=dry_run or standing_down)
    data, garmin = done.data, done.garmin

    _write_outputs(data, out_dir, passphrase, plain_path)
    # A login for the Garmin MCP server in Claude Code sessions (optional).
    session_key = os.getenv("GARMIN_SESSION_KEY", "").strip()
    if session_key and garmin is not None and garmin.api is not None:
        try:
            garmin_session.publish(garmin, out_dir, session_key)
        except Exception as exc:  # noqa: BLE001 - never let this stop the dashboard
            log.error("Garmin session not published: %s", type(exc).__name__)
    if passphrase:
        cache_mod.save(cache_path, state, passphrase)
    # Last, once the dashboard and its state are safely written: the app's database (optional).
    if app_db and not standing_down:
        mirror.copy(app_db, data, state, done.food_log, {"gym logs": done.gym_text})
    log.info("Done: %s, %d Garmin calls", ", ".join(f"{k}={v}" for k, v in data["sources"].items()),
             garmin.total_calls if garmin else 0)
    return data

def refresh(cfg: dict, state: dict, *, now: datetime | None = None, dry_run: bool = False) -> Refreshed:
    """Fetch, analyse and act. ``state`` is what it remembers between runs and is updated in
    place; where that lives, and where the result goes, is up to the caller. With ``dry_run``
    it only reads: nothing changes on Garmin or in the calendar."""
    from .sources.garmin import GarminSource
    from .sources.gcal import CalendarSource
    from .sources.keep import KeepSource

    tz = ZoneInfo(cfg["timezone"])
    now = now or datetime.now(tz)
    today = now.date()
    sources: dict[str, str] = {}

    # --- Garmin -----------------------------------------------------------
    garmin = GarminSource(state)
    since = today - timedelta(days=int(cfg["history_days"]))
    profile_max = None
    try:
        garmin.connect()
        garmin.activities(since - timedelta(days=60), today)  # extra margin for chronic load
        garmin.daily(since, today)
        profile_max = garmin.max_hr()
        sources["garmin"] = "ok"
    except Exception as exc:  # noqa: BLE001
        log.error("Garmin failed: %s", type(exc).__name__)
        sources["garmin"] = f"error: {type(exc).__name__}"
        if not state.get("activities"):
            garmin = None
    if garmin is not None:
        # Which connection did what: the official API (reads) and the login (readiness, drinks, writes).
        sources["garmin_api"] = garmin.status["api"]
        sources["garmin_login"] = garmin.status["login"]
    activities = list((state.get("activities") or {}).values())
    daily = list((state.get("daily") or {}).values())

    # --- Keep ---------------------------------------------------------------
    gym_text, manual_tags, soreness, note_drinks = None, {}, [], {}
    keep = KeepSource()
    if keep.configured:
        try:
            gym_text = keep.notes_text(cfg["overload"]["keep_note_title"])
            tags_text = keep.notes_text(cfg["recovery"]["keep_tags_note_title"])
            manual_tags = parse_tags_note(tags_text, today, cfg["overload"]["date_order"]) if tags_text else {}
            soreness = parse_soreness(tags_text, today, cfg["overload"]["date_order"]) if tags_text else []
            note_drinks = parse_drinks(tags_text, today, cfg["overload"]["date_order"]) if tags_text else {}
            sources["keep"] = "ok" if gym_text else "note not found"
        except Exception as exc:  # noqa: BLE001
            log.error("Keep failed: %s", type(exc).__name__)
            sources["keep"] = f"error: {type(exc).__name__}"
    else:
        sources["keep"] = "not configured"

    # --- Calendar -------------------------------------------------------------
    cal = CalendarSource(cfg["readiness"].get("calendar_id"), cfg["timezone"])
    events = None
    if cal.configured:
        try:
            events = cal.events(today, int(cfg["readiness"]["look_ahead_days"]) + 1)
            sources["calendar"] = "ok"
        except Exception as exc:  # noqa: BLE001
            from .sources.gcal import describe_error
            reason = describe_error(exc)
            log.error("Calendar failed: %s", reason)
            sources["calendar"] = f"error: {reason}"
    else:
        sources["calendar"] = "not configured"

    # --- Food sheet: just check it answers; the site reads and writes it --------
    food_url = os.getenv("FOOD_SHEET_URL", "").strip()
    logged_drinks: dict[str, dict[str, float]] = {}
    food_log: dict = {}
    if food_url:
        if food.settings(cfg, food_url)["store"]["url"]:
            sources["food_sheet"], counts, food_log = food.check_sheet(food_url)
            logged_drinks = food.drinks_by_day(food_log)
            log.info("Food sheet: %s%s", sources["food_sheet"],
                     f", {counts['entries']} entries, {counts['options']} added options" if counts else "")
        else:
            sources["food_sheet"] = "error: FOOD_SHEET_URL isn't an Apps Script web app URL (script.google.com/macros/s/.../exec)"
            log.error("Food sheet: %s", sources["food_sheet"])

    # --- Upcoming events and flights, located with Gemini (or Claude) + web search -
    from .events import attach_flights, enrich, flights, select
    from .sources.event_lookup import EventLookup
    from .sources.gemini_lookup import GeminiLookup

    horizon: list[dict] = []
    if events is not None:
        try:
            horizon = cal.events(today, int(cfg["events"]["look_ahead_days"]))
        except Exception as exc:  # noqa: BLE001
            from .sources.gcal import describe_error
            log.error("Calendar (events) failed: %s", describe_error(exc))
            horizon = events
    chosen = select(horizon, cfg["events"]["keywords"], cfg["tournaments"].get("manual"), today)
    # Free Gemini (GEMINI_API_CODE) first; Claude only if its key is set instead.
    finder = None
    for name, candidate in (("gemini", GeminiLookup(models=cfg["events"].get("gemini_models"))),
                            ("claude", EventLookup())):
        if candidate.configured:
            finder = candidate
            sources["event_lookup"] = name
            break
    upcoming = enrich(chosen, state.setdefault("event_info", {}),
                      finder.lookup if finder else None, detect_home(activities, cfg), today)
    trip_flights = flights(horizon, today)
    upcoming, other_flights = attach_flights(upcoming, trip_flights)
    log.info("Events: %d upcoming, %d flights (%d calendar entries read, %d created from Gmail)",
             len(upcoming), len(trip_flights), len(horizon),
             sum(1 for e in horizon if e.get("type") == "fromGmail"))

    data = analyze(activities=activities, daily=daily, gym_text=gym_text, manual_tags=manual_tags,
                   cfg=cfg, now=now, calendar_events=events, sources=sources, profile_max_hr=profile_max,
                   upcoming_events=upcoming, soreness=soreness, drinks=note_drinks,
                   food_url=food_url, logged_drinks=logged_drinks)
    data["travel"] = other_flights
    if garmin is not None and garmin.lifestyle_sample:
        data["garmin_lifestyle_sample"] = garmin.lifestyle_sample
    if gym_text:
        ov_out = data["overload"]
        # The repo's Actions logs are public: counts only, no health details.
        log.info("Gym log: %d sessions, %d unreadable lines", ov_out["sessions_logged"],
                 sum(len(u["lines"]) for u in ov_out["unparsed"]))
        last = ov_out.get("last_time") or []
        log.info("Last time card: %d lifts, %d main, %d compound", len(last), sum(1 for x in last if x["main"]),
                 sum(1 for x in last if x["compound"]))

    # --- Act: calendar swaps ------------------------------------------------
    mode = cfg["readiness"]["mode"]
    done_today = (state.get("swaps") or {}).get(today.isoformat())
    actions = data["today"]["actions"]
    if done_today:
        data["today"]["actions"] = done_today
    elif actions and mode == "apply" and not dry_run and events is not None:
        reason = "; ".join(f"{s['label']} {s['display']}" for s in data["today"]["signals"] if s["level"] == "red")
        raw = readiness.plan_swaps(events, data["today"]["status"], cfg["readiness"], now,
                                   protected_days(cfg, upcoming))
        for plan_item, shown in zip(raw, actions):
            try:
                cal.apply_swap(plan_item, f"Readiness red ({reason})")
                shown["status"] = "applied"
            except Exception as exc:  # noqa: BLE001
                log.error("Swap failed: %s", type(exc).__name__)
                shown["status"] = f"failed: {type(exc).__name__}"
        state.setdefault("swaps", {})[today.isoformat()] = actions
    elif actions:
        for a in actions:
            a["status"] = "suggested"

    # --- Act: Garmin workouts and activity descriptions -----------------------
    ov = cfg["overload"]
    gstate = state.setdefault("workouts", {})
    for t in data["overload"]["templates"]:
        t["garmin_status"] = "not uploaded"
    if garmin and garmin.can_write and not dry_run:
        if ov["upload_to_garmin"]:
            next_gym_day = _next_gym_day(events, cfg, today)
            for t in data["overload"]["templates"]:
                workout = overload.build_garmin_workout(t, int(ov["rest_seconds"]))
                h = overload.workout_hash(workout)
                prev = gstate.get(t["id"]) or {}
                try:
                    if prev.get("hash") != h or not prev.get("workout_id"):
                        wid = garmin.replace_workout(workout)
                        prev = {"workout_id": wid, "hash": h}
                    t["garmin_status"] = "uploaded"
                    t["garmin_workout_id"] = prev.get("workout_id")
                    if (t["up_next"] and ov["schedule_on_calendar"] and next_gym_day and prev.get("workout_id")
                            and prev.get("scheduled") != next_gym_day.isoformat()):
                        garmin.schedule(prev["workout_id"], next_gym_day)
                        prev["scheduled"] = next_gym_day.isoformat()
                    t["scheduled_for"] = prev.get("scheduled")
                    gstate[t["id"]] = prev
                except Exception as exc:  # noqa: BLE001
                    log.error("Workout upload failed: %s", type(exc).__name__)
                    t["garmin_status"] = f"failed: {type(exc).__name__}"
        if ov["write_activity_descriptions"] and gym_text:
            data["overload"]["descriptions_written"] = _write_descriptions(garmin, activities, gym_text, cfg, today, state)
    elif ov["upload_to_garmin"]:
        # Only reading: say what is on the watch already.
        for t in data["overload"]["templates"]:
            prev = gstate.get(t["id"]) or {}
            if prev.get("workout_id") and prev.get("hash") == overload.workout_hash(
                    overload.build_garmin_workout(t, int(ov["rest_seconds"]))):
                t.update(garmin_status="uploaded", garmin_workout_id=prev["workout_id"], scheduled_for=prev.get("scheduled"))
    if garmin is not None:
        garmin.save_tokens()      # also when only reading: Garmin may have renewed the login on the way
    return Refreshed(data=data, garmin=garmin, food_log=food_log, gym_text=gym_text)


def _next_gym_day(events: list[dict] | None, cfg: dict, today: date) -> date | None:
    if not events:
        return None
    for ev in sorted(events, key=lambda e: str(e["start"])):
        start = ev["start"]
        day = start.date() if isinstance(start, datetime) else start
        if day >= today and has_keyword(ev["title"], ["gym", "strength", "lift", "lifting", "weights",
                                                       "lower", "upper", "legs", "push", "pull"]):
            return day
    return None


def _write_descriptions(garmin, activities: list[dict], gym_text: str, cfg: dict, today: date,
                        state: dict) -> int:
    ov = cfg["overload"]
    sessions = parse_sessions(gym_text, today, ov)
    by_date: dict[str, list[Session]] = {}
    for s in sessions:
        by_date.setdefault(s.date.isoformat(), []).append(s)
    written = state.setdefault("descriptions", {})
    count = 0
    for a in activities:
        if a.get("type") not in {"strength_training", "indoor_cardio", "hiit"}:
            continue
        if d(a["date"]) < today - timedelta(days=10) or a["date"] not in by_date:
            continue
        session = by_date[a["date"]][-1]
        text = overload.activity_description(session)
        if written.get(str(a["id"])) == text:
            continue
        current = garmin.activity_description(a["id"])
        if current and not overload.is_ours(current):
            written[str(a["id"])] = text  # you wrote your own description; leave it alone
            continue
        try:
            garmin.set_description(a["id"], text)
            written[str(a["id"])] = text
            count += 1
        except Exception as exc:  # noqa: BLE001
            log.error("Description write failed: %s", type(exc).__name__)
    return count
