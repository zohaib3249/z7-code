// More than one sign-in for the same program. Types and small helpers, for both sides.
import type { ProviderId } from "./providers.ts";

/** The sign-in this computer has anyway, which the program uses in a terminal too. */
export const MAIN_ACCOUNT = "main";

export interface AccountView {
  id: string;
  /** Given by the user. Null = none. */
  name: string | null;
  /** Who is signed in, as far as the program says. */
  who: string | null;
  state: "ready" | "signed-out" | "looking";
  /** Chats use it when they have none of their own. */
  usual: boolean;
  /** When its sign-in was last kept as a copy. */
  kept: string | null;
  /** The copy can be put back: the sign-in itself is gone. */
  canPutBack: boolean;
  /** Percent used of its limits, as far as known. */
  used: { id: string; name: string; percent: number }[];
}

export const accountName = ({ id, name, who }: Pick<AccountView, "id" | "name" | "who">): string => name ?? who ?? (id === MAIN_ACCOUNT ? "This computer’s sign-in" : "New account");

export interface AccountMethods {
  /** Null = this program can only have one. Asks anew how much is used, at most every few minutes. */
  "accounts.list": { params: { provider: ProviderId }; result: { accounts: AccountView[] | null; /** Accounts of the script `claude-account` that can be brought over. */ found: number } };
  /** Makes an empty one; `providers.setUp` with it signs in. */
  "accounts.add": { params: { provider: ProviderId }; result: { id: string } };
  "accounts.rename": { params: { provider: ProviderId; id: string; name: string }; result: Record<string, never> };
  "accounts.remove": { params: { provider: ProviderId; id: string }; result: Record<string, never> };
  /** Every chat that has none of its own uses this one from its next message on. */
  "accounts.use": { params: { provider: ProviderId; id: string }; result: Record<string, never> };
  /** Puts the kept copy of the sign-in back. */
  "accounts.putBack": { params: { provider: ProviderId; id: string }; result: Record<string, never> };
  /** Brings over those of the script `claude-account`. `failed` = names that are here too, but have to sign in: theirs is too old, or Claude refused it. */
  "accounts.bringOver": { params: Record<string, never>; result: { brought: number; failed: string[] } };
  /** This chat uses it from its next message on. Null = the usual one. */
  "thread.account": { params: { threadId: string; account: string | null }; result: Record<string, never> };
}
