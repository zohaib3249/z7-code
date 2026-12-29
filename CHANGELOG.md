# Changelog

What is new in each version of Z7 Code, the newest first.

## Not released yet

### New

- **Code map.** Agents know the code before they open a file: which functions, classes, components, widgets and routes there are, what each is for, who uses it and what a change reaches. It reads Python, JavaScript, TypeScript, React, Dart, Flutter and Go, is on from the start, works in every copy of a repo by itself, and notices changed and deleted files. You see it in Settings, under Code map.
- **A map of each repo.** Press a repo there: folders and files as a picture, lines for who uses what, each function with its code and its users, a search, and a list of what just changed, by itself while you work.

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
