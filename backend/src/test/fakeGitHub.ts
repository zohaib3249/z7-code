import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import type { AskClaude } from "../jobs/jobs.ts";
import { Decisions } from "../inbox/decisions.ts";
import { createTeam } from "../team.ts";
import { createWork, type WorkDeps } from "../workspace/work.ts";
import { newStore } from "./fixtures.ts";
import { tempHome } from "./tempHome.ts";

export interface FakeWorld {
  slow?: number;
  protocol?: "ssh" | "https";
  /** See fakePulls.mjs. */
  pulls?: Record<string, unknown>[];
  /** See fakePulls.mjs. */
  talks?: Record<string, unknown>[];
  refuse?: { call: string; say: string; body?: unknown }[];
  cut?: boolean;
  permission?: string;
  login?: { name: string; after?: number; fail?: string; repos?: FakeRepo[] };
  accounts: { host?: string; login: string; active?: boolean; state?: string; error?: string; fail?: string; repos?: FakeRepo[] }[];
}
export interface FakeRepo {
  owner: string;
  name: string;
  private?: boolean;
  archived?: boolean;
  fork?: boolean;
  push?: boolean;
  pushedAt?: string;
}

export const FAKE_GH = fileURLToPath(new URL("./fakeGh.mjs", import.meta.url));

/** Run git as a made-up person, without the settings of whoever runs the tests. */
export const runGit = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" } });

/** Everything a page about repos needs, with GitHub played by a folder of bare repos and a made-up `gh`. */
export function fakeGitHub(t: TestContext, first: FakeWorld = { accounts: [{ login: "me" }] }, ask?: AskClaude) {
  const home = tempHome();
  const dir = realpathSync(home.dir);
  const file = join(dir, "gh.json");
  const world = (w: FakeWorld) => writeFileSync(file, JSON.stringify(w));
  world(first);
  const now = () => JSON.parse(readFileSync(file, "utf8")) as FakeWorld;
  const { db, store, ...rest } = newStore();
  const team = createTeam({ db, store, dataDir: join(dir, "data"), ...(ask ? { ask } : {}) });
  // As after a restart: nobody answers the inbox yet.
  const newWork = (more: Partial<WorkDeps> = {}) => createWork({ db, store, team: { ...team, decisions: new Decisions(db, team.changes) }, dataDir: join(dir, "data"), ghPath: FAKE_GH, claudePath: fileURLToPath(new URL("./fakeClaudeCli.mjs", import.meta.url)), gitBase: (host) => `file://${join(dir, "hub", host)}`, env: { ...process.env, FAKE_GH: file, /* Never the real sessions. */ CLAUDE_CONFIG_DIR: join(dir, "claude") }, ...more });
  const work = newWork();
  t.after(async () => {
    await work.stop();
    home.cleanup();
  });
  /** A repo on GitHub with the given files in one commit on `branch`; no files = an empty repo. */
  const onHub = (owner: string, name: string, files: Record<string, string> | null = { "README.md": "hi\n" }, branch = "main") => {
    const bare = join(dir, "hub/github.com", owner, `${name}.git`);
    mkdirSync(bare, { recursive: true });
    runGit(bare, "init", "-q", "--bare", "-b", branch);
    runGit(bare, "config", "uploadpack.allowFilter", "true");
    // As GitHub: also commits no branch has any more.
    runGit(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
    if (files) pushTo(bare, branch, files, "First commit");
    return bare;
  };
  let n = 0;
  /** Someone else pushes to a branch. */
  const pushTo = (bare: string, branch: string, files: Record<string, string>, message = "Change") => {
    const at = join(dir, `other-${++n}`);
    runGit(dir, "clone", "-q", bare, at);
    try {
      runGit(at, "checkout", "-q", branch);
    } catch {
      runGit(at, "checkout", "-q", "-B", branch);
    }
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(at, path, ".."), { recursive: true });
      writeFileSync(join(at, path), text);
    }
    runGit(at, "add", "-A");
    runGit(at, "commit", "-q", "-m", message);
    runGit(at, "push", "-q", "origin", branch);
  };
  /** A clone in the working folder, as if made from GitHub. */
  const clone = (bare: string, name: string) => {
    const at = join(working, name);
    runGit(dir, "clone", "-q", bare, at);
    runGit(at, "remote", "set-url", "origin", `https://github.com/${bare.split("/").at(-2)}/${bare.split("/").at(-1)}`);
    return { path: at, project: store.createProject({ title: name, rootPath: at }) };
  };
  const working = join(dir, "work");
  mkdirSync(working);
  const calls = () => {
    try {
      return readFileSync(`${file}.log`, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; token: string | null });
    } catch {
      return []; // not called yet
    }
  };
  return { dir, db, store, ...rest, team, work, newWork, world, now, onHub, pushTo, clone, working, calls };
}
