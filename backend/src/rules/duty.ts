import { LEAD } from "../skills/builtin.ts";

/** At the end of an answer, so the next one and the user see what it went by. */
const SAY = `End your answer with "Rules:" and a line for each rule file, page or skill that shaped the work: its name, and what you did because of it; then each rule you could not follow, and why. Only what you really had in view, in plain words.`;

/**
 * What an agent does with the rules above. It comes from here and not from the agent's file, so it also holds for an
 * agent of the user that replaces one of ours.
 */
export function rulesDuty({ name, uses }: { name: string; uses: readonly string[] }): string {
  const duty =
    name === LEAD
      ? `They hold for you as for your helpers. A broken rule the reviewer names is put right, not argued away. At the end tell the user in a line which rules and skills shaped the change, and each rule that was not followed and why.`
      : name === "reviewer"
        ? `Check the change against each that fits it, also those for such files (you get them when you open the file) and the skill for this kind of change (open it). A broken rule is a finding also when the code works: add the name of the rule file and the rule in its own words. Where the coder says under "Rules:" that it followed something, look if that is so. End your answer with "Rules:" and what you checked against, by name, then "all followed" or the broken ones.`
        : name === "planner"
          ? `Name for each step the rule file and the skill it has to follow. A plan that needs a rule broken is a question for the user.`
          : uses.includes("change")
            ? `Open the skill and the pages the work falls under before your first change. When a change is stopped once because something is written about that file, read it, make the change fit, and go on. ${SAY}`
            : "";
  return duty && `# What the rules ask of you\n${duty}`;
}
