// Every shortcut of the app, VS Code's where it has one. Each can be changed; what was changed is kept in this browser.
// A key is written as VS Code does: "ctrl+shift+alt+cmd+p", in this order.

export type KeyWhere = "Everywhere in a chat" | "Files" | "Going around in a file" | "Writing" | "How it looks";
export interface Shortcut {
  id: string;
  text: string;
  where: KeyWhere;
  mac: readonly string[];
  other: readonly string[];
  /** The editor's own action: it knows the usual key itself. */
  editor?: true;
  /** Two keys one after the other, which only the editor knows. Shown, and one key can take its place. */
  two?: readonly [mac: string, other: string];
}

const own = (where: KeyWhere, rows: readonly [id: string, text: string, mac?: string, other?: string][]): Shortcut[] => rows.map(([id, text, mac = "", other = mac]) => ({ id, text, where, mac: mac.split(" ").filter(Boolean), other: other.split(" ").filter(Boolean) }));
const editor = (where: KeyWhere, rows: readonly [id: string, text: string, mac?: string, other?: string][]): Shortcut[] => own(where, rows).map((s) => ({ ...s, editor: true }));
const two = (where: KeyWhere, rows: readonly [id: string, text: string, mac: string, other: string][]): Shortcut[] => rows.map(([id, text, mac, other]) => ({ id, text, where, mac: [], other: [], editor: true, two: [mac, other] }));

export const SHORTCUTS: readonly Shortcut[] = [
  ...own("Everywhere in a chat", [
    ["go", "Go to anything", "cmd+k", "ctrl+k"],
    ["code", "Change between the chat and its code", "shift+cmd+e", "ctrl+shift+e"],
    ["two", "Agent and code side by side, or not", "alt+cmd+e", ""],
    ["terminal", "Open or hide the terminal", "ctrl+` cmd+j", "ctrl+` ctrl+j"],
    ["settings", "Open Settings", "cmd+,", "ctrl+,"],
  ]),
  ...own("Files", [
    ["open", "Open a file by its name", "cmd+p", "ctrl+p"],
    ["all", "Everything the editor can do", "shift+cmd+p f1", "ctrl+shift+p f1"],
    ["search", "Search in all files", "shift+cmd+f", "ctrl+shift+f"],
    ["changes", "Show the changes", "ctrl+shift+g", "ctrl+shift+g"],
    ["problems", "Show the problems", "shift+cmd+m", "ctrl+shift+m"],
    ["list", "Show or hide the list beside the editor", "cmd+b", "ctrl+b"],
    ["save", "Save", "cmd+s", "ctrl+s"],
    ["save.all", "Save all files", "shift+cmd+s", "ctrl+shift+s"],
    ["close", "Close this file", "cmd+w ctrl+w", "ctrl+f4"],
    ["reopen", "Open the file again that was closed last", "shift+cmd+t", "ctrl+shift+t"],
    ["next", "Go to the file looked at before", "ctrl+tab", "ctrl+tab"],
    ["back", "The same the other way around", "ctrl+shift+tab", "ctrl+shift+tab"],
    ["tab.right", "Go to the tab on the right", "shift+cmd+]", "ctrl+pagedown"],
    ["tab.left", "Go to the tab on the left", "shift+cmd+[", "ctrl+pageup"],
    ["split", "Two files side by side", "cmd+\\", "ctrl+\\"],
  ]),
  ...editor("Going around in a file", [
    ["editor.action.quickOutline", "Go to a function or class in this file", "shift+cmd+o", "ctrl+shift+o"],
    ["editor.action.gotoLine", "Go to a line", "ctrl+g", "ctrl+g"],
    ["editor.action.revealDefinition", "Go to where this is defined", "f12"],
    ["editor.action.peekDefinition", "Look at where this is defined, right here", "alt+f12", "alt+f12"],
    ["editor.action.goToTypeDefinition", "Go to the type of this"],
    ["editor.action.goToReferences", "Show where this is used", "shift+f12"],
    ["editor.action.marker.next", "Go to the next problem", "alt+f8"],
    ["editor.action.marker.prev", "Go to the problem before", "shift+alt+f8"],
    ["z7.nextChange", "Show the next change", "alt+f3"],
    ["actions.find", "Find in this file", "cmd+f", "ctrl+f"],
    ["editor.action.startFindReplaceAction", "Replace in this file", "alt+cmd+f", "ctrl+h"],
    ["editor.action.nextMatchFindAction", "Go to the next place found", "cmd+g", "f3"],
    ["editor.action.previousMatchFindAction", "Go to the place found before", "shift+cmd+g", "shift+f3"],
    ["editor.action.jumpToBracket", "Go to the other bracket", "shift+cmd+\\", "ctrl+shift+\\"],
    ["editor.fold", "Fold this block", "alt+cmd+[", "ctrl+shift+["],
    ["editor.unfold", "Unfold this block", "alt+cmd+]", "ctrl+shift+]"],
  ]),
  ...two("Going around in a file", [
    ["editor.foldAll", "Fold everything", "⌘K ⌘0", "Ctrl+K Ctrl+0"],
    ["editor.unfoldAll", "Unfold everything", "⌘K ⌘J", "Ctrl+K Ctrl+J"],
    ["editor.action.showHover", "Show what this is", "⌘K ⌘I", "Ctrl+K Ctrl+I"],
  ]),
  ...editor("Writing", [
    ["z7.run", "Run this file or its tests", "ctrl+f5", "ctrl+f5"],
    ["editor.action.quickFix", "Ways to fix this place", "cmd+.", "ctrl+."],
    ["editor.action.rename", "Rename this everywhere", "f2"],
    ["editor.action.triggerSuggest", "Show suggestions", "ctrl+space", "ctrl+space"],
    ["editor.action.triggerParameterHints", "Show what goes between the brackets", "shift+cmd+space", "ctrl+shift+space"],
    ["z7.format", "Tidy up the format of this file", "shift+alt+f"],
    ["z7.imports", "Sort the imports and take out the unused ones", "shift+alt+o"],
    ["z7.missing", "Add the imports that are missing"],
    ["z7.all", "Fix what the code rules can fix in this file"],
    ["editor.action.commentLine", "Turn lines into a comment and back", "cmd+/", "ctrl+/"],
    ["editor.action.blockComment", "Put what is marked into a comment and back", "shift+alt+a"],
    ["editor.action.moveLinesUpAction", "Move lines up", "alt+up"],
    ["editor.action.moveLinesDownAction", "Move lines down", "alt+down"],
    ["editor.action.copyLinesUpAction", "Copy lines up", "shift+alt+up"],
    ["editor.action.copyLinesDownAction", "Copy lines down", "shift+alt+down"],
    ["editor.action.deleteLines", "Delete lines", "shift+cmd+k", "ctrl+shift+k"],
    ["editor.action.insertLineAfter", "New line below", "cmd+enter", "ctrl+enter"],
    ["editor.action.insertLineBefore", "New line above", "shift+cmd+enter", "ctrl+shift+enter"],
    ["editor.action.indentLines", "Move lines to the right", "cmd+]", "ctrl+]"],
    ["editor.action.outdentLines", "Move lines to the left", "cmd+[", "ctrl+["],
    ["editor.action.joinLines", "Put lines together into one", "ctrl+j", ""],
    ["editor.action.addSelectionToNextFindMatch", "Mark the next place with the same words too", "cmd+d", "ctrl+d"],
    ["editor.action.selectHighlights", "Mark all places with the same words", "shift+cmd+l", "ctrl+shift+l"],
    ["editor.action.insertCursorAbove", "Write in the line above too", "alt+cmd+up", "ctrl+alt+up"],
    ["editor.action.insertCursorBelow", "Write in the line below too", "alt+cmd+down", "ctrl+alt+down"],
    ["editor.action.smartSelect.expand", "Mark more around it", "ctrl+shift+cmd+right", "shift+alt+right"],
    ["editor.action.smartSelect.shrink", "Mark less around it", "ctrl+shift+cmd+left", "shift+alt+left"],
    ["editor.action.sortLinesAscending", "Sort lines from A to Z"],
    ["editor.action.transformToUppercase", "Turn into capital letters"],
    ["editor.action.transformToLowercase", "Turn into small letters"],
  ]),
  ...two("Writing", [["editor.action.trimTrailingWhitespace", "Take away spaces at the ends of lines", "⌘K ⌘X", "Ctrl+K Ctrl+X"]]),
  ...own("How it looks", [
    ["look.wrap", "Wrap long lines, or stop it", "alt+z"],
    ["look.bigger", "Bigger letters in the editor", "cmd+= shift+cmd+=", "ctrl+= ctrl+shift+="],
    ["look.smaller", "Smaller letters in the editor", "cmd+-", "ctrl+-"],
    ["look.usual", "Usual size of letters in the editor", "cmd+0", "ctrl+0"],
  ]),
];

// ---------- one key ----------

const ORDER = ["ctrl", "shift", "alt", "cmd"];
const CODES: Record<string, string> = { Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Space: "space", NumpadAdd: "=", NumpadSubtract: "-" };
export type Pressed = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** "" = only Shift and the like so far. Letters go by what is on the key, signs by its place: with Shift or Option they turn into others. */
export function pressed(e: Pressed): string {
  if (/^(Control|Shift|Alt|Meta|AltGraph|CapsLock|Dead|Unidentified)$/.test(e.key) && !/^(Key|Digit)|^(Backquote|Quote)$/.test(e.code)) return "";
  const letter = /^[a-z]$/i.test(e.key) && !e.altKey ? e.key.toLowerCase() : (/^Key([A-Z])$/.exec(e.code)?.[1]?.toLowerCase() ?? /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1]);
  const key = letter ?? CODES[e.code] ?? e.key.toLowerCase().replace(/^arrow/, "");
  return [e.ctrlKey && "ctrl", e.shiftKey && "shift", e.altKey && "alt", e.metaKey && "cmd", key].filter(Boolean).join("+");
}
const partsOf = (key: string): { holds: string[]; last: string } => {
  const holds = ORDER.filter((m) => new RegExp(`(^|\\+)${m}\\+`).test(key));
  return { holds, last: key.replace(/^((ctrl|shift|alt|cmd)\+)*/, "") };
};
const SIGNS: Record<string, string> = { ctrl: "⌃", shift: "⇧", alt: "⌥", cmd: "⌘" };
const WORDS: Record<string, string> = { ctrl: "Ctrl", shift: "Shift", alt: "Alt", cmd: "Win" };
const NAMES: Record<string, string> = { up: "↑", down: "↓", left: "←", right: "→", "-": "−", space: "Space", enter: "Enter", tab: "Tab", pageup: "Page Up", pagedown: "Page Down", backspace: "Backspace", delete: "Delete", home: "Home", end: "End" };
const upper = (key: string) => NAMES[key] ?? (key.length > 1 && !/^f\d+$/.test(key) ? key.charAt(0).toUpperCase() + key.slice(1) : key.toUpperCase());
export function keyText(key: string, mac: boolean): string {
  const { holds, last } = partsOf(key);
  return mac ? `${holds.map((h) => SIGNS[h]).join("")}${last === "enter" ? "↩" : upper(last)}` : [...holds.map((h) => WORDS[h]), upper(last)].join("+");
}

/** Why it can't be a shortcut, for the user. */
export function keyProblem(key: string, mac: boolean): string | null {
  const { holds, last } = partsOf(key);
  if (/^f\d+$/.test(last)) return null;
  if (holds.length === 0 || (holds.length === 1 && holds[0] === "shift")) return `This key is needed for writing. Hold ${mac ? "⌘, ⌃ or ⌥" : "Ctrl or Alt"} with it.`;
  // On a Mac Option writes signs like @, elsewhere Ctrl and Alt together do.
  const main = mac ? "cmd" : "ctrl";
  if (holds.join() === main && /^[acvxz]$/.test(last)) return "This key copies, pastes or takes back. Pick another one.";
  if (mac && holds.join() === "cmd" && /^(q|h|tab|space)$/.test(last)) return "Your Mac uses this key itself. Pick another one.";
  if (!mac && /^(ctrl,alt|alt)$/.test(holds.join()) && /^(delete|f4|tab)$/.test(last)) return "Your computer uses this key itself. Pick another one.";
  return null;
}

// ---------- what the user changed ----------

/** By the id. Null = it has no key. */
export type OwnKeys = Readonly<Record<string, string | null>>;
export function readKeys(saved: string | null): OwnKeys {
  try {
    const is: unknown = JSON.parse(saved ?? "{}");
    if (typeof is !== "object" || is === null || Array.isArray(is)) return {};
    return Object.fromEntries(Object.entries(is).filter(([id, key]) => SHORTCUTS.some((s) => s.id === id) && (key === null || (typeof key === "string" && key.length < 40))));
  } catch {
    return {};
  }
}
export const usualKeys = (s: Shortcut, mac: boolean): readonly string[] => (mac ? s.mac : s.other);
export const keysFor = (s: Shortcut, changed: OwnKeys, mac: boolean): readonly string[] => (s.id in changed ? (changed[s.id] === null ? [] : [changed[s.id]!]) : usualKeys(s, mac));

/** Who has this key now. */
export const holderOf = (key: string, changed: OwnKeys, mac: boolean, not = ""): Shortcut | null => SHORTCUTS.find((s) => s.id !== not && keysFor(s, changed, mac).includes(key)) ?? null;

/** `id` gets this key, and who had it loses it. */
export function withKey(changed: OwnKeys, id: string, key: string | null, mac: boolean): OwnKeys {
  const next: Record<string, string | null> = { ...changed };
  if (key !== null) {
    for (const s of SHORTCUTS) {
      const has = keysFor(s, changed, mac);
      if (s.id !== id && has.includes(key)) next[s.id] = has.find((k) => k !== key) ?? null;
    }
  }
  next[id] = key;
  return tidy(next, mac);
}
/** The usual key comes back; what has it meanwhile loses it. */
export function withUsual(changed: OwnKeys, id: string, mac: boolean): OwnKeys {
  const s = SHORTCUTS.find((x) => x.id === id);
  if (!s) return changed;
  let next: OwnKeys = changed;
  for (const key of usualKeys(s, mac)) next = withKey(next, id, key, mac);
  const { [id]: _, ...rest } = next;
  return rest;
}
const tidy = (changed: OwnKeys, mac: boolean): OwnKeys => Object.fromEntries(Object.entries(changed).filter(([id, key]) => {
  const s = SHORTCUTS.find((x) => x.id === id);
  const usual = s ? usualKeys(s, mac) : [];
  return s !== undefined && !(key === null ? usual.length === 0 && !s.two : usual.length === 1 && usual[0] === key);
}));

/**
 * What a key does here. "none" = it was the editor's usual one for something that has another key now, so nothing may
 * happen. Null = it is not ours: the editor or the browser goes on with it.
 */
export function meaning(key: string, changed: OwnKeys, mac: boolean): Shortcut | "none" | null {
  if (key === "") return null;
  const s = holderOf(key, changed, mac);
  if (s) return s.editor && !(s.id in changed) ? null : s;
  return SHORTCUTS.some((x) => x.editor && x.id in changed && usualKeys(x, mac).includes(key)) ? "none" : null;
}

const KEY = "z7:keys";
export const ON_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
let kept: OwnKeys | undefined;
const listeners = new Set<() => void>();
export const ownKeys = (): OwnKeys => (kept ??= readKeys(localStorage.getItem(KEY)));
export function setKeys(next: OwnKeys): void {
  kept = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Only not kept.
  }
  for (const tell of [...listeners]) tell();
}
export function onKeys(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
if (typeof window !== "undefined") {
  // Changed in another window.
  window.addEventListener?.("storage", (e) => {
    if (e.key !== KEY) return;
    kept = undefined;
    for (const tell of [...listeners]) tell();
  });
}

/** Is it the key for this? */
export const isKey = (id: string, e: Pressed): boolean => keysFor(SHORTCUTS.find((s) => s.id === id)!, ownKeys(), ON_MAC).includes(pressed(e));
/** Its key as it is written on this computer; undefined = it has none. */
export function keysText(id: string): string | undefined {
  const s = SHORTCUTS.find((x) => x.id === id);
  if (!s) return undefined;
  const key = keysFor(s, ownKeys(), ON_MAC)[0];
  return key === undefined ? (s.two && !(s.id in ownKeys()) ? s.two[ON_MAC ? 0 : 1] : undefined) : keyText(key, ON_MAC);
}
/** "Save (⌘S)" */
export const withKeys = (words: string, id: string): string => {
  const keys = keysText(id);
  return keys === undefined ? words : `${words} (${keys})`;
};

let second = false;
let last: { e: Pressed; is: boolean } | null = null;
/** The second of two keys the editor waits for, like ⌘K ⌘0. Every listener asks, so it is worked out once for each press. */
export function isSecond(e: Pressed & { target?: EventTarget | null }): boolean {
  if (last?.e === e) return last.is;
  const key = pressed(e);
  if (key === "") return false;
  const is = second;
  const inText = typeof Element !== "undefined" && e.target instanceof Element && e.target.closest(".monaco-editor") !== null;
  const holder = holderOf(key, ownKeys(), ON_MAC);
  second = !is && inText && key === (ON_MAC ? "cmd+k" : "ctrl+k") && (holder === null || holder.id === "go");
  last = { e, is };
  return is;
}
