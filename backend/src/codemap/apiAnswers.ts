import { type Api, keyOf } from "./apis.ts";
import type { ApiData, Fields } from "./data.ts";
import { answerOf, apiText, firstLine, fullName, placeOf } from "./answers.ts";
import type { Asked, Hit, Page, Spot, World } from "./flow.ts";
import { search } from "./search.ts";
import { type Field, fieldsText, type Shape, shapeText } from "./shape.ts";
import { inWords } from "./store.ts";
import { ideasOf, stem } from "./synonyms.ts";

// What agents read about APIs and pages: who answers, what goes in and out, who asks, and what of it nobody needs.

const MOST_LISTED = 80;
const FEW = 5;
const MOST_LETTERS = 900;

/** Of the other folder it stands with its name before it. */
const placeIn = (world: World, spot: Spot, at: string) => (spot === world.here ? at : `[${spot.title}] ${at}`);

/** All of it when it is short, else only as deep as it stays short. */
export function shortShape(s: Shape, given: boolean, most = MOST_LETTERS): string {
  const cut = (f: Field, deep: number): Field => (f.s?.f && f.s.f[0]?.n !== "" && deep <= 0 ? { ...f, s: { ...(f.s.many ? { many: true as const } : {}), f: [{ n: "…" }] } } : f.s?.f ? { ...f, s: { ...f.s, f: f.s.f.map((x) => cut(x, deep - 1)) } } : f);
  for (const deep of [9, 2, 1, 0]) {
    const text = shapeText({ ...s, f: (s.f ?? []).map((f) => cut(f, deep)) }, { given });
    if (text.length <= most || deep === 0) return text;
  }
  return "";
}

interface One extends Hit {
  data: ApiData[];
}
export function hitsFor(world: World, words: string, kind: string): { hits: Hit[]; close: boolean } {
  const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
  const verb = parts.find((p) => /^(get|post|put|patch|delete)$/.test(p));
  const rest = parts.filter((p) => p !== verb && !/^(apis?|endpoints?|routes?|pages?)$/.test(p));
  const all = world.spots.flatMap((spot) => spot.view.apis().map((api): Hit => ({ spot, api }))).filter(({ api: a }) => (kind === "" || a.page === (kind === "pages")) && (verb === undefined || a.verb === "" || a.verb.toLowerCase().includes(verb)));
  if (rest.length === 0) return { hits: all.filter((h) => h.spot === world.here || (world.here.view.apis().every((a) => a.page) && !h.api.page)), close: false };
  const said = rest.join(" ");
  if (said.startsWith("/")) {
    const exact = all.filter((h) => h.api.path.toLowerCase().replace(/\/$/, "") === said.replace(/\/$/, ""));
    if (exact.length > 0) return { hits: exact, close: false };
    const asked = world.spots.flatMap((spot) => spot.view.addresses.look(said, verb?.toUpperCase() ?? "").map((api) => ({ spot, api }))).filter((h) => kind === "" || h.api.page === (kind === "pages"));
    if (asked.length > 0 && !all.some((h) => h.api.path.toLowerCase().startsWith(`${said}/`))) return { hits: asked, close: false };
  }
  const has = all.filter(({ api: a }) => rest.every((p) => `${a.path} ${answerOf(a)}`.toLowerCase().includes(p)));
  if (has.length > 0) return { hits: has, close: false };
  // Other words for it, then what is meant.
  const ideas = ideasOf(inWords(said).toLowerCase().split(" ").filter((w) => w.length > 1));
  const like = all.filter(({ api: a }) => {
    const own = new Set(inWords(`${a.path} ${answerOf(a)}`).toLowerCase().split(" ").map(stem));
    return ideas.every((d) => [...d.own, ...d.also].some((w) => own.has(w)));
  });
  if (ideas.length > 0 && like.length > 0) return { hits: like, close: true };
  const allowed = new Set(all.map((h) => h.api));
  const out = new Map<Api, Hit>();
  for (const spot of world.spots) for (const { s } of search(spot.view, said, 40)) for (const api of spot.view.apisOf(s)) if (allowed.has(api) && out.size < 8) out.set(api, { spot, api });
  return { hits: [...out.values()], close: true };
}

const who = ({ spot, use }: Asked) => (use.by === null ? use.path.split("/").at(-1)! : fullName(spot.view, spot.view.byId.get(use.by)!));
const some = (all: readonly string[], most: number) => `${all.slice(0, most).join(", ")}${all.length > most ? ` +${all.length - most}` : ""}`;
const handlerOf = (spot: Spot, a: Api) => (a.handlers.length === 1 ? fullName(spot.view, a.handlers[0]!) : answerOf(a));

/** One API with all that is known about it. */
export function apiDetail(world: World, { spot, api: a, data }: One): string {
  const h = a.handlers[0] ?? a.s;
  const at = a.handlers.length > 0 ? placeOf(a.handlers[0]!) : `${a.file}:${a.line}`;
  const head = `${apiText(a)} → ${handlerOf(spot, a) || "its file"} (${placeIn(world, spot, at)})${h?.doc ? ` — ${firstLine(h.doc)}` : ""}`;
  if (a.page) {
    const page = world.pages().find((p) => p.api === a);
    return [head, ...(page ? askLines(world, page) : [])].join("\n");
  }
  const lines = data.flatMap((d) => {
    const spare = world.spare({ spot, api: a }, d);
    const before = data.length > 1 ? `${d.verb} ` : "";
    return [
      d.query.length > 0 ? `${before}query: ${fieldsText(d.query, { given: true })}` : "",
      d.takes && d.takes.f.length > 0 ? `${before}takes: ${shortShape(d.takes, false)}` : "",
      ...d.gives.map((g: Fields, i) => `${before}${i === 0 ? "gives" : "or gives"}: ${shortShape(g, true)}`),
      spare.nobody.length > 0 ? `${before}read by nobody: ${some(spare.nobody, 40)}` : "",
      spare.elsewhere.length > 0 ? `${before}not read on the pages that ask for it: ${some(spare.elsewhere, 40)}` : "",
    ];
  });
  const users = world.usersOf(a);
  const pages = world.pagesOf(a).map((p) => p.path);
  const tests = new Set(world.testsOf(a).map((t) => t.use.path));
  return [
    head,
    ...lines,
    users.length > 0 ? `asked by: ${some([...new Set(users.map((u) => `${who(u)} (${placeIn(world, u.spot, `${u.use.path}:${u.use.line}`)})`))], 10)}` : "asked by nobody here",
    pages.length > 0 ? `on pages: ${some([...new Set(pages)], 12)}` : "",
    tests.size > 0 ? `tests: ${some([...tests], 5)}` : "",
  ].filter(Boolean).join("\n");
}
const askLines = (world: World, page: Page): string[] => [
  ...page.asks.map(({ hit, by }) => ` ${apiText(hit.api)}${hit.spot === world.here ? "" : ` [${hit.spot.title}]`}${by ? ` by ${fullName(page.spot.view, by)}` : ""}`),
  ...(page.unknown.filter((u) => !u.includes("@")).length > 0 ? [` answered by no code here: ${some(page.unknown.filter((u) => !u.includes("@")), 10)}`] : []),
];
const NO_ADDRESS = "This code answers under no address that the map knows.";
const linkHint = (world: World) => (world.others.length === 0 && world.here.view.apis().every((a) => a.page) && world.here.view.addresses.asks.length > 0 ? "\nThe code that answers is not in this repo. Name its repo with `with`." : "");

export function apiList(world: World, words: string, kind: string): string {
  const { hits, close } = hitsFor(world, words, kind);
  if (hits.length === 0) return world.spots.every((s) => s.view.apis().length === 0) ? `${NO_ADDRESS}${linkHint(world)}` : `No address here is about ${JSON.stringify(words)}. Without \`words\` you get all of them.`;
  const before = close ? `No address has ${JSON.stringify(words)} in it. Closest:\n` : "";
  if (hits.length <= FEW) return `${before}${hits.map(({ spot, api }) => apiDetail(world, { spot, api, data: spot.view.data.forApi(api) })).join("\n")}`;
  const line = ({ spot, api: a }: Hit) => {
    const by = handlerOf(spot, a);
    const users = [...new Set(world.usersOf(a).map(who))];
    return `${apiText(a)}${by ? ` → ${by}` : ""}${users.length > 0 ? ` ← ${some(users, 2)}` : ""}`;
  };
  return `${before}→ who answers, ← who asks for it. With \`words\` that leave ${FEW} or fewer: what each takes and gives, and who reads it.\n${hits.slice(0, MOST_LISTED).map(line).join("\n")}${hits.length > MOST_LISTED ? `\n+${hits.length - MOST_LISTED} more. Give \`words\`, for example a part of the address.` : ""}`;
}

/** Pages the user sees, each with the APIs it asks for. */
export function pageList(world: World, words: string): string {
  const all = world.pages();
  if (all.length === 0) return "The map knows no pages in this code.";
  const { hits, close } = words === "" ? { hits: [] as Hit[], close: false } : hitsFor(world, words, "pages");
  const wanted = new Set(hits.map((h) => h.api));
  const shown = words === "" ? all : all.filter((p) => wanted.has(p.api));
  if (shown.length === 0) return `No page is about ${JSON.stringify(words)}. Without \`words\` you get all of them.`;
  const before = close ? `No page has ${JSON.stringify(words)} in its address. Closest:\n` : "";
  if (shown.length <= FEW) return `${before}${shown.map((p) => `${p.api.path} (${placeIn(world, p.spot, p.api.file)})${p.asks.length + p.unknown.length === 0 ? " asks for no API" : ""}\n${askLines(world, p).join("\n")}`.trimEnd()).join("\n")}${linkHint(world)}`;
  return `${before}${shown.slice(0, MOST_LISTED).map((p) => `${p.api.path}${p.asks.length > 0 ? `: ${some(p.asks.map((a) => apiText(a.hit.api)), shown.length > 30 ? 4 : 8)}` : ""}`).join("\n")}${shown.length > MOST_LISTED ? `\n+${shown.length - MOST_LISTED} more. Give \`words\`, for example a part of the address.` : ""}${linkHint(world)}`;
}

export interface Waste {
  /** APIs nobody asks for. */
  apis: Hit[];
  fields: { hit: Hit; verb: string; nobody: string[]; elsewhere: string[] }[];
}
export function wasteOf(world: World): Waste {
  const out: Waste = { apis: [], fields: [] };
  for (const spot of world.spots) for (const api of spot.view.apis()) {
    if (api.page) continue;
    if (world.usersOf(api).length === 0) {
      out.apis.push({ spot, api });
      continue;
    }
    // What comes back after a change is seldom looked at, and that is fine.
    for (const data of spot.view.data.forApi(api)) if (data.verb === "GET" || data.verb === "") {
      const spare = world.spare({ spot, api }, data);
      if (spare.nobody.length + spare.elsewhere.length > 0) out.fields.push({ hit: { spot, api }, verb: data.verb, ...spare });
    }
  }
  return out;
}
export function wasteText(world: World, words: string): string {
  const { apis, fields } = wasteOf(world);
  if (world.spots.every((s) => s.view.addresses.asks.length === 0)) return `No code here asks for an API, so it can't be said what is not needed. Name the repo of the pages or the app with \`with\`.`;
  const wanted = words === "" ? null : new Set(hitsFor(world, words, "apis").hits.map((h) => h.api));
  const mine = <T extends { api: Api }>(h: T) => wanted === null || wanted.has(h.api);
  const nobody = fields.filter((f) => mine(f.hit) && f.nobody.length > 0);
  const elsewhere = fields.filter((f) => mine(f.hit) && f.elsewhere.length > 0);
  const left = apis.filter(mine);
  /** The same fields in a list and in one of it, or in three APIs of one serializer, are said once. */
  const lines = (all: Waste["fields"], of: "nobody" | "elsewhere") => {
    const same = new Map<string, string[]>();
    for (const f of all) {
      const key = some(f[of], 25);
      same.set(key, [...(same.get(key) ?? []), f.hit.api.path]);
    }
    return [...same].map(([names, paths]) => `${[...new Set(paths)].join(" ")}: ${names}`);
  };
  const cut = (all: readonly string[], most: number) => [...all.slice(0, most), ...(all.length > most ? [`+${all.length - most} more APIs. Give \`words\`.`] : [])];
  if (left.length + nobody.length + elsewhere.length === 0) return "Everything these APIs give is read by the code that asks.";
  return [
    ...(nobody.length > 0 ? ["Given back, and no code that asks reads it:", ...cut(lines(nobody, "nobody"), 60)] : []),
    ...(elsewhere.length > 0 && (wanted !== null || nobody.length === 0) ? ["Given back, and not read on the pages that ask for it, only elsewhere:", ...cut(lines(elsewhere, "elsewhere"), 40)] : elsewhere.length > 0 ? [`${elsewhere.length} more APIs give fields that are only read on other pages. With \`words\` for one of them you see which.`] : []),
    ...(left.length > 0 ? ["Asked for by no code here:", ...cut(left.map(({ api }) => apiText(api)), 80)] : []),
    "Other programs, or code that hands all of it on, may still need it: look before you take something away.",
  ].join("\n");
}

/** From the other folder: who asks for what this function answers. */
export function askedFrom(world: World, s: { path: string; id: number }): string[] {
  return (world.here.view.addresses.of.get(keyOf(s)) ?? []).flatMap((a) => world.usersOf(a).filter((u) => u.spot !== world.here).map((u) => `${placeIn(world, u.spot, `${u.use.path}:${u.use.line}`)} ${who(u)} asks for ${apiText(a)}`));
}
