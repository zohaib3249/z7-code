import { test } from "node:test";
import assert from "node:assert/strict";
import { contrast, iconSet, themeNames, themeRules, tokenOf } from "./extensionLook.ts";

test("a theme's colours come to the editor's names: the most exact rule counts, of the same the last", () => {
  const rules = themeRules({ rules: [
    { scopes: ["keyword"], foreground: "#f00" },
    { scopes: ["keyword.control"], foreground: "#00ff00", fontStyle: "italic" },
    { scopes: ["entity.name"], foreground: "#111111" },
    { scopes: ["entity.name.function"], foreground: "#222222" },
    { scopes: ["entity.name.function"], foreground: "#333333aa" },
    { scopes: ["source.js comment"], foreground: "#999999" },
  ] });
  const of = (token: string) => rules.find((r) => r.token === token);
  assert.deepEqual(of("keyword"), { token: "keyword", foreground: "00ff00", fontStyle: "italic" });
  assert.equal(of("keyword.operator")?.foreground, "ff0000");
  assert.equal(of("function")?.foreground, "333333");
  assert.equal(of("type")?.foreground, "111111");
  // Nothing is said for it, so the app's own stays.
  assert.equal(of("comment"), undefined);
});

test("the rest of the page takes on the theme and stays readable, whatever the theme says", () => {
  assert.equal(themeNames({ dark: true, colors: {} }), null);
  for (const [dark, colors] of [
    [true, { "editor.background": "#282A36", "editor.foreground": "#F8F8F2", "sideBar.background": "#21222C", focusBorder: "#6272A4" }],
    [false, { "editor.background": "#fdf6e3", "editor.foreground": "#657b83", "button.background": "#ac9d57" }],
    // Its text can't be told from what is behind it.
    [true, { "editor.background": "#222222", "editor.foreground": "#252525", "sideBar.background": "#eeeeee" }],
  ] as const) {
    const n = themeNames({ dark, colors })!;
    for (const [on, under] of [["ink", "page"], ["ink", "canvas"], ["quiet", "page"], ["quiet", "canvas"], ["accent", "page"]] as const) assert.ok(contrast(n[on]!, n[under]!) >= 4.4, `${on} on ${under}: ${contrast(n[on]!, n[under]!)}`);
  }
});

test("pictures of an added icon set, and scopes of a language", () => {
  const set = iconSet({ id: "a.b#0", names: { file: "f", fileExtensions: { ts: "t" } }, pictures: { f: "<svg/>", t: "data:image/png;base64,AA" } });
  assert.equal(set.fileExtensions!.ts, "t");
  assert.equal(set.picture("f"), "data:image/svg+xml,%3Csvg%2F%3E");
  assert.equal(set.picture("t"), "data:image/png;base64,AA");
  assert.equal(set.picture("constructor"), null);
  assert.equal(tokenOf(["source.zig", "meta.function", "entity.name.function.zig"]), "function");
  assert.equal(tokenOf(["source.zig", "string.quoted.double.zig", "constant.character.escape.zig"]), "string.escape");
  assert.equal(tokenOf(["source.zig", "comment.line", "meta.unknown"]), "comment");
  assert.equal(tokenOf(["source.zig"]), "");
});
