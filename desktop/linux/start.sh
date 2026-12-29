#!/bin/sh
# Started by the app's window in Windows (../src/wsl.ts): asks the user's own shell for what a new terminal would have, as shellEnv.ts does on a Mac.
Z7_HERE=$(cd "$(dirname "$0")" && pwd)
export Z7_HERE
cd "$HOME" || exit 1
exec "${SHELL:-/bin/bash}" -ilc 'exec sh "$Z7_HERE/run.sh"'
