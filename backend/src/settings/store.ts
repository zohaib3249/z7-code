import { accessSync, constants, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { PROVIDER_IDS, type ProviderId } from "../../../shared/providers.ts";
import { modeNow } from "../../../shared/modes.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { pathStart, withHome } from "../lib/folders.ts";
import type { CopiesDays, SavedMessage, Settings, SettingsSaved, SettingsView } from "./types.ts";

/** How long it holds that the team's rules are where they were, or nowhere. */
const LOOK_AGAIN_MS = 10_000;

type Key = keyof Settings;
type Check<T> = (value: unknown, make: boolean) => T;

const bad = (message: string) => new AppError("bad_request", message);

const oneOf =
  <T extends string>(...allowed: T[]): Check<T> =>
  (value) => {
    if (!allowed.includes(value as T)) throw bad("Pick one of the choices in the list.");
    return value as T;
  };
const yesNo: Check<boolean> = (value) => {
  if (typeof value !== "boolean") throw bad("This can only be on or off.");
  return value;
};
const number =
  (what: string, min: number, max: number, whole: boolean): Check<number> =>
  (value) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) {
      throw bad(`${what} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
    }
    return whole ? value : Math.round(value * 100) / 100;
  };
const orOff =
  <T>(check: Check<T>): Check<T | null> =>
  (value, make) =>
    value === null ? null : check(value, make);
const accounts: Check<string[]> = (value) => {
  if (!Array.isArray(value) || value.length > 100 || value.some((v) => typeof v !== "string" || v === "" || v.length > 100)) throw bad("The list of accounts could not be read. Reload the page and try again.");
  return [...new Set(value as string[])];
};

/** The path as the user means it. A link stays a link: the user chose it. */
function fullPath(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw bad("Write the path of a folder.");
  const path = withHome(value.trim());
  if (!isAbsolute(path) || path.includes("\0")) throw bad(`Write the full path of the folder, ${pathStart()}.`);
  return resolve(path);
}

/** The repo this path lies in, itself included. */
function repoAround(path: string): string | null {
  for (let at = path; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (at === dirname(at)) return null;
  }
}

const folderForRepos: Check<string> = (value, make) => {
  const path = fullPath(value);
  const repo = repoAround(path);
  if (repo) throw bad(`${path} is inside the repo ${repo}. Pick a folder that is not part of a repo.`);
  const found = statSync(path, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw bad(`${path} is a file. Pick a folder.`);
  if (!found) {
    if (!make) throw new AppError("not_found", `There is no folder at ${path} yet.`);
    try {
      mkdirSync(path, { recursive: true });
    } catch {
      throw bad(`The folder ${path} could not be made. Pick a place you are allowed to write to.`);
    }
  }
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
  } catch {
    throw bad(`You are not allowed to write in ${path}. Pick another folder.`);
  }
  return path;
};

const teamRepo: Check<string | null> = (value) => {
  if (value === null) return null;
  const path = fullPath(value);
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new AppError("not_found", `There is no folder at ${path}. Check the path and try again.`);
  if (!existsSync(join(path, "global")) && !existsSync(join(path, "repos"))) throw bad(`${path} does not look like a skills repo: it needs a folder called "global" or "repos".`);
  return path;
};

const models: Check<string[]> = (value) => {
  if (!Array.isArray(value) || value.length > 2000 || value.some((v) => typeof v !== "string" || v === "" || v.length > 220 || /\s/.test(v))) throw bad("Pick models from the list.");
  return [...new Set(value as string[])];
};

const model: Check<string> = (value) => {
  if (typeof value !== "string" || value === "" || value.length > 220 || /\s/.test(value)) throw bad("Pick a model from the list.");
  return value;
};

const savedMessages: Check<SavedMessage[]> = (value) => {
  if (!Array.isArray(value)) throw bad("The saved messages could not be read. Reload the page and try again.");
  if (value.length > 100) throw bad("You can save up to 100 messages. Remove one you don't use any more, then save this one.");
  const names = new Set<string>();
  return value.map((v: unknown) => {
    const { name, text } = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    if (typeof name !== "string" || typeof text !== "string") throw bad("The saved messages could not be read. Reload the page and try again.");
    const as = name.replace(/\s+/g, " ").trim();
    if (as === "") throw bad("Give the message a name, so you find it again.");
    if (as.length > 60) throw bad("This name is too long. Use up to 60 letters.");
    if (text.trim() === "") throw bad("Write the message you want to save.");
    if (text.length > 20_000) throw bad("This message is too long to save. Use up to 20,000 letters.");
    if (names.has(as.toLowerCase())) throw bad(`You already have a saved message called “${as}”. Pick another name.`);
    names.add(as.toLowerCase());
    return { name: as, text };
  });
};

const CHECKS: { [K in Key]: Check<Settings[K]> } = {
  hiddenAccounts: accounts,
  repoRefresh: oneOf("5min", "hour", "manual"),
  workingFolder: (value, make) => (value === null ? null : folderForRepos(value, make)),
  copiesFolder: folderForRepos,
  copiesDays: (value) => {
    if (![0, 3, 7, 14, 30].includes(value as number)) throw bad("Pick one of the choices in the list.");
    return value as CopiesDays;
  },
  teamRepo,
  startMode: (value) => {
    const mode = modeNow(value);
    if (mode === null) throw bad("Pick one of the choices in the list.");
    return mode;
  },
  ownClaudeSettings: yesNo,
  dropFlagged: yesNo,
  codeMap: yesNo,
  codeLinks: (value) => {
    if (!Array.isArray(value) || value.length > 500 || value.some((l: unknown) => typeof l !== "object" || l === null || (["repo", "with", "folder"] as const).some((k) => typeof (l as Record<string, unknown>)[k] !== "string"))) throw bad("Pick one of the folders in the list.");
    return (value as Settings["codeLinks"]).map((l) => ({ repo: l.repo, with: l.with, folder: l.folder }));
  },
  rawContext: yesNo,
  seeSecrets: yesNo,
  allowAll: yesNo,
  noQuestions: yesNo,
  otherPrograms: (value) => {
    if (!Array.isArray(value) || value.some((v) => v === "claude" || !PROVIDER_IDS.includes(v as ProviderId))) throw bad("Pick one of the programs in the list.");
    return [...new Set(value as ProviderId[])];
  },
  hiddenModels: models,
  ownModels: models,
  usualAccounts: (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value) || Object.entries(value).some(([k, v]) => !PROVIDER_IDS.includes(k as ProviderId) || typeof v !== "string" || v.length > 40)) throw bad("Pick one of the accounts in the list.");
    return value as Settings["usualAccounts"];
  },
  notices: oneOf("ask", "on", "off"),
  minutesPerChat: number("Minutes per chat", 1, 1440, true),
  agentsAtOnce: number("Agents at the same time", 1, 20, true),
  helpersAtOnce: number("Helpers at the same time", 1, 100, true),
  helpersModel: orOff(model),
  stopAtFiveHours: orOff(number("The 5-hour limit", 1, 100, true)),
  stopAtWeek: orOff(number("The weekly limit", 1, 100, true)),
  shortenAt: (value) => {
    if (value !== null && ![100_000, 200_000, 400_000, 700_000].includes(value as number)) throw bad("Pick one of the choices in the list.");
    return value as number | null;
  },
  goOnAfterReset: yesNo,
  atClaudeLimit: oneOf("wait", "ask", "switch"),
  limitModel: orOff(model),
  stayAwake: oneOf("work", "always", "never"),
  displayToo: yesNo,
  lidToo: yesNo,
  stopAtBattery: orOff(number("The mark for the battery", 5, 80, true)),
  savedMessages,
  setupDone: yesNo,
};
/** Checked when they are saved, not when they are read: a folder can be away for a while (an external disk). */
const FOLDERS: readonly Key[] = ["workingFolder", "copiesFolder", "teamRepo"];

/** The one place for settings. Read it when you need a value; it can change at any time. */
export class SettingsStore {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;
  private readonly defaults: Settings;
  private findTeamRepo: (now: Settings) => string | null = () => null;

  constructor(db: DatabaseSync, changes: Changes, dataDir: string) {
    this.db = db;
    this.changes = changes;
    this.defaults = {
      hiddenAccounts: [],
      repoRefresh: "5min",
      workingFolder: null,
      copiesFolder: join(dataDir, "worktrees"),
      copiesDays: 0,
      teamRepo: null,
      startMode: "auto",
      ownClaudeSettings: false,
      dropFlagged: false,
      codeMap: true,
      codeLinks: [],
      rawContext: false,
      seeSecrets: false,
      allowAll: false,
      noQuestions: false,
      otherPrograms: [],
      hiddenModels: [],
      ownModels: [],
      usualAccounts: {},
      notices: "ask",
      minutesPerChat: 30,
      agentsAtOnce: 4,
      helpersAtOnce: 20,
      helpersModel: null,
      stopAtFiveHours: null,
      stopAtWeek: null,
      shortenAt: null,
      goOnAfterReset: true,
      atClaudeLimit: "ask",
      limitModel: null,
      stayAwake: "work",
      displayToo: false,
      lidToo: false,
      stopAtBattery: 15,
      savedMessages: [],
      setupDone: false,
    };
  }

  /** As long as the user did not say where the team's rules are, or that there are none. */
  lookForTeamRepo(find: (now: Settings) => string | null) {
    this.findTeamRepo = find;
    this.known = null;
  }

  /** Read many times for every step of an agent, so it is only worked out anew when something else is stored. */
  get(): Settings {
    this.rows ??= this.db.prepare("SELECT key, value_json FROM settings");
    const rows = this.rows.all() as { key: string; value_json: string }[];
    const stored = JSON.stringify(rows);
    if (this.known?.stored !== stored) this.known = { stored, at: 0, ...this.read(rows) };
    const { known } = this;
    // Looking for the folder asks the disk at many places. Nobody made it a moment ago.
    if (!known.said && Date.now() - known.at > LOOK_AGAIN_MS) {
      known.settings.teamRepo = this.findTeamRepo(known.settings);
      known.at = Date.now();
    }
    return structuredClone(known.settings);
  }
  private rows: StatementSync | null = null;
  private known: { stored: string; settings: Settings; said: boolean; /** When the team's rules were looked for. */ at: number } | null = null;

  private read(rows: readonly { key: string; value_json: string }[]): { settings: Settings; said: boolean } {
    const out: Settings = { ...this.defaults };
    let said = false;
    for (const { key, value_json } of rows) {
      if (!Object.hasOwn(CHECKS, key)) continue; // from another version
      said ||= key === "teamRepo";
      try {
        const value: unknown = JSON.parse(value_json);
        Object.assign(out, { [key]: FOLDERS.includes(key as Key) ? value : CHECKS[key as Key](value, false) });
      } catch (err) {
        console.error(`stored setting ${key} can't be used; taking the default`, err);
      }
    }
    return { settings: out, said };
  }

  view(): SettingsView {
    return { settings: this.get(), home: homedir() };
  }

  /** Only the named settings change, so two tabs don't undo each other. All or nothing. `make` = create a folder that isn't there. */
  update(patch: Partial<Settings>, make = false): SettingsSaved {
    const checked: [Key, unknown][] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(CHECKS, key)) throw bad("The page is from another version of the app. Reload it and try again.");
      checked.push([key as Key, CHECKS[key as Key](value, make)]);
    }
    const before = this.get();
    const after = { ...before, ...(Object.fromEntries(checked) as Partial<Settings>) };
    if (after.workingFolder !== null && (inside(after.copiesFolder, after.workingFolder) || inside(after.workingFolder, after.copiesFolder))) {
      throw bad("The agents' copies and your working folder must be separate: one can't be inside the other.");
    }
    if (checked.length > 0) {
      const at = new Date().toISOString();
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const put = this.db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at");
        for (const [key, value] of checked) put.run(key, JSON.stringify(value), at);
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
      this.changes.tell("settings");
    }
    return { ...this.view(), notes: this.notes(before, after) };
  }

  private notes(before: Settings, after: Settings): string[] {
    const notes: string[] = [];
    if (before.workingFolder !== null && after.workingFolder !== before.workingFolder) notes.push("New repos go to the new folder. The ones you already have stay where they are and keep working.");
    if (after.copiesFolder !== before.copiesFolder) notes.push("New branches go to the new folder. Copies that exist stay where they are.");
    if (after.agentsAtOnce < before.agentsAtOnce) {
      const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN ('starting', 'running', 'waiting')").get() as { n: number };
      if (n > after.agentsAtOnce) notes.push(`${n} agents are working now. They go on; new ones wait until fewer than ${after.agentsAtOnce} are left.`);
    }
    if (after.minutesPerChat < before.minutesPerChat) notes.push("A chat that is already over the new limit asks you before its next step.");
    return notes;
  }
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
