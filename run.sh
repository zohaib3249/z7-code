#!/bin/bash
# Runs all of Z7 Code from this folder, on one port:
#   ./run.sh          gets what is needed, builds the page, starts it anew
#   ./run.sh stop     stops it
#   ./run.sh log      what it says while it runs
# Another port or folder for the chats: write them into run.local beside this file, for example
#   Z7_PORT=5400
#   Z7_HOME=$HOME/my-chats
set -euo pipefail
cd "$(dirname "$0")"
HERE=$(pwd -P)
set -a
[ -f run.local ] && . ./run.local
set +a
export Z7_PORT=${Z7_PORT:-4310} Z7_PAGE="$HERE/frontend/dist"
KEPT="$HERE/node_modules/.z7-run"
URL="http://127.0.0.1:$Z7_PORT"
say() { printf '%s\n' "$*"; }
need() { command -v "$1" >/dev/null || { say "$2"; exit 1; }; }

# Only a program that was started from this folder.
ours() { local p; p=$(cat "$KEPT/pid" 2>/dev/null) && [ -n "$p" ] && lsof -a -p "$p" -d cwd -Fn 2>/dev/null | grep -qx "n$HERE/backend" && echo "$p"; }
stop() {
  local p; p=$(ours) || return 0
  kill "$p"
  for _ in $(seq 60); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
  if kill -0 "$p" 2>/dev/null; then say "Z7 Code does not stop. Look at what it says with: ./run.sh log"; exit 1; fi
  rm -f "$KEPT/pid"
}

case "${1:-start}" in
  stop) stop; say "Z7 Code is stopped."; exit ;;
  log) tail -n 60 -f "$KEPT/log"; exit ;;
  start) ;;
  *) say "Use ./run.sh, ./run.sh stop or ./run.sh log"; exit 1 ;;
esac

need node "Node is missing. Install version 26 from nodejs.org, then run this again."
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 26 ] || { say "This needs Node 26 or newer, and here is $(node -v). Install it from nodejs.org, then run this again."; exit 1; }
need pnpm "pnpm is missing. Install it with: npm install -g pnpm@9"
say "1/3  packages"
pnpm install --frozen-lockfile --silent
mkdir -p "$KEPT"
if command -v go >/dev/null; then
  [ remote/bin/z7-remote -nt remote/go.sum ] && [ -z "$(find remote -name '*.go' -newer remote/bin/z7-remote | head -1)" ] || node remote/build.ts
elif [ ! -x remote/bin/z7-remote ]; then
  say "     Without the part for your phone: it needs Go (brew install go)."
fi
say "2/3  the page"
pnpm --silent --filter @z7/frontend exec vite build --logLevel error
say "3/3  starting"
stop
if lsof -nP -iTCP:"$Z7_PORT" -sTCP:LISTEN >/dev/null; then say "Another program uses port $Z7_PORT. Close it, or write another Z7_PORT into run.local."; exit 1; fi
cd backend
nohup node --experimental-strip-types src/index.ts >"$KEPT/log" 2>&1 </dev/null &
echo $! >"$KEPT/pid"
for _ in $(seq 60); do
  curl -fs -m 2 -o /dev/null "$URL/api/health" && { say "Z7 Code runs: $URL"; exit 0; }
  kill -0 "$(cat "$KEPT/pid")" 2>/dev/null || break
  sleep 0.5
done
say "Z7 Code did not start. This is what it said:"
tail -n 20 "$KEPT/log"
exit 1
