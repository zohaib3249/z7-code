import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parentPort } from "node:worker_threads";
import { meaningsOf } from "./meaning.ts";
import { readCode } from "./read.ts";
import { plainCode } from "./sole.ts";
import { isNamedByFile, type Lang, type ReadFile } from "./types.ts";

// Reading code takes the processor for itself, so it is not done where chats are answered.

export interface Job {
  id: number;
  folder: string;
  path: string;
  lang: Lang;
}
export interface Hashed {
  id: number;
  /** Null = it is not there any more, or nothing a person wrote. */
  hash: string | null;
}
export interface Wanted {
  id: number;
  read: true;
}
export interface Told {
  id: number;
  file: ReadFile | null;
  /** What each thing in it means, for the search. */
  means: (Int8Array | null)[];
}

/** A line this long was made by a tool. */
const LONG_LINE = 5_000;
const texts = new Map<number, { text: string; lang: Lang; name: string }>();

parentPort!.on("message", (m: Job | Wanted | { id: number; read: false }) => {
  if ("folder" in m) {
    let text: string;
    try {
      text = plainCode(m.path, readFileSync(join(m.folder, m.path), "utf8"));
    } catch {
      return parentPort!.postMessage({ id: m.id, hash: null } satisfies Hashed);
    }
    if (text.includes("\0") || (text.length > 50_000 && text.split("\n", 200).some((l) => l.length > LONG_LINE))) return parentPort!.postMessage({ id: m.id, hash: null } satisfies Hashed);
    const name = isNamedByFile(m.lang) ? basename(m.path) : "";
    texts.set(m.id, { text, lang: m.lang, name });
    return parentPort!.postMessage({ id: m.id, hash: createHash("sha1").update(`${m.lang}\n${name}\n${text}`).digest("hex") } satisfies Hashed);
  }
  const kept = texts.get(m.id);
  texts.delete(m.id);
  if (!m.read || !kept) return;
  readCode(kept.text, kept.lang, kept.name).then(
    (file) => parentPort!.postMessage({ id: m.id, file, means: meaningsOf(file) } satisfies Told),
    (err: unknown) => {
      console.error("a file of code could not be read", err);
      parentPort!.postMessage({ id: m.id, file: null, means: [] } satisfies Told);
    },
  );
});
