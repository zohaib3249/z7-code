import { PROGRAM_MINUTES, programLine, PROGRAMS_PER_CHAT } from "../../../shared/later.ts";
import type { Closes } from "../guardrails/rules.ts";
import { AppError } from "../lib/errors.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { type OwnTool, OwnToolError } from "../tools/ownServer.ts";
import { nameFrom, type Running, START_PROGRAM, type Wake } from "./running.ts";

export const PROGRAM = `mcp__${USER_SERVER}__program`;
export const PROGRAMS_LINE = `${START_PROGRAM}: start a script or program that goes on after your answer, and be woken when it is over; ${PROGRAM} reads what it writes. Only for what takes longer than an answer or has to keep running.`;

const START = `Starts a program (python, node, bash, anything) that goes on after your answer, with the right packages of its folder. For what takes longer than an answer or has to keep running; everything else is Bash. Never use nohup or & instead.
It ends after \`minutes\`, ${PROGRAM_MINUTES} at the most; the user can let it run longer. At most ${PROGRAMS_PER_CHAT} in a chat. The user sees it above the message field with a stop button.
With \`wake_on\` you are woken in this chat, with what it wrote: end (over, however it ended), failed (only when it goes wrong), text (as soon as it writes \`text\`). Say in \`then\` what to do then. Then end your answer: don't wait for it, and don't look again and again.
It is checked and asked about like any command. It ends when the app closes. To look at a page of the repo, the user has the preview.`;
const LOOK = `The programs of this chat, also those the user started. Without anything: the list. With \`number\`: what it wrote since you looked last. With \`stop\`: it ends, with everything it started. To hear when one is over, use \`wake_on\` when you start it, not this again and again.`;

const plain = (err: unknown) => (err instanceof AppError ? new OwnToolError(err.message) : err);

/** `closed` = the guardrails the chat's own process is held to. */
export function programTools(running: Running, threadId: string, closed: readonly Closes[]): OwnTool[] {
  const listed = () => running.all(threadId).map((p, i) => `${i + 1}. ${p.name}${p.by === "you" ? " (started by the user)" : ""} ${programLine(p, new Date())}. ${JSON.stringify(p.command.slice(0, 200))}`).join("\n") || "No program was started in this chat.";
  return [
    {
      name: "start_program",
      about: START,
      takes: {},
      shape: {
        type: "object",
        required: ["command", "name", "why"],
        properties: {
          command: { type: "string", description: "As in Bash" },
          name: { type: "string", description: "What it is, in a few plain words for the user: Import of the orders" },
          why: { type: "string", description: "One short sentence for the user: what it does" },
          folder: { type: "string", description: "Below the chat's folder. Left out = that itself" },
          minutes: { type: "number", description: `How long at most. Left out = ${PROGRAM_MINUTES}` },
          wake_on: { type: "array", items: { type: "string", enum: ["end", "failed", "text"] } },
          text: { type: "string", description: "With wake_on text: the words it waits for" },
          then: { type: "string", description: "With wake_on: what to do then, complete, and what the user wants to hear" },
        },
      },
      run: async (raw) => {
        const g = raw as unknown as { command?: string; name?: string; folder?: string; minutes?: number; wake_on?: string[]; text?: string; then?: string };
        if (typeof g.command !== "string" || g.command.trim() === "") throw new OwnToolError("Give the command.");
        const minutes = g.minutes ?? PROGRAM_MINUTES;
        if (!(minutes >= 1)) throw new OwnToolError("Give it at least 1 minute.");
        const on = g.wake_on ?? [];
        const text = on.includes("text") ? (g.text ?? "").trim().slice(0, 200) : null;
        if (text === "") throw new OwnToolError("Say which words it waits for (`text`).");
        if (on.length > 0 && !g.then?.trim()) throw new OwnToolError("Say what to do when you are woken (`then`).");
        const wake: Wake | null = on.length === 0 ? null : { end: on.includes("end") ? "always" : on.includes("failed") ? "failed" : null, text, then: g.then!.trim() };
        try {
          const { row, out } = await running.byAgent({ threadId, name: (g.name?.trim() || nameFrom(g.command)).slice(0, 80), command: g.command, folder: g.folder ?? "", minutes, wake }, closed);
          return `${row.state === "running" ? `Started${minutes > PROGRAM_MINUTES ? `, but for ${PROGRAM_MINUTES} minutes only: more is the user's click` : ""}. The user sees: "${row.name} ${programLine(row, new Date())}". ${row.wakes.length > 0 ? `You are woken when ${row.wakes.join(", or ")}. Tell the user in one sentence and end your answer.` : "Nobody wakes you for it."}` : `It is over already: it ${programLine(row, new Date())}. You are not woken for it.`}\n${out}`;
        } catch (err) {
          throw plain(err);
        }
      },
    },
    {
      name: "program",
      about: LOOK,
      takes: {},
      shape: { type: "object", properties: { number: { type: "number" }, stop: { type: "boolean" } } },
      run: async (raw) => {
        const { number, stop } = raw as unknown as { number?: number; stop?: boolean };
        if (number === undefined) return listed();
        const row = running.all(threadId)[number - 1];
        if (!row) throw new OwnToolError(`There is no number ${number}.\n${listed()}`);
        try {
          if (stop) await running.end(threadId, row.id);
          const now = running.all(threadId).find((p) => p.id === row.id) ?? row;
          return `${row.name} ${programLine(now, new Date())}.\n${running.read(threadId, row.id)}`;
        } catch (err) {
          throw plain(err);
        }
      },
    },
  ];
}
