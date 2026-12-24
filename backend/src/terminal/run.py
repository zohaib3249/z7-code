"""Runs one hook of the skills repo for Claude Code: the copy the user said yes to in Z7 Code.

Whatever is missing or breaks, Claude Code goes on as if there were no hook.
"""
import json
import os
import runpy
import sys
from pathlib import Path


def main():
    # A chat of Z7 Code brings its own rules and checks.
    if os.environ.get("Z7_AGENT_CHAT") or len(sys.argv) < 2:
        return
    here = Path(__file__).resolve().parent
    script = here / "scripts" / Path(sys.argv[1]).name
    root = Path(json.loads((here / "state.json").read_text(encoding="utf-8"))["root"])
    if not script.is_file() or not root.is_dir():
        return
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(script.parent))
    try:
        import common
        # The scripts are a copy; what they read is in the skills repo.
        common.ROOT = root
    except ImportError:
        pass
    sys.argv = [str(script)]
    runpy.run_path(str(script), run_name="__main__")


try:
    main()
except Exception:
    pass
