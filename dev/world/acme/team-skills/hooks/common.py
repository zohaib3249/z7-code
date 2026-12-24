"""Helpers shared by the hooks."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read_input():
    return json.load(sys.stdin)
