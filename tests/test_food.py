"""Food tab settings: meal options, targets and where the site saves the log."""

from fitapp import food
from fitapp.config import load_config


def test_meals_get_stable_ids_and_bad_rows_are_dropped():
    cfg = {"food": {"meals": [{"name": "Skyr + whey", "kcal": 245, "protein": 44, "slots": ["snacks", "brunch"]},
                              {"name": "Skyr + whey", "kcal": 300},          # same id: first wins
                              {"name": "", "kcal": 100}, {"name": "No kcal"},
                              {"name": "Toast", "kcal": "180"}],
                    "targets": {"kcal": [3100, 2850], "protein": 200}}}
    out = food.settings(cfg)
    assert [(m["id"], m["kcal"], m["protein"], m["slots"]) for m in out["meals"]] == [
        ("d-skyr-whey", 245, 44, ["snacks"]), ("d-toast", 180, 0, ["misc"])]   # unknown slot dropped; none -> misc
    assert out["targets"] == {"kcal": [2850, 3100], "protein": [200, 200]}
    assert out["store"] == {"url": ""}


def test_sheet_url_comes_from_the_secret_and_never_reaches_the_public_demo(monkeypatch):
    url = "https://script.google.com/macros/s/AKfy-test/exec"
    assert food.settings({}, f" {url}\n")["store"]["url"] == url
    assert food.settings({}, "https://evil.example/exec")["store"]["url"] == ""      # only Apps Script web apps
    from fitapp import demo
    monkeypatch.setenv("FOOD_SHEET_URL", url)
    assert demo.build(load_config())["food"]["store"]["url"] == ""


def test_config_defaults_add_up_to_the_planned_day():
    out = food.settings(load_config())
    by_slot = {slot: {m["name"]: m for m in out["meals"] if slot in m["slots"]} for slot in food.SLOTS}
    assert list(by_slot["breakfast"]) == ["Granola (150 g) + milk"]
    assert by_slot["dinner"] == by_slot["lunch"] and by_slot["misc"] == {}
    assert list(by_slot["snacks"]) == ["Skyr bowl (skyr + whey)"]          # unused snacks cleared out
    granola, skyr = by_slot["breakfast"]["Granola (150 g) + milk"], by_slot["snacks"]["Skyr bowl (skyr + whey)"]
    thigh, breast = by_slot["lunch"]["Potato meal (chicken thigh)"], by_slot["lunch"]["Potato meal (chicken breast)"]
    # 250 g potatoes instead of 330 g: 80 g x 0.77 kcal/g ~ 62 kcal and ~1.5 g protein less per meal.
    assert (1040 - thigh["kcal"], 935 - breast["kcal"]) == (60, 60) and (58 - thigh["protein"], 67 - breast["protein"]) == (2, 2)
    thigh_day = granola["kcal"] + 2 * thigh["kcal"] + skyr["kcal"]
    breast_protein = granola["protein"] + 2 * breast["protein"] + skyr["protein"]
    assert (thigh_day, breast_protein) == (2955, 214)
    assert out["targets"] == {"kcal": [2500, 2500], "protein": [150, 150]}   # a single number per day


class _Resp:
    def __init__(self, body=None, text=None, status=200):
        self.body, self.status_code = body, status

    def json(self):
        if self.body is None:
            raise ValueError("not json")
        return self.body


def test_sheet_check_counts_live_rows_and_explains_failures():
    import requests
    url = "https://script.google.com/macros/s/AKfy-test/exec"
    ok = {"ok": True, "entries": {"a": {"id": "a"}, "b": {"id": "b", "deleted": True}}, "meals": {"m": {"id": "m"}}}
    assert food.check_sheet(url, get=lambda u, timeout: _Resp(ok)) == ("ok", {"entries": 1, "options": 1}, ok)
    status, counts, log = food.check_sheet(url, get=lambda u, timeout: _Resp(None))       # Google's sign-in page
    assert status.startswith("error: not JSON") and "Anyone" in status and counts == {} and log == {}
    assert food.check_sheet(url, get=lambda u, timeout: _Resp({"ok": False, "error": "That wasn't JSON."}))[0] == "error: That wasn't JSON."

    def boom(u, timeout):
        raise requests.ConnectionError("no route")
    assert food.check_sheet(url, get=boom)[0] == "error: ConnectionError"


def test_drinks_logged_under_alcohol_are_counted_by_day_and_type():
    log = {"entries": {
        "1": {"date": "2026-11-06", "slot": "alcohol", "name": "Beer (33 cl)", "kcal": 140},
        "2": {"date": "2026-11-06", "slot": "alcohol", "name": "Beer (33 cl)", "kcal": 140},
        "3": {"date": "2026-11-06", "slot": "alcohol", "name": "Gin & tonic", "kcal": 170},
        "4": {"date": "2026-11-06", "slot": "alcohol", "name": "Beer (33 cl)", "kcal": 140, "deleted": True},   # removed
        "5": {"date": "2026-11-07", "slot": "alcohol", "name": "Glass of rosé", "kcal": 125, "drinks": 2},
        "6": {"date": "2026-11-06", "slot": "snacks", "name": "Kakaomælk (200 ml)", "kcal": 140},           # not alcohol
    }}
    assert food.drinks_by_day(log) == {"2026-11-06": {"beer": 2, "cocktail": 1}, "2026-11-07": {"wine": 2}}
    assert food.drinks_by_day({}) == {}
    kinds = {n: food.drink_type(n) for n in ["Beer (33 cl)", "Carlsberg øl", "IPA", "Wine (15 cl glass)", "Prosecco",
                                             "Spirit (4 cl shot)", "Vodka shot", "Snaps", "Cocktail", "Mojito", "Cider (33 cl)", "Mead"]}
    assert kinds == {"Beer (33 cl)": "beer", "Carlsberg øl": "beer", "IPA": "beer", "Wine (15 cl glass)": "wine", "Prosecco": "wine",
                     "Spirit (4 cl shot)": "spirit", "Vodka shot": "spirit", "Snaps": "spirit", "Cocktail": "cocktail",
                     "Mojito": "cocktail", "Cider (33 cl)": "cider", "Mead": "other"}


def test_alcohol_section_has_the_default_drinks():
    out = food.settings(load_config())
    drinks = {m["name"]: m["kcal"] for m in out["meals"] if "alcohol" in m["slots"]}
    assert drinks == {"Beer (33 cl)": 140, "Wine (15 cl glass)": 125, "Spirit (4 cl shot)": 95, "Cocktail": 200, "Cider (33 cl)": 150}
