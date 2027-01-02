# Changelog

What is new in each version of Z7 Code, the newest first.

## Not released yet

## 0.9.3 — 2027-01-02

### Better

- **Run shows what a workflow starts with first.** Run always opens the dialog, so you see and pick the Python, Node, venvs and node_modules before it starts.
- **Agents reach every workflow.** They also run the workflows of a submodule or the linked repo, pick what a run starts with, and read the files a running step writes (like a test lab's logs) while its output stays quiet.

## 0.9.2 — 2027-01-02

### Better

- **The app works each system's own way.** Everything that differs between macOS, Windows and Linux now goes through one part of the app, with its own side for each system, so Windows and Linux are no longer treated as a Mac.
- **Installs try every way there is.** On Windows a program is installed with its maker's script, then winget, npm, Scoop or Chocolatey, whichever this computer has, until one works. When none is here, the app says what to install first.
- **Windows: programs and sign-ins work.** The backend now keeps the computer's environment (installers said "supports Windows only" before), and sign-in lines are written for PowerShell. Check again finds programs installed while the app is open.
- **Windows and Linux in more places:** copying folders can be stopped, copied Python environments keep working, workflow steps written for PowerShell or cmd run, the file manager is the system's own, database ports open, and Linux keeps the computer awake.

## 0.9.1 — 2027-01-02

### Better

- **NVIDIA, Qwen and Hugging Face** are in the list of services under “Your API models”: pick one, paste its key, and its models can be used in chats and by helpers.

## 0.9.0 — 2027-01-02

### Better

- **Codex, Cursor and the other programs work on Windows.** They said Z7 Code was “started without protection”. Windows has no lock for single programs, so they now run there with your rights, as Claude already did. The hidden switch Z7_WITHOUT_LOCK is gone; a Mac always closes agents off.
- **Programs install the way each system does it**, GitHub sign-in installs GitHub's program and signs in by itself or uses an SSH key, and many commands, paths and words now fit Windows (see the commits of 2 January).

## 0.8.0 — 2027-01-02

### Better

- **Agents know how much of each plan is left.** When the main agent starts helpers, it sees what percent of each program's plan is used and what each model is good at (hardest parts, everyday coding, quick simple parts). A program whose plan is used up is not started; the agent is told which ones have room.
- **The Windows app starts again.** It said "A part of the app is missing" every time, however often it was installed: its backend was sealed inside the window's own archive, where its Node can't read it. It now stands beside the window, as on the Mac.
- **Workflow reports show in the app.** What a workflow keeps with the usual upload-artifact step opens in the run: a folder with an index.html runs as a page in a sandbox of its own (it can't reach the app or the internet), and JSON, Markdown, text and pictures show as they are. Nothing new to write in the workflow.
- **Workflows say why they failed.** A job that runs out of its time-out says so on the step it was at, and the steps after it say they never ran. A failed step adds the last error line it wrote. The first reason stands in red at the top of the run.
- **The window no longer slides up with a blank strip** when a workflow run, a review or a pull request's changes open. Only the list it belongs to moves.
- **Agents can look up the limits any time.** Every agent, in every program, and the helpers it starts, has a tool that asks each program now and says each limit in percent, when it starts anew, and what each model is good at.
- **Go on with another program when Claude's limit is reached.** On the Limits page, pick what a chat does then: wait for the reset, ask in the chat, or go on with another program at once. It keeps all it knows. The program is picked by itself (the strongest one with room) or by you. The limit banner in the chat offers "Go on with …" too.
- **Pick the Python and Node a workflow runs with.** The run dialog lists every Python and Node installed on this computer (Python.org, Homebrew, pyenv, uv, nvm and others) beside the venvs and Node packages of the folder. The one picked is used by the setup step and by a plain python or node in any step.
- **A venv from your folder works in the run.** It was made with your Python, and the run may set up another one: a new `python -m venv` over it then broke Python itself (“No module named 'math'”). It is now put onto the run's Python with its packages, or left out when the versions don't fit.
- **Pick the environments a workflow starts with.** The run dialog lists the Python venvs and Node packages found in the repo's folders and branch folders. Tick the ones to start with, or none for a clean install. The programs of a picked one (python, pip, pytest…) run by their name.
- **Workflows start with what is already installed.** A run begins with the `.venv`, `venv` and `node_modules` of the folder the branch is worked in, as a copy of its own. Install steps then only add what is missing or different, and need no internet for the rest. Your own folders stay as they are.

- **Stop ends a command that runs beside the chat.** The Stop button did nothing before. A command whose process is already gone (for example after the app was closed) leaves the list when you press Stop.
- **A helper the team doesn't have is said in plain words.** When the agent asks for one of Claude's built-in helpers in a chat with a team, the agents list says it wasn't started and that the agent uses one of the team's own, instead of a raw permission message.

- **Talk to the agent while its helpers work.** Helpers it starts, on any program, now work in the background: the agent is free at once, answers your messages right away, and gets each helper's answer the moment that helper is done. A new message never stops them; only Stop does. Before, your message waited until all helpers were done, and could even end the answer and stop them.
- **Helpers run on the program you meant.** When a Claude chat starts an agent of another program it has to name the model, and each helper's answer says which program and model did the work. Before, a helper could quietly run on Claude while the chat said Codex.

- **Mac app installs from a disk image.** The release used to be a `tar.xz` that the terminal script unpacked. Now the Mac part of the release is `z7-code-mac.dmg`: open it, drag Z7 Code onto Applications, done. The terminal installer still works and uses the DMG too. On first run after an update, if the app's folder was accidentally split (Electron may make an empty `~/.z7-code/` for its window cache before the backend decides which folder to use, which could make the app look empty on startup), the backend now sticks with the older folder as long as the chats are there.
- **Workflows beside the chat show every repo, not only the main one.** When a chat works in more than one repo, each repo has its own section in the Workflows tab with its workflows and recent runs. Picking a run opens it on its own page.
- **Submodules and linked repos have full workflows.** Each submodule of the main repo, and the repo linked to it under Settings › Code links, has its own section in the Workflows tab that works like the main repo's: Run, Run all checks, its own runs with logs, run again, stop, and the switch to run after each commit. A submodule runs with the code in the chat's copy, on the branch it is on there. Workflows also run on Windows now, with the Bash of Git for Windows; without it a run says to install Git for Windows.
- **Messages you send while the agent works stay in the chat.** When the app had started the work itself (it went on after a restart, or worked by itself), messages you typed while it ran were delivered to the agent but not shown. They show now.
- **Every program works like Claude in a chat.** Codex, Cursor, OpenCode, Grok and the others now get the same app tools as Claude: Detail plans, the steps that run by themselves (tests, review, pull request), the app's buttons, later wake-ups, background programs, workflows, servers, Jira, notes for the next agent, and the other repos. You can pick any of them in every way of working, in a chat with several folders, and in a part of another chat. Switching program while steps run keeps the steps going with the new program. Antigravity can't use the app's tools, so it can't show a Detail plan; pick another program for that.
- **Switch program back and forth without losing the thread.** A program that joins a chat gets a short account of everything said and done so far, including files changed and commands run. A program you switch back to goes on in its own earlier conversation and gets what the other program said and did in between.
- **Helpers on any program, from any program.** A chat on Codex or another program can start helpers on Claude, and a Claude chat can start helpers on Codex, Cursor or OpenCode whenever you ask for one.
- **Helpers on Codex, held to by the app.** Settings › Limits › Model for helpers: pick one of Codex and every helper of a chat starts on it. Before, asking the agent for Codex helpers only worked when it remembered; now Claude can't start them as its own.
- **More of the app works on Windows.** Terminals open in PowerShell, chats with Codex, Gemini and other programs installed with npm start, Stop really ends dev servers and agents (and frees their ports), Settings › This computer shows what the app uses, Delete in Code puts files in the Recycle Bin, servers connect over ssh with a key, and the Docker panel works with Docker Desktop. The Windows installer now carries what terminals, Claude chats and artifacts need. Signing in to a server with a password does not work on Windows yet: use a key.
- **Windows does what the Mac does in Settings › This computer.** The app keeps the computer awake while agents work, can keep working with the lid closed (it sets the lid to do nothing and puts it back afterwards), reads the battery and stops agents below your mark, and lists, quits and opens programs, with Sleep and switching off the display. Show in Explorer and opening a file with its usual program work, agents can look at and use the page in Chrome or Edge, Python and JavaScript get their checks in projects without their own, archives open, phone access works, and Update puts a new version in place and opens it again. Changing the volume from the app is not there on Windows yet.
- **Pick how many helpers one chat may run side by side.** Settings › Limits has a new row: Helpers at the same time in one chat. Twenty to start; change it to the number that fits your work. A bigger number is faster when a chat has many helpers, and it costs more tokens.

## 0.7.0 — 2027-01-01

### Better

- **The chat opens where you left it.** Switching from one chat to another used to drop you back on the agent view and close the file you had open. The app now remembers, for each chat, the file you were in (with the line), which repo you were looking at, and which side tab was open. A tiny line above the side tabs shows the file when one is open in Code, so you can see where you are from the agent view too.
- **Windows app is a real Windows app.** The backend used to run in a Linux inside of Windows (WSL 2). It now runs as a Node of Windows next to the window, like on the Mac. The installer is smaller (about 260 MB instead of 850+), starts faster, needs no WSL, and has no more Linux steps on first run. Chats live in `%APPDATA%\Z7 Code`. A sandbox around agents is not part of Windows yet, so the app runs them without one; guardrails in the UI and the same rules around commands still hold. Not tested by the team — use and tell.
- **A preview you started keeps running until you stop it.** The app used to end a live preview after 10 minutes of nobody looking at it. Now one you pressed Start for stays running until you press Stop. Previews the agent started beside its work already worked this way.
- **Opening a chat puts your changes away for a moment to pull the new commits.** When main, dev or the branch you are on has new commits on GitHub that touch files you changed but have not committed yet, the app now puts those changes away (`git stash`), brings the new commits in, then puts the changes back. If the put-back runs into the new commits, your changes stay put away under a named stash entry and the chat says so, so you can bring them back by hand. Branches with commits of your own still wait for you to say "bring them together".

### New

- **Commands beside the chat take one line.** With several running, the strip above the send box stays one line until you open it; the open list scrolls. Before, it grew and covered the chat.
- **See and stop what runs beside the chat.** When the agent starts a command in the background (tests, a dev server, a long script), a strip above the send box shows each one with what it does and a Stop button. Before, those ran out of sight and there was no way to end one.
- **Steps made for the work.** The steps beside a chat are no longer the same six each time. The agent makes the list for your task, with names of its own like “Find why totals are wrong” or “Look at the cart page”, and changes it when the work turns out different. Tests and your yes before anything is sent stay.
- **Say “do it now” and it is done.** Ask for a push, a merge, a deploy, or for work without tests or review, and you get one card that says what will be done and what is left out. After your yes the agent does all of it right away, not just a local commit. The card also comes with “Agents don't ask questions” on. With your next message the usual steps are back.
- **See what is in use.** Settings → This computer shows processor, memory and disk of the whole computer with the part of Z7 Code in it, and what each agent, preview and terminal uses.
- **Extensions, the light kind.** Settings has a page Extensions: add colours, file icons, snippets and languages made for VS Code, like Dracula or Catppuccin. Most take less than 1 MB. No program in them is ever run. You can also ask for one in a chat; the agent shows a card and waits for your yes.
- **Agent and code side by side.** Between “Agent” and “Code” is now “Side by side” (⌥⌘E on a Mac): the chat on the left, your files on the right. Drag the line between them. A file you press in the chat opens beside it. It needs a window that is wide enough for both.
- **VS Code's shortcuts, and your own.** Settings has a page Shortcuts with all of them. Search by what one does or by its key, and give it another one. New are ⌘W, ⇧⌘T, ⇧⌘S and those to go from tab to tab.
- **Say once where a project is set up.** When a repo is on your computer twice, its chats can take the `.env`, the installed packages and the VS Code launch file from the folder where you set it up. Find it under “Where it is set up” in the menu of the repo, or in the preview.
- **Code finds what is wrong.** Errors and broken code rules are underlined while you type. The new Problems list shows them by file, for the open files or the whole project, and “Ask the chat to fix them” hands them to the agent. The project's own TypeScript, ESLint, Ruff and Python types decide.
- **Linters for projects that have none.** Python gets Ruff, JavaScript and TypeScript get Oxlint. Each is fetched once, the first time you open such a file.
- **Imports by themselves.** Suggestions come from the whole project and its packages and bring their import along. “Sort the imports” takes out the unused ones, and missing ones are added in one go.
- **Quick fixes.** The light bulb (⌘. or Ctrl+.) offers what can put a problem right, or allows it once. Rename a name everywhere, go to where it is defined, see all places it is used.
- **Tidy up.** ⇧⌥F formats a file the way the project wants it, with Prettier, Ruff or `.editorconfig`. In the look menu of Code you can have that, and the fixes of the code rules, done each time you save.
- **Agents look at the same problems.** After changing code they check it and put right what they broke before they say they are done.
- **Play buttons in Code.** Run a file, all its tests or a single one, or a script of `package.json`, with one press (⌃F5 or Ctrl+F5). It runs in the terminal below, with the project's own Python, package manager and test program.
- **Agents suggest another mode themselves.** When work should start and the chat only looks, the agent shows a card, and one press switches the chat and goes on. The card stays when you miss its time.
- **Pick several files in Code.** Hold Cmd (Ctrl on Windows) or Shift while you click, then copy, cut, move or delete them together.
- **Show in Finder, and Open with.** Right-click a file or its tab. “Open with” lists the programs of your computer that can open it.

### Better

- **A chat goes on after Stop.** When you stopped an answer while Claude was still thinking, the chat could say “Claude couldn't start” to every message after it. It goes on now.
- **Chats get a real title.** A moment after your first message the chat is called after what it is about, not after your first words. A name you gave stays, and older chats get theirs with your next message.
- **Long commands run in the background.** While a test suite, a build or an install runs, the agent goes on with other work and hears by itself when it is over. The chat says what it waits for, and Stop ends it too.
- **Resume when the limit resets.** When your usage limit is reached, a line at the message box says when it resets and lets you choose whether this chat then resumes by itself. What you write meanwhile is sent then too.
- **Reviewer, Planner and Explorer can use git.** They look at changes and history themselves with commands that only read, and no longer have to ask for a list of changed files. They still change nothing.
- **“Agents don’t ask questions” counts for subagents too.** With it on they no longer ask the main agent either. They decide, and say in their answer what they decided and what was missing.
- **Your branches are up to date before an agent starts.** With the first message of a chat, the branch you work on and main, dev and the like get what is new on GitHub, also in your own folder. Changes you have not committed are never touched. When something can't be brought in, the chat says why.
- **The app no longer hangs when many chats are open.** Every changed file made it ask git and GitHub about every chat again. It now remembers the answers until a branch moves, and asks only for what is on the screen.
- **macOS keeps what you allowed.** When you build the app on your own Mac, run `desktop/own-signature.sh` once. New builds then no longer ask for your folders again.
- **What the agent does now is one light line.** Words with light passing over them in place of the big card; press it for the command and the steps. It no longer slows the chat, and long answers are written out smoothly.
- **Faster while several agents work.** Looking at changed files no longer holds up the rest of the app, the same question is asked once for all who want it, and long chats open their list of agents quicker.
- **It says when macOS is waiting for you.** After an update macOS may ask whether Z7 Code may open your files. The app shows that now instead of only loading.
- **Much faster everywhere.** The app no longer stands still while many agents work, text appears smoothly in long chats, and the computer has far less to do in the background. The app starts from a fifth of the code it needed before; every page loads when you open it.
- **Long chats open at once.** They show the newest messages first and get older ones as you scroll up. After a break only what changed is loaded.
- **“Show more” in every long list.** Pull requests, branches, commits, workflow logs, past queries and commands, the Inbox, memory, skills, agents and rules. Search also finds what is not shown yet.
- **Merged and closed pull requests.** They stand next to the open ones, and you can search them and look inside.
- **Raw context is right and can be searched.** Search looks through the whole text, also that of the agents. Messages you sent while Claude worked count as yours, and what the app wrote says so.
- **See what an agent is doing.** Under a chat at work is now a card in place of “Claude is working”: the file it changes or the command it runs, for how long, and each of its agents by name. Press an agent to open it. While it thinks, the words change.
- **The code map takes a folder for the other side too.** An agent that asked for the APIs of one folder together with the pages of another one in the same repo was told there is no such repo. And for code that only a framework calls, it now says who uses its class, not that nothing depends on it.
- **“I take over” holds.** After it, Claude does only what you write: no tests, review or pull request by themselves, and no more questions about them. “Let Claude lead again” under Steps turns it back on. You can take over there at any time, too.
- **Asked once.** When a step isn't finished you are asked about it one time. Changed notes and documents no longer start tests.
- **Pages open with what they showed last.** They load again only when something changed, and pull requests show at once while GitHub is asked behind them. The new refresh button gets the newest right away.
- **Much less work in the background.** Logs and builds that a running preview writes no longer make every page load again.
- **You can send while agents work**, also when the chat is still catching up.
- **The preview finds your `.env` again** when it is a link to another folder of the same project.
- **Agents leave your code rules alone.** They change or switch off a rule only when you asked for it or said yes.
- **Closing “Go to anything” no longer empties the page** in the newest browsers.
- **The preview finds more of VS Code.** Tasks that start something are offered also when there is no launch file.
- **An install that stopped halfway is put right.** Before, a page failed with an error about a missing or broken file. Now the chat's copy gets the whole packages again.
- **A file you ask for lands in your project.** Agents write it straight there and tell you where it is. What they only need for a moment is called a temporary file in the chat.
- **Set up once, used everywhere.** A chat's own copy of a repo uses the `.env` of your folder as it is, so a change there counts at once. Its terminal shares your Python environment too, and programs in `node_modules` run by their name. The first line of a terminal says what is ready. Agents can use all of it, but not change your `.env` or your Python packages.
- **Files git ignores are listed too**, a little paler, as in VS Code. The box under the list hides them.
- **“Copy path” gives the whole path** on your computer. “Copy path inside the project” gives the short one.
- **More colour in Code.** Files and folders have the pictures you know from VS Code, files with errors are red, and names, functions, types and tags in the code each have a colour.

## 0.6.0 (31 December 2026)

### New

- **Any program can start agents of any other.** The agent of a chat can start others that work with Codex, Cursor, OpenCode, Grok, your own API models or Claude, several at once. Say it in the chat (“let Codex review this”), or give an agent its model on the Agents page. They show in the list and the graph like all others, ask you with the same cards, keep to the same guardrails, and can go on later with what they knew. Before, only Claude could start agents, and only with Claude's models.
- **Code opens nearly every file.** Excel and other tables with their sheets, formulas and search, CSV, PDF, Word, slides, Markdown, web pages, notebooks, video, sound and more kinds of pictures. What is text as well has “View” and “Text”, and View shows what you are typing. Files it can't show can be saved as a copy.
- **Look into zip, rar, 7z and other archives.** Click one to go through its folders and open the files in it. “Unpack” puts it into a folder of its own, “Unpack here” right beside it; both are in the right-click menu too. Nothing you have is replaced.
- **Copy, cut and paste files in Code.** With the usual keys or a right click, also from one chat to another. Files and folders from Finder or any other program can be pasted or dropped into the list, or picked with “Add files from this computer”. Nothing you have is replaced: a taken name gets “copy”.
- **See whole files in changes and pull requests.** Press “lines not changed” to open them, 20 at a time or all, or show the whole file with one button. Pull requests can stand before and after side by side.
- **Changes in the editor.** The path line says how many changes a file has. Press it, or a mark beside the lines, to see the old lines right above the new ones, go from change to change, undo one, or compare the whole file.
- **Agents don’t ask questions.** A new switch in Settings › General. With it on, agents decide what is open themselves, get help from another agent when it is hard, and work on without waiting for you. One that asks anyway is told to decide, and at the end they say what they decided. What needs your OK is left out, unless agents may do everything. It counts from your next message in each chat.

### Better

- **Chats can work at the same time in one folder.** Two chats on the same branch share a folder, so the second one waits. Now you are asked if both may work there, and told that you then can’t tell which agent made which change.
- **Tables show all their text.** Rows grow with what is in them, columns can be dragged wider and fit their text with a double-click, and a double-click on a cell shows all of it. “Wrap text” switches back to one line for each row.
- **Chats open at once.** The newest messages come first and the older ones right behind them; until then you see where everything will stand. Changes, agents and the other parts beside the chat load on their own and no longer wait for it. Going back to a chat shows it as you left it, with what is new put in quietly. What agents read comes when you open a step.
- **Sign out of Tailscale.** The button stands right under the switch for your devices, also while it is off.
- **Stopped agents go on.** An agent that was stopped, or was done, goes on with everything it knew instead of a new one starting from nothing. This also works for agents you stopped before.
- **A resumed agent stays one agent.** It was shown as a new one each time. Now it has one row in the list and one box in the graph, and opening it shows everything it did from the start, with “Resumed” where it went on. Write to an agent that is done, and it is resumed with your message.
- **Agents that only read start at once.** A planner or reviewer no longer fails because a coder is still at work. Where one agent could see half-finished work of another, you are asked, and a yes starts it.
- **See what agents use.** The code map, memory, tickets and each of your MCP servers stand by name in the chat, with how often they were asked. Open a line to see what each was asked and what it found. When one did not work, the reason stands right there. “About this agent” counts all an agent used.
- **Agents look in the code map first.** All agents and the agents they start are told to find code with it before they search through files, and are reminded when they don't. They begin knowing what is in the repo.
- **The code map works in every folder.** An agent that works in another worktree or repo gets the map of that folder, and each answer says which folder it is about. A map that is not ready yet is waited for.
- **What tools answer is easy to read.** Code has its colours and line numbers, what a search found stands by file, files open in Code with a press, and data from your servers is a list of names and values. “Show exactly as it came” gives you the original. Agents still get the original.
- **Pictures show in the chat.** What a tool gave an agent to look at, like a screenshot or an image file, stands in its step. Press it to see it large. For steps from before, it shows as long as the file is still there.
- **Write while agents work.** Messages that wait go to Claude as soon as its agents work beside it, in order, and nobody has to wait for all of them to end. “Send now” then no longer stops the agents.
- **Messages that wait stand together** above the message box, in the order they go. Change, send or delete each one.
- **See which model works.** Each agent shows its program and model: on its card in the graph, in the list and when you open it.
- **Scripts are kept.** Each repo has one folder for the scripts agents write, shared by all its chats and copies. Before, each chat put them into a temporary folder that was empty after a restart, and the next one wrote them again.
- **You see who is waited for.** While Claude only waits for its agents, the chat, the left bar and the graph say so.
- **Agents are named after their work,** like “Coder: Refund fix”, so you can tell several of the same kind apart. Agents from before get such a name too.
- **See agents talk.** What they write to each other stands together in the chat: who wrote to whom, when, and each answer under its question.
- **Changes are easier to read.** The changed files are a tree with folders you can fold, in each repo. Press a file and its before and after opens in Code, where Accept goes on to the next one.
- **See all changes on one page.** It fills the window: the files on the left, all changes with coloured code on the right. Fold a file, a folder or a whole repo. Back, Close or Esc brings you back.
- **All open pull requests at once.** The tab “Pull requests” of a chat begins with all that are open, of every repo in its folder, with the chat's own marked. Before, it showed only the one of the branch the chat was on.
- **Pull requests the same way.** Their files are a tree too, and “See all changes” shows all of them on the whole window, where you can comment on lines as before.

### Fixed

- **Mac app: Back and Close work again** where changes, a pull request, the preview or the code map fill the window. They lay under the strip that moves the window, so clicks were lost.
- **The page moved up when you opened “Accepted”** in a long chat.
- **Claude accounts signed out by themselves.** When one place renewed a sign-in, the others with the same account lost theirs. Now all of them get the new one, also in a second copy of the app and in your terminal.

## 0.5.1 (29 December 2026)

### Better

- **Claude accounts you don’t use stay signed in.** While the app is open, it renews the sign-in of each account several times a day, also when no chat uses it.
- **Much smaller downloads.** The Mac app is about 240 MB instead of 394, and the one for Windows no longer carries Claude Code twice.
- **No warning from Apple.** The Mac app is installed and updated with one line in Terminal, which the app shows you, so “Apple could not verify…” does not come up.

  ```
  gh api -H "Accept: application/vnd.github.raw" repos/zohaib3249/z7-code/contents/desktop/install-mac.sh | bash
  ```

### Fixed

- **The code map failed in a repo with several projects in it,** when an agent named one by its folder, like the backend. It now finds that folder and looks there first.
- **A second Claude account that was brought over but did not work.** A saved sign-in can stop working once another copy of the app has used it. The app now tries it first. When Claude no longer takes it, the account stays in the list with its name, and one press on “Sign in” makes it work again.

## 0.5.0 (29 December 2026)

### New

- **More agents to hand work to:** an investigator that finds out why and proves it, a module writer that builds one new part beside others, and a specialist that becomes the expert the main agent describes, with a skill if one fits. The Helper is now the Explorer and finds its way through more code.
- **The agent suggests a switch.** When another agent or mode fits better, for example the Planner or Detail, a card asks you above the message box. Press Switch and it goes on that way at once. Say no, or let the 10 seconds run out, and it carries on as it is.
- **The parts are checked together.** When several agents built something, the one that started them reads all changes as a whole before it is done.

### Better

- **Big jobs are split better.** Every agent can hand parts of its job to more of its own kind, coders too, and they build at the same time. Each gets a direction of its own, and two can work in one file: the second is told what just changed, reads it again and adds its own part.

### Fixed

- A refused step showed technical words before the reason, and a refused start of an agent counted as a real one.

## 0.4.0 (29 December 2026)

### New

- **Code map.** Agents know the code before they open a file: which functions, classes, components, APIs and pages there are, what each is for, who uses it and what a change reaches. It is on from the start, works in every worktree by itself, and notices changed and deleted files. The switch is in Settings, under General.
- **It knows your languages and frameworks:** Python, JavaScript, TypeScript, Vue, Svelte, Astro, Dart, Go, Rust, C#, Java, Kotlin, PHP, Ruby, Swift, Scala, C and C++; with Django, FastAPI, Flask, Next, Nuxt, React, Angular, Express, Nest, Hono, Flutter, Spring, ASP.NET, Laravel, Rails and more.
- **All APIs in one list:** each with its full address, the function that answers, and which page or screen asks for it, also when the server is written in another language.
- **The map beside each chat,** in the tab Code map: the folder this chat works in, and every other worktree of its repos to pick from. Folders and files as a picture, all APIs, each function with its code and who uses it, a search, and a list of what just changed.
- **Search by meaning.** Agents and you find code without its exact name: other words for the same thing, small typing mistakes, and always the closest when nothing fits.
- **What each API takes and gives back,** which pages ask for it, what a page asks for, which data nobody reads and which APIs nobody calls. A frontend and a backend in one folder are linked by themselves; two repos or worktrees are put together with one pick.
- **Several previews at once.** Tick everything that should start together, start another beside what runs, and stop or start each by itself.
- **Your VS Code launch file with one press.** Pick an entry and everything it starts comes up, also what it runs before, like tunnels, webhooks and the frontend. Works for Python, Node, Go, Ruby, PHP, .NET, Rust, C++ and Flutter entries, and for start tasks.
- **Saved database queries have a description.** Save stands beside the query, and the list of saved ones is searched by name, description and text.
- **A terminal from the preview.** One press runs the app in a terminal, in the right folder and with the same command. When a page does not start, its error stands on top.
- **MCP servers show what is in them:** their tools, whether they work, the error when they don't, and the last uses in chats with success or failure.

### Better

- **Tickets and pull requests are in the Inbox,** each with a tab of its own. The page Automations is gone; what agents start by themselves is in Settings, under Automations. Old links still work.
- **Preview** opens at once in big repos, and says so when a page has to be built first.
- **Databases** are set up on their own page only, no longer in Settings too.

### Fixed

- What a helper did after a message that reached it just as it finished was not shown in the chat.
- The preview stayed at “Loading…” in big repos, and Start seemed to do nothing.

## 0.3.0 (29 December 2026)

### New

- **Windows app.** `z7-code-windows.exe` runs in the Linux inside of Windows (WSL 2) and offers to set that up.
- **Memory.** Agents remember short facts for one chat, one repo or every repo, the most important first. They look at them and at the decisions again when a long chat is made shorter. You see, change and forget them beside a chat and in Settings, under Memory.
- **Agents can use the page they build:** click, type and press, and see what comes of it.
- **Artifacts can be anything,** remember what you do in them and send it back to the chat.
- **Go to anything with ⌘K:** chats, repos, pages and settings.
- **Local network on the Servers page.** Servers are found again when their address changes, and you pick keys and servers from your ssh setup.
- **Tickets:** agents read any ticket with its files, and put files on one after your yes.
- **Sign in with Google** with a file or one press.

### Better

- **Codex, Cursor, Gemini, Grok, OpenCode and API models** get tools of the app: ask you, notes, reminders, repos, the page and artifacts.
- **Inbox and Automations** are clearer: newest first, archived until something new comes, mentions from everywhere.
- **Jira** descriptions and comments show their headings, lists, tables and code.
- **Raw context** shows a chat from its first message on, with the context of each helper.
- Agents split work between helpers, and the planner and the coder finish the whole job.
- Own copies of a repo that an agent makes by hand show up in the chat's list.

### Safer

- Agents are closed off on Linux too, and so on Windows.
- On Linux nothing an agent started can get into the app, and agents don't get Docker there.

### Good to know

- The Windows app needs WSL 2.
- Other programs than Claude also get the memory, but don't look at it again when a long chat is made shorter.

## 0.2.0 (28 December 2026)

### New

- **Servers, clusters and Docker** for you and for agents, with saved commands and an agent beside every terminal.
- **Workflows:** run a repo's GitHub workflows on this computer, watch them, stop them and look back.
- **Agents that know their work:** planner, coder, debugger and UI designer, each with a page of its own.
- **Artifacts in colour,** with drawings of systems, sequences, tables and states.
- **Raw context:** everything an agent is told, in readable groups.
- Search in messages, saved messages, backups, and a hint when a newer version is out.
- The computer can stay awake with the lid closed while agents work.
- A switch that lets agents do everything without asking.

### Better

- What you pick is what the agent gets: agent, mode, tools and skills, also without a repo and after a switch.
- Instructions for agents are shorter and clearer, and so are their answers.
- Changed rules count in open chats too.

### Safer

- Passwords are hidden from agents.

## 0.1.1 (24 December 2026)

- **Android app:** three clear steps to connect, a scanner of its own, and no blank page while it opens.
- **This computer:** see what runs, quit apps, change volume, display and sleep, also from the phone.
- **Several repos in one chat:** agents add a repo, branch or folder and work there.

## 0.1.0 (24 December 2026)

- The first version, for Mac and Android.
