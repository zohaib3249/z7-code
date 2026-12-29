import { type ReactNode, useMemo, useState } from "react";
import type { CodeApi, CodeFileView, CodeMapPlace, CodeMapView, CodeNews, CodePart, CodeUser } from "../../../../shared/codemap.ts";
import { layout, type Spot } from "../../logic/codeTree.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, Exact, IconButton, TextField } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { type Lit, Picture } from "./Picture.tsx";

/** Files that changed so lately have a ring on the map. */
const FRESH_MS = 60 * 60_000;
const ABOUT = ["codemap"] as const;
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

type Picked = { file: string; part: { name: string; line: number } | null };
/** One folder, for what is asked about it. */
type At = { threadId: string; path: string };
type View = "map" | "apis" | "changes" | "about";
const VIEWS: Record<View, string> = { map: "Map", apis: "APIs", changes: "File changes", about: "Overview" };

const noteOf = (p: CodeMapPlace): string => (p.here ? "This chat works here" : p.main ? "Your own folder" : p.chats.length > 0 ? `Chat: ${p.chats.join(", ")}` : "No chat works here");

/** The code of the folder this chat works in; any other worktree of its repos can be picked, each has its own map. */
export function MapPanel({ client, threadId, open }: { client: WsClient; threadId: string; /** Opens a file of the chat, or of its part that works there. */ open: (threadId: string, path: string, line: number | null) => void }) {
  const got = useAnswer(client, "codemap.places", { threadId }, ["repos", "settings", "codemap"]);
  const [path, setPath] = useState<string | null>(null);
  const on = useAction({ again: true });
  const link = useAction({ again: true });
  const places = got.data?.places ?? [];
  const place = places.find((p) => p.path === path) ?? places[0];
  /** Its frontend or backend can be another repo. */
  const choices = (got.data?.choices ?? []).filter((c) => c.path !== place?.path);
  if (got.error) return <Blank title="The code map could not be opened"><ErrorText>{got.error}</ErrorText><Button onClick={got.refresh}>Try again</Button></Blank>;
  if (!got.data) return <p className="animate-late p-5 text-quiet">Loading…</p>;
  if (!got.data.on)
    return (
      <Blank title="The code map is switched off">
        <p className="text-quiet">With it, agents know which functions, pages and APIs there are, and you see them here.</p>
        <Button look="main" disabled={on.phase !== "ready"} onClick={() => void on.run(async () => (await client.request("settings.update", { patch: { codeMap: true } }), got.refresh()))}>
          Switch it on
        </Button>
        <ErrorText>{on.error}</ErrorText>
      </Blank>
    );
  if (!place) return <Blank title="No code here yet"><p className="text-quiet">The map is made as soon as this chat has a folder with code.</p></Blank>;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 items-center gap-2 border-b border-line px-5 py-1.5">
        <Select aria-label="Folder" className="max-w-full min-w-0 text-sm" value={place.path} onPick={setPath} options={places.map((p) => ({ value: p.path, label: p.branch ? `${p.repo} / ${p.branch}` : p.repo, note: noteOf(p) }))} />
        {choices.length > 0 && (
          <label className="flex min-w-0 items-center gap-2 text-sm text-quiet">
            <span className="shrink-0 max-@lg:sr-only">Read together with</span>
            <Select
              aria-label="Read together with"
              className="max-w-full min-w-0 text-sm text-ink"
              disabled={link.phase !== "ready"}
              value={place.linked ?? ""}
              onPick={(to) => void link.run(async () => (await client.request("codemap.link", { threadId, path: place.path, to: to || null }), got.refresh()))}
              options={[{ value: "", label: "No other folder", note: "Pages and APIs in one folder are linked by themselves" }, ...choices.map((c) => ({ value: c.path, label: c.branch ? `${c.repo} / ${c.branch}` : c.repo, note: c.path }))]}
            />
          </label>
        )}
      </div>
      <ErrorText>{link.error}</ErrorText>
      <OneFolder key={place.path} client={client} at={{ threadId, path: place.path }} open={place.threadId === null ? null : (file, line) => open(place.threadId!, file, line)} />
    </div>
  );
}

function OneFolder({ client, at, open }: { client: WsClient; at: At; open: ((path: string, line: number | null) => void) | null }) {
  const got = useAnswer(client, "codemap.get", at, ABOUT);
  const { data } = got;
  if (!data)
    return got.error ? (
      <Blank title="This code could not be read"><ErrorText>{got.error}</ErrorText><Button onClick={got.refresh}>Try again</Button></Blank>
    ) : (
      <p className="animate-late p-5 text-quiet">Reading the code… The first time a big repo takes some seconds.</p>
    );
  if (data.files.length === 0) return <Blank title="No code the map can read"><p className="text-quiet">It reads Python, JavaScript, TypeScript, Vue, Svelte, Dart, Go, Rust, C#, Java, Kotlin, PHP, Ruby, Swift, Scala, C and C++.</p></Blank>;
  return <Work client={client} at={at} data={data} open={open} />;
}

function Work({ client, at: where, data, open: openFile }: { client: WsClient; at: At; data: CodeMapView; open: ((path: string, line: number | null) => void) | null }) {
  const [shown, setShown] = useState<View>("map");
  const [at, setAt] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [typed, setTyped] = useState("");
  const now = useNow();
  const words = typed.trim();
  // The same files and lines stay the same thing, or every change of a comment would draw the map anew from the start.
  const [filesKey, linksKey] = [JSON.stringify(data.files.map((f) => [f.path, f.parts])), JSON.stringify([data.links, data.asks])];
  const files = useMemo(() => (JSON.parse(filesKey) as [string, number][]).map(([path, parts]) => ({ path, parts })), [filesKey]);
  const [uses, asks] = useMemo(() => JSON.parse(linksKey) as [[number, number][], [number, number][]], [linksKey]);
  const links = useMemo(() => [...uses, ...asks], [uses, asks]);
  const spots = useMemo(() => layout(files), [files]);
  const has = (path: string) => spots.some((s) => s.path === path);
  const folder = has(at) ? at : "";
  const open = picked && has(picked.file) ? picked : null;
  const found = useAnswer(client, "codemap.find", words.length < 2 ? null : { ...where, words }, ABOUT);
  const file = useAnswer(client, "codemap.file", open ? { ...where, file: open.file } : null, ABOUT);
  const part = useAnswer(client, "codemap.part", open?.part ? { ...where, file: open.file, ...open.part } : null, ABOUT);
  const hits = words.length < 2 ? null : (found.data?.parts ?? []);
  const fits = useMemo(() => (words.length < 2 ? null : new Set([...(found.data?.parts ?? []).map((p) => p.file), ...files.filter((f) => f.path.toLowerCase().includes(words.toLowerCase())).map((f) => f.path)])), [words, found.data, files]);
  const lit = useMemo<Lit | null>(() => {
    if (!open) return null;
    const one = open.part ? part.data : null;
    if (one) return { file: open.file, by: new Set(one.users.filter((u) => u.sure).map((u) => u.file).filter((f) => f !== open.file)), to: new Set(one.uses.map((u) => u.file).filter((f) => f !== open.file)) };
    const mine = files.findIndex((f) => f.path === open.file);
    return { file: open.file, by: new Set(links.flatMap(([a, b]) => (b === mine ? [files[a]!.path] : []))), to: new Set(links.flatMap(([a, b]) => (a === mine ? [files[b]!.path] : []))) };
  }, [open?.file, open?.part, part.data, files, links]);
  const freshKey = data.news.filter((n) => n.kind !== "gone" && now - Date.parse(n.at) < FRESH_MS).map((n) => n.path).join("\n");
  const fresh = useMemo(() => new Set(freshKey.split("\n").filter(Boolean)), [freshKey]);

  const pickFile = (path: string) => {
    setPicked({ file: path, part: null });
    setTyped("");
  };
  const pickPart = (p: Pick<CodePart, "file" | "name" | "line">) => {
    setPicked({ file: p.file, part: { name: p.name, line: p.line } });
    setTyped("");
  };
  const openFolder = (path: string) => {
    setPicked(null);
    setTyped("");
    setAt(path);
  };
  /** From one of the lists. */
  const jump = (go: () => void) => {
    go();
    setShown("map");
  };
  const search = <TextField type="search" aria-label="Search the code by what it does or is called" placeholder="Find a function, class or file" value={typed} onChange={(e) => (setTyped(e.target.value), setPicked(null))} className="w-full" />;

  return (
    <>
      <div role="group" aria-label="What to look at" className="flex flex-wrap items-center gap-1 border-b border-line px-4 py-1.5">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <button key={v} type="button" aria-pressed={shown === v} onClick={() => setShown(v)} className={`min-h-8 rounded-md px-2.5 text-sm ${shown === v ? "bg-active text-ink" : "text-quiet hover:bg-hover hover:text-ink"}`}>
            {VIEWS[v]}
            {v === "apis" && data.apis.length > 0 && <span className="ml-1.5 text-xs text-quiet tabular-nums">{data.apis.length.toLocaleString("en-US")}</span>}
            {v === "changes" && fresh.size > 0 && <span className="ml-1.5 text-xs text-ask tabular-nums">{fresh.size}</span>}
          </button>
        ))}
      </div>
      {shown === "map" && (
        <div className="flex min-h-0 flex-1 flex-col @4xl:flex-row">
          <div className="relative min-h-[220px] flex-[5_1_0] border-line max-@4xl:border-b @4xl:border-r">
            <Picture files={files} links={uses} asks={asks} at={folder} lit={lit} fresh={fresh} found={open ? null : fits} onFolder={openFolder} onFile={pickFile} />
            <ul aria-label="What the colours mean" className="pointer-events-none absolute top-2 left-3 flex flex-wrap gap-x-3.5 text-xs text-quiet">
              {lit && <Sign className="bg-accent">uses it</Sign>}
              {lit && <Sign className="bg-teal">it uses</Sign>}
              {!lit && asks.length > 0 && <Sign className="bg-accent">calls an API or opens a page</Sign>}
              {fresh.size > 0 && <Sign className="border-2 border-ask">changed in the last hour</Sign>}
            </ul>
          </div>
          <div className="flex min-h-0 flex-[4_1_0] flex-col @4xl:max-w-[400px]">
            <div className="border-b border-line p-3">{search}</div>
            <div key={`${open?.file}:${open?.part?.name}:${folder}`} className="min-h-0 flex-1 overflow-y-auto p-3">
              {hits ? (
                <Hits hits={hits} files={[...(fits ?? [])].filter((f) => f.toLowerCase().includes(words.toLowerCase())).slice(0, 12)} waits={found.data === null} error={found.error} onPart={pickPart} onFile={pickFile} />
              ) : open?.part ? (
                <PartPanel data={part.data} error={part.error} name={open.part.name} onBack={() => pickFile(open.file)} onPart={pickPart} onFile={pickFile} onOpen={openFile} />
              ) : open ? (
                <FilePanel path={open.file} data={file.data} error={file.error} onFolder={openFolder} onBack={() => setPicked(null)} onPart={pickPart} onFile={pickFile} onOpen={openFile} />
              ) : (
                <FolderPanel title="All" at={folder} spots={spots} onFolder={openFolder} onFile={pickFile} />
              )}
            </div>
          </div>
        </div>
      )}
      {shown === "apis" && <Apis client={client} at={where} all={data.apis} onPick={(a) => jump(() => (a.name === null ? pickFile(a.file) : pickPart({ file: a.file, name: a.name, line: a.line })))} />}
      {shown === "changes" && (
        <Scrolls>
          {data.news.length === 0 && <p className="px-2.5 text-sm text-quiet">Nothing has changed since this folder was read. As soon as a file is saved, it shows up here with the functions that are different.</p>}
          {data.news.map((n, i) => (
            <NewsRow key={`${n.at}:${n.path}:${i}`} news={n} now={now} onOpen={has(n.path) ? () => jump(() => pickFile(n.path)) : null} />
          ))}
        </Scrolls>
      )}
      {shown === "about" && <About client={client} at={where} data={data} onPart={(p) => jump(() => pickPart(p))} onFile={(f) => jump(() => pickFile(f))} />}
    </>
  );
}

const Scrolls = ({ children }: { children: ReactNode }) => <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">{children}</div>;

const MOST_APIS = 150;
/** Every address this code answers, by its first parts. */
type ApiKind = "api" | "page" | "unused" | "unread";
const idOf = (a: CodeApi) => `${a.verb} ${a.path}:${a.file}:${a.line}`;

function Apis({ client, at, all, onPick }: { client: WsClient; at: At; all: readonly CodeApi[]; onPick: (a: CodeApi) => void }) {
  const [typed, setTyped] = useState("");
  const [what, setWhat] = useState<ApiKind>(all.some((a) => !a.page) ? "api" : "page");
  const [most, setMost] = useState(MOST_APIS);
  const [open, setOpen] = useState<string | null>(null);
  const unread = useAnswer(client, "codemap.unread", what === "unread" ? at : null, ABOUT);
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const nobody = useMemo(() => new Map((unread.data?.apis ?? []).flatMap((u) => (all[u.api] ? [[all[u.api]!, u.fields] as const] : []))), [unread.data, all]);
  const kinds: Record<ApiKind, readonly CodeApi[]> = { api: all.filter((a) => !a.page), page: all.filter((a) => a.page), unused: all.filter((a) => !a.page && a.users === 0), unread: [...nobody.keys()] };
  const found = kinds[what].filter((a) => words.every((w) => `${a.verb} ${a.path} ${a.answer} ${a.file} ${nobody.get(a)?.join(" ") ?? ""}`.toLowerCase().includes(w)));
  if (all.length === 0) return <Scrolls><p className="px-2.5 text-sm text-quiet">No APIs or pages were found in this code.</p></Scrolls>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <TextField type="search" aria-label="Search the APIs" placeholder="Find an address or function" value={typed} onChange={(e) => (setTyped(e.target.value), setMost(MOST_APIS))} className="min-w-0 flex-[1_1_180px]" />
        <Select
          aria-label="Show"
          className="text-sm"
          value={what}
          onPick={(w) => (setWhat(w), setMost(MOST_APIS), setOpen(null))}
          options={[
            { value: "api", label: `APIs ${kinds.api.length}` },
            { value: "page", label: `Pages ${kinds.page.length}` },
            { value: "unused", label: `APIs nobody calls ${kinds.unused.length}`, note: "Not called in this code. Another program may still use them." },
            { value: "unread", label: "Data nobody reads", note: "Fields an API sends that no page here uses" },
          ]}
        />
      </div>
      <Scrolls>
        {found.slice(0, most).map((a, i) => {
          const isOpen = open === idOf(a);
          return (
            <div key={`${idOf(a)}:${i}`} className={isOpen ? "mb-1 rounded-md bg-hover" : ""}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : idOf(a))} className="flex w-full min-w-0 items-baseline gap-3 rounded-md px-2.5 py-1.5 text-left hover:bg-hover">
                {!a.page && <span className="w-14 shrink-0 font-mono text-xs text-quiet [overflow-wrap:anywhere]">{a.verb.replaceAll("|", " ") || "ANY"}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-sm [overflow-wrap:anywhere]">{a.path}</span>
                  {nobody.has(a) && what === "unread" ? <span className="block text-xs text-ask [overflow-wrap:anywhere]">{nobody.get(a)!.join(", ")}</span> : <span className="block truncate text-xs text-quiet">{a.answer ? `${a.answer}, ${a.file}` : a.file}</span>}
                </span>
                <span className="shrink-0 text-xs text-quiet">{a.users === 0 ? "" : a.page ? `${many(a.users, "link")}` : `${many(a.users, "call")}`}</span>
              </button>
              {isOpen && <ApiInside client={client} at={at} api={a} onMap={() => onPick(a)} />}
            </div>
          );
        })}
        {what === "unread" && !unread.data ? (
          unread.error ? <ErrorText>{unread.error}</ErrorText> : <p className="animate-late px-2.5 text-sm text-quiet">Looking through all pages…</p>
        ) : (
          found.length === 0 && <p className="px-2.5 text-sm text-quiet">{words.length > 0 ? "Nothing fits. Try fewer letters." : what === "unread" ? "Nothing found. This only knows APIs that pages in this code ask for. Is the frontend another repo? Pick it above, at “Read together with”." : "None."}</p>
        )}
        {found.length > most && <Button look="quiet" onClick={() => setMost(most + 300)}>Show more of {found.length.toLocaleString("en-US")}</Button>}
      </Scrolls>
    </>
  );
}

/** One address: what goes in and comes back, who asks for it and on which pages. Of a page: what it asks for. */
function ApiInside({ client, at, api, onMap }: { client: WsClient; at: At; api: CodeApi; onMap: () => void }) {
  const { data, error } = useAnswer(client, "codemap.api", { ...at, verb: api.verb, address: api.path, file: api.file, line: api.line }, ABOUT);
  const shape = (title: string, text: string) =>
    text !== "" && (
      <div>
        <h4 className="text-xs text-quiet">{title}</h4>
        <p className="font-mono text-xs [overflow-wrap:anywhere]">{text}</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-3 px-2.5 pt-1 pb-3 text-sm">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="animate-late text-quiet">Loading…</p>}
      {data?.data.map((d) => (
        <div key={d.verb} className="flex flex-col gap-1.5">
          {data.data.length > 1 && <h3 className="font-mono text-xs font-medium">{d.verb || "ANY"}</h3>}
          {shape("In the address", d.query)}
          {shape("It takes", d.takes)}
          {d.gives.map((g, i) => <div key={i}>{shape(i === 0 ? "It gives back" : "Or", g)}</div>)}
          {d.nobody.length > 0 && <p className="text-ask [overflow-wrap:anywhere]">Nobody reads: <span className="font-mono text-xs">{d.nobody.join(", ")}</span></p>}
          {d.query === "" && d.takes === "" && d.gives.length === 0 && <p className="text-quiet">What it takes and gives is not written in the code in a way that can be read.</p>}
        </div>
      ))}
      {data && api.page && (
        <div>
          <h4 className="text-xs text-quiet">APIs this page asks for</h4>
          {data.asks.length === 0 && <p className="text-quiet">None were found.</p>}
          {data.asks.map((a, i) => (
            <p key={i} className="[overflow-wrap:anywhere]"><span className="font-mono text-xs">{a.verb} {a.path}</span> <span className="text-xs text-quiet">{[a.by, a.repo].filter(Boolean).join(", ")}</span></p>
          ))}
          {data.unknown.length > 0 && <p className="pt-1 text-ask [overflow-wrap:anywhere]">No code here answers: <span className="font-mono text-xs">{data.unknown.join(", ")}</span></p>}
        </div>
      )}
      {data && data.users.length > 0 && (
        <div>
          <h4 className="text-xs text-quiet">{api.page ? "Opened from" : "Asked for in"}</h4>
          {data.users.map((u, i) => (
            <p key={i} className="[overflow-wrap:anywhere]">{u.name && <span className="font-mono text-xs">{u.name} </span>}<span className="text-xs text-quiet">{u.file}:{u.line}{u.repo && `, ${u.repo}`}</span></p>
          ))}
        </div>
      )}
      {data && data.pages.length > 0 && (
        <div>
          <h4 className="text-xs text-quiet">Pages that need it</h4>
          <p className="font-mono text-xs [overflow-wrap:anywhere]">{data.pages.join(", ")}</p>
        </div>
      )}
      <Button className="self-start" onClick={onMap}>Show it on the map</Button>
    </div>
  );
}

function About({ client, at, data, onPart, onFile }: { client: WsClient; at: At; data: CodeMapView; onPart: (p: CodePart) => void; onFile: (path: string) => void }) {
  const again = useAction({ again: true });
  const now = useNow();
  const facts = [
    ["Files", data.files.length.toLocaleString("en-US")],
    ["Functions, classes and more", data.symbols.toLocaleString("en-US")],
    ["Languages", data.languages.map((l) => `${l.name} ${l.files.toLocaleString("en-US")}`).join(", ")],
    ["Made with", data.madeWith.join(", ")],
    ["Last change", data.at === null ? "" : age(data.at, now)],
  ] as const;
  return (
    <Scrolls>
      <dl className="flex flex-col gap-2 px-2.5 pb-2 text-sm">
        {facts.map(([title, text]) =>
          text === "" ? null : (
            <div key={title}>
              <dt className="text-xs text-quiet">{title}</dt>
              <dd className="[overflow-wrap:anywhere]">{text}</dd>
            </div>
          ),
        )}
      </dl>
      {data.groups.length > 0 && <Head>What is in it</Head>}
      {data.groups.map((g) => (
        <Group key={g.name} client={client} at={at} group={g} onPart={onPart} />
      ))}
      {data.starts.length > 0 && <Head>Where it starts</Head>}
      {data.starts.map((f) => (
        <FileRow key={f} path={f} onPick={() => onFile(f)} />
      ))}
      {data.mostUsed.length > 0 && <Head>Used the most</Head>}
      {data.mostUsed.map((p) => (
        <PartRow key={`${p.file}:${p.name}`} part={p} end={many(p.files, "file")} withFile onPick={() => onPart(p)} />
      ))}
      <div className="flex flex-col items-start gap-2 px-2.5 pt-4">
        <Button disabled={again.phase !== "ready"} onClick={() => void again.run(() => client.request("codemap.again", at))}>Read everything again</Button>
        <ErrorText>{again.error}</ErrorText>
      </div>
    </Scrolls>
  );
}

function Group({ client, at, group, onPart }: { client: WsClient; at: At; group: { name: string; count: number }; onPart: (p: CodePart) => void }) {
  const [isOpen, setOpen] = useState(false);
  const got = useAnswer(client, "codemap.group", isOpen ? { ...at, name: group.name } : null, ABOUT);
  return (
    <>
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm hover:bg-hover">
        <Icon name={isOpen ? "down" : "right"} size={14} />
        <span className="flex-1">{group.name}</span>
        <span className="text-xs text-quiet tabular-nums">{group.count.toLocaleString("en-US")}</span>
      </button>
      {isOpen && (
        <div className="pl-4">
          <ErrorText>{got.error}</ErrorText>
          {got.data?.parts.map((p) => (
            <PartRow key={`${p.file}:${p.name}:${p.line}`} part={p} withFile onPick={() => onPart(p)} />
          ))}
        </div>
      )}
    </>
  );
}

const Sign = ({ className, children }: { className: string; children: string }) => (
  <li className="inline-flex items-center gap-1.5">
    <span aria-hidden className={`size-2.5 rounded-full ${className}`} />
    {children}
  </li>
);

const Pick = ({ onPick, children }: { onPick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onPick} className="block w-full min-w-0 rounded-md px-2.5 py-1.5 text-left hover:bg-hover">
    {children}
  </button>
);

const KINDS: Record<string, string> = { interface: "type", constant: "value", route: "API" };
function PartRow({ part, onPick, end, withFile = false, deep = 0 }: { part: CodePart; onPick: () => void; end?: string; withFile?: boolean; deep?: number }) {
  const said = part.doc.split("\n")[0];
  return (
    <button type="button" onClick={onPick} style={deep > 0 ? { paddingLeft: 10 + Math.min(3, deep) * 14 } : undefined} className="block w-full min-w-0 rounded-md px-2.5 py-1.5 text-left hover:bg-hover">
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{deep > 0 ? part.name.slice(part.name.lastIndexOf(".") + 1) : part.name}</span>
        <span className="shrink-0 text-xs text-quiet">{end ?? KINDS[part.kind] ?? part.kind}</span>
      </span>
      {said && <span className="line-clamp-2 text-xs text-quiet">{said}</span>}
      {withFile && <span className="block truncate text-xs text-quiet">{part.file}</span>}
    </button>
  );
}
const FileRow = ({ path, onPick, end }: { path: string; onPick: () => void; end?: string }) => (
  <Pick onPick={onPick}>
    <span className="flex items-baseline gap-2">
      <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{nameOf(path)}</span>
      {end && <span className="shrink-0 text-xs text-quiet">{end}</span>}
    </span>
    {folderOf(path) && <span className="block truncate text-xs text-quiet">{folderOf(path)}</span>}
  </Pick>
);

const Head = ({ children }: { children: ReactNode }) => <h3 className="px-2.5 pt-3 pb-1 text-sm font-medium">{children}</h3>;

/** Where one is, each step to go back to. */
function Way({ path, title, onFolder }: { path: string; title: string; onFolder: (path: string) => void }) {
  const steps = path === "" ? [] : path.split("/");
  return (
    <nav aria-label="Where you are" className="flex flex-wrap items-center gap-x-1 px-2.5 pb-1 text-sm text-quiet">
      <button type="button" className="rounded-sm py-0.5 hover:text-ink hover:underline" onClick={() => onFolder("")}>
        {title}
      </button>
      {steps.map((s, i) => (
        <span key={i} className="flex items-center gap-1">
          <span aria-hidden>/</span>
          <button type="button" className="rounded-sm py-0.5 [overflow-wrap:anywhere] hover:text-ink hover:underline" onClick={() => onFolder(steps.slice(0, i + 1).join("/"))}>
            {s}
          </button>
        </span>
      ))}
    </nav>
  );
}

function FolderPanel({ title, at, spots, onFolder, onFile }: { title: string; at: string; spots: readonly Spot[]; onFolder: (path: string) => void; onFile: (path: string) => void }) {
  const inside = spots.filter((s) => s.above === at).sort((a, b) => Number(a.files === null) - Number(b.files === null) || a.name.localeCompare(b.name));
  return (
    <>
      <Way path={at} title={title} onFolder={(p) => onFolder(nearest(spots, p))} />
      {inside.map((s) => (
        <Pick key={s.path} onPick={() => (s.files === null ? onFile(s.path) : onFolder(s.path))}>
          <span className="flex items-center gap-2 text-sm">
            <span className="text-quiet">
              <Icon name={s.files === null ? "file" : "folder"} />
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.name}</span>
            {s.files !== null && <span className="shrink-0 text-xs text-quiet">{many(s.files, "file")}</span>}
          </span>
        </Pick>
      ))}
    </>
  );
}
/** "lib" is one with "lib/src" on the map when nothing else is in it. */
const nearest = (spots: readonly Spot[], path: string): string => (path === "" ? "" : (spots.find((s) => s.files !== null && (s.path === path || s.path.startsWith(`${path}/`)))?.path ?? ""));

type OnOpen = ((path: string, line: number | null) => void) | null;
const OpenIt = ({ onOpen, path, line = null }: { onOpen: OnOpen; path: string; line?: number | null }) =>
  onOpen && (
    <button type="button" onClick={() => onOpen(path, line)} className="min-h-7 text-sm text-accent hover:underline">
      Open in the editor
    </button>
  );

function FilePanel({ path, data, error, onFolder, onBack, onPart, onFile, onOpen }: { path: string; data: CodeFileView | null; error: string | null; onFolder: (path: string) => void; onBack: () => void; onPart: (p: CodePart) => void; onFile: (path: string) => void; onOpen: OnOpen }) {
  return (
    <>
      <PanelHead title={nameOf(path)} back="Back to the folder" onBack={onBack}>
        {folderOf(path) && (
          <button type="button" className="text-left text-xs text-quiet [overflow-wrap:anywhere] hover:text-ink hover:underline" onClick={() => onFolder(folderOf(path))}>
            {folderOf(path)}
          </button>
        )}
        <div>
          <OpenIt onOpen={onOpen} path={path} />
        </div>
      </PanelHead>
      <ErrorText>{error}</ErrorText>
      {data && (
        <>
          {data.doc && <p className="px-2.5 pb-1 text-sm whitespace-pre-line text-quiet [overflow-wrap:anywhere]">{data.doc}</p>}
          <Head>What is in it</Head>
          {data.parts.length === 0 && <p className="px-2.5 text-sm text-quiet">Nothing with a name.</p>}
          {data.parts.map((p, i) => (
            <PartRow key={`${p.name}:${p.line}:${i}`} part={p} deep={p.deep} onPick={() => onPart(p)} />
          ))}
          <Files title="Used by" none="No other file uses it." all={data.usedBy} onFile={onFile} />
          <Files title="It uses" none="It uses no other file of this repo." all={data.uses} onFile={onFile} />
        </>
      )}
    </>
  );
}

const SHOWN = 12;
function Files({ title, none, all, onFile }: { title: string; none: string; all: readonly string[]; onFile: (path: string) => void }) {
  const [more, setMore] = useState(false);
  return (
    <>
      <Head>{all.length === 0 ? title : `${title} ${many(all.length, "file")}`}</Head>
      {all.length === 0 && <p className="px-2.5 text-sm text-quiet">{none}</p>}
      {(more ? all : all.slice(0, SHOWN)).map((f) => (
        <FileRow key={f} path={f} onPick={() => onFile(f)} />
      ))}
      {!more && all.length > SHOWN && (
        <Button look="quiet" onClick={() => setMore(true)}>
          Show {all.length - SHOWN} more
        </Button>
      )}
    </>
  );
}

function PanelHead({ title, back, onBack, children }: { title: string; back: string; onBack: () => void; children?: ReactNode }) {
  return (
    <header className="flex items-start gap-1 pb-2">
      <IconButton icon="back" label={back} onClick={onBack} />
      <div className="min-w-0 flex-1 pt-1">
        <h2 className="font-medium [overflow-wrap:anywhere]">{title}</h2>
        {children}
      </div>
    </header>
  );
}

const HOW = { calls: "calls it", shows: "shows it", extends: "builds on it", names: "names it", asks: "asks it" } as const;
function PartPanel({ data, error, name, onBack, onPart, onFile, onOpen }: { data: { part: CodePart; code: string; users: CodeUser[]; uses: CodePart[] } | null; error: string | null; name: string; onBack: () => void; onPart: (p: CodePart) => void; onFile: (path: string) => void; onOpen: OnOpen }) {
  const [more, setMore] = useState(false);
  const sure = data?.users.filter((u) => u.sure) ?? [];
  const maybe = data?.users.filter((u) => !u.sure) ?? [];
  const rows = (all: typeof sure) =>
    all.map((u, i) => (
      <Pick key={`${u.file}:${u.lines[0]}:${i}`} onPick={() => (u.by ? onPart(u.by) : onFile(u.file))}>
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{u.by?.name ?? nameOf(u.file)}</span>
          <span className="shrink-0 text-xs text-quiet">{HOW[u.how]}</span>
        </span>
        <span className="block truncate text-xs text-quiet">
          {u.file}, line {u.lines.slice(0, 4).join(", ")}
        </span>
      </Pick>
    ));
  return (
    <>
      <PanelHead title={name} back="Back to the file" onBack={onBack}>
        {data && (
          <p className="text-xs text-quiet [overflow-wrap:anywhere]">
            {KINDS[data.part.kind] ?? data.part.kind} in {data.part.file}, line {data.part.line}
          </p>
        )}
        {data && <OpenIt onOpen={onOpen} path={data.part.file} line={data.part.line} />}
      </PanelHead>
      <ErrorText>{error}</ErrorText>
      {data && (
        <>
          {data.part.doc && <p className="px-2.5 pb-3 text-sm whitespace-pre-line [overflow-wrap:anywhere]">{data.part.doc}</p>}
          <Exact className="max-h-[280px] overflow-y-auto text-xs">{data.code || data.part.sign}</Exact>
          <Head>{sure.length === 0 ? "Used by" : `Used in ${many(sure.length, "place")}`}</Head>
          {sure.length === 0 && <p className="px-2.5 text-sm text-quiet">Nothing in this repo uses it by name. It may be started from outside.</p>}
          {rows(more ? sure : sure.slice(0, SHOWN))}
          {!more && sure.length > SHOWN && (
            <Button look="quiet" onClick={() => setMore(true)}>
              Show {sure.length - SHOWN} more
            </Button>
          )}
          {maybe.length > 0 && (
            <>
              <Head>Maybe also here</Head>
              <p className="px-2.5 pb-1 text-xs text-quiet">Something with the same name is used. The code alone doesn’t say if it is this one.</p>
              {rows(maybe.slice(0, SHOWN))}
            </>
          )}
          {data.uses.length > 0 && <Head>It uses</Head>}
          {data.uses.map((p) => (
            <PartRow key={`${p.file}:${p.name}:${p.line}`} part={p} withFile onPick={() => onPart(p)} />
          ))}
        </>
      )}
    </>
  );
}

function Hits({ hits, files, waits, error, onPart, onFile }: { hits: readonly CodePart[]; files: readonly string[]; waits: boolean; error: string | null; onPart: (p: CodePart) => void; onFile: (path: string) => void }) {
  return (
    <>
      <ErrorText>{error}</ErrorText>
      {files.map((f) => (
        <FileRow key={f} path={f} end="file" onPick={() => onFile(f)} />
      ))}
      {hits.map((p) => (
        <PartRow key={`${p.file}:${p.name}:${p.line}`} part={p} withFile onPick={() => onPart(p)} />
      ))}
      {!waits && !error && files.length + hits.length === 0 && <p className="px-2.5 text-sm text-quiet">Nothing is called or described like that. Try another word for it.</p>}
    </>
  );
}

const NEWS = { new: "New", changed: "Changed", moved: "Moved", gone: "Deleted" } as const;
function NewsRow({ news, now, onOpen }: { news: CodeNews; now: number; onOpen: (() => void) | null }) {
  const list = (title: string, all: readonly string[]) => all.length > 0 && <span className="block text-xs text-quiet [overflow-wrap:anywhere]">{`${title}: ${all.slice(0, 5).join(", ")}${all.length > 5 ? ` and ${all.length - 5} more` : ""}`}</span>;
  const inside = (
    <>
      <span className="flex items-baseline gap-2">
        <span className={`min-w-0 flex-1 text-sm [overflow-wrap:anywhere] ${news.kind === "gone" ? "line-through" : ""}`}>{nameOf(news.path)}</span>
        <span className="shrink-0 text-xs text-quiet">
          <span className={news.kind === "gone" ? "text-bad" : news.kind === "new" ? "text-good" : ""}>{NEWS[news.kind]}</span> {age(news.at, now)}
        </span>
      </span>
      <span className="block truncate text-xs text-quiet">{news.was ? `from ${news.was}` : folderOf(news.path)}</span>
      {news.kind !== "gone" && news.kind !== "new" && list("Added", news.added)}
      {list("Changed", news.changed)}
      {news.kind !== "gone" && list("Removed", news.gone)}
    </>
  );
  return onOpen ? <Pick onPick={onOpen}>{inside}</Pick> : <div className="px-2.5 py-1.5">{inside}</div>;
}
