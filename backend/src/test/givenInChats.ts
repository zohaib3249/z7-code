import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentDefinition } from "@anthropic-ai/claude-agent-sdk";
import type { ChatFrom, ChatMode, MethodName, MethodParams, MethodResult } from "../../../shared/protocol.ts";
import { PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { FakeJira, GOOD } from "./fakeJira.ts";
import { FAKE_CLAUDE } from "./fakeClaude.ts";
import { tempHome } from "./tempHome.ts";
import { TestClient } from "./wsHarness.ts";

// The whole backend as it really starts (`index.ts`), with everything connected and a made-up Claude that says what it was
// given. So a tool that is made but not wired, or a hint about one that is not there, shows here.

const WORLD = join(import.meta.dirname, "../../../dev/world/acme");
export const NOTES = join(import.meta.dirname, "fakeToolServer.mjs");

export interface GivenChat {
  /** The first message, with all the app put in front of it. */
  message: string;
  start: { systemPrompt?: string | string[]; agents?: Record<string, AgentDefinition>; hooks?: Record<string, unknown> };
  /** The command line. */
  words: string[];
  /** The app's own tools by server. */
  tools: Record<string, { name: string; about: string; always: boolean }[]>;
  /** The user's servers. */
  others: string[];
  /** By agent ("" = the main one) and tool: why not, "" = it may. */
  may: Record<string, Record<string, string>>;
}
export interface ChatKind {
  mode: ChatMode;
  agent: string | null;
  /** In its own copy, the user's folder, no repo, or begun by an automation. */
  where: "copy" | "own" | "none" | "alone";
}
export const kindName = ({ mode, agent, where }: ChatKind) => `${mode}, ${agent ?? "team"}, ${{ copy: "own copy", own: "the user's folder", none: "no repo", alone: "by an automation" }[where]}`;

export async function startApp(env: Record<string, string> = {}) {
  const home = tempHome();
  const dir = realpathSync(home.dir);
  const work = join(dir, "home/Work");
  mkdirSync(work, { recursive: true });
  for (const name of ["web-app", "api-server", "team-skills"]) {
    const at = join(work, name);
    cpSync(join(WORLD, name), at, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: at, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "First version");
    git("remote", "add", "origin", `https://github.com/acme/${name}.git`);
  }
  const jira = new FakeJira();
  const site = await jira.start();
  const computer = join(dir, "computer.json");
  writeFileSync(computer, "{}");
  const kept = Object.fromEntries(["PATH", "LANG", "TMPDIR", "USER", "LOGNAME", "SHELL"].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../index.ts")], {
    env: { ...kept, HOME: join(dir, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", Z7_HOME: join(dir, "data"), Z7_DOCKER_BIN: join(import.meta.dirname, "../servers/test/docker"), FAKE_DOCKER: join(dir, "docker.json"), Z7_PORT: "0", Z7_GIT_BASE: "http://127.0.0.1:9", Z7_SLACK_BASE: "http://127.0.0.1:9/", Z7_GOOGLE_BASE: "http://127.0.0.1:9", Z7_GH_PATH: "/nope/gh", Z7_CLAUDE_PATH: FAKE_CLAUDE, FAKE_CLAUDE_CONNECTS: "1", Z7_KEYCHAIN_PATH: join(import.meta.dirname, "fakeSecurity.mjs"), FAKE_KEYCHAIN: join(dir, "keychain.json"), Z7_COMPUTER_FILE: computer, Z7_KUBECTL_PATH: "/nope/kubectl", Z7_SSH_PATH: "/nope/ssh", Z7_LAN: "127.0.0.1", Z7_AWS_PATH: "/nope/aws", Z7_RELEASES_URL: "data:application/json,{}", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout.on("data", (d) => {
      log += d;
      const at = /127\.0\.0\.1:(\d+)/.exec(log);
      if (at) resolve(Number(at[1]));
    });
    child.on("exit", () => reject(new Error(`the app did not start:\n${log}`)));
  });
  // This app is only ours, so the test is its page.
  const page = await TestClient.open(`ws://127.0.0.1:${port}/ws?v=${PROTOCOL_VERSION}`, { origin: `http://127.0.0.1:${port}` });
  let n = 0;
  const call = async <M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> => {
    const id = String(++n);
    page.send({ t: "req", id, method, params });
    const said = await page.waitFor((m) => m.t === "res" && m.id === id, 60_000);
    if (said.t !== "res" || !said.ok) throw new Error(`${method}: ${JSON.stringify(said)}`);
    return said.result as MethodResult<M>;
  };
  await call("settings.update", { patch: { workingFolder: work, teamRepo: join(work, "team-skills"), notices: "off", setupDone: true } });
  await call("jira.connect", { site, ...GOOD });
  const project = await call("project.open", { path: join(work, "web-app") });
  await call("project.open", { path: join(work, "api-server") });
  const look = await call("plugins.look", { text: join(WORLD, "word-tools") });
  await call("plugins.add", { look: look.id, keys: look.items.map((i) => i.key) });
  for (const p of (await call("plugins.list", {})).plugins) await call("plugins.turn", { id: p.id, on: true });
  await call("tools.save", { id: null, fields: { name: "notes", about: "Notes of the team", repos: null, agents: null, kind: "program", command: process.execPath, args: [NOTES], url: "", values: [] } });

  const db = new DatabaseSync(join(dir, "data/z7.db"), { timeout: 10_000 });
  /** Waits until the newest answer of a chat is over: what was said and done in it. */
  const answer = async (threadId: string): Promise<{ status: string; items: { type: string; status: string; text: string | null; payload: Record<string, unknown> }[] }> => {
    for (let i = 0; i < 600; i += 1) {
      const run = db.prepare("SELECT id, status FROM runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string; status: string } | undefined;
      if (run && !["starting", "queued", "running"].includes(run.status)) return { status: run.status, items: (db.prepare("SELECT type, status, text, payload_json FROM items WHERE run_id = ? ORDER BY position").all(run.id) as { type: string; status: string; text: string | null; payload_json: string }[]).map(({ payload_json, ...i }) => ({ ...i, payload: JSON.parse(payload_json) as Record<string, unknown> })) };
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no answer in time: ${JSON.stringify(db.prepare("SELECT type, status, text FROM items WHERE thread_id = ? ORDER BY position").all(threadId))}\n${log}`);
  };
  /** Everything in a chat so far: after a yes on a card it goes on in an answer of its own. */
  const all = (threadId: string) => (db.prepare("SELECT type, status, text, payload_json FROM items WHERE thread_id = ? ORDER BY rowid").all(threadId) as { type: string; status: string; text: string | null; payload_json: string }[]).map(({ payload_json, ...i }) => ({ ...i, payload: JSON.parse(payload_json) as Record<string, unknown> }));
  const start = async ({ mode, agent, where, model }: ChatKind & { model?: string }, text: string, attachments: string[] = []): Promise<string> => {
    const from: ChatFrom = where === "own" ? { here: true } : { new: null };
    return (await call("chat.start", { commandId: crypto.randomUUID(), projectId: where === "none" ? WITHOUT_REPO : project.id, mode, agent, from, text, attachments, ...(model === undefined ? {} : { model }) })).threadId;
  };
  const say = (threadId: string, text: string, more: Pick<MethodParams<"thread.send">, "attachments" | "comments"> = {}) => call("thread.send", { commandId: crypto.randomUUID(), threadId, text, ...more });
  const given = async (kind: ChatKind): Promise<GivenChat> => {
    const threadId = await start(kind, "what were you given");
    let said = await answer(threadId);
    if (kind.where === "alone") {
      // As if an automation had begun it; what it is given is made anew for each message.
      db.prepare("UPDATE runs SET source = 'schedule' WHERE thread_id = ?").run(threadId);
      await say(threadId, "what were you given");
      said = await answer(threadId);
    }
    const text = said.items.findLast((i) => i.type === "assistant_message")?.text;
    if (!text?.startsWith("{")) throw new Error(`${kindName(kind)}: ${JSON.stringify(said)}\n${log}`);
    return JSON.parse(text) as GivenChat;
  };
  const close = async () => {
    page.close();
    db.close();
    child.kill("SIGTERM");
    await new Promise((r) => (child.exitCode === null ? child.once("exit", r) : r(null)));
    await jira.stop();
    home.cleanup();
  };
  return { dir, port, jira, call, start, say, answer, all, given, close, log: () => log };
}
