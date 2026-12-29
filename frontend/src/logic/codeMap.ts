import type { CodeMapFolder } from "../../../shared/codemap.ts";
import { dayText } from "./day.ts";
import { clock } from "../../../shared/clock.ts";

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The line below a repo: what its map holds. */
export function codeMapText({ there, reading, at, files, symbols }: CodeMapFolder): string {
  if (!there) return "Its folder is not there right now.";
  if (reading) return `Being read: ${reading.done.toLocaleString("en-US")} of ${count(reading.total, "file", "files")}`;
  if (at === null) return "Not read yet. It happens by itself, at the latest when a chat starts here.";
  if (files === 0) return "No code in these languages.";
  return `${count(files, "file", "files")}, ${count(symbols, "function, class or other part", "functions, classes and other parts")}. Last change ${dayText(at)}, ${clock(at)}`;
}
