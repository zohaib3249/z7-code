import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { answerOf, apiText, fullName } from "./answers.ts";
import { CodeMap } from "./codeMap.ts";

// One small app for each framework: every address it answers, who answers, and who asks for it.

/** "GET /api/orders → list ← Orders" */
async function apis(t: TestContext, files: Record<string, string>): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "z7-web-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const map = new CodeMap({ file: ":memory:", isOn: () => true, repos: () => [], tell: () => {} });
  t.after(() => {
    map.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const { view } = await map.view(root);
  return view.apis().map((a) => {
    const who = [...new Set(a.users.map((u) => (u.by === null ? u.path : fullName(view, view.byId.get(u.by)!))))].sort();
    const found = a.handlers.map((h) => fullName(view, h)).join(", ");
    return `${apiText(a)}${found || answerOf(a) ? ` → ${found || `? ${answerOf(a)}`}` : ""}${who.length > 0 ? ` ← ${who.join(", ")}` : ""}`;
  }).sort();
}
const same = (is: string[], should: string) => assert.deepEqual(is, should.trim().split("\n").map((l) => l.trim()).sort());

test("Django with its REST framework, asked for by a page in React", async (t) => {
  same(await apis(t, {
    "api/shop/urls.py": `from django.contrib import admin
from django.urls import include, path, re_path
urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("orders.urls")),
    path("api/v2/", protect_include("orders.urls_v2", "orders")),
    re_path(r"^old/(?P<year>\\d+)/$", old),
]
`,
    "api/orders/urls.py": `from django.urls import path, include
from rest_framework.routers import DefaultRouter
from . import views
from .views import OrderViewSet
bill = views.Bill
router = DefaultRouter()
router.register(r"orders", OrderViewSet, basename="orders")
urlpatterns = [
    path("pay/<int:pk>/", csrf_exempt(views.pay)),
    path("me/", views.Me.as_view({"get": "profile", "patch": "change"})),
    path("bill/", bill.as_view()),
    path("", include(router.urls)),
]
`,
    "api/orders/urls_v2.py": `from django.urls import path
from . import views
extra = [path("bill/", views.Bill.as_view())]
urlpatterns = [path("x/", include(extra))]
`,
    "api/orders/views.py": `class Base(viewsets.ModelViewSet):
    pass
class OrderViewSet(Base):
    @action(detail=True, methods=["post"], url_path="send-mail")
    def send(self, request, pk): pass
    @action(detail=False)
    def late(self, request): pass
class Me(ViewSet):
    def profile(self, request): pass
    def change(self, request): pass
class Bill(APIView):
    def get(self, request): pass
    def post(self, request): pass
@api_view(["POST"])
def pay(request, pk): pass
`,
    "web/package.json": '{"dependencies":{"react":"19","axios":"1"}}',
    "web/src/endpoints.ts": 'const BASE = "/api";\nexport const API = { ORDERS: { LIST: `${BASE}/orders/`, ONE: (id: string) => `${BASE}/orders/${id}/` }, PAY: (id: number) => "/api/pay/" + id + "/" } as const;\n',
    "web/src/client.ts": 'import axios from "axios";\nexport const client = axios.create({ baseURL: "http://localhost:8000" });\n',
    "web/src/Orders.tsx": `import { API } from "./endpoints";
import { client } from "./client";
export function Orders() { client.get(API.ORDERS.LIST); return <b/>; }
export function useOrder(id) { return client.delete(API.ORDERS.ONE(id)); }
export const pay = async (id) => fetch(API.PAY(id), { method: "POST" });
export const mail = (id) => client.post(\`/api/orders/\${id}/send-mail/\`);
export const me = () => client.request({ url: "/api/me/", method: "PATCH" });
export const google = () => fetch("https://google.com/api/me/");
`,
  }), `
    /admin/
    /old/{year}/ → ? old
    GET|POST /api/bill/ → Bill
    GET|POST /api/v2/x/bill/ → Bill
    POST /api/pay/{pk}/ → pay ← pay
    GET /api/me/ → Me.profile
    PATCH /api/me/ → Me.change ← me
    GET|POST /api/orders/ → OrderViewSet ← Orders
    GET|PUT|PATCH|DELETE /api/orders/{id}/ → OrderViewSet ← useOrder
    POST /api/orders/{id}/send-mail/ → OrderViewSet.send ← mail
    GET /api/orders/late/ → OrderViewSet.late`);
});

test("FastAPI: routers in routers, a prefix from the settings", async (t) => {
  same(await apis(t, {
    "app/main.py": `from fastapi import FastAPI
from app.config import settings
from app.api import api_router
from app.routers import health
app = FastAPI()
app.include_router(api_router, prefix=settings.API_V1)
app.include_router(health.router)
@app.get("/")
def root(): pass
@app.websocket("/ws/{room}")
async def talk(room): pass
`,
    "app/config.py": 'class Settings:\n    API_V1: str = "/api/v1"\nsettings = Settings()\n',
    "app/api.py": 'from fastapi import APIRouter\nfrom app.routers import users\nfrom app.routers.items import router as items\napi_router = APIRouter()\napi_router.include_router(users.router, prefix="/users")\napi_router.include_router(items)\n',
    "app/routers/__init__.py": "",
    "app/routers/users.py": 'router = APIRouter()\n@router.get("/{user_id:int}")\nasync def one(user_id: int, repo: Users = Depends(get)):\n    return repo.find(user_id)\n@router.post("")\ndef add(): pass\n',
    "app/routers/items.py": 'router = APIRouter(prefix="/items", tags=["x"])\n@router.api_route("/", methods=["GET", "POST"])\ndef items(): pass\nrouter.add_api_route("/late", items, methods=["GET"])\n',
    "app/routers/health.py": 'router = APIRouter()\n@router.get("/health")\ndef health(): pass\n',
    "app/client.py": 'import httpx\nBASE = "http://localhost:8000/api/v1"\ndef load(i):\n    return httpx.get(f"{BASE}/users/{i}")\nclass Api:\n    URL = "/api/v1/users"\n    async def save(self):\n        await self.session.post(self.URL, json={})\n',
  }), `
    GET / → root
    WEBSOCKET /ws/{room} → talk
    GET /health → health
    GET /api/v1/users/{user_id} → one ← load
    POST /api/v1/users/ → add ← Api.save
    GET|POST /api/v1/items/ → items
    GET /api/v1/items/late → items`);
});

test("Flask, aiohttp, Starlette, Litestar, Tornado and Falcon", async (t) => {
  same(await apis(t, {
    "flask_app/__init__.py": 'from flask import Flask\nfrom .shop import bp\ndef create_app():\n    app = Flask(__name__)\n    app.register_blueprint(bp, url_prefix="/shop")\n    api.add_resource(Todo, "/todos/<int:todo_id>")\n    return app\n',
    "flask_app/shop.py": 'from flask import Blueprint\nbp = Blueprint("shop", __name__, url_prefix="/never")\n@bp.route("/cart", methods=["GET", "POST"])\ndef cart(): pass\n@bp.route("/<path:rest>")\ndef rest(rest): pass\n',
    "flask_app/todo.py": "class Todo(Resource):\n    def get(self, todo_id): pass\n    def delete(self, todo_id): pass\n",
    "aio.py": 'from aiohttp import web\nasync def ping(r): pass\napp = web.Application()\napp.add_routes([web.get("/ping", ping)])\napp.router.add_post("/pong", ping)\n',
    "star.py": 'from starlette.routing import Route, Mount\ndef hello(r): pass\nroutes = [Mount("/star", routes=[Route("/hello", hello, methods=["GET"])])]\n',
    "lite.py": 'from litestar import Litestar, Controller, get\nclass Books(Controller):\n    path = "/books"\n    @get("/{book_id:int}")\n    async def one(self): pass\napp = Litestar(route_handlers=[Books])\n',
    "torn.py": 'import tornado\nclass Main(tornado.web.RequestHandler):\n    def get(self): pass\napp = tornado.web.Application([(r"/main/(\\d+)", Main)])\n',
    "falc.py": 'class Things:\n    def on_get(self, req, resp): pass\napp.add_route("/things", Things())\n',
  }), `
    GET|POST /shop/cart → cart
    GET /shop/{rest*} → rest
    /todos/{todo_id} → ? Todo
    GET /ping → ping
    POST /pong → ping
    GET /star/hello → hello
    GET /books/{book_id} → Books.one
    GET /main/(\\d+) → Main
    GET /things → Things`);
});

test("Express, with routers from file to file and through functions", async (t) => {
  same(await apis(t, {
    "server.js": `const express = require("express");
const users = require("./users");
const app = express();
app.use(express.json());
app.use("/api/users", auth, users);
app.use("/api/orders", require("./orders"));
require("./more")(app);
register(app);
app.get(["/health", "/ready"], (req, res) => ok(res));
function register(server) { server.get("/late", late); }
function late() {}
function ok() {}
`,
    "users.js": 'const { Router } = require("express");\nconst router = Router();\nconst ctrl = require("./ctrl");\nrouter.get("/:id(\\\\d+)", wrap(ctrl.one));\nrouter.route("/").get(ctrl.list).post(check, ctrl.add);\nmodule.exports = router;\n',
    "ctrl.js": "exports.one = () => {};\nexports.list = () => {};\nexports.add = () => {};\n",
    "orders.js": 'const r = require("express").Router();\nr.delete("/:id", async (req, res) => { drop(req.params.id); });\nfunction drop() {}\nmodule.exports = r;\n',
    "users.test.js": 'const request = require("supertest");\ntest("x", async () => { await request(app).get("/api/users/1"); });\n',
  }), `
    GET /health
    GET /ready
    GET /late → late
    GET /api/users/{id} → one
    GET /api/users/ → list
    POST /api/users/ → add
    DELETE /api/orders/{id}`);
});

test("Hono, Fastify, Koa, Elysia and Nest", async (t) => {
  same(await apis(t, {
    "hono/index.ts": 'import { Hono } from "hono";\nimport { books } from "./books";\nconst app = new Hono().basePath("/v1");\napp.route("/books", books);\nexport default app;\n',
    "hono/books.ts": 'import { Hono } from "hono";\nexport const books = new Hono().get("/", list).post("/:id", (c) => c.json(save()));\nfunction list() {}\nfunction save() {}\n',
    "hono/page.ts": 'const client = hc<App>("/");\nexport const load = () => client.v1.books[":id"].$post();\n',
    "fast/index.ts": 'import Fastify from "fastify";\nimport cars from "./cars";\nconst fastify = Fastify();\nfastify.register(cars, { prefix: "/cars" });\nfastify.register(async (f) => { f.get("/in", inner); }, { prefix: "/deep" });\nfastify.route({ method: "PUT", url: "/one", handler: inner });\nfunction inner() {}\n',
    "fast/cars.ts": 'export default async function cars(fastify, opts) { fastify.get<{ X: string }>("/:car", { schema }, async () => 1); }\n',
    "koa/index.js": 'import Router from "@koa/router";\nconst app = new Koa();\nconst r = new Router({ prefix: "/koa" });\nr.get("/x", x);\napp.use(r.routes());\nfunction x() {}\n',
    "elysia/index.ts": 'import { Elysia } from "elysia";\nconst plug = new Elysia({ prefix: "/plug" }).get("/a", () => 1);\nnew Elysia().use(plug).group("/g", (app) => app.get("/b", () => 2)).listen(3);\n',
    "nest/src/main.ts": 'async function start() { const app = await NestFactory.create(AppModule); app.setGlobalPrefix("api"); }\n',
    "nest/src/cats.controller.ts": 'import { CatsService } from "./cats.service";\n@Controller("cats")\nexport class CatsController {\n  constructor(private readonly cats: CatsService) {}\n  @Get(":id")\n  @UseGuards(Auth)\n  one(@Param("id") id: string) { return this.cats.find(id); }\n  @Post()\n  add() {}\n}\n',
    "nest/src/cats.service.ts": "@Injectable()\nexport class CatsService { find(id: string) {} }\n",
  }), `
    GET /v1/books/ → list
    POST /v1/books/{id} ← load
    GET /cars/{car}
    GET /deep/in → inner
    PUT /one → inner
    GET /koa/x → x
    GET /plug/a
    GET /g/b
    GET /api/cats/{id} → CatsController.one
    POST /api/cats → CatsController.add`);
});

test("Next: pages and APIs by where they lie, links, and calls from pages", async (t) => {
  same(await apis(t, {
    "package.json": '{"dependencies":{"next":"15"}}',
    "src/app/page.tsx": 'import Link from "next/link";\nexport default function Home() { return <Link href="/shop/shoes?x=1">Shoes</Link>; }\n',
    "src/app/(main)/shop/[slug]/page.tsx": 'export default async function Shop() { const r = await fetch(`${process.env.URL}/api/items/5?a=${b}`); return <p/>; }\n',
    "src/app/api/items/[id]/route.ts": "export async function GET() {}\nexport const DELETE = async () => {};\n",
    "src/app/docs/[[...rest]]/page.tsx": "export default function Docs() { return <p/>; }\n",
    "src/ui/Go.tsx": 'import { useRouter } from "next/navigation";\nexport function Go({ id }) { const router = useRouter(); useSWR(`/api/items/${id}`, fetcher); return <b onClick={() => router.push(docsPath("b"))} />; }\nfunction docsPath(id) { return `/docs/a/${id}`; }\n',
    "src/pages/api/old.ts": "export default function handler(req, res) {}\n",
    "src/pages/about.tsx": "export default function About() { return <p/>; }\n",
  }), `
    page / → ? Home
    page /shop/{slug} → ? Shop ← Home
    page /docs/{rest*} → ? Docs ← Go
    page /about → ? About
    GET /api/items/{id} → GET ← Go, Shop
    DELETE /api/items/{id} → DELETE
    /api/old → handler`);
});

test("routers in the browser: React, Vue, Angular, TanStack", async (t) => {
  same(await apis(t, {
    "react/App.tsx": 'import { Users } from "./Users";\nexport const App = () => <Routes><Route path="/team" element={<Layout />}><Route index element={<Users />} /><Route path=":id" element={<Suspense><Users /></Suspense>} /></Route></Routes>;\nfunction Layout() { return <NavLink to="/team/5" />; }\n',
    "react/Users.tsx": "export function Users() { return <b/>; }\n",
    "react/router.tsx": 'import { Users } from "./Users";\nexport const router = createBrowserRouter([{ path: "/data", element: <Users />, children: [{ path: "more", lazy: () => import("./More") }] }]);\n',
    "react/More.tsx": "export default function More() { const go = useNavigate(); go; return <b onClick={() => navigate(\"/data\")} />; }\n",
    "vue/router.ts": 'import Home from "./Home.vue";\nexport default createRouter({ history, routes: [{ path: "/vue", component: Home }, { path: "/vue/:id", name: "one", component: () => import("./One.vue") }] });\n',
    "vue/Home.vue": '<script setup lang="ts">\nimport { ref } from "vue";\nconst load = () => axios.get("/api/vue");\n</script>\n<template>\n  <router-link to="/vue/1">One</router-link>\n  <my-card @click="load" />\n</template>\n',
    "vue/One.vue": "<template><p/></template>\n",
    "vue/MyCard.vue": "<template><p/></template>\n",
    "ng/routes.ts": 'export const routes: Routes = [{ path: "ng", component: NgPage }, { path: "shop", loadChildren: () => import("./shop").then((m) => m.SHOP) }];\n',
    "ng/shop.ts": 'export const SHOP: Routes = [{ path: "cart", component: Cart }];\n@Component({ selector: "x-cart", template: "" })\nexport class Cart {}\n',
    "tan/post.tsx": 'export const Route = createFileRoute("/posts/$postId")({ component: Post });\nfunction Post() { return <b/>; }\n',
    "server.ts": 'const app = express();\napp.get("/api/vue", (req, res) => 1);\n',
  }), `
    GET /api/vue ← Home.load
    page /team → Layout
    page /team → Users
    page /team/{id} → Users ← Layout
    page /data → Users ← More
    page /data/more → More
    page /vue → Home
    page /vue/{id} → One ← Home
    page /ng → ? NgPage
    page /shop/cart → Cart
    page /posts/{postId} → Post`);
});

test("SvelteKit, Nuxt, Astro and Remix", async (t) => {
  same(await apis(t, {
    "sv/package.json": '{"devDependencies":{"@sveltejs/kit":"2"}}',
    "sv/src/routes/blog/[slug]/+page.svelte": '<script>\n  export let data;\n  async function save() { await fetch("/hook", { method: "POST" }); }\n</script>\n<a href="/blog/x">x</a>\n',
    "sv/src/routes/hook/+server.ts": "export const POST = () => {};\n",
    "nu/package.json": '{"dependencies":{"nuxt":"3"}}',
    "nu/pages/users/[id].vue": '<script setup>\nconst { data } = await useFetch("/api/users/3");\n</script>\n<template><p/></template>\n',
    "nu/server/api/users/[id].get.ts": "export default defineEventHandler(() => 1);\n",
    "as/package.json": '{"dependencies":{"astro":"5"}}',
    "as/src/pages/index.astro": '---\nimport Card from "../Card.astro";\n---\n<Card />\n',
    "as/src/Card.astro": "<p>x</p>\n",
    "re/package.json": '{"dependencies":{"@remix-run/react":"2"}}',
    "re/app/routes/posts.$id.tsx": "export default function Post() { return <b/>; }\n",
  }), `
    page /blog/{slug} → ? +page ← +page
    POST /hook → POST ← +page.save
    page /users/{id} → ? Id
    GET /api/users/{id} ← Id
    page / → ? Index
    page /posts/{id} → ? Post`);
});

test("tRPC, RTK Query and links by name", async (t) => {
  same(await apis(t, {
    "trpc.ts": 'export const users = router({ one: publicProcedure.input(z.string()).query(load), add: publicProcedure.mutation(() => 1) });\nexport const appRouter = router({ users });\nfunction load() {}\n',
    "Page.tsx": "export function Page() { trpc.users.one.useQuery(5); return <b/>; }\n",
    "rtk.ts": 'export const api = createApi({ baseQuery: fetchBaseQuery({ baseUrl: "/api" }), endpoints: (b) => ({ get: b.query({ query: (id) => `posts/${id}` }), add: b.mutation({ query: (body) => ({ url: "/posts", method: "POST", body }) }) }) });\n',
    "server.ts": 'const app = express();\napp.get("/api/posts/:id", one);\napp.post("/api/posts", one);\nfunction one() {}\n',
  }), `
    /users/one → load ← Page
    /users/add
    GET /api/posts/{id} → one ← api
    POST /api/posts → one ← api`);
});

test("Go: gin, chi, echo, gorilla and its own", async (t) => {
  same(await apis(t, {
    "go.mod": "module shop\n",
    "gin/main.go": 'package main\nfunc main() {\n\tr := gin.Default()\n\tv1 := r.Group("/v1")\n\tv1.GET("/orders/:id", getOrder)\n\tadmin := v1.Group("/admin")\n\tRegister(admin)\n}\nfunc Register(g *gin.RouterGroup) {\n\tg.POST("/x", func(c *gin.Context) { save() })\n}\nfunc getOrder(c *gin.Context) {}\nfunc save() {}\n',
    "chi/main.go": 'package chi\nfunc main() {\n\tr := chi.NewRouter()\n\tr.Route("/api", func(r chi.Router) {\n\t\tr.Get("/{id}", one)\n\t\tr.Mount("/sub", sub())\n\t})\n}\nfunc sub() http.Handler {\n\tr := chi.NewRouter()\n\tr.Delete("/y", one)\n\treturn r\n}\nfunc one(w http.ResponseWriter, r *http.Request) {}\n',
    "std/main.go": 'package std\nfunc main() {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("GET /items/{id}", item)\n\tr := mux.NewRouter()\n\ts := r.PathPrefix("/g").Subrouter()\n\ts.HandleFunc("/z", item).Methods("PUT", "POST")\n}\nfunc item(w http.ResponseWriter, r *http.Request) {}\nfunc load(id int) {\n\treq, _ := http.NewRequest("GET", fmt.Sprintf("%s/items/%d", base, id), nil)\n}\n',
  }), `
    GET /v1/orders/{id} → getOrder
    POST /v1/admin/x
    GET /api/{id} → one
    DELETE /api/sub/y → one
    GET /items/{id} → item ← load
    PUT|POST /g/z → item`);
});

test("Rust: axum and actix", async (t) => {
  same(await apis(t, {
    "axum/main.rs": 'mod users;\n#[tokio::main]\nasync fn main() {\n    let app = Router::new().route("/health", get(|| async { "ok" })).nest("/users", users::router()).layer(x);\n}\n',
    "axum/users.rs": 'pub fn router() -> Router {\n    Router::new().route("/", get(list).post(add)).route("/{id}", delete(drop_one))\n}\nasync fn list() {}\nasync fn add() {}\nasync fn drop_one() {}\n',
    "actix/main.rs": 'fn config(cfg: &mut web::ServiceConfig) {\n    cfg.service(web::scope("/api").service(one).route("/two", web::post().to(two)));\n}\n#[get("/one/{id}")]\nasync fn one() -> impl Responder {}\nasync fn two() {}\n',
    "call.rs": 'pub async fn load(c: &reqwest::Client) { c.get(format!("http://localhost:3000/users/{}", 1)).send().await; client.delete("/users/5").send(); }\n',
  }), `
    GET /health
    GET /users/ → list
    POST /users/ → add
    DELETE /users/{id} → drop_one ← load
    GET /api/one/{id} → one
    POST /api/two → two`);
});

test("C#, Java and Kotlin", async (t) => {
  same(await apis(t, {
    "cs/OrdersController.cs": '[ApiController]\n[Route("api/[controller]")]\npublic class OrdersController : ControllerBase {\n  private readonly IOrders _orders;\n  [HttpGet("{id:int}")]\n  public Order Get(int id) => _orders.Find(id);\n  [HttpPost]\n  public void Add() {}\n}\n',
    "cs/Program.cs": 'var app = builder.Build();\nvar shop = app.MapGroup("/shop");\nshop.MapGet("/cart", () => 1);\napp.MapPost("/login", Login.Run);\n',
    "cs/Client.cs": 'public class Client { HttpClient http; public async Task Load(int id) { await http.GetAsync($"api/orders/{id}"); } }\n',
    "java/OrderApi.java": '@RestController\n@RequestMapping("/api/bills")\npublic class OrderApi {\n  @GetMapping("/{id}")\n  public Order one(@PathVariable long id) { return null; }\n  @DeleteMapping\n  public void all() {}\n}\n',
    "java/Rest.java": '@Path("/jax")\npublic class Rest {\n  @GET\n  @Path("/{name}")\n  public String hi() { return ""; }\n}\n',
    "java/BillClient.java": '@FeignClient(name = "bills", path = "/api/bills")\ninterface BillClient {\n  @GetMapping("/{id}")\n  Order one(long id);\n}\n',
    "kt/Routes.kt": 'fun Application.module() {\n  routing {\n    route("/kt") {\n      get("/{id}") { call.respond(find()) }\n      more()\n    }\n  }\n}\nfun Route.more() {\n  post("/more") { find() }\n}\nfun find() {}\n',
    "kt/Api.kt": 'interface Api {\n  @GET("kt/{id}")\n  suspend fun load(@Path("id") id: Int): Order\n}\n',
  }), `
    GET /api/orders/{id} → OrdersController.Get ← Client.Load
    POST /api/orders → OrdersController.Add
    GET /shop/cart
    POST /login → ? Login.Run
    GET /api/bills/{id} → OrderApi.one ← BillClient.one
    DELETE /api/bills → OrderApi.all
    GET /jax/{name} → Rest.hi
    GET /kt/{id} ← Api.load
    POST /kt/more`);
});

test("Laravel, Symfony, Rails and Sinatra", async (t) => {
  same(await apis(t, {
    "lara/routes/api.php": "<?php\nuse App\\Http\\Controllers\\OrderController;\nRoute::get('/orders/{order}', [OrderController::class, 'show']);\nRoute::prefix('admin')->middleware('auth')->group(function () {\n    Route::apiResource('users', UserController::class);\n    Route::post('/x', fn () => 1);\n});\n",
    "lara/app/Http/Controllers/OrderController.php": "<?php\nnamespace App\\Http\\Controllers;\nclass OrderController extends Controller {\n    public function show($id) { return Order::find($id); }\n}\n",
    "lara/app/Http/Controllers/UserController.php": "<?php\nclass UserController extends Controller { public function index() {} }\n",
    "sym/BlogController.php": "<?php\n#[Route('/blog')]\nclass BlogController extends AbstractController {\n    #[Route('/{slug}', name: 'show', methods: ['GET'])]\n    public function read() {}\n}\n",
    "rails/config/routes.rb": 'Rails.application.routes.draw do\n  root "home#index"\n  namespace :api do\n    resources :carts, only: [:index, :show] do\n      get :late, on: :collection\n      post :pay, on: :member\n    end\n  end\n  get "/up", to: "home#up"\nend\n',
    "rails/app/controllers/home_controller.rb": "class HomeController < ApplicationController\n  def index; end\n  def up; end\nend\n",
    "sin/app.rb": 'get "/hi/:name" do\n  greet\nend\ndef greet; end\n',
    "web.js": 'fetch("/api/orders/1");\n',
  }), `
    GET /api/orders/{order} → OrderController.show ← web.js
    GET|POST /api/admin/users → UserController
    GET|PUT|PATCH|DELETE /api/admin/users/{user} → UserController
    POST /api/admin/x
    GET /blog/{slug} → BlogController.read
    GET / → HomeController.index
    GET /up → HomeController.up
    GET /api/carts → ? CartsController
    GET /api/carts/{id} → ? CartsController
    GET /api/carts/late → ? CartsController.late
    POST /api/carts/{cart_id}/pay → ? CartsController.pay
    GET /hi/{name}`);
});

test("Flutter: pages, links and calls to a server of another language", async (t) => {
  same(await apis(t, {
    "app/pubspec.yaml": "name: app\ndependencies:\n  go_router: 1\n",
    "app/lib/router.dart": "import 'home.dart';\nclass Paths { static const home = '/'; }\nfinal router = GoRouter(routes: [GoRoute(path: Paths.home, builder: (c, s) => const Home(), routes: [GoRoute(path: 'orders/:id', builder: (c, s) => OrderPage(id: s.x))])]);\n",
    "app/lib/home.dart": "import 'api.dart';\nclass Home extends StatelessWidget {\n  Widget build(BuildContext context) { return TextButton(onPressed: () => context.go('/orders/5')); }\n}\nclass OrderPage extends StatelessWidget {\n  Widget build(BuildContext context) { Api().load(1); return Text(''); }\n}\n",
    "app/lib/api.dart": "class Api {\n  static const orders = '/api/orders';\n  Future<void> load(int id) async { await http.get(Uri.parse('$base/api/orders/$id')); }\n  Future<void> all() async { await dio.post(orders); }\n}\n",
    "server/main.py": 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/api/orders/{id}")\ndef one(id): pass\n@app.post("/api/orders")\ndef add(): pass\n',
  }), `
    page / → Home
    page /orders/{id} → OrderPage ← Home.build
    GET /api/orders/{id} → one ← Api.load
    POST /api/orders → add ← Api.all`);
});
