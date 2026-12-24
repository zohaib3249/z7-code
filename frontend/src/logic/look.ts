// How the app looks: colours, corners, letters. Kept per browser. index.css makes every colour out of the few numbers set here.
import { retell } from "./theme.ts";

/** `hue` = the colour of buttons and links, `strong` = how much of it, `tint` = how much of `base` is in the greys. */
interface Colours {
  name: string;
  hue: number;
  strong: number;
  base: number;
  tint: number;
}
export const COLOURS = {
  midnight: { name: "Midnight", hue: 277, strong: 0.21, base: 278, tint: 1 },
  aurora: { name: "Aurora", hue: 300, strong: 0.21, base: 290, tint: 1.2 },
  ocean: { name: "Ocean", hue: 232, strong: 0.14, base: 235, tint: 1.1 },
  forest: { name: "Forest", hue: 160, strong: 0.12, base: 165, tint: 0.8 },
  ember: { name: "Ember", hue: 38, strong: 0.16, base: 45, tint: 0.7 },
  graphite: { name: "Graphite", hue: 264, strong: 0.21, base: 285, tint: 0.12 },
} as const satisfies Record<string, Colours>;
export type ColoursId = keyof typeof COLOURS | "own";

export const CONTRASTS = { normal: "Normal", high: "High" } as const;
export const SIZES = { small: "Small", normal: "Normal", large: "Large" } as const;
export const CORNERS = { sharp: "Sharp", normal: "Normal", round: "Round" } as const;
export const WIDTHS = { normal: "Normal", wide: "Wide", full: "Full" } as const;
export const LETTERS = { system: "Your computer’s", geist: "Geist" } as const;

export interface Look {
  colours: ColoursId;
  /** For "own": 0 to 360. */
  hue: number;
  contrast: keyof typeof CONTRASTS;
  size: keyof typeof SIZES;
  corners: keyof typeof CORNERS;
  width: keyof typeof WIDTHS;
  letters: keyof typeof LETTERS;
  /** A soft light in the colour of the app. */
  glow: boolean;
  motion: boolean;
}
export const USUAL: Look = { colours: "midnight", hue: 330, contrast: "normal", size: "normal", corners: "normal", width: "normal", letters: "system", glow: true, motion: true };

/** What was saved, and the usual for whatever is missing or not known here. */
export function readLook(saved: string | null): Look {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(saved ?? "{}");
    if (typeof parsed === "object" && parsed !== null) raw = parsed as Record<string, unknown>;
  } catch {
    // The usual, then.
  }
  const one = <K extends string>(value: unknown, of: Record<K, unknown>, usual: K): K => (typeof value === "string" && Object.hasOwn(of, value) ? (value as K) : usual);
  return {
    colours: raw.colours === "own" ? "own" : one(raw.colours, COLOURS, "midnight"),
    hue: typeof raw.hue === "number" && raw.hue >= 0 && raw.hue <= 360 ? raw.hue : USUAL.hue,
    contrast: one(raw.contrast, CONTRASTS, USUAL.contrast),
    size: one(raw.size, SIZES, USUAL.size),
    corners: one(raw.corners, CORNERS, USUAL.corners),
    width: one(raw.width, WIDTHS, USUAL.width),
    letters: one(raw.letters, LETTERS, USUAL.letters),
    glow: raw.glow !== false,
    motion: raw.motion !== false,
  };
}

export const coloursOf = (id: ColoursId, hue: number): Colours => (id === "own" ? { name: "Your own", hue, strong: 0.17, base: hue, tint: 0.9 } : COLOURS[id]);

/** A few of the colours as index.css makes them, to show a look before it is picked. */
export function sample({ hue, strong, base, tint }: Colours, dark: boolean) {
  const grey = (l: number, c: number) => `oklch(${l} ${c * tint} ${base})`;
  return dark
    ? { page: grey(0.15, 0.02), bar: grey(0.175, 0.022), card: grey(0.235, 0.024), line: grey(0.4, 0.02), main: `oklch(0.52 ${strong} ${hue})`, second: `oklch(0.68 ${strong * 0.8} ${hue + 55})` }
    : { page: grey(0.997, 0.002), bar: grey(0.98, 0.006), card: grey(0.945, 0.01), line: grey(0.84, 0.01), main: `oklch(0.52 ${strong} ${hue})`, second: `oklch(0.68 ${strong * 0.8} ${hue + 55})` };
}

const KEY = "z7:look";
let now: Look = USUAL;
export const getLook = (): Look => now;

function show(look: Look) {
  now = look;
  const { hue, strong, base, tint } = coloursOf(look.colours, look.hue);
  const html = document.documentElement;
  for (const [name, value] of Object.entries({ "--main-h": hue, "--main-c": strong, "--base-h": base, "--tint": tint })) html.style.setProperty(name, String(value));
  Object.assign(html.dataset, { contrast: look.contrast, size: look.size, corners: look.corners, width: look.width, letters: look.letters, glow: look.glow ? "on" : "off", motion: look.motion ? "on" : "off" });
  retell();
}
export function setLook(patch: Partial<Look>) {
  const next = { ...now, ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  show(next);
}
export const isUsual = (look: Look): boolean => (Object.keys(USUAL) as (keyof Look)[]).every((k) => k === "hue" || look[k] === USUAL[k]);

/** Nothing slides or fades: the user's wish here, or for the whole computer. */
export const isStill = (): boolean => !now.motion || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Once, before anything is drawn. */
export function startLook() {
  show(readLook(localStorage.getItem(KEY)));
  addEventListener("storage", (e) => (e.key === KEY || e.key === null) && show(readLook(localStorage.getItem(KEY))));
}
