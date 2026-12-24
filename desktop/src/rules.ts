/** Only our own page is shown in the window. The preview and artifacts are frames inside of it, with an address of their own. */
export function isOurs(url: string, port: number): boolean {
  try {
    return port > 0 && new URL(url).origin === `http://127.0.0.1:${port}`;
  } catch {
    return false;
  }
}

/** Handed to the user's browser or mail. Any other kind could start a program of this Mac. */
export function opensOutside(url: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** What the page uses of a browser. All else is refused, and everything for a frame inside of it. */
const USED = new Set(["notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen"]);
export const mayAsk = (what: string): boolean => USED.has(what);
