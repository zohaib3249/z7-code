# The app with everything around it made up

For looking at the pages and pressing every button without touching GitHub, Jira, Slack, Google or Claude.

```
pnpm try                   start; the first time it builds its data (10 seconds)
pnpm try restart           stop and start all; "pnpm try restart backend" only that part, after a change in backend/
pnpm try stop
pnpm try fresh             throw its data away and build it new
```

Page: http://127.0.0.1:5310. Changes in `frontend/` show at once. It keeps running after the terminal is closed.
Data and logs are in `~/.z7-code-dev/try/`: `backend.log`, `data/` (the app's own), `home/Work/` (repos on this
"computer"), `hub/` (repos on the made-up GitHub).

| Part | Port | Sign-in (already done) |
|---|---|---|
| backend | 4310 | |
| page | 5310 | |
| git | 4395 | |
| jira | 4777 | `http://localhost:4777`, `me@acme.test`, `good-token` |
| slack | 4778 | `xoxp-good-token` |
| postgres | 5439 | `postgres`, `shop-secret`; only where Postgres 16 is installed |
| google | 4779 | `1234-abc.apps.googleusercontent.com`, `GOCSPX-good-secret` |

On the page Databases: "Shop (SQLite)", "Shop" (asks before a change) and "Shop live" (production, only reads). For a new one
through Kubernetes there is the made-up cluster `shop-dev` (`cluster/cluster.json`): namespace `shop`, deployment `api` or
service `postgres`. The real `kubectl` is never started.

On the page Servers: `staging` can be connected (the made-up server is this Mac's own sshd on port 4322, with throw-away keys and made-up answers of
Linux programs, `sshd.ts`); the others can't be reached. Its terminal is a real shell of yours: what you type there really happens. The password
for its rights is in `backend/src/servers/test/fakeLinux.ts`. The clusters come from `backend/src/servers/test/fakeClusters.ts`.

This Mac's battery, network and disk are not read either, and it is not kept awake. To see such a state, write
`computer.json` into the data folder; it counts within a minute (offline: 12 seconds):
`{"power": {"percent": 12, "onPower": false, "lowPower": true}, "pressure": 1, "free": 84000000000, "addresses": "", "reach": false}`.
`addresses` empty = no network, `pressure` 4 = really short of memory (1 is fine), `free` in bytes.

A plugin to add under Settings, Plugins: the folder `dev/world/acme/word-tools`, with a script for agents, `/words` and a setting
(`docs/plugins.md`).

There is always a newer version to get (9.0.0, not a real one).

A new chat in `web-app` has seven sessions of Claude Code from the terminal to go on with (`sessions.ts`): one with a picture
and a helper, a long one, and one whose folder is gone.

## A real Claude on made-up servers

`node dev/realAgent.ts` lets a real Claude work with a server, a cluster, Docker and a repo's workflows, all of them made up and thrown away
afterwards, and says what went wrong. One alone: `docker`, `server`, `cluster` or `workflows`; `feature`, `bug` and the larger `big` are real jobs with a hidden check, to compare before and after a change of the prompts. It uses your own sign-in and some of its limit.

## What the made-up Claude does

It looks at the words of the message (`backend/src/test/fakeClaudeCli.mjs`). Anything else it repeats.

| Write | You get |
|---|---|
| anything, in Detail | a full plan; again: a plan with one step more; with "small": a short one; with "empty": a plan without steps |
| `quieter` | the button of `index.html` changes |
| `brainstorm` | two questions |
| `add an export` | files change, a helper, something to allow, a question |
| `auto demo` in Auto, also `with failing tests`, `with a question`, `plan first` | the whole way to a pull request |
| `start agents` (in Debug) | two agents work for half a minute; write to one or stop it |
| `nested agents`, also `nested agents, also in api-server`; `40 agents` | agents that start others for a minute (the real ones can't), with api-server added; so many, a few at a time |
| `both repos` in a chat on web-app, also `three repos` | a change there and one in api-server, by the same agent; one in billing too |
| `demo` | one of everything the chat can show |
| `high level design`, `low level design`, `make a dashboard`, `write a document`, `draw a diagram`, `make a table`, `a picture`, `some code`, `plain page`, `broken page` | an artifact (`world/artifacts.json`) |
| on Databases, after "Let it read": anything; `delete` or `remove`; `(no answer)` | two statements and an answer; one that is refused and then written down; none, to press Stop |
| `do: accept all and commit`, `do: accept all except the csv and commit`, `do: open a pull request into main`, `do: merge 277 when green`, `do: make an automation`, `do: add mcp`, `do: move ticket APP-133 to In Review`, `do: start a chat in api-server about X`, `do: rename to X`, `do: remember that X`, `do: show limits`, or steps as JSON: `do: [{"do":"push"}]` | a card that really runs when pressed; small ones run at once |
| `do: look changes` (or another name of its list) | what the app tells Claude |
| `what were you given` | all of it as JSON: instructions, helpers, tools, and what each may use. `node dev/check.ts` does this for every kind of chat and prints tables; it ends with 1 when something is not connected |
| `may I: [{"tool":"Bash","input":{"command":"git push origin main"},"agent":"coder"}]` | what the guardrails say to it; nothing is done. Without `agent` the main one asks |
| `mcp: notes search_notes {"query":"x"}` | a real call of a tool of an MCP server you added. Two to try: `node` with `backend/src/test/fakeToolServer.mjs`, or that file with `http 4391` for `http://127.0.0.1:4391/mcp` with `Authorization: Bearer good` |
| `own: agree {"question":"Which rows?","answer":"All","by":"you","why":"It is what the page shows"}` | a real call of one of the app's own tools, by its name; this one is in Decisions then |
| `slow one two three`, `hang`, `die`, `used up`, `too expensive` | a slow answer, none, a crash, the usage limit, stopped for using far more than usual |

On the page Limits 38% of the 5-hour limit and 61% of the week are used. For other numbers start the backend with
`FAKE_CLAUDE_USAGE=/a/file.json`: `{"rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":92,"resets_at":"2026-12-23T16:10:00Z"}}}`.
It is read again each time Claude is asked; `null` = no answer.

## Changing the made-up world

- **For good:** `world/owner/name/` is a repo, `world/owner/name@branch/` what a branch has different (`x.append` adds lines to
  `x`, `x.replace` swaps its first line for its second), `world/pulls.json` and `world/tickets.json` the rest.
  `sent` of a pull request = what was pushed before its last commit (`replaces` = a force push, `lost` = GitHub forgot it);
  `world/branches.json` = branches without one (`here` = only on this computer). Then `pnpm try fresh`.
- **While it runs, GitHub:** edit `~/.z7-code-dev/try/gh.json` (what each field means stands in `backend/src/test/fakePulls.mjs`).
  Give the pull request a new `updatedAt`, then press "Look now" on Automations. Changes, pushes and merges are real, in `hub/`.
- **While it runs, Jira** (forgotten when it stops):
  `curl -d '{"key":"APP-150","summary":"New one","text":"What to do"}' http://127.0.0.1:4777/test/add`,
  `…/test/say -d '{"key":"APP-150","text":"can you look?","mention":true}'`, `…/test/set -d '{"key":"APP-150","status":"Done"}'`

## Pictures

```
node dev/shot.mjs http://127.0.0.1:5310 "path|name|width|height|light or dark|optional js"
```

Writes `<name>.png` into the folder you are in, with the Chrome of this computer. The js can click things; it must not contain `|`.
