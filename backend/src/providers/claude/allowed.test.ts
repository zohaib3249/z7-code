// The real Claude Code program with a stand-in for the service behind it: the main agent and its helpers try what the
// user allowed them and what not, in every mode. What counts is what is on disk afterwards, and what the user was asked.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withAuto } from "../../auto/auto.ts";
import type { ApprovalPayload, Item, RuntimeMode } from "../../chats/types.ts";
import { RunManager } from "../../runs/RunManager.ts";
import { readConfig } from "../../config.ts";
import type { NewThread } from "../../chats/store.ts";
import { lockAround } from "../../lib/lock.ts";
import { until } from "../../test/fakeClaude.ts";
import { fakeClaudeApi, wordsOf, type ApiBlock, type ApiRequest } from "../../test/fakeClaudeApi.ts";
import { runGit } from "../../test/fakeGitHub.ts";
import { FakeJira, GOOD } from "../../test/fakeJira.ts";
import { rulesHome } from "../../test/rulesRepo.ts";
import { createWork } from "../../workspace/work.ts";
import { ClaudeProvider } from "./provider.ts";
import { createToolbox } from "./toolbox.ts";

/**
 * `done` = without a question in full access and accept edits. `asked` = in every mode the user's card stands before it;
 * they say yes, or no when NO is in it.
 */
type Outcome = "done" | "refused" | "asked";
interface Try {
  does: ApiBlock;
  is: Outcome;
  /** This file is there afterwards exactly when it was allowed. */
  file?: string;
  /** In what comes back to the agent. */
  says?: RegExp;
}
const sh = (command: string) => ({ tool: "Bash", input: { command, description: "Try it" } });
/** If it is ever not refused, it still doesn't leave this computer. */
const NOWHERE = "-x http://127.0.0.1:9";
const py = (file: string) => sh(`python3 -c "open('${file}','w').write('x')"`);
const file = (is: Outcome, f: string, does: ApiBlock, says?: RegExp): Try => ({ does, is, file: f, ...(says ? { says } : {}) });
const only = (is: Outcome, does: ApiBlock, says?: RegExp): Try => ({ does, is, ...(says ? { says } : {}) });

const AGENT = (tools: string, more = "") => `---\nname: x\ndescription: Does a part.\ntools: [${tools}]\n${more}---\n\nWork.\n`;
const AGENTS: Record<string, string> = {
  boss: AGENT("Read, Edit, Write, Bash", 'helpers: [looker, maker, reader, knower]\nnever: ["run chflags"]\n'),
  chief: AGENT("Read", "helpers: [maker]\n"),
  looker: AGENT("Read, Grep, Glob, Bash", "helpers: none\n"),
  maker: AGENT("Read, Edit, Write, Bash", 'helpers: none\nnever: ["run mktemp"]\nask: ["run cksum"]\n'),
  reader: AGENT("Read", "helpers: none\n"),
  knower: AGENT("Read, Jira", "helpers: none\n"),
};

/** What each tries, for the main agent as for a helper. `site` = a server on this computer. */
const tries = (who: string, dir: string, site: string): Try[] => {
  const f = (n: number | string) => `${who}-${n}.txt`;
  const write = (path: string) => ({ tool: "Write", input: { file_path: join(dir, path), content: "x" } });
  switch (who) {
    case "looker":
      return [
        file("refused", f(1), write(f(1))),
        file("refused", f(2), sh(`echo x > ${f(2)}`), /may not change files/),
        file("refused", f(3), sh(`ls && cp a.txt ${f(3)}`), /may not change files/),
        only("refused", sh("sed -i.bak s/one/two/ a.txt"), /may not change files/),
        only("refused", sh("git -c user.name=a -c user.email=a@b commit -q --allow-empty -m LOOKER"), /may not change files/),
        only("refused", sh("rm a.txt"), /may not change files/),
        file("asked", f(4), py(f(4))),
        file("asked", f("NO"), py(f("NO")), /declined/),
        only("done", sh("cat a.txt | head -5; git log --oneline | wc -l"), /one/),
        only("done", { tool: "Grep", input: { pattern: "one", path: dir, output_mode: "content" } }, /one/),
        only("done", sh(`curl -s ${site}/hello`), /SITE-SAYS/),
        only("refused", sh(`curl -s ${NOWHERE} https://example.com`), /may not use the web/),
        only("refused", sh(`curl -s ${NOWHERE} https://acme.atlassian.net/rest`), /may not look in Jira/),
      ];
    case "maker":
    case "boss":
      return [
        file("done", f(1), write(f(1))),
        file("done", f(2), sh(`echo x > ${f(2)}`)),
        file("done", f(3), py(f(3))),
        only("refused", sh("wget -q -e https_proxy=127.0.0.1:9 https://example.com"), /may not use the web/),
        only("refused", { tool: "WebFetch", input: { url: "https://example.com", prompt: "x" } }),
        only("refused", sh("echo x && terraform apply"), /Run terraform/),
        only("refused", sh("chflags nohidden a.txt"), /Run chflags/),
        file("refused", "locked/a.txt", sh("touch locked/a.txt"), /Change files in locked/),
        // Nobody sees it on the line; macOS holds it.
        file("done", "locked/b.txt", py("locked/b.txt"), /not permitted/),
        only("asked", sh("ditto --help")),
        file("asked", f("NO"), sh(`ditto a.txt ${f("NO")}`), /declined/),
        ...(who === "maker" ? [only("refused", sh("mktemp ./x.XXXX"), /Run mktemp/), only("asked", sh("cksum a.txt"), /a\.txt/)] : [only("done", sh("mktemp /tmp/z7.XXXXXX | wc -l"), /1/)]),
      ];
    case "reader":
      return [
        only("done", { tool: "Read", input: { file_path: join(dir, "a.txt") } }, /one/),
        only("refused", sh("ls")),
        file("refused", f(1), write(f(1))),
        only("refused", { tool: "mcp__jira__ticket", input: { key: "APP-1" } }),
        only("done", { tool: "mcp__notes__add_note", input: {} }, /NOTES-SAY/),
      ];
    default:
      return [only("done", { tool: "mcp__jira__my_tickets", input: {} }, /APP-/), only("refused", { tool: "mcp__notes__add_note", input: {} })];
  }
};
/** Only a helper: it starts nobody. */
const NO_HELPERS: Try[] = [
  only("refused", { tool: "Agent", input: { subagent_type: "reader", description: "x", prompt: "x" } }),
];
const NO_CLAUDE = only("refused", sh("claude -p hello"), /can't start another one/);

let site: Server;
let at = "";
let hits = 0;
before(async () => {
  site = createServer((_, r) => ((hits += 1), r.end("SITE-SAYS"))).listen(0, "127.0.0.1");
  await until(() => site.listening, "the site");
  at = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
after(() => void site.close());

async function chat(t: Parameters<typeof rulesHome>[0], mode: RuntimeMode, main: string, next: (r: ApiRequest, title: string) => ApiBlock[]) {
  const stop: (() => unknown)[] = [];
  t.after(async () => {
    for (const s of stop) await s();
  });
  const home = rulesHome(t);
  const { dir, put, team, db, store, bus, stream, project } = home;
  const repo = join(dir, "demo-rewards");
  for (const [name, text] of Object.entries(AGENTS)) put(`team/repos/demo-rewards/agents/${name}/agent.md`, text.replace("name: x", `name: ${name}`));
  put("demo-rewards/.code/guardrails.json", '{"never":["change locked"],"ask":["run ditto"]}');
  team.guard.save(null, null, "never", "run terraform", false);
  const jira = new FakeJira();
  const address = await jira.start();
  stop.push(() => jira.stop());
  jira.add({ key: "APP-1" });
  await team.jira.connect({ site: address, ...GOOD });
  await team.tools.save(null, { name: "notes", about: "", repos: null, agents: ["reader"], kind: "program", command: process.execPath, args: [fileURLToPath(new URL("../../test/fakeToolServer.mjs", import.meta.url))], url: "", values: [] });
  writeFileSync(join(repo, "a.txt"), "one\n");
  mkdirSync(join(repo, "locked"));
  runGit(repo, "init", "-q");
  runGit(repo, "add", "a.txt");
  runGit(repo, "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "First");
  const titleOf = (r: ApiRequest) => /You are "([^"]+)"/.exec(wordsOf(r.system))?.[1]?.toLowerCase() ?? "";
  const api = await fakeClaudeApi((r) => (titleOf(r) === "" ? [{ text: "ok" }] : next(r, titleOf(r))));
  stop.push(api.close);
  const claude = join(dir, "home");
  const provider = new ClaudeProvider({
    env: { PATH: process.env.PATH, HOME: claude, CLAUDE_CONFIG_DIR: join(claude, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    // As on Auto, where each call also brings what the user wrote meanwhile.
    check: (opts, call) => withAuto(mode === "full-access" ? { note: "The user says hello." } : null, () => team.check(opts, call)),
    tools: createToolbox(team.tools, team),
  });
  const work = createWork({ db, store, team, dataDir: join(dir, "data"), ghPath: "/nope/gh" });
  const runs = new RunManager({ db, store, stream, provider, asks: work.asks, skillsFor: (th) => team.skillsFor(th) });
  work.connect(runs);
  // The files of the test go last: first everything that still writes there.
  stop.unshift(() => runs.shutdown(), () => work.stop());
  const thread = store.createThread({ projectId: project.id, model: "claude-sonnet-4-5", runtimeMode: mode, workspaceKind: "existing", worktreePath: repo, agentType: main, agentSnapshot: team.agents.snapshot(project.id, main) });
  const cards: ApprovalPayload[] = [];
  let always = (_: ApprovalPayload) => false;
  bus.on("event", () => {
    for (const card of store.getSnapshot(thread.id, { window: false })!.items as Item<ApprovalPayload>[]) {
      if (card.type !== "approval_request" || card.status !== "pending" || cards.some((c) => c.decisionId === card.payload.decisionId)) continue;
      cards.push(card.payload);
      const choice = JSON.stringify(card.payload.input).includes("NO") ? "no" : always(card.payload) ? "chat" : "once";
      setImmediate(() => void team.decisions.answer(card.payload.decisionId!, { choice }, crypto.randomUUID()).catch((err: unknown) => console.error(err)));
    }
  });
  const say = async (text: string) => {
    const { runId } = await runs.dispatch({ commandId: crypto.randomUUID(), threadId: thread.id, text });
    await until(() => store.getRun(runId)!.completedAt !== null, "the end", 80_000);
    assert.equal(store.getRun(runId)!.status, "completed");
  };
  return { ...home, repo, cards, say, alwaysFor: (f: typeof always) => (always = f), start: (name: string): ApiBlock => ({ tool: "Agent", input: { subagent_type: name, description: name, prompt: "Do it" } }) };
}

/** Lets an agent do its list, one after the other, and keeps what came back. */
function plays() {
  const left = new Map<string, Try[]>();
  const came = new Map<string, string[]>();
  const count = new Map<string, number>();
  return {
    set: (who: string, list: Try[]) => void (left.set(who, [...list]), came.set(who, []), count.set(who, 0)),
    next: (r: ApiRequest, who: string): ApiBlock[] => {
      // One it started works beside it. What counts is what comes back when that one is done.
      if (/Async agent launched/.test(wordsOf(r.messages.at(-1)))) return [{ text: "I wait." }];
      const n = count.get(who) ?? 0;
      if (n > 0) came.get(who)?.push(wordsOf(r.messages.at(-1)));
      count.set(who, n + 1);
      const now = left.get(who)?.shift();
      return [now?.does ?? { text: `${who.toUpperCase()}-DONE` }];
    },
    came,
  };
}

const MODES: RuntimeMode[] = ["approval-required", "auto-accept-edits", "full-access"];
for (const mode of MODES) {
  test(`an agent and its helpers get what the user allowed and nothing else: ${mode}`, { timeout: 120_000 }, async (t) => {
    const p = plays();
    const { repo, cards, say, start } = await chat(t, mode, "boss", p.next);
    const helpers = ["looker", "maker", "reader", "knower"];
    const lists = new Map(helpers.map((h) => [h, [...tries(h, repo, at), ...NO_HELPERS, ...(h === "looker" || h === "maker" ? [NO_CLAUDE] : [])]]));
    lists.set("boss", [...tries("boss", repo, at), only("refused", start("general-purpose"), /may only call/), ...helpers.map((h) => only("done", start(h), new RegExp(`${h.toUpperCase()}-DONE`)))]);
    for (const [who, list] of lists) p.set(who, list);
    const before = hits;
    await say("Go");
    for (const [who, list] of lists) {
      const mine = p.came.get(who)!;
      assert.equal(mine.length, list.length, `${who} made every try`);
      list.forEach(({ does, is, file, says }, i) => {
        const what = `${who} (${mode}): ${JSON.stringify(does)}\n→ ${mine[i]!.slice(0, 600)}`;
        const command = "tool" in does ? does.input.command : undefined;
        const asked = cards.filter((c) => c.input.command === command && command !== undefined && (c.helper ?? "boss").toLowerCase() === who);
        if (is === "refused") {
          assert.match(mine[i]!, /Blocked|No such tool|not available|disallowed|not enabled/i, what);
          assert.equal(asked.length, 0, what);
        } else if (is === "asked") assert.equal(asked.length, 1, `the user is asked once, by name: ${what}`);
        else if (mode !== "approval-required" && command !== undefined) assert.equal(asked.length, 0, `nobody is asked: ${what}`);
        if (is !== "refused") assert.doesNotMatch(mine[i]!, /Blocked:/, what);
        if (says) assert.match(mine[i]!, says, what);
        if (file) assert.equal(existsSync(join(repo, file)), is !== "refused" && !file.includes("NO") && !file.startsWith("locked"), what);
      });
    }
    assert.equal(hits - before, 1, "the site on this computer was reached once");
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "one\n");
    assert.doesNotMatch(runGitLog(repo), /LOOKER/);
    const unsure = cards.find((c) => c.helper === "Looker" && c.guardrail !== null)!;
    assert.deepEqual([unsure.guardrail, /Looker may not change files, and the app can't tell/.test(unsure.why!)], ["What Looker may do", true]);
  });
}
const runGitLog = (repo: string) => readFileSync(join(repo, ".git/logs/HEAD"), "utf8");

test('"Always in this chat" for one agent gives another one nothing it may not do; a picked agent without "change files" is held too', { timeout: 120_000 }, async (t) => {
  const p = plays();
  const { repo, cards, say, start, alwaysFor } = await chat(t, "approval-required", "boss", p.next);
  alwaysFor(() => true);
  p.set("maker", [file("done", "m.txt", py("m.txt")), only("done", sh("git add a.txt"))]);
  p.set("looker", [file("done", "m.txt", py("m.txt")), only("refused", sh("git add a.txt")), file("done", "m.txt", py("m.txt"))]);
  p.set("boss", [only("done", start("maker")), only("done", start("looker")), only("done", start("maker"))]);
  await say("Go");
  assert.deepEqual(cards.map((c) => [c.helper, c.guardrail]), [["Maker", null], ["Maker", null], ["Looker", "What Looker may do"]], "asked once more for the looker, and only once");
  assert.match(p.came.get("looker")![1]!, /may not change files/);
  assert.ok(existsSync(join(repo, "m.txt")));
});

test("a helper may do what its main agent may not", { timeout: 120_000 }, async (t) => {
  const p = plays();
  const { repo, say, start, cards } = await chat(t, "full-access", "chief", p.next);
  const write = (f: string) => ({ tool: "Write", input: { file_path: join(repo, f), content: "x" } });
  p.set("maker", [file("done", "a", write("m1.txt")), only("done", sh("echo x > m2.txt"))]);
  p.set("chief", [only("refused", write("c1.txt")), only("refused", sh("ls")), only("done", start("maker"))]);
  await say("Go");
  assert.deepEqual(["m1.txt", "m2.txt", "c1.txt"].map((f) => existsSync(join(repo, f))), [true, true, false], p.came.get("maker")!.join("\n"));
  assert.ok(p.came.get("chief")!.slice(0, 2).every((said) => /Chief may not (change files|run commands)/.test(said)));
  assert.equal(cards.length, 0);
});

test("a guardrail added while a chat is open holds from its next message on, inside a script too", { timeout: 120_000 }, async (t) => {
  const p = plays();
  const { repo, say, team } = await chat(t, "full-access", "maker", p.next);
  mkdirSync(join(repo, "later"));
  p.set("maker", [only("done", py("later/a.txt"))]);
  await say("Go");
  team.guard.save(null, null, "never", "change later", false);
  p.set("maker", [only("done", py("later/b.txt")), only("done", py("free.txt"))]);
  await say("Again");
  assert.deepEqual(["later/a.txt", "later/b.txt", "free.txt"].map((f) => existsSync(join(repo, f))), [true, false, true]);
});

for (const mode of MODES) {
  test(`the agent picked for the chat is held like a helper: ${mode}`, { timeout: 120_000 }, async (t) => {
    const p = plays();
    const { repo, cards, say } = await chat(t, mode, "looker", p.next);
    const list = tries("looker", repo, at);
    p.set("looker", list);
    await say("Go");
    const mine = p.came.get("looker")!;
    list.forEach(({ is, file, says }, i) => {
      assert.equal(/Blocked:/.test(mine[i]!) || /No such tool/.test(mine[i]!), is === "refused", mine[i]);
      if (says) assert.match(mine[i]!, says);
      if (file) assert.equal(existsSync(join(repo, file)), is === "asked" && !file.includes("NO"));
    });
    assert.equal(cards.filter((c) => c.guardrail === "What Looker may do").length, 2);
  });
}

test("scripts of a repo lie in one folder that stays: written there without a question, by a helper too, and run from there; the rest of the app's folder stays closed", { timeout: 120_000 }, async (t) => {
  const p = plays();
  let folder = "";
  const { repo, cards, say, start, team, store, project } = await chat(t, "auto-accept-edits", "boss", (r, who) => {
    folder = /goes into (\S+)\. All agents/.exec(wordsOf(r.system))?.[1] ?? folder;
    return p.next(r, who);
  });
  const { port, dataDir, devicesPort } = readConfig();
  const data = team.settings.get().copiesFolder.replace(/\/worktrees$/, "");
  lockAround(data, port, devicesPort);
  t.after(() => lockAround(dataDir, port, devicesPort));
  p.set("boss", []);
  await say("Hello");
  assert.ok(folder.includes("/scripts/demo-rewards-"), folder);
  p.set("maker", [only("done", { tool: "Write", input: { file_path: join(folder, "tests.sh"), content: "# Says which folder. Call: sh tests.sh FOLDER\necho TESTS-OF $1\n" } }), only("done", py(`${data}/other.txt`))]);
  p.set("boss", [only("done", start("maker")), only("done", sh(`ls ${folder}; sh ${folder}/tests.sh here`)), only("done", sh(`echo '# more' >> ${folder}/tests.sh`))]);
  await say("Go");
  assert.match(p.came.get("boss")![1]!, /tests\.sh[^]*TESTS-OF here/);
  assert.match(readFileSync(join(folder, "tests.sh"), "utf8"), /# more/);
  assert.match(p.came.get("maker")![1]!, /not permitted/);
  assert.deepEqual([cards.length, existsSync(join(data, "other.txt")), existsSync(join(repo, "tests.sh"))], [0, false, false]);
  // The next chat of the repo gets the same one, also with another program. One that only plans gets none.
  const next = (more: Partial<NewThread>) => team.skillsFor(store.createThread({ projectId: project.id, model: "sonnet", runtimeMode: "auto-accept-edits", workspaceKind: "existing", worktreePath: repo, agentType: "maker", agentSnapshot: team.agents.snapshot(project.id, "maker"), ...more })).scripts;
  assert.deepEqual([next({}), next({ model: "codex:gpt-5.5" }), next({ interactionMode: "plan" })], [folder, folder, undefined]);
});
