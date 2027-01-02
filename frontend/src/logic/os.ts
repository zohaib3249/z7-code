// Which kind of computer: for the keys to show and to listen to, and for words about the computer Z7 Code runs on.

import type { HostSystem } from "../../../shared/protocol.ts";

export type Os = "mac" | "windows" | "linux";

/** From what the browser says (`navigator.platform`). iPhone and iPad count as a Mac: their keyboards have ⌘. */
export function osOf(platform: string): Os {
  if (/mac|iphone|ipad|ipod/i.test(platform)) return "mac";
  if (/win/i.test(platform)) return "windows";
  return "linux";
}

const platform = (): string => {
  if (typeof navigator === "undefined") return "";
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return data?.platform || navigator.platform || "";
};

/** The computer or phone this page is shown on. Keys go by this one. */
export const PAGE_OS: Os = osOf(platform());
export const ON_MAC = PAGE_OS === "mac";

/** The page is open on the computer Z7 Code runs on, not on a phone or another computer. */
export const SAME_COMPUTER = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

let told: HostSystem | null = null;
/** What the backend says about the computer it runs on, in each hello: also on a phone, where the page can't know it. */
export const hostIs = (system: HostSystem | undefined): void => void (told = system ?? null);
/** The computer Z7 Code runs on, as the backend told it. Null = not told yet (or an older backend). */
export const hostSystem = (): HostSystem | null => told;

/**
 * The computer Z7 Code runs on, for words about its settings and programs. `said` = what a method answered; else what
 * the backend told at the start; else the page's own when it is open on that computer. Null = not known: say it in words that fit any.
 */
export const hostOs = (said?: Os | null, same = SAME_COMPUTER, page = PAGE_OS, known: HostSystem | null = told): Os | null => said ?? known?.id ?? (same ? page : null);

/** "⌘S" on a Mac, "Ctrl+S" elsewhere. */
export const keyName = (mac: string, other: string, on: boolean = ON_MAC): string => (on ? mac : other);

/** The key held for shortcuts: ⌘ on a Mac, Ctrl elsewhere. */
export const mainKey = (e: { metaKey: boolean; ctrlKey: boolean }, on: boolean = ON_MAC): boolean => (on ? e.metaKey : e.ctrlKey);

/**
 * What a key in a terminal does besides typing. On a Mac ⌘ copies and pastes by itself and ⌘K clears. Elsewhere Ctrl
 * and a letter belong to the program in the terminal, so copy and paste are Ctrl+Shift+C and V, as in terminals of
 * Linux and Windows; on Windows also Ctrl+C while something is marked, and Ctrl+V, as in its own terminal.
 * `browser` = leave it to the browser, which pastes, or copies what is marked.
 */
export function terminalKey(e: { key: string; type: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, os: Os, marked: boolean): "clear" | "copy" | "browser" | null {
  if (e.type !== "keydown" || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (os === "mac") return e.metaKey && !e.ctrlKey && !e.shiftKey && key === "k" ? "clear" : null;
  if (!e.ctrlKey || e.metaKey) return null;
  if (e.shiftKey) return key === "c" ? (marked ? "copy" : null) : key === "v" ? "browser" : null;
  if (os === "windows" && key === "v") return "browser";
  if (os === "windows" && key === "c" && marked) return "browser";
  return null;
}

/** How Git or GitHub's program gets on the computer, in words for the user. Null command = only words. `os` null = not known: as on a Mac, as it always said. */
export function installHelp(what: "git" | "gh", os: Os | null): { text: string; command: string | null } {
  const why = what === "git" ? "It keeps track of every change, so nothing works without it." : "It is needed to see your repos on GitHub and to push.";
  if (os === "mac" || os === null) return { text: `${why} Install it with this in a terminal${what === "gh" ? ", or from cli.github.com" : ""}:`, command: what === "git" ? "xcode-select --install" : "brew install gh" };
  if (os === "windows") return { text: `${why} Install it with this in PowerShell${what === "gh" ? ", or from cli.github.com" : ", or from git-scm.com"}, then quit Z7 Code and open it again:`, command: what === "git" ? "winget install --id Git.Git -e" : "winget install --id GitHub.cli -e" };
  return what === "git" ? { text: `${why} Install it with the package manager of your system, for example:`, command: "sudo apt install git" } : { text: `${why} Install it as cli.github.com shows for your system.`, command: null };
}
