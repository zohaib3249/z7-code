// What `/` offers besides skills: small jobs one asks for again and again. For both sides; only plain functions.
import { MIN_MINUTES } from "./later.ts";

interface Job {
  name: string;
  /** For the user, in the list. */
  about: string;
  /** For the agent, beside the message. */
  says: string;
  /** It is about code, so a chat without a folder doesn't have it. */
  code?: true;
}

export const JOBS: readonly Job[] = [
  { name: "loop", about: "Repeat a task. “/loop 10m check the deploy”, or without a time: until it is done", says: "" },
  { name: "review", about: "Look through the changes for mistakes. Changes nothing", code: true, says: "Review the changes of this chat (all that is not in the main branch yet, saved or not), or what the user names. Look for real mistakes: wrong results, cases that are left out, broken callers, lost data. Check each one in the code before you name it. Change nothing. Answer with the worst first: file and line, what goes wrong and when, how to put it right. Found none: say so in one sentence." },
  { name: "test", about: "Run the tests and put right what fails", code: true, says: "Run the tests that belong to the changes of this chat, or to what the user names. Find the cause of each that fails and put that right, in the code and not by weakening the test. Run them again until they pass. Then say what you ran, what failed and what you changed." },
  { name: "simplify", about: "Make the changes shorter and clearer, same behaviour", code: true, says: "Make what was changed in this chat, or what the user names, simpler without changing what it does: use what the repo already has, take out what is doubled, not needed or made for later. Touch nothing else. Run the tests that belong to it, then say what is gone." },
  { name: "security", about: "Look for security holes in the changes", code: true, says: "Look for security holes in the changes of this chat, or in what the user names: input that is trusted, missing checks of who may do it, secrets in code or logs, commands or SQL put together from text, paths that lead out. Follow each to where the input comes from before you name it. Change nothing. Answer with the worst first: file and line, how it could be used, how to close it." },
  { name: "explain", about: "Explain code or an idea in plain words", says: "Explain it in plain words to somebody who has not read the code: first what it is for in one or two sentences, then how it works step by step, with one small example. Name the files where it matters. Change nothing." },
  { name: "recap", about: "What was done, what is open, what comes next", says: "Say where this chat stands, short: what was asked, what is done and how it was checked, what is still open, and the next step. Change nothing." },
];

export const LOOP_TIMES = 50;
export interface Loop {
  /** Null = it goes on until the task is done. */
  minutes: number | null;
  task: string;
}
const TIMED = /^(?:every\s+)?(\d{1,4})\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)(?=\s|$)\s*/i;

/** "/loop 10m look at the deploy". Null = the message is none. */
export function loopOf(text: string): Loop | null {
  const said = /^\s*\/loop(?:\s+([\s\S]*))?$/.exec(text);
  if (!said) return null;
  const rest = (said[1] ?? "").trim();
  const time = TIMED.exec(rest);
  if (!time) return { minutes: null, task: rest };
  const n = Number(time[1]);
  const unit = time[2]![0]!.toLowerCase();
  return { minutes: unit === "h" ? n * 60 : unit === "s" ? n / 60 : n, task: rest.slice(time[0].length).trim() };
}

/** Why it can't be sent like that. Null = it can. */
export function loopProblem(loop: Loop | null): string | null {
  if (loop === null) return null;
  if (loop.task === "") return "Write after /loop what to repeat, for example: /loop 10m check the deploy";
  if (loop.minutes !== null && loop.minutes < MIN_MINUTES) return `The shortest is every ${MIN_MINUTES} minutes. Write for example: /loop ${MIN_MINUTES}m ${loop.task.slice(0, 80)}`;
  if (loop.minutes !== null && loop.minutes > 24 * 60) return "The longest is every 24 hours. Pick a shorter time.";
  return null;
}

/** What the agent is told beside a message that begins with one of these. A skill of the same name comes first. */
export function jobText(text: string, skills: Readonly<Record<string, string>> | undefined): string {
  const name = /^\s*\/([a-z]+)(?![\w/.-])/.exec(text)?.[1];
  const job = JOBS.find((j) => j.name === name);
  if (!job || (skills && Object.hasOwn(skills, job.name))) return "";
  const loop = loopOf(text);
  if (loop?.minutes != null) return `The user wants this repeated every ${loop.minutes} minutes. The app sends it again by itself, so do one round now, don't wait and don't set a time for it. Say what you found in a few lines.\n\n`;
  if (loop) return "The user wants you to go on in rounds until the task is done: do a round, check the result for real, go on with what is missing. Don't stop to ask what you can decide yourself. End when it is done, or when two rounds in a row brought nothing new, and say which it was. If you have to wait for something, be woken later when you have a tool for that.\n\n";
  return `The user picked /${job.name}. ${job.says} What they wrote after it says what it is about.\n\n`;
}
