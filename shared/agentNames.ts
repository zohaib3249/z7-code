// The agents a chat's own agent starts are named after their work, so that two coders are told apart: "Coder: Refund fix".

const MOST_WORDS = 3;
const MOST_LETTERS = 28;
/** "Agent 2: ", "Steps 4, 5: ": which one it is, not what it does. */
const COUNTED = /^(?:agent|step|part|phase|task|helper|round|wave)s?\s*[\d#][\d\s,&.–-]*(?:and\s*\d+\s*)?(?:[:.)–-]\s*|$)/i;
/** What its kind says already ("Reviewer: …"), or what is true of any work. */
const DOING = /^(?:please|resume|go on with|re-?run|re-?check|re-?view|review|check|test|verify|investigate|look (?:at|into|for|up)|find(?: out)?|fix|finish|implement|build|write|make|do|run|add|update|create|explore|search(?: for)?|analy[sz]e|continue|complete|prove and fix|and|the|an?|all|whole|latest|remaining|how|where|why|what|if|whether)\s+/i;
/** A name doesn't end in one of these. */
const LOOSE = /\s+(?:and|or|of|for|in|on|at|to|via|with|the|an?|from|by|per|is|are|keeps?|as|into|its?|no|not|&)$/i;

const tidy = (text: string) => text.replace(/\s+/g, " ").replace(/^[\s,.:;–-]+|[\s,.:;–-]+$/g, "");
const big = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function short(text: string): string {
  let left = tidy(text);
  while (DOING.test(left)) left = left.replace(DOING, "");
  // The first thing it says is its name; what comes after a comma or a bracket is more about it.
  const words = (left.split(/[,;:(]|\s[–-]\s/)[0] ?? "").trim().split(" ").slice(0, MOST_WORDS);
  while (words.length > 1 && words.join(" ").length > MOST_LETTERS) words.pop();
  let name = words.join(" ");
  while (LOOSE.test(name)) name = name.replace(LOOSE, "");
  return big(tidy(name).slice(0, MOST_LETTERS));
}

/** "Refund fix: part refund keeps the sale going" → its name and its task. Without a name in front, one is made from the task. */
export function nameFromWork(description: string): { who: string; task: string } {
  const task = tidy(description);
  const said = tidy(task.replace(COUNTED, ""));
  const named = /^([^:]+):\s+(\S.*)$/.exec(said);
  const own = named === null ? "" : tidy(named[1]!);
  if (own !== "" && own.length <= MOST_LETTERS && own.split(" ").length <= MOST_WORDS) return { who: big(own), task: big(named![2]!) };
  // "Part 2" and no more: then that is what tells it apart.
  return { who: short(said) || big(task.slice(0, MOST_LETTERS)), task };
}

/** One that nobody in this chat has yet: "Refund fix", then "Refund fix 2". */
export function freeName(who: string, taken: ReadonlySet<string>): string {
  const has = new Set([...taken].map((t) => t.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? who : `${who} ${n}`;
    if (!has.has(name.toLowerCase())) return name;
  }
}

/** Whom somebody waits for: "Coder: Refund fix", or "3 agents". */
export const agentsText = (names: readonly string[]): string => (names.length === 1 ? names[0]! : `${names.length} agents`);

/** Those from before, and those without a word about their work, have none. */
export const fullName = ({ title, who }: { title: string; who?: string | null | undefined }): string => (who ? `${title}: ${who}` : title);
