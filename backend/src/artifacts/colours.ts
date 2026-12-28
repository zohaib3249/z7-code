import { readFileSync } from "node:fs";
import { join } from "node:path";

// What every page made by an agent begins with: the app's colours and a look for every plain element. The colours are
// read from the app's own style, so they can't grow apart.

const app = (name: string) => readFileSync(join(import.meta.dirname, "../../../frontend/src", name), "utf8");
export const own = (name: string) => readFileSync(join(import.meta.dirname, "frame", name), "utf8");

const css = app("index.css");
const numbers = new Map([.../\n  :root \{\n([\s\S]*?)&\[/.exec(css)![1]!.matchAll(/--([\w-]+): ([\d.]+);/g)].map((m) => [m[1]!, m[2]!]));
/** Plain colours, as the app is at first: a page has none of the numbers the app makes its colours from, and may be sent to somebody. */
const theme = /@theme \{[\s\S]*?\n\}/
  .exec(css)![0]
  .replace(/var\(--([\w-]+)\)/g, (whole, name: string) => numbers.get(name) ?? whole)
  .replace(/oklch\(((?:[^()]|\([^()]*\))*)\)/g, (_, inside: string) => {
    const [l, c, h, alpha = "1"] = inside.replace(/calc\([^()]*\)/g, (sum) => String(worth(sum))).split(/[\s/]+/);
    return hex(Number(l), Number(c), Number(h), Number(alpha));
  });
/** "calc(0.21 * 0.95)" and "calc(277 + 55)": all there is in index.css. */
function worth(sum: string): number {
  const [a, sign, b] = sum.slice(5, -1).split(" ");
  return sign === "*" ? Number(a) * Number(b) : Number(a) + Number(b);
}
function hex(l: number, c: number, h: number, alpha: number): string {
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  const [L, M, S] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((x) => x ** 3) as [number, number, number];
  const parts = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S].map((x) => {
    const y = Math.min(1, Math.max(0, x));
    return y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055;
  });
  return `#${[...parts, ...(alpha < 1 ? [alpha] : [])].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("")}`;
}
/** For Tailwind, with every name in it. */
export const THEME = theme.replace("@theme {", "@theme static {");
const names = [...theme.matchAll(/--color-([\w-]+): (light-dark\(#\w+, #\w+\)|#\w+);/g)].map((m) => `--${m[1]}:${m[2]}`);
const series = /:root \{[\s\S]*?\n\}/.exec(app("artifacts.css"))![0].replace(/\s+/g, " ");
/** The eight colours by name, for classes: bg-blue, bg-blue-soft behind text, text-blue-ink for text on it. The names are those in frontend/src/kit/ui.tsx. */
const EIGHT = ["blue", "orange", "green", "yellow", "purple", "teal", "pink", "grey"];
export const NAMED = `@theme static {${EIGHT.map((n, i) => `--color-${n}: var(--series-${i + 1}); --color-${n}-soft: color-mix(in oklab, var(--series-${i + 1}) 14%, var(--page)); --color-${n}-ink: color-mix(in oklab, var(--series-${i + 1}) 62%, var(--ink));`).join(" ")}}`;
/** As --page, --ink and so on, and --series-1 to --series-8 for charts. */
export const COLOURS = `:root{${names.join(";")}}${series}`;
export const PLAIN = own("plain.css").replace(/\/\*[\s\S]*?\*\/|\s*\n\s*/g, " ");
/** In a layer: weaker than anything a page says itself. */
export const LOOK = `<style>${COLOURS}@layer base{${PLAIN}}</style><script>${oneLine(own("tables.js"))}</script>`;

/** Without its comments and line ends. Our own script only: every statement in it ends with a semicolon or a bracket. */
export function oneLine(script: string): string {
  return script
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("//"))
    .join(" ")
    .replaceAll("</script", "<\\/script");
}
