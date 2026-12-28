# Making a plugin

A plugin is a folder, or a repo on GitHub, with a file `.claude-plugin/plugin.json`. It is added under Settings, Plugins.
Plugins made for Claude Code work as they are. What only Z7 Code knows stands under `z7`, in the same file.

| It can bring | Where |
|---|---|
| skills, commands written as text | `skills/<name>/SKILL.md`, `commands/<name>.md` |
| agents | `agents/<name>.md`. They can be picked for a chat and help other agents |
| MCP servers | `.mcp.json` |
| programs that start by themselves | `hooks/hooks.json`, as Claude Code has it |
| **scripts**: programs agents use as tools | `z7.scripts` |
| **commands**: programs the user runs with `/name` in a chat, or a button in Settings | `z7.commands` |
| **settings** for its programs | `z7.settings` |

## A small one that works

It lies in `dev/world/acme/word-tools`. Two files:

```json
{
  "name": "word-tools",
  "version": "1.0.0",
  "description": "Counts the words of a file",
  "z7": {
    "scripts": [
      {
        "name": "count-words",
        "about": "Counts the words of one file, and says if it is longer than the user wants",
        "command": ["node", "{plugin}/count.mjs", "{file}"],
        "reads_only": true,
        "seconds": 20,
        "fields": [{ "name": "file", "about": "Path of the file, from the chat's folder" }]
      }
    ],
    "commands": [
      {
        "name": "words",
        "about": "Counts the words of a file.",
        "command": ["node", "{plugin}/count.mjs", "{text}"],
        "reads_only": true,
        "takes": "Which file, for example README.md"
      }
    ],
    "settings": [{ "name": "WORDS_MOST", "title": "Longest text you want, in words", "usual": "500" }]
  }
}
```

```js
// count.mjs
import { readFileSync } from "node:fs";

const [file = "README.md"] = process.argv.slice(2);
const most = Number(process.env.WORDS_MOST);
try {
  const words = readFileSync(file, "utf8").split(/\s+/).filter(Boolean).length;
  console.log(`${file} has ${words} words.${words > most ? ` That is more than ${most}.` : ""}`);
} catch {
  console.error(`There is no file ${file} here.`);
  process.exit(1);
}
```

Try it: `pnpm try`, then Settings, Plugins, Add, and the folder. Write `/words README.md` in a chat on `web-app`.

## Scripts and commands

| Key | |
|---|---|
| `name` | small letters, numbers and dashes |
| `about` | what it does. An agent picks a script by this line |
| `command` | the program and its words, as a list. No shell in between. The first is the name of a program (`node`, `python3`) or a file of the plugin that can be started (`{plugin}/run.sh`) |
| `reads_only` | `true` = it changes nothing. Left out = it may change files of the chat |
| `internet` | `true` = it needs the internet, and the user is told. Left out = it reaches no other computer |
| `seconds` | after this it is ended. 60 when left out, 600 at most |
| `fields` (scripts) | what the agent gives: `name`, `about`, `type` (`text`, `number`, `yesno`, `pick` with `options`), `optional` |
| `takes` (commands) | says what may be written after `/name`. It comes as `{text}` |

- `{plugin}` is the plugin's folder, `{file}` the field `file`. A word with a field that was left out is left out too.
- All fields also come as JSON on the standard input, for what is long or begins with a dash.
- What it prints is the answer. Ending with another number than 0 means that it did not work.

## Settings

`name` (the program finds the value in the environment under it, so capital letters), `title`, `about`, `type` (`text`, `pick` with
`options`, `yesno`, `secret`), `optional`, `usual`. A secret is kept in the Keychain. The plugin can't be on while one is missing.

## What its programs may do

| | reads only | may change |
|---|---|---|
| the chat's folder | read | read and write, not git's hooks and settings |
| the plugin's folder | read | read |
| `$TMPDIR`, also `$HOME`; both are empty and go away after | write | write |
| secret files (`.env`, keys), the rest of your home folder, the app's data | no | no |
| `gh`, `ssh`, Docker, `kubectl` | no | no |
| the internet | only with `internet` | only with `internet` |
| an agent uses it | at once | asks, as the chat's mode says |
| in a chat that only looks | yes | not there |
| which agents | those that may read | those that may change files and run commands |

They get the plugin's own settings and nothing else of the user's environment. MCP servers of a plugin are not closed off like
this: they run as every MCP server does.

**Hooks**: `PreToolUse`, `PostToolUse`, `SessionStart` and `UserPromptSubmit` with a `command`. They get Claude Code's JSON, only
read, and end after 10 seconds (30 at most). They can refuse a step, have the user asked first, or tell Claude something. They can't
allow what the chat would ask about. They can use the internet, and the user is told. Scripts and hooks work in chats with Claude only.

## Adding, updating, removing

- With programs in it a plugin is added switched off. Switching on shows what it may do.
- "Get the newest" switches it off again when it runs something it did not run before, and says so.
- Switching off ends what runs. Removing also takes its settings and secrets away.
- A mistake in `plugin.json` is named with its place, also a key that is not known, and the plugin can't be added until it is right.
