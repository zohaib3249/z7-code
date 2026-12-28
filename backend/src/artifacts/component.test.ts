import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { own } from "./colours.ts";
import { compileComponent } from "./component.ts";

test("a component becomes a page with its Tailwind classes", async () => {
  const { html, mistakes } = await compileComponent('import { Page } from "ui";\nexport default () => <Page title="Hi"><p className="p-4">a</p></Page>;');
  assert.deepEqual(mistakes, []);
  assert.match(html!, /\.p-4/);
});

test("what older components use is still there", async () => {
  const { mistakes } = await compileComponent('import { Page, Card, Grid, Stat, Badge, Note, Table } from "ui";\nimport { Clock } from "icons";\nexport default () => <Page title="a"><Grid><Stat label="a" value={1} icon={Clock} /></Grid><Card title="b"><Note tone="bad" title="c">d</Note><Badge tone="good">e</Badge><Table rows={[]} height={300} /></Card></Page>;');
  assert.deepEqual(mistakes, []);
});

test("mistakes are told with their line: an import that is not there, a missing part, broken text, nothing to show", async () => {
  const wrong = await compileComponent('import { Page, Crad } from "ui";\nimport { Bar } from "recharts";\nexport default () => <Page title="x"><Crad /><Bar /></Page>;');
  assert.equal(wrong.html, null);
  assert.ok(wrong.mistakes.some((m) => m.line === 1 && m.text.includes("Crad")));
  assert.ok(wrong.mistakes.some((m) => m.line === 2 && m.text.includes("recharts")));
  const broken = await compileComponent("export default () => {\n  return <b>x;\n}");
  assert.equal(broken.html, null);
  assert.ok(broken.mistakes.length > 0);
  assert.equal((await compileComponent("const a = 1;")).html, null);
});

test("text that closes a script can't get out of the page", async () => {
  const { html } = await compileComponent('export default () => <b>{"</script><script>alert(1)</script>"}</b>;');
  assert.ok(!html!.includes("</script><script>alert(1)"));
});

test("a drawing brings Mermaid along, a page without one does not; colours have classes", async () => {
  const drawn = await compileComponent('import { Page } from "ui";\nimport { Architecture, Diagram } from "diagrams";\nexport default () => <Page color="blue" title="a"><p className="bg-pink-soft text-pink-ink">b</p><Architecture layers={[]} /><Diagram text={`flowchart TD\n A:::service --> B`} /></Page>;');
  assert.deepEqual(drawn.mistakes, []);
  assert.match(drawn.html!, /<script src="\/lib\/mermaid\.js" crossorigin><\/script><script src="\/lib\/kit\.js"/);
  assert.match(drawn.html!, /\.bg-pink-soft/);
  assert.match(drawn.html!, /--color-pink-ink: ?color-mix/);
  const plain = await compileComponent('import { Architecture } from "diagrams";\nexport default () => <Architecture layers={[]} />;');
  assert.doesNotMatch(plain.html!, /mermaid/);
});

test("a diagram gets the app's colours by name, but not over its own, and only where Mermaid knows them", async () => {
  const look = new Function(`${own("diagram.js")};return diagramLook`)() as (text: string, look: object) => { text: string };
  const colors = { page: "#ffffff", card: "#ffffff", ink: "#111111", quiet: "#666666", line: "#dddddd", accent: "#0000ff", raised: "#eeeeee", edge: "#cccccc", series: Array(8).fill("#2f6cc0") };
  const of = (text: string) => look(text, { dark: false, colors }).text;
  assert.match(of("flowchart TD\n A[Api]:::service --> B[(db)]:::database"), /classDef service fill:#[0-9a-f]{6},stroke:#[0-9a-f]{6},color:#111111\nclassDef database /);
  assert.equal(of("flowchart TD\n A:::service\n classDef service fill:#fff").match(/classDef service/g)!.length, 1);
  assert.match(of("stateDiagram-v2\n a --> b\n class a,b green"), /classDef green /);
  assert.doesNotMatch(of("flowchart TD\n A:::mine"), /classDef/);
  assert.equal(of("sequenceDiagram\n A->>B: x:::service"), "sequenceDiagram\n A->>B: x:::service");
});

test("the same kinds have the same colours in both sorts of drawings", () => {
  const kinds = new Map([.../const KINDS = \{ (.*?) \};/.exec(own("diagram.js"))![1]!.matchAll(/(\w+): (\d)/g)].map((m) => [m[1]!, m[2]!]));
  const parts = [...readFileSync(join(import.meta.dirname, "../../../frontend/src/kit/diagrams.tsx"), "utf8").matchAll(/^  (\w+): \{ word: "[^"]+", color: (\d)/gm)];
  assert.ok(parts.length > 8);
  for (const [, kind, colour] of parts) assert.equal(kinds.get(kind!), colour, kind);
});
