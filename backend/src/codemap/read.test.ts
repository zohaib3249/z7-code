import assert from "node:assert/strict";
import { test } from "node:test";
import { readCode } from "./read.ts";
import type { Lang } from "./types.ts";

const lines = async (text: string, lang: Lang) => {
  const f = await readCode(text, lang);
  return { f, said: f.symbols.map((s) => `${s.kind} ${s.parent === null ? "" : `${f.symbols[s.parent]!.name}.`}${s.name} ${s.line}-${s.end}${s.doc ? ` "${s.doc}"` : ""}`) };
};

test("Python: classes, methods, docstrings, routes and constants", async () => {
  const { f, said } = await lines(
    `"""Orders of the shop."""
from shop.db import Base, connect as open_db

LIMIT = 5

class Order(Base):
    """One order."""

    def total(self) -> int:
        """What it costs."""
        return add(self.lines)

@router.get("/orders/{id}")
async def one(id: str):
    return open_db().find(id)
`,
    "python",
  );
  assert.equal(f.doc, "Orders of the shop.");
  assert.deepEqual(said, ["constant LIMIT 4-4", 'class Order 6-11 "One order."', 'method Order.total 9-11 "What it costs."', "function one 13-15", "route GET /orders/{id} 13-15"]);
  assert.ok(f.uses.some((u) => u.name === "Base" && u.how === "extends"));
  assert.ok(f.uses.some((u) => u.name === "add" && u.how === "calls" && f.symbols[u.by!]!.name === "total"));
  assert.ok(f.imports.some((i) => i.name === "connect" && i.as === "open_db" && i.from === "shop.db"));
});

test("React and TypeScript: components, hooks, types, and what is shown", async () => {
  const { f, said } = await lines(
    `import { Row } from "./Row";
/** What a list needs. */
export interface Props { id: string }
/** All orders. */
export const Orders = ({ id }: Props) => { const all = useOrders(id); return <Row all={all} />; };
export default function useOrders(id: string) { return load(id); }
class Store { /** Kept. */ save() { return this.items; } }
app.post("/orders", create);
`,
    "tsx",
  );
  assert.deepEqual(said, ['interface Props 3-3 "What a list needs."', 'component Orders 5-5 "All orders."', "hook useOrders 6-6", "class Store 7-7", 'method Store.save 7-7 "Kept."', "route POST /orders 8-8"]);
  assert.ok(f.uses.some((u) => u.name === "Row" && u.how === "shows"));
  assert.ok(f.uses.some((u) => u.name === "useOrders" && u.how === "calls"));
});

test("Flutter: widgets, their state, enums and routes", async () => {
  const { said } = await lines(
    `import 'package:flutter/material.dart';
/// The first page.
class Home extends StatelessWidget {
  const Home({super.key});
  @override
  Widget build(BuildContext context) => Card(child: Text(title()));
  /// Its title.
  String title() => 'x';
}
enum Size { small, big }
final routes = [GoRoute(path: '/home', builder: (_, __) => const Home())];
`,
    "dart",
  );
  assert.ok(said.includes('widget Home 3-9 "The first page."'), said.join("\n"));
  assert.ok(said.includes('method Home.title 8-8 "Its title."'));
  assert.ok(said.includes("enum Size 10-10"));
  assert.ok(said.some((s) => s.startsWith("route ") && s.includes("/home")));
});

test("Go: types, methods on them, functions", async () => {
  const { said } = await lines("package shop\n\n// Order is one order.\ntype Order struct{ ID string }\n\n// Total is what it costs.\nfunc (o *Order) Total() int { return sum(o) }\n\nfunc sum(o *Order) int { return 1 }\n", "go");
  assert.ok(said.includes('class Order 4-4 "Order is one order."'), said.join("\n"));
  assert.ok(said.some((s) => s.startsWith("method ") && s.includes("Total 7-7")));
  assert.ok(said.includes("function sum 9-9"));
});

test("a line drawn over a part is no comment of what stands below, and half a file is still read", async () => {
  const { said } = await lines("// ── Orders ─────\nfunction a() {}\n// -----\n// Kept.\nfunction b() {}\n", "javascript");
  assert.deepEqual(said, ["function a 2-2", 'function b 5-5 "Kept."']);
  assert.ok((await lines("function good() { return 1; }\nfunction bad( {\n", "javascript")).said.some((s) => s.startsWith("function good")));
});
