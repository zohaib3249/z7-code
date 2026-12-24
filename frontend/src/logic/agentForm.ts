import type { Agent, AgentFields, AgentUse } from "../../../shared/protocol.ts";

export const USES: readonly { id: AgentUse; text: string }[] = [
  { id: "read", text: "Read files" },
  { id: "change", text: "Change files" },
  { id: "commands", text: "Run commands" },
  { id: "web", text: "Web" },
  { id: "jira", text: "Jira" },
];

export const fieldsOf = ({ description, instructions, uses, helpers, model, context, never, ask, skills, stopForOk }: AgentFields): AgentFields => ({ description, instructions, uses, helpers, model, context, never, ask, skills, stopForOk });

/** In the order the file has them, so ticking a box twice is no change. */
const plain = (f: AgentFields) => ({ ...f, description: f.description.trim(), instructions: f.instructions.trimEnd(), stopForOk: f.stopForOk?.trim() || null, uses: [...f.uses].sort(), helpers: [...f.helpers].sort(), skills: [...f.skills].sort(), never: [...f.never].sort(), ask: [...f.ask].sort(), context: [...f.context].sort((a, b) => a.name.localeCompare(b.name)) });
export const sameFields = (a: AgentFields, b: AgentFields) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

export interface Difference {
  what: string;
  mine: string;
  theirs: string;
}

/** What to compare when the file changed while it was open. */
export function differences(mine: AgentFields, theirs: AgentFields): Difference[] {
  const row = (what: string, of: (f: AgentFields) => string) => ({ what, mine: of(mine), theirs: of(theirs) });
  const names = [...new Set([...mine.context, ...theirs.context].map((c) => c.name))];
  return [
    row("Use it for", (f) => f.description.trim()),
    row("How it works", (f) => f.instructions.trimEnd()),
    row("Can use", (f) => USES.filter((u) => f.uses.includes(u.id)).map((u) => u.text).join(", ")),
    row("Can call for help", (f) => [...f.helpers].sort().join(", ")),
    row("Skills it starts with", (f) => [...f.skills].sort().join(", ")),
    row("Model", (f) => f.model ?? ""),
    row("Stops for your OK", (f) => f.stopForOk ?? ""),
    row("Never", (f) => [...f.never].sort().join("\n")),
    row("Ask me first", (f) => [...f.ask].sort().join("\n")),
    ...names.map((name) =>
      row(name, (f) => {
        const c = f.context.find((x) => x.name === name);
        return c ? `${c.always ? "Always read" : "Read when needed"}\n${c.text.trimEnd()}` : "";
      }),
    ),
  ].filter((d) => d.mine !== d.theirs);
}

/** What the user changed and did not save, with the state of the file it was changed from. */
export interface Edits<F> {
  version: string | null;
  fields: F;
}

/** Kept in this tab, so a look at another page or a reload loses nothing. */
export function editsOf<F>(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, key: string) {
  const at = `edits:${key}`;
  return {
    get(): Edits<F> | null {
      try {
        return JSON.parse(storage.getItem(at) ?? "null") as Edits<F> | null;
      } catch {
        return null;
      }
    },
    set(edits: Edits<F> | null): void {
      try {
        if (edits) storage.setItem(at, JSON.stringify(edits));
        else storage.removeItem(at);
      } catch (err) {
        console.error("could not keep the changes", err); // they are still on screen
      }
    },
  };
}

/** The file changed under the user's hands. */
export const changedMeanwhile = (edits: Edits<unknown> | null, now: Pick<Agent, "version"> | null) => edits !== null && edits.version !== null && now !== null && edits.version !== now.version;
