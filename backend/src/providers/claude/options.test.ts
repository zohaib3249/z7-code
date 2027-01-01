import { test } from "node:test";
import assert from "node:assert/strict";
import { USER_MAY_WRITE } from "../../runs/userWrites.ts";
import type { SessionHelper, SessionOptions, SessionSkills, ToolCall, ToolVerdict } from "../types.ts";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { compileModel } from "./models.ts";
import { buildQueryOptions, sessionKey, type QueryDeps } from "./options.ts";

const base: SessionOptions = {
  threadId: "t1",
  nativeSessionId: "11111111-1111-4111-8111-111111111111",
  resume: false,
  cwd: "/repo",
  title: "Fix login",
  model: { model: "haiku", effort: null },
  mode: "approval-required",
  interactionMode: "default",
  repoSettings: true,
};
const canUseTool: CanUseTool = async () => null;
const deps: QueryDeps = { env: { HOME: "/h" }, managedMcp: false, canUseTool, spawn: () => { throw new Error("not used"); } };

test("options per mode: permission mode, bypass flag only for full access, canUseTool always there", () => {
  const table = [
    ["approval-required", "default", "default", undefined],
    ["auto-accept-edits", "default", "acceptEdits", undefined],
    ["full-access", "default", "bypassPermissions", true],
    ["full-access", "plan", "default", undefined],
  ] as const;
  for (const [mode, interactionMode, permissionMode, bypass] of table) {
    const o = buildQueryOptions({ ...base, mode, interactionMode }, deps);
    assert.equal(o.permissionMode, permissionMode);
    assert.equal(o.allowDangerouslySkipPermissions, bypass);
    assert.equal(o.canUseTool, canUseTool);
    assert.equal(o.allowedTools, undefined, "nothing is pre-approved");
  }
});

test("tools that would act outside the chat are off in every mode", () => {
  for (const mode of ["approval-required", "auto-accept-edits", "full-access"] as const) {
    const off = buildQueryOptions({ ...base, mode }, deps).disallowedTools ?? [];
    for (const tool of ["ScheduleWakeup", "EnterWorktree", "RemoteTrigger", "PushNotification", "PublishPlugin"]) assert.ok(off.includes(tool), `${tool} in ${mode}`);
  }
});

test("isolation: only the repo's own settings load, no MCP from files; strict flag dropped when a managed MCP file exists", () => {
  const o = buildQueryOptions(base, deps);
  assert.deepEqual(o.settingSources, ["project"]);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.mcpServers, undefined);
  assert.equal("strictMcpConfig" in buildQueryOptions(base, { ...deps, managedMcp: true }), false);
});

test("behind the lock: Claude is told what is closed, and Claude Code's own sandbox is off", () => {
  const o = buildQueryOptions(base, { ...deps, locked: true });
  assert.match(JSON.stringify(o.systemPrompt), /closed off from Z7 Code/);
  assert.deepEqual(typeof o.settings === "object" && o.settings.sandbox, { enabled: false });
});

test("new chat uses sessionId, an opened one uses resume, never both", () => {
  const fresh = buildQueryOptions(base, deps);
  assert.equal(fresh.sessionId, base.nativeSessionId);
  assert.equal(fresh.resume, undefined);
  const again = buildQueryOptions({ ...base, resume: true }, { ...deps, resumeAt: "m1" });
  assert.equal(again.resume, base.nativeSessionId);
  assert.equal(again.resumeSessionAt, "m1");
  assert.equal(again.sessionId, undefined);
});

test("streaming, the app's own prompt and Claude Code's tools, folder, name and env", () => {
  const o = buildQueryOptions(base, deps);
  assert.equal(o.includePartialMessages, true);
  assert.deepEqual(o.tools, { type: "preset", preset: "claude_code" });
  const said = o.systemPrompt as { type: string; prompt: string; snapshot: boolean };
  assert.deepEqual([said.type, said.snapshot], ["custom", false], "what the user changes later counts in open chats too");
  assert.ok(/# In Z7 Code\nYou work in Z7 Code/.test(said.prompt) && said.prompt.endsWith(USER_MAY_WRITE));
  assert.ok(o.disallowedTools!.includes("Agent(web-fetch)"), "or there is no tool to open a page");
  assert.equal(o.cwd, "/repo");
  assert.equal(o.title, "Fix login");
  assert.equal(o.env, deps.env);
  assert.equal(o.pathToClaudeCodeExecutable, undefined, "the bundled Claude Code is used");
});

test("effort: passed when the model takes it, left out otherwise", () => {
  assert.deepEqual(compileModel({ model: "sonnet", effort: "high" }), { model: "sonnet", effort: "high" });
  assert.deepEqual(compileModel({ model: "sonnet", effort: null }), { model: "sonnet" });
  assert.deepEqual(compileModel({ model: "sonnet", effort: "default" }), { model: "sonnet" });
  assert.deepEqual(compileModel({ model: "claude-haiku-4-5-20251001", effort: "high" }), { model: "claude-haiku-4-5-20251001" });
  assert.deepEqual(compileModel({ model: "claude-opus-4-6", effort: "xhigh" }), { model: "claude-opus-4-6" });
  assert.deepEqual(compileModel({ model: "claude-next-9", effort: "max" }), { model: "claude-next-9", effort: "max" }, "a model we don't know keeps its effort");
});

test("session key changes with what the process was started with, not with ids or the name", () => {
  const key = sessionKey(base);
  assert.equal(sessionKey({ ...base, nativeSessionId: "x", resume: true, title: "Other" }), key);
  for (const change of [{ cwd: "/b" }, { mode: "full-access" }, { repoSettings: false }, { interactionMode: "plan" }, { model: { model: "opus", effort: null } }, { model: { model: "haiku", effort: "low" } }] as Partial<SessionOptions>[]) {
    assert.notEqual(sessionKey({ ...base, ...change }), key, JSON.stringify(change));
  }
});

test("the checks before every tool call are there in every mode, and a broken check refuses", () => {
  for (const mode of ["approval-required", "auto-accept-edits", "full-access"] as const) {
    const o = buildQueryOptions({ ...base, mode }, deps);
    const [check] = o.hooks?.PreToolUse ?? [];
    assert.equal(check?.hooks.length, 1, mode);
    assert.equal(check?.matcher, undefined, "all tools");
    assert.equal(check?.onFailure, "block");
    assert.ok(typeof o.settings === "object" && o.settings.permissions?.deny?.includes("Read(//**/.env)"));
  }
});

test("what the user opened: files with passwords, or everything", async () => {
  const skills = (free?: "secrets" | "all") => ({ agent: null, instructions: "", plugin: null, readFolders: [], ownSettings: false, tools: [], jira: false, ...(free ? { free } : {}) }) satisfies SessionSkills;
  const of = (free?: "secrets" | "all", more: Partial<SessionOptions> = {}) => buildQueryOptions({ ...base, ...more, skills: skills(free) }, { ...deps, locked: true });
  const rules = (o: ReturnType<typeof of>) => (typeof o.settings === "object" ? o.settings.permissions!.deny!.length : 0);
  assert.ok(rules(of()) > 10);
  assert.equal(rules(of("secrets")), 0);
  assert.equal(of("secrets").permissionMode, "default");
  assert.equal(of("all").permissionMode, "bypassPermissions");
  assert.equal(of("all", { interactionMode: "plan" }).permissionMode, "default", "a chat that only looks goes on doing so");
  assert.match(JSON.stringify(of("all").systemPrompt), /do everything/);
  assert.doesNotMatch(JSON.stringify(of("all").systemPrompt), /are closed off/);
  assert.notEqual(sessionKey({ ...base, skills: skills("all") }), sessionKey({ ...base, skills: skills() }), "it counts from the next message");
  const result = async (o: ReturnType<typeof of>) => {
    const said = await o.hooks!.PostToolUse!.at(-1)!.hooks[0]!({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: { file: { content: "url: https://ann:harbor7@shop.example" } }, tool_use_id: "x", session_id: "s", transcript_path: "", cwd: "/repo" }, "x", { signal: new AbortController().signal });
    return JSON.stringify(said);
  };
  assert.match(await result(of()), /ann:\(hidden\)@shop/);
  assert.equal(await result(of("secrets")), "{}");
});

test("without the user's yes, nothing from the repo's settings loads", () => {
  const o = buildQueryOptions({ ...base, repoSettings: false }, deps);
  assert.deepEqual(o.settingSources, []);
});

test("helpers work beside the main agent, commands don't; only the main agent ends another", async () => {
  const o = buildQueryOptions(base, { ...deps, check: () => ({ decision: "allow" }) });
  for (const name of ["Monitor", "TaskOutput"]) assert.ok(o.disallowedTools!.includes(name), name);
  const hook = o.hooks!.PreToolUse![0]!.hooks[0]!;
  const ask = async (tool_name: string, tool_input: unknown, extra = {}) => ((await hook({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "/r", ...extra } as Parameters<typeof hook>[0], "t", { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string; updatedInput?: unknown } }).hookSpecificOutput;
  const helper = { agent_id: "a1", agent_type: "coder" };
  assert.deepEqual((await ask("Agent", { prompt: "x", run_in_background: false }))!.updatedInput, { prompt: "x", run_in_background: true });
  assert.equal(await ask("Agent", { prompt: "x", run_in_background: false }, helper), undefined, "one below another is waited for");
  assert.equal(await ask("Bash", { command: "npm test", run_in_background: true }), undefined, "goes on beside the work");
  assert.equal((await ask("Bash", { command: "npm test", run_in_background: true }, helper))!.permissionDecision, "deny");
  assert.equal((await ask("TaskStop", { task_id: "a2" }, helper))!.permissionDecision, "deny");
  assert.equal(await ask("TaskStop", { task_id: "a2" }), undefined);
});

test("the check before a tool: refused with the reason, asked, a note, or nothing said", async () => {
  const skills: SessionSkills = { agent: null, instructions: "", plugin: null, readFolders: [], ownSettings: false, tools: [], jira: false };
  const answers: ToolVerdict[] = [{ decision: "allow" }, { decision: "block", reason: "No." }, { decision: "ask", reason: "Database" }, { decision: "allow", note: "UI rules" }];
  const seen: ToolCall[] = [];
  const o = buildQueryOptions({ ...base, skills }, { ...deps, check: (_, call) => (seen.push(call), answers.shift()!) });
  const hook = o.hooks!.PreToolUse![0]!.hooks[0]!;
  const ask = (tool_name: string, tool_input: unknown, extra = {}) => hook({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "/r", ...extra } as Parameters<typeof hook>[0], "t", { signal: new AbortController().signal });
  assert.deepEqual(await ask("Bash", { command: "ls" }), {});
  assert.deepEqual(await ask("TodoWrite", null, { agent_id: "a1", agent_type: "tester" }), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "No." } });
  assert.deepEqual(await ask("Bash", {}), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "Database" } });
  assert.deepEqual(await ask("Read", {}), { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "UI rules" } });
  // What the user wrote to an agent never answers a question about what it may do, and is never dropped.
  answers.push({ decision: "ask", reason: "Database", note: "Yes, do it" }, { decision: "allow", note: "Shorter" });
  assert.deepEqual(await ask("Bash", {}), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "Database", additionalContext: "Yes, do it" } });
  assert.deepEqual(await ask("mcp__Artifacts__create", {}), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", additionalContext: "Shorter" } });
  assert.deepEqual(seen.slice(0, 2), [{ tool: "Bash", input: { command: "ls" }, cwd: "/r", helper: null, callId: "t" }, { tool: "TodoWrite", input: {}, cwd: "/r", helper: "tester", callId: "t", helperId: "a1" }]);
});

test("when a helper is back the main agent is told what the user wrote to it, as text only", async () => {
  const hook = buildQueryOptions(base, { ...deps, helperBack: (_, id) => (id === "h" ? "They said yes" : null) }).hooks!.PostToolUse![0]!;
  assert.equal(hook.matcher, "Agent|Task|SendMessage");
  const back = (tool_use_id: string) => hook.hooks[0]!({ hook_event_name: "PostToolUse", tool_name: "Agent", tool_input: {}, tool_response: "", tool_use_id, session_id: "s", transcript_path: "", cwd: "/r" } as Parameters<(typeof hook.hooks)[0]>[0], tool_use_id, { signal: new AbortController().signal });
  assert.deepEqual([await back("h"), await back("x")], [{ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "They said yes" } }, {}]);
});

test("without another check the built-in guardrails hold", async () => {
  const hook = buildQueryOptions(base, deps).hooks!.PreToolUse![0]!.hooks[0]!;
  const out = await hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat .env" }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "/r" } as Parameters<typeof hook>[0], "t", { signal: new AbortController().signal });
  assert.match(JSON.stringify(out), /"deny".*passwords or keys/);
});

test("an agent gets only its own tools and helpers; helpers can't call anyone", () => {
  const helper = { name: "tester", title: "Tester", description: "Runs tests", prompt: "Test.", model: "haiku", uses: ["read", "commands", "jira"], tools: ["notes"], never: [], ask: [], skills: ["count-totals"] } satisfies SessionHelper;
  const skills: SessionSkills = { agent: { name: "reports", title: "Reports", uses: ["read"], tools: [], never: [], ask: [], helpers: [helper] }, instructions: "Round down.", plugin: null, readFolders: ["/h/.z7-code/copies/x"], ownSettings: false, tools: [], jira: true };
  const o = buildQueryOptions({ ...base, skills }, deps);
  const tools = o.tools as string[];
  assert.ok(tools.includes("Read") && tools.includes("Agent") && tools.includes("Bash") && !tools.includes("Edit") && !tools.includes("WebFetch"), "with what its helper may; the check at each call keeps it from the agent itself");
  assert.deepEqual(Object.keys(o.agents!), ["tester"]);
  const { tools: its, disallowedTools, model } = o.agents!.tester!;
  assert.ok(its!.includes("Bash") && !its!.includes("Edit") && !its!.includes("Agent"));
  assert.ok(["mcp__jira", "mcp__jira__*", "mcp__notes", "mcp__notes__*"].every((t) => its!.includes(t)), "and the tools it was given");
  assert.ok(disallowedTools!.includes("Agent") && disallowedTools!.includes("Task"));
  assert.equal(model, "haiku");
  assert.equal(o.agents!.tester!.skills, undefined, "named in its words and opened when needed, not all in view");
  assert.ok(its!.includes("mcp__user"), "it can ask the user");
  assert.equal(o.plugins, undefined);
  assert.match(JSON.stringify(o.systemPrompt), /Round down/);
  assert.deepEqual((o.settings as { permissions: { allow: string[] } }).permissions.allow, ["Read(//h/.z7-code/copies/x/**)"]);
  const withSkills = buildQueryOptions({ ...base, skills: { ...skills, plugin: "/h/skills/1" } }, deps);
  assert.deepEqual(withSkills.plugins, [{ type: "local", path: "/h/skills/1", skipMcpDiscovery: true }]);
  assert.ok((withSkills.settings as { permissions: { allow: string[] } }).permissions.allow.includes("Read(//h/skills/1/**)"));
  assert.equal((withSkills.settings as { disableBundledSkills?: boolean }).disableBundledSkills, true);
  const alone = buildQueryOptions({ ...base, skills: { ...skills, agent: { ...skills.agent!, helpers: [] } } }, deps);
  assert.equal(alone.agents, undefined);
  assert.equal((alone.tools as string[]).includes("Agent"), false);
  assert.equal(o.maxBudgetUsd, undefined, "a chat has no limit on money");
  assert.notEqual(sessionKey({ ...base, skills }), sessionKey({ ...base, skills: { ...skills, instructions: "Round up." } }), "a changed rule needs a new process");
  assert.ok(o.agents!.tester!.prompt.endsWith(USER_MAY_WRITE), "it knows the user's words when they come");
});

test("the user's own Claude settings load only when turned on", () => {
  const skills: SessionSkills = { agent: null, instructions: "", plugin: null, readFolders: [], ownSettings: true, tools: [], jira: false };
  const o = buildQueryOptions({ ...base, skills }, deps);
  assert.deepEqual(o.settingSources, ["user", "project"]);
  assert.equal(o.strictMcpConfig, undefined);
  assert.equal((o.settings as { disableBundledSkills?: boolean }).disableBundledSkills, undefined, "with the skills that come with them");
  assert.equal(o.hooks?.PreToolUse?.length, 1, "the guardrails stay");
});

test("a helper that commits can leave a note, and Claude's own helpers are not listed", () => {
  const helper = (name: string, uses: SessionHelper["uses"], more: Partial<SessionHelper> = {}): SessionHelper => ({ name, title: name, description: "", prompt: "", model: null, uses, tools: [], never: [], ask: [], skills: [], ...more });
  const helpers = [helper("coder", ["read", "change", "commands"]), helper("reviewer", ["read"]), helper("guide", ["read"], { repo: "other" }), helper("Plan", ["read"])];
  const skills: SessionSkills = { agent: { name: "lead", title: "Lead", uses: ["read"], tools: [], never: [], ask: [], helpers }, instructions: "", plugin: null, readFolders: [], ownSettings: false, tools: [], jira: false, notes: true };
  const o = buildQueryOptions({ ...base, repoSettings: false, skills }, deps);
  assert.deepEqual(helpers.map((h) => o.agents![h.name]!.tools!.includes("mcp__Notes")), [true, false, false, false], "it was told to and could not");
  assert.ok(o.disallowedTools!.includes("Agent(Explore)") && !o.disallowedTools!.includes("Agent(Plan)"), "one of the user with that name stays");
});
