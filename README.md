# Z7 Code

Work on your repos with a team of Claude agents, in a page on your own computer. You write what you want. A **lead agent** reads
which repos belong together and what your team's rules say, then starts the agents and skills the job needs: one that plans,
one that writes code, one that finds the cause of a mistake, one that designs pages, one that tests, one that reviews. You decide where it stops for you.

## You need

- A Mac. The protection around agents only works there; elsewhere agents start only with `Z7_WITHOUT_LOCK=1`.
- Node 26 (the version it is made and tested with), pnpm 9 and git.
- `gh`, GitHub's own program. Signing in can be done in the app.
- Claude Code, signed in: run `claude` in a terminal once.

## Start

```
pnpm install
pnpm start
```

`pnpm start` builds the pages first (a few seconds), so they open fast. While you change the app itself use `pnpm dev`: slower to open,
but every change shows at once.

**All in one, in the background:** `./run.sh` gets the packages, builds and starts everything on one port, http://127.0.0.1:4310. `./run.sh stop`
stops it, `./run.sh log` shows what it says. Another port goes into a file `run.local`: `Z7_PORT=5400`.

With `pnpm start` open http://127.0.0.1:5310. The first page asks which GitHub accounts to show, where to put repos (the working folder) and,
if you have one, for your team's skills repo.

**As a Mac app:** `pnpm app:build` makes `desktop/dist/Z7 Code.app`, with a window of its own and the same chats. See
[desktop/README.md](desktop/README.md).

## First steps

1. Pick a repo on the left, or **No repo, just chat**. A repo that is only on GitHub is cloned when you send the first message, not before.
2. Pick where to work: **In your folder**, or **New branch**, which gets its own folder so your files are left alone.
3. Write what you want and press Enter.
4. When an agent needs you, it asks in the chat. Everything that waits for you is also in the **Inbox**.

## Chats and modes

| Mode | What happens |
|---|---|
| Auto | The lead decides: answer, ask, plan or code. A change on a branch goes on to tests, review, pull request and its checks |
| Brainstorm | Claude asks questions first. No file changes |
| Plan | A plan with steps and files. Comment on a line, edit it, then **Start coding**. No file changes before that |
| Code | Claude changes files right away |
| UI | The same, with your page running beside the chat. Click something in it to comment on it |

In Auto, "Stop for me" says when it waits: only when needed, for the plan, or before the pull request. In your own folder Auto
ends after the tests and sends nothing.

Beside the chat are the plan, decisions, changes, preview, files, pull request and artifacts. The big tab **Code** is an editor
with search, commits and a terminal.

Small things that save time:

- **Search** in the left bar also looks inside all messages and takes you to the place.
- **Saved messages:** press the bookmark under a message you write often, then pick it with `/`.
- **After each job** a few lines say what was tested, what was not, and which file to look at first.
- **Remember:** when you correct an agent, it can ask to keep that as a rule for the repo. Nothing is kept before you press Remember.

## Skills repo

A git repo with what your team wants agents to know. Choose it in Settings; without one everything else still works.

```
global/rules/*.md                  rules for every repo
global/skills/<name>/SKILL.md      how to do one kind of work
global/skills/agents/<name>/agent.md
repos/<repo>/                      named like the repo on GitHub
  repo.yml                         what it shares with other repos, and which of the global skills it gets (all when it has no list)
  index.md, overview.md, rules.md  every agent in this repo reads these
  <topic>.md                       read when it is needed; index.md says when
  skills/, agents/                 only for this repo
```

One of the folders `global` and `repos` is enough. `repo.yml` is how the lead knows which repos are connected:

```yaml
name: web-app
github: acme/web-app
summary: The website where customers see their weekly report.
skills:
  - release                        # from global/skills
connections:
  - id: api:api-server/reports     # the other repo uses the same id
    direction: in                  # in, out or both
    what: The rows of the weekly report
    config: API_URL                # the setting that holds its address or name
    evidence: [src/page.ts:1]
```

The page **Skills repo** draws this as a map. **Skills** shows the agents, rules and guardrails, and lets you change them.
A repo can also have its own in `.code/agents`, `.code/skills` and `.code/rules`.

## Inbox and automations

The Inbox has what is new for you, and in the tabs **Tickets** and **GitHub** all you are part of. Pick a ticket or pull request to see what happened and what to do.

- **Jira** › board › ticket: read it, move it, comment, or start a chat for it.
- **GitHub** › repo › pull request. **Reviews** are here too: under "Waiting for your review", or paste a link. An agent reads
  the change, explains it and drafts comments. You approve or ask for changes; it appears on GitHub in your name.
- **Automations** are in Settings, for example "When a check fails on my pull request". All are off until you turn them on. You can
  add your own in plain words. Some act without asking: the ones for failed checks and for comments push to your pull request
  or answer in your name. "Stop for me" changes that.

### Workflows

Beside a chat the tab **Workflows** runs the repo's GitHub workflows on this computer, with the code of that chat: several at once, with live logs, history, results and the files they
keep. They are found by themselves. Nothing to install for most; a database or the like that a job wants (`services:`) comes from Docker, new and empty each time.
Jobs that are made for Windows or run inside a container are left out, and it says so.
They get none of your keys, so nothing is pushed or deployed. Agents can run them too.
A switch beside each one starts it after each commit.

## Servers

Your servers over ssh (overview, services, ports, files, terminal, saved commands), your Kubernetes clusters (pods, logs, shell, changes) and Docker, here or on a server.
Agents can use one only after you press **Let agents use this** there. Clusters need `kubectl`, and for AWS also `aws`, on this computer.

## Slack and meetings

**Add context** in the message box adds a Slack thread or a meeting transcript to your message. A transcript can be a file or
pasted text and needs no account. Slack and Google Meet are connected in Settings. The app only reads there; agents get the text
you added, not the account.

## Artifacts

Pages, documents, diagrams, pictures, tables and code an agent made for you to look at. Every change is a version you can go back
to. Comment on a place in it, edit it, save it as a file or put it into the repo. They stay on this computer, and a page in one
can't reach the internet. Deleted ones can be brought back for 30 days.

## From your phone

Settings › **Phone and other devices**. The app keeps running on the computer; the phone shows the same chats, and you can answer,
allow, stop and look at changes there.

1. Here: switch it on and press **Sign in to Tailscale**. If it asks for HTTPS, switch that on in Tailscale once.
2. **Get the app** (Android 10 or newer): scan the first QR code with the phone's camera and install what it downloads. While this project
   is private, the phone's browser has to be signed in to GitHub with an account that can see it. Or copy the file to the phone.
3. Open the app on the phone and sign in to Tailscale there, with the same account. It needs no other app.
4. **Connect**: scan the second QR code in the app, type the code, say yes on the computer.

On an iPhone or another computer: install the Tailscale app, sign in, then open the second QR code or its link in the browser.

The computer has to be awake. Whoever has a connected phone can do what you can, so remove a lost one in the list.
From the source, build the part for it once: `brew install go`, then `pnpm remote:build`.
GitHub builds the Android app, see [android/README.md](android/README.md).

## What agents can never do

The app checks every action before it happens, for every agent, in every mode:

- read or change secret files (`.env`, keys, passwords)
- push to the main branch
- change their own guardrails or permissions
- reach this app: nothing they start can open its page or write in its data

In Auto, agents also don't push, open or merge pull requests: the app pushes and opens it, and you merge.

On top of that come guardrails you can change, under Skills › Guardrails. At the start, deleting folders and publishing packages is
never allowed; installing a package, changing a database and opening a website outside your list asks you first. A repo or an agent
can add guardrails, never remove one. The app reads commands, but can't see what a script does inside, so still look at what
you allow.

An agent also stops and asks you after 30 minutes of work in one chat. On the page Limits you can change that, and set a percent of
Claude's 5-hour or weekly limit where all agents stop once.

### Four switches in Settings › General

| Switch | Off (as it comes) | On |
|---|---|---|
| Agents may see passwords | Files like `.env` are closed. Passwords the app knows show to agents as `(hidden)`, also in what a command prints | Agents can open those files and see what is in them |
| Agents may do everything | Everything above holds | Nothing is asked or stopped, passwords included. Still held: chats that only look, your limits, and the saved sign-ins and data of Z7 Code itself |
| Agents don’t ask questions | Agents ask when something is open that only you know, and wait | They decide themselves, get a second view from another agent when it is hard, and say at the end what they decided. What needs your OK is left out, unless agents may do everything. Your limits, and what you picked under “Stop for me”, still stop them |
| Show the raw context in chats | Below a chat you see what it was given at the start | Below a chat you can open all the model has in view, word for word |

With everything allowed, a chat without a repo can change files and run commands too, unless its mode only looks.

While one of the first three is on, it says so below every chat. The first two can only be turned on at the computer, not from a phone.
The app knows the passwords in the secret files of the chat's repos, in its own environment, and those that look like a known kind
of key. Any other password in what an agent reads is not hidden.

## Where things are kept

| What | Where |
|---|---|
| Chats, artifacts, settings | `~/.z7-code/z7.db` |
| Backups of the chats, one a day, the last 7 | `~/.z7-code/backups` |
| Folders of branches | `~/.z7-code/worktrees` (can be changed in Settings) |
| Tokens for Jira, Slack, Google and your own tools | the Keychain of the Mac |
| GitHub sign-in | `gh` keeps it |

To go back to a backup: Settings › Folders and copies. A chat you delete is still in the backups of the last days.

A line in the left bar says when a newer Z7 Code is out. It asks GitHub for that twice a day and never installs anything by itself.

The app only listens on this computer, and on your own Tailscale network once you switch that on. What you write and the code agents read goes to Claude.

## Try it without real accounts

`pnpm try` starts it with everything made up: GitHub, Jira, Slack, Google and Claude. Your real accounts are not touched and no money is
spent. It uses the same page address, so stop the app first. What you can type is in [dev/README.md](dev/README.md).

## Working on the app

`pnpm typecheck`, `pnpm test`, `pnpm build`. What each page should do is in [docs/pages.md](docs/pages.md), how it is built in
[docs/design.md](docs/design.md).

| Setting | What it does |
|---|---|
| `Z7_PORT` | Port of the server (4310) |
| `Z7_HOME` | Where the app keeps its data (`~/.z7-code`) |
| `Z7_CLAUDE_PATH` | Another Claude Code than the one that comes with the app |
| `Z7_GH_PATH` | Another `gh` |
| `Z7_DEVICES_PORT` | Port on this computer for your phone and other devices (4320) |
| `Z7_WITHOUT_LOCK=1` | Starts agents without the protection around them. They could then press buttons in this app |

`pnpm try` sets a few more for its made-up services; they are in `backend/src/config.ts`.
