import type { WsClient } from "../rpc/socket.ts";
import { type Sent, topNames } from "./servers/upload.ts";
import { pathIn } from "./tree.ts";

/** Files and folders of a chat that were copied or cut in the list. */
export interface Held {
  threadId: string;
  paths: string[];
  cut: boolean;
}
export const HELD = "application/x-z7-files";
let held: Held | null = null;
export const nowHeld = (): Held | null => held;
export const hold = (next: Held | null): void => void (held = next);
export function heldIn(text: string): Held | null {
  try {
    const { threadId, paths, cut } = JSON.parse(text) as Partial<Held>;
    return typeof threadId === "string" && Array.isArray(paths) && paths.length > 0 && paths.every((p) => typeof p === "string") ? { threadId, paths, cut: cut === true } : null;
  } catch {
    return null;
  }
}

/** What a computer leaves in folders for itself, and the insides of git. */
export const wanted = (all: readonly Sent[]): Sent[] => all.filter((s) => !/(^|\/)(\.git|\.DS_Store|Thumbs\.db)(\/|$)/i.test(s.path));
/** With the free names in place of the first part. */
export function renamed(all: readonly Sent[], from: readonly string[], to: readonly string[]): Sent[] {
  const names = new Map(from.map((n, i) => [n, to[i] ?? n]));
  return all.map((s) => {
    const [first, ...rest] = s.path.split("/");
    return { file: s.file, path: [names.get(first!) ?? first, ...rest].join("/") };
  });
}

/** Puts files of the computer into a folder. What is there stays; a taken name gets "copy". Gives what stands in the folder now. */
export async function bring(client: WsClient, threadId: string, into: string, some: readonly Sent[], onStep: (done: number, of: number) => void): Promise<string[]> {
  const all = wanted(some);
  if (all.length === 0) throw new Error("There are no files in what you picked, so nothing was added.");
  const from = topNames(all);
  const { names } = await client.request("code.room", { threadId, into, names: from });
  const left = renamed(all, from, names);
  let done = 0;
  let problem: string | null = null;
  const work = async () => {
    for (let next = left.shift(); next && problem === null; next = left.shift()) {
      const r = await fetch(`/api/code-file?${new URLSearchParams({ chat: threadId, path: pathIn(into, next.path) })}`, { method: "PUT", body: next.file }).catch(() => null);
      if (r?.ok) onStep(++done, all.length);
      else problem ??= ((await r?.json().catch(() => null)) as { message?: string } | null)?.message ?? `“${next.path}” could not be read or sent. Check that it is still there, then add it again.`;
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  if (problem !== null) throw new Error(done === 0 ? problem : `${problem} ${done} of ${all.length} files were added.`);
  return names.map((n) => pathIn(into, n));
}
