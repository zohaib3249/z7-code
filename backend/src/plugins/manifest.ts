import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HookMoment, PluginCommand, PluginHook, PluginSetting, Programs, Runs, Script, ScriptField } from "./types.ts";

// What a plugin says about its programs: the part "z7" of its plugin.json, and hooks as Claude Code knows them.
// Every mistake is said with the place it is at; nothing is guessed, because it is about what may run.

type Json = Record<string, unknown>;
export class BrokenManifest extends Error {}
const broken = (why: string) => new BrokenManifest(why);

export const NO_PROGRAMS: Programs = { scripts: [], commands: [], settings: [], hooks: [] };
const NAME = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/;
const SETTING = /^[A-Z][A-Z0-9_]{0,40}$/;
/** They say how a program is started, so a setting never stands in for them. */
const TAKEN = /^(PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|LANG|PLUGIN|CLAUDE_\w+|Z7_\w+|DYLD_\w+|LD_\w+|NODE_\w+|PYTHON\w+|BASH_ENV|ENV|IFS)$/;
/** In the middle of a sentence. */
const low = (at: string) => at[0]!.toLowerCase() + at.slice(1);
const SHELLS = /^(ba|z|da|k)?sh$/;
const MOST = 30;
const USUAL_SECONDS = 60;
const MOST_SECONDS = 600;
const HOOK_SECONDS = 10;
const MOST_HOOK_SECONDS = 30;
const MOMENTS: Record<HookMoment, string> = { PreToolUse: "before a step of an agent", PostToolUse: "after a step of an agent", SessionStart: "when a chat starts", UserPromptSubmit: "when you send a message" };

/** `hooks` = what stands under that name, in each place it can. `left` = what is there and not used, in words. */
export function programsOf(dir: string, given: unknown, hooks: readonly unknown[]): { programs: Programs; left: string[] } {
  const part = given === undefined ? {} : asObject(given, "The part “z7”");
  onlyKnown(part, ["scripts", "commands", "settings"], "The part “z7”");
  const settings = listOf(part.settings, "settings").map(settingOf);
  const scripts = listOf(part.scripts, "scripts").map((s): Script => {
    const at = nameAt(s, "script");
    onlyKnown(s, ["name", "about", "command", "reads_only", "internet", "seconds", "fields"], at);
    const fields = listOf(s.fields, "fields", at).map((f) => fieldOf(f, at));
    twice(fields, `${at} has two fields called`);
    return { ...programOf(s, at, dir, fields.map((f) => f.name)), fields };
  });
  const commands = listOf(part.commands, "commands").map((c): PluginCommand => {
    const at = nameAt(c, "command");
    onlyKnown(c, ["name", "about", "command", "reads_only", "internet", "seconds", "takes"], at);
    const takes = c.takes === undefined ? null : textOf(c, "takes", at, 200);
    return { ...programOf(c, at, dir, takes === null ? [] : ["text"]), takes };
  });
  twice(scripts, "There are two scripts called");
  twice(commands, "There are two commands called");
  twice(settings, "There are two settings called");
  const found = hooks.flatMap(hooksIn);
  return { programs: { scripts, commands, settings, hooks: found.flatMap((h) => h.hook ?? []) }, left: [...new Set(found.flatMap((h) => h.left ?? []))] };
}

/** What stands under "hooks", in the file or in the manifest. Those of a kind the app doesn't have are only named. */
function hooksIn(given: unknown): { hook?: PluginHook; left?: string }[] {
  const all = (given as Json | null)?.hooks ?? given;
  if (typeof all !== "object" || all === null || Array.isArray(all)) return [{ left: "hooks that can’t be read" }];
  return Object.entries(all as Json).flatMap(([at, groups]) => {
    if (!Object.hasOwn(MOMENTS, at)) return [{ left: `hooks for a moment that is not known here (${at.slice(0, 40)})` }];
    if (!Array.isArray(groups)) return [{ left: "hooks that can’t be read" }];
    return (groups as Json[]).flatMap((g) =>
      (Array.isArray(g?.hooks) ? (g.hooks as Json[]) : []).map((h) => {
        if (h?.type !== "command" || typeof h.command !== "string" || h.command.trim() === "" || h.command.includes("\0")) return { left: "hooks that are no command" };
        const seconds = typeof h.timeout === "number" && h.timeout > 0 ? Math.min(h.timeout, MOST_HOOK_SECONDS) : HOOK_SECONDS;
        return { hook: { at: at as HookMoment, only: typeof g.matcher === "string" ? g.matcher : "", command: h.command, seconds } };
      }),
    );
  });
}

function programOf(p: Json, at: string, dir: string, fields: readonly string[]): Omit<PluginCommand, "takes"> {
  const { command } = p;
  if (!Array.isArray(command) || command.length === 0 || command.length > 60 || command.some((w) => typeof w !== "string" || w === "" || w.length > 4_000 || w.includes("\0"))) throw broken(`${at} needs a “command”: a list of words in quotes, like ["node", "{plugin}/count.mjs"].`);
  const words = command as string[];
  const [program] = words as [string];
  // From the chat's folder a repo could bring a program of its own.
  if (program.includes("/") ? !program.startsWith("{plugin}/") : !/^[\w.+-]+$/.test(program)) throw broken(`The command of ${low(at)} must begin with the name of a program, like node, or with a file of the plugin, like {plugin}/run.sh.`);
  for (const [i, word] of words.entries()) {
    for (const [, name] of word.matchAll(/\{(\w+)\}/g)) if (name !== "plugin" && !fields.includes(name!)) throw broken(`${at} uses {${name}} in its command, and there is no field with this name.`);
    const file = /^\{plugin\}\/([^{}]+)$/.exec(word)?.[1];
    if (file !== undefined && (file.split("/").includes("..") || !existsSync(join(dir, file)))) throw broken(`${at} starts ${file}, and that file is not in the plugin.`);
    if (SHELLS.test(program) && words[i - 1] === "-c" && fields.some((f) => word.includes(`{${f}}`))) throw broken(`${at} puts a field into a line for the shell, where it could become a command. Give it as a word of its own, and use "$1" in the line.`);
  }
  if (p.reads_only !== undefined && typeof p.reads_only !== "boolean") throw broken(`“reads_only” of ${low(at)} must be true or false.`);
  const seconds = p.seconds ?? USUAL_SECONDS;
  if (typeof seconds !== "number" || !(seconds >= 1 && seconds <= MOST_SECONDS)) throw broken(`“seconds” of ${low(at)} must be a number from 1 to ${MOST_SECONDS}.`);
  return { name: p.name as string, about: textOf(p, "about", at, 500), changes: p.reads_only !== true, internet: yes(p, "internet", at), command: words, seconds };
}

function fieldOf(f: Json, of: string): ScriptField {
  const name = f.name;
  if (typeof name !== "string" || !/^[a-z]\w{0,39}$/i.test(name) || name === "plugin") throw broken(`A field of ${low(of)} needs a “name” of letters and numbers, like file.`);
  const at = `The field “${name}” of ${low(of)}`;
  onlyKnown(f, ["name", "about", "type", "options", "optional"], at);
  const type = f.type ?? "text";
  if (type !== "text" && type !== "number" && type !== "yesno" && type !== "pick") throw broken(`${at} has a “type” that is not known. Use text, number, yesno or pick.`);
  return { name, about: textOf(f, "about", at, 300), type, options: optionsOf(f, type, at), optional: yes(f, "optional", at) };
}

function settingOf(s: Json): PluginSetting {
  const name = s.name;
  if (typeof name !== "string" || !SETTING.test(name) || TAKEN.test(name)) throw broken(`${typeof name === "string" ? `The setting “${name.slice(0, 40)}”` : "A setting"} needs another “name”: capital letters, numbers and _, like REPORT_KEY, and not one that the computer uses itself.`);
  const at = `The setting “${name}”`;
  onlyKnown(s, ["name", "title", "about", "type", "options", "optional", "usual"], at);
  const type = s.type ?? "text";
  if (type !== "text" && type !== "pick" && type !== "yesno" && type !== "secret") throw broken(`${at} has a “type” that is not known. Use text, pick, yesno or secret.`);
  const options = optionsOf(s, type, at);
  const usual = s.usual === undefined ? null : typeof s.usual === "boolean" ? String(s.usual) : textOf(s, "usual", at, 500);
  if (usual !== null && type === "secret") throw broken(`${at} is a secret, so its value can’t stand in the plugin. Take “usual” out.`);
  if (usual !== null && ((type === "pick" && !options.includes(usual)) || (type === "yesno" && usual !== "true" && usual !== "false"))) throw broken(`“usual” of ${low(at)} is none of the values it can have.`);
  return { name, title: textOf(s, "title", at, 80), about: s.about === undefined ? "" : textOf(s, "about", at, 300), type, options, optional: yes(s, "optional", at), usual: usual ?? (type === "yesno" ? "false" : null) };
}

function optionsOf(o: Json, type: string, at: string): string[] {
  if (type !== "pick") return [];
  const { options } = o;
  if (!Array.isArray(options) || options.length === 0 || options.length > 50 || options.some((x) => typeof x !== "string" || x === "" || x.length > 200)) throw broken(`${at} needs “options”: a list of what can be picked.`);
  return [...new Set(options as string[])];
}

const asObject = (v: unknown, at: string): Json => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw broken(`${at} can’t be read: it must stand in curly brackets.`);
  return v as Json;
};
function listOf(v: unknown, what: string, of?: string): Json[] {
  if (v === undefined) return [];
  const at = `“${what}”${of ? ` of ${low(of)}` : ""}`;
  if (!Array.isArray(v) || v.length > MOST) throw broken(`${at} must be a list of ${MOST} at most.`);
  return v.map((x) => asObject(x, `Something in ${at}`));
}
function nameAt(p: Json, kind: string): string {
  if (typeof p.name !== "string" || p.name.length > 40 || !NAME.test(p.name)) throw broken(`A ${kind} needs a “name” with small letters, numbers and dashes, like count-words.`);
  return `The ${kind} “${p.name}”`;
}
function textOf(o: Json, key: string, at: string, most: number): string {
  const v = o[key];
  if (typeof v !== "string" || v.trim() === "") throw broken(`${at} has no “${key}”.`);
  if (v.length > most || v.includes("\0")) throw broken(`“${key}” of ${low(at)} is too long. ${most} letters fit.`);
  return v.replace(/\s+/g, " ").trim();
}
function yes(o: Json, key: string, at: string): boolean {
  if (o[key] !== undefined && typeof o[key] !== "boolean") throw broken(`“${key}” of ${low(at)} must be true or false.`);
  return o[key] === true;
}
/** A slip like "read_only" would else change what it may do, and nobody would know. */
function onlyKnown(o: Json, keys: readonly string[], at: string): void {
  const other = Object.keys(o).find((k) => !keys.includes(k));
  if (other !== undefined) throw broken(`${at} has “${other.slice(0, 40)}”, which is not known. It can have: ${keys.join(", ")}.`);
}
function twice(all: readonly { name: string }[], says: string): void {
  const found = all.find((a, i) => all.findIndex((b) => b.name === a.name) !== i);
  if (found) throw broken(`${says} “${found.name}”. Give each its own name.`);
}

const short = ({ name, about, changes, internet }: Runs["scripts"][number]) => ({ name, about, changes, internet });
export const runsOf = (p: Programs, agents: readonly string[]): Runs => ({ scripts: p.scripts.map(short), commands: p.commands.map(short), hooks: [...new Set(p.hooks.map((h) => MOMENTS[h.at]))], settings: p.settings.map((s) => s.title), agents: [...agents] });

/** All that somebody says yes to. A newer version with one that was not there is asked about again. */
export const rightsOf = (p: Programs, servers: readonly string[]): string[] => [
  ...p.scripts.map((s) => JSON.stringify(["script", s.name, s.command, s.changes, s.internet])),
  ...p.commands.map((c) => JSON.stringify(["command", c.name, c.command, c.changes, c.internet])),
  ...p.hooks.map((h) => JSON.stringify(["hook", h.at, h.only, h.command])),
  ...p.settings.map((s) => `setting ${s.name} ${s.type === "secret"}`),
  ...servers.map((s) => `server ${s}`),
];
