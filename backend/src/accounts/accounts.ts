import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { accountName, type AccountView, MAIN_ACCOUNT } from "../../../shared/accounts.ts";
import { type ProviderId, providerOf, PROVIDERS } from "../../../shared/providers.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { accountsOf } from "../lib/lock.ts";
import { sealFor, unsealFrom } from "../lib/keychain.ts";
import type { SettingsStore } from "../settings/store.ts";
import { claudeAs, hasOwn, HOMES, link, readJson, sameServers, writeJson, writePrivate } from "./homes.ts";
import { Everywhere } from "./everywhere.ts";
import { claudes, type SignIn, SignIns } from "./signIns.ts";

/** While a chat works, its program makes the sign-in new now and then. */
const KEEP_EVERY_MS = 5 * 60_000;
/** Claude Code makes a sign-in new in its last five minutes. So one of ours looks in that time, before several chats do it at once. */
const RENEW_EVERY_MS = 4 * 60_000;
const SOON_MS = 5 * 60_000;
/** A message waits this long at most. */
const RENEW_WAIT_MS = 20_000;
const readText = (text: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return null;
  }
};
const SECOND_LOOK_MS = 1_500;
const ID = /^[a-z0-9-]{4,40}$/;

export interface AccountsDeps {
  /** Holds the kept copies: agents can't read or write in there. */
  dataDir: string;
  /** Opens them. */
  keyFile: string;
  settings: Pick<SettingsStore, "get" | "update">;
  store: Pick<ChatStore, "getThread" | "limitedChats">;
  changes: Changes;
  /** Asks Claude Code who is signed in. Nothing is said to Claude. */
  status: (env: NodeJS.ProcessEnv) => Promise<{ signedIn: boolean; who: string | null }>;
  security?: string | undefined;
  env?: NodeJS.ProcessEnv;
  signIns?: SignIns;
  settlesMs?: number;
}

interface Seen {
  state: AccountView["state"];
  who: string | null;
  /** Its copy can't help either. */
  ended?: boolean;
}
interface Copy {
  stamp: number;
  text: string;
  at: string;
  /** Which account of Claude it is of. Someone may have signed in with another one since. */
  account?: string | null;
}

/**
 * The accounts of each program. Nothing is ever swapped: every account but the computer's own has a folder with its own
 * sign-in (`homes.ts`), and a chat's program is told which one to use. Which there are stands in the app's folder.
 */
export class Accounts {
  private readonly deps: AccountsDeps;
  private readonly env: NodeJS.ProcessEnv;
  private readonly root: string;
  private readonly signIns: SignIns;
  private readonly everywhere: Everywhere;
  private readonly turns = new KeyedLock();
  private readonly seen = new Map<string, Seen>();
  private readonly keptAt = new Map<string, number>();
  /** An account is about to be removed: does a chat work with it? */
  isAtWork: (provider: ProviderId, id: string) => boolean = () => false;
  /** These chats have another account now. */
  onMove: (threadIds: string[]) => void = () => {};
  /** Ends a sign-in that is still going on. */
  endSignIn: (provider: ProviderId, id: string) => Promise<void> = async () => {};
  /** Percent used, by account; only Claude says it. */
  used: (id: string) => AccountView["used"] = () => [];
  /** Has Claude asked something that costs nothing, so that a sign-in it refuses is emptied. Never rejects. */
  tryOut: (id: string) => Promise<void> = async () => {};

  constructor(deps: AccountsDeps) {
    this.deps = deps;
    this.env = deps.env ?? process.env;
    // Beside the app's folder: programs have to write in there, and in the app's nobody can.
    this.root = accountsOf(deps.dataDir);
    this.signIns = deps.signIns ?? new SignIns({ security: deps.security, env: this.env });
    this.everywhere = new Everywhere({ signIns: this.signIns, env: this.env, root: this.root, ...(deps.settlesMs === undefined ? {} : { settlesMs: deps.settlesMs }) });
  }

  can(provider: ProviderId): boolean {
    return HOMES[provider] !== undefined;
  }

  // ---------- which one ----------

  /** Which one a chat uses; without a chat, the usual one. One that was removed counts as none. */
  of(threadId: string | null, provider: ProviderId = "claude"): string {
    if (!this.can(provider)) return MAIN_ACCOUNT;
    let thread = threadId === null ? null : this.deps.store.getThread(threadId);
    if (thread?.partOf) thread = this.deps.store.getThread(thread.partOf) ?? thread;
    if (thread?.account && this.has(provider, thread.account)) return thread.account;
    const usual = this.deps.settings.get().usualAccounts[provider];
    return usual !== undefined && this.has(provider, usual) ? usual : MAIN_ACCOUNT;
  }

  /** What a program is told so that it uses this account. Nothing for the computer's own. */
  vars(provider: ProviderId, id: string): Record<string, string> {
    return id === MAIN_ACCOUNT || !this.can(provider) ? {} : HOMES[provider]!.vars(this.folderOf(provider, id), this.usualFolder(provider));
  }

  /** Where the program keeps its things without us. */
  usualFolder(provider: ProviderId): string {
    return HOMES[provider]?.usual(this.env) ?? "";
  }

  /** Where it keeps its things; null = where it always does. */
  folder(provider: ProviderId, id: string): string | null {
    return id === MAIN_ACCOUNT || !this.can(provider) ? null : this.folderOf(provider, id);
  }

  /**
   * Before a program starts with it: its folder is complete, a lost sign-in comes back from the copy, and a good one is
   * kept. Never fails: without a sign-in the program itself says what to do.
   */
  async ready(provider: ProviderId, id: string, closed: readonly string[] = []): Promise<void> {
    if (!this.can(provider)) return;
    try {
      this.complete(provider, id, closed);
      if (provider === "claude") {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([this.freshen(id), new Promise((r) => (timer = setTimeout(r, RENEW_WAIT_MS)))]).finally(() => clearTimeout(timer));
      }
      let now = await this.signIns.read(provider, this.folder(provider, id));
      // The computer's own one may be signed out on purpose, in a terminal.
      // One that Claude refused stays empty: its copy would be refused again, at every message.
      const lost = () => !now?.usable && !now?.ended && id !== MAIN_ACCOUNT && this.copyOf(provider, id) !== null;
      if (lost() && (await this.signIns.isThere(provider, this.folder(provider, id)))) {
        // Another chat's program may be writing a new one right now.
        await new Promise((r) => setTimeout(r, SECOND_LOOK_MS));
        now = await this.signIns.read(provider, this.folder(provider, id));
      }
      if (lost()) await this.putBack(provider, id);
      else await this.keep(provider, id);
    } catch (err) {
      console.error(`the ${provider} account ${id} could not be made ready`, wordsOf(err));
    }
  }

  /** The account the program of a chat was started with: it keeps that until the next answer. */
  private readonly started = new Map<string, { provider: ProviderId; id: string }>();
  began(threadId: string, provider: ProviderId, id: string): void {
    this.started.set(threadId, { provider, id });
  }
  /** Of a chat that is answering. */
  at(threadId: string, provider: ProviderId = "claude"): string {
    const s = this.started.get(threadId);
    return s?.provider === provider ? s.id : this.of(threadId, provider);
  }

  /** Changes with each new sign-in, not when the program only renews it. Null = nobody is signed in. */
  async mark(provider: ProviderId, id: string): Promise<string | null> {
    const now = this.can(provider) ? await this.signIns.read(provider, this.folder(provider, id)) : null;
    if (!now?.usable) return null;
    const lasting = readText(now.text)?.refresh_token;
    return createHash("sha256").update(typeof lasting === "string" ? lasting : now.text).digest("hex");
  }

  // ---------- the copies ----------

  /** Keeps the sign-in as it is now, when it works and is newer than the copy. An empty or old one never takes the place of a good one. */
  keep(provider: ProviderId, id: string): Promise<void> {
    return this.turns.run(`${provider}/${id}`, async () => {
      this.keptAt.set(`${provider}/${id}`, Date.now());
      // Removed meanwhile.
      if (!this.has(provider, id)) return;
      const now = await this.signIns.read(provider, this.folder(provider, id));
      if (!now?.usable) return;
      const before = this.copyOf(provider, id);
      if (before !== null && (before.text === now.text || before.stamp > now.stamp)) return;
      this.writeCopy(provider, id, now);
      this.deps.changes.tell("providers");
    });
  }
  /** After an answer. Cheap when it was done a moment ago. */
  keepSoon(provider: ProviderId, id: string): void {
    if (!this.can(provider) || Date.now() - (this.keptAt.get(`${provider}/${id}`) ?? 0) < KEEP_EVERY_MS) return;
    this.keep(provider, id).catch((err: unknown) => console.error(`the ${provider} sign-in could not be kept`, wordsOf(err)));
  }

  private readonly freshening = new Map<string, Promise<void>>();
  /**
   * The newest sign-in of this account, from wherever on this computer it is (`everywhere.ts`), and made new when it runs
   * out soon. Whoever comes meanwhile waits for the same one.
   */
  private freshen(id: string, asks = true): Promise<void> {
    const going = this.freshening.get(id);
    if (going) return going;
    const work = (async () => {
      const folder = this.folder("claude", id);
      const read = () => this.signIns.read("claude", folder);
      const level = async () => {
        const copy = this.copyOf("claude", id);
        // Of the computer's own only when it is surely of the same account.
        const fits = copy !== null && (copy.account ?? (id === MAIN_ACCOUNT ? null : this.everywhere.whoAt(folder))) === this.everywhere.whoAt(folder);
        return this.everywhere.level(folder, fits ? claudes(copy.text) : null);
      };
      const isOld = (now: SignIn | null) => now?.usable === true && now.stamp < Date.now() + SOON_MS;
      let changed = await level();
      if (asks && isOld(await read()))
        await this.everywhere.alone(folder, async () => {
          // Another copy of the app may have done it while this one waited.
          await level();
          if (!isOld(await read())) return;
          await this.tryOut(id);
          await this.keep("claude", id);
          await level();
          changed = true;
        });
      if (changed) await this.keep("claude", id);
    })().finally(() => this.freshening.delete(id));
    this.freshening.set(id, work);
    return work;
  }

  /** Claude Code makes the sign-ins new that run out, and all places of the account and the copy follow. Never rejects. */
  async renew(): Promise<void> {
    for (const id of this.ids("claude")) {
      try {
        const before = this.seen.get(`claude/${id}`)?.state;
        await this.freshen(id, !this.isAtWork("claude", id));
        const usable = (await this.signIns.read("claude", this.folder("claude", id)))?.usable === true;
        if (usable ? before === "signed-out" : before !== "signed-out") await this.look("claude", id);
      } catch (err) {
        console.error(`the claude account ${id} could not be renewed`, wordsOf(err));
      }
    }
  }
  private renewing: NodeJS.Timeout | undefined;
  start(): void {
    const again = () => {
      this.renewing = setTimeout(() => void this.renew().then(() => this.renewing && again()), RENEW_EVERY_MS);
      this.renewing.unref();
    };
    again();
    try {
      this.everywhere.register();
    } catch (err) {
      console.error("other copies of the app can't find the accounts of this one", wordsOf(err));
    }
    void this.renew();
  }
  stop(): void {
    clearTimeout(this.renewing);
    this.renewing = undefined;
  }

  async putBack(provider: ProviderId, id: string): Promise<void> {
    this.mustHave(provider, id);
    await this.turns.run(`${provider}/${id}`, async () => {
      const copy = this.copyOf(provider, id);
      if (copy === null) throw new AppError("not_found", "There is no copy of this sign-in. Sign in again.");
      const now = await this.signIns.read(provider, this.folder(provider, id));
      if (now?.usable) throw new AppError("conflict", "This account is signed in, so nothing was changed.");
      await this.signIns.write(provider, this.folder(provider, id), copy.text);
    });
    await this.look(provider, id);
  }

  private copyFile = (provider: ProviderId, id: string) => join(this.deps.dataDir, "sign-ins", `${provider}-${id}`);
  private copyOf(provider: ProviderId, id: string): Copy | null {
    try {
      const text = unsealFrom(this.deps.keyFile, `${provider}/${id}`, readFileSync(this.copyFile(provider, id), "utf8"));
      return text === null ? null : (JSON.parse(text) as Copy);
    } catch {
      return null;
    }
  }
  private writeCopy(provider: ProviderId, id: string, { stamp, text }: SignIn): void {
    writePrivate(this.copyFile(provider, id), sealFor(this.deps.keyFile, `${provider}/${id}`, JSON.stringify({ stamp, text, at: new Date().toISOString(), account: provider === "claude" ? this.everywhere.whoAt(this.folder(provider, id)) : null } satisfies Copy)));
  }

  // ---------- what the user does ----------

  list(provider: ProviderId): AccountView[] | null {
    if (!this.can(provider)) return null;
    const usual = this.of(null, provider);
    return this.ids(provider).map((id) => {
      const seen = this.seen.get(`${provider}/${id}`);
      if (seen === undefined) void this.look(provider, id);
      const { name, who } = this.noteOf(provider, id);
      const copy = this.copyOf(provider, id);
      const state = seen?.state ?? "looking";
      return { id, name, who: seen?.who ?? who, state, usual: id === usual, kept: copy?.at ?? null, canPutBack: copy !== null && state === "signed-out" && !seen?.ended, used: provider === "claude" ? this.used(id) : [] };
    });
  }

  add(provider: ProviderId): { id: string } {
    if (!this.can(provider)) throw new AppError("conflict", `${PROVIDERS[provider]} can only have one account on a computer.`);
    const id = randomUUID().slice(0, 8);
    this.note(provider, id, { name: null, who: null });
    this.complete(provider, id);
    this.deps.changes.tell("providers");
    return { id };
  }

  rename(provider: ProviderId, id: string, name: string): void {
    this.mustHave(provider, id);
    if (name.trim().length > 60) throw new AppError("bad_request", "This name is too long. Use at most 60 letters.");
    this.note(provider, id, { ...this.noteOf(provider, id), name: name.trim() || null });
    this.deps.changes.tell("providers");
  }

  async remove(provider: ProviderId, id: string): Promise<void> {
    this.mustHave(provider, id);
    if (id === MAIN_ACCOUNT) throw new AppError("conflict", "This is the sign-in of this computer. It can't be removed here.");
    if (this.isAtWork(provider, id)) throw new AppError("conflict", "A chat is working with this account. Wait until it is done or stop it, then remove the account.");
    await this.endSignIn(provider, id);
    const moved = this.movedBy(provider);
    await this.turns.run(`${provider}/${id}`, async () => {
      const folder = this.folderOf(provider, id);
      await this.signIns.drop(provider, folder);
      rmSync(this.noteFile(provider, id), { force: true });
      rmSync(this.copyFile(provider, id), { force: true });
      // Links go, what they lead to stays. What is only in there is kept.
      if (hasOwn(HOMES[provider]!, folder)) {
        mkdirSync(join(this.root, "removed"), { recursive: true });
        renameSync(folder, join(this.root, "removed", `${provider}-${id}`));
      } else rmSync(folder, { recursive: true, force: true });
    });
    this.seen.delete(`${provider}/${id}`);
    this.deps.changes.tell("providers");
    this.onMove(moved());
  }

  /** All chats without one of their own. */
  async use(provider: ProviderId, id: string): Promise<void> {
    this.mustHave(provider, id);
    await this.keepBoth(provider, this.of(null, provider), id);
    const { settings, changes } = this.deps;
    const moved = this.movedBy(provider);
    settings.update({ usualAccounts: { ...settings.get().usualAccounts, [provider]: id } });
    changes.tell("providers");
    this.onMove(moved());
  }

  /** Call it before a change, and what it gives back after it: the chats a limit stopped, with their parts, that have another account since. */
  private movedBy(provider: ProviderId): () => string[] {
    const before = this.deps.store.limitedChats().filter((t) => providerOf(t.model) === provider).map((t) => ({ id: t.id, had: this.of(t.id, provider) }));
    return () => before.filter((t) => this.of(t.id, provider) !== t.had).map((t) => t.id);
  }

  /** For one chat. The one it leaves is kept, the one it takes is complete. */
  async move(threadId: string, to: string | null, set: () => void): Promise<void> {
    const provider = providerOf(this.deps.store.getThread(threadId)?.model ?? "");
    if (to !== null) this.mustHave(provider, to);
    await this.keepBoth(provider, this.of(threadId, provider), to ?? this.of(null, provider));
    const moved = this.movedBy(provider);
    set();
    this.onMove(moved());
  }
  private async keepBoth(provider: ProviderId, from: string, to: string): Promise<void> {
    if (from === to) return;
    await this.keep(provider, from).catch((err: unknown) => console.error(`the ${provider} sign-in could not be kept`, wordsOf(err)));
    await this.ready(provider, to);
  }

  /** Asks again who is signed in. Never rejects. */
  async look(provider: ProviderId, id: string): Promise<void> {
    const key = `${provider}/${id}`;
    if (!this.seen.has(key)) this.seen.set(key, { state: "looking", who: null });
    let seen: Seen = { state: "signed-out", who: null };
    try {
      if (provider === "claude") {
        // Emptied by Claude, but maybe another place has a good one. Not while that is being found out: this is asked then too.
        if (!this.freshening.has(id) && (await this.signIns.read(provider, this.folder(provider, id)))?.ended) await this.freshen(id);
        const { signedIn, who } = await this.deps.status(claudeAs(this.env, this.vars(provider, id)));
        const ended = id !== MAIN_ACCOUNT && ((await this.signIns.read(provider, this.folder(provider, id)))?.ended ?? false);
        seen = { state: signedIn && !ended ? "ready" : "signed-out", who, ended };
      } else {
        const now = await this.signIns.read(provider, this.folder(provider, id));
        seen = { state: now?.usable ? "ready" : "signed-out", who: now?.who ?? null };
      }
    } catch (err) {
      console.error(`the ${provider} account ${id} could not be looked at`, wordsOf(err));
    }
    if (!this.has(provider, id)) {
      // Removed meanwhile: a sign-in that ended after that must not stay behind.
      this.seen.delete(key);
      await this.signIns.drop(provider, this.folderOf(provider, id)).catch(() => {});
      return;
    }
    this.seen.set(key, seen);
    const note = this.noteOf(provider, id);
    if (seen.who !== null && seen.who !== note.who) this.note(provider, id, { ...note, who: seen.who });
    this.deps.changes.tell("providers");
  }
  /** Of every account of this program. */
  lookAgain(provider?: ProviderId): void {
    for (const key of [...this.seen.keys()]) if (provider === undefined || key.startsWith(`${provider}/`)) this.seen.delete(key);
  }

  // ---------- from the script `claude-account` ----------

  /** How many it has that are not here yet. Only names and addresses are read. */
  found(): number {
    return this.ofScript().length;
  }
  /** `failed` = Claude no longer takes the saved sign-in. The account is here all the same, with its name: signing in to it is one press. */
  async bringOver(): Promise<{ brought: number; failed: string[] }> {
    const failed: string[] = [];
    let brought = 0;
    for (const { name, identity, who } of this.ofScript()) {
      const kept = await this.signIns.ofScript(name);
      const { id } = this.add("claude");
      const folder = this.folderOf("claude", id);
      this.note("claude", id, { name, who });
      writeJson(join(folder, ".claude.json"), { ...readJson(join(folder, ".claude.json")), ...identity, hasCompletedOnboarding: true });
      if (kept?.usable) await this.signIns.write("claude", folder, kept.text);
      await this.look("claude", id);
      const isReady = () => this.seen.get(`claude/${id}`)?.state === "ready";
      // Claude Code calls every sign-in good that is there. Whether Claude still takes it shows only when it is used.
      if (isReady()) {
        await this.tryOut(id);
        await this.look("claude", id);
      }
      if (isReady()) {
        await this.keep("claude", id);
        brought += 1;
      } else failed.push(name);
    }
    return { brought, failed };
  }
  private ofScript(): { name: string; identity: Record<string, unknown>; who: string | null }[] {
    const folder = join(this.env.HOME || homedir(), ".claude-accounts");
    if (!existsSync(folder)) return [];
    const mailOf = (raw: Record<string, unknown> | null) => {
      const mail = (raw?.oauthAccount as { emailAddress?: unknown } | undefined)?.emailAddress;
      return typeof mail === "string" ? mail : null;
    };
    // The one that is active there is the computer's own: used from two places, one would sign the other out.
    const here = new Set([mailOf(readJson(join(this.env.HOME || homedir(), ".claude.json"))), ...this.ids("claude").map((id) => this.noteOf("claude", id).who)]);
    return readdirSync(folder)
      .filter((f) => /^[\w.-]+\.json$/.test(f))
      .flatMap((f) => {
        const raw = readJson(join(folder, f));
        const who = mailOf(raw);
        return raw === null || who === null || here.has(who) ? [] : [{ name: f.slice(0, -5), identity: { oauthAccount: raw.oauthAccount, ...(raw.userID === undefined ? {} : { userID: raw.userID }) }, who }];
      });
  }

  // ---------- small things ----------

  private ids(provider: ProviderId): string[] {
    const at = join(this.deps.dataDir, "accounts", provider);
    const ids = existsSync(at) ? readdirSync(at).flatMap((n) => (n.endsWith(".json") && ID.test(n.slice(0, -5)) && n !== `${MAIN_ACCOUNT}.json` ? [n.slice(0, -5)] : [])) : [];
    const made = (id: string) => String(readJson(this.noteFile(provider, id))?.madeAt ?? "");
    return [MAIN_ACCOUNT, ...ids.sort((a, b) => made(a).localeCompare(made(b)))];
  }
  has(provider: ProviderId, id: string): boolean {
    return id === MAIN_ACCOUNT || (ID.test(id) && existsSync(this.noteFile(provider, id)));
  }
  private mustHave(provider: ProviderId, id: string): void {
    if (!this.can(provider) || !this.has(provider, id)) throw new AppError("not_found", "This account is not there any more. Pick another one.");
  }
  private folderOf(provider: ProviderId, id: string): string {
    if (!ID.test(id)) throw new Error(`not an account: ${id}`);
    return join(this.root, provider, id);
  }
  /** In the app's folder, where no agent writes. */
  private noteFile(provider: ProviderId, id: string): string {
    if (!ID.test(id)) throw new Error(`not an account: ${id}`);
    return join(this.deps.dataDir, "accounts", provider, `${id}.json`);
  }
  private noteOf(provider: ProviderId, id: string): { name: string | null; who: string | null } {
    const raw = readJson(this.noteFile(provider, id));
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    return { name: text(raw?.name), who: text(raw?.who) };
  }
  private note(provider: ProviderId, id: string, value: { name: string | null; who: string | null }): void {
    writeJson(this.noteFile(provider, id), { madeAt: readJson(this.noteFile(provider, id))?.madeAt ?? new Date().toISOString(), ...value });
  }
  private complete(provider: ProviderId, id: string, closed: readonly string[] = []): void {
    if (id === MAIN_ACCOUNT) return;
    const folder = this.folderOf(provider, id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const usual = this.usualFolder(provider);
    mkdirSync(usual, { recursive: true });
    link(HOMES[provider]!, folder, usual, closed);
    if (provider === "claude") sameServers(folder, this.env);
  }

  /** Null = there is only one, so nobody has to be told. */
  titleOf(provider: ProviderId, id: string): string | null {
    return this.can(provider) && this.ids(provider).length > 1 ? this.nameOf(provider, id) : null;
  }

  /** Refuses what is no account. */
  nameOf(provider: ProviderId, id: string): string {
    this.mustHave(provider, id);
    return accountName({ id, ...this.noteOf(provider, id) });
  }
}

/** Never the whole thing: what a program printed can hold a sign-in. */
const wordsOf = (err: unknown) => (err instanceof Error ? err.message : "unknown");
