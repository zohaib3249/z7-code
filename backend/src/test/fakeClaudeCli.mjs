// Stand-in for the Claude Code executable: speaks its JSON-lines protocol so tests run the real Agent SDK,
// our spawn code and our session code without a network call. Behaviour is picked by the prompt text
// (see `answer`) or, for start-up, by FAKE_CLAUDE_BOOT.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { autoWork, isAuto, Stopped } from "./fakeAuto.mjs";
import { csvPlan, SMALL_PLAN } from "./fakePlans.ts";
import { fakeAnswer, fakeFix } from "./fakeAnswers.mjs";
import { callTool, reaches } from "./fakeMcp.mjs";

/** An account of its own (CLAUDE_CONFIG_DIR): signed in once `auth login` ran there. Its sign-in lies in the stand-in Keychain, as the real one's. */
const accountFolder = /-accounts\/claude\//.test(process.env.CLAUDE_CONFIG_DIR ?? "") ? process.env.CLAUDE_CONFIG_DIR : undefined;
if (process.argv[2] === "auth" && accountFolder) {
  const noted = `${accountFolder}/.claude.json`;
  const note = existsSync(noted) ? JSON.parse(readFileSync(noted, "utf8")) : {};
  const [entry, keychain] = [`Claude Code-credentials-${createHash("sha256").update(accountFolder).digest("hex").slice(0, 8)}/${process.env.USER}`, process.env.FAKE_KEYCHAIN];
  const all = keychain && existsSync(keychain) ? JSON.parse(readFileSync(keychain, "utf8")) : {};
  if (process.argv[3] === "login") {
    const emailAddress = `account-${accountFolder.split("/").at(-1).slice(0, 4)}@example.com`;
    writeFileSync(noted, JSON.stringify({ ...note, oauthAccount: { emailAddress } }));
    const signIn = JSON.stringify({ claudeAiOauth: { accessToken: "made-up", refreshToken: "made-up", expiresAt: Date.now() + 8 * 3_600_000 } });
    // In a terminal of the app nothing tells where the stand-in Keychain is: then a file, as the real one does without a Keychain.
    if (keychain) writeFileSync(keychain, JSON.stringify({ ...all, [entry]: signIn }));
    else writeFileSync(`${accountFolder}/.credentials.json`, signIn);
    console.log(`Signed in as ${emailAddress} (made up).`);
    process.exit(0);
  }
  const file = `${accountFolder}/.credentials.json`;
  const loggedIn = JSON.parse(all[entry] ?? (existsSync(file) ? readFileSync(file, "utf8") : "{}")).claudeAiOauth !== undefined;
  console.log(JSON.stringify(loggedIn ? { loggedIn, email: note.oauthAccount?.emailAddress ?? null } : { loggedIn }));
  process.exit(loggedIn ? 0 : 1);
}
if (process.argv[2] === "auth") {
  const loggedIn = process.env.FAKE_CLAUDE_SIGNED_OUT !== "1";
  console.log(JSON.stringify(loggedIn ? { loggedIn, email: "someone@example.com" } : { loggedIn }));
  process.exit(loggedIn ? 0 : 1);
}

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const resumed = arg("resume");
const sessionId = resumed ?? arg("session-id");
const boot = process.env.FAKE_CLAUDE_BOOT;
/** Ignores a closed input and SIGTERM. */
const stubborn = boot === "ignore-eof" || boot === "hang";
const out = (msg) => process.stdout.write(`${JSON.stringify({ session_id: sessionId, uuid: randomUUID(), ...msg })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (boot === "die") {
  process.stderr.write("fake start failure\n");
  process.exit(1);
}
if (boot === "not-found") {
  const text = `No conversation found with session ID: ${sessionId}`;
  process.stderr.write(`${text}\n`);
  out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: [text], usage: {}, modelUsage: {}, total_cost_usd: 0 });
  await sleep(20);
  process.exit(1);
}

if (process.env.FAKE_CLAUDE_NO_POINT && arg("resume-session-at") === process.env.FAKE_CLAUDE_NO_POINT) {
  const text = `No message found with message.uuid of: ${process.env.FAKE_CLAUDE_NO_POINT}`;
  process.stderr.write(`${text}\n`);
  out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: [text], usage: {}, modelUsage: {}, total_cost_usd: 0 });
  await sleep(20);
  process.exit(1);
}

let turns = 0;
let servers = {};
const permissionReplies = new Map();
/** Ends a `tool` turn that waits for an answer, like the real one does when the user presses Stop. */
let interrupted = false;

const stream = (event) => out({ type: "stream_event", parent_tool_use_id: null, event });
/** Id of the user message being answered. Claude puts it on the first stream event, the first whole message and the result; on a turn it started itself it is missing. */
let answering;
const stamp = () => (answering === undefined ? {} : { user_message_uuid: answering, user_message_uuids: [answering] });
const started = (id) => out({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id, model: "fake", content: [], usage: {} } }, ...stamp() });
async function say(chunks, pause = 0) {
  const id = `msg_${randomUUID()}`;
  started(id);
  stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (const text of chunks) {
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    if (pause) await sleep(pause);
  }
  out({ type: "assistant", parent_tool_use_id: null, message: { id, model: "fake", role: "assistant", content: [{ type: "text", text: chunks.join("") }] }, ...stamp() });
  stream({ type: "content_block_stop", index: 0 });
  stream({ type: "message_stop" });
}
const result = (extra = {}) =>
  out({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: "", usage: {}, modelUsage: {}, total_cost_usd: 0, ...stamp(), ...extra });

const use = (id, name, input, parent = null) => out({ type: "assistant", parent_tool_use_id: parent, message: { id: `msg_${id}`, model: "fake", role: "assistant", content: [{ type: "tool_use", id, name, input }] }, ...stamp() });
const used = (id, content, is_error = false, parent = null) => out({ type: "user", parent_tool_use_id: parent, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
/** A tool the user has to allow. Null = Stop was pressed. */
async function asked(id, name, input, extra = {}) {
  use(id, name, input);
  const request_id = randomUUID();
  const reply = new Promise((r) => permissionReplies.set(request_id, r));
  out({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name: name, input, tool_use_id: id, ...extra } });
  const given = await reply;
  if (given) used(id, given.behavior === "allow" ? "done" : given.message, given.behavior !== "allow");
  return given;
}
/** A turn with one of everything the page can show, for looking at the page by hand. Nothing is really run or changed. */
async function demo() {
  const id = randomUUID().slice(0, 8);
  const todos = (...status) => ({ todos: ["Read the code", "Fix the total", "Run the tests"].map((content, i) => ({ content, status: status[i], activeForm: content })) });
  await say(["I'll look at the code first."]);
  use(`${id}a`, "TodoWrite", todos("in_progress", "pending", "pending"));
  used(`${id}a`, "ok");
  use(`${id}b`, "Read", { file_path: "/shop/src/total.ts" });
  used(`${id}b`, "export const total = (a, b) => a - b;");
  use(`${id}c`, "Bash", { command: "pnpm test", description: "Run the tests" });
  used(`${id}c`, "1 test failed\n  total(1, 2) should be 3", true);
  use(`${id}d`, "TodoWrite", todos("completed", "in_progress", "pending"));
  used(`${id}d`, "ok");
  const edit = await asked(`${id}e`, "Edit", { file_path: "/shop/src/total.ts", old_string: "export const total = (a, b) => a - b;", new_string: "// Adds both prices.\nexport const total = (a, b) => a + b;", replace_all: false });
  if (!edit) return false;
  const run = await asked(`${id}f`, "Bash", { command: `cd /shop && pnpm test -- --reporter=verbose --filter=${"total,".repeat(30)}cart\nrm -rf /private/other/folder`, description: "Run the tests again" }, { blocked_path: "/private/other/folder" });
  if (!run) return false;
  await say(["## What I found\n\n", "The total was **subtracting**. ", "See [the docs](https://example.com/docs), not [this](javascript:alert(1)).\n\n", "| Case | Before | After |\n|---|---|---|\n| 1 + 2 | -1 | 3 |\n\n", "```ts\nexport const total = (a, b) => a + b;\n```\n\n", "- [x] fixed\n- [ ] released\n\n", "<img src=x onerror=\"document.title='bad'\"><b>raw</b>\n\n![a picture](https://example.com/p.png)\n"], 60);
  return true;
}

/** A turn that really changes files in the chat's folder: steps, a skill, a helper, a command to allow and a question. */
async function build() {
  const id = randomUUID().slice(0, 8);
  const steps = ["Add the export button", "Write the CSV", "Run the tests"];
  const todos = (...status) => ({ todos: steps.map((content, i) => ({ content, status: status[i], activeForm: content })) });
  const step = (n, ...status) => (use(`${id}s${n}`, "TodoWrite", todos(...status)), used(`${id}s${n}`, "ok"));
  const write = async (n, path, text) => {
    use(`${id}w${n}`, "Write", { file_path: `${process.cwd()}/${path}`, content: text });
    mkdirSync(path.split("/").slice(0, -1).join("/") || ".", { recursive: true });
    writeFileSync(path, text);
    used(`${id}w${n}`, "written");
    await sleep(150);
  };
  await say(["I'll add an export button above the table and write the CSV from the rows that are on the page."], 0);
  step(1, "in_progress", "pending", "pending");
  use(`${id}r`, "Read", { file_path: `${process.cwd()}/README.md` });
  used(`${id}r`, existsSync("README.md") ? readFileSync("README.md", "utf8").slice(0, 2000) : "");
  use(`${id}k`, "Skill", { skill: "z7:data-rules" });
  used(`${id}k`, "ok");
  await write(1, "src/ReportPage.tsx", `import { downloadCsv } from "./csv.ts";\n\nexport function ReportPage({ rows, loading }: Props) {\n  // ${turns}\n  return (\n    <main>\n      <Button disabled={loading} onClick={() => downloadCsv(rows)}>\n        Download CSV\n      </Button>\n      <ReportTable rows={rows} />\n    </main>\n  );\n}\n`);
  if (existsSync("README.md")) appendFileSync("README.md", `\nReports can be exported as CSV (${turns}).\n`);
  step(2, "completed", "in_progress", "pending");
  use(`${id}h`, "Agent", { subagent_type: "tester", description: "Check the CSV with commas and quotes", prompt: "Write a test for commas and quotes in names.\nSay what you found." });
  use(`${id}h1`, "Grep", { pattern: "toCsv" }, `${id}h`);
  await sleep(400);
  used(`${id}h1`, "src/csv.ts", false, `${id}h`);
  used(`${id}h`, "Names with commas and quotes stay whole. **2 tests** added.");
  await write(2, "src/csv.ts", `import Papa from "papaparse";\n\nexport function toCsv(rows: Row[]) {\n  return Papa.unparse(rows);\n}\n`);
  const run = await asked(`${id}b`, "Bash", { command: "npm install papaparse", description: "Install papaparse to write the CSV" });
  if (!run) return false;
  step(3, "completed", "completed", "in_progress");
  const input = { questions: [{ question: "Which rows should the file have?", header: "Rows", multiSelect: false, options: [{ label: "Only the ones on the page", description: "Quick, and what people see" }, { label: "All rows of the month", description: "Can take a few seconds" }] }] };
  const reply = await asked(`${id}q`, "AskUserQuestion", input);
  if (!reply) return false;
  step(4, "completed", "completed", "completed");
  await say(["The export button is there. ", `It writes: **${Object.values(reply.updatedInput?.answers ?? {}).join(", ") || "what you said"}**.`], 40);
  return true;
}

/** "both repos": a change here and one in api-server, by the same agent; "three repos": one in billing too. False = Stop was pressed. */
async function severalRepos(three) {
  const id = randomUUID().slice(0, 8);
  await say(["The total comes from `api-server`, so both change. "], 0);
  const change = (n, folder) => {
    const [file_path, content] = [`${folder}/src/total.ts`, "export const total = (o) => o.total;\n"];
    use(`${id}w${n}`, "Write", { file_path, content });
    mkdirSync(`${folder}/src`, { recursive: true });
    writeFileSync(file_path, content);
    used(`${id}w${n}`, "written");
  };
  change(0, process.cwd());
  for (const folder of ["api-server", ...(three ? ["billing"] : [])]) {
    if (!(await asked(`${id}${folder}`, "mcp__user__add_folder", { folder }))) return false;
    const { text } = await own("user", "add_folder", { folder });
    const at = /^\/.+$/m.exec(text)?.[0];
    if (!at) await say([text]);
    else change(folder, at);
  }
  await say(["All of it is changed. Nothing is committed yet."]);
  return true;
}

/** What the app says before a call of an agent: a note for it, or that it may not. */
async function before(agent, id, tool_name, tool_input) {
  const callback_id = hook;
  if (!callback_id) return {};
  const request_id = randomUUID();
  const reply = new Promise((r) => permissionReplies.set(request_id, r));
  out({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id, tool_use_id: id, input: { hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: id, session_id: sessionId, transcript_path: "", cwd: process.cwd(), ...agent } } });
  return (await reply)?.hookSpecificOutput ?? {};
}
/** Two agents beside each other that take their time and do what they are told in between. False = Stop was pressed. */
async function agents() {
  const id = randomUUID().slice(0, 8);
  const tell = (parent, text) => out({ type: "assistant", parent_tool_use_id: parent, message: { id: `msg_${randomUUID()}`, model: "fake", role: "assistant", content: [{ type: "text", text }], usage: { input_tokens: 1200, output_tokens: 90 } } });
  const work = async (n, subagent_type, description, calls) => {
    const parent = `${id}h${n}`;
    use(parent, "Agent", { subagent_type, description, prompt: `${description}.\n\nLook at the whole repo and say **where** it is and what is missing.` });
    tell(parent, "I start with an overview.");
    let told = "";
    for (const [i, [name, input]] of calls.entries()) {
      if (interrupted) return;
      const call = `${parent}c${i}`;
      const said = await before({ agent_id: `agent-${parent}`, agent_type: subagent_type }, call, name, input);
      use(call, name, input, parent);
      if (said.permissionDecision === "deny") {
        used(call, said.permissionDecisionReason, true, parent);
        return used(parent, `I was stopped after ${i} steps.`);
      }
      await sleep(4000);
      used(call, "src/a.ts\nsrc/b.ts", false, parent);
      if (said.additionalContext) {
        told = said.additionalContext.replace(/^.*?: /s, "");
        tell(parent, `Understood: ${told}. I do that from here on.`);
      }
    }
    if (!interrupted) used(parent, `Found it in \`src/a.ts\`.${told && ` As you said: ${told}.`}`);
  };
  busy = true;
  await say(["Two agents look at this."]);
  const files = (...names) => names.map((name) => ["Read", { file_path: `${process.cwd()}/${name}` }]);
  await Promise.all([
    work(1, "reviewer", "Find where the limits are checked", [["Grep", { pattern: "limit" }], ...files("README.md", "src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts", "src/f.ts")]),
    work(2, "tester", "Look for tests that are missing", [["Glob", { pattern: "**/*.test.ts" }], ...files("package.json", "README.md")]),
  ]);
  busy = false;
  if (interrupted) return false;
  await say(["Both are done. The limits are checked in `src/a.ts`."]);
  return true;
}

const KINDS = ["coder", "reviewer", "tester", "planner"];
const JOBS = ["Read how reports are loaded", "Write the export of the rows", "Check names with commas and quotes", "Look for places that use the old date format", "Compare the numbers with last week", "Find out why the button is slow on phones"];
/** "nested agents": some start others, "in api-server" also gives work there. "40 agents": so many, a few at a time. False = Stop was pressed. */
async function manyAgents(text) {
  const id = randomUUID().slice(0, 8);
  let n = 0;
  const one = async (ms, parent = null, below = []) => {
    if (interrupted) return;
    const [me, i] = [`${id}h${n}`, n++];
    use(me, "Agent", { subagent_type: KINDS[i % KINDS.length], description: JOBS[i % JOBS.length], prompt: JOBS[i % JOBS.length] }, parent);
    use(`${me}c`, "Read", { file_path: `${process.cwd()}/README.md` }, me);
    used(`${me}c`, "# Readme", false, me);
    await sleep(ms);
    await Promise.all(below.map(([time, more]) => one(time, me, more)));
    if (!interrupted) used(me, "Done. Nothing else is open.", false, parent);
  };
  await say(["Others look at this."]);
  const many = Number(/(\d+) agents/.exec(text)?.[1] ?? 0);
  if (many > 0) while (n < many && !interrupted) await Promise.all(Array.from({ length: Math.min(many - n, 1 + (n % 4)) }, () => one(300)));
  else {
    if (/api-server/.test(text)) await own("user", "add_folder", { folder: "api-server" });
    await one(1500);
    await Promise.all([one(1500, null, [[4000, [[25_000, []]]], [30_000, []]]), one(2500), one(1500, null, [[3000, []]])]);
    await one(20_000);
  }
  if (interrupted) return false;
  await say(["All of them are done."]);
  return true;
}

/** "do: accept all and commit": asks the app with real calls, as the words say. `do: look <name>` shows what it answers. */
async function doing(words) {
  const has = (r) => r.test(words);
  const named = (r) => r.exec(words)?.[1];
  const look = has(/^look\b/i);
  const number = Number(named(/(?:merge|request|pull) (\d+)/i)) || undefined;
  const step = (name, given = {}) => ({ do: name, with: given });
  const steps = has(/^\[/)
    ? JSON.parse(words)
    : [
        has(/\breject\b/i) && step("reject_changes", { files: [named(/reject (\S+)/i)].filter((f) => f && f !== "all") }),
        has(/\baccept\b/i) && step("accept_changes", has(/except/i) ? { except: [named(/except (?:the )?(\S+)/i).replace(/^(?!.*[.*])(.+)$/, "*.$1")] } : {}),
        has(/\bcommit\b/i) && step("commit", { message: "Raise the limit for guests\n\nThe old one was too low for a table of six." }),
        has(/\bpush\b/i) && step("push"),
        has(/\bopen a pull request\b/i) && step("open_pull_request", { title: "Raise the limit for guests", text: "The old one was too low for a table of six.\n\n- the limit is 5 now", into: named(/ into (\S+)/i) }),
        has(/\bmerge\b/i) && step("merge_pull_request", { number, when_green: has(/green/i) }),
        has(/\bautomation\b/i) && step("make_automation", { title: "Every weekday morning", what: "Say which pull requests wait for me", starts: "time", days: [1, 2, 3, 4, 5], at: "09:00" }),
        has(/\bmcp\b/i) && step("add_mcp_server", { settings: JSON.stringify({ mcpServers: { linear: { command: "npx", args: ["-y", "linear-mcp-server", "--read-only"], env: { LINEAR_API_KEY: "" } } } }) }),
        has(/\bticket\b/i) && step("move_ticket", { ticket: named(/\b([A-Z]+-\d+)\b/), to: named(/\bto (.+)$/i) }),
        has(/\bstart a chat\b/i) && step("start_chat", { repo: named(/ in (\S+)/i), text: named(/ about (.+)$/i) ?? "Look around" }),
        has(/\brename\b/i) && step("rename_chat", { title: named(/rename (?:it )?(?:to )?(.+)$/i) }),
        has(/\bshow\b/i) && step("show_page", { page: named(/show (\S+)/i) }),
      ].filter(Boolean);
  const { text, failed } = look ? await own("user", "app_look", { what: named(/^look (\S+)/i) }) : await own("user", "app_do", { steps, why: has(/\bcommit\b/i) ? "You didn't say what the commit is called, so the message is mine." : "You asked for it.", ...(has(/then (?!commit)/i) ? { then: named(/then (.+)$/i) } : {}) });
  await say([failed ? `The app says: ${text}` : look ? `\`\`\`\n${text}\n\`\`\`` : /^Done/.test(text) ? text : "Press the card when it is right."]);
}

/** Calls one of the app's own tools for real, over this same line. `id` = of the call it belongs to: Claude Code says it along. */
async function own(server, name, args, id) {
  const request_id = randomUUID();
  const reply = new Promise((r) => permissionReplies.set(request_id, r));
  out({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name: server, message: { jsonrpc: "2.0", id: request_id, method: "tools/call", params: { name, arguments: args, ...(id === undefined ? {} : { _meta: { "claudecode/toolUseId": id } }) } } } });
  const { result: r, error } = (await reply)?.mcp_response ?? {};
  return { text: r?.content?.map((c) => c.text).join("") ?? error?.message ?? "Stopped", failed: r?.isError === true || !r };
}
/** A helper begins, as far as the app has to know. */
async function starts(agent) {
  const call = randomUUID();
  const input = { subagent_type: agent, description: "Look", prompt: "Look" };
  await before({}, call, "Agent", input);
  use(call, "Agent", input);
  out({ type: "system", subtype: "task_started", task_id: `agent-${agent}`, tool_use_id: call, subagent_type: agent });
  return call;
}
/** `may I: [{"tool":"Bash","input":{…},"agent":"coder"}]`: only asks the app, does nothing. */
async function mayI(steps) {
  const running = {};
  const said = [];
  for (const { tool, input, agent = "" } of steps) {
    if (agent !== "") running[agent] ??= await starts(agent);
    const { permissionDecision: how, permissionDecisionReason: why = "" } = await before(agent === "" ? {} : { agent_id: `agent-${agent}`, agent_type: agent }, randomUUID(), tool, input);
    said.push({ how: how ?? "nothing said", why });
  }
  for (const call of Object.values(running)) used(call, "Asked", false);
  await say([JSON.stringify(said)]);
}
/** "what were you given": all the app sent, and the tools that are really there, as JSON. */
async function given(whole) {
  const tools = {};
  for (const [name, { type }] of Object.entries(servers)) {
    if (type !== "sdk") continue;
    const request_id = randomUUID();
    const reply = new Promise((r) => permissionReplies.set(request_id, r));
    out({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name: name, message: { jsonrpc: "2.0", id: request_id, method: "tools/list" } } });
    tools[name] = (await reply)?.mcp_response?.result?.tools.map((t) => ({ name: t.name, about: t.description, always: t._meta?.["anthropic/alwaysLoad"] === true })) ?? [];
  }
  // The app's own check, for the main agent and each helper: "" = it may.
  const may = {};
  for (const agent of ["", ...Object.keys(start.agents ?? {})]) {
    may[agent] = {};
    const call = agent === "" ? null : await starts(agent);
    for (const name of Object.entries(tools).flatMap(([server, all]) => all.map((t) => `mcp__${server}__${t.name}`))) {
      const said = await before(agent === "" ? {} : { agent_id: `agent-${agent}`, agent_type: agent }, randomUUID(), name, {});
      may[agent][name] = said.permissionDecision === "deny" ? said.permissionDecisionReason : "";
    }
    if (call !== null) used(call, "Looked", false);
  }
  await say([JSON.stringify({ message: whole, start, may, words: process.argv.slice(2), tools, others: Object.keys(servers).filter((n) => servers[n].type !== "sdk") })]);
}
/** "mcp: notes search_notes {…}": calls a tool of the user's own server for real. False = Stop was pressed. */
async function callsServer(words) {
  const [, server, tool, args = "{}"] = /^(\S+) (\S+)\s*([^]*)$/.exec(words) ?? [];
  const to = servers[server];
  if (!to) return void (await say([`There is no server ${server} in this chat.`]));
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  const input = JSON.parse(args || "{}");
  const name = `mcp__${server}__${tool}`;
  const said = await before({}, id, name, input);
  use(id, name, input);
  if (said.permissionDecision === "deny") return void used(id, said.permissionDecisionReason, true);
  if (said.permissionDecision !== "allow") {
    const request_id = randomUUID();
    const reply = new Promise((r) => permissionReplies.set(request_id, r));
    out({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name: name, input, tool_use_id: id } });
    const answer = await reply;
    if (answer === null) return false;
    if (answer.behavior !== "allow") return void used(id, answer.message, true);
  }
  const { text, failed } = await callTool(to, tool, input).catch((err) => ({ text: err.message, failed: true }));
  used(id, text, failed);
  await say([failed ? `The tool did not work: ${text}` : `The tool says: ${text}`]);
}

/** One call of the artifact tools, its input written bit by bit. False = Stop was pressed. */
async function artifact(tool, input, pause = 0, parent = null) {
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  const name = `mcp__Artifacts__${tool}`;
  if (pause > 0) {
    started(`msg_${id}`);
    stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } });
    for (const part of JSON.stringify(input).match(/[^]{1,160}/g)) {
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: part } });
      await sleep(pause);
      if (interrupted) return false;
    }
  }
  use(id, name, input, parent);
  if (pause > 0) stream({ type: "content_block_stop", index: 0 }), stream({ type: "message_stop" });
  const { text, failed } = await own("Artifacts", tool, input);
  used(id, text, failed, parent);
  return text;
}
/** What Claude would make, from a file: [{ when, say, tool, input, pause, helper }]. The first whose word is asked for. */
const things = process.env.FAKE_ARTIFACTS && existsSync(process.env.FAKE_ARTIFACTS) ? JSON.parse(readFileSync(process.env.FAKE_ARTIFACTS, "utf8")) : [];
/** The app puts notes for Claude before the user's words. */
const ABOUT = /^(?:<note>[^]*?<\/note>\s*)*About the artifact “(.+?)”, version/;
async function makes(text) {
  const about = ABOUT.exec(text)?.[1];
  if (about) {
    const line = (await own("Artifacts", "list", {})).text.split("\n").find((l) => l.includes(`: ${about} (`));
    const id = line?.slice(2, 38);
    const before = (await own("Artifacts", "read", { id })).text;
    const [, version] = /version (\d+) of/.exec(before) ?? [];
    const now = before.slice(before.indexOf("\n\n") + 2);
    await sleep(Number(process.env.FAKE_CLAUDE_THINKS ?? 0) / 4);
    const fixed = now.replaceAll("(mistake)", "").replace("Total", "Total of the year");
    if ((await artifact("update", { id, version, note: "Changed what you asked for", text: fixed === now ? `${now}\n` : fixed }, 20)) === false) return false;
    await say(["I changed it."]);
    return true;
  }
  for (const t of things.filter((x) => text.toLowerCase().includes(x.when)).slice(0, 1)) {
    await say([t.say ?? "I'll make that."]);
    const helper = t.helper ? `toolu_${randomUUID().slice(0, 12)}` : null;
    if (helper) use(helper, "Agent", { subagent_type: "tester", description: t.helper, prompt: t.helper });
    if ((await artifact(t.tool ?? "create", t.input, t.pause ?? 0, helper)) === false) return false;
    if (helper) used(helper, "Done.");
    await say(["It is there. Tell me what should be different."]);
  }
  return true;
}

/** A brainstorm: two questions, one after the other, something settled without one, and the end. */
async function brainstorm() {
  const id = randomUUID().slice(0, 8);
  const ask = async (n, header, question, multiSelect, options) => asked(`${id}q${n}`, "AskUserQuestion", { questions: [{ question, header, multiSelect, options: options.map(([label, description]) => ({ label, description })) }] });
  const note = (n, name, input) => (use(`${id}n${n}`, `mcp__user__${name}`, input), used(`${id}n${n}`, "Noted."));
  await say(["I read the reports page and how its filters work. Two things are yours to choose."]);
  const first = await ask(1, "Size", "What should happen with very large reports?", false, [["Download what is on screen", "Fast and simple. Fine up to about 50,000 rows"], ["Build the file on the server", "Handles any size, but takes longer to make"], ["Email a link when it is ready", "Best for huge reports. Needs mail set up"]]);
  if (!first) return false;
  if (Object.values(first.updatedInput?.answers ?? {}).includes("You decide")) note(1, "agree", { question: "What should happen with very large reports?", answer: "Download what is on screen, because reports here are small" });
  note(2, "agree", { question: "Where is the button?", answer: "Beside the date filter" });
  if (!(await ask(2, "Columns", "Which columns go into the file?", true, [["Name", "Who it is"], ["Date", "When it was"], ["Total", "In the user's own currency"]]))) return false;
  note(3, "leave_out", { what: "Excel files\nscheduled exports" });
  await say(["Good. That is everything I need to write the plan."]);
  return true;
}

/** A chat in Plan: the plan as steps, a longer one when something is asked for again. */
let planning = false;
let plansShown = 0;
async function plans(text) {
  const again = plansShown > 0;
  await say([again ? "I'll change the plan." : "I read the reports page and how its filters work."]);
  if (/\bempty\b/.test(text)) return void (await shows({ title: "Nothing", summary: "", steps: [] }), await say(["There is nothing to do here."]));
  if (/\bsmall\b/.test(text)) return void (await shows(SMALL_PLAN), await say(["It changes one word on one page."]));
  plansShown += 1;
  await shows(csvPlan(again));
  await say([again ? "The plan has one step more now." : "The plan is ready on the right. It changes 4 files and adds no package. Nothing has changed yet.\n\nSelect any line of the plan to comment on it, or tell me here what to change."]);
}
async function shows(plan) {
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  use(id, "mcp__user__plan", plan);
  await sleep(Number(process.env.FAKE_CLAUDE_THINKS ?? 0));
  const { text, failed } = await own("user", "plan", plan);
  used(id, text, failed);
}

/** A chat on pages: makes the button quieter and looks at it, at phone width too. */
async function pages(text) {
  // "In src/App.tsx write “b” in place of “a”": exactly that, for pages made with a framework.
  const asked = /In (\S+) write “(.*?)” in place of “(.*?)”/.exec(text);
  if (asked) {
    const [, file, to, from] = asked;
    const at = `${process.cwd()}/${file}`;
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    use(id, "Edit", { file_path: at, old_string: from, new_string: to });
    writeFileSync(at, readFileSync(at, "utf8").replace(from, () => to));
    used(id, "Changed.");
    return say([`Done, it says ${to} now.`]);
  }
  const path = `${process.cwd()}/index.html`;
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (before === "") return say(["There is no page here that I could change."]);
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  const loud = before.includes('class="loud"');
  use(id, "Edit", { file_path: path, old_string: loud ? 'class="loud"' : 'class="quiet"', new_string: loud ? 'class="quiet"' : 'class="loud"' });
  writeFileSync(path, before.replace(loud ? 'class="loud"' : 'class="quiet"', loud ? 'class="quiet"' : 'class="loud"'));
  used(id, "Changed.");
  await say([loud ? "I changed it to an outlined button and matched its height to the date filter. Both versions are in the preview." : "It stands out again."]);
  for (const width of ["wide", "phone"]) {
    const at = `toolu_${randomUUID().slice(0, 12)}`;
    use(at, "mcp__user__look", { page: "/", width });
    const { text, failed } = await own("user", "look", { page: "/", width });
    used(at, text, failed);
  }
  await say(["It looks right on both widths."]);
}

/** Questions outside of a chat come with the shape of the answer. */
const wanted = arg("json-schema") ?? process.argv[process.argv.indexOf("--json-schema") + 1 || process.argv.length];

async function answer(msg) {
  turns += 1;
  answering = msg.uuid;
  if (wanted) {
    const asked = typeof msg.message.content === "string" ? msg.message.content : msg.message.content.map((b) => b.text).join("");
    if (asked.includes("(no answer)")) return;
    if (asked.includes("(signed out)")) return result({ subtype: "success", is_error: true, api_error_status: 401, total_cost_usd: 0.01 });
    const ready = fakeAnswer(JSON.parse(wanted).title, asked);
    if (ready) {
      await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_THINKS ?? 0)));
      return result({ structured_output: ready, total_cost_usd: 0.05 });
    }
    const words = asked.split("\n").at(-1).toLowerCase().match(/[a-z]+/g) ?? [];
    return result({ structured_output: { branch: words.filter((w) => w.length > 3).slice(0, 3).join(" ") }, total_cost_usd: 0.01 });
  }
  const whole = typeof msg.message.content === "string" ? msg.message.content : msg.message.content.map((b) => b.text).join("");
  // How the mode goes stands before the first message.
  const text = whole.replace(/^<mode>[^]*?<\/mode>\s*/, "");
  out({ type: "system", subtype: "init", model: "fake", permissionMode: arg("permission-mode") ?? "default", tools: [], mcp_servers: [] });
  if (text === "hang") return;
  if (text === "/compact") {
    out({ type: "system", subtype: "compact_boundary", uuid: randomUUID(), compact_metadata: { trigger: "manual", pre_tokens: 150_000, post_tokens: 12_000 } });
    shortened = true;
    return result();
  }
  if (text === "fatal") {
    // A failure of the whole session names no message; the process ends right after.
    out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: [`No conversation found with session ID: ${sessionId}`], usage: {}, modelUsage: {}, total_cost_usd: 0 });
    await sleep(20);
    process.exit(1);
  }
  if (text === "die") {
    started("msg_die");
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half an ans" } });
    await sleep(20);
    process.exit(1);
  }
  if (text === "info") await say([JSON.stringify({ pid: process.pid, turns, resumed: resumed ?? null, resumeAt: arg("resume-session-at") ?? null })]);
  // The answer of an agent it started: read, not a script, whatever words are in it.
  else if (text.startsWith("An agent you started is done")) await say([text.slice(0, 400)]);
  else if (text.includes("what were you given")) await given(whole);
  else if (text.startsWith("may I: ")) await mayI(JSON.parse(text.slice(7)));
  else if (/^own: /m.test(text)) {
    // "own: agree {…}": one of the app's own tools (server "user"), for real. The app may have put notes in front.
    const [, tool, args = "{}"] = /^own: (\S+)\s*([^]*)$/m.exec(text) ?? [];
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    const input = JSON.parse(args || "{}");
    use(id, `mcp__user__${tool}`, input);
    const said = await own("user", tool, input, id);
    used(id, said.text, said.failed);
    await say([said.text]);
  } else if (text.startsWith("mcp: ")) {
    if ((await callsServer(text.slice(5).trim())) === false) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
  } else if (text === "env") await say([JSON.stringify({ parent: process.env.CLAUDECODE ?? null, entry: process.env.CLAUDE_CODE_ENTRYPOINT, key: process.env.ANTHROPIC_API_KEY ?? null, cwd: process.cwd() })]);
  else if (text === "stray") {
    // A turn Claude started on its own (a timer it set) comes first: a whole answer without any id or origin.
    answering = undefined;
    await say(["not for you"]);
    result();
    answering = msg.uuid;
    await say(["mine"]);
  } else if (text === "grandchild") {
    // In its own process group, like the commands the real one runs.
    const child = spawn("sleep", ["300"], { stdio: "ignore", detached: true });
    await say([String(child.pid)]);
  } else if (text.startsWith("sh: ")) {
    // A command that is really run, as the Bash tool does.
    const r = spawnSync("sh", ["-c", text.slice(4)], { encoding: "utf8" });
    await say([`${r.stdout}${r.stderr}`]);
  } else if (text === "tool") {
    const id = randomUUID();
    const reply = new Promise((r) => permissionReplies.set(id, r));
    out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "touch x" }, tool_use_id: "toolu_1" } });
    const given = await reply;
    if (interrupted) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
    await say([JSON.stringify(given)]);
  } else if (text.startsWith("Change this in pull request ")) {
    await sleep(6000);
    await say([fakeFix(text)]);
  } else if (text === "demo") {
    if (!(await demo())) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
  } else if (ABOUT.test(text) || things.some((t) => text.toLowerCase().includes(t.when))) {
    if (!(await makes(text))) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
  } else if (isAuto(text) || (onAuto && /Start coding from the plan/.test(text))) {
    onAuto = true;
    try {
      await autoWork(text, { say, use, used, asked, own, sleep, stopped: () => interrupted });
    } catch (err) {
      if (!(err instanceof Stopped)) throw err;
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
    return result({ total_cost_usd: 0.42 });
  } else if (planning) await plans(text);
  else if (/(?:^|\n)do: ./.test(text)) await doing(/(?:^|\n)do: ([^]+)/.exec(text)[1].trim());
  else if (/^From Z7 Code: /.test(text)) await say([/did not go through/.test(text) ? "It did not go through; the card says why." : "That is done. Going on."]);
  else if (/\bquieter\b|In \S+ write “|^The user pointed at/.test(text)) await pages(text);
  else if (/\bbrainstorm\b/i.test(text)) {
    if (!(await brainstorm())) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
  } else if (/\b(both|three) repos\b/i.test(text)) {
    if (!(await severalRepos(/three repos/i.test(text)))) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
    return result({ total_cost_usd: 0.31, modelUsage: { fake: { inputTokens: 9000, outputTokens: 1200, costUSD: 0.31 } } });
  } else if (/\bagents\b/i.test(text)) {
    if (!(await (/\bnested agents|\d agents/i.test(text) ? manyAgents(text) : agents()))) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
    return result({ total_cost_usd: 0.12, modelUsage: { fake: { inputTokens: 5000, outputTokens: 900, costUSD: 0.12 } } });
  } else if (/\bexport\b|Start coding from the plan/i.test(text)) {
    if (!(await build())) {
      interrupted = false;
      return result({ subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] });
    }
    return result({ total_cost_usd: 0.42 });
  } else if (text === "used up") {
    // Claude's usage limit, over in a minute and a half.
    out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.round(Date.now() / 1000) + 90 } });
    return result({ is_error: true, api_error_status: 429, result: "limit" });
  } else if (text === "too expensive") {
    await say(["Half of it is done."]);
    return result({ subtype: "error_max_budget_usd", is_error: true, errors: ["budget"], total_cost_usd: 5 });
  } else if (text.startsWith("slow ")) await say(text.slice(5).split(/(?<= )/), 30);
  else await say(["You said: ", text]);
  result();
}

/** On Auto, from the first word to the pull request. Remembered, so that the start of its plan goes on with it. */
let onAuto = false;
/** Agents work beside each other. */
let busy = false;
/** The app's check before each call. */
let hook;
/** How the app started this one: instructions, agents, moments it wants to hear of. */
let start;
let shortened = false;
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    if (msg.request.subtype === "initialize" && boot === "hang") return;
    if (msg.request.subtype === "initialize") start = msg.request;
    if (msg.request.subtype === "initialize") hook = msg.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0];
    if (msg.request.subtype === "initialize") planning = JSON.stringify(msg.request).includes("in the mode Detail");
    // Tool servers: one called "broken" can't be reached, "sign-in" wants a sign-in, "stuck" keeps everything waiting.
    if (msg.request.subtype === "mcp_set_servers" || msg.request.subtype === "mcp_status") {
      servers = msg.request.servers ?? servers;
      const names = Object.keys(servers);
      if (names.includes("stuck")) return;
      if (msg.request.subtype === "mcp_status" && process.env.FAKE_CLAUDE_CONNECTS === "1") {
        // The user's own ones are really asked, as the real one does.
        void Promise.all(names.map(async (name) => ({ name, status: servers[name].type === "sdk" || (await reaches(servers[name])) ? "connected" : "failed" }))).then((mcpServers) => process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { mcpServers } } })}\n`));
        return;
      }
      const response = msg.request.subtype === "mcp_status" ? { mcpServers: names.map((name) => ({ name, status: name === "broken" ? "failed" : name === "sign-in" ? "needs-auth" : "connected" })) } : { added: names, removed: [], errors: names.includes("broken") ? { broken: "secret words of the server" } : {} };
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } })}\n`);
      return;
    }
    if (msg.request.subtype === "get_context_usage") {
      const talk = shortened ? 3_000 : 60_000;
      const row = (id, tokens, kind = "used") => ({ id, name: id, tokens, color: "x", kind });
      const response = { categories: [row("system_prompt", 9_000), row("system_tools", 16_000), row("mcp_tools", 4_000), row("skills", 1_000), row("messages", talk), row("free_space", 900_000, "free"), row("mcp_tools_deferred", 5_000, "deferred")], totalTokens: 30_000 + talk, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, percentage: 9, gridRows: [], model: "fake", memoryFiles: [], mcpTools: [], agents: [], isAutoCompactEnabled: true, autoCompactThreshold: 967_000, messageBreakdown: { toolCallTokens: talk / 10, toolResultTokens: talk / 2, attachmentTokens: 0, assistantMessageTokens: talk / 5, userMessageTokens: talk / 10, redirectedContextTokens: 0, unattributedTokens: 0, toolCallsByType: [], attachmentsByType: [] }, apiUsage: null };
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } })}\n`);
      return;
    }
    if (msg.request.subtype === "get_usage") {
      // How much of the plan is used: from this file, or an ordinary day.
      const file = process.env.FAKE_CLAUDE_USAGE;
      const inHours = (n) => new Date(Math.ceil(Date.now() / 600_000) * 600_000 + n * 3600_000).toISOString();
      const response = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { rate_limits_available: true, rate_limits: { five_hour: { utilization: 38, resets_at: inHours(2) }, seven_day: { utilization: 61, resets_at: inHours(52) } } };
      if (response === null) return;
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } })}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [], account: {}, hook_on_failure_supported: true } } })}\n`);
    if (msg.request.subtype === "interrupt" && (permissionReplies.size > 0 || things.length > 0 || onAuto || busy)) {
      interrupted = true;
      for (const reply of permissionReplies.values()) reply(null);
      permissionReplies.clear();
    }
  } else if (msg.type === "control_response") {
    permissionReplies.get(msg.response.request_id)?.(msg.response.response);
    permissionReplies.delete(msg.response.request_id);
  } else if (msg.type === "user") queue = queue.then(() => answer(msg));
}).on("close", async () => {
  if (process.env.FAKE_CLAUDE_SAVE) {
    // Like the real one: the conversation is saved after the input closes.
    await sleep(50);
    writeFileSync(process.env.FAKE_CLAUDE_SAVE, "saved");
  }
  if (!stubborn) process.exit(0);
});
if (stubborn) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
}
