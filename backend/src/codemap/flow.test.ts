import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { CodeMap } from "./codeMap.ts";
import { pickedFor, withLink } from "./links.ts";
import { codeMapTool } from "./tool.ts";

const BACK = {
  "requirements.txt": "django\ndjangorestframework\n",
  "shop/models.py": "from django.db import models\n\nclass Order(models.Model):\n    number = models.CharField()\n    total = models.DecimalField()\n    secret_note = models.TextField(blank=True)\n    created_at = models.DateTimeField(auto_now_add=True)\n",
  "shop/serializers.py": 'from rest_framework import serializers\nfrom .models import Order\n\nclass LineSerializer(serializers.Serializer):\n    sku = serializers.CharField()\n    weight_grams = serializers.IntegerField(required=False)\n\nclass OrderSerializer(serializers.ModelSerializer):\n    lines = LineSerializer(many=True)\n    pin = serializers.CharField(write_only=True)\n    class Meta:\n        model = Order\n        fields = ["id", "number", "total", "secret_note", "created_at", "lines", "pin"]\n',
  "shop/views.py": 'from rest_framework import viewsets\nfrom rest_framework.decorators import action\nfrom rest_framework.response import Response\nfrom .serializers import OrderSerializer\n\nclass OrderViewSet(viewsets.ModelViewSet):\n    """Orders of the shop."""\n    serializer_class = OrderSerializer\n\n    def get_queryset(self):\n        return find(self.request.query_params.get("state"))\n\n    @action(detail=True, methods=["post"])\n    def cancel(self, request, pk=None):\n        """Takes an order back."""\n        reason = request.data.get("reason")\n        return Response({"done": True, "refunded_total": 3})\n\n    @action(detail=False, methods=["get"])\n    def lost(self, request):\n        return Response({"a": 1})\n',
  "shop/urls.py": 'from rest_framework.routers import DefaultRouter\nfrom .views import OrderViewSet\nrouter = DefaultRouter()\nrouter.register("api/orders", OrderViewSet)\nurlpatterns = router.urls\n',
};
const FRONT = {
  "package.json": '{"dependencies":{"next":"1","react":"1"}}',
  "app/orders/page.tsx": 'import { Orders } from "../../ui/Orders";\nexport default function OrdersPage() { return <Orders />; }\n',
  "app/about/page.tsx": "export default function AboutPage() { return <p>us</p>; }\n",
  "ui/Orders.tsx": 'import { api } from "../lib/api";\nexport function Orders() {\n  const all = useLoad(() => api.orders.list());\n  return <ul>{all.map((o) => <li key={o.id} onClick={() => api.orders.cancel(o.id)}>{o.number} {o.total} {o.lines.map((l) => l.sku)}</li>)}</ul>;\n}\n',
  "ui/Other.tsx": "export const Other = ({ x }) => <p>{x.createdAt}</p>;\n",
  "lib/api.ts": 'import { ordersApi } from "./orders";\nexport const api = { orders: ordersApi };\n',
  "lib/orders.ts": 'export const ordersApi = {\n  list: () => fetch("/api/orders/").then((r) => r.json()),\n  cancel: (id: string) => fetch(`/api/orders/${id}/cancel/`, { method: "POST" }),\n  gone: () => fetch("/api/nobody/"),\n};\n',
  "docs/notes.md": "# Notes\n",
};

function home(t: TestContext, folders: Record<string, Record<string, string>>, linked: Record<string, string[]> = {}) {
  const root = mkdtempSync(join(tmpdir(), "flow-"));
  for (const [folder, files] of Object.entries(folders)) for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, folder, path)), { recursive: true });
    writeFileSync(join(root, folder, path), text);
  }
  const map = new CodeMap({ file: join(root, "map.db"), isOn: () => true, repos: () => [], tell: () => {} });
  t.after(() => {
    map.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const place = (name: string) => ({ title: name, folder: join(root, name) });
  return {
    root,
    ask: async (name: string, given: Record<string, string>) => String(await codeMapTool({ map, here: () => place(name), others: () => Object.keys(folders).map(place), linked: (f) => (linked[f.slice(root.length + 1)] ?? []).map(place), mayRead: () => true }).run(given, "1", undefined)),
  };
}
const under = (at: string, files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([p, text]) => [`${at}/${p}`, text]));

test("an API says what it takes and gives, and which of it nobody reads", async (t) => {
  const { ask } = home(t, { one: { ...under("be", BACK), ...under("fe", FRONT) } });
  const list = await ask("one", { do: "apis", words: "/api/orders/" });
  assert.match(list, /^GET\|POST \/api\/orders\/ → OrderViewSet \(be\/shop\/views\.py:6\) — Orders of the shop\.\n/);
  assert.match(list, /GET query: state\nGET gives: \[\]\{id,number,total:num,secret_note,created_at:date,lines\[\]\{sku,weight_grams:num\}\}\n/);
  assert.match(list, /POST takes: number,total:num,secret_note\?,lines\[\]\{sku,weight_grams\?:num\},pin\n/);
  assert.match(list, /GET read by nobody: secret_note, lines\[\]\.weight_grams\nGET not read on the pages that ask for it: created_at\n/);
  assert.match(list, /asked by: ordersApi\.list \(fe\/lib\/orders\.ts:2\)\non pages: \/orders$/);
  assert.match(await ask("one", { do: "apis", words: "cancel" }), /takes: reason\?\ngives: done:bool,refunded_total:num/);
  const waste = await ask("one", { do: "unused" });
  assert.match(waste, /^\/api\/orders\/: secret_note, lines\[\]\.weight_grams$/m);
  assert.match(waste, /Asked for by no code here:\n[\s\S]*GET \/api\/orders\/lost\//);
  assert.doesNotMatch(waste, /cancel/);
});

test("a page says which APIs it asks for, through its components and an object of services", async (t) => {
  const { ask } = home(t, { one: { ...under("be", BACK), ...under("fe", FRONT) } });
  assert.equal(await ask("one", { do: "pages" }), "/about (fe/app/about/page.tsx) asks for no API\n/orders (fe/app/orders/page.tsx)\n GET|POST /api/orders/ by ordersApi.list\n POST /api/orders/{pk}/cancel/ by ordersApi.cancel".replace("{pk}", /\/api\/orders\/(\{\w+\})\/cancel/.exec(await ask("one", { do: "pages" }))![1]!));
});

test("pages and APIs in two repos are read together when they are connected, or named", async (t) => {
  const { ask } = home(t, { front: FRONT, back: BACK, alone: FRONT }, { front: ["back"], back: ["front"] });
  assert.match(await ask("front", { do: "pages", words: "/orders" }), /GET\|POST \/api\/orders\/ \[back\] by ordersApi\.list/);
  assert.match(await ask("back", { do: "apis", words: "/api/orders/" }), /read by nobody: secret_note[\s\S]*asked by: ordersApi\.list \(\[front\] lib\/orders\.ts:2\)/);
  assert.match(await ask("back", { do: "uses", name: "OrderViewSet.cancel" }), /\[front\] lib\/orders\.ts:3 ordersApi\.cancel asks for POST/);
  assert.match(await ask("alone", { do: "pages", words: "/orders" }), /answered by no code here: .*\/api\/orders\/[\s\S]*Name its repo with `with`/);
  assert.match(await ask("alone", { do: "pages", words: "/orders", with: "back" }), /\[back\] by ordersApi\.list/);
});

test("the other side may also be a folder: of this repo, or of another one", async (t) => {
  const { ask, root } = home(t, { one: { ...under("be", BACK), ...under("fe", FRONT) }, back: under("api", BACK), alone: FRONT });
  for (const repo of ["fe", join(root, "one/fe")]) for (const other of ["be", join(root, "one/be"), "one"]) {
    assert.match(await ask("one", { do: "pages", words: "/orders", repo, with: other }), /GET\|POST \/api\/orders\/ by ordersApi\.list/);
    assert.match(await ask("one", { do: "apis", words: "/api/orders/", repo: "be", with: repo }), /asked by: ordersApi\.list/);
  }
  assert.match(await ask("alone", { do: "pages", words: "/orders", with: join(root, "back/api") }), /\[back\] by ordersApi\.list/);
  await assert.rejects(ask("one", { do: "apis", repo: "be", with: "nowhere" }), /"nowhere" is no repo here/);
});

test("what only a framework calls reaches whoever uses its class", async (t) => {
  const { ask } = home(t, { one: { "forms.py": "class OrderForm(Form):\n    def validate(self, data):\n        return data\n\n\nclass Lost(Form):\n    def validate(self, data):\n        return data\n", "views.py": "from forms import OrderForm\n\n\ndef save(data):\n    return OrderForm(data)\n" } });
  assert.match(await ask("one", { do: "reach", name: "OrderForm.validate" }), /^Nothing calls OrderForm\.validate \(forms\.py:2\) by name; .* reaches 1 other file, .*\nUse it directly:\nviews\.py:4 function save/);
  assert.match(await ask("one", { do: "reach", name: "Lost.validate" }), /^Nothing in this code depends on Lost\.validate/);
});

test("things are found by other words, with a typo, and there is always the closest", async (t) => {
  const { ask } = home(t, { one: { ...under("be", BACK), ...under("fe", FRONT), "lib/a.ts": "export function signIn() {}\nexport function sendRefund() {}\nexport function getAddress() {}\nexport function logLine() {}\n" } });
  const first = async (words: string) => /(?:^|\n)\S+(?:\n \d+)? \w+[^:\n]*: (?:async )?(?:function |def |const )?(\w+)/.exec(await ask("one", { do: "find", words }))?.[1];
  assert.equal(await first("log in"), "signIn");
  assert.equal(await first("send money back"), "sendRefund");
  assert.equal(await first("adress"), "getAddress");
  assert.match((await ask("one", { do: "find", words: "stop an order" })).split("\n").slice(0, 3).join("\n"), /cancel/);
  assert.match(await ask("one", { do: "find", words: "volcano" }), /^Nothing here is called or described like that\. Closest in meaning:\n\S/);
  assert.doesNotMatch(await ask("one", { do: "find", words: "order" }), /\n\n|^- /m);
});

test("all files of a folder, also those that are no code", async (t) => {
  const { ask } = home(t, { one: { ...under("be", BACK), ...under("fe", FRONT) } });
  assert.equal(await ask("one", { do: "tree", path: "fe" }), "8 files\nfe/: package.json\n app/about/: page.tsx\n app/orders/: page.tsx\n docs/: notes.md\n lib/: api.ts orders.ts\n ui/: Orders.tsx Other.tsx".replace(" app/about/: page.tsx\n app/orders/: page.tsx", " app/\n  about/: page.tsx\n  orders/: page.tsx"));
  assert.match(await ask("one", { do: "tree" }), /^13 files\n\.\/\n be\/: requirements\.txt\n  shop\/: models\.py/);
  assert.match(await ask("one", { do: "tree", path: "nope" }), /There is no folder/);
});

test("what other frameworks take and give", async (t) => {
  const { ask } = home(t, { one: {
    "package.json": '{"dependencies":{"express":"1","zod":"1"}}',
    "a/app.py": 'from fastapi import FastAPI\nfrom pydantic import BaseModel\napp = FastAPI()\n\nclass NewBill(BaseModel):\n    name: str\n    tags: list[str] = []\n\nclass Bill(NewBill):\n    id: int\n\n@app.post("/bills/{shop}")\ndef add(shop: str, bill: NewBill, dry: bool = False) -> Bill:\n    return save(bill)\n',
    "b/server.ts": 'import express from "express";\nconst app = express();\napp.post("/users", (req, res) => {\n  const { email, age } = req.body;\n  const page = req.query.page;\n  res.json({ id: 1, email, ok: true });\n});\n',
    "c/Api.java": 'import org.springframework.web.bind.annotation.*;\n@RestController\n@RequestMapping("/pets")\npublic class Api {\n  @PostMapping("/{id}")\n  public Pet add(@PathVariable long id, @RequestBody NewPet pet, @RequestParam boolean dry) { return null; }\n}\nrecord NewPet(String name) {}\nrecord Pet(long id, String name) {}\n',
  } });
  assert.match(await ask("one", { do: "apis", words: "/bills" }), /query: dry:bool\ntakes: name,tags\?\[\]\ngives: name,tags\[\],id:num/);
  assert.match(await ask("one", { do: "apis", words: "/users" }), /query: page\ntakes: email\??,age\??\ngives: id:num,email,ok:bool/);
  assert.match(await ask("one", { do: "apis", words: "/pets" }), /query: dry:bool\ntakes: name\ngives: id:num,name/);
});

test("the user connects two repos once, and it holds for both", (t) => {
  const root = mkdtempSync(join(tmpdir(), "links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [a, b, tree] = ["a", "b", "tree"].map((n) => join(root, n)) as [string, string, string];
  for (const f of [a, b, tree, join(b, ".git/worktrees/tree")]) mkdirSync(f, { recursive: true });
  writeFileSync(join(tree, ".git"), `gitdir: ${join(b, ".git/worktrees/tree")}\n`);
  const links = withLink([], a, tree);
  assert.deepEqual([pickedFor(links, a), pickedFor(links, b), pickedFor(links, tree)], [tree, a, a]);
  rmSync(tree, { recursive: true });
  assert.equal(pickedFor(links, a), b, "a worktree that is gone counts as its repo");
  assert.deepEqual(withLink(links, b, null), []);
});
