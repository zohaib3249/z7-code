# The Mac app

```
pnpm app:build             makes desktop/dist/Z7 Code.app; quit the app first
pnpm app:build --dmg       also a disk image, to take it to another Mac
pnpm app:build --data /a/folder --port 4410   the app opens the chats in that folder, for this Mac only
```

Only on a Mac with Apple silicon. The first time it downloads Electron and Node (150 MB, kept in `node_modules/.cache`), after that it
takes 15 seconds. The app is as large as it is (880 MB) because Claude Code (310), Electron (245) and Node (135) are inside.

## Opening it

- **On the Mac it was built on** it opens like any other app. Drag it to Applications if you like.
- **On another Mac** macOS says it can't check who made it: it is signed by nobody. Drag it to Applications, open it once, then System
  Settings › Privacy & Security › **Open Anyway**. That Mac needs macOS 13, Apple silicon, git and `gh`.
- It has the chats of `pnpm start` (`~/.z7-code`). Only one of the two runs at a time; the second says so. It also needs port 4310,
  so stop `pnpm try` before.
- Closing the window lets agents go on. Quit (Cmd+Q) ends them, and asks first when one is at work.
- What it says while it runs is in `~/.z7-code/app.log`, the time before in `app.log.old`.

macOS asks when something is needed for the first time: files on the Desktop, in Documents or in Downloads, on an external or network disk;
your own network; notices, if you turn them on. Because nobody signs it, every new build is a new app for macOS: the questions about files, and
maybe the one about the network, come back after each build.

## What is inside

| In `Contents/Resources` | |
|---|---|
| `app.asar` | `src/main.ts`: starts the backend, shows its page in a window, asks before it quits |
| `node` | the Node of `build.ts`, from nodejs.org |
| `z7/` | the repo's own layout: `backend/src`, `shared`, `frontend/dist`, and of `node_modules` what is needed to run |

**Another program for the app** (like the helper of `remote/`): add its path to `PROGRAMS` in `build.ts`. The build copies it to the same place
beside the backend and signs it; when it is not built yet, it is left out and the build says so.

Two ways to run the backend were tried. Electron's own Node (24) does start it, but is another version than all tests run with, and the
app would have to stay usable as a plain Node for that. So a Node 26 goes along and that door is shut.

## How T3 Code does it, and what is different here

It has a build script of 4500 lines around electron-builder, for three systems. It bundles its server into the app and runs it with Electron's own Node. A
certificate signs it, Apple checks it, GitHub builds it and the app updates itself. Here: one script around `@electron/packager`, one kind of Mac, the
backend's source as it is, no certificate, no updates, nothing is uploaded. Taken over: asking the user's shell for its PATH (`src/shellEnv.ts`).

## Windows and Linux

The window would work there. In the way stands the lock around agents (docs/design.md): it is made of `sandbox-exec`, which only macOS has. Linux
would need the same rules written for bubblewrap or Landlock, Windows for AppContainer, each with its own tests; without it agents
could press the user's buttons. Smaller things: the Keychain, `lsof` and `ps` in `ws/peer.ts`, `caffeinate`.
