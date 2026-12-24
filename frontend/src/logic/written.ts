/** An answer that began longer ago is shown as it is. */
export const FRESH_MS = 3_000;
export const WRITE_MS = 30;

/** How many letters are shown a moment later: the more wait, the more come, so it never falls far behind. */
export function nextShown(shown: number, text: string): number {
  const next = Math.min(text.length, shown + Math.max(3, Math.ceil((text.length - shown) / 12)));
  const code = text.charCodeAt(next - 1);
  return code >= 0xd800 && code <= 0xdbff ? next + 1 : next; // never half a sign
}
