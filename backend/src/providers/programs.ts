import { freshWindowsPath } from "../lib/powershell.ts";
import { withVarsLine } from "../lib/shellLine.ts";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowIn } from "../../../shared/context.ts";
import { bareModel, effortText, modelId, type ModelOption, type ProviderId, providerOf, PROVIDERS, type ProviderView, type SetUpStep, setUpKey, type SetUpWhat, whoAnswers } from "../../../shared/providers.ts";
import type { SetupView } from "../../../shared/work.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { SettingsStore } from "../settings/store.ts";
import { soloModes } from "../skills/solo.ts";
import { takesTools } from "./others/programs.ts";
import type { Accounts } from "../accounts/accounts.ts";
import { CLAUDE_MODELS } from "./claude/models.ts";
import type { Terminals } from "../workspace/terminals.ts";
import { installStep } from "./install.ts";
import type { OtherId } from "./others/programs.ts";

/** What a program said about itself. */
export type Found = Omit<ProviderView, "id" | "on" | "modes" | "setUp">;

export interface AgentProgramsDeps {
  settings: Pick<SettingsStore, "get" | "update">;
  changes: Changes;
  /** Asks Claude Code who is signed in, and which version it is. */
  claude: () => Promise<{ status: SetupView["claude"]; version: string | null }>;
  /** The other ones. Left out = there is only Claude. */
  others?: { ids(): OtherId[]; look(id: OtherId): Promise<Found>; signIn(id: OtherId): string; /** It goes on when the user is signed in. */ signInStays?(id: OtherId): boolean };
  /** More than one sign-in for a program. Left out = none has. */
  accounts?: Pick<Accounts, "can" | "vars" | "look" | "lookAgain" | "keep" | "nameOf" | "of" | "mark">;
  /** Signs in to Claude. Null = Claude Code is not here. */
  claudeSignIn?: () => Promise<string | null>;
  /** Where the user installs and signs in. */
  terminals: Pick<Terminals, "run" | "closeOf">;
  /** How much models can have in view, as chats with them were told. */
  windows?: () => ReadonlyMap<string, number>;
  /** For tests. */
  signInLookMs?: number;
}

const CLAUDES: readonly ModelOption[] = CLAUDE_MODELS.map(({ id, label, efforts, context }) => ({ id, label, provider: "claude", efforts, context }));
/** In the command itself: the user's shell files are read before it, and could say something else. */
const withVars = (command: string, vars: Record<string, string>) => withVarsLine(command, vars);
const LOOKING: Found = { state: "looking", says: null, command: null, version: null, models: [] };

/** Those the user added to this one. Nobody knows how hard they can think. */
const own = (provider: ProviderId, all: readonly string[], known: readonly ModelOption[]): ModelOption[] =>
  all.filter((id) => providerOf(id) === provider && !known.some((m) => m.id === id)).map((id) => ({ id, label: bareModel(id), provider, efforts: [], own: true }));

/** The programs a chat can work with: what is here, who is signed in, which models there are, and what the user offers in chats. */
export class AgentPrograms {
  private readonly deps: AgentProgramsDeps;
  private claude: Promise<Found> | undefined;
  /** Kept until somebody wants to look again: each look starts the program. */
  private readonly looks = new Map<OtherId, { found: Found | null; done: Promise<Found> }>();

  constructor(deps: AgentProgramsDeps) {
    this.deps = deps;
  }

  claudesModels(): ModelOption[] {
    return [...CLAUDES];
  }

  /** `again` = look anew at what is installed and signed in. The others take a while: "looking" until it is known, and then the page is told. */
  async list(again = false): Promise<ProviderView[]> {
    if (again) {
      await freshWindowsPath();
      this.claude = undefined;
      this.deps.accounts?.lookAgain();
      for (const [id, look] of this.looks) if (look.found !== null) this.looks.delete(id);
    }
    this.claude ??= this.askClaude();
    const ids = this.deps.others?.ids() ?? [];
    for (const id of ids) this.look(id);
    const claude = await this.claude;
    // As it is now: one may have been found while Claude was asked, and that is told only once.
    const { otherPrograms: on, hiddenModels, ownModels } = this.deps.settings.get();
    const windows = this.deps.windows?.();
    const sized = (m: ModelOption): ModelOption => {
      const context = m.context ?? windowIn(m.id) ?? windows?.get(m.id);
      return context === undefined ? m : { ...m, context };
    };
    const view = (id: ProviderId, found: Found, more: Pick<ProviderView, "on" | "modes">): ProviderView => ({
      ...found,
      id,
      ...more,
      models: [...found.models, ...(found.state === "ready" ? own(id, ownModels, found.models) : [])].map(sized).map((m) => (hiddenModels.includes(m.id) ? { ...m, hidden: true } : m)),
      setUp: this.steps(id, found),
    });
    return [view("claude", claude, { on: true }), ...ids.map((id) => view(id, this.look(id).found ?? LOOKING, { on: on.includes(id), modes: soloModes(takesTools(id)) }))];
  }

  /** What chats and agents can use right now, as far as it is known. Those that are on are looked at, for the next time. */
  usable(): ModelOption[] {
    const { otherPrograms: on, hiddenModels, ownModels } = this.deps.settings.get();
    const ready = (this.deps.others?.ids() ?? []).filter((id) => on.includes(id)).flatMap((id) => {
      const { found } = this.look(id);
      return found?.state === "ready" ? [...found.models, ...own(id, ownModels, found.models)] : [];
    });
    return [...CLAUDES, ...own("claude", ownModels, CLAUDES), ...ready].map((m) => (hiddenModels.includes(m.id) ? { ...m, hidden: true } : m));
  }

  turn(id: ProviderId, on: boolean): void {
    if (id === "claude") {
      if (!on) throw new AppError("conflict", "Claude stays on: automations and the agents of your team work with it. You can pick another program in each chat.");
      return;
    }
    const { settings, changes } = this.deps;
    const others = settings.get().otherPrograms.filter((p) => p !== id);
    settings.update({ otherPrograms: on ? [...others, id] : others });
    changes.tell("providers");
  }

  /** What helps now: to install it, to sign in, or to sign in as somebody else. */
  private steps(id: ProviderId, { state, command }: Found): Partial<Record<SetUpWhat, SetUpStep>> {
    if (state === "looking") return {};
    // Claude Code comes with the app: when it is missing, the app itself is incomplete, and `command` says what to do.
    if (state === "missing") return { install: id === "claude" ? { ...installStep(id), ...(command ? { command } : {}), runs: false } : installStep(id) };
    // Nothing to run when it is Claude's and works, or when signing in would not help.
    const signIn = id === "claude" || state === "broken" ? command : this.deps.others!.signIn(id);
    // The user's own services have no sign-in.
    return !signIn ? {} : { "sign-in": { command: signIn, runs: true } };
  }

  /** Runs what `steps` offers, and nothing else. When it has ended, the program is looked at again, and offered once it is ready. */
  async setUp(id: ProviderId, what: SetUpWhat, cols: number, rows: number): Promise<{ id: string }> {
    const now = (await this.list()).find((p) => p.id === id);
    const step = now?.setUp[what];
    if (step === undefined) throw new AppError("conflict", `There is nothing to do for ${PROVIDERS[id]} right now. Press Check again to see how it is.`);
    if (!step.runs) throw new AppError("conflict", step.says ?? `Run this in ${step.shell === "powershell" ? "PowerShell" : "a terminal of your own"}, then press Check again: ${step.command}`);
    // An empty folder: some of them look at the one they are started in.
    const folder = join(tmpdir(), "z7-code", "set-up");
    mkdirSync(folder, { recursive: true });
    const { id: terminal, ended } = await this.deps.terminals.run(setUpKey(id), step.command, folder, cols, rows);
    if (what === "sign-in") this.endWhenSignedIn(id, this.deps.accounts?.of(null, id), setUpKey(id), ended);
    void ended.then(() => this.lookAgain(id, now?.state !== "ready")).catch((err: unknown) => console.error(`${id} could not be looked at again`, err));
    return { id: terminal };
  }

  /** Signs in to one of the accounts, in a terminal like the others. */
  async signInTo(id: ProviderId, account: string, cols: number, rows: number): Promise<{ id: string }> {
    const { accounts, terminals } = this.deps;
    if (!accounts?.can(id)) throw new AppError("conflict", `${PROVIDERS[id]} can only have one account on a computer.`);
    accounts.nameOf(id, account); // refuses what is no account
    const command = id === "claude" ? await this.deps.claudeSignIn?.() : (this.deps.others?.signIn(id) ?? null);
    if (command == null) throw new AppError("conflict", `${PROVIDERS[id]} is not on this computer. Install it first.`);
    const folder = join(tmpdir(), "z7-code", "set-up");
    mkdirSync(folder, { recursive: true });
    const { id: terminal, ended } = await terminals.run(setUpKey(id, account), withVars(command, accounts.vars(id, account)), folder, cols, rows);
    this.endWhenSignedIn(id, account, setUpKey(id, account), ended);
    void ended
      .then(async () => {
        await accounts.look(id, account);
        await accounts.keep(id, account);
        this.moved(id);
      })
      .catch((err: unknown) => console.error(`the ${id} account could not be looked at again`, err instanceof Error ? err.message : ""));
    return { id: terminal };
  }

  /** Some are a chat of their own once the user is signed in. They would stand there for ever. */
  private endWhenSignedIn(id: ProviderId, account: string | undefined, key: string, ended: Promise<unknown>): void {
    const { accounts, others, terminals, signInLookMs: every = 1_500 } = this.deps;
    if (id === "claude" || !accounts || account === undefined || !others?.signInStays?.(id)) return;
    let over = false;
    void ended.then(() => (over = true));
    const wait = () => new Promise((r) => setTimeout(r, every).unref());
    void (async () => {
      const before = await accounts.mark(id, account);
      while (!over) {
        await wait();
        const now = await accounts.mark(id, account);
        if (over || now === null || now === before) continue;
        // It writes down what was picked right after.
        await wait();
        if (!over) await terminals.closeOf(key);
        return;
      }
    })().catch((err: unknown) => console.error(`the sign-in of ${id} could not be watched`, err instanceof Error ? err.message : ""));
  }

  /** The usual account is another one, or is signed in now. */
  moved(id: ProviderId): void {
    if (id === "claude") this.claude = undefined;
    else this.looks.delete(id);
    this.deps.changes.tell("providers");
  }

  private async lookAgain(id: ProviderId, turnOn: boolean): Promise<void> {
    await freshWindowsPath();
    this.deps.accounts?.lookAgain(id);
    // OpenCode also runs the user's own services.
    if (id === "opencode" || id === "api") this.looks.delete(id === "api" ? "opencode" : "api");
    this.moved(id);
    // One that was ready and off was turned off by the user.
    if (id === "claude" || !turnOn) return;
    const { state } = await this.look(id).done;
    if (state === "ready" && !this.deps.settings.get().otherPrograms.includes(id)) this.turn(id, true);
  }

  show(models: readonly string[], on: boolean): void {
    const { settings, changes } = this.deps;
    const others = settings.get().hiddenModels.filter((m) => !models.includes(m));
    settings.update({ hiddenModels: on ? others : [...others, ...models] });
    changes.tell("providers");
  }

  async ownModel(provider: ProviderId, name: string, on: boolean): Promise<void> {
    const { settings, changes } = this.deps;
    const id = modelId(provider, name.trim());
    const all = settings.get().ownModels;
    if (on) {
      if (name.trim() === "") throw new AppError("bad_request", "Type the name of a model.");
      if (/\s/.test(name.trim()) || name.length > 200 || providerOf(id) !== provider) throw new AppError("bad_request", "That can't be the name of a model. Copy it from the list of its maker, without spaces.");
      if ((await this.list()).find((p) => p.id === provider)?.models.some((m) => m.id === id)) throw new AppError("conflict", "That model is in the list already.");
    }
    const others = all.filter((m) => m !== id);
    settings.update(on ? { ownModels: [...others, id] } : { ownModels: others, hiddenModels: settings.get().hiddenModels.filter((m) => m !== id) });
    changes.tell("providers");
  }

  /** Refuses what no chat can be given: a program that is off, a model nobody knows, or an effort it doesn't have. */
  async check(model: string, effort: string | null): Promise<void> {
    const provider = providerOf(model);
    const name = PROVIDERS[provider];
    const known = (await this.modelsOf(provider, name)).find((m) => m.id === model);
    if (!known && provider === "api") throw new AppError("bad_request", `“${whoAnswers(model)}” is no longer among your API models. Pick another model for this chat, or add it in Settings, Providers.`);
    if (!known) throw new AppError("bad_request", `${name} has no model “${bareModel(model)}” here. Pick one from the list.`);
    if (effort !== null && !known.efforts.includes(effort)) throw new AppError("bad_request", `${known.label} can't work with the effort “${effortText(effort)}”. Pick another one from the list.`);
  }

  private async modelsOf(provider: ProviderId, name: string): Promise<readonly ModelOption[]> {
    const mine = (found: readonly ModelOption[]) => [...found, ...own(provider, this.deps.settings.get().ownModels, found)];
    if (provider === "claude") return mine(CLAUDES);
    if (!this.deps.others?.ids().includes(provider)) return [];
    const on = this.deps.settings.get().otherPrograms.includes(provider);
    if (provider === "api" && !on) return []; // It has no switch: it is off when nothing is added.
    if (!on) throw new AppError("conflict", `${name} is switched off. Turn it on in Settings, under Providers.`);
    const { state, says, command, models } = await this.look(provider).done;
    if (state === "ready") return mine(models);
    if (provider === "api" && state === "broken" && says) throw new AppError("conflict", `Your API models can't be used now. ${says}`);
    const what = { missing: "is not on this computer", "signed-out": "is not signed in", broken: "does not work right now", looking: "is still being looked at" }[state];
    throw new AppError("conflict", `${provider === "api" ? "OpenCode, which runs your API models," : name} ${what}.${says ? ` ${says}` : ""}${command ? " Set it up in Settings, under Providers." : ""}`);
  }

  private look(id: OtherId) {
    let look = this.looks.get(id);
    if (!look) {
      const mine: { found: Found | null; done: Promise<Found> } = {
        found: null,
        done: this.deps.others!.look(id).then(
          (found) => this.keep(mine, found),
          (err: unknown) => {
            console.error(`${id} could not be looked at`, err);
            return this.keep(mine, { ...LOOKING, state: "broken", says: "It could not be started. Press Check again." });
          },
        ),
      };
      this.looks.set(id, (look = mine));
    }
    return look;
  }
  private keep(look: { found: Found | null }, found: Found): Found {
    look.found = found;
    this.deps.changes.tell("providers");
    return found;
  }

  private async askClaude(): Promise<Found> {
    const { status, version } = await this.deps.claude();
    const command = status.state === "ok" ? null : status.command;
    const [state, says] = ({ ok: ["ready", null], "signed-out": ["signed-out", null], missing: ["missing", null], unknown: ["broken", "It didn't say who is signed in. Sign in again."] } as const)[status.state];
    return { state, says: status.state === "ok" ? status.name : says, command, version, models: CLAUDES };
  }
}
