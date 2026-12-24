import { type ContextPart, guessTokens } from "../../../shared/context.ts";

/** What the app itself tells an agent, in parts the user knows. */
export function partsOf(instructions: string): ContextPart[] {
  const skills = instructions.split(/\n\n(?=# )/).filter((s) => /^# (?:Skills|Your skills)\b/.test(s)).join("\n\n");
  return [
    { name: "Rules and instructions", tokens: guessTokens(instructions.length - skills.length) },
    { name: "Skills", tokens: guessTokens(skills.length) },
  ].filter((p) => p.tokens > 0);
}
