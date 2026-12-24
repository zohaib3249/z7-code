// The real Claude Code with made-up sign-ins against a stand-in of the service: whose sign-in does each request carry?
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import type { ProviderSession } from "../providers/types.ts";
import { SettingsStore } from "../settings/store.ts";
import { wordsOf } from "../test/fakeClaudeApi.ts";
import { ask, sessionOptions } from "../test/fakeClaude.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { realClaude } from "../test/realClaude.ts";
import { Accounts } from "./accounts.ts";
import { SignIns } from "./signIns.ts";

test("with the real Claude Code: every request goes out with the account of its chat, also after a switch in the middle", { timeout: 120_000 }, async (t) => {
  const claude = realClaude(t);
  const { db, store } = newStore();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-real-accounts-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const [home, usual, work, dataDir] = ["home", "own", "work", "data"].map((f) => join(dir, f)) as [string, string, string, string];
  for (const f of [home, usual, work, dataDir]) mkdirSync(f);
  const api = await claude.api((r) => (wordsOf(r.messages.at(-1)).includes("use a helper") && !wordsOf(r.messages).includes("HELPER-SAYS") && (r.tools ?? []).some((x) => x.name === "Agent") ? [{ tool: "Agent", input: { description: "Look", prompt: "Say hi", subagent_type: "general-purpose" } }] : [{ text: "HELPER-SAYS ok" }]));
  // CLAUDE_CONFIG_DIR: so that "this computer's own" is not the user's real one.
  const env = { PATH: process.env.PATH, HOME: home, USER: "tester", CLAUDE_CONFIG_DIR: usual, ANTHROPIC_BASE_URL: api.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const signIns = new SignIns({ env, keychain: false });
  const settings = new SettingsStore(db, new Changes(), dataDir);
  const accounts = new Accounts({ dataDir, keyFile: join(dataDir, "key"), settings, store, changes: new Changes(), env, signIns, status: async () => ({ signedIn: true, who: null }) });
  const token = (n: string) => JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${n}`, refreshToken: `sk-ant-ort01-${n}`, expiresAt: Date.now() + 8 * 3_600_000, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } });
  writeFileSync(join(usual, ".credentials.json"), token("main"));
  const [a, b] = [accounts.add("claude").id, accounts.add("claude").id];
  await signIns.write("claude", accounts.folder("claude", a), token("a"));
  await signIns.write("claude", accounts.folder("claude", b), token("b"));

  const made = (more: NodeJS.ProcessEnv = {}) => new ClaudeProvider({ env: { ...env, ...more }, accounts: { of: (id) => accounts.of(id), vars: (id) => accounts.vars("claude", id), ready: (id) => accounts.ready("claude", id), began: (thread, id) => accounts.began(thread, "claude", id) } });
  const provider = made();
  const [one, two] = [seedThread(store).id, seedThread(store).id];
  /** The sign-ins of the requests this message caused. */
  const say = async (s: ProviderSession, text: string) => {
    const from = api.signedAs.length;
    const events = await ask(s as Parameters<typeof ask>[0], text);
    assert.equal(events.at(-1)?.type, "turn.done");
    const seen = api.signedAs.slice(from);
    assert.ok(seen.length > 0, "it asked");
    return [...new Set(seen.map((x) => x.replace("Bearer sk-ant-oat01-", "")))];
  };
  const options = (threadId: string, nativeSessionId: string, resume: boolean) => sessionOptions({ threadId, nativeSessionId, resume, cwd: work, repoSettings: false, mode: "full-access" });
  const [talk1, talk2] = [crypto.randomUUID(), crypto.randomUUID()];

  const first = await claude.open(provider, options(one, talk1, false));
  assert.deepEqual(await say(first, "remember MANGO"), ["main"], "nothing picked: this computer's own");

  // Switched while its program still runs: that one keeps what it has, and is not used for the next message.
  const before = provider.sessionKey(options(one, talk1, true));
  await accounts.move(one, a, () => void store.setAccount(one, a));
  assert.notEqual(provider.sessionKey(options(one, talk1, true)), before);
  assert.deepEqual(await say(first, "still going"), ["main"]);
  await first.close();
  const second = await claude.open(provider, options(one, talk1, true));
  assert.deepEqual(await say(second, "use a helper"), ["a"], "with all its helpers");
  assert.ok(wordsOf(api.requests.at(-1)!.messages).includes("MANGO"), "and the conversation goes on");

  // Another chat at the same time, with the account all chats use.
  await accounts.use("claude", b);
  const other = await claude.open(provider, options(two, talk2, false));
  assert.deepEqual(await Promise.all([ask(second, "x"), ask(other, "y")]).then(() => [...new Set(api.signedAs.slice(-2))].sort()), ["Bearer sk-ant-oat01-a", "Bearer sk-ant-oat01-b"]);

  // A key in the app's own environment.
  const third = await claude.open(made({ ANTHROPIC_API_KEY: "sk-ant-of-somebody", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-other" }), options(two, talk2, true));
  assert.deepEqual(await say(third, "z"), ["b"]);
  assert.ok(!api.signedAs.includes("nobody"));
});
