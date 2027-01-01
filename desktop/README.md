# The apps for the Mac and for Windows

What both are made of is in `parts.ts`. First the Mac; [Windows](#windows) is below.

```
pnpm app:build             makes desktop/dist/Z7 Code.app; quit the app first
pnpm app:build --pack      also z7-code-mac.dmg, to take it to another Mac
pnpm app:build --data /a/folder --port 4410   the app opens the chats in that folder, for this Mac only
```

Only on a Mac with Apple silicon. The first time it downloads Electron and Node (150 MB, kept in `node_modules/.cache`), after that it
takes 15 seconds. The app is as large as it is (880 MB) because Claude Code (310), Electron (245) and Node (135) are inside. Packed it is 240 MB.

## Opening it

- **On the Mac it was built on** it opens like any other app. Drag it to Applications if you like.
- **On another Mac:** download `z7-code-mac.dmg` from the [latest release](https://github.com/zohaib3249/z7-code/releases/latest), open it, and drag **Z7 Code** onto **Applications**. For each update it is the same: get the new DMG and drag again to replace.
- **From the terminal (for each update too),** this puts the newest release into Applications and opens it:
  `gh api -H "Accept: application/vnd.github.raw" repos/zohaib3249/z7-code/contents/desktop/install-mac.sh | bash`
  That Mac needs macOS 13, Apple silicon, git and `gh`, signed in.
- **Downloaded with a browser** macOS says “Apple could not verify…”: browsers mark what they get, and the app is signed by nobody. `gh` sets no
  mark. Without the command it is System Settings › Privacy & Security › **Open Anyway**, once per version. For everybody, however they
  download it, only a certificate of Apple's Developer Program (99 dollars a year) and a check by Apple take the warning away.
- It has the chats of `pnpm start` (`~/.z7-code`). Only one of the two runs at a time; the second says so. It also needs port 4310,
  so stop `pnpm try` before.
- Closing the window lets agents go on. Quit (Cmd+Q) ends them, and asks first when one is at work.
- What it says while it runs is in `~/.z7-code/app.log`, the time before in `app.log.old`.

macOS asks when something is needed for the first time: files on the Desktop, in Documents or in Downloads, on an external or network disk;
your own network; notices, if you turn them on. Run `desktop/own-signature.sh` once on the Mac you build on, and macOS keeps what you allowed from build to build. Without it nobody signs the app and every new build is a new app for macOS: the questions about files, and
maybe the one about the network, come back after each build.

## What is inside

| In `Contents/Resources` | |
|---|---|
| `app.asar` | `src/main.ts`: starts the backend, shows its page in a window, asks before it quits |
| `node` | the Node of `parts.ts`, from nodejs.org |
| `z7/` | the repo's own layout: `backend/src`, `shared`, `frontend/dist`, and of `node_modules` what is needed to run |

**Another program for the app** (like the helper of `remote/`): add its path to `PROGRAMS` in `build.ts`. The build copies it to the same place
beside the backend and signs it; when it is not built yet, it is left out and the build says so.

Two ways to run the backend were tried. Electron's own Node (24) does start it, but is another version than all tests run with, and the
app would have to stay usable as a plain Node for that. So a Node 26 goes along and that door is shut.

## How T3 Code does it, and what is different here

It has a build script of 4500 lines around electron-builder, for three systems. It bundles its server into the app and runs it with Electron's own Node. A
certificate signs it, Apple checks it, GitHub builds it and the app updates itself. Here: one script around `@electron/packager`, one kind of Mac, the
backend's source as it is, no certificate, no updates, nothing is uploaded. Taken over: asking the user's shell for its PATH (`src/shellEnv.ts`).

## Windows

`z7-code-windows.exe` comes from GitHub (`.github/workflows/windows.yml`): on a tag into the release, on a branch `build/…` for a week with the run.
Cross-built from Linux — `@electron/packager` makes the win32 shell, a Windows Node is downloaded from nodejs.org, NSIS wraps it.

| | |
|---|---|
| The window | a program of Windows, installed for one user without an administrator. Nobody signs it: SmartScreen says so at the first time, then More info › Run anyway |
| The backend, agents, repos | a Node of Windows (`resources/node.exe`) runs the same backend the Mac app does, right next to the window. Git and `gh` come from Windows (users install them once); Claude Code works on Windows too |
| How the two talk | over IPC (Electron's `child.send`/`on("message")`). When the window is gone the backend closes too |
| Chats | `%APPDATA%\Z7 Code`. They stay when the app is removed |
| What it says while it runs | `%APPDATA%\Z7 Code\app.log` |

Closing the window quits, and asks first when an agent is at work.

**Not there yet**: the sandbox around agents. On macOS the app fences each agent in `sandbox-exec`, on Linux in `bubblewrap`; Windows has no ready-made
equivalent that does not ask for an administrator. For now the app starts the backend with `Z7_WITHOUT_LOCK=1`: agents run with the same rights as the
user. The guardrails in the UI still hold — `Do APP-133`, commands ending with `--force`, writes to ports you did not open, and so on. Plugin scripts,
Docker, and phone access / tunnels are also off on Windows today. The app says so where it matters.

Not yet tested on Windows by anybody on the team; use and tell.
