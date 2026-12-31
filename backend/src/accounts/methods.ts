import type { ProviderId } from "../../../shared/providers.ts";
import { PROVIDER_IDS } from "../../../shared/providers.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Accounts } from "./accounts.ts";

const RELOAD_MESSAGE = "The page sent something the server could not read. Reload the page and try again.";

export interface AccountMethodDeps {
  store: ChatStore;
  /** Asks Claude how much of an account is used, unless it was asked a moment ago. */
  usedNow: (id: string) => void;
  /** Another account is the usual one of this program. */
  moved: (provider: ProviderId) => void;
}

/** All of it is only for the page: an agent must not pick whose account it works with. */
export function registerAccountMethods(registry: MethodRegistry, accounts: Accounts, { store, usedNow, moved }: AccountMethodDeps): void {
  const which = (params: unknown): [ProviderId, string] => {
    const { provider, id } = fields(params);
    return [providerIn(provider), textOf(id, 60)];
  };
  registry.register("accounts.list", (p) => {
    const provider = providerIn(fields(p).provider);
    const all = accounts.list(provider);
    if (provider === "claude" && all !== null && all.length > 1) for (const a of all) if (a.state === "ready") usedNow(a.id);
    return { accounts: all, found: provider === "claude" ? accounts.found() : 0 };
  }, { pageOnly: true });
  registry.register("accounts.add", (p) => accounts.add(providerIn(fields(p).provider)), { pageOnly: true });
  registry.register("accounts.rename", (p) => {
    const { name } = fields(p);
    if (typeof name !== "string") throw new AppError("bad_request", RELOAD_MESSAGE);
    accounts.rename(...which(p), name);
    return {};
  }, { pageOnly: true });
  registry.register("accounts.remove", async (p) => {
    const [provider, id] = which(p);
    await accounts.remove(provider, id);
    moved(provider);
    return {};
  }, { pageOnly: true });
  registry.register("accounts.use", async (p) => {
    const [provider, id] = which(p);
    await accounts.use(provider, id);
    moved(provider);
    return {};
  }, { pageOnly: true });
  registry.register("accounts.putBack", async (p) => {
    const [provider, id] = which(p);
    await accounts.putBack(provider, id);
    moved(provider);
    return {};
  }, { pageOnly: true });
  registry.register("accounts.bringOver", () => accounts.bringOver(), { pageOnly: true });
  registry.register("thread.account", async (p) => {
    const { threadId, account } = fields(p);
    const id = textOf(threadId, 200);
    const to = account === null ? null : textOf(account, 60);
    if (!store.getThread(id)) throw threadNotFound();
    await accounts.move(id, to, () => {
      store.setAccount(id, to);
      // The limit was the other account's: the next message is tried at once.
      store.forgetLimit(id);
    });
    return {};
  }, { pageOnly: true });
}

function providerIn(value: unknown): ProviderId {
  if (!PROVIDER_IDS.includes(value as ProviderId)) throw new AppError("bad_request", RELOAD_MESSAGE);
  return value as ProviderId;
}
