"""SessionStart: print the rules of the repo the session is in."""
from pathlib import Path

from common import ROOT, read_input

rules = ROOT / "repos" / Path(read_input().get("cwd", "")).name / "rules.md"
if rules.is_file():
    print(rules.read_text(encoding="utf-8"))
