import { PRIORITIES, type MemoryPriority } from "../../../shared/memory.ts";
import { type Do, exact, fact, str, wrong } from "./kinds.ts";

/** For every repo, so the user is asked: it is told to all chats from then on. What is about one repo goes through the tool `memory`. */
export const rememberRule: Do = {
  kind: "ask",
  name: "remember_rule",
  group: "Memory",
  methods: ["memory.save"],
  about: "Remember how the user wants things done, for later chats in every repo. What is about one repo is saved with the tool memory",
  takes: { topic: "What it is about, in two to five words, for example: Commit messages", rule: "One short sentence that says what to do, clear without this chat", "priority?": '"always" (usual) = told to every chat, "important", or "needed" = found when a message is about it' },
  prepare: async (given, ctx) => {
    const topic = str(given, "topic", 80).replace(/\s+/g, " ");
    const text = str(given, "rule", 400).replace(/\s+/g, " ").replace(/^[-*] /, "");
    const priority = (given.priority ?? "always") as MemoryPriority;
    if (!PRIORITIES.includes(priority)) throw wrong(`\`priority\` is one of: ${PRIORITIES.join(", ")}.`);
    const { facts } = await ctx.read("memory.list", { level: "app", owner: null });
    const old = facts.find((f) => f.topic.toLowerCase() === topic.toLowerCase());
    if (facts.some((f) => f.text.toLowerCase() === text.toLowerCase())) throw wrong("That is remembered already. Follow it, and don't ask again.");
    return {
      words: "Remember this for every repo",
      yes: "Remember",
      facts: [fact("About", topic), exact("Agents are told", text), ...(old ? [exact("In place of", old.text)] : []), fact("When", { always: "In every new chat", important: "In new chats, as long as there is room", needed: "When a message is about it" }[priority])],
      with: { id: old?.id ?? null, topic, text, priority },
    };
  },
  run: async (step, ctx) => {
    const { id, topic, text, priority } = step.with as { id: number | null; topic: string; text: string; priority: MemoryPriority };
    await ctx.call("memory.save", { id, level: "app", owner: null, topic, text, priority });
    return { said: "It is remembered for every repo.", href: "/settings/memory" };
  },
};
