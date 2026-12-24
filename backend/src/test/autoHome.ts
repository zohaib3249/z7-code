import type { TestContext } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Automations, createAutomations } from "../automations/automations.ts";
import { Decisions } from "../inbox/decisions.ts";
import { Auto, type AutoDeps } from "../auto/auto.ts";
import { Checklist } from "../checklist/checklist.ts";
import type { Hands } from "../automations/engine.ts";
import { AppError } from "../lib/errors.ts";
import type { AskClaude } from "../jobs/jobs.ts";
import { HelperDesk } from "../runs/helpers.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "./fakeClaude.ts";
import { fakeGitHub, runGit, type FakeWorld } from "./fakeGitHub.ts";
import { FakeJira, GOOD } from "./fakeJira.ts";
import { FakeProvider, type FakeSession } from "./fakeProvider.ts";

export const REPO = { owner: "acme", name: "web-shop" };
export type Answers = Record<string, (asked: { prompt: string; system: string }) => unknown>;
type Words = { id: number; user: { login: string; type: string }; body: string; created_at: string; updated_at: string; html_url: string };

/** Automations with everything around them: GitHub, Jira and Claude are made up, git is real. */
export async function autoHome(t: TestContext, { pulls = [], answers = {}, jira = false, hands, byItself = false, later, dropFlagged = false }: { dropFlagged?: boolean; later?: AutoDeps["later"]; pulls?: Record<string, unknown>[]; answers?: Answers; jira?: boolean; hands?: Partial<Hands>; /** With the mode Auto as in the app, see auto/auto.ts. */ byItself?: boolean } = {}) {
  const stops: (() => unknown)[] = [];
  // Before the folder goes away.
  t.after(async () => {
    for (const stop of stops) await stop();
  });
  const asked: { title: string; prompt: string; system: string }[] = [];
  const ask = (async (input) => {
    const { title } = input.schema as { title: string };
    asked.push({ title, prompt: input.prompt, system: input.system });
    if (!answers[title]) throw new AppError("internal", "Claude did not answer.");
    return answers[title](input);
  }) as AskClaude;
  const one = (p: Record<string, unknown>) => ({ ...REPO, author: "me", updatedAt: new Date(Date.now() - 1000).toISOString(), ...p });
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [REPO] }], pulls: pulls.map(one) }, ask);
  const bare = s.onHub(REPO.owner, REPO.name, { "README.md": "hi\n", "limits.ts": "export const max = 3;\n" });
  for (const p of pulls) if (typeof p.branch === "string" && !p.fork) s.pushTo(bare, p.branch, { [`${p.branch}.ts`]: "export {};\n" });
  await s.work.github.refresh();
  const { project, path } = s.clone(bare, REPO.name);
  const provider = new FakeProvider();
  const checklist: Checklist = new Checklist({ db: s.db, store: s.store, changes: s.team.changes, runs: () => runs, planOf: (id) => s.work.plans.newest(id)?.steps ?? [] });
  const runs: RunManager = new RunManager({ db: s.db, store: s.store, stream: s.stream, provider, flagged: { drops: () => dropFlagged, cut: async () => null, dropFiles: (ids, id) => s.work.attachments.drop(ids, id) }, folderFor: (th, text, sig) => s.work.branches.prepare(th, text, sig), ...(byItself ? { asks: s.work.asks, snapshots: s.work.snapshots, plans: s.work.plans, checklist, autoNote: (run, plan) => rounds.note(run, plan) } : {}) });
  s.work.connect(runs);
  const fake = new FakeJira();
  if (jira) await s.team.jira.connect({ site: await fake.start(), ...GOOD });
  /** As after a start of the app. */
  const make = (decisions = new Decisions(s.db, s.team.changes)): Automations => createAutomations({ db: s.db, chats: s.store, bus: s.bus, team: { ...s.team, decisions }, work: s.work, runs, ...(hands ? { hands } : {}), ...(byItself ? { held: (repo, branch) => rounds.holds(repo, branch) } : {}) });
  const auto = make(s.team.decisions);
  const helpers = new HelperDesk({ db: s.db, store: s.store, bus: s.bus, changes: s.team.changes, rulesOf: () => 0, runs: () => runs });
  helpers.start();
  stops.push(() => helpers.close());
  /** As after a start of the app. */
  const makeRounds = (decisions = new Decisions(s.db, s.team.changes)): Auto => new Auto({ db: s.db, store: s.store, bus: s.bus, helpers, checklist, changes: s.team.changes, decisions, branches: s.work.branches, snapshots: s.work.snapshots, placeOf: s.team.placeOf, runs: () => runs, pull: () => auto.pull, ...(later ? { later } : {}), times: { settleMs: 0, noChecksMs: 1000 } });
  let rounds = makeRounds(s.team.decisions);
  if (byItself) {
    s.work.chats.onStop = (threadId, stop) => rounds.stopFor(threadId, stop);
    rounds.start();
    stops.push(() => rounds.stop());
  }
  const restart = () => {
    rounds.stop();
    rounds = makeRounds();
    rounds.start();
    return rounds;
  };
  stops.push(() => auto.stop(), () => auto.watcher.look(), () => runs.shutdown(), () => fake.stop());

  const change = (patch: (w: FakeWorld) => void) => {
    const w = s.now();
    patch(w);
    writeFileSync(join(s.dir, "gh.json"), JSON.stringify(w));
  };
  const pull = (n: number) => s.now().pulls!.find((p) => p.number === n)! as Record<string, unknown> & { comments?: Words[]; lines?: (Words & { in_reply_to_id?: number })[] };
  const edit = (n: number, patch: Record<string, unknown>) => change((w) => Object.assign(w.pulls!.find((p) => p.number === n)!, { updatedAt: new Date().toISOString() }, patch));
  let id = 100;
  /** Somebody writes under a pull request. */
  const says = (n: number, who: string, body: string, more: Record<string, unknown> = {}) => {
    const at = new Date().toISOString();
    const c = { id: ++id, user: { login: who, type: who.endsWith("[bot]") ? "Bot" : "User" }, body, created_at: at, updated_at: at, html_url: `https://github.com/c/${id}`, ...more };
    edit(n, { comments: [...(pull(n).comments ?? []), c] });
    return c.id;
  };
  const { decisions } = s.team;
  const last = (automation?: string) => auto.store.runs(automation ? { automationId: automation } : {})[0] ?? null;
  const state = async (automation: string, wanted: string) => {
    await until(() => last(automation)?.state === wanted, `${automation} is ${wanted}`, 8000).catch((e: Error) => {
      throw new Error(`${e.message}; it is ${JSON.stringify(last(automation))}`);
    });
    return last(automation)!;
  };
  const waits = async <K extends string>(kind: K) => {
    await until(() => decisions.listOpen().some((d) => d.kind === kind), `a ${kind} waits`, 8000);
    return decisions.listOpen().find((d) => d.kind === kind)! as Extract<ReturnType<typeof decisions.listOpen>[number], { kind: K }>;
  };
  /** The agent that is answering now. */
  const agent = async (): Promise<FakeSession> => {
    await until(() => provider.sessions.some((x) => !x.closed && x.current !== null), "an agent works", 8000);
    return provider.sessions.find((x) => !x.closed && x.current !== null)!;
  };
  const commit = (at: FakeSession, file: string, text: string, message: string) => {
    writeFileSync(join(at.opts.cwd, file), text);
    runGit(at.opts.cwd, "add", "-A");
    runGit(at.opts.cwd, "commit", "-q", "-m", message);
    return runGit(at.opts.cwd, "rev-parse", "HEAD").trim();
  };
  const onHub = (branch: string) => runGit(bare, "rev-parse", branch).trim();
  return { ...s, bare, project, path, provider, runs, checklist, helpers, jira: fake, auto, make, rounds: () => rounds, restart, asked, change, pull, edit, says, last, state, waits, agent, commit, tip: onHub, decisions, look: () => auto.engine.look() };
}
