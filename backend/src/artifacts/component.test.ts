import { test } from "node:test";
import assert from "node:assert/strict";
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
