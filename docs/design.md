# Z7 Code: design (POC)

A small app that takes over ideas and some code of T3 Code (MIT, see `docs/licences/t3code.txt`).

## Stack
- `backend/`  Node 26 (runs .ts directly), Hono + WebSocket, SQLite (`node:sqlite`). Data in `~/.z7-code`.
- `frontend/` React + Vite + Tailwind. Talks to the backend through the Vite proxy (`/api`, `/ws`).
- pnpm workspace, two packages, no Effect.

## Build order
1. ✓ Blank backend + frontend that talk to each other.
2. GitHub accounts → scan all repos → clone (one or many) through the right account.
3. Chat with an agent in its own worktree (Claude Agent SDK), agents from the skills repo, guardrails.
4. Knowledge: skills repo manager in the app; notes on commit, repo docs updated when a PR merges.
5. Jira / Google through MCP.

## The look

A tool for work: calm, dense, exact. All of it is in `frontend/src/index.css` and `frontend/src/ui/bits.tsx`.

- **Colours are made from four numbers** (24 Dec, asked for by the user): the colour of buttons and links, how strong it is, and which
  colour the greys have a breath of. `logic/look.ts` sets them, `index.css` makes the rest. How light each one is never changes, so text can be
  read in every colour (`look.test.ts` checks it). Settings, page Appearance: Midnight (the usual), Aurora, Ocean, Forest, Ember, Graphite or an own one.
- **A soft light only in two places:** above a new chat, and around the message box, where it goes round while an agent works.
  Both can be switched off, like all movement.
- **Colour says something or is not there.** One colour (`accent`, `main`) for the main action
  and links; `good`, `ask`, `bad` only for a state. No other gradient or glow, no colour per mode, repo or kind. `violet` and `teal`
  only in code and the terminal.
- **One quiet box for what belongs together** (since 24 Dec, asked for by the user): related rows stand in one `rows` card with a
  hairline between them, its title above it. Never a box in a box. A shadow only on what floats (`shadow-float`). Every page
  begins with `PageHead`, or `PageBar` where it has a list of its own.
- **Smooth** (24 Dec, asked for by the user): colours change in 0.15 s, menus and dialogs fade in, rows of the left bar slide to their
  new place (`ui/glide.ts`). A chat is fetched when the pointer rests on it, so it opens at once (`warmThread` in `ui/hooks.ts`), and a page
  shows its last answer while it asks again. Who asked the system for less motion gets none.
- When a page asks again (`frontend/src/logic/asking.ts`): at once after the user's own act; after a change at most about once a
  second, never twice at the same time, and not while nobody sees it. A change of files names the chats it is about.
- **Corners** 4 for small marks, 6 for controls, 10 for cards, 20 for the box one writes a message in. The letters are the system's own font. **Letters** 12, 13, 14, 16 and 20 px, normal and medium.
- **One family of controls**, 32 px high, 28 in dense rows, 40 for fingers: `Button` (main, plain, quiet; one main per place),
  `IconButton`, `Select`, `Switch` (counts at once), `Menu`, `Dialog`, `field` for writing, `segments` to pick one of a few,
  `tabs` to change what is below. Checkboxes and radios are the browser's, drawn in `index.css`. A `title` is enough for a
  hint: `Tooltip` draws it.
- **An icon only where it replaces a word** (or says what kind of thing it is), never beside a label as decoration.
- **A state is a dot, in words only when it needs the user, runs or failed.** What is simply finished says nothing.
- **A sentence under a control only if it prevents a mistake.**
- **The head of a chat** is one row where it fits. On a phone two, the app's own bar among them: menu, Chat / Details / Code, Stop,
  and the rest behind the three dots; then repo, branch and tabs. Tabs are never cut at the edge: what doesn't fit is
  under "10 more", the open one always shows (`frontend/src/logic/tabs.ts`).
- **Beside a chat** stands only what has something in it; "+" has the rest. What arrives gets its tab by itself and never takes
  the place of what is looked at. The line between two parts is dragged with `ui/Divider.tsx`, the size kept in the browser.

## The lock: an agent can't press the user's buttons
Merging, sending, allowing and changing guardrails are for the user only. The backend can't tell a page from a program
that says it is one, so what agents run never gets as far as the backend: it runs under macOS `sandbox-exec` with the rules in
`backend/src/lib/lock.ts`. macOS passes the lock on to every child, also to one that cuts itself loose (setsid, nohup).

Behind the lock: Claude and all its commands, helpers and tool servers; questions to Claude outside of a chat; the page of a
repo and its install; all git the app runs in a repo (hooks and filters are the repo's programs). Not behind it: `gh`, and the
terminal below a chat, which is the user's.

| Closed | Why |
|---|---|
| the ports of the backend, the page (Vite) and paired devices, to call and to listen on | pressing; standing in for the page |
| writing in the app's folder, except in the copies of repos; moving a folder above it | the database |
| reading `z7.db`, `backups`, `sign-ins.key` and the folder `tailscale` in the app's folder | the chats of all repos; the key of the saved sign-ins; the key of this app in the private network |
| running `tailscale` and the app's own helper for it (`remote/`) | they can open ports of this computer to others |
| what "never" says for everybody in the chat: change or open a path, run a program | a script hides what it does from the check of the command line |
| the app's code, start-up files of shells, `LaunchAgents`, programs the app starts by name (`gh`, `node`, …), also to install or sign in to another one | they would run later without the lock |
| signals and debuggers, except to what the same lock started | taking over the app or its Node |
| `launchctl`, `open`, `osascript`, `cron`, `at`, `sudo`, the user's open tmux, SSH to this computer | starting something outside |

The copies are open to every chat, because one can get more folders while its process runs (`add_folder`). The check of each call lets it
change only those on its own list; what a script does in another chat's copy is not seen.

The rest is open: internet, other local ports, all other files, the Keychain, Docker. A start costs about 10 ms, each git call too.

**Saved sign-ins** (Jira, Slack, Google, secrets of connected tools) are in the Keychain, sealed with the key in `sign-ins.key`
(`lib/keychain.ts`). Any program can ask the Keychain, Claude Code itself has to, but behind the lock the key can't be read.
Values from before that are sealed the first time they are used. Another app folder has its own key and its own entries.

**Guardrails in the lock** (`Guard.closed`, `closedProfile`): from every repo, the repo and the chat's main agent, never those of one
helper, because all share one process. A change makes another `sessionKey`, so the next message starts a new process.
- Git may still write and read there, or a merge breaks off half done. `git` on the command line is seen by the check.
- `node_modules`, virtual environments and `.git` are left out of names and patterns, so installs work.
- Left to the check alone: secret files (AWS, kubectl and tests need them), programs Claude Code or a connected tool needs
  (`sh`, `node`, `git`, …), `run terraform apply` (only `run terraform` is a program).

- **On Linux, and so inside of Windows** (`lib/lockLinux.ts`), bubblewrap does it. The app's folder is made anew for an agent with only what it may
  read, all but the chat's own copy can't be written there, and it sees none of the programs outside. Single ports can't be closed, so what it
  started is refused at the door instead (`childHolds`): it can't cut itself loose from the app, and ends with what started it. There is
  no fence and no guardrail inside of a script there: other agent programs, scripts of plugins, workflows and phone access don't start and say so.
- **No lock, no agent.** If macOS refuses it, Claude and previews don't start and the chat says why.
  Windows has no such lock: there agents run with the user's rights, every new chat says so, and the app refuses programs it started itself (ws/peer.ts).
- **No lock inside a lock.** Claude Code's own `sandbox` setting is turned off in the app, and the chat says so. Chrome in a
  test needs `--no-sandbox`; `swift build` needs `--disable-sandbox`.
- An agent can't change the copy of Z7 Code that is running. Work on it from another folder or in a chat with its own copy.
- Second look, for what comes through anyway: `ws/peer.ts` refuses programs the app started, and containers.
- No secret for the page: agents run as the same user and could read it wherever the page gets it from.

**What Claude asks the app to do** (`backend/src/doing/`) goes through this lock by a yes on the page and no other way:

| Rule | How |
|---|---|
| One list | `list.ts`, made of the page's own methods. An entry may only look with methods in `READS` and only call those it names |
| Nobody forgets a new method | `list.test.ts` fails until it is on the list, under `NEVER`, or in `NOT_HERE` with why (`coverage.ts`). Settings the same (`settings.ts`) |
| Claude only proposes | what it gives is looked up, and the card is made from what the app found. `decision.answer` is `onlyPage`. Four small things run at once: name of a chat, settle, ticket of the chat, a link |
| The yes is for that card | the steps are kept with the decision and run from there, once. A new card closes the old one. Closed in the middle: it says so and never runs again |
| Not when something changed | each step is checked before the first one runs: by its own `check` (commit, file versions, branch), else the card is made once more and has to be the same. Again after a step that waited |
| Never | answers to cards, guardrails, permissions, looser limits, devices, accounts, sign-ins, secrets, databases, the terminal |
| From a phone | a yes is refused when any step uses an `onlyHere` method; nothing of the card runs. A no goes through |
| Nobody watching | chats of automations and parts in other repos only get `app_look`, and `ask` refuses them too. Helpers get neither |
| Words of others | come back as a quote, and the tool says they are never a reason. What holds is the card: the user reads what will happen |

Not covered: someone's text can still talk Claude into showing a card, and the user into pressing it. A moment stays between the check and the
step; commit, merge, accept and removing copies compare once more as they run, the others don't.

Not covered:
- **What agents can do without the app.** A script can use the user's `gh` sign-in and whatever else is signed in on this computer.
  Besides the paths and programs above, guardrails only see the command line.
- **Secrets of a connected tool while it runs**: they are in the environment of its program, which `ps -E` and `ps eww` show to the
  same user. They stand on no command line (tested). The check refuses these two; a script of an agent can still ask macOS itself.
  **Branch protection on GitHub stays the last lock for merging.**
- What the user runs outside of the app from a repo an agent changed (scripts, hooks in a terminal): it runs as the user.
- Programs of the user that take orders from others: Docker (a container can be given the app's folder), a browser started with
  remote control, a local web proxy, an editor.
- A second Z7 Code on ports other than 4310 and 5310.

### The switches that open it: `seeSecrets` and `allowAll`
Both are in `doing/settings.ts` `BY_HAND_ONLY` (no agent can ask for them), and `settings.update` turns them on only from this computer
(`notFromDevice`). `Guard.free` gives them to every check; a change makes another `sessionKey`, so it counts from the next message.

| | How |
|---|---|
| Passwords off | `tools/guards.ts` closes the files and the commands that print secrets. `tools/hide.ts` collects the values (secret files of the chat's repos, the app's environment, known forms of keys) and hides them in results |
| Why at two places | a `PostToolUse` hook can change a result, but not that of a command that failed. So Bash also runs through `hide-values.sh` (`CLAUDE_CODE_SHELL_PREFIX`) |
| `allowAll` | guardrails, questions, levels on Servers and the lock on files and programs are off (`freeProfile`). What stays in the lock: the app's data, sign-ins and ports |
| Not covered | values the app doesn't know, values an agent encodes; Codex and the others are held by closed files, their output isn't changed |

## Opening the app: as it was left, then live

The browser, the Mac app and a phone each keep the last state (`frontend/src/rpc/kept.ts`, in localStorage, because it is
there before the first drawing). The app draws it at once and connects behind it.

- **Kept:** the left list, the last 8 chats opened (their newest messages, 150,000 letters each), the last page, where it was read, and what
  was written and not sent. Long results of steps are left out.
- **Never kept:** anything that looks like a password or key (`shared/secrets.ts`). A draft with one lasts only as long as its tab.
- **Going on:** the server sends only what is new if it is still the same start of it (`bootId`) and all was kept. Else it sends
  all, and that replaces what was kept in one step. So an older backup or another data folder never mixes with it.
- **Which page:** the start address goes to the last one, if it is still there. Any other address wins, and so does the setup.
- **From before:** nothing moves, "Working" is "Was working", and nothing can be pressed that needs the server.
- **A lost connection** is only told after 6 seconds. It tries again at once when the page is looked at or the network is back.
- **Deleted:** a chat takes what was kept of it along, a new version of the app ignores what an older one kept, and with no
  room or no storage the app opens as on the first day.
- **Not there:** the page itself comes from the computer. When that is away, a phone can't open it, only keep it on the screen.

## Phone and other devices: what keeps the way in safe
Code in `backend/src/link/` and `remote/`. Asked for by the user on 24 Dec: the app runs on the computer, the phone controls it over Tailscale.
Off until switched on (Settings, "Phone and other devices").

phone → the user's private network (Tailscale, HTTPS) → helper → listener on 127.0.0.1:4320 → the same methods as the page

- **The helper** (`remote/`, about 240 lines around Tailscale's own Go library `tsnet`) joins the user's network as a device of its own,
  "z7-code". It only listens and passes on. No Funnel, SSH, routes or exit node, and nothing listens on the local network or the internet.
  `remote/network/` joins and stands alone, the Android app uses it too; `main.go` passes on. Licences: `docs/licences/tailscale.txt`.
  It gets its orders on its standard input, says how it is on its output, and ends when that input closes, so also when the app is killed.
- **The listener** is apart from the page's port, which stays as it was. It answers only the helper.
- **HTTPS always.** Without HTTPS names in the user's network it says how to switch them on. It never falls back to an open page.

| Threat | Answer |
|---|---|
| Somebody else in the private network | The helper only lets in devices signed in to Tailscale as the same user, and that alone is not enough: without a secret of its own a device gets the page to enter a code, and nothing else |
| Guessing the way in | The link ends with 10 random letters that go with the code of 8. Both are needed: without the right end no try counts, so a stranger can't use up the user's tries. 5 tries, 5 minutes, one use, compared in constant time. Then the user says yes on the computer |
| A flood | Small and short requests only from those not known, and the oldest one waiting loses its place. Nothing is ever locked for good, and nothing rests on an address |
| A stolen cookie | 256 random bits, `HttpOnly`, `Secure`, `SameSite=Strict`, `__Host-`. The database, closed to agents, has only its hash. Not used for 60 days = gone |
| Another website or app in the phone's browser | `Host` and `Origin` must be exactly the one address; no page can put it in a frame |
| An agent on this computer | The lock closes port 4320, the helper's program and its folder `tailscale/` (its key), and the program `tailscale`, which can open ports to others. The helper proves itself with a secret made at each start, given on its input, never on a command line or in the environment. Pairing methods are `onlyPage`, and never for a device. Without the lock this can't be switched on |
| A lost phone | Remove ends its connections at once, and its cookie is worth nothing. Its page turns into the one for the code, and what it kept of the chats is deleted as soon as it asks this computer again. Until then it stays on the phone, behind the phone's own lock |

**A paired device can do here what the user can**, the terminal too. That is said where it is switched on. Only at the computer itself (`onlyHere`):
- pairing, removing and seeing devices, and this switch: a lost phone must not bring in others;
- what would still be there after the phone was removed, or gives agents more: accounts, sign-ins, keys, tools, plugins, guardrails. This is
  against a wrong tap and for a clean removal. It is no wall, as the terminal can do much of it;
- what needs this computer's screen: signing in to programs and to Google.

Pages of repos and artifacts are not shown on a device: they come from ports of this computer, and opening those as well is more than this needs.

- **Not Tailscale's own app on the Mac**, as T3 can use (`tailscale serve`): one thing more to install, and its settings belong to the user.
- **Not T3's other way**, a downloaded `cloudflared` with their account and relay: that puts the computer on the internet, behind a server of others.
- **What Tailscale sees:** its servers know the devices, their names and addresses, and when they are there; what goes over it is encrypted from
  device to device. Uploading logs is switched off (`TS_NO_LOGS_NO_SUPPORT`). The name of the device and the network gets public
  with its certificate, as every HTTPS name does.

Not covered: who can use the terminal here can read the helper's key. Someone who takes over the user's Tailscale account can get as far as the page for the code.
A container the user lets agents start could reach the listener, which gives it nothing.

### The Android app
`android/` shows the page of the computer in a WebView. Nothing of the way in changed for it: same link, code, yes and cookie.
Not run on a phone yet: what stands here about Android itself still has to be seen on one.

page in the app → proxy on 127.0.0.1 of the phone (`remote/phone`) → the user's private network → the computer, as above

- **No Tailscale app needed.** `remote/phone` is `tsnet` as a program without cgo, so no Android NDK. Android keeps the list of its networks
  from such programs (golang/go#40569). Tailscale's `feature/androidbin` asks for the way out instead, and `androiddns` finds names. It
  sees one network at a time, and the app tells it when that changes. The program lies in the APK as `libz7phone.so`, as Android only
  starts what came with the app. If it fails on a phone: the three dots, "Use the Tailscale app instead".
- **It leads to one place:** port 443 of the one computer, only if that belongs to the same Tailscale user. HTTPS goes from the page to the
  computer, so the proxy reads nothing. Other apps on the phone can find the proxy, as they can use the network of the Tailscale app: they
  get the page for the code. The page has no way around the proxy.
- **Only the computer's own address is opened**, also for pictures; web addresses go to the browser, all else nowhere (`Rules.java`). No
  bridge from the page to the phone. Bad certificate = nothing is opened. No debugging in the release.
- **On the phone** lie the cookie and the key for the private network, in the app's own folder, left out of backups and moves to a new phone.
  Another computer = the cookies are deleted. A lost phone: remove it here, and in Tailscale's admin console too.
- **The QR code** is the same for the app and a browser. The scanner is in the app. Scanned with the phone's camera it opens the browser:
  Android gives such addresses to an app only if a website we own vouches for it, or the user allows it (settings of the app, Open by
  default). So the page for the code has "Open in the Z7 Code app". A link from outside is asked about before another computer is opened.
- **Released** by `.github/workflows/android.yml`, signed with a key that is only in the repo's secrets, and never from a pull request.

## Other agent programs: the fence
A chat can work with Cursor, OpenCode, Gemini, Antigravity, Codex or Grok instead of Claude (`backend/src/providers/others/`). Off until the
user turns one on in Settings. One router (`providers/router.ts`) picks by the chat's model, so runs, Stop, limits, cards and
snapshots are the same. OpenCode, Gemini, Antigravity, Cursor and Grok speak the Agent Client Protocol (`acp.ts`), Codex its app-server (`codex.ts`).

Claude's hook runs before every tool. These programs only ask when they want to, so three things hold them:
1. **Told to ask for everything**: with settings of the app that win over the user's and the repo's (`programs.ts`), written anew
   at each start. A yes is always for one call, never "always".
2. **The same check and the same cards** (`session.ts`): a call is put into Claude's words (`steps.ts`) and goes through `team.check`,
   "only looks", and the cards. What can't be read, or a check that breaks, is a no. A call that was not asked for ends the
   answer, unless it is one that would have needed no OK.
3. **The fence**, on top of the lock (`fenceProfile` in `lib/lock.ts`), for all it does and starts:

| Closed | But |
|---|---|
| writing anywhere | the chat's folder (not in Brainstorm and Investigate), git's data of it without hooks and config, one temp folder of the chat, the program's own folder |
| reading files in the home folder and the app's | the chat's folder, pages of the rules, what tools are made of (dot folders without sign-ins) |
| secret files (`.env`, keys, …), everywhere there | samples |
| `gh`, `ssh`, git's helpers for the internet, Docker, kubectl, `security` | Cursor needs `security` for its own sign-in |
| sockets of other programs | names of computers |

So nothing can be pushed or fetched there: the user does it. Without the lock none of these programs starts.

- OpenCode and Gemini were seen to ask before each tool. Nobody saw that of Cursor, Antigravity, Codex and Grok, so there "ask me first" counts as "never".
- Steps on Auto and Detail are only for Claude. `ProviderView.modes` says what a program can do.
- **Agents with a model of any program** (`providers/agents/`): the tool `mcp__user__start_agents`, for every chat whose agent has others on its
  list. In a Claude chat only when another program is on or an agent has such a model: for Claude's own the Agent tool stays.
  - `WithAgents` is around the router. Each started agent is a session of its own, opened like a chat's, with `SessionOptions.as`. Its events come as
    events of the chat under a call “Agent”, so names, list, graph, cards, Stop and costs need nothing of their own.
  - The checks see its calls as those of a helper of the chat (`asStartedBy`): the same guardrails, and never more than the main agent may.
  - The tool waits until all are done; at most 6 at once, 12 in one answer. A started agent starts nobody and has only the tools to look things up.
  - Its id begins with `own-`. Its conversation is kept with it (`HelperPayload.session`), so the same tool goes on with it (`agentId`), always with the model it had.
  - A note of the app beside a step has no place in other programs: there it takes the place of the step once, and the step is done when it is asked for again.
  - An agent's own model of another program counts in a new chat only where it can work: not in Detail, not in what starts by itself, not when it is off. Then Claude answers.
- Another program can't go on with a conversation. It begins a new one with a summary, also when the chat comes back to one it had
  before: that one missed a part. Which one a session belongs to is known from the model of its last run.
- Never run `opencode auth list` or `opencode models` from the app: they leave a service running that is not behind the lock. Never
  set `NO_BROWSER` for Gemini: it takes our first message for a sign-in code then, and sends it to Google.
- Google ended Gemini CLI for personal accounts on 18 June 2026; Antigravity (`agy acp`) is what they have now. It runs unchanged, with a
  folder and a sign-in of its own in `<data>/programs/antigravity/home`, so nothing of the user's `~/.gemini` is read. It must be told to
  `authenticate` before anything else. A program can be switched on before it is ready: its card then opens with what to do.
- **Your API models** (`api`, `backend/src/providers/api/`): any service with a key, and models on this computer (Ollama, ...). OpenCode runs
  them too, but in a folder of its own, without the user's OpenCode sign-ins. It is told only the one address, model and key of the chat. The
  key comes from the Keychain as `Z7_MODEL_KEY`, never in a file, and the shell of its commands takes it away. A new address
  needs the key typed again. OpenCode tries for ever when a service doesn't answer, so `givesUp` ends it.
- **More than one account** for Claude, Codex, Gemini and OpenCode (`backend/src/accounts/`; asked for by the user on 24 Dec, in place of
  their script `claude-account`). Nothing is swapped and nobody is stopped: each account has a folder in `<data>-accounts/<program>/<id>`
  with only its sign-in, all else in there is a link to the usual folder, and the program is told the folder (`CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`, ...). So a chat goes on with another account and two can be used at once. `threads.account` null = the usual one
  (setting `usualAccounts`). The terminal of the user keeps the sign-in of this computer. Cursor and Grok can't be told a folder.
  A copy of each sign-in lies sealed in `<data>/sign-ins`: kept before a chat starts, after answers and before a switch, only when it can
  be used and is newer. It comes back by itself when an account of the app lost its own; for this computer's only with a click.
  One that Claude refuses everywhere (Claude Code then empties it) stays in the list and asks to sign in. The same
  account can be in several places: this computer's own, the folders of each copy of the app, the script's entries. Renewing it in one
  ends it in all others, so `accounts/everywhere.ts` gives the newest sign-in to every place that has the same account, before a chat,
  after it and every 4 minutes. One that Claude Code emptied gets it back; one the user signed out stays signed out. Copies of the app know
  each other by a folder they share (`sharedOf` in `lib/lock.ts`), closed for agents, and take turns there.
  `Accounts.renew` makes those of Claude new that ran out and that no chat uses. Claude sets a last day for each sign-in
  when the user signs in; no renewing moves that.
  Which accounts there are stands in the app's own folder (`accounts/<program>/<id>.json`), where no agent writes. The lock of a chat
  lets it write only in the folder of its own account, and a folder that turned into a link is refused.
  Claude's limits are read and held per account (`limits/stops.ts`); after a switch a stopped chat goes on.
- **Install and Sign in** in Settings run its maker's command from a fixed list (`providers/install.ts`, `programs.ts`; the page only says
  which one) in a terminal like that below a chat: the user's own shell, without the lock, for the page only.
- Looking what a program has starts it in an empty folder and sends nothing to a model. Its sign-in is its own; the app never reads it.

**The door** (`tools/door.ts`, `providers/others/ownTools.ts`): these programs get some of the app's own tools too, over MCP on
`127.0.0.1`: ask the user, notes of the chat, reminders, the map of repos, a picture of the page (Debug and Auto), artifacts. Which: `toolsForOthers` in `index.ts`.
- It is a server of its own that knows nothing but these tools. Each session has an address with a random token, which opens only the
  tools of that chat and is gone when the session ends. Another host, or anything a browser page sends, is refused.
- **The check is where the call comes in** (`own` in `session.ts`), not where the program asks: the same check, guardrails and cards, under
  the app's name of the tool (`mcp__user__ask`). So a script that finds the address gets no further than the program, and between answers nobody says yes.
- The prompt names them as that program does (`shows`), and only once it has asked which there are. Cursor asks only when it answers, so
  there it is enough that it connected (`listsLate`).
- Tool servers of the user and the repo stay off. Codex can't be told "none", so each one it knows is switched off by name.
- Antigravity gets none: it was not here to look at how it takes them.

Not covered: a program reads its own sign-in, so a script it runs could too. File names in the home folder can be listed.
A server of the user on this computer that takes orders (an own `opencode serve`) can be called.

## Chats: folders, `@` and `/`, skills, limits, context
**What an agent is told** is the app's own prompt (`GROUND` in `providers/claude/options.ts`), not Claude Code's. Claude Code would write down
the first one and send it for the whole conversation, also after a rule or setting changed; `chats/sentPrompts.ts` lets it do that only while
nothing changed, and keeps the newest for "Raw context" (on top what is in view now, below it all from before, back to the first message even when the chat went on from an earlier conversation, then each helper, read when it is opened). Tool descriptions come from Claude Code and can't be shortened, only left out.
Its agent `web-fetch` is refused everywhere: while it may be started, Claude Code leaves out the tool WebFetch.

- **A chat needs a folder, not a repo.** New chat lists every repo and folder used before and opens new ones. Without git there is no own copy
  of the files, no branch and no pull request: the chat works in the folder itself.
- **`@` names files and folders, `/` skills and commands.** A picked skill goes along as one sentence that tells the agent to open it.
  Commands (`shared/commands.ts`): `/compact`, `/loop`, `/review`, `/test`, `/simplify`, `/security`, `/explain`, `/recap`, and a skill of the
  same name comes first. Modes are not in the list, they have their own button. `/loop 10m …` sends the task now and again by itself, 50
  times at most (`later/laters.ts`); without a time the agent goes on in rounds until it is done.
- **Plugins, Skills, MCP servers and Apps** (like Jira) are four pages of Settings, each with its own way to add (`backend/src/plugins/`,
  `tools/servers/`). An MCP server is pasted as its instructions say, or filled in by hand; what it still needs is asked for right away. Agents get names and one line about each, and open the
  rest themselves. Rules are still given in full, because a rule nobody opened is not followed. Agents of a plugin come along, below all others.
  With `strict: false` a plugin has only the skills its list names. A tool that needs a key stays off until it is filled in.
- **Agents and each other**: every agent may hand work to all others unless its file names some or `none`; one started by an agent may do that
  once more and no deeper. A helper gets no more rights than who starts it, except a pair the user named by hand. (`Agents.helpersOf`, `asStarted`)
- **Skills are followed**: those that fit the message, a helper's task or a touched file are named with why (`RuleNotes`, `SkillFiles.forTask`).
  Who changed files without opening one their `files:` line asks for is told once when it wants to end, and the user sees a line. Never twice.
- **Programs of a plugin** (`plugins/manifest.ts`, `run.ts`, `scripts.ts`; how to make one: `docs/plugins.md`): scripts as tools for agents,
  commands for the user, hooks as Claude Code has them. With one of these, or an MCP server, a plugin is off until the user switches it on and
  has seen what it may do; a newer version that runs something new is off again. They run in the fence below, in the chat's folder, with
  the plugin's own settings and no other environment. "Only reads" is held by the fence, not taken on trust, so those run without asking.
  Hooks only read too, and never say yes for the user. Claude Code doesn't start them itself: there they would have its sign-in.
- **Limits** (`limits/others.ts`, `providers/others/usage.ts`): each program is asked by its own command, in percent only; the app never takes
  its sign-in. Codex: app-server. Grok: `grok usage --json`. OpenCode: a private server, and only its Go plan and budgets have numbers.
  Cursor: `/usage` on a screen the app gives it (`cursorScreen.ts`), as `cursor-agent usage` would go to a model as a message in versions
  that don't know it. Gemini tells nothing. A program is asked at most every 2 minutes, or with Refresh.
- **Context** (`chats/context.ts`, kept in `threads.context`): what the program says itself; else counted by the app, and the page says it
  is a guess. The parts (instructions, rules, tools, chat) are the program's for Claude and counted for all others.
- **Shortening**: `/compact`, the button, or by itself: at the size that is set, else when it is nearly full (the app steps in at 90 %). A program that can't do it forgets its session and goes on with a
  summary by the app.
- **Picking another program in Detail** moves the chat to Investigate and says so, because Detail is only for Claude.

## Memory: what an agent gets first

In this order, and each only once: the user's message, the decisions of the chat, what is remembered as always, as important, what shares
words with the message, what the agent looks up. The facts stand in the instructions of the chat as they were when it began
(`Memory.startText`), because other instructions would start its program anew. What is different since goes with the next message
(`Memory.note`), and after a chat was shortened with the summary (`Memory.shortened`). Facts are information: they permit nothing.

## Code map: who is meant by a name

`codemap/view.ts` follows a name the way the language does: first what stands around it, then the file, then its imports, also through files
that only hand something on and under another name. This counts as used "for certain", and so does a method name that only one
class here has, unless it is a common one such as `save`.
It is not a compiler: types are not worked out, so what is called on a value of an unknown kind is shown as "maybe".

## The Mac app
`pnpm app:build` puts backend, page and a Node into "Z7 Code.app" (`desktop/`, how in its README). It is the same backend, which shows the
built page itself (`page.ts`) on the port 4310. What keeps it safe:

| Rule | How |
|---|---|
| The lock holds as before | the whole bundle can't be written or moved by an agent (`bundleOf` in `lib/lock.ts`), nor signalled, nor opened by `open` or AppleScript |
| An agent can't put words into the page | what the window keeps lies in `<data>/window`, where agents neither write nor read |
| The window is let in, agents are not | it is a child of the app, not of the backend, so `ws/peer.ts` tells them apart without knowing of Electron |
| A page gets nothing of the computer | no Node, own sandbox, no bridge at all between page and app; of what a browser can ask only notices and the clipboard, and only for our page |
| Only our page in the window | all other links go to the browser, and only http, https and mail |
| The app is no tool for others | it can't be started as Node or with a debugger, and its own code is checked when it opens |
| One at a time | `lib/onlyOne.ts` holds `<data>/in-use.db`, whatever the port, for `pnpm start` too |

Not covered: opened by hand with `--remote-debugging-port` it can be steered from that port, like any browser. An agent can't open it like that.

## Backups of the chats

- Once a day, and on a press, the database is copied to `<data>/backups` while the app runs. The last 7 days stay.
- Going back happens at the next start, before anything opens the database. What was there is kept as `before_…`, so the user can go forward again.
- An old state must not start work or let anyone in: running work counts as stopped, automations are off, planned messages and linked phones
  are gone. A line in the left bar says so.
- A database that can't be read at the start is set aside as `damaged_…` and the newest good backup takes its place.
- Agents can't read the folder (it has the chats of all repos), nor make or restore a backup. A linked phone sees the list only.
- Not in them: files of repos, attachments and artifacts' folders, saved sign-ins. What the user deletes stays in the backups until newer ones have replaced them.

## Workflows: how they run here
Code in `backend/src/workflows/`: `read.ts` and `expr.ts` understand the file, `graph.ts` the order, `job.ts` runs one job, `actions.ts` has the common
`uses:` built in and runs those of the repo itself (`./…`). Actions of others are never fetched: the step is left out and says why.

| Rule | How |
|---|---|
| The user's folder is never touched | each run has a clone of its own in the temporary folder, deleted afterwards |
| A workflow is code of the repo, so not trusted | the lock, tighter than for agents: writes only in its own folder, knows no sign-in, keys (`secrets.…`) are empty. Files called like secrets inside the clone are the repo's own samples (`Fence.sample`) |
| A workflow names the ports of the user's own databases, and a test empties what it finds | those that answer at a usual port when the job starts, and every port that was given to another one, are closed for the job (`Fence.closedPorts`) |
| Services come from Docker, which is outside the lock (`services.ts`) | only harmless options are passed on, no folders, no `--privileged`, no network of its own; reachable from this computer only; never a Docker on another computer. Each has the id of its run as a label, so what a crash left is removed at the next start |
| A step can stop what an earlier one started | one process per job behind one lock starts all its steps; macOS lets nobody signal across two locks |
| Nothing goes on after Stop | the whole tree of processes ends with the job |
| Logs are large | one file per job, read on from a place in it; at most 40 MB |
| Taking files out | links stay links in the zip |

## Databases: what keeps data and passwords safe
Code in `backend/src/database/`. Only the page can call it (`onlyPage`): no agent, tool or automation.

| Rule | How |
|---|---|
| "Only read" is held by the database, not by our reading of the SQL | Postgres and MySQL: a read-only transaction around each run, which can't be switched back. SQLite: file opened read-only, in a program of its own |
| The one exception: SQL Server has no such mode | only statements known to read are sent, and all is undone afterwards. A login that may only read is the safe way |
| "Ask" shows a change first | the yes is good once, for 5 minutes, for exactly that text, connection, database and tab. What can't be told counts as a change; what counts as reading runs read-only too |
| Production | always asks, and the server takes a yes only with the connection's name typed beside it |
| What works outside of the database (`dblink`, server files, programs) | refused by name in "only read" (`outside.ts`), also behind views and functions, whose text is read first |
| Nobody's change is overwritten | an edit in the grid holds the row and compares the old values before it writes |
| Passwords | typed ones in the Keychain (sealed, see above); ones from a pod are read at each connect and never kept. Taken out of errors, shown SQL and history. Never on a command line |
| Nothing runs twice | a lost connection is made anew, the statement is not repeated |
| Kubernetes | only what was picked; the cluster is always named, nothing is created or changed. The page gets names of variables, never values |
| `kubectl` runs behind the lock | the user's Kubernetes settings name programs for signing in, and an agent could write there. They keep their caches as ever, but can't open a browser: the app says what to run in a terminal |
| Claude | gets names, types, the user's words and SQL, and the error without values. Never passwords or hosts. Rows only after the user's yes: per connection, on production per conversation (kept in memory) |
| What Claude runs (`talks.ts`) | one reading statement at a time, in a session of its own that is read-only by the database whatever the connection may, and always undone. Refused: changes, unknown functions, a second statement, what reaches outside or tells about the server and its logins. Per question 8 statements, 50 rows each, 20 seconds each, 5 minutes in all. Never in SQL Server: it has no read-only mode |
| What rows say | goes to Claude marked as data; its answers are shown as plain text, without links or pictures. The worst a row can do is a wrong answer or a statement the user still has to run |

- SQLite runs in a child process, because its work can't be stopped from inside; ending the process is the stop.
- New logins in Postgres: the password is turned into its check value here, so the server's log never sees it.

Not covered:
- A way out of the database under a name that isn't known, or put together from pieces inside a function, and what a table on another
  server does there. **For production use a login that may only read: that is the sure way**, the rest comes on top.
- An edit compares only the old values the page has: very long and binary ones are left out, and the question says which.
- What the user types into the SQL goes along to Claude, also when it is private.
- After the yes Claude can read every table the login can, not only the ones on the screen.
- An agent can still reach a database with what it finds on this computer (`kubectl`, `psql`, `.env`). Guardrails are for that.
- SQL Server was only tested against a stand-in, never a real one.

## Servers and clusters: what keeps them safe
Code in `backend/src/servers/`. The computer's own `ssh`, `sftp` and `kubectl`, arguments as lists, no new dependency.

| Rule | How |
|---|---|
| Passwords | in the Keychain; given to `ssh` through a program that asks us over a socket good for one answer. Not in arguments, environment or files |
| Rights on the server | that password is only in memory for the connection and goes over stdin |
| A server is the one it was | its key is kept in the app's database; another one blocks |
| Shared connections | sockets in a folder of their own that agents can't open (`lock.ts`) |
| Ports opened here | our own listener on ports closed to agents; without the lock they stay closed |
| Agents (`access.ts`, `safe.ts`, `agents.ts`) | decided in the backend at each call: level, end, namespaces. Reading commands stand on a short list and every part of a line must be on it; the rest is a change |
| Always asked | what destroys, drain, scale to 0, deleting namespaces, volumes and nodes, YAML about roles |
| A yes | is good for exactly the call it was asked for |
| Secrets | masked in all an agent gets; `.env`, private keys and secrets of a cluster are refused |
| Around it | an agent's own `ssh`, `scp`, `kubectl`, … to a saved server or a cluster with a chosen level is refused |

Not covered:
- A script that hides the call, or another name for a server from the user's ssh settings. Clusters nobody chose a level for are as before.
- A secret that doesn't look like one, printed by a command the user allowed.

**How our prompts are written**, after Claude Code's own and Anthropic's guide for prompts and tools:
- Everyday English, one rule per line, and the reason when it isn't obvious: then it is also followed well in cases nobody listed.
- Say what to do rather than what to avoid. No capitals, no "must" or "never" except where something would really be lost.
- For an agent, a skill or a tool: what it is for, when to use it and when not, and what comes back.
- Each rule stands once, where it is needed. What only one step needs comes with that step (`tools/ways.ts`, the pages in `skills/know/`).
- Say what a good result is and how long, with one short example in `<example>`. Leave out what a good model does anyway.
- Whoever plans or builds is told to finish the whole job in large steps (`skills/wholeJob.ts`): left alone, a model cuts work to a person's day.
  "Helper" and "sub-agent" are said together once, so that a model knows them as the same.
- Measure it: `node dev/sizes.ts` for the length, and `node dev/realAgent.ts feature`, `bug` and `big` for real jobs with a hidden check,
  before and after. One run says little; do two or more.

**What an agent is told, in this order:** who it is (`# Agent: Team`), the mode the user picked (`# Mode: Auto`), how it works, the MCP tools
(one line each: what for; the rest comes with ToolSearch), when to open a skill, whom it can start, the rules, where it works, the
decisions, what is open to it. The same in chats without a repo. When the user switches the agent or the mode, the next message says
that the old one is over (`pickedNote` in `runs/runExecutor.ts`). Raw context shows each of these parts as a line of its own.
Of Claude Code's own things only what is used is left in: not its instructions, its question tool (every agent asks with `mcp__user__ask`),
its skills, and its hint to work with shell commands. Web search and opening pages stay. The words of its tools (Agent, Bash, Grep, Read,
Skill) can't be changed, only left out with the tool.
