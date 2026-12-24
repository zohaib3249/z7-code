import { LEAD } from "../skills/builtin.ts";

/** At the end of an answer, so the next one and the user see what it went by. */
const SAY = `End your answer with "Rules:" and a line for each rule file, page or skill that shaped the work: its name, and what you did because of it. Then a line for each rule you could not follow, and why. Name only what you really had in view, and leave out what had nothing to do with it. Plain words: the user reads this.`;

/**
 * What an agent does with the rules above. It comes from here and not from the agent's file, so it also holds for an
 * agent of the user that replaces one of ours.
 */
export function rulesDuty({ name, uses }: { name: string; uses: readonly string[] }): string {
  const duty =
    name === LEAD
      ? `They hold for what you change yourself as for your helpers. When the reviewer names a broken rule, the coder puts it right and the reviewer looks at that place again; you don't argue it away. At the end tell the user in a line which rules and skills shaped the change, and each rule that was not followed and why.`
      : name === "reviewer"
        ? `Check the change against each of them that fits it: for every repo, for this repo, the ones for such files (you get them when you open the file), and the skill for this kind of change (open it). A broken rule is a finding also when the code works: give file and line, the name of the rule file, the rule in its own words, and the smallest fix. Where the coder says under "Rules:" that it followed something, look if that is so. End your answer with "Rules:" and what you checked against, by name, then "all followed" or the ones that are broken.`
        : name === "planner"
          ? `Name for each step the rule file and the skill it has to follow, so that the coder doesn't have to find them. A plan that needs a rule broken is a question for the user.`
          : uses.includes("change")
            ? `Before the first change, decide which of them the work falls under, and open the skill and the pages for it. When a change is stopped once because something is written about that file, read it, make the change fit, and go on. ${SAY}`
            : "";
  return duty && `# What the rules ask of you\n${duty}`;
}
