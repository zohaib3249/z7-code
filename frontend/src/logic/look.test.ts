import { test } from "node:test";
import assert from "node:assert/strict";
import { COLOURS, coloursOf, isUsual, readLook, USUAL } from "./look.ts";

/** oklch to the light a screen gives, for the contrast of two colours. */
function light(l: number, c: number, h: number): number {
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  const [L, M, S] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((x) => x ** 3) as [number, number, number];
  const rgb = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S].map((x) => Math.min(1, Math.max(0, x))) as [number, number, number];
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const contrast = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);

test("a saved look: what is missing, broken or unknown is the usual", () => {
  assert.deepEqual(readLook(null), USUAL);
  assert.deepEqual(readLook("{"), USUAL);
  assert.deepEqual(readLook("null"), USUAL);
  assert.deepEqual(readLook('{"colours":"pink","hue":999,"size":"toString","glow":false}'), { ...USUAL, glow: false });
  assert.equal(readLook('{"colours":"own","hue":120}').colours, "own");
  assert.equal(isUsual({ ...USUAL, hue: 1 }), true);
  assert.equal(isUsual({ ...USUAL, corners: "sharp" }), false);
});

test("buttons and links can be read in every colour, light and dark", () => {
  const all = [...Object.values(COLOURS), ...Array.from({ length: 24 }, (_, i) => coloursOf("own", i * 15))];
  for (const c of all) {
    const say = `${c.name} ${c.hue}`;
    assert.ok(contrast(1, light(0.52, c.strong, c.hue)) >= 4.5, `${say}: button ${contrast(1, light(0.52, c.strong, c.hue))}`);
    assert.ok(contrast(light(0.967, 0.008, c.base), light(0.49, c.strong * 0.95, c.hue)) >= 4.5, `${say}: light link`);
    assert.ok(contrast(light(0.235, 0.024 * c.tint, c.base), light(0.8, c.strong * 0.5, c.hue)) >= 4.5, `${say}: dark link`);
  }
});
