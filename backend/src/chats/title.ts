import { DEFAULT_THREAD_TITLE } from "./store.ts";

const MAX_TITLE = 60;

/** A new chat is called after its first message. */
export function titleFrom(text: string, fileName = DEFAULT_THREAD_TITLE): string {
  const line = text.trim().split("\n")[0]!.trim() || fileName;
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
}
