/** An answer that began longer ago is shown as it is. */
export const FRESH_MS = 3_000;
export const WRITE_MS = 30;

/** How many letters are shown a moment later: the more wait, the more come, so it never falls far behind. */
export function nextShown(shown: number, text: string): number {
  const next = Math.min(text.length, shown + Math.max(3, Math.ceil((text.length - shown) / 12)));
  const code = text.charCodeAt(next - 1);
  return code >= 0xd800 && code <= 0xdbff ? next + 1 : next; // never half a sign
}

/**
 * Where the part begins that still changes while an answer is written. All before it is done, so it is not formatted again
 * with every letter. Only between paragraphs: never in code, and never in a list, which could still go on.
 */
export function writtenUpTo(text: string): number {
  let [at, from, fence] = [0, 0, ""];
  let empty = false;
  for (const line of text.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== "") {
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
    } else {
      if (empty && /^[^\s\-*+\d|>]/.test(line)) from = at;
      if (mark !== undefined) fence = mark;
    }
    empty = line.trim() === "";
    at += line.length + 1;
  }
  return from;
}
