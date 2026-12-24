import { join } from "node:path";
import { namesIn, pathInside, readText, secretLine, versionOf } from "../skills/files.ts";

/** Notes that wait in the skills repo itself, one file per branch: `repos/<repo>/inbox/<branch>.md`. */
export interface InboxFile {
  /** This file with this text. Another text is another one. */
  id: string;
  /** From the top of the skills repo. */
  path: string;
  /** The branch, with `-` in place of `/`. */
  branch: string;
  text: string;
  /** How many notes are in it. */
  count: number;
}

const MAX = 20_000;
/** A branch as its file is called. */
export const asFile = (branch: string): string => branch.replaceAll("/", "-");

/** `folder` = "repos/web-shop". */
export function inboxOf(root: string, folder: string): InboxFile[] {
  return namesIn(join(root, folder, "inbox"), "files").filter((f) => f.endsWith(".md")).flatMap((file) => {
    const path = `${folder}/inbox/${file}`;
    let whole: string | null = null;
    try {
      whole = readText(pathInside(root, path.split("/")));
    } catch {
      // One that can't be read waits until somebody mends it.
    }
    if (whole === null || whole.trim() === "") return [];
    const text = whole.split("\n").filter((l) => secretLine(l) === null).join("\n").trim().slice(0, MAX);
    return [{ id: `inbox:${versionOf(path, whole)}`, path, branch: file.slice(0, -3), text, count: Math.max(1, text.match(/^[-*] /gm)?.length ?? 0) }];
  });
}
