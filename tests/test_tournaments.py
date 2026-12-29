

def test_a_tied_name_is_the_same_on_every_run():
    """Python shuffles sets differently in each process; the name must not follow."""
    import os
    import subprocess
    import sys
    code = ("from datetime import date; from fitapp.tournaments import _name; "
            "print(_name([{'name': f'Alpha Beta Gamma game {i}'} for i in range(3)], {}, date(2026, 5, 1)))")
    names = {subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                            env={**os.environ, "PYTHONHASHSEED": str(seed)}).stdout.strip() for seed in range(8)}
    assert names == {"Alpha 2026"}
