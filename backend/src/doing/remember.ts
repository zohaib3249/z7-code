import type { RuleFields, RuleRef } from "../rules/types.ts";
import { type Ctx, type Do, exact, fact, Stopped, str, wrong } from "./kinds.ts";

const LONGEST = 500;
const MOST_LETTERS = 12_000;
const TITLE = "# Remembered\n\nWhat the user corrected before. Follow it without being told again.\n";

/** One file for all of it, so the user finds and tidies it in one place. */
const refFor = (place: RuleRef["place"]): RuleRef => ({ place, path: place === "repo" ? "rules/remembered.md" : "remembered.md" });

async function place(ctx: Ctx, everywhere: boolean): Promise<{ ref: RuleRef; projectId: string | null; now: { text: string; version: string } | null }> {
  const projectId = everywhere ? null : ctx.projectId;
  const { rules } = await ctx.read("rules.list", { projectId });
  // With a folder for it in the skills repo, that is where its rules are; else in the repo itself.
  const ref = refFor(projectId === null ? "computer" : rules.some((r) => r.place === "teamRepo") ? "teamRepo" : "repo");
  const is = rules.find((r) => r.place === ref.place && r.path === ref.path);
  if (is?.broken) throw wrong(`The file with what is remembered can't be read: ${is.broken} The user can look at it on the page Rules.`);
  return { ref, projectId, now: is ? await ctx.read("rules.get", { projectId, rule: ref }) : null };
}

const WHERE = { computer: "In the app’s own folder, only on this computer", teamRepo: "In the skills repo, in a file you commit when you want your team to have it", repo: "In .code/rules of this repo, in a file you commit when you want others to have it" } as const;

export const rememberRule: Do = {
  kind: "ask",
  name: "remember_rule",
  group: "Rules",
  methods: ["rules.save"],
  about: "Remember how the user wants things done, for every later chat in this repo",
  takes: { rule: "One short sentence that says what to do, clear without this chat", "everywhere?": "true = in all repos, when it is not about this one" },
  prepare: async (given, ctx) => {
    const rule = str(given, "rule", LONGEST).replace(/\s+/g, " ").replace(/^[-*] /, "");
    const everywhere = given.everywhere === true || ctx.projectId === null;
    const { ref, projectId, now } = await place(ctx, everywhere);
    const before = now?.text.trimEnd() ?? TITLE.trimEnd();
    if (before.split("\n").some((l) => l.replace(/^[-*] /, "").trim().toLowerCase() === rule.toLowerCase())) throw wrong("That is remembered already. Follow it, and don't ask again.");
    const text = `${before}\n${/^[-*] /.test(before.split("\n").at(-1)!) ? "" : "\n"}- ${rule}\n`;
    if (text.length > MOST_LETTERS) throw wrong("So much is remembered already that agents would not read all of it. Tell the user to tidy up “Remembered” on the page Rules.");
    return {
      words: everywhere ? "Remember this for every repo" : `Remember this for ${ctx.repoName(projectId!)}`,
      yes: "Remember",
      facts: [exact("Agents are told", rule), fact("Kept", WHERE[ref.place as keyof typeof WHERE])],
      with: { projectId, ref, text, version: now?.version ?? null },
    };
  },
  run: async (step, ctx) => {
    const { projectId, ref, text, version } = step.with as { projectId: string | null; ref: RuleRef; text: string; version: string | null };
    const fields: RuleFields = { when: "always", files: [], about: null, text };
    const r = await ctx.call("rules.save", { projectId, rule: ref, fields, version });
    if (!r.saved) throw new Stopped("The file with what is remembered changed just now, so nothing was added. Ask for it once more.");
    return { said: "New chats follow it from now on.", href: "/skills/rules" };
  },
};
