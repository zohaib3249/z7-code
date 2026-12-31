import type { IconParts, ThemeParts, ThemeRule } from "../../../shared/extensions.ts";
import type { IconNames, IconSet } from "./fileIcons.ts";

// Themes of VS Code name colours by "scopes"; the editor here has names of its own. This is between the two.

/** For each name the editor knows: the scopes that mean the same, the closest first. */
const TOKENS: Record<string, readonly string[]> = {
  comment: ["comment"],
  keyword: ["keyword.control", "keyword", "storage.type", "storage"],
  string: ["string.quoted", "string"],
  "string.escape": ["constant.character.escape"],
  number: ["constant.numeric", "constant"],
  regexp: ["string.regexp", "string"],
  type: ["entity.name.type", "support.type", "support.class", "entity.name.class"],
  tag: ["entity.name.tag"],
  "attribute.name": ["entity.other.attribute-name"],
  "attribute.value": ["string.quoted", "string"],
  delimiter: ["punctuation", "meta.brace"],
  "delimiter.parenthesis": ["punctuation", "meta.brace"],
  "keyword.operator": ["keyword.operator", "keyword"],
  "string.key.json": ["support.type.property-name.json", "support.type.property-name"],
  "string.value.json": ["string.quoted", "string"],
  variable: ["variable.other", "variable"],
  annotation: ["entity.name.function.decorator", "meta.decorator", "entity.name.function"],
  decorator: ["entity.name.function.decorator", "meta.decorator", "entity.name.function"],
  "string.sql": ["string.quoted", "string"],
  "predefined.sql": ["support.function", "entity.name.function"],
  "operator.sql": ["keyword.operator", "keyword"],
  "tag.python": ["entity.name.function.decorator", "entity.name.function"],
  namespace: ["entity.name.namespace", "entity.name.type.module", "entity.name.type"],
  class: ["entity.name.type.class", "entity.name.class", "entity.name.type", "support.class"],
  enum: ["entity.name.type.enum", "entity.name.type"],
  interface: ["entity.name.type.interface", "entity.name.type"],
  typeParameter: ["entity.name.type.parameter", "entity.name.type"],
  parameter: ["variable.parameter", "variable"],
  property: ["variable.other.property", "variable.other.object.property", "variable.other", "variable"],
  enumMember: ["variable.other.enummember", "variable.other.constant", "constant"],
  constant: ["variable.other.constant", "constant.other", "constant.language", "constant"],
  function: ["entity.name.function", "support.function"],
  method: ["entity.name.function.member", "entity.name.function", "support.function"],
};

/** What a theme says for one scope: the rule that names it most exactly, of the same the last. Rules for a place inside of another are left out. */
function said(rules: readonly ThemeRule[], scope: string): { foreground?: string; fontStyle?: string } {
  const best = { foreground: -1, fontStyle: -1 };
  const out: { foreground?: string; fontStyle?: string } = {};
  for (const rule of rules)
    for (const s of rule.scopes) {
      if (scope !== s && !scope.startsWith(`${s}.`)) continue;
      for (const key of ["foreground", "fontStyle"] as const) if (rule[key] !== undefined && s.length >= best[key]) [best[key], out[key]] = [s.length, rule[key]];
    }
  return out;
}

/** "#abc" and "#abcd" in full. */
export const full = (hex: string): string => (hex.length <= 5 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex).toLowerCase();

export function themeRules(theme: Pick<ThemeParts, "rules">): { token: string; foreground?: string; fontStyle?: string }[] {
  return Object.entries(TOKENS).flatMap(([token, scopes]) => {
    let foreground: string | undefined;
    let fontStyle: string | undefined;
    for (const scope of scopes) {
      const one = said(theme.rules, scope);
      if (one.foreground === undefined) continue;
      ({ foreground, fontStyle } = one);
      break;
    }
    return foreground === undefined ? [] : [{ token, foreground: full(foreground).slice(1, 7), ...(fontStyle !== undefined ? { fontStyle: fontStyle.trim() } : {}) }];
  });
}

type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(full(hex).slice(i, i + 2), 16)) as unknown as Rgb;
const alpha = (hex: string): number => (full(hex).length === 9 ? parseInt(full(hex).slice(7), 16) / 255 : 1);
const hex = (c: Rgb): string => `#${c.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
/** `share` of `a`, the rest of `b`. */
const mix = (a: string, b: string, share: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return hex(x.map((n, i) => n * share + y[i]! * (1 - share)) as unknown as Rgb);
};
const light = (c: string): number => {
  const [r, g, b] = rgb(c).map((n) => (n / 255 <= 0.03928 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4)) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** How well one is read on the other, from 1 to 21. */
export const contrast = (a: string, b: string): number => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

/** The colours of the app's own names (`--color-page` and so on) that go with a theme, always readable. Null = it says too little. */
export function themeNames({ colors, dark }: Pick<ThemeParts, "colors" | "dark">): Record<string, string> | null {
  const back = colors["editor.background"];
  if (!back) return null;
  const page = full(back).slice(0, 7);
  /** The first of them, as it looks on the page. */
  const first = (names: string[], good: (c: string) => boolean = () => true) => names.flatMap((n) => (colors[n] ? [mix(colors[n]!, page, alpha(colors[n]!))] : [])).find(good);
  const plain = dark ? "#e6e6e6" : "#1f1f1f";
  const ink = first(["editor.foreground", "foreground"], (c) => contrast(c, page) >= 4.5) ?? plain;
  const canvas = first(["sideBar.background", "activityBar.background"], (c) => contrast(ink, c) >= 4.5) ?? page;
  let quiet = ink;
  for (let share = 0.6; share <= 1; share += 0.05) if (Math.min(contrast((quiet = mix(ink, page, share)), page), contrast(quiet, canvas)) >= 4.5) break;
  const accent = first(["textLink.foreground", "focusBorder", "button.background", "editorCursor.foreground"], (c) => contrast(c, page) >= 4.5) ?? ink;
  const over = (share: number) => mix(ink, page, share);
  return { page, canvas, ink, quiet, accent, card: over(0.03), float: over(0.05), raised: over(0.07), lifted: over(0.12), hover: `${hex(rgb(ink))}12`, picked: `${hex(rgb(ink))}24`, line: over(0.13), edge: over(0.26) };
}

/** An added icon set as the app's own ones are. */
export function iconSet({ names, pictures }: IconParts): IconSet {
  const drawn = new Map<string, string>();
  return {
    ...(names as IconNames & { light?: IconNames }),
    picture(name) {
      if (!Object.hasOwn(pictures, name)) return null;
      const known = drawn.get(name);
      if (known) return known;
      const it = pictures[name]!;
      const address = it.startsWith("data:") ? it : `data:image/svg+xml,${encodeURIComponent(it)}`;
      drawn.set(name, address);
      return address;
    },
  };
}

/** The editor's names again, now for the scopes a language file gives. */
const SCOPES: readonly (readonly [string, string])[] = Object.entries({
  comment: "comment", "string.regexp": "regexp", string: "string", "constant.character.escape": "string.escape", "constant.numeric": "number", constant: "constant",
  "keyword.operator": "delimiter", keyword: "keyword", storage: "keyword", "variable.language": "keyword", "variable.parameter": "parameter", "variable.other.property": "property", "variable.other.constant": "constant", variable: "variable",
  "entity.name.function": "function", "support.function": "function", "entity.name.tag": "tag", "entity.other.attribute-name": "attribute.name", "entity.name.namespace": "namespace", "entity.name": "type", "entity.other.inherited-class": "type", "support.type.property-name": "property", "support.type": "type", "support.class": "type", "support.constant": "constant",
  "markup.heading": "keyword", "markup.inline.raw": "string", "meta.decorator": "decorator", "punctuation.definition.string": "string", "punctuation.definition.comment": "comment", "punctuation.definition.tag": "delimiter", punctuation: "delimiter", "meta.brace": "delimiter",
}).sort((a, b) => b[0].length - a[0].length);
/** From the outermost scope to the innermost; the innermost that means something counts. */
export function tokenOf(scopes: readonly string[]): string {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i]!;
    const hit = SCOPES.find(([start]) => s === start || s.startsWith(`${start}.`));
    if (hit) return hit[1];
  }
  return "";
}
