"""PreToolUse: stop a push to main."""
import json

from common import read_input

command = read_input().get("tool_input", {}).get("command", "")
if "git push" in command and "main" in command.split():
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "main is shared. Push a branch."}}))
