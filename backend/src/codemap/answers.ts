import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Api } from "./apis.ts";
import { groupsOf } from "./groups.ts";
import type { Sym } from "./store.ts";
import { inWords } from "./store.ts";
import { isTestFile, langOf } from "./types.ts";
import type { User, View } from "./view.ts";

// What agents read. Short lines that begin with where it stands, so the next step is to open that and nothing else.

const LANG_WORDS: Record<string, string> = { python: "Python", javascript: "JavaScript", typescript: "TypeScript", tsx: "TypeScript with JSX", dart: "Dart", go: "Go" };
const MADE_WITH: [RegExp, string][] = [
  [/^django$/i, "Django"], [/^djangorestframework$/i, "Django REST framework"], [/^fastapi$/i, "FastAPI"], [/^flask$/i, "Flask"], [/^celery$/i, "Celery"], [/^sqlalchemy$/i, "SQLAlchemy"], [/^pyspark$/i, "Spark"], [/^pandas$/i, "pandas"], [/^pydantic$/i, "Pydantic"], [/^pytest$/i, "pytest"], [/^streamlit$/i, "Streamlit"],
  [/^next$/, "Next.js"], [/^react$/, "React"], [/^react-native$/, "React Native"], [/^expo$/, "Expo"], [/^vue$/, "Vue"], [/^svelte$/, "Svelte"], [/^express$/, "Express"], [/^hono$/, "Hono"], [/^fastify$/, "Fastify"], [/^@nestjs\/core$/, "NestJS"], [/^vite$/, "Vite"], [/^tailwindcss$/, "Tailwind"], [/^electron$/, "Electron"], [/^prisma$/, "Prisma"], [/^drizzle-orm$/, "Drizzle"], [/^zustand$/, "Zustand"], [/^@reduxjs\/toolkit$/, "Redux"], [/^@tanstack\/react-query$/, "TanStack Query"], [/^vitest$/, "Vitest"], [/^jest$/, "Jest"],
  [/^flutter$/, "Flutter"], [/^flutter_riverpod$|^hooks_riverpod$/, "Riverpod"], [/^flutter_bloc$/, "Bloc"], [/^provider$/, "Provider"], [/^get$/, "GetX"], [/^go_router$/, "go_router"], [/^dio$/, "Dio"], [/^drift$/, "Drift"], [/^sqflite$/, "sqflite"],
  [/^starlette$/i, "Starlette"], [/^aiohttp$/i, "aiohttp"], [/^litestar$/i, "Litestar"], [/^tornado$/i, "Tornado"], [/^falcon$/i, "Falcon"], [/^sanic$/i, "Sanic"], [/^airflow$|^apache-airflow$/i, "Airflow"], [/^dbt-core$/i, "dbt"], [/^torch$/i, "PyTorch"], [/^langchain$/i, "LangChain"],
  [/^@angular\/core$/, "Angular"], [/^nuxt$/, "Nuxt"], [/^@sveltejs\/kit$/, "SvelteKit"], [/^astro$/, "Astro"], [/^solid-js$/, "Solid"], [/^preact$/, "Preact"], [/^react-router(-dom)?$/, "React Router"], [/^@tanstack\/react-router$/, "TanStack Router"], [/^@remix-run\/react$/, "Remix"], [/^vue-router$/, "Vue Router"], [/^pinia$/, "Pinia"], [/^koa$/, "Koa"], [/^elysia$/, "Elysia"], [/^@trpc\/server$/, "tRPC"], [/^graphql$/, "GraphQL"], [/^@prisma\/client$/, "Prisma"], [/^mongoose$/, "Mongoose"], [/^axios$/, "axios"], [/^swr$/, "SWR"], [/^@playwright\/test$/, "Playwright"],
  [/^axum$/, "Axum"], [/^actix-web$/, "Actix"], [/^rocket$/, "Rocket"], [/^tokio$/, "Tokio"], [/^sqlx$/, "SQLx"], [/^diesel$/, "Diesel"], [/^tauri$/, "Tauri"],
  [/^Microsoft\.NET\.Sdk\.Web$|^Microsoft\.AspNetCore/, "ASP.NET Core"], [/^Microsoft\.EntityFrameworkCore/, "Entity Framework"], [/^xunit$/, "xUnit"],
  [/^spring-boot/, "Spring Boot"], [/^quarkus-/, "Quarkus"], [/^ktor-/, "Ktor"], [/^androidx\.compose|^compose-/, "Jetpack Compose"], [/^hibernate/, "Hibernate"], [/^retrofit$/, "Retrofit"], [/^play$/, "Play"],
  [/^laravel\/framework$/, "Laravel"], [/^symfony\/framework-bundle$/, "Symfony"], [/^slim\/slim$/, "Slim"], [/^rails$/, "Rails"], [/^sinatra$/, "Sinatra"], [/^rspec/, "RSpec"], [/^sidekiq$/, "Sidekiq"], [/^vapor$/, "Vapor"], [/^Alamofire$/i, "Alamofire"],
  [/gin-gonic\/gin$/, "Gin"], [/labstack\/echo/, "Echo"], [/go-chi\/chi/, "chi"], [/gofiber\/fiber/, "Fiber"], [/gorilla\/mux/, "Gorilla"], [/^gorm\.io\/gorm$/, "GORM"],
];

export const placeOf = (s: Pick<Sym, "path" | "line">) => `${s.path}:${s.line}`;
/** The first sentence, also when it goes on in the next line. */
export const firstLine = (text: string, most = 140) => {
  const whole = text.split(/\n\s*\n/).find((p) => p.trim() !== "")?.replace(/\s+/g, " ").trim() ?? "";
  const line = /^.{12,}?[.!?](?=\s|$)/.exec(whole)?.[0] ?? whole;
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};
export function lineOf(view: View, s: Sym): string {
  const parent = s.parent === null ? null : view.byId.get(s.parent);
  const said = firstLine(s.doc);
  const sign = s.kind === "route" ? s.name : s.sign.length > 180 ? `${s.sign.slice(0, 179)}…` : s.sign;
  return `${placeOf(s)} ${s.kind}${parent ? ` in ${parent.name}` : ""}: ${sign}${s.kind === "route" && s.note ? ` → ${s.note}` : ""}${said ? ` — ${said}` : ""}`;
}

/** What the repo is made with, from the files that name its packages. */
export function madeWith(folder: string, named: readonly string[]): string[] {
  const names = new Set<string>();
  for (const path of named.slice(0, 40)) {
    let text: string;
    try {
      text = readFileSync(join(folder, path), "utf8");
    } catch {
      continue;
    }
    if (path.endsWith("package.json")) {
      try {
        const p = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
        for (const key of ["dependencies", "devDependencies"]) for (const n of Object.keys(p[key] ?? {})) names.add(n);
      } catch { /* being written */ }
    } else if (path.endsWith("pubspec.yaml")) for (const m of text.matchAll(/^ {2}([a-z_0-9]+):/gm)) names.add(m[1]!);
    else if (path.endsWith("Cargo.toml")) for (const m of text.matchAll(/^([\w-]+)\s*=|^\[(?:[\w-]+\.)*dependencies\.([\w-]+)\]/gm)) names.add((m[1] ?? m[2])!);
    else if (path.endsWith(".csproj")) for (const m of text.matchAll(/(?:Include|Sdk)="([\w.]+)"/g)) names.add(m[1]!);
    else if (path.endsWith("pom.xml")) for (const m of text.matchAll(/<artifactId>([\w.-]+)</g)) names.add(m[1]!);
    else if (/\.gradle(\.kts)?$|libs\.versions\.toml$|build\.sbt$/.test(path)) for (const m of text.matchAll(/["']([\w.-]+)["']?\s*%{1,2}\s*["']([\w.-]+)|["']([\w.-]+):([\w.-]+)/g)) [m[1], m[2], m[3], m[4]].forEach((n) => n && names.add(n));
    else if (path.endsWith("composer.json")) for (const m of text.matchAll(/"([\w.-]+\/[\w.-]+)"\s*:/g)) names.add(m[1]!);
    else if (/(Gemfile|Podfile)$/.test(path)) for (const m of text.matchAll(/^\s*(?:gem|pod)\s+["']([\w\/-]+)/gm)) names.add(m[1]!);
    else if (path.endsWith("Package.swift")) for (const m of text.matchAll(/\/([\w.-]+?)(?:\.git)?"/g)) names.add(m[1]!);
    else if (path.endsWith("go.mod")) for (const m of text.matchAll(/^\s*(?:require\s+)?([\w.-]+\.\w+\/\S+?)(?:\/v\d+)?\s+v/gm)) names.add(m[1]!);
    else if (/requirements|pyproject|Pipfile/.test(path)) for (const m of text.matchAll(/^\s*["']?([A-Za-z][\w.-]*)/gm)) names.add(m[1]!);
  }
  return [...new Set(MADE_WITH.flatMap(([re, word]) => ([...names].some((n) => re.test(n)) ? [word] : [])))];
}

export function starts(view: View): string[] {
  const usual = /(^|\/)((main|manage|app|wsgi|asgi|server|index|cli|__main__)\.(py|[cm]?[jt]sx?|dart|go|rs|php|swift|kt|c|cc|cpp)|(App|main)\.(vue|svelte)|(Program|Startup)\.cs|Main\.(java|kt|scala)|\w*App(lication)?\.(java|kt|swift))$/;
  return [...view.byFile.keys()]
    .filter((p) => !isTestFile(p) && usual.test(p) && (p.split("/").length <= 4 || /\.(java|kt|scala)$/.test(p)) && (!/index\.|app\.|cli\./.test(basename(p)) || p.split("/").length <= 3))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, 8);
}

/** By how many files name them. Only what one thing in the repo is called, else it would count for another. */
export function mostUsed(view: View, most: number): { s: Sym; files: number }[] {
  const real: { s: Sym; files: number }[] = [];
  for (const all of view.byName.values()) {
    const [s, other] = all.filter((s) => s.kind !== "route");
    if (!s || other || s.parent !== null || !s.open || s.kind === "constant" || s.name.length < 4 || isTestFile(s.path)) continue;
    real.push({ s, files: view.countAll(s.name) });
  }
  const best = (all: typeof real) => all.sort((a, b) => b.files - a.files || a.s.name.localeCompare(b.s.name));
  // Its own file is looked at only for those that can be among them.
  return best(best(real).slice(0, most * 2).map(({ s }) => ({ s, files: view.countFiles(s.name, s.path) })).filter((x) => x.files > 1)).slice(0, most);
}

function folders(view: View, most: number): string[] {
  const files = [...view.files];
  const count = new Map<string, number>();
  for (const f of files) {
    const parts = f.split("/").slice(0, -1);
    for (let i = 1; i <= Math.min(parts.length, 3); i++) {
      const at = parts.slice(0, i).join("/");
      count.set(at, (count.get(at) ?? 0) + 1);
    }
  }
  // A folder that only holds one other says nothing.
  const kept = [...count].filter(([at, n]) => n > 1 && ![...count].some(([o, m]) => o.startsWith(`${at}/`) && m === n)).sort((a, b) => b[1] - a[1]).slice(0, most);
  return kept.sort((a, b) => a[0].localeCompare(b[0])).map(([at, n]) => `${at}/ (${n})`);
}

/** Short, for the start of every chat in this repo. */
export function aboutText(view: View, folder: string, named: readonly string[]): string {
  if (view.files.size === 0) return "";
  return [
    `${view.files.size} ${view.files.size === 1 ? "file" : "files"} of code: ${languages(view)}.${withWords(folder, named)}`,
    list("Folders", folders(view, 14)),
    list("It starts in", starts(view)),
    ...answersAt(view, 12),
    list("Used most", mostUsed(view, 10).map(({ s }) => `${s.name} (${placeOf(s)})`)),
  ].filter(Boolean).join("\n");
}
const list = (title: string, all: readonly string[]) => (all.length === 0 ? "" : `${title}: ${all.join(", ")}.`);
const withWords = (folder: string, named: readonly string[]) => {
  const all = madeWith(folder, named);
  return all.length === 0 ? "" : ` Made with ${all.join(", ")}.`;
};
export function langCounts(view: View): { name: string; files: number }[] {
  const count = new Map<string, number>();
  for (const f of view.files) {
    const word = LANG_WORDS[langOf(f) ?? ""] ?? "other";
    count.set(word, (count.get(word) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([name, files]) => ({ name, files }));
}
const languages = (view: View): string => langCounts(view).map((l) => `${l.name} ${l.files}`).join(", ");

export function overview(view: View, folder: string, named: readonly string[], within: string): string {
  if (within !== "") return inFolder(view, within);
  if (view.files.size === 0) return "There is no code in here that the map can read.";
  return [
    `${view.files.size} ${view.files.size === 1 ? "file" : "files"} of code: ${languages(view)}.${withWords(folder, named)}`,
    list("What is in it", groupsOf(view).map((g) => `${g.name.toLowerCase()} ${g.all.length}`)),
    ...answersAt(view, 25),
    list("Folders, with how many files", folders(view, 20)),
    list("It starts in", starts(view)),
    list("Used most", mostUsed(view, 12).map(({ s }) => s.name)),
    'One folder or file: `path`. One of these groups: do "find" with `group`. All APIs or pages: do "apis".',
  ].filter(Boolean).join("\n\n");
}
export const apiText = (a: Pick<Api, "verb" | "path" | "page">): string => `${a.page ? "page " : a.verb === "" ? "" : `${a.verb} `}${a.path}`;
export const answerOf = (a: Api): string => a.answer.replace(/#(list|detail)$/, "");

/** How many answer below which address, and whether the pages ask for them. */
function answersAt(view: View, most: number): string[] {
  const all = view.apis();
  const apis = all.filter((a) => !a.page);
  const pages = all.length - apis.length;
  const asked = apis.filter((a) => a.users.length > 0).length;
  const below = (deep: number) => {
    const count = new Map<string, number>();
    for (const a of apis) {
      const at = `/${a.path.split("/").filter(Boolean).slice(0, deep).filter((p) => !/[{<:*(]/.test(p)).join("/")}`;
      count.set(at, (count.get(at) ?? 0) + 1);
    }
    return count;
  };
  // "/api" alone says nothing.
  const count = [1, 2, 3].map(below).find((c, i) => i === 2 || Math.max(0, ...c.values()) < apis.length * 0.6)!;
  const top = [...count].sort((a, b) => b[1] - a[1]);
  const shown = top.slice(0, most).sort((a, b) => a[0].localeCompare(b[0])).map(([at, n]) => `${at} (${n})`);
  return [
    apis.length === 0 ? "" : `APIs, ${apis.length} in all${asked > 0 ? `, ${asked} of them asked for by other code here` : ""}: ${shown.join(", ")}${top.length > most ? " …" : ""}.`,
    pages === 0 ? "" : `Pages the user sees: ${pages}.`,
  ].filter(Boolean);
}

const MOST_APIS = 80;
/** By their address. `words` = a part of it, or who answers. Only a few: with where they stand. */
export function apiList(view: View, words: string, kind: string): string {
  const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
  const verb = parts.find((p) => /^(get|post|put|patch|delete)$/.test(p));
  const rest = parts.filter((p) => p !== verb);
  const pages = kind === "pages";
  let all = view.apis().filter((a) => (kind === "" || a.page === pages) && (verb === undefined || a.verb === "" || a.verb.toLowerCase().includes(verb)));
  const said = rest.join(" ");
  const asked = said.startsWith("/") ? view.addresses.answers({ path: "", by: null, how: "asks", name: said, on: verb?.toUpperCase() ?? "", line: 0 }) : [];
  if (asked.length > 0 && !all.some((a) => a.path.toLowerCase().startsWith(`${said}/`))) all = asked;
  else if (rest.length > 0) all = all.filter((a) => rest.every((p) => `${a.path} ${answerOf(a)}`.toLowerCase().includes(p)));
  if (all.length === 0) return view.apis().length === 0 ? "This code answers under no address that the map knows." : `No address here has ${JSON.stringify(words)} in it. Without \`words\` you get all of them.`;
  const few = all.length <= 6;
  const line = (a: Api): string => {
    const who = [...new Set(a.users.map((u) => (u.by === null ? basename(u.path) : fullName(view, view.byId.get(u.by)!))))];
    const at = a.handlers[0];
    const by = at && a.handlers.length === 1 ? fullName(view, at) : answerOf(a);
    return `${apiText(a)}${by ? ` → ${by}` : ""}${few ? ` (${at ? placeOf(at) : `${a.file}:${a.line}`})` : ""}${who.length > 0 ? ` ← ${who.slice(0, few ? 12 : 3).join(", ")}${who.length > (few ? 12 : 3) ? ` and ${who.length - (few ? 12 : 3)} more` : ""}` : ""}`;
  };
  return `${all.slice(0, MOST_APIS).map((a) => `- ${line(a)}`).join("\n")}${all.length > MOST_APIS ? `\n${all.length - MOST_APIS} more. Give \`words\`, for example a part of the address.` : ""}\n→ who answers, ← who asks for it here.${few ? "" : " Where one stands: do \"show\" with its name, or ask for less."}`;
}
export const block = (title: string, all: readonly string[]) => (all.length === 0 ? "" : `${title}:\n${all.map((l) => `- ${l}`).join("\n")}`);

const MOST_IN_FOLDER = 60;
function inFolder(view: View, within: string): string {
  const at = within.replace(/^\.?\/+|\/+$/g, "");
  if (view.files.has(at)) return outline(view, at);
  const files = [...view.files].filter((f) => f.startsWith(`${at}/`)).sort();
  if (files.length === 0) return `There is no code in ${JSON.stringify(within)}. Give a folder or a file from the top of the repo.`;
  const lines = files.slice(0, MOST_IN_FOLDER).map((f) => {
    const top = (view.byFile.get(f) ?? []).filter((s) => s.parent === null && s.kind !== "route" && (s.open || s.kind !== "constant"));
    const names = top.slice(0, 12).map((s) => s.name).join(", ");
    return `${f}${names ? `: ${names}${top.length > 12 ? ` and ${top.length - 12} more` : ""}` : ""}${view.docOf(f) ? ` — ${firstLine(view.docOf(f), 100)}` : ""}`;
  });
  return `${block(`${at}/, ${files.length} files`, lines)}${files.length > MOST_IN_FOLDER ? `\n${files.length - MOST_IN_FOLDER} more. Look into a folder inside of it.` : ""}`;
}

/** One file: what stands in it, and who needs it. */
export function outline(view: View, path: string): string {
  const all = [...(view.byFile.get(path) ?? [])].sort((a, b) => a.line - b.line || b.end - a.end);
  const depth = (s: Sym) => {
    let n = 0;
    for (let at = s.parent; at !== null; at = view.byId.get(at)?.parent ?? null) n++;
    return n;
  };
  const shown = all.filter((s) => depth(s) < 2 && !(s.kind === "constant" && s.parent !== null && !s.doc)).slice(0, 150);
  const lines = shown.map((s) => `${"  ".repeat(depth(s))}- ${s.line}-${s.end} ${s.kind}: ${s.kind === "route" ? `${s.name}${s.note ? ` → ${s.note}` : ""}` : s.sign}${firstLine(s.doc) ? ` — ${firstLine(s.doc)}` : ""}`);
  const inside = [...new Set(view.importsOf(path).flatMap((i) => (i.from === "=" ? [] : view.filesOf(i))))].filter((f) => f !== path);
  const outside = [...new Set(view.importsOf(path).flatMap((i) => (i.from === "=" || view.filesOf(i).length > 0 ? [] : [i.from])))];
  const users = view.importersOf(path);
  return [
    `${path}${view.docOf(path) ? `\n${view.docOf(path)}` : ""}`,
    lines.join("\n") || "Nothing stands in it by name.",
    inside.length > 0 ? `It imports from this repo: ${inside.slice(0, 30).join(", ")}` : "",
    outside.length > 0 ? `It imports from outside: ${outside.slice(0, 30).join(", ")}` : "",
    users.length > 0 ? `Imported by ${users.length}: ${users.slice(0, 30).join(", ")}${users.length > 30 ? " …" : ""}` : "No other file imports it.",
  ].filter(Boolean).join("\n\n");
}

/** One that is asked for by name: "Orders.save", "save", or with its file "src/orders.py:save" or "src/orders.py:12". */
export function byName(view: View, asked: string): Sym[] {
  const at = /^(.+\.\w+):(.+)$/.exec(asked.trim());
  const file = at ? at[1]!.replace(/^\.?\//, "") : null;
  const name = (at ? at[2]! : asked).trim().replace(/\(.*\)$/, "");
  const inFile = (s: Sym) => file === null || s.path === file || s.path.endsWith(`/${file}`);
  if (file !== null && /^\d+$/.test(name)) {
    const line = Number(name);
    return [...view.byFile].filter(([p]) => p === file || p.endsWith(`/${file}`)).flatMap(([, all]) => all.filter((s) => s.line <= line && s.end >= line && s.kind !== "route").sort((a, b) => b.line - a.line || a.end - b.end).slice(0, 1));
  }
  const whole = view.named(name).filter(inFile);
  const parts = name.split(/[.#]|::/);
  const found = whole.length > 0 || parts.length < 2 ? whole : view.named(parts.at(-1)!).filter((s) => inFile(s) && s.parent !== null && view.byId.get(s.parent)?.name === parts.at(-2));
  const exact = found.filter((s) => s.name === name || s.name === parts.at(-1));
  // A class and its constructor have one name: the class is meant.
  const all = (exact.length > 0 ? exact : found).filter((s) => !(s.kind === "method" && s.parent !== null && view.byId.get(s.parent)?.name === s.name));
  return all.sort((a, b) => Number(isTestFile(a.path)) - Number(isTestFile(b.path)) || Number(a.parent !== null) - Number(b.parent !== null) || b.open - a.open || a.path.localeCompare(b.path));
}

/** The best first: the name itself, then those with all words in the name, then what is said about them. */
export function search(view: View, words: string, most: number): Sym[] {
  const parts = [...new Set(inWords(words).toLowerCase().split(" ").filter((w) => w.length > 1))].slice(0, 12);
  if (parts.length === 0) return [];
  const same = view.named(words.trim());
  const found = view.search(parts.map((w) => `"${w}"*`).join(" OR "), most * 6);
  const worth = (s: Sym, i: number) => {
    const name = inWords(s.name).toLowerCase();
    const hits = parts.filter((p) => name.includes(p)).length;
    const about = parts.filter((p) => !name.includes(p) && `${s.doc} ${s.note} ${s.path}`.toLowerCase().includes(p)).length;
    return hits * 10 + about * 5 - i / found.length - (isTestFile(s.path) ? 12 : 0) - (s.kind === "constant" ? 3 : 0) + (s.open ? 1 : 0) + (s.parent === null ? 2 : 0) + (s.kind === "class" || s.kind === "component" || s.kind === "widget" ? 1 : 0);
  };
  const ranked = found.map((s, i) => ({ s, n: worth(s, i) })).sort((a, b) => b.n - a.n).map((x) => x.s);
  return [...new Map([...same, ...ranked].map((s) => [`${s.path}:${s.id}`, s])).values()].slice(0, most);
}

export function userLines(view: View, users: readonly User[], most: number): string[] {
  const groups = new Map<string, { lines: number[]; how: string; sure: boolean; by: Sym | null; path: string }>();
  for (const { use, sure } of users) {
    const by = use.by === null ? null : (view.byId.get(use.by) ?? null);
    const key = `${use.path}:${use.by}:${sure}`;
    const g = groups.get(key) ?? { lines: [], how: use.how, sure, by, path: use.path };
    if (use.how !== "names") g.how = use.how;
    g.lines.push(use.line);
    groups.set(key, g);
  }
  const all = [...groups.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || Number(isTestFile(a.path)) - Number(isTestFile(b.path)) || a.path.localeCompare(b.path));
  const line = (g: (typeof all)[number]) => `${g.path}:${[...new Set(g.lines)].slice(0, 6).join(",")} ${g.by ? `${fullName(view, g.by)} ` : "at the top "}${g.how === "names" ? "names it" : g.how === "asks" ? "asks for it" : `${g.how} it`}${g.sure ? "" : ", maybe: it is called on something of an unknown kind"}`;
  return [...all.slice(0, most).map(line), ...(all.length > most ? [`${all.length - most} more places`] : [])];
}
export const fullName = (view: View, s: Sym): string => {
  const parent = s.parent === null ? undefined : view.byId.get(s.parent);
  return parent ? `${parent.name}.${s.name}` : s.name;
};

/** Who is reached when it changes: its users, theirs, and so on. */
export async function reach(view: View, start: Sym, deepest: number): Promise<{ steps: Sym[][]; files: Set<string>; tests: Set<string>; more: boolean }> {
  const seen = new Set([`${start.path}:${start.id}`]);
  const files = new Set<string>();
  const tests = new Set<string>();
  const steps: Sym[][] = [];
  let more = false;
  let rest = Date.now();
  for (let now = [start], deep = 0; now.length > 0 && deep < deepest; deep++) {
    const next: Sym[] = [];
    for (const s of now) {
      // In a big repo this takes a second, and the chats have to go on beside it.
      if (Date.now() - rest > 20) {
        await new Promise((r) => setImmediate(r));
        rest = Date.now();
      }
      for (const { use, sure } of view.usersOf(s)) {
        if (!sure) continue;
        (isTestFile(use.path) ? tests : files).add(use.path);
        const by = use.by === null ? undefined : view.byId.get(use.by);
        if (!by || isTestFile(use.path) || seen.has(`${use.path}:${by.id}`)) continue;
        if (seen.size > 400) {
          more = true;
          break;
        }
        seen.add(`${use.path}:${by.id}`);
        next.push(by);
      }
    }
    if (next.length > 0) steps.push(next);
    now = next;
  }
  files.delete(start.path);
  return { steps, files, tests, more };
}
