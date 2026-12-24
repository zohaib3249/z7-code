/** Text in the editor that is not saved yet. It is in the browser, so a reload or a server that is away loses nothing. */
export interface Draft {
  threadId: string;
  path: string;
  text: string;
  /** The version of the file it was made from; null = there was none. */
  base: string | null;
  at: number;
}

export interface Drafts {
  all(threadId: string): Promise<Draft[]>;
  put(draft: Draft): Promise<void>;
  remove(threadId: string, path: string): Promise<void>;
}

const KEEP_MS = 60 * 24 * 60 * 60_000;
const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("the browser's store failed"));
  });

/** Opened when it is first needed. A browser that keeps nothing (a private window, no room) makes every call fail. */
export function browserDrafts(): Drafts {
  let opened: Promise<IDBDatabase> | undefined;
  const store = async (mode: IDBTransactionMode) => {
    opened ??= (async () => {
      const r = indexedDB.open("z7-editor", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("drafts", { keyPath: ["threadId", "path"] }).createIndex("chat", "threadId");
      const db = await done(r);
      const old = db.transaction("drafts", "readwrite").objectStore("drafts").openCursor();
      old.onsuccess = () => {
        const at = old.result;
        if (!at) return;
        if (Date.now() - (at.value as Draft).at > KEEP_MS) at.delete();
        at.continue();
      };
      return db;
    })();
    return (await opened).transaction("drafts", mode).objectStore("drafts");
  };
  return {
    all: async (threadId) => done((await store("readonly")).index("chat").getAll(threadId) as IDBRequest<Draft[]>),
    put: async (draft) => void (await done((await store("readwrite")).put(draft))),
    remove: async (threadId, path) => void (await done((await store("readwrite")).delete([threadId, path]))),
  };
}
