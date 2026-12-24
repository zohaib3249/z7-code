const OLD = "nodiens:";

/** What the browser kept before the app got its name (colours, sizes, drafts) goes on under the new one. */
export function keepOldKeys(store: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">): void {
  const old = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k) => k?.startsWith(OLD)) as string[];
  for (const key of old) {
    const now = `z7:${key.slice(OLD.length)}`;
    try {
      if (store.getItem(now) === null) store.setItem(now, store.getItem(key)!);
      store.removeItem(key);
    } catch {
      // The browser has no room; the old one stays.
    }
  }
}
