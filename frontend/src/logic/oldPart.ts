const KEY = "z7:reloaded";
/** Whoever just did it and still lacks the part is told instead. */
const AGAIN_MS = 60_000;

/**
 * A part of the app did not come. After an update its file is gone, and only the new app can open the page: true = load
 * that now. Not without a server, which would leave nothing on the screen.
 */
export async function shouldReload(isThere: () => Promise<boolean>, store: Pick<Storage, "getItem" | "setItem">, now: number): Promise<boolean> {
  try {
    if (now - Number(store.getItem(KEY) ?? 0) < AGAIN_MS) return false;
    if (!(await isThere().catch(() => false))) return false;
    store.setItem(KEY, String(now));
    return true;
  } catch {
    // Not written down, it could go round for ever.
    return false;
  }
}
