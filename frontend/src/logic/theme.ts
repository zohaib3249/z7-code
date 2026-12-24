/** Light or dark: as the computer is set, unless the user picked one. Kept per browser. */
export const THEMES = { auto: "Same as this computer", light: "Light", dark: "Dark" } as const;
export type Theme = keyof typeof THEMES;

const KEY = "z7:theme";
const DARK = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

export const readTheme = (saved: string | null): Theme => (saved === "light" || saved === "dark" ? saved : "auto");
export const getTheme = (): Theme => readTheme(document.documentElement.dataset.theme ?? null);

/** For what needs a real colour and not a name, like the editor and the terminal. */
export const isDark = (): boolean => (getTheme() === "auto" ? matchMedia(DARK).matches : getTheme() === "dark");

function show(theme: Theme) {
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  retell();
}
/** The colours are others now. */
export function retell() {
  for (const tell of listeners) tell();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colour("canvas"));
}

export function setTheme(theme: Theme) {
  if (theme === "auto") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, theme);
  show(theme);
}

/** Calls `fn` after every switch, also one the computer makes in the evening. Gives back how to stop. */
export function onTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let probe: HTMLElement | undefined;
let dot: CanvasRenderingContext2D | null | undefined;
/** A name of index.css as the editor and the terminal need it: "#rrggbbaa". */
export const colour = (name: string, strength = 1): string => drawn(`--color-${name}`, strength);
/** `dark` = in dark or light, whatever the app shows right now. */
export function drawn(variable: string, strength = 1, dark?: boolean): string {
  if (!probe) {
    probe = document.createElement("span");
    probe.hidden = true;
    document.body.append(probe);
    dot = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  }
  probe.style.colorScheme = dark === undefined ? "" : dark ? "dark" : "light";
  probe.style.color = `var(${variable})`;
  if (!dot) return "#888888ff";
  // Drawn once: the browser may name a colour in many ways.
  dot.clearRect(0, 0, 1, 1);
  dot.fillStyle = getComputedStyle(probe).color;
  dot.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 255] = dot.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b, a * strength].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

/** Once, before anything is drawn. */
export function startTheme() {
  show(readTheme(localStorage.getItem(KEY)));
  matchMedia(DARK).addEventListener("change", () => getTheme() === "auto" && show("auto"));
  // Picked in another tab.
  addEventListener("storage", (e) => (e.key === KEY || e.key === null) && show(readTheme(localStorage.getItem(KEY))));
}
