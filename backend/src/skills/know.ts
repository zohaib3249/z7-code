import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextFile } from "./types.ts";

const HERE = join(import.meta.dirname, "know");

/** What a built-in agent knows about its work: pages it opens when it gets there, so they don't fill its view from the start. */
export const knowHow = (agent: string): ContextFile[] =>
  readdirSync(join(HERE, agent))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({ name, always: false, text: readFileSync(join(HERE, agent, name), "utf8") }));

/** A page in a list: its name and its heading, which says when to open it. */
export function pageLine({ name, text }: Pick<ContextFile, "name" | "text">): string {
  const heading = /^#\s+(.+)/.exec(text.trimStart())?.[1]?.trim() ?? "";
  return heading === "" ? name : `${name}: ${heading.length > 160 ? `${heading.slice(0, 159).trimEnd()}…` : heading}`;
}
