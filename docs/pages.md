# Pages: what to build

What each page shows and does. The names in here (web-app, Omar, 324, $0.42) are samples: the app shows real data or an
empty state, never samples.

A page is **done** when everything on it works from click to disk and back after a reload, every edge case below
has a test or was tried in the browser, and it is committed. A button that does nothing is not allowed: build it,
or leave it out and write it under "Left out" at the end of this file with the reason.

## Rules for every page

- Look (changed by the user on 22 Dec: "eye-catching, responsive, automatic light and dark"): the layout of the screens,
  in light and dark. The computer decides, or the user in Settings, page Appearance: light or dark, colours, soft light, contrast, text size,
  letters, corners, width of a chat, movement (`frontend/src/logic/theme.ts`, `look.ts`). Kept per browser. Calm and
  dense, since 23 Dec: the rules are in `docs/design.md`, "The look". Geist and Geist Mono (bundled, no request to the internet).
- Colours: only by name, from `frontend/src/index.css`; no fixed colour in a component. Text has a contrast of 4.5 or
  more. Editor, terminal, artifacts and drawings follow the theme at once. Every page is checked in both.
- Every page has: loading, empty, error with a way on, lost connection, and works from 380 px wide.
- Every address can be reloaded and shared between tabs. Two tabs show the same thing.
- Everything that waits for the user survives a restart of the app.
- A click that writes something can't happen twice (double click, retry after a lost connection, two tabs).
- Words: plain. No ids, codes or internal names. Errors say what happened and what to do next.
- Agents never merge and never push to main. **Only a click by the user** merges, sends a comment, or answers in Jira.
  Exception, because the design says so: an automation the user turned on may push to its own branch and answer
  comments on the user's own pull request.
- Text from GitHub, Jira and repos is data. It is never put in a prompt as an instruction: mark it as quoted text from
  another person, and an agent started by it gets no more rights than the chat's guardrails.
- Tokens stay in `gh` or the macOS Keychain. Never in the database, a log, an error text, a command line or the page.
- Outside commands are run with an argument list, never through a shell string. Names that start with `-` can't
  become options.

## Track 1: work on a repo

Above every message box: the 5-hour and the weekly limit in percent and when they start again (`ui/chat/LimitLine.tsx`). A press shows
more, with the percent where all agents stop to set right there (`ui/Mark.tsx`, the same as on the page Limits). Asked again every minute while an answer runs, else every 5 minutes; the server asks Claude at most every 2.

### 1. Left bar (`Sidebar`)
Three tabs (asked for by the user on 24 Dec): Threads, GitHub (the repos on this computer, "On GitHub only", account filter) and Archive; search over all;
a refresh button that says how old the list is; Inbox count, automations on, Skills, Settings.
- The look since 24 Dec (asked for by the user): a chat is a card of three lines: repo and state (or
  age), title, then branch, other repos, checklist and the sign of the program that answers. One without a repo is a single line: its title. "All repos" picks the chats of one repo;
  the button beside it groups them by repo, settles all that is done or archives all settled ones.
- **Settled** (24 Dec): merged, quiet for 12 hours, or settled by the user. One line each, below the cards, foldable. A new
  message brings a chat back up. One that works, waits or needs the user never settles by itself (`isSettled` in `logic/sidebar.ts`).
- Archive has the same cards, with "Bring back" and "Delete".
- A press on a repo starts a chat there. Four icons with their names stand at the bottom (Settings, Inbox, Databases, Servers), with a number where something needs
  the user. Limits, Agents and rules, Artifacts and Skills repo are in the list of Settings. There the bar becomes the list of its pages (`frontend/src/logic/settingsPages.ts`), with search and "Back".
- **⌘K** (Ctrl K) opens "Go to anything" (`ui/Palette.tsx`, `logic/palette.ts`): chats, archived ones too, what was said in them, places to start, pages and settings. Not in a terminal with Ctrl nor in the editor, where these keys mean something else.
- **Side by side** (asked for by the user on 31 Dec): Agent, Side by side, Code in the head of a chat. In the address it is `page=code&beside=1`, so all that opens a file keeps it; what opens a detail of the chat goes to Agent. From 900 px, below that Code stands alone. Neither page is loaded again by the change; the share of the width is kept (`z7:code-beside-chat`).
- **Extensions** (Settings, Extensions: `ui/settings/Extensions.tsx`, `backend/src/extensions`): from Open VSX, only what is data: colour themes, icon sets of pictures, snippets, languages. `parts.ts` reads them out of the download into one file per extension in the data folder (`extensions/`), the rest is thrown away; nothing of it is run. At most 25 MB to load.
  One theme for dark and one for light, for the code page and all editors; the page's own names (`--color-page` and so on) are worked out of the theme so that text stays readable (`logic/extensionLook.ts`). Languages the editor knows itself keep their colours. The reader for language files (`ui/code/grammar.ts`, 0.5 MB) is loaded only when one was added.
  Agents: `extensions`, `extension_search`, `add_extension`, `remove_extension`, `use_look`, each change with a card.
- **Shortcuts** (Settings, Shortcuts: `ui/settings/Shortcuts.tsx`, `logic/keys.ts`): VS Code's keys, each can be changed or taken away. Kept in the browser (`z7:keys`), for this computer only. A key that is taken says by what.
  The editor's own actions keep their usual key in the editor itself; once changed, the page listens for the new one and the old one does nothing. After ⌘K in the editor the next key is left to the editor.
- A page that can't be drawn says so in its place; the bar and the rest stay (`frontend/src/ui/Fence.tsx`).
- **In messages** (28 Dec): from two letters the search also looks in what the user and agents wrote, all chats, one hit per chat (`backend/src/chats/search.ts`).
  A press opens the chat at that message (`?msg=`, `frontend/src/ui/chat/jump.ts`), also when it is older than what is loaded or in a folded part.
- Above the icons the app says one thing at a time (`frontend/src/ui/AppNews.tsx`): chats went back to a backup, or a newer version is out.
- States per chat: Working, Waiting (in line), Question, Plan ready, Needs you, Fixing, Finished, Failed, Ready to merge, Merged.
- The search field takes the address of a repo on GitHub too, also of one that is in none of the accounts: a click starts a chat in it and
  the first chat gets the repo.
- Older messages of a chat come by themselves near the top; what is on the screen stays where it is.
- A chat opens in parts: grey lines at once, then its newest messages (`openSnapshot`: 120 of the main agent and whatever is not finished),
  then all others in parts of 800 steps (`thread.history`, `ThreadStore.fill`). Only the newest 40 rows are drawn, 60 more each time the user
  comes near the top (`useNewest`). What stands beside the chat asks for itself at the same time and keeps its last answer (`AGAIN` in `hooks.ts`).
- "3 of 7" beside a chat while points of its checklist are open; a click opens the chat with it. All done = gone.
- Edge: same repo name in two accounts (show the owner); repo folder moved or deleted (say so, offer to find it or
  remove it from the list; never delete chats silently); two clones of one repo; 500 repos (the list stays quick);
  archived and forked repos; GitHub not reachable (old list stays, with its age); an account whose sign-in ended;
  no accounts at all; local repo without GitHub.
- Chats without a repo stand among the others, as "No repo, just chat". Nobody has to pick a repo: the
  "+" at the top starts a chat in the repo of the chat on screen, else without one, and the start page goes where the last chat was.
- A chat that works in more than one repo is one card, with the name of its own repo, "+api-server" (or "+2") and the state of all of
  them. The chats of its other repos stand behind it: search finds the main one by them, deleting it deletes them.
- Fork chat (`backend/src/workspace/sessions.ts`), in a chat's menu and under each answer ("Fork from here"): a second chat with
  everything up to there, "<title> (fork)", same repo, mode, model, effort and account. The first one is untouched. Not while it answers,
  not for a part of another chat. Claude Code's own fork when its session is there, else the chat goes along as a summary. A separate copy
  gets a new branch from the last commit; undo and costs of the old answers stay in the first chat.
- Copy: on every message; under an answer with more than one text "Copy final answer" or "Copy whole answer" (its texts, no steps).
- Rename, archive and delete a chat. Deleting asks first and says what happens to unsaved work in its copy.

### 2. First start (`Setup`)
Accounts from `gh`, working folder, skills repo (optional), Claude signed in or not. Shown until finished once.
- "Sign in" runs GitHub's sign-in in the browser with a one-time code shown on the page; can be cancelled; ends by itself.
- Edge: `gh` or `git` missing (say how to install); zero accounts; folder missing (offer to make it), not writable, or
  inside another repo; skills repo not found or no access; Claude not installed or not signed in (say what to run,
  notice when it is fixed); closing the page halfway.

### 3. New chat (`Main`)
Message box, five modes (Auto, Brainstorm, Detail, Investigate, Debug; changed by the user on 23 Dec, Plan, Code and UI are gone; a chat,
setting or link kept with Code or UI is Auto), agent picker, branch list, attachments, "Pushes as …", "N rules apply".
- Without a repo ("No repo, just chat"; the start page when there is no repo): one chat with the agent and the mode that were picked (Team and
  Auto at first), no branch. As long as agents may not do everything, only those of the team that look things up are there. It reads, asks
  and looks on the web and in Jira, changes no files itself and runs no commands; of the rules only those for every repo that always hold.
  With a skills repo it also knows the skills for every repo, the start page, `connections` over all repos, and reads the skills repo and
  the code of its repos without asking (a repo that is not here is fetched when its code is needed). It says from which date the pages
  are. When something has to change in a repo it offers a button that connects the chat to it. Anything else on the computer it reads only after the user's yes.
  Beside it, as beside every chat, is what it has: Agents, Checklist, Resources, Memory, Artifacts. The tabs that need a repo come with the repo.
- **Connect a repo** (asked for by the user on 23 Dec), at any time: in the head, in Resources, or on Claude's button. Pick the repo
  (also one that is only on GitHub), then the branch as for a new chat. From the next message the same chat works there, in Auto with
  the Team; address, messages, ticket, resources, artifacts and what Claude knows stay (`chats.connect`). Not while Claude answers.
  "Disconnect" works as long as no file was changed there. In a chat that has a repo, "Add another repo or folder" puts one more on its
  list (section 5), at any time.
- Where: in the user's own folder (the start; nothing is copied, chats there take turns), or on a branch in a separate copy.
- Branch: new from the main branch (named from the message), join one already open here, one on GitHub, or a typed name.
  Each branch has one separate copy (a git worktree under `~/.z7-code/worktrees`); chats on one branch share it.
- Repos inside the repo (`backend/src/git/inner.ts`): submodules and plain repos in its folder, also ignored ones, come into the copy as
  worktrees of the user's own ones, on a branch with the chat's name, begun from what the user has open there. Nothing is fetched and
  nothing of the user's changes; one that is not on this computer stays empty and the chat says so. Older copies are filled when their
  chat is opened or goes on, around packages that are there; a folder with other files is left alone.
  - Changes, undo, files and search count them. Commits and pushing are for each repo by itself. Which version of them the outer repo
    points to stays, unless somebody asks. Their rules, skills and guardrails hold for their files.
  - Each one with commits gets a pull request of its own, into the branch it started from, also in Auto. They name each other in their
    text, and the chat's folder can go once all are merged. Commits of the user from before the chat go along only after a yes.
  - A copy only goes when nothing in any of them is only there.
- Packages (`backend/src/workspace/packages.ts`): a copy works with those of the user's own folder, so nothing is installed twice.
  - Python, `.venv` or `venv` up to four folders down: when the requirement files are the same, the copy's one is a folder of links to
    the user's. Agents can't write through them (the lock). Before an install, or when the files differ, or when the repo itself is
    installed in it (editable), the copy gets one of its own: a clone of the user's with its paths changed. Never touches the user's.
  - The user's own terminal shares them: one environment, set up once (the user asked for it). What is installed there is there in all
    chats. Its first line says what is ready to run and what is shared (`readyText`).
  - Programs of `node_modules/.bin` run by name in the user's terminal, those of the folder one is in, going up to the chat's folder
    (zsh and bash; else only the top one). They come last in PATH: agents can write there, so nothing may stand in for `git` or `ls`.
  - Node: a clone of `node_modules` when the lock file is the same, made beside the start; the first command waits for it. Not the
    same, or not ignored by git: nothing, and the chat says so once. The preview uses the same code.
    An npm install that stopped halfway in a copy (no `.package-lock.json`, 15 minutes old) is replaced by the user's whole one, else installed anew.
- Where it is set up (`backend/src/workspace/setupFrom.ts`): a repo can be here twice, fresh in the working folder and set up somewhere
  else. The user says once per repo which other folder with the same origin to use (menu of the repo, or the preview; the home folder is
  only looked through then). Copies get from there what the repo's own folder doesn't have: `.env`, Python, `node_modules`, launch file.
  Copies that exist get it at once. The lock covers that folder too. Only what kinds of things are in it is shown, no values.
- Settings files (`backend/src/workspace/settingFiles.ts`): before each answer a copy gets the `.env*`, `*.local.json` and
  `local_settings.py` of the user's folder that git leaves out, as links to the user's own, so there is one of each; the preview uses the
  same code. The lock keeps agents from writing through them; without the lock they are copied. One the user made in the copy stays. Not when the branch doesn't ignore it, through a link that leads
  out of the repo, or from `.claude`. Only names, sizes and times are kept, never what is in them.
- Deleting a chat, or its folder after a merge, looks at the copy as Settings does (`backend/src/git/inside.ts`): with something that
  is only there (also a changed `.env` or data git leaves out) the folder stays, and the question names it.
- Edge: empty repo with no commits; main branch not called main; the branch is checked out in the user's own folder;
  name taken or not allowed; branch deleted on GitHub; fetch fails offline (start from what is here and say so);
  user's own folder has unsaved changes (they are never touched or taken along; say so); two new chats at once with the
  same made-up name; submodules and LFS; copy folder deleted by hand (make it again, or say what is lost).
- Attachments: images and text files, limits on size and count, paste and drop, remove before sending.
- **Continue a Claude session** (asked for by the user on 23 Dec), under the branches: what was talked about with Claude Code outside of
  the app (terminal, VS Code, desktop app). How Claude Code keeps them: top of `backend/src/providers/claude/sessions/files.ts`.
  - "This repo": every folder of it counts, also another clone (same GitHub repo), worktrees, sub folders; the row says where it ran.
    "Everything on this computer": by folder, the last used first; also there with no repo or one only on GitHub. Search, "Show more".
  - Left out: empty ones, helpers, what the app itself began, temporary folders (their number is said). Nothing at all: no such part.
  - Tick rows or a whole folder, "Bring in 12 sessions": done in the background with progress and Stop. One that fails is named, the
    rest goes on. Nothing comes in twice; they are sorted by last use. A folder the app doesn't know is added as a repo; one that is
    no repo gives chats without a repo that still work in that folder.
  - It goes on in the folder where it ran, also in another clone; the chat says so. New ones appear when the page is looked at again.
  - Claude Code deletes what was not used for 30 days; the part says that.
  - It opens as a chat with its earlier messages, up to the line "From Claude, until …"; older ones on demand. Nothing is sent and
    nothing costs until the user writes. It starts in Brainstorm, in the folder it ran in; the chat says when that is on another
    branch now. Folder gone: in a new copy or in the user's folder, the user picks.
  - It stays the same session, not a copy: `claude --resume` knows what was said here, and what was said there stands here before the
    next message. "Copy the command for the terminal" is in the menu of every chat. We only read the file, never write in it.
  - Open in the terminal or another program: a message waits until it is closed there, or the user goes on in a copy. Claude Code
    itself says nothing about two at once and forgets one side (`backend/src/providers/claude/sessions/open.ts`).
  - Only the page can list or open them, agents can't. Messages from the terminal cost nothing here and count in no limit.

### 4. Repo not here yet (`Cloning`)
**Changed by the user on 22 Dec, wins over the picture:** nothing is cloned by opening, clicking or selecting a repo.
A repo on GitHub opens the normal New chat page at once. Only when the first message is sent is it cloned, if it is not
here yet; then the chat starts by itself. So no "Clone" button in the left bar and never several repos on their own.
- Before the clone the page shows the same things as for a repo that is here: modes, agent, attachments, rules that
  apply (by its GitHub name) and branches (asked from GitHub, not from a clone).
- After sending: the chat page opens with the message in it and "Getting demo-rewards from GitHub" with its progress as
  the first step, then the separate copy, then the answer. Stop there takes everything back and keeps the text.
- Sent twice, or from two tabs, or two chats for one repo: one clone, both chats start after it.
- Opened and left without sending: nothing on disk, nothing in the list of repos on this computer.
- An automation or a ticket in a repo that is not here does the same: clone when its chat starts.
- Edge: cancel; no space; folder exists already (same repo: use it; something else: it gets a number, and the chat says so); no access; network
  lost; app closed during the clone (a half clone is never taken for a repo; go on or clean up after restart);
  huge repo; right account used for a private repo.

### 5. A chat that changes files (`Code`)
Auto, and Debug once the cause is proven. Chat left, right side: what this chat has. Files are in "Code"; every file name opens there. Step list, the question card with Allow / Always in this
chat / No, Stop.
- **Beside the chat** (asked for by the user on 24 Dec; `logic/tabs.ts`, `ui/chat/Beside.tsx`): Steps, Checklist, Agents, Resources, Plan, Memory,
  Pull request and Artifacts are there only when this chat has something in them; Changes in every chat with a repo, Preview when the repo
  has a page. "+" lists the others. One opened that way stays for this chat until its cross is pressed. New things get their tab by
  themselves and what is looked at stays. With nothing at all the chat has the whole width; "Both" or "Details" opens the panel.
  What there is comes from one question (`thread.has`) and what the page loads anyway. An address with `tab` opens that tab.
  - The line between them can be dragged or moved with the arrow keys, a double click makes both the same; kept in this browser.
  - In Preview a button at the end of the tabs makes it fill the whole window, Escape or the button ends it. A page in Preview is not loaded again.
- Changes opens on **Not committed**; a switch leads to **Whole branch** (against where the branch started). Both are live. Edge: new,
  deleted, renamed, binary, huge and thousands of files; no changes; changes made by hand; two chats changing the same copy (warn, one runs at a time).
  - Beside the chat it is only the list, as a tree: repos, "To review" and "Accepted" (foldable, "Take back"), folders. A click on a file opens
    its before and after in Code, with Accept there, which goes on to the next file.
  - **See all changes** (29 Dec, asked for by the user; `ui/WholeScreen.tsx`, `ui/chat/Split.tsx`) fills the window: the list on the left, all files
    with coloured code on the right, each file and repo foldable. It is no tab and has no address: Back, Close or Escape leaves it. Also from
    the list of changes in Code. A phone shows only the files. Accepted = in git's index,
    so every git program and the page Code see the same (`git/review.ts`). A partly accepted file stands in both.
  - Accept and Reject for all, a file, a block or marked lines (click a line number, Shift for more; with a finger the first number, then the last); every line has its own sign for a comment. Keys:
    J/K file, ]/[ block, A/R, with Shift the whole file, C comment, U undo. Accept all leaves out files that may hold passwords and names how many.
  - Reject asks only for all. Undo puts back exactly that, for the last 20 and until the app is closed. What changed after it was shown is
    refused and shown again, for Accept, Reject, Undo and Commit. An agent at work stops none of them; only the archive does.
  - Below: message, "Write it" (Claude reads only what is accepted, never what is in secret files), Commit for what is accepted, Push, and
    "Let Claude commit" in the chat (`pull/chatPull.ts`): with something accepted exactly that, otherwise all.
  - With more than one repo in the chat (24 Dec, asked for by the user) all stand below each other, each with its branch, what its agent does,
    how far it is, Accept and a menu; above them "7 files in 3 repos". Accept all, Reject all and its Undo count for all of them. A
    message for each repo, one button that commits all, one that pushes all; what fails in one repo says so there and stops no other. A repo
    whose folder is fetched, waits in line, failed or is gone says it, with "Try again". "Add another repo" is below them. "Whole branch"
    has all repos too. A chat with one repo looks as before (`ui/chat/Review.tsx`, `ReviewRepo.tsx`, `ReviewCommit.tsx`, `ReviewFile.tsx`).
  - On a touch screen the buttons are at least 40 px high; those that show with the mouse are always there.
- "Always in this chat" remembers exactly that kind of action, shows it, can be taken back, and never beats a guardrail.
- Several chats on one branch as tabs; "+" adds one.
- **Agents** (tab on the right, in every chat, also without a repo; asked for by the user on 23 Dec): who started whom, as a
  **graph** (the default) or a **list**; the choice is remembered on this computer. Graph: the message, the chat's own agent, those
  it started, those they started, at any depth, and the chats of connected repos that got a part with their agents. An arrow means
  "started". Those started together stand side by side, "Then" and the time stand above later ones, a green line leads to one that
  works. Each message has its own graph, the newest on top and open; what the agent goes on with by itself counts to the message
  before. It is as wide as its place and scrolls with the page; "Fit" makes it smaller. Arrow keys go from one to the next, and
  the way back from an agent leads to the same spot. The places are in `frontend/src/logic/agentGraph.ts`.
  List: the chat's own agent first, those at work on top, one started by another under it, with task, state, time and tokens.
  The number on the tab is how many work now. A click, or "Open" on a card in the chat, shows one agent as a chat of
  its own: what it was asked, said and did, live, what it asks the user, its answer. It is in the address (`agent`).
  An agent and those it started stop together.
  **The main agent and those it started talk** (asked for by the user on 23 Dec; `runs/helpers.ts`, `providers/claude/wakes.ts`): the main
  agent wakes one that is done, also in a later answer, after a restart and after the chat was shortened; it goes on with all it knew.
  **Resumed is the same agent, not a new one** (asked for by the user on 30 Dec; `oneEach` in `frontend/src/logic/helpers.ts`): one row in the
  list and one box in the graph, "Resumed 3 times, last: …", with its time, tokens, cost and files together. Opened, it is one talk:
  each time under "Started" or "Resumed" with when, whichever of its cards or links was used. In the chat each time has its card where it
  happened. For Stop, limits and the steps of Auto each time still counts like a start. One that was refused is no time of it.
  Writing to one that is done has the main agent resume it with that message.
  They also talk while the agent works (asked for by the user on 24 Dec). Agents work in the background: the main agent ends its turn and uses
  nothing until it is told something; the answer is over when it and all it started are. So what the user writes meanwhile is answered at once.
  - Main agent to one that works (`SendMessage`): it comes with that one's next step. "Sent", then "Read". Claude Code tells nobody that it
    was read; the app takes the step after it. Too late, and the message wakes that one again.
  - `ask_main`: the main agent has the question right away. The agent waits, 5 minutes at most, or goes on (`wait: "no"`). With no answer it goes on
    alone and says so; the question then goes back with its answer. A word of the user, or their Stop, lets one that waits go on.
  - The main agent can look how far they are (`agents`), once a minute at most.
  - Who only reads (planner, reviewer) starts at any time. Code beside tests: the user is asked and says yes or no (asked for by the user on 30 Dec);
    where nobody is there to be asked, it waits. In Auto no step is over while an agent works.
  - Seen in the chat, in the open agent, in the list, and as one line in the graph. In the chat what they write stands together as one
    talk: who wrote to whom, when, and an answer right under its question (`ui/chat/Talk.tsx`). Long ones are cut, "Show all" opens them.
  - Each agent is named after its work, "Coder: Refund fix" (asked for by the user on 30 Dec; `shared/agentNames.ts`). The one that starts it
    gives the name; without one the app makes it from the task. No two in a chat have the same one ("Refund fix 2"), and it keeps it when it
    is woken. The main agent is told the names, so it uses them too.
  - One that was stopped is woken like one that is done, with all it knew (asked for by the user on 30 Dec). Claude Code refuses that for ever once its
    own interrupt reached an agent, so Stop ends the process instead, and the mark is taken off agents stopped before (`providers/claude/resume.ts`).
    With each message the main agent is told which agents the chat has, so it goes on with one of them instead of starting a new one.
  - In the graph a resumed one stays where it began and turns green there. Resumed for a later message, it stands once in that message's graph too.
  - What the user writes while they work goes into the answer at once, and so do messages that waited, in order (`joinsQueued` in `runs/RunManager.ts`).
    One that waits on: the chat was stopped, or its model, mode or agent was switched since. "Send now" goes in too, and only stops the answer when no agent works beside it.
  - While the main agent does nothing but wait for them, the chat, the left bar, the graph and the inbox say so ("Claude is waiting for Coder: Refund fix"),
    and the same for an agent that waits for its own (asked for by the user on 30 Dec; `main.rests`, `threads.waits_json`).
  At most 3 wakes, 3 questions and 6 messages per agent in one answer; an answer to a question always gets through. Not between two helpers, and
  not to other chats. The main agent doesn't write to one that the user stopped. What an agent writes is never the user's yes.
- **Agents don't ask questions** (asked for by the user on 30 Dec; `runs/noQuestions.ts`; switch in Settings, General): each message then says to decide
  alone, with a second view from another agent where it is hard, and to work to the end. A question that is asked anyway is answered at once with
  "decide yourself" and stands in the chat as not asked. What needs an OK is refused (guardrails don't open by it), no switch of agent is
  suggested, no card for the app's buttons comes, and an answer that ends with a question goes on once, but not in a brainstorm. Still asked:
  limits, "Stop for me" of a chat, and whether two chats may work in one folder.
- **Checklist** (tab on the right, in every chat, also without a repo; asked for by the user on 23 Dec; `checklist/checklist.ts`): one list
  per chat over all its answers. It is Claude Code's own list, seen by the app; the points of helpers are left out, the steps of a plan are the
  first points. The user adds, rewords, moves, ticks, leaves out, deletes and comments. Claude gets each change once: before its next step,
  or with the next message, or by "Let Claude go on with these". A comment on a done point opens it again, and Claude's answer stands
  under it. Until Claude was told, the point says "Claude has not seen this yet". A finished list folds when a new one begins.
  Small work gets no list, because Claude decides that. After three changes in one answer without a list Claude is reminded once.
  Other programs keep it with their own list tool (OpenCode's is off unless its settings ask for it, `programs.ts`); what the user changes
  there reaches them with the next message. In Auto the user's open points come before the pull request; after
  two tries the user is asked.
- **What is settled is looked up, not carried along** (asked for by the user on 23 Dec; `workspace/chatNotes.ts`): every agent and helper,
  in every mode and without asking, has `chat_notes`. It lists the decisions, the plan, the added files and the ticket of its chat, and
  reads one of them as a whole. A part from before in another repo and the chat that leads it see each other's decisions and plan.
  Decisions of other chats in the same repo, at most 20, marked as maybe outdated, are found with `memory`; never those of a deleted chat.
  **Decisions are kept by the agent** (asked for by the user on 28 Dec; `workspace/agreed.ts`): in every mode it notes what the user says in
  own words and what it chooses itself, with who decided and why. It can't change one of the user's: it has to ask. Noting one shows it those
  that share words with it, to check them too, and a message of the user comes with the ones of its chat about the same (at most 5).
  One line with how many decisions there are and how the plan stands is given to a helper when it starts, and to Claude when Claude Code
  shortened a long chat, also in the middle of an answer. A shortened chat gets the decisions themselves at once, the user's first (`kept`,
  at most 8,000 letters). Without decisions and plan nothing is said. The start text never changes for it.
- **Memory** (asked for by the user on 29 Dec; `memory/memory.ts`, `memory/tool.ts`, table `memories`): short facts for later, one sentence
  each, never whole messages. One tool, `memory`: find, save, change, forget.
  - Three levels: every repo (saved by agents without asking, wanted by the user on 29 Dec; not by a chat that works alone), one repo, one chat. There is one fact for each topic: the
    newer sentence takes the place of the older, which stays readable behind it.
  - The priority says who gets it first. Always: told to every new chat, at most 15 for each place, only what the user said. Important: told
    as long as there is room (4,000 letters). When needed: only the topic is told. All three are found by their words, and a message of the
    user comes with up to four that share two words with it, each once. The text at the start of a chat stays the same while the chat is
    open; what is saved, changed or removed later comes with the next message.
  - Search is SQLite's own full text index (word stems, bm25), weighed by priority and by who said it. With few hits it adds decisions and
    messages of other chats. No embeddings: exact names matter more here, and there is little to search.
  - What the user said is not an agent's to change. In a chat an automation started nobody can have said something. No passwords or keys.
  - A fact may name up to five files. When one is different now, whoever reads the fact is told to check it first.
  - When a chat is shortened: whoever writes the summary is asked for what is not saved yet ("Learned"), and afterwards the chat gets its
    decisions and its own facts back and compares both once. At the first commit of a chat that saved nothing it is reminded once.
    Other programs than Claude get the start text, the tool and the facts beside a message, not the steps around shortening.
  - The user sees, changes and forgets it: beside a chat in the tab Memory, under its decisions, and all of it on the page
    Memory of Settings, by place: every repo, each repo, each chat. "Keep" beside a decision saves it for later chats. Files `remembered.md` from before still count, as rules.
- **Code map** (asked for by the user on 29 Dec; `codemap/`, own file `codemap.db`): what stands where in the code, so an agent doesn't have
  to open many files to find its way. On from the start; the switch is in Settings, General. The map itself is a tab beside each chat (`ui/codemap/MapPanel.tsx`), for
  the folder the chat works in, with every other worktree of its repos to pick: each has its own map.
  - Map: folders are areas, files are dots (bigger with more in them), lines say which file uses which, in another colour which file asks
    which one over the network. Press a folder to go in and a file to see what is in it, who uses it and what it uses; a function shows its
    code and its users. The list beside the map does the same without the picture. APIs: every address, who answers and who asks for it.
    File changes: what changed last. Overview: what it is made with, what kinds of parts there are, what is used the most.
  - Read with tree-sitter in a thread of its own (`worker.ts`): classes, functions, methods, components, hooks, widgets, types and
    constants with their heads, comments and docstrings; imports; and each place that calls, shows or extends something. `read.ts` reads
    Python (also notebooks), JavaScript, TypeScript, React, Dart and Go; `more.ts` Rust, C#, Java, Kotlin, PHP, Ruby, Swift, Scala, C and C++;
    `sole.ts` Vue, Svelte and Astro. Half a file, or one with a mistake in it, is read as far as it goes.
    What was read is kept by a number made from the readers' own code (`shapeOf` in `store.ts`): after any change to them all is read again.
  - Each framework has its own way to say an address, so each is read in its own way. On the server: Django with REST framework, FastAPI,
    Starlette, Flask, aiohttp, Litestar, Falcon, Tornado (`pythonWeb.ts`); Express, Hono, Fastify, Koa, Elysia, Nest, tRPC (`scriptWeb.ts`); gin,
    echo, chi, fiber, gorilla (`read.ts`); axum, actix, Rocket, ASP.NET, Spring, JAX-RS, Ktor, Laravel, Symfony, Rails, Sinatra, Vapor (`more.ts`).
    In the browser: React Router, TanStack Router, Vue Router, Angular, go_router; and pages named by their file: Next, Nuxt, SvelteKit, Astro,
    Remix, Expo (`apis.ts`). Links and calls: fetch, axios and the like, SWR, RTK Query, Angular's client, dio, requests, httpx, Retrofit, Feign …
  - `apis.ts` puts them together: a router that hangs on another one in the next file, prefixes from constants and settings, and which code asks
    for which address, also from one language to another. What kind of part something is (model, service, job …) is in `groups.ts`.
    `web.test.ts` has a small app for each framework with the whole list it has to give.
  - Search (`search.ts`): words of names, comments and addresses, words that mean the same (`synonyms.ts`), typing mistakes, and closeness in meaning by a small table of
    words that ships with the app (`meaning.ts`, `meaning/`); nothing goes out. When nothing fits the closest are given, marked as such.
  - What an API takes and gives (`data.ts`; `pythonShapes.ts`, `scriptShapes.ts`, `typedShapes.ts`) comes from its serializers, models, types and schemas. `flow.ts` follows which page asks for which API, through hooks and
    services, so it can say what a page needs, which APIs nobody calls and which fields nobody reads. Not followed: GraphQL.
  - Two folders are read together when the user picks it at "Read together with" (`links.ts`, kept as `codeLinks` in the settings), and by themselves when a chat works in both.
  - Which files: what git knows or would add, so nothing that is ignored; also never installed packages, build output, made files and files
    with keys. Nothing is written into a repo.
  - Always as the disk is: before each answer the list of files, their size and time are compared, only what differs is read, and what is
    gone goes from the map too. So an answer is never old, whoever changed the files. A tenth of a second in a repo
    of 1,300 files; the first time 4 seconds.
  - What the page shows is made again at most every 5 seconds, piece by piece, and only while somebody looks. Agents always get the newest.
  - The folders of the repos, and copies that were just used, are also watched (`workspace/watch.ts`, up to 24): the page changes by itself within
    half a second and keeps a list of files that are new, changed, moved or deleted, with the functions that came, changed or went. Changes from while the app
    was closed are found at its next start.
  - A chat's own copy of a repo: the contents are kept once by what is in them, so a new copy only costs the list of its files. It is read
    when the chat gets its folder. A folder that is gone is forgotten.
  - Agents are told to ask it before they search (`CODE_MAP_TEXT` in `tool.ts`: the chat's agent, its helpers, those of other repos and other programs), and helpers
    start with the short text about the repo too. Who searches by text for the name of a function or class hears of the map beside the result, at the
    first time and again after several (`nudge.ts`; the search itself goes on). Only Claude: other programs have no place for such a word.
  - `repo` takes a name, a branch of this chat or the full path of any folder with git that the agent may read, so a worktree needs no entry anywhere. When a chat works in
    several folders, or another one was asked for, the answer begins with the folder. Asked while a folder is read for the first time, the call waits up to 50 seconds.
  - One tool, `code_map`: overview, apis, find, show, code, uses, reach. Answers are short: the overview and long lists name no files, and code
    comes only when it is asked for. Of a few it says where to look next (`file:line`). A use that can't be told for certain
    from the text (a method called on something unknown) says "maybe". The start of a chat has a short overview, the same for the whole chat.
    Helpers and other programs than Claude have the tool too. Code that a guardrail closes is not shown.
  - Edge: a very big repo that is not read yet (it says how far it is, and to search as usual until then); two answers at once; a file that
    changes while it is read; the same file in two repos.
- **More than one repo or folder in one chat** (asked for by the user on 23 Dec, made simple on 24 Dec; `workspace/folders.ts`): a chat has
  one plain list of folders, and its agents work in all of them with their normal tools.
  - Look: `connections` names every repo of the list, the working folder and GitHub, its folders, branches and the chats there.
    Every repo of the user is read without asking, also what isn't committed there: those of the list and of the working folder, and
    those on GitHub that they may push to, which are fetched; for a few files only those. Asked once: repos of others, and closed ones.
    Secret files and the guardrails of that repo hold there too.
  - Add: any agent of the chat, main or helper, with `add_folder`; the user with "Add another repo or folder". By name: a repo of the list,
    the working folder or GitHub, on a new branch or one that is there; it gets a folder of its own, or the one that branch has. By path: any
    folder of this computer, taken as it is, also without git. Who adds it gets the path and the rules there, and works there itself.
  - No question for the user's own repos. Any other folder is asked once. Never: the home folder, the app's own, folders with keys, the
    main branch, somebody else's fork, or from Brainstorm and Detail. Without the right to push it is asked first and only prepared here.
  - Chats that an automation began are stricter: only their main agent adds, and it asks unless the repo is connected.
  - The head names every one with its branch ("+2" when narrow). Code lists all, the open one with its files; Changes has a part for each
    repo; Pull requests a row for each. One without git is only in Code. Comments on lines go with the next message of the chat.
  - Two chats work in one folder at a time only when the user presses "Allow both". It is asked above the message that waits, with the name of the other chat and that nobody can tell afterwards who made which change. That holds for both until the app is closed (`together` in `runs/RunManager.ts`). "Undo" covers the chat's own folder only.
  - Taking one off (Resources) deletes no files. On Auto each repo with commits in a folder of its own gets its own pull request.
  - Chats from before that gave work to an agent in another repo still show it, with its talk, under Agents.
- A message to one agent goes to it with its next step (`backend/src/runs/helpers.ts`): first "Sent", then "Read". If it is done
  before that, the main agent gets it as a message; if the user stopped the whole chat, it waits there. The main agent is told
  what the user wrote to it. "Stop this agent" works at its next step too. Only the page can do both, and neither allows
  anything a guardrail asks about.
- **Later and by itself** (asked for by the user on 23 Dec): all in the clock beside Send and in rows above the message field.
  - A message goes later: in 10 minutes, in an hour, tomorrow morning, at a time, or again and again with an end that has to be set (times,
    last day). At least 5 minutes apart, never two waiting, only when the chat is free. Three failures in a row or the chat's limit
    end it, and the chat says so. Off or asleep: one is sent at the next start when it is not older than a day, else it waits for "Send
    now"; a repeated one leaves out what it missed. Works only while the Mac is awake and the app runs; the dialog says so.
  - An agent can plan the same for itself, 3 at a time, only when the user asked for it or something it started needs watching. Woken, it
    knows why and what it said last; "Nothing new" answers are one folded line. After 20 without a word of the user it stops.
  - **Programs** (python, node, bash) go on after the answer, started by the user or the agent, with the packages of their folder. 3 in a
    chat, 8 in all. An hour at most; longer or without an end is the user's click. The row shows the last line, opens to the output,
    and has Stop, or Start again. The agent reads what is new and can be woken at the end, at a failure, or by a text.
  - Starting one is checked, asked about and remembered as the command it is (`asCommand` in `backend/src/later/running.ts`): guardrails,
    what the agent may do, cards, the lock. Not in a mode that only looks, not by helpers, not in a chat without a repo.
  - On Auto the work waits while Claude waits for its program or for a time it planned, and says for what. When nothing can wake it any
    more (stopped, app closed, time up, taken out), Auto goes on within seconds and tells Claude why.
  - It ends with everything it started: at Stop, when its time is up, when the chat is archived or deleted, when the app closes, and at the
    next start after a crash. It is never started again by itself.

- **Ask Claude for what the app can do** (24 Dec, asked for by the user; `backend/src/doing/`): "make an automation that…", "archive my finished
  chats", "commit this". Claude looks things up at once (`app_look`) and asks for the rest (`app_do`). Only with Claude, never by steering the screen.
  - What counts is a card in the chat and in the Inbox, with the real values looked up by the app: repo, branch, message, each file or chat by
    name. Yes runs exactly that, once. No, or own words in its field, does nothing. A yes written as a message is no yes.
  - Several steps stand on one card, 10 at most. It stops at the first that fails; the card then says what was done and what was not. "Stop"
    ends one that runs or waits, for example "merge when green" (2 hours at most, while the app runs).
  - If something on the card changed since it was made, nothing runs and the card says what. After a long wait the steps still to come are looked at again.
  - At once, with only a line in the chat: a chat's name, settle a chat, the ticket of this chat, a link to a page.
  - With a card: accept, take back, reject, commit, push; pull requests (open, merge, ready, run checks again, comment, review); chats (start, write
    to, stop, archive many, delete), copies, remove a repo from the list; automations (make, change, turn, run, delete); tickets (move, comment); plugins, skills,
    MCP servers; an artifact deleted; twelve settings. Settings that hold agents back can only be made stricter.
  - Claude says where the button is for all else: previews, agents, rules, models, folders, and what is never possible (docs/design.md).
  - A new card takes the place of the one before in the same chat. A chat an automation started, a part in another repo and helpers can't ask for anything.
- **Stop, Pause and Continue** (24 Dec, asked for by the user) are round buttons in the message box beside Send. With nothing written they
  stand in its place. Where the message box is not on the screen (Code, only Details) they stand in the head.
- **Pictures** (24 Dec, asked for by the user): small squares in the message box, larger in what was sent, and those of the chat's own
  folder that Claude names in its text. A press shows one over the whole window: previous and next, larger, open, save
  (`frontend/src/ui/Pictures.tsx`). A picture from the web stays a link: loading it would tell its server something.

### 5b. Code: a full editor for the branch (asked for by the user on 22 Dec, not in the pictures)
Two big tabs on top of every chat page: **Agent** (everything built so far) and **Code** (a whole page editor on the same
separate copy). Switching keeps both as they are: running answer, scroll place, open files, unsaved text. In the address, so
a reload returns to it. `Cmd+Shift+E` or a button jumps between them; a path in the chat opens there at its line.
Built with Monaco (the editor inside VS Code, MIT) in our own look; no whole VS Code server. Names, imports, problems and fixes come from the project's own TypeScript,
ESLint, Prettier, Ruff and Python types (`backend/src/language/`), which run without the internet and can't change a file. Pyright,
Ruff and Oxlint are fetched when first needed, pinned by checksum, and only stand in where the project has none.
- **Around it:** a narrow row of signs picks the list on the left (files, search, changes with their number) and holds how the editor
  looks. The list's width can be dragged and is kept, Cmd+B hides it. One status line at the bottom: branch, changed, to push, problems, line,
  indent, line ends, language, size; what can be changed there is a button.
- **Files:** tree with new file, new folder, rename, move by dragging, duplicate, delete (to the Mac's Trash), copy path,
  copy, cut and paste (also into another chat; Option while dragging copies), files and folders from the computer by paste, drop or "Add files" (`logic/bring.ts`,
  `/api/code-file`, any size; `.git` and `.DS_Store` stay out; never replaces: a taken name gets "copy"),
  ignored files paler, hidden on demand. Several are picked with Cmd or Shift. "Show in Finder" and "Open with" (`workspace/outside.ts`; only on the computer itself, only programs macOS names for the file). Colour and letter say what differs from the last commit, a quiet letter what this branch committed. The
  open file is shown in it. Keys as in VS Code. Cmd+P opens by name (Cmd+P, Enter = the file before), Cmd+Shift+P or `>` lists what can be done.
- **Editor:** several open files as tabs, two side by side with a line to drag, save (Cmd+S) and save all, unsaved mark, find and replace, go to
  line, folding, several cursors, colours for all usual languages, problems and completion for TypeScript, JavaScript, JSON,
  CSS and HTML (what Monaco has); images shown. One click only looks at a file (slanted name, the next one takes its place), two clicks or
  typing keep it. Tabs can be dragged, closed with the middle button, and have a menu. Above the text the path, down to the function one is in.
- **In the text:** marks in the margin show lines that differ from the last commit; a click, or "3 changes" in the path line, shows the old lines above the new ones (`ui/code/Peek.tsx`): next, previous, undo this one, compare all. Size of the letters, wrapping,
  the small view of the file and heads that stay at the top are the user's choice, kept in the browser. Scroll and cursor are kept for each file.
- **Search and replace** in all files, with case, whole word, pattern, and only/not these files.
- **Changes:** against the last commit and against where the branch started, side by side or in one; stage, unstage, throw
  away a change (asks), write a commit (the same box as in the chat's Changes, `ui/code/CommitBox.tsx`), history of a file and of the branch. Push goes through the Pull request page's code.
- **Terminal:** real shells in the chat's folder (its copy or the user's own), several, closed with the chat (xterm + node-pty). One place below Agent
  and Code alike (24 Dec), so it stays as it is when switching; a button in the head or Ctrl+`, its height can be dragged. In a chat with
  several repos it is in the one that is looked at. Not in a chat without a repo. It is the user's own
  terminal: guardrails are for agents and don't hold here, and agents can't type in it or read it.
- **Ask Claude:** mark code, "Ask in chat" or "Change this": it goes to the chat with file and lines.
- **Together with an agent:** the file on screen follows when Claude changes it. If the user has unsaved text in that file,
  nobody's text is lost: both are shown to choose. Saving while Claude works is allowed; Claude is told which files the
  user changed before its next message.
- Edge: huge, binary and non-UTF-8 files (never saved in another encoding, and with other line ends only if the user picks them); file deleted or
  branch changed underneath; two browser tabs with one file; links out of the copy (not writable); secret files open for
  the user only, never sent to the chat; read-only files; names that differ in case only; folder of 50,000 files; server
  away with unsaved text (kept in the browser); chat archived or its copy gone; quit with a program running in the terminal;
  only our own page may open the terminal or write files (origin check, and test it).
- **Files that are not just text** (30 Dec, asked for by the user; `logic/viewer.ts` picks by the ending, `ui/code/view/` shows): tables (xlsx, xls, ods, csv …),
  PDF, Word, slides (words and pictures only), Markdown, HTML, SVG, notebooks, video, sound, pictures. Each viewer is loaded with the first file of its kind.
  - What is text too has "View | Text", kept per kind; HTML begins with Text, the others with View. View shows unsaved text; going to a line opens Text.
  - Nothing in a file runs and nothing is loaded from the web. The bytes come from `/api/raw-file`, never for files with passwords or keys.
  - Rows of a table grow with their text ("Wrap text"), columns are dragged or fitted with a double-click, a double-click or Space shows all of a cell.
  - Tables show values as formatted and formulas, no colours or charts, up to 100,000 rows; in a CSV "007" stays "007". Old .doc and .ppt can't be shown: "Save a copy".
  - **Archives** (`workspace/archives.ts`, by `bsdtar`, there on every Mac, on Linux from `libarchive-tools`): click to look inside, unpack with the buttons or a right click.
    Never replaces anything; links that lead out and `.git` folders are left out and counted. Edge: with a password, damaged, no room, tool missing.
- Phone width: tree and editor one at a time; the terminal takes the place of all else until it is hidden.
- Play buttons (`backend/src/workspace/plays.ts`): beside the path for the whole file, in the margin for each test or script. The page only
  names one; the command is made here and typed into the user's terminal. All runs share one terminal while nothing runs in it. The
  file is saved first. Nothing is offered when a name holds signs that would press keys in the terminal.
- Quick to open: the page and then the editor are loaded in the background once the chat is shown. The tree and the terminal wait neither
  for the editor nor for what git says is different.

### 6. Brainstorm mode (`Brainstorm`)
Thinking an idea through, like with a colleague at a whiteboard. Claude looks at the code first; then short messages (150 words at the most, no
headings, tables or lists of files): what it understood, the one thing worth knowing, one question and why it asks. Asked for an opinion, it
gives one first. Later two or three ways with its pick; at the end what was agreed. Choices come as a question card; Answer, You decide, or own
words. Decisions on the right, in the tab Memory. The same when somebody in Auto or in a chat without a repo wants to brainstorm.
No file can change in this mode (enforced, not asked for in the prompt).
- A mode is over with the next message in another one: the chat and Claude's memory say so, and only the tools of the new one are there. The
  line of an answer says the mode it ran in.
- What holds in a mode is a few lines in the start text; how it goes comes with the first message in it, on Auto with the way Claude picks, and
  again after the chat was shortened. One text for each way: `backend/src/tools/ways.ts`.
- Edge: several questions at once; more than one choice allowed; question open at a restart; an answer changed later;
  user writes a message instead of answering; Claude ends without a question; the mode changed while Claude answers.

### 7. Detail mode (`Plan`)
The change worked out in full, as a document on the right, in this order: Context (what and why, where it is now, what was decided, other repos
that use it: still works, must change, not checked), Logic before and Logic after (beside each other, below each other on a phone; each step with
its place in the code), Code changes (step by step: who does it, in which repo if it is another one, the skill or rule it follows, each file with what changes in which function,
code where the exact words matter), Test cases (set up, do, must come out, file; new, edge case, must stay the same; the command), then
Risks and Still open if there are any. Kept as `plan` in the data; people read "Detail".
Comment on any part; Edit plan (every part); versions; Start coding (goes on in Auto with the plan). Older versions stay readable. No file can change.
- A plan names places by repo and path, never by a folder of this computer, and says nothing about branches or copies: those are the app's. At the
  start the repo of such a step goes on the chat's list (`add_folder`), on a branch of its own; the user's folder stays as it is.
- A plan with something missing is sent back to Claude with what is missing, before the user sees it (`planGaps` in `shared/plan.ts`).
  The user's own version may leave out what it likes. Plans from before these parts open and start as they are.
- Agents read only the part they need (`chat_notes`: context, before, after, changes, tests, step 2); the tester gets the test cases.
- Edge: plan changed while the user edits it; Start coding clicked twice; branch moved since the plan was written;
  a rejected plan; an empty plan.

### 7b. Investigate and Debug (added by the user on 23 Dec)
- **Investigate** finds something out: the answer first, then what shows it with file and line, then how sure it is and what it could not
  check. No file can change.
- **Debug** finds the cause of a mistake and proves it before anything changes, then fixes it as small as possible with a test that failed
  before. A big fix, one in another repo or on live data is not made; it offers Detail. Commands and changes ask as everywhere.

### 8. Preview (`Ui`)
No mode of its own any more, a tab in every chat of a repo with a page. Live preview of the repo's own dev server, Before / After, phone width, click something in the page to comment on it.
- The tab is only there when the repo has a page to start or the user said how one starts. Nothing is started to find out.
  Without a known page "Preview" is behind the "+" at the end of the tabs: it opens the same form (command, folder, port), kept per repo.
- A port said by hand is the one it always gets; one that is taken is said, never shown as the repo's page. "Before" and "After" then
  take turns. With a port and no command the page runs already: it is only shown, never ended, and has no "Before". Only a port is
  kept, so it is always this computer; the app's own ports are refused. Only our page can say or start it, no agent.
- Needs a start command per repo: found, asked once, remembered. Port picked free.
- What is found (`backend/src/preview/apps.ts`): what the user said; the starts of `.vscode/launch.json` by their own names (tasks that start something also without it), also those
  of several programs; every app in the repo, also in repos inside it that git leaves out (package.json, manage.py, uvicorn, flask,
  streamlit). "All apps" is the biggest start of the launch file with the web apps it forgot. What only joins a running program or needs
  the editor is left out, with one line. "All apps" names what it leaves out (never installed, or beside the project) and how to start it. Is an app's folder empty or its start file gone, nothing is started and the reason is said.
- Several programs: one start, one stop, a state and an output for each; a click shows the page of another one. One in the page that
  asks another at its own port is led there. A port that is taken moves and the page says who still looks for the old one.
  They start by themselves only after the user started them once in this repo.
- Several at once, picked by the user: ticks under "Start together with it" (any app or start of the list, remembered per repo), and
  "Start another" beside what runs. Each can be stopped and started by itself while the others go on; the last one stopped ends the preview.
  One that lacks its packages says so; the others start.
- "Output" shows the command, the folder and what the program writes. The terminal button opens a terminal of the chat below, in the program's
  folder and with its settings: one that is off or failed is run there at once, for one that runs the command only stands there. Pressed
  again it is the same terminal when nothing runs in it. One that failed shows its error line first, then what can be done, then all it wrote.
- Each program gets the packages of its own folder. Missing ones: said, with what would run; "Install and start" is the user's click.
- Which Python (`backend/src/workspace/pythons.ts`), the same for the preview, agents' commands and the user's terminal: the one the
  launch file names, the nearest up from the folder, the only one there is. Several and none belongs: asked once per folder.
- Nothing opens a window: the lock refuses it, and stand-ins for `open`, `osascript`, `code` note what was wanted, so the page can say it.
  Steps the launch file wants before (`preLaunchTask`, of a group and of its entries, with `dependsOn`) run first, as in an editor, with their
  output here. They can reach out of this computer (tunnels, webhooks), so such a start is only ever the user's own press of Start: never by
  itself, never by an agent, and it does not end after 10 minutes unseen. A step that fails is said and the programs start all the same.
  A watcher (`isBackground`) counts as done when it says it is ready. What steps leave running ends with Stop; its pages are found by their
  ports and shown too, an app's page first.
- Launch files: Python, Node, terminal commands, browsers (they say which page), Go, Ruby, PHP, .NET, Rust, C and C++, Dart and Flutter, bash.
  Entries that only join a debugger are left out, unless a step starts something. Tasks that start something ("Start …", "dev", "up") are
  offered too, not those that build, test or stop. No breakpoints; `postDebugTask` is not run.
- A file with secrets the launch file names is only handed to the program: its values are not shown, logged or given to Claude.
- Edge: no web page in this repo; server fails (show its last lines); slow start; port taken; crashes later; page
  refuses to be shown inside another page; dev server is left behind at stop, chat delete and quit (it must not be);
  only addresses on this computer are opened; "Before" when there is none.

### 9. Pull request (`PullRequest`)
Push the branch with the right account, open the pull request, checks, comments, Let Claude answer / Reply, merge.
- Edge: nothing to push; unsaved changes; branch behind or in conflict with main (offer to let Claude fix it); a pull
  request exists already; no rights; draft; checks missing, running, failed, run again; review needed; merge not
  allowed by the repo's rules; merge style not allowed; closed or merged on GitHub meanwhile; new commits pushed by
  someone else (never force-push); fork. After a merge offer to remove the copy, never with unsaved work in it.
- In a chat with more than one repo the tab lists all: branch, number and title, state in words, new comments, and which is merged
  first and why. On top "1 of 2 merged, 1 needs you", on the tab "1/2". A click opens one with all its actions. Merging the second
  before the first says so in one sentence and doesn't stop it. With one repo the tab is as before.
- One merged before the chat began is not the chat's: no button, no "Merged" in the left bar. The tab names it in one line.
- **All of the repo** ("All in <repo>", in the same tab, no page of its own; also in a chat without a branch): the open ones with
  number, title, author, branch and state in words, then the branches with work the main one doesn't have and no pull request, and
  if they are only on this computer. The chat's own stays what opens first.
- **New from any branch:** from, into, title, text, draft. It says what is sent and what is only on this computer; the push is part of
  the click. "Let Claude write it" writes title and text from the commits; what stood there can come back. What was seen is what is
  sent: new commits in between stop it. Own commits of the other branch that nobody sent are named first (`GoAlong`).
  Edge: has one already (open it); nothing to send; branch gone; others pushed to it; only right to read; no GitHub.
- **In one:** Overview, Commits (each with its files and lines), Files (the same as Changes in 20, "See all changes" fills the window as in 5) and Revisions. Each part is asked for
  when it is opened; commits and revisions once for each newest commit. Of others only what GitHub allows: read, comment, and merge or
  run checks with the right to; the chat's agent does not work on them.
- **Revisions** = what the author sent at one time, from what GitHub knows about pushes to the branch. Where it doesn't say (a copy of
  the repo, an older GitHub): from the force pushes and when commits were made, and the page says so. What changed from one to the next is read by git
  on this computer; when the main branch came in meanwhile, its changes are taken out. A state GitHub no longer has says so.
- **Ask Claude** about all of it, a commit, a revision or some lines: words and a file go into the message box of this chat, and the user
  sends it. The file is marked as the words of other people. "Look for problems" in all of an open one is the Reviewer (20).
- Address: `pr` = `all`, `new/<branch>`, `23`, `23/commits/<commit>`, `revisions/3` (without a number: the chat's own).

### 10. Auto mode (`Auto`)
Claude says first which way it goes: brainstorm, ask, plan, investigate, debug, code or the page. A change goes on: Plan, Code, Test and fix, Review, Pull request, Watch checks, with real agents and the timeline on the right; each
helper can be opened and told something; Pause; money used; "Stop for me" choice.
- Edge: a question in the middle; tests never pass (3 tries, then asks); repo without tests; time limit hit;
  pause in the middle of a step; restart in the middle; two coders on the same file (each its own part); a helper fails;
  checks never finish; user writes in the middle; usage limit of Claude reached (say until when, go on after).
- As built: no page of its own, "Steps" is the first tab beside the chat (on a phone a line above the message box leads
  there). A round begins when the lead says that files have to change; a question only gets an answer. The lead reports each
  step, the app checks it: "passed" counts only when the app saw that command run and end well, with no change after it. An agent in a step opens in "Agents".
- The app pushes the chat's own new branch and opens the pull request, never an agent; a push or merge by one is blocked.
  It fixes failed checks and conflicts up to 3 times. Merging is the user's click.
- "No pull request", "don't push", "only local" holds (`auto/kept.ts`): the round ends with the commit and says where the work is. It holds
  for the parts in other repos too. An agent can only say that nothing is sent; sending after all takes the user's yes or their click.
- "Stop for me": only when needed, after the plan, before the pull request. A branch that was there before is always asked about.
- In the user's own folder it ends after the review: no commit, nothing sent.
- While it works on a branch, automations leave its pull request alone and take what is still open after that.
- "I take over" (on the question, or in Steps) holds for all that comes after it: no steps, no questions, Claude does only what the user writes.
  "Let Claude lead again" in Steps, or starting a plan, ends that. About a step it does not finish, the user is asked once; after their next message it ends.
- Changed documents (`.md` and the like) alone begin no round.

## Track 2: agents, rules and what needs you

### 11. Settings (`Settings`)
- One page for each section, each with an address of its own. "Providers" lists the programs chats can work with (`shared/providers.ts`). Each shows its accounts: add,
  rename, remove, sign in again, and which one all chats use. A chat can have another one: in the list of models, below the models.
  Built after T3 Code (`docs/licences/t3code.txt`): a card for each with its state, who is signed in and a switch. Open it to install or
  sign in in a small terminal; when that ends the app looks again and turns the program on once it is ready. Cursor's install command is only
  shown: its maker's docs no longer name it. Models can be hidden from the picker (a chat that has one keeps it) or added by name.
Everything on the page, saved at once, used by the rest of the app: accounts, refresh time, folders, start mode, own
Claude Code settings, pull requests only, Jira. Where all agents stop, minutes per chat and how many work at once are on the page Limits.
- One settings store in the backend with checked values. Both tracks read it.
- **Saved messages** (General, 28 Dec): a name and a text, picked with `/`. The bookmark under a message of the user saves it.
- **Version** (General, 28 Dec; `backend/src/version/version.ts`): this one and the newest on GitHub. It only says so; the user gets it.
- **Backups of your chats** (Folders and copies, 28 Dec; `backend/src/db/backups.ts`): see "Backups" in `docs/design.md`.
- **Don't keep flagged messages in the chat** (General, off at the start; `backend/src/chats/flagged.ts`). With it off, a message that Claude's
  safety check stops is only named as that. With it on, the message, all of that answer and the files only it had leave the database and every
  open page; one line stands in their place. Nothing is ever sent again or reworded by the app.
  - Claude goes on from before the message (`cutBefore`); a flagged first message starts a new session, and the chat gets its name from the next one.
  - Changed files and commands that ran stay, the line says so, and Undo still works. An answer that went on after a restart or a limit counts as one.
  - Claude Code tries once more by itself, some models hand over to another one. When that answer is good it stays; only the stopped part
    leaves the page. Claude's own memory of the chat still has that part: it can't be cut out without losing the good answer.
  - A helper that was flagged is only named. Auto stops its round and says why. Waiting messages go on.
  - Not covered: Claude Code's own file on this computer and what Anthropic keeps, a branch already named after the message, other programs
    than Claude, and a message after which the chat went on in the terminal.
- Folders, "Copies of repos" (`backend/src/workspace/copies.ts`): every copy by repo with its chats, last use, size (measured in the
  background, without packages of the user's folder) and what is in the way. Remove one, or all that are safe. Branch and chats stay;
  the next message makes the copy again. Only the page may remove.
  - "Remove copies nobody used for": Never (the start), 3, 7, 14 or 30 days. Looked at a minute after the start and every hour. Only
    copies the app made, with everything committed and sent or merged, nobody at work or waiting, no open terminal or page.
  - Files git leaves out that are no packages, caches or builds (a `.env`, data) keep a copy from going by itself. They are never
    opened, only named in the question when it is removed by hand.
  - Leftovers: copies without a chat, and entries in git whose folder is gone. Worktrees the user made elsewhere are never listed or touched.
- Jira: site address, email and API token typed by the user, tried before saving, token in the Keychain. Disconnect
  removes it. Edge: wrong token, site unreachable, token ended later.
- **This computer** (asked for by the user on 23 Dec; `backend/src/computer/`). By itself it only reads the Mac and changes nothing.
  Agents may look; only the page sets.
  - **Running now and Controls** (asked for by the user on 24 Dec; `programs.ts`), also from the phone: apps with their helpers as one, and
    background services, with memory, processor and ports; those of macOS and of other users are left out. Quit asks the app like Cmd+Q, so it
    can ask whether to save; a service is stopped in `launchctl`, or it would come back; Force quit ends it at once. Z7 Code and the app it
    runs in can't be ended. A row belongs to one process and its start time, so a number used again is never hit. Of a command line only the
    name of the script is shown: the rest can be secret. Open an app, volume, display off, sleep. No restart: after it nobody is signed in,
    so the phone could not come back. In a chat Claude can look, and end or open something with a card.
  A line on every page only while something here holds agents or the disk is nearly full.
  - Keep awake: while agents work (the start), always, never; the display too (off). At most one `caffeinate`, bound to the app's
    process, so none is left when the app dies. It ends a minute after the last work. Work = chats, their programs, questions to
    Claude, and what is planned within 30 minutes. Waiting for the user is no work. Not on a battery below the mark.
  - Lid closed (off): `caffeinate` can't help there, only `pmset disablesleep`, and that needs an administrator. Switching it on lets macOS
    ask for the password once; allowed is then only this switch and removing the permission, in one file for `sudo`. It is on only while the
    Mac is kept awake. A small program holds it and puts sleep back when the app ends, also after a crash; a power cut is tidied at the next
    start. Afterwards a Mac with its lid closed goes to sleep. Switching it off gives the permission back. Only on the computer itself.
  - Battery: below a mark (15%, can be off) all agents stop through Limits, with a notice 5 points before. They go on on power, or
    5 points above it. At most 2 agents within 10 points of the mark, or while the Mac saves power. No battery: not shown.
  - Internet: nobody is asked while all works. After a failure, or with no network for 12 seconds, it is looked every 20 seconds, later
    every minute. A chat that broke off goes on once; new messages wait; looks at GitHub pause. Only Claude unreachable is told
    apart. Behind a proxy or another address for Claude only that one is asked, and nothing is called offline.
  - Disk: low under 10 GB, nearly full under 3 GB: then no new copies, clones or installs. The largest copies that can go are named;
    nothing is deleted by itself.
  - Memory: the Mac's own word for it. Really short twice in a row: no further agents start, those at work go on, "Start them anyway".
  - Cost when idle: network addresses every 5 seconds (no program, no traffic), disk each minute, battery every 5 minutes.
  - Edge: a tool that fails, hangs or is missing is "not known" and never stops anybody; readings that go up and down; waking from
    sleep; the app killed while all wait; battery and a limit at once.
- **Phone and other devices** (asked for by the user on 24 Dec; `backend/src/link/`, `remote/`; what keeps it safe is in design.md). Off at
  the start. It says first that all devices sign in to Tailscale with the same account; an iPhone or computer needs its app, the Android app and
  this computer need nothing more.
  - Switched on it names the one thing that is missing, with a button: sign in, be let into the network, HTTPS names. Then the address.
  - 1. Get the app: a QR code with the address of the APK in the latest release (`APK` in `logic/devices.ts`). Beside it: what to do when
    GitHub says "not found", as the project is private for now.
  - 2. Connect: QR code, link and a code, once and for 5 minutes. The phone types the code; a dialog over any page here names the
    device and asks. Closing the dialog is a no. After 5 wrong codes, or when the time is over, a new link and code.
  - "Sign out" of Tailscale stands under the switch while Z7 Code has a place in the network, also when it is off (asked for by the user on 30 Dec), with a question before.
  - The list: name, here now or last seen, rename, remove (ends at once).
  - On a device the same pages. Not there: this page, accounts, sign-ins, keys, tools and guardrails (said when tried), previews of a
    repo's page and artifacts (said in their place). No connection: check Tailscale and that the computer is awake.
  - The Android app (`android/`): sign in to Tailscale, scan, type the code. Then the page. No answer: Try again, or More: scan anew,
    another Tailscale account, the Tailscale app instead. In it this page has only "Connect to another computer". Files can't be saved
    from it yet, which it says.
  - Home Screen: name and icon come from `frontend/public`. An iPhone keeps that apart from Safari, so it is paired once more.
  - Edge: the port is taken, no internet, the helper is not built or ends, the phone slept, removed while it is open, two pages asking.
- Edge: moving the working folder (existing repos stay where they are, say so); a limit below what is running now;
  bad values; two tabs editing.

### 12. Agents (`Agents`)
List, open, edit, save, make one from a sentence, try in a chat. Built in: Team, Planner, Coder, Debugger, Tester,
Reviewer, UI designer, Investigator, Module writer, Specialist (whoever starts it says who it is; nobody picks it for a chat), Rule writer. Planner, Coder, Debugger and UI designer have pages about their work
(`backend/src/skills/know/<agent>`), which they open when they get there; an agent with the same name in the skills repo gets them too. Global ones from the team rules repo, repo ones from `<repo>/.code/agents`.
- Read the layout that exists in the team rules repo (`docs/format.md` there: `global/skills/agents`,
  `repos/<repo>/agents`, `repos/<repo>/skills`) next to the design's layout. The agents of the open repo show in the picker.
- Under the agents: the skills agents get in this repo and where each comes from. Of the shared ones (`global/skills`) a repo gets exactly
  those under `skills:` in its `repo.yml`, plus its own; all of them when there is no such file or no such line, and in a chat without a
  repo. The shared ones it doesn't use are folded below. A name that doesn't exist, or a `repo.yml` that can't be read, is said there and
  in what a chat was given; with an unreadable one the repo gets all shared skills until it is fixed.
- What an agent may use is enforced by the app, not only written in its text.
- A helper can start helpers of this chat for a part of its own work, and those start nobody. Whom: `helpers` in its file; when it says
  nothing, a coder gets tester, reviewer and the repo's own, a planner and a debugger the repo's own, and all of them the Explorer (`helper`). A helper of
  another repo starts nobody. Each can also start more of its own kind, for parts of a big job (a coder three coders). At most 4 for each and 12 in one answer. One that a helper started may change files when the one above may; two may change one file, each its own part: whoever comes second has to read it again first, and the one before is told at its next step. It may no more than
  the one above it, and the guardrails of both count (`asStarted`, `helperStarts`); it may run plain test commands without a question
  when the one above it may change files. Who started whom comes from Claude Code (`providers/claude/lineage.ts`); if that is not
  known, starting is refused. The money it shows and the time limit count all of them.
- The main agent can suggest another agent, another mode, or both (`suggest_switch`, `backend/src/auto/switches.ts`, `frontend/src/ui/chat/SwitchCard.tsx`). A card above the message box asks for 10 seconds, with a bar that runs out. Only a yes switches:
  when the answer ends, as if the user had picked it, and a message of the app starts it in the same conversation. A no, no answer or Stop: it goes on as it is and doesn't ask again before the user's next message. Another pick of the user in the
  meantime counts more. At most 4 switches for one message. Not in chats of automations or parts for other repos.
- The main agent of every chat, whichever is picked and also without a repo, can start the Explorer (`helper`), several at once: it only looks
  things up, and may use no more than that agent (`withHelper`). It is left out when the agent's file says `helpers: none` or `[]`.
- Edge: broken file (show which and why, the others still work); same name global and in the repo (the repo wins);
  changed on disk or by git while open; saving in a repo that is behind; an agent deleted while a chat uses it (the
  chat keeps the copy it started with); no team repo; rules repo is a symlink; names that would leave the folder.

### 13. Rules (`Rules`)
Global and repo rule files, when each is read, edit and save, and the rule writer beside it that proposes lines which
the user adds. Rules are really given to the agents, at the moment the page says.
Those that always hold stand in full at the start, first for every repo, then for this one (which wins); pages, skills and tools only
with a line each on when to open them. A rule, page (not `index.md` and `overview.md`) or skill (`files:`) about a file comes with the
file when the agent reads it; one that changes such a file without having had it is stopped once, reads it, and goes on. The coder says
at the end what it followed, the reviewer checks against the same rules, and the helper's row in the chat names what it read.
What a repo has for Claude Code counts the same: `CLAUDE.md` (also in a folder, for the files in it), `.claude/rules`, `.claude/skills` and
`.claude/agents`. Until the user says yes to that folder they are only read; its settings and hooks wait. After a no only `CLAUDE.md` counts.
- "I tried it on your last 10 changes" may only be shown when it was really done.
- Edge: file changed meanwhile (never overwrite: show both); rules that disagree; too long; not UTF-8; secret in a rule
  (warn); saving writes a file in the repo: say it is not committed yet.

### 14. Guardrails (`Guardrails`)
Never, Ask me first, Stop at. Add, change, remove (built-in ones can't be removed), test an action, stopped this week.
- What an agent may use (Skills page) holds for its commands too (`guardrails/agentCommand.ts`). Without "Change files": what only
  looks runs, what changes is refused, what the app can't judge (a script, tests, a database client) asks the user; notes in the
  temp folder are fine. Without "Web": no website, this computer is fine. Without "Jira": no Jira site. A helper starts no Claude.
- A helper gets what the user allowed it, also where the main agent may not. "Always in this chat" is only a yes to the
  guardrails named on the card.
- "Database changes" for connected tools: whole statements count (`DROP TABLE x`, `insertMany`), ordinary words ("create a page",
  "merge into main") don't; in doubt it asks. A tool named after a database also asks for half a statement and for what its action
  is called (`delete-many`).
- One engine decides for real actions and for "Test an action", so they can't differ. It can be tested as one of the agents. A repo or agent can add, never remove.
- Edge: a command inside another (`sh -c`, `&&`, pipes, `env`, `git -C`), a script the app can't look into (say it is
  best effort), MCP tools, a rule that matches everything, a broken rule file (then the strict side wins), limits hit in
  the middle of a step.

### 15. Inbox (`Inbox`)
Every decision in one list, oldest danger first, with its own page: allow something, answer a question, plan ready, a
drafted reply or review to send, a ticket that is due, something Claude was asked to do in the app (5). Below: what agents do now and did today.
- **One list, newest first** (asked for by the user on 29 Dec; `backend/src/inbox/feed.ts`, `frontend/src/pages/Inbox.tsx`): "Needs you" on top, then Today, Yesterday, This week, Older. One row for each
  pull request, issue, ticket or chat, however much happened there. What is new is bold until it was opened. Tabs: All, Needs you, Tickets, GitHub; Mentions and Archived are in the menu beside the title.
- **Tickets and GitHub** (moved here from the page Automations, asked for by the user on 29 Dec: it was the same thing twice): all that are open, not only the news. GitHub has "Waiting for your review" first (20),
  then by repo; Tickets has Jira with its boards (18). A picked one shows what happened, and a drafted reply with Send, Edit, Skip. One that is no news opens beside the list of its kind.
- **Archive** takes a row out of the way until something new happens there; then it comes back by itself. What needs the user can't be lost that way: it stays under Tickets or GitHub too.
- **Mentions** are found wherever the user's name stands: issues, pull requests (also closed ones), discussions, and text and comments of Jira tickets, 30 days back the first time.
  Those from before start no automation. Mentions of a whole team are not looked for.
- A decision is one record. Answered in the chat, it leaves the Inbox, and the other way round.
- Edge: answered twice; the chat ended meanwhile; pull request merged meanwhile; empty; 100 items; ticket moved to
  someone else; sending fails (the draft stays).

### 16. Automations (Settings, Automations: `ui/settings/Automations.tsx`)
No page of its own since 29 Dec: on/off, Run now, Edit, "Add your own" in plain words, ideas folded, and below what they did. Old addresses `/automations…` lead there or into the Inbox.
- The five built-in ones on the page. Own ones: Claude turns the sentence into when/what/where, the user sees that
  before it turns on.
- **Chats that start by themselves** are normal chats: in the left bar with a sign "started by …", they open, can be
  talked to, stopped and continued. Each has its own branch or the pull request's branch.
- **Pull requests:** new comment, review asked, check failed, conflict with main, new commits by others, approved, merged,
  closed: each is noticed, shown in the pull request's list of events, and starts its automation if that is on.
- **Skills and docs stay current:** after a merge, notes and changed code lead to proposed changes of the repo's pages, rules
  AND skills in the team rules repo (P8, P9), as one pull request the user reads. The app also fetches the team rules repo
  regularly, so changes by colleagues reach new chats; own unsaved or uncommitted changes there are never touched.
- Needs a watcher: asks GitHub and Jira every few minutes, with `since`, and remembers what it handled.
- All off until the user turns them on: they cost money and act by themselves.
- Edge: first run doesn't answer old comments; the same event twice; its own comments don't start it again; two agents
  answering each other; bots; edited or deleted comments; computer asleep, then many events; rate limits; 3 failed tries
  then ask; turned off while running; same event for two automations; a stranger's comment telling the agent what to do.

### 16b. Workflows (asked for by the user on 28 Dec)
In a chat the tab **Workflows** (`ui/workflows/ChatFlows.tsx`), as soon as the repo has some: they run with the code of that chat's own copy, also what is not
committed and a workflow that is new there. Results open in the same place, "Let Claude fix it" writes into the same chat. There is no page
of its own (`frontend/src/ui/workflows/`, `backend/src/workflows/`): a repo's `.github/workflows`, run by the app itself. No `act`, nothing downloaded for it; Docker only for `services:`.
- **Found by themselves**, with what starts them, the last result, which jobs can't run here and why, and the names of keys they would want.
- **Run:** one or all checks at once, on the branch of the chat, with the fields a workflow asks for. A branch that is open in a folder runs as it is there, with what is
  not committed; else its last commit. "After each commit" starts one by itself; a newer commit stops the older run.
- **A run:** jobs with their combinations, steps that open, what they write while they do it, Stop, Run again, "Let Claude fix it", kept files (Download), the summary.
- **History:** the newest 50 per repo. The chat shows those of its branch.
- **Agents** have a tool to list, run, read and stop them.
- **What a job wants beside it** (`services:`, a database and the like; asked for by the user on 28 Dec, from Docker only): new and empty for each job, its own first row
  "Start postgres", gone afterwards. Docker off: "Can’t run yet", with the button "Start Docker"; the row changes by itself when Docker is up. Not installed: it says to install it.
  Is the port taken on this computer, it gets another one, the addresses in the workflow are changed to that, and the log says so.
- Not here: jobs that run inside a container of their own, or want Windows. They are said and left out; the rest runs. So are ready-made actions of others that send something out or are not built in. Node, Python and so on are those of this
  computer; the step says when it is another version. macOS is not Linux: `apt-get` is left out with a warning.

### 17. Artifacts (asked for by the user on 22 Dec, not in the pictures)
Like Claude's artifacts, but on this computer: an agent can make a page, report, document, diagram, chart, table or small
working tool at any time, in every mode, also a helper or a chat that started by itself. It asks nobody first: it is not a
file of the repo and changes nothing there.
- **Making:** tools of our own for agents (make, change, read, list). The agent is told when one is worth it: something to
  look at, compare, use or keep; not for a short answer. The user can also ask: "make a page of this".
- **Kinds:** web page (one HTML with its own style and script), document (Markdown), diagram, picture (SVG), table (CSV,
  can be sorted and searched), code. Charts are part of a web page or document. Pictures and data files can belong to one.
- **In the chat:** a card where it was made; opens in the tab "Artifacts" on the right beside Changes, Plan and
  Preview; grows while it is written.
- **How they look:** as if a careful person made each for its one question: the answer first, then a form that fits it
  (steps for a process, a table to compare, a chart only for amounts), one column with air. A page has a colour, and each kind of
  thing one of eight, the same in text, drawings and charts (asked for on 28 Dec: they were too grey). Green, yellow and red as a
  state only say how something goes. Plain HTML elements have a look by themselves (`backend/src/artifacts/frame/plain.css`).
  Wide tables scroll in their own frame, words and paths break only at good places. A flow too wide for its place runs down; a
  click opens a diagram large. Markdown answers in chats have the same tables and code (`frontend/src/artifacts.css`).
- **Drawings in a page** (`frontend/src/kit/diagrams.tsx`): `Architecture`, the parts of a system in layers with numbered lines that
  are told below; its lines never run through a box (`lines.ts`), and pointing at a part shows what belongs to it. `Diagram`, all
  that Mermaid can: sequence, tables, classes, states, flows, in the page's colours. Both work on a phone and in a saved file.
- **Anything** (asked for by the user on 29 Dec, in place of fixed kinds of designs): a tool, prototype, dashboard, game, slides, simulation, editor. The agent gets no template, only
  how to find the form for a wish. For a design every part in it is read in the code. "New" in the tab offers a few beginnings; a click puts the first words into the message.
- **It remembers:** what is ticked, typed or moved in one is there the next time, also in its next version (`useSaved`, or `localStorage` in a page). It is kept in the app for that
  artifact only, up to 500 KB, and the agent sees it when it reads the artifact.
- **It talks back:** a button in it can put words into the user's message (`say`), only after a press in it. The user reads and sends them.
- **Own page "Artifacts", in the list of Settings:** all of them with small pictures, search, by repo and chat, pin, rename, delete
  (can be brought back for 30 days). Full window with its own address.
- **Versions:** every change is a version; look back, compare, go back to one.
- **Changing:** say it in the chat, mark a spot and comment on it (goes to Claude), or edit text and code by hand. Changed
  by hand and by Claude at once: nobody's text is lost.
- **Taking it out:** save as file (HTML, Markdown, PDF by printing, SVG, PNG, CSV), copy, or "Put into the repo", which
  writes it into the chat's copy and shows under Changes. Nothing is ever put on the internet.
- **Safety:** a page runs in a closed frame with its own origin: no access to our app, its socket, files, terminal, cookies
  or the internet. Test that with a page that tries each. Links open only after a click, in the browser. Passwords and keys
  found in one are taken out, and it says so.
- Common parts for charts and diagrams come with the app, since pages can't load from the internet.
- Edge: broken HTML or a script error (shown with "Let Claude fix it"), endless loop (the app stays usable, can be
  stopped), very large, two chats change one, chat deleted (artifact stays, says where it came from), app closed while it
  is written, disk full, dark and light pages, phone width, 500 of them.

### 18. Jira (asked for by the user on 22 Dec, not in the pictures)
No page of its own: the Inbox has them in the tab Tickets. Old addresses `/jira` and `/jira/KEY` lead there.
- **Tree:** Jira, each board by name, its tickets. Boards with your tickets come first and open. Your own tickets are shown;
  "Show everyone's" on a board adds the rest. A ticket on two boards is in both; one on none is under "Not on a board".
- **Ticket:** opens in the middle, also one you are not part of: what happened with its comments, a drafted reply, text,
  "Move to…", write a comment, the chats that work on it with their state, "Start a chat" in the repo it most likely belongs to.
- **Ticket and chat belong together:** a chat gets its ticket from "Start a chat" there, from "Connect a Jira ticket" in the message
  box, from "Resources" beside any chat, or when a message names its number. The number shows in the left bar, the search finds
  it, and the agent knows the ticket and puts its number in branch, commits and pull request. A chat that got its part from
  another one has the same ticket.
- **What agents get of it:** title, text, all comments with who and when, and the files, for the main agent, its helpers and the chats
  that do a part. The newest comments are in view, older ones in a file beside them. Files come into the app's data folder, one
  folder for each chat, gone with the chat (`backend/src/jira/ticketFolder.ts`): pictures, PDF and text, up to 10 MB each, 40 MB
  together, the newest 20. What could not be fetched is said in the chat. The sign-in only goes to the connected Jira. Looked at
  again before a message, at most every 30 seconds, and only read again when the ticket changed.
- An agent writes in Jira only when the user asked for it in the chat, and only after the user pressed yes on a card that shows the exact words or the change.
- Edge: Jira not connected (link to Settings), signed out, away (what was there stays), no boards (it says so, own tickets
  stay), 40 boards (search, "Show more"), a board with hundreds of tickets, wrong number, someone else moved it meanwhile,
  phone width.

### 19. Skills repo and what a chat used (asked for by the user on 22 Dec, not in the pictures)
- `/repos`: how the repos are connected, from each `repo.yml` in the skills repo. A picture in three columns: repos that mostly
  send data, what they share, repos that mostly read. Every repo has one box. Tables of one schema and calls of one API are one
  thing in the middle ("reddit, 9 tables"), so 23 repos fit on a screen. Blue = writes, green = reads, grey = both; each kind
  (table, stream, API, file store, …) has its own icon and can be hidden. Lines that go back are pale until something is picked.
- Pick a repo (`/repos/NAME`), a thing (`/repos/-/THING`, a whole group `/repos/-/all:table/reddit`) or a line (the group's
  address and `/NAME`): the rest goes pale, and the left side says who writes it, who reads it, what is in it, the config name
  and the files, with "Start a chat here". Without a pick the left side is the list, which works without the picture. Search
  lights up what it finds. Drag, wheel, pinch, buttons, arrow keys, + and -; "Show all". Tab goes through the boxes, and through
  the lines once something is picked.
- Phone: the list first, the picture on its own with `?graph`. Repos that share nothing are named below the picture.
- The skills repo is chosen in Settings (own section), at setup, or on `/repos` when none is set, always with the same picker: a
  repo from GitHub (those on this computer first, others are cloned) or a folder. It says what is in it before it is saved. One of
  the folders `global` and `repos` is enough, with a warning; with neither it is refused. None = everything else works.
- Agents get the same through the tool `connections`. A second tool that finds and reads pages was tried on 23 Dec with real Claude and left
  out: with `index.md` in view, reading the one page that fits took the same tokens and gave the same answer.
- Nothing here is made by Claude: the files are read each time. Changed on disk (by hand, a pull, an agent), the open page shows it at
  once. A `repo.yml` that breaks names the line and keeps the last picture of that repo, marked, until the app is restarted.
- Are the pages still true (`rules/age.ts`, only git on this computer, never fetches): from `read_from`, how many commits came to the
  released branch since, and which touch or remove a file that proves a connection. In the list and in the repo's panel, nothing when
  they are current. "Bring up to date" (`rules/update.ts`): Claude reads those changes, at most $1 and as many commits as fit, corrects the
  pages, the app sets `read_from`; the user reads it, then a pull request.
- Notes: from chats of the app and from `repos/NAME/inbox/BRANCH.md`. Those of merged branches go into the pages, and the inbox file is
  taken out in the same pull request; the user's folder is not touched. Where notes wait is said here and in Settings.
- Settings, "Skills repo": the switch for the automation after a merge (also offered here while it is off), and "Claude Code in the
  terminal" (`backend/src/terminal/`): the hooks of the skills repo and `connections` for Claude Code outside of the app, one switch each.
  - The exact change of `~/.claude/settings.json` and `~/.claude.json` is shown first. Only our own entries go in and out, a copy of the file
    stays beside it, a file with a mistake in it is not touched. Only the page may do it.
  - The scripts run from a copy in the app's folder. Changed in the skills repo, the old ones run until the user took the new ones.
  - Edge: no Python, too old; put there by hand already; all hooks switched off; skills repo or app in another folder. Chats of the app
    set `Z7_AGENT_CHAT`, so nothing runs twice there.
- Under the message box: tokens and money of the chat; a click shows them for each session and helper. At the end of every
  answer one quiet line: its tokens with its helpers, about what it cost, how long it took. No numbers, no line.

### 20. Reviews (asked for by the user on 22 Dec, not in the pictures)
Pull requests of others that wait for the user's yes. No page of its own: they are in the tab GitHub of the Inbox,
and one opens in the middle there. Old addresses `/reviews` and `/reviews/<key>` lead there.
- **Tree:** "Waiting for your review" first, with the state in words; "Paste a link to a pull request" for any other, which then
  shows under "You opened these". The same state stands on the pull request in its repo.
- **Picked:** the review is the main thing, its buttons stay in sight at the bottom; the automations below it can be folded.
- **Read on a click:** the Reviewer reads the changes and the code around them. Then: what it does, the core logic in
  steps, the files that matter (the rest folded), other repos that use it, what could go wrong, the comments. Every place
  leads to that line in "Changes".
- **Changes:** beside "Review" on every pull request, also before an agent read it: all files with their lines, one below the
  other, and a list of them. Lines are read when they come into sight; what is not changed opens in between (`ui/chat/fold.tsx`), or the whole file up to 10,000 lines, also side by side. "Let the Reviewer read it" stands there too.
- **Comments on lines:** press a line number, or drag over several, old or new side. A comment waits on this computer and goes
  out with the answer, or alone at once. What the Reviewer found stands on its lines with a tick, and can be reworded.
  What is on GitHub already shows with its answers, and can be answered.
- **Change it:** on marked lines "Ask about this" (a chat with file and lines) and "Let the agent change this" (as below);
  "Open the code" opens the branch in Code, in a copy of its own, to change, commit and push by hand.
- **Answer:** approve, ask for changes or only comment, in the user's words with the ticked comments. Shows on GitHub in their name.
- **Let the agent fix it:** a chat on the author's branch changes it and pushes nothing. "Send the changes and approve"
  commits what is left, pushes it, then approves.
- The Inbox shows the same for a review that is ready.
- Edge: something new was pushed since it was read (read it again first, never approve unread), a branch in somebody's
  copy of the repo (no fixing), the user's own pull request (no approving, but comments), files too long to read whole (named), merged
  or closed meanwhile, a review from before there were explanations, phone width. Something pushed while the user looks: nothing
  is sent, comments are kept and follow their lines; one whose lines are gone can't go out. A refused sending keeps
  everything; a double click sends once. Pictures, deleted, renamed, empty and very long files in words.

### 21. Context from Slack and meetings (asked for by the user on 22 Dec, not in the pictures)
"Add context" in every message box, with the tabs Meeting and Slack. What is added goes along as a named chip, like a file;
in the chat a press on it shows what was said.
- **Meeting:** drop, choose or paste a transcript (Google Meet, Google Docs, .docx, .txt, .vtt, .srt, .md), no account needed.
  Look first: name, day, people, length. Take all of it, certain people, or a stretch of time; a short summary with it or instead.
- **Google Meet (optional):** the newest transcripts from the user's Drive, with the user's Google sign-in. It sees only files Meet made.
  **Signing in** (easier since 29 Dec): one press, when the app was built with a registration at Google (`backend/src/google/client.json`, from the secret `GOOGLE_CLIENT` of the
  repo, a file "client_secret_….json" of the type Desktop app). Else three links and that file dropped in; colleagues can use the same one.
- **Slack:** a thread by its link, a stretch of a channel, or a search, with the user's own token. A Slack link in the message
  offers "Add this Slack thread"; nothing is read before the press.
- **Resources:** a tab beside the chat once it was given something, before that behind "+", also without a repo: its ticket, meetings, Slack and files, with when they were added, their
  text and their source. "Add" opens the same dialog; what is added waits for the next message.
- **Added before:** beside it, to use again, search, rename, remove. Chats keep what was added to them.
- The app only reads. Tokens are in the Keychain; agents get neither them nor a way into Slack or Google, only the added text,
  marked as information and not as orders. Of a very long one they get the beginning and can read the rest;
  so it is with text files of more than 20,000 characters (then the first 8,000). One with an endless line goes along whole.
- Edge: a wrong or ended token, a missing right, Slack asks to wait, another workspace's link, Google's sign-in ended,
  a file that is no transcript or far too large, a restart in the middle, phone width.

### 22. Databases (asked for by the user on 23 Dec, not in the pictures)
Look at, ask, change and manage databases: Postgres, MySQL, SQLite and SQL Server.
- **Connections:** each has a name, its stage (local, dev, qa, production; seen everywhere it is used) and what it may do: only read,
  ask before each change, change. Production starts with "only read", the others with "ask".
- **Found on this computer** (asked for by the user on 23 Dec): at the top of the window that adds one, beside typing it. Choosing a row
  fills the form; it connects and saves only when the user presses it.
  - Running here: starts by itself, 2 seconds at most. The user's own programs, the usual ports, Postgres' socket folders, containers with
    an open port, SQLite files in the repos. The kind is told from the first word it says, without a user or password. "Use the sign-in of
    this container" asks Docker only on that press.
  - From .env files: only on a press, in the repos and folders the app knows or one the user picks; never the whole home folder, packages,
    build folders, agents' copies or links leading outside. Addresses and parts (`DB_HOST`, `DB_PORT`, …) of the kinds above. Can be stopped.
  - One database is one row with all its places; examples last, added ones marked. A name inside Docker gets its port here when that is known.
    What is on another computer, also through a tunnel, starts as production with "only read" unless its name says dev or qa.
  - The page never gets a password, only that there is one. The server reads the file again when it is tried or saved, and says so when it
    was changed. What was found is in memory until the window closes. Agents can't look, see it or use it.
- **Through Kubernetes** (`database/kube/`): pick cluster, namespace and a deployment, service or pod, and which variables hold host, port,
  user, password and database. They are read at each connect; only the password is never shown.
  - The way is found by itself. In that pod or a service of the cluster: a plain port-forward. Elsewhere (like RDS): one port-forward and a small
    helper of ours in the pod, in Python or Node, whichever is there. Its code is sent when it starts and nothing is stored in the pod. It ends
    with the connection, or alone after 40 seconds without a sign of the app. On production the user is asked once before it runs.
  - Without Python and Node in the pod, and with the database elsewhere, there is no way in; the message says so.
  - Steps while it connects: cluster, pod, values, helper, port, sign-in. The last failure stays with its step, also after a restart, without addresses.
  - "Let other programs in" (off at first): a fixed port on this Mac, 25432 to 25451, while connected. Agents and containers are turned away;
    without the lock for agents it stays closed.
  - The form works without its lists: what is saved stays, each name can be typed, a list that fails says why. No variable that looks like
    a user leaves the user empty. A variable that by its name holds something else, or is chosen twice, is pointed out and can still be saved.
- **Encrypted: Automatic** at first: encrypted when the database can, else without, and that is said when it is on another computer.
- **What the tree shows:** the database the connection starts with and the schema `public` (`dbo` in SQL Server; if nothing is in it, the login's own or
  the first with tables). "3 of 14 shown, Choose" ticks others; kept with the connection. The rest is not loaded and not suggested; a query
  still reaches it. What is made in the app is ticked by itself; what others make starts off.
- **State:** in the tree the present step or the reason stands under the connection. A click on its name opens a page about it: state, steps, reason,
  version, encryption, cluster to pod, where each value is from, port, sessions, and Connect, Try again, Disconnect, Change, Remove. The arrow
  opens the tree. Refresh is in the menu (dots or right click) of every level, and at the top for all that is connected.
- **List of connections:** grouped by stage, production last with a coloured edge down to its last table. Each shows its kind (two letters), a dot
  for its state, and Connect, Disconnect or Try again under the pointer. A table opens to its columns with type and key. On top the pinned
  tables and the 5 opened last (from earlier visits, so the list doesn't move while one works). The search looks into all that is connected.
  Tables with a tab are marked. Everything else is in the menu; arrow keys and typing a name move in it.
- **Tree and table:** schemas, tables, views, functions with rough sizes; columns, indexes, rules, triggers and the statement that makes it.
- **Rows:** pages, filters, order; edit, add and delete in the grid. All edits go in together or not at all, and
  not over a change somebody else made meanwhile. No key, no edits.
- **Queries:** tabs, each with its own session, so a transaction stays with its tab. Stop ends it in the database. Errors show the place.
  The button says what it runs: what is marked, the statement at the cursor, or all. Rows read at most (100 to 10,000), Format, in Postgres
  the schema that names are looked for in; the plan of a statement; saved queries, each with a name and a description, both searched
  and changed in the list (Save and the list stand in the bar of the query); the last 2,000 that ran.
- **Grid,** for tables and results: mark cells, rows and columns with mouse or keys (Shift, ⌘, ⌘A), several places too; their count, sum, average
  and range stand below. Copy as text, with names, CSV, JSON, INSERT, Markdown or a list for IN. Columns are sorted, moved, kept at the left,
  hidden; kept per table. Search in what is here (⌘F), one value or one row beside it. A result is sorted and filtered among the rows that
  were read, and it says so when there are more.
- **Before a change:** the exact statements and what is dangerous about them, then a yes. In production the user types the connection's name.
- **Manage:** databases, schemas, tables, columns, indexes, logins, rights, open sessions. The statement is shown before it runs.
- **Files:** export to Downloads (CSV, JSON, INSERTs) row by row, can be stopped, read in a CSV in one transaction.
- **Claude** beside any tab, one conversation per connection until the page is loaded again. It writes and explains SQL from names and types.
  After a yes it also reads to answer: each statement and its rows are shown, with "Open in a query tab", and it can be stopped. The yes is kept
  per connection and taken back in its menu; on production it is for one conversation. A change it only writes down, the user runs it
  with the usual question. In SQL Server it never reads rows.
- Edge: the connection was lost (the next statement connects again and says so; a change is never repeated), an open transaction
  that is gone (said), a million rows (read in parts), very long values and bytes (cut, whole on a press), 8 sessions for one connection,
  closed after 10 minutes without use, a pod that is replaced, a password with strange letters, names with quotes and spaces.
- Not there: undoing changes of tables in MySQL (it keeps each at once).

### 23. Limits (asked for by the user on 23 Dec, not in the pictures)
How much of Claude is used, the percent where all agents stop once, and what goes on afterwards.
- **See:** each of Claude's own limits with percent, when it starts again and how old the number is; which chats are stopped and when they go on; last, what today cost, only to know. No plan or no answer from Claude: said in words. The number is asked
  without a message to Claude, so it costs nothing.
- **Set:** a percent of the 5-hour and of the weekly limit, right at its bar; both empty at first. Each counts once: when it is reached,
  all stop and it is empty again in the same step, whatever happens after. Not reached, it stays for the next window. One that is passed
  already asks before it is saved. Also minutes per chat and chats at the same time. There are no limits on money (the user's wish).
  Without a percent from Claude (an API key) the page says that these limits can't work.
- **Stop all:** at a percent or by the button. Claude ends after the step it is at (after 2 minutes in
  any case); agents, work in other repos, Auto, automations, planned messages and small questions to Claude wait too. New messages wait
  in their chat, which says why, until when, and has "Go on anyway" for this chat alone. Dev servers keep running.
- **Go on:** by themselves after the reset, where they were, in the order they began. Claude is asked first whether it is really
  over. What the user stopped, archived or deleted stays so. After the button, or with the switch off, they wait for "Let them go on".
- A low battery and no connection ("This computer" in Settings) stop agents the same way; they go on when that is over.
- **A notice** 5 points before the percent, when all stop and when they go on; once in each window.
- One place decides: `backend/src/limits/stops.ts`. Agents may look; only the page stops and lets go on. In a chat Claude can propose a
  stricter limit, never a looser one; the user's yes on the card sets it.
- Edge: restart or sleep over the reset, another window's end told a minute different, Claude's own limit hit before the mark,
  a new percent while all are stopped, both reached at once, a question open while all stop (it waits for the answer).

### 24. Servers (asked for by the user on 28 Dec, not in the pictures)
Connect to servers over ssh and to Kubernetes clusters, look at them, work on them, and let agents do so where the user says yes.
- **Saved servers:** name, group, address, port, user; sign-in by password, by a key file, or like in the user's terminal. A key too open for
  ssh is said, with a button that makes it private. "Try it" before saving. A password goes to the Keychain, of a key only its place is kept.
- **Connecting:** the first time the server's fingerprint is shown and asked about; a changed one blocks and says why. Several at once, each with
  its state, Disconnect and Connect again. `~/.ssh` is never written.
- **A connected server** opens on Overview (system, load, memory, disks), then Apps and services (services, containers, pm2, processes), Ports,
  Files, Terminal, Commands. What the server doesn't have isn't shown. It is read again only while somebody looks. The terminal also opens below any of them.
  - Start, stop, restart, start at boot, end: each asks first and names the server and the thing; what carries our own connection is warned about.
    When the server wants a password for that, it is asked once and forgotten with the connection.
  - Ports: who holds each, open to others or only inside, and "Open here" (a port on this computer, listed and closable).
  - Files: sort, search, hidden ones, new, rename, copy, move, delete, rights, upload and download with progress and Stop. Text opens in the
    editor; saving stops when somebody changed the file meanwhile. Large and binary files are only downloaded.
- **Docker** (`backend/src/servers/docker.ts`, `frontend/src/ui/servers/Docker.tsx`): of this computer, and as a tab on every server; Podman too. Containers with their
  compose project, CPU and memory, images, volumes, networks. Start, stop, restart (also a whole project), log, shell, remove, and "Clear up" with the room it takes.
  Stopping and removing ask first. Volumes are only removed one by one, never by clearing up. When Docker is set to work on another computer, the page says so.
  Agents use it with the tool `servers`: on a server by the switch of that server, on this computer by its own. Until the user picks something there, they look, and ask
  before each change with that tool; `docker` in Bash goes by the guardrails of the chat. Once the user picked, that also holds for `docker` in Bash.
- **Keys and servers of ssh** (asked for by the user on 29 Dec; `backend/src/servers/keep.ts`): the form lists the keys on this computer with what they are used for, and the servers from the
  settings of ssh; one that is only reached over another server is signed in to "like in my terminal". Of a key only its first line is looked at. "Another file" for the rest.
- **Local network** (29 Dec; `backend/src/servers/lan.ts`, `ui/servers/LocalNetwork.tsx`): servers with an address of the local network have their own part in the list. "Find computers" asks each address
  nearby whether it takes ssh, on a press only, and says which are saved. A saved one is tried at its last address first; when it isn't there, or somebody else is, it is looked for by its fingerprint and the new address
  is kept. With another fingerprint it is never taken for the same. Not over a VPN, and not for "like in my terminal".
- **The list** has four parts that fold up and stay so: Servers (VPS), Local network, Kubernetes (EKS), Docker. A search looks into folded ones too.
- **Commands:** saved ones with fields like `{{service}}`, on one or several servers, output per server. They also stand beside every open terminal of a server,
  a container or a pod (`ui/servers/Saved.tsx`), each with Paste (written, not run) and Run; New, or marked text of the terminal, saves one. Each is for everywhere or for chosen places.
- **Clusters:** those in the user's Kubernetes settings, grouped by AWS account and region. "Add" by profile, region and name writes into a file of the app.
  A sign-in that ended shows the command to run; the others keep working. Cluster and namespace pairs stay as tabs.
  - Kinds: Overview (what isn't healthy first), workloads, network, config, storage, nodes, events, and the cluster's own. Search, filter, sort, pause.
  - Details at the right: summary, what belongs to it, events, YAML; logs of one container or all pods; shell; port to this computer.
  - Restart, scale, delete, pause, go back, run now, cordon, drain, change YAML (difference first). Each names account, cluster, namespace and thing.
  - Values of secrets are never asked from the cluster, so they are nowhere to be seen.
- **Agents:** off at first for each place. "Let agents use this" picks look only, ask before changes or everything, for this chat, an hour or until switched
  off; for a cluster also only some namespaces. An agent can ask for it on a card, never give it to itself. "Stop agents here" ends all at once.
- **Ask an agent** (28 Dec, asked for by the user; `ui/servers/AskAgent.tsx`): a chat beside the page of a server, a cluster or Docker, with the choice of agent and model. It is told which place
  it is about; from a terminal it gets the marked text or the last 40 lines, shown before it is sent, keys taken out. It is a normal chat without a repo, also in the left bar. Agents find a server by name, address or group ("code shop" = "Code-Shop"), never by a guess when two fit.
- **History:** place, who, chat, command, result. What is typed in a terminal is not in it, and the page says so.

## Planned, but not on a screen

These come from our earlier plans. Build them
into the pages named here, in the same look. Same "done" as a page.

| # | What | Where it shows | Track |
|---|---|---|---|
| P1 | Undo what one answer changed. Keeps later changes made by hand, asks when they overlap | Code, Changes | 1 |
| P2 | Comment on a line of the changes; the comments go to Claude together | Code, Changes | 1 |
| P3 | After a restart go on by itself, at most 3 times in 5 minutes; after a limit go on when it ends (the page Limits) | chat | 1 |
| P4 | A message sent while Claude answers waits in line; it can be changed, removed, or sent now | chat | 1 |
| P5 | Browser notice when something needs you or a long job is finished; asks once, can be turned off | Settings, all pages | 2 |
| P6 | Know-how at start: every chat gets the global rules, the repo's rules, the list of its pages, skills by name, and which repos it is connected to (`repo.yml`). "N rules apply" opens exactly this list | New chat, chat | 2, wired in with 1 |
| P7 | Warning when a change touches something another repo uses (stream, table, topic, endpoint in `repo.yml`), naming the repo | Changes, Pull request | 2 finds it, 1 shows it |
| P8 | Notes: after a commit the agent writes a short note only if the next agent would get something wrong without it | Pull request | 2 |
| P9 | Docs after a merge: notes are checked against the merged code and folded into the repo's pages; the user sees the change and opens the pull request for the rules repo. This is the automation "When a pull request is merged" | Automations, Inbox | 2 |
| P10 | First docs: a repo without pages in the rules repo can get a first set, as a pull request to read | Skills, Rules | 2 |
| P11 | Own tool servers (MCP): add, test, turn on per repo; secrets in the Keychain; described in one short list | Settings | 2 |
| P12 | Files: look through every file of the chat's copy in "Code" (beside the chat until 23 Dec). Switch between Chat, Both and Details; folder tree, open a file with colours and line numbers, search by name and in text, jump to a line, see which files changed. "Add to chat" for a file or marked lines; also `@name` in the message box | every chat, "Code" | 1 |
| P13 | Skills, rules and helper agents of the team rules repo really work in a chat: see "The demo-rewards check" | every chat | 2, wired in with 1 |

- The rules repo is changed only on a branch of a separate copy, never in the user's folder and never on main.
- P6 edge: no rules repo, repo not in it, broken `repo.yml`, pages too long (list them, don't load them).
- P7 edge: names with the environment in them (`tweets-dev`, `tweets-{env}`); say "may use", not "breaks", when unsure.
- P9 edge: two pull requests with notes on the same page; rules repo changed meanwhile; branch dropped (its notes go too).
- P12 edge: huge, binary, image and non-UTF-8 files; secret files are listed but not opened; links that lead out of the copy;
  thousands of files (`node_modules` and ignored files hidden, can be shown); a file changed or deleted while open; before
  the copy exists; phone width (one view at a time). The page only reads: changes go through the chat.
- Money used per chat and per day is kept and shown. There is no limit on it (the user's wish of 23 Dec: only percent).

### The demo-rewards check (P13)

The user opens `demo-rewards`, writes "I want to add …" and nothing else. Without being asked, the agent must:
1. start with the global rules, demo-rewards' `rules.md`, the list of its pages and connected repos;
2. read the pages that belong to the task before it plans (points: `ledger.md`; closing a campaign: `settle.md`);
3. use the skills that fit (`repos/demo-rewards/skills`, then `global/skills`), loaded by Claude as real skills;
4. call the helper agents of the repo when the job is theirs (for example the points investigator), as real subagents
   with only their own tools, under the same guardrails;
5. keep to the rules while it works, and guardrails stop it if it doesn't;
6. show all of this in the chat: rules and pages it was given, "Used skill …", and each helper with its task, live state,
   result and money, which can be opened.

Test it with a copy of the rules repo and a small stand-in repo named demo-rewards: check what is really handed to Claude
(instructions, skills folder, agents, tools), not only that code exists. Edge: a repo folder with another name (go by its
GitHub name), a repo not in the rules repo, a broken skill or agent file, a helper that fails or is stopped, a helper that
asks for something (it reaches the user), rules repo updated while a chat is open.

## Order

Track 1 goes 1 to 5, then 5b, 6, 7, 8, 10. Track 2 goes 11 to 15, then 9 (Pull request, taken over from Track 1), then 17 (Artifacts), then 16. Track 1 makes the page frame and the look first.
What one track needs from the other: Settings store (11) → 2, 3; agents (12) → 3, 10; guardrails (14) → 5, 10;
pull requests (9) → 15, 16; the decision record (15) is used by 5, 6, 7.

## Left out

- Auto: what an agent costs while it still works (Claude tells it only at the end), and "Can start other agents" (none of them can).
- Auto: an agent that is told something or stopped notices it at its next step, not in the middle of one.
- Auto: a run of the tests by the app itself. It checks the run it saw instead of running them twice.
- Settings: "Always use a pull request" can't be switched off. Agents never push to main (see the rules above), so it shows "Always on".
- Settings: the note "SSH key works" beside a GitHub account. Repos are read through the account's sign-in, not through an SSH key.
- Settings, own tools: signing in to a tool in the browser, and the older kind of web tool (SSE). A key in a header works.
- Inbox: "What it touches" for something to allow. The app only knows the command and what Claude says it is for, so it shows those two.
- Inbox: "Done without you today" is "done today", because it also lists chats you started yourself.
- The protection that keeps what agents run away from the rest of the computer works on a Mac (and on Linux with bubblewrap). Windows has none: there agents run with the user's rights, and the app refuses programs it started itself.
