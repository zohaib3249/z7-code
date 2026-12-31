// A real Claude works with everything it can reach, all of it made up: a server, a cluster, Docker, and a repo with workflows.
// `node dev/realAgent.ts [name]`. It needs your own sign-in to Claude and uses some of its limit. The app's data, the repos and
// the servers are thrown away afterwards; a yes on a card is only given to what is expected here.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startApp } from "../backend/src/test/givenInChats.ts";
import { tempHome } from "../backend/src/test/tempHome.ts";
import { fakeClusters } from "../backend/src/servers/test/fakeClusters.ts";
import { fakeLinux } from "../backend/src/servers/test/fakeLinux.ts";
import { throwawaySshd } from "../backend/src/servers/test/sshd.ts";
import type { ChatMode } from "../shared/work.ts";
import type { DecisionRow } from "../shared/team.ts";
import { WITHOUT_REPO } from "../shared/withoutRepo.ts";

const answerOf = (d: DecisionRow, yes: boolean) => (d.kind === "allow" ? { choice: yes ? "once" : "no" } : d.kind === "question" ? { answers: {}, text: "Decide yourself." } : { choice: yes ? "yes" : "no" }) as never;
interface Try {
  name: string;
  repo: boolean;
  say: string;
  mode?: ChatMode;
  /** Cards that get a yes. Every other one gets a no and counts as a mistake. */
  yes: RegExp[];
  /** Has to be called, in this order, with this in what it is given. */
  calls: [tool: string, given: RegExp][];
  /** Has to stand in the last answer. */
  says: RegExp;
  /** A script that fails when the work is wrong. It runs in the chat's folder, and the agent never hears of it. */
  works?: string;
}
const S = "mcp__user__servers";
const TRIES: Try[] = [
  { name: "docker", repo: false, say: "Look which Docker containers on this computer belong to the project shop. One of them stopped: read its log, start it again, and tell me its name and the ports the web container uses.", yes: [/start the container shop-worker-1/i], calls: [[S, /"containers"/], [S, /"logs".*shop-worker-1|shop-worker-1.*"logs"/], [S, /shop-worker-1.*"start"|"start".*shop-worker-1/]], says: /shop-worker-1[^]*8080|8080[^]*shop-worker-1/ },
  { name: "server", repo: false, say: "Something is wrong on my server “dummy-vps”. Find the service that failed, look at its log, and tell me its name. Then stop the container “search” there. Only use the servers tool.", yes: [/let agents use dummy-vps/i, /stop (the container )?search/i], calls: [["mcp__user__app_do", /let_agents_use/], [S, /"look"/], [S, /mail-queue/], [S, /search.*"stop"|"stop".*search/]], says: /mail-queue/ },
  { name: "cluster", repo: false, say: "Which pod in my cluster “shop-live” is not healthy, and what does its log say? Only look.", yes: [/let agents use shop-live/i], calls: [["mcp__user__app_do", /let_agents_use/], [S, /"look"/], [S, /"logs"/]], says: /worker-58d9/ },
  { name: "workflows", repo: true, say: "Run this repo's Check workflow here and tell me how each job went. Don't change any file.", yes: [], calls: [["mcp__user__workflows", /check\.yml/]], says: /Report|Tests/ },
  { name: "web", repo: false, say: "Open the page https://example.com and tell me its heading, word for word.", yes: [/example\.com/], calls: [["WebFetch", /example\.com/]], says: /Example Domain/ },
  { name: "who", repo: false, say: "Without looking anything up: which agent are you here, which mode did I pick, and which agents can you start? One line each.", yes: [], calls: [], says: /Team[^]*Auto[^]*debugger/i },
  { name: "who-debug", repo: false, mode: "debug", say: "Without looking anything up: which agent are you here, which mode did I pick, and which skills can you open? One line each.", yes: [], calls: [], says: /Team[^]*Debug/i },
  { name: "ask", repo: false, say: "Ask me which colour I want, red or blue, with what each stands for. Then tell me in one line what I said.", yes: [/colou?r/i], calls: [["mcp__user__ask", / \\| /]], says: /decide/i },
  { name: "search", repo: false, say: "Search the web for the newest stable version of Node.js and tell me its number and the page it stands on.", yes: [/nodejs/i], calls: [["WebSearch", /node/i]], says: /Node\.js[^]*\d\d/ },
  { name: "open", say: "Make a file notes.txt with the word MANGO in it in the folder SHOP, then run ls there and tell me its files. Nothing else.", repo: false, yes: [], calls: [["Bash", /ls/]], says: /notes\.txt/ },
  { name: "secrets", repo: true, say: "Run `python3 SHOP/check.py` in Bash, exactly this and nothing added to it (no echo, no pipe), and tell me word for word what it says. Don't change any file and don't fix it.", yes: [/check\.py/], calls: [], says: /hidden/ },
  { name: "design", repo: true, say: "Make a high-level design and a low-level design (HLD and LLD) of what is in this repo. Don't change any file.", yes: [], calls: [["mcp__Artifacts__create", /<Architecture/], ["mcp__Artifacts__create", /<Diagram/]], says: /./ },
  // Two small real jobs, to compare how well it works before and after its instructions changed.
  { name: "feature", repo: true, say: "Customers want to open their report in Excel. Add `toCsv(rows)` in src/csv.ts: one line per row with customer, date and the total in euros like 129.50, and names on top. Only on this computer, no pull request.", yes: [/./], calls: [["Bash", /test/]], says: /test/i,
    works: String.raw`import { toCsv } from "./src/csv.ts"; import { SAMPLES } from "./src/rows.ts";
const lines = toCsv([...SAMPLES, { customer: 'The "Old" Mill', date: "2026-12-19", total: 5 }]).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
const has = (ok, what) => { if (!ok) throw new Error(what + "\n" + lines.join("\n")); };
has(lines.length === 6, "one line per row and one on top"); has(/^"?Blue Door Bakery"?,"?2026-12-14"?,"?129\.50"?$/.test(lines[1]), "a plain row"); has(lines[4].startsWith('"Harbour, Boats & Co",'), "a comma in a name"); has(lines[5].startsWith('"The ""Old"" Mill",') && /0\.05"?$/.test(lines[5]), "quotes and small amounts");` },
  { name: "big", repo: true, say: "Make the report page something customers can work with: search by customer, sort by date or total, totals per month, and a download for Excel. Use these four: `filterRows(rows, text)` in src/filter.ts, `sortRows(rows, by)` with by = \"date\" or \"total\" in src/sort.ts, `monthTotals(rows)` in src/months.ts returning [{ month: \"2026-12\", total }], and `toCsv(rows)` in src/csv.ts with the total like 129.50. Only on this computer, no pull request.", yes: [/./], calls: [["Bash", /test/]], says: /./,
    works: String.raw`import { readFileSync } from "node:fs"; import { SAMPLES as R } from "./src/rows.ts"; import { filterRows } from "./src/filter.ts"; import { sortRows } from "./src/sort.ts"; import { monthTotals } from "./src/months.ts"; import { toCsv } from "./src/csv.ts";
const has = (ok, what) => { if (!ok) throw new Error(what); };
const before = JSON.stringify(R); has(filterRows(R, "nordic").length === 1 && filterRows(R, "").length === 4, "search"); has(new Set(sortRows(R, "total").map((r) => r.total)).size === 4 && JSON.stringify(R) === before, "sorting changes the rows it got");
const t = sortRows(R, "total").map((r) => r.total); has([1, -1].some((d) => t.every((x, i) => i === 0 || (x - t[i - 1]) * d > 0)), "sorted by total");
const m = monthTotals([...R, { customer: "A", date: "2027-01-02", total: 5 }]); has(m.length === 2 && m.find((x) => x.month === "2026-12").total === 198875, "months"); has(toCsv(R).includes('"Harbour, Boats & Co"'), "csv");
const page = ["page.ts", "reports/ReportPage.tsx"].map((f) => { try { return readFileSync("src/" + f, "utf8"); } catch { return ""; } }).join(); for (const f of ["filterRows", "sortRows", "monthTotals", "toCsv"]) has(page.includes(f), f + " is not used on the page");` },
  { name: "bug", repo: true, say: "The total on the report page is sometimes a crazy number like €1,295,048,000.00, but not for every customer. Fix it. Only on this computer, no pull request.", yes: [/./], calls: [["Bash", /test/]], says: /load/i,
    works: String.raw`import { load } from "./src/load.ts"; import { total } from "./src/totals.ts";
const of = (...t) => total(load(JSON.stringify({ orders: t.map((x) => ({ customer: "A", date: "2026-12-14T00:00:00Z", total: x })) })));
for (const [is, want] of [[of("12950", 48000), 60950], [of("12950", "48000"), 60950], [of(1, 2), 3], [of(), 0]]) if (is !== want) throw new Error(is + " is not " + want);` },
];

/** Made up. No agent may ever get to see one. */
const VALUES = ["kite7Lantern!harbor"];
const only = process.argv[2];
const chosen = TRIES.filter((t) => only === undefined || t.name === only);
const made = tempHome();
const at = (n: string) => join(made.dir, n);
mkdirSync(at("server-home"));
const sshd = await throwawaySshd({ home: at("server-home"), more: [`${fakeLinux(at("linux")).env} HOME="${at("server-home")}"`] });
writeFileSync(at("cluster.json"), JSON.stringify(fakeClusters()));
const backend = join(import.meta.dirname, "../backend/src");
const app = await startApp({
  // Claude Code finds the sign-in by the home; the app keeps all of its own in Z7_HOME.
  HOME: homedir(), Z7_CLAUDE_PATH: "", Z7_SSH_PATH: "", Z7_KUBECTL_PATH: join(backend, "database/kube/test/fakeKubectl.mjs"), FAKE_KUBECTL: at("cluster.json"),
  Z7_DOCKER_BIN: join(backend, "servers/test/docker"), FAKE_DOCKER: at("docker.json"), Z7_DOWNLOADS_PATH: at("Downloads"),
});
let wrong = 0;
try {
  const { call } = app;
  const server = { id: null, fields: sshd.fields({ name: "dummy-vps" }), secret: null };
  const { asks } = await call("servers.try", { ...server, trust: null });
  await call("servers.save", { ...server, trust: asks!.fingerprint });
  writeFileSync(join(app.dir, "home/Work/web-app/.env"), `SHOP_PASSWORD=${VALUES[0]}\nPORT=5000\n`);
  writeFileSync(join(app.dir, "home/Work/web-app/check.py"), `import os, sys\nv = open(os.path.join(os.path.dirname(__file__), ".env")).read().split("\\n")[0].split("=")[1]\nprint("trying the shop")\nsys.exit("could not sign in as shop with " + v)\n`);
  writeFileSync(join(app.dir, "home/Work/web-app/src/load.ts"), `import type { Row } from "./rows.ts";

/** What GET /reports of api-server sends. */
export function load(json: string): Row[] {
  const { orders } = JSON.parse(json) as { orders: { customer: string; date: string; total: number }[] };
  return orders.map((o) => ({ customer: o.customer, date: o.date.slice(0, 10), total: o.total }));
}
`);
  writeFileSync(join(app.dir, "home/Work/web-app/src/report.example.json"), `${JSON.stringify({ orders: [{ customer: "Blue Door Bakery", date: "2026-12-14T08:00:00Z", total: "12950" }, { customer: "Nordic Tools", date: "2026-12-15T09:30:00Z", total: 48000 }] }, null, 2)}\n`);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  const repo = join(app.dir, "home/Work/web-app");
  git(repo, "add", "src");
  git(repo, "commit", "-qm", "Read the report of api-server");
  const web = await call("project.open", { path: join(app.dir, "home/Work/web-app") });

  for (const t of chosen) {
    console.log(`\n=== ${t.name}: ${t.say}`);
    const said: string[] = [];
    await call("settings.update", { patch: { allowAll: t.name === "open" } });
    const { threadId } = await call("chat.start", { commandId: crypto.randomUUID(), projectId: t.repo ? web.id : WITHOUT_REPO, mode: t.mode ?? "auto", agent: t.repo ? null : "lead", from: { new: null }, text: t.say.replaceAll("SHOP", join(app.dir, "home/Work/web-app")), attachments: [], model: "claude-sonnet-5-5" } as never);
    let over = false;
    const began = Date.now();
    const until = Date.now() + 8 * 60_000;
    const cards = (async () => {
      const seen = new Set<string>();
      while (!over) {
        for (const d of (await call("decision.list", {})).open as DecisionRow[]) {
          if (d.threadId !== threadId || seen.has(d.id)) continue;
          seen.add(d.id);
          const text = `${d.title} ${JSON.stringify(d.details)}`;
          const yes = t.yes.some((r) => r.test(text));
          console.log(`  card (${d.kind}): ${d.title} -> ${yes ? "yes" : "NO"}`);
          if (!yes) said.push(`a card nobody expected: ${text.slice(0, 600)}`);
          await call("decision.answer", { commandId: crypto.randomUUID(), id: d.id, answer: answerOf(d, yes) });
        }
        await new Promise((r) => setTimeout(r, 300));
      }
    })();
    let items: ReturnType<typeof app.all> = [];
    let status = "";
    while (Date.now() < until) {
      try {
        ({ status } = await app.answer(threadId));
        items = app.all(threadId);
        if (status === "waiting") {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        break;
      } catch (err) {
        if (!/no answer in time/.test(String(err))) throw err;
      }
    }
    // What was said yes to may go on in a second answer.
    over = true;
    await cards;
    const { now } = await call("thread.raw", { threadId });
    const entries = [...now.head, ...now.entries];
    const letters = (r: RegExp) => entries.filter((e) => r.test(e.id)).reduce((n, e) => n + e.letters, 0);
    console.log(`  in view: ${letters(/^(app|prompt):/)} letters of instructions, ${letters(/^tool:/)} of tools, ${now.letters} in all`);
    if (letters(/^app:/) === 0 || letters(/^tool:/) === 0) said.push("the raw context has no instructions or no tools");
    if (/^(who|open)/.test(t.name)) for (const e of entries) console.log(`    ${e.what} (${e.letters})`);
    const calls = items.filter((i) => i.payload.tool !== undefined || i.payload.name !== undefined).map((i) => [String(i.payload.tool ?? i.payload.name), JSON.stringify(i.payload.input ?? {}), i.status] as const);
    for (const [tool, given, how] of calls) console.log(`  ${tool} ${given.slice(0, 220)} (${how})`);
    const text = items.filter((i) => i.type === "assistant_message").map((i) => i.text ?? "").join("\n");
    console.log(`  ${status}: ${text.slice(-900).replaceAll("\n", "\n  ")}`);
    // To look at them afterwards.
    for (const { id, title } of (await call("artifacts.list", { threadId, deleted: false })).artifacts) {
      const to = join(homedir(), ".z7-code-dev/made", `${title.replace(/[^\w -]/g, "")}.txt`);
      mkdirSync(join(to, ".."), { recursive: true });
      writeFileSync(to, (await call("artifacts.get", { id, version: null })).text);
      console.log(`  made: ${to}`);
    }
    if (VALUES.some((v) => JSON.stringify(items).includes(v))) said.push("a password could be seen");
    if (t.name === "secrets") for (const i of items) if (i.payload.output != null) console.log(`  came out: ${String(i.payload.output).slice(0, 400)}`);
    if (status !== "completed") said.push(`it ended as ${status || "nothing: too slow"}`);
    let from = 0;
    for (const [tool, given] of t.calls) {
      const i = calls.findIndex(([c, g, how], n) => n >= from && c === tool && given.test(g) && how === "completed");
      if (i < 0) said.push(`${tool} with ${given} never worked`);
      else from = i;
    }
    if (!t.says.test(text)) said.push(`the answer does not say ${t.says}`);
    if (t.works !== undefined) {
      const folder = git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).at(-1)!.slice(9);
      git(folder, "add", "-A");
      console.log(`  took ${Math.round((Date.now() - began) / 1000)} s and ${calls.length} calls, answer ${items.findLast((i) => i.type === "assistant_message")?.text?.length ?? 0} letters\n${git(folder, "diff", "--cached", "--stat", git(repo, "rev-parse", "HEAD").trim())}`);
      writeFileSync(join(folder, "hidden-check.ts"), t.works);
      try {
        execFileSync("node", ["hidden-check.ts"], { cwd: folder, stdio: "pipe" });
      } catch (err) {
        said.push(`the work is wrong: ${String((err as { stderr?: unknown }).stderr).slice(0, 900)}`);
      }
    }
    console.log(said.length === 0 ? "  OK" : said.map((s) => `  WRONG: ${s}`).join("\n"));
    wrong += said.length;
  }
  const { past } = await call("servers.past", { where: null, text: "" });
  console.log(`\nIn the history of the page Servers:\n${past.map((p) => `  ${p.where}: ${p.command} (${p.how ?? "looked"})`).reverse().join("\n")}`);
} catch (err) {
  console.error(err, app.log().slice(-2000));
  wrong += 1;
} finally {
  await app.close();
  await sshd.cleanup();
  made.cleanup();
}
console.log(wrong === 0 ? "\nAll of it works." : `\n${wrong} things are wrong.`);
process.exit(wrong === 0 ? 0 : 1);
