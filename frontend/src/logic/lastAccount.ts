import type { ProviderId } from "../../../shared/providers.ts";

const keyOf = (provider: ProviderId) => `z7:account:${provider}`;

/** The account picked last at a message box: the next new chat begins with it. Null = the usual one. One that was removed counts as none, the server sees to that. */
export function lastAccount(provider: ProviderId, storage: Pick<Storage, "getItem"> = localStorage): string | null {
  try {
    return storage.getItem(keyOf(provider));
  } catch {
    return null;
  }
}

export function rememberAccount(provider: ProviderId, account: string | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try {
    if (account === null) storage.removeItem(keyOf(provider));
    else storage.setItem(keyOf(provider), account);
  } catch (err) {
    console.error("could not remember the account", err); // this chat has it anyway
  }
}
