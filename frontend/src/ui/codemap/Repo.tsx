import { type ReactNode, useMemo, useState } from "react";
import type { CodeFileView, CodeMapView, CodeNews, CodePart } from "../../../../shared/codemap.ts";
import { layout, type Spot } from "../../logic/codeTree.ts";
import { HREF } from "../../logic/route.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, IconButton, Link, TextField } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { type Lit, Picture } from "./Picture.tsx";

/** Files that changed so lately have a ring on the map. */
const FRESH_MS = 60 * 60_000;
const ABOUT = ["codemap"] as const;
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

type Picked = { file: string; part: { name: string; line: number } | null };

/** One repo: its map, what stands in a folder, a file or a function, and what changed. */
export function CodeRepo({ client, path }: { client: WsClient; path: string }) {
  const got = useAnswer(client, "codemap.get", { path }, ABOUT);
  const again = useAction({ again: true });
  const data = got.data;
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-6 px-4 py-5 md:px-8 md:py-8">
        <header className="flex flex-col gap-3">
          <Link href={`${HREF.settings}/code-map`} className="inline-flex min-h-8 w-fit items-center gap-1.5 text-sm text-quiet hover:text-ink">
            <Icon name="back" />
            Code map
          </Link>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_280px]">
              <h1 className="text-xl font-medium [overflow-wrap:anywhere]">{data?.title ?? nameOf(path)}</h1>
              <p className="text-sm text-quiet [overflow-wrap:anywhere]">{path}</p>
            </div>
            <Button disabled={again.phase !== "ready" || !data} onClick={() => void again.run(() => client.request("codemap.again", { path }))}>
              Read again
            </Button>
          </div>
          <ErrorText>{again.error}</ErrorText>
          {data && <Facts data={data} />}
        </header>
        {got.error && (
          <div className="flex flex-wrap items-center gap-3">
            <ErrorText>{got.error}</ErrorText>
            <Button onClick={got.refresh}>Try again</Button>
          </div>
        )}
        {!data && !got.error && <p className="animate-late text-quiet">Reading the code… The first time a big repo takes some seconds.</p>}
        {data && data.files.length === 0 && <p className="text-quiet">There is no code here in the languages the map reads: Python, JavaScript, TypeScript, React, Dart, Flutter and Go.</p>}
        {data && data.files.length > 0 && <Work client={client} data={data} />}
      </div>
    </div>
  );
}

function Facts({ data }: { data: CodeMapView }) {
  const now = useNow();
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
      {(
        [
          ["Files", data.files.length.toLocaleString("en-US")],
          ["Functions, classes and more", data.symbols.toLocaleString("en-US")],
          ["Languages", data.languages.map((l) => `${l.name} ${l.files.toLocaleString("en-US")}`).join(", ")],
          ["Made with", data.madeWith.join(", ")],
          ["Last change", data.at === null ? "" : age(data.at, now)],
        ] as const
      ).map(([title, text]) =>
        text === "" ? null : (
          <div key={title} className="min-w-0">
            <dt className="text-xs text-quiet">{title}</dt>
            <dd className="[overflow-wrap:anywhere]">{text}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function Work({ client, data }: { client: WsClient; data: CodeMapView }) {
  const [at, setAt] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [typed, setTyped] = useState("");
  const [box, setBox] = useState<HTMLElement | null>(null);
  const now = useNow();
  const words = typed.trim();
  // The same files and lines stay the same thing, or every change of a comment would draw the map anew from the start.
  const [filesKey, linksKey] = [JSON.stringify(data.files.map((f) => [f.path, f.parts])), JSON.stringify(data.links)];
  const files = useMemo(() => (JSON.parse(filesKey) as [string, number][]).map(([path, parts]) => ({ path, parts })), [filesKey]);
  const links = useMemo(() => JSON.parse(linksKey) as [number, number][], [linksKey]);
  const spots = useMemo(() => layout(files), [files]);
  const has = (path: string) => spots.some((s) => s.path === path);
  const folder = has(at) ? at : "";
  const open = picked && has(picked.file) ? picked : null;
  const found = useAnswer(client, "codemap.find", words.length < 2 ? null : { path: data.path, words }, ABOUT);
  const file = useAnswer(client, "codemap.file", open ? { path: data.path, file: open.file } : null, ABOUT);
  const part = useAnswer(client, "codemap.part", open?.part ? { path: data.path, file: open.file, ...open.part } : null, ABOUT);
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
  /** From below the map. */
  const jump = (go: () => void) => {
    go();
    box?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  return (
    <>
      <section ref={setBox} aria-label="Map" className="grid scroll-mt-4 overflow-clip rounded-lg border border-line bg-card lg:h-[max(520px,calc(100dvh-280px))] lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="relative h-[min(110vw,60dvh)] min-h-[300px] border-line max-lg:border-b lg:h-auto lg:border-r">
          <Picture files={files} links={links} at={folder} lit={lit} fresh={fresh} found={open ? null : fits} onFolder={openFolder} onFile={pickFile} />
          <ul aria-label="What the colours mean" className="pointer-events-none absolute top-2 left-3 flex flex-wrap gap-x-3.5 text-xs text-quiet">
            {lit ? (
              <>
                <Sign className="bg-accent">uses it</Sign>
                <Sign className="bg-teal">it uses</Sign>
              </>
            ) : (
              <Sign className="border border-quiet">a file, bigger with more in it</Sign>
            )}
            {fresh.size > 0 && <Sign className="border-2 border-ask">changed in the last hour</Sign>}
          </ul>
        </div>
        <div className="flex min-h-0 flex-col max-lg:max-h-[80dvh]">
          <div className="border-b border-line p-3">
            <TextField type="search" aria-label="Search the code by what it does or is called" placeholder="Find a function, class or file" value={typed} onChange={(e) => (setTyped(e.target.value), setPicked(null))} className="w-full" />
          </div>
          <div key={`${open?.file}:${open?.part?.name}:${folder}`} className="min-h-0 flex-1 overflow-y-auto p-3">
            {hits ? (
              <Hits hits={hits} files={[...(fits ?? [])].filter((f) => f.toLowerCase().includes(words.toLowerCase())).slice(0, 12)} waits={found.data === null} error={found.error} onPart={pickPart} onFile={pickFile} />
            ) : open?.part ? (
              <PartPanel data={part.data} error={part.error} name={open.part.name} onBack={() => pickFile(open.file)} onPart={pickPart} onFile={pickFile} />
            ) : open ? (
              <FilePanel path={open.file} data={file.data} error={file.error} onFolder={openFolder} onBack={() => setPicked(null)} onPart={pickPart} onFile={pickFile} />
            ) : (
              <FolderPanel title={data.title} at={folder} spots={spots} onFolder={openFolder} onFile={pickFile} />
            )}
          </div>
        </div>
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card title="Changed lately" about="Noticed by itself while Z7 Code runs">
          {data.news.length === 0 && <p className="px-3 py-3 text-sm text-quiet">Nothing has changed since this repo was read. Save a file and it shows up here.</p>}
          {data.news.map((n, i) => (
            <NewsRow key={`${n.at}:${n.path}:${i}`} news={n} now={now} onOpen={has(n.path) ? () => jump(() => pickFile(n.path)) : null} />
          ))}
        </Card>
        <Card title="Used the most" about="A change here reaches many files">
          {data.mostUsed.length === 0 && <p className="px-3 py-3 text-sm text-quiet">Nothing is used in more than one other file.</p>}
          {data.mostUsed.map((p) => (
            <PartRow key={`${p.file}:${p.name}`} part={p} end={many(p.files, "file")} withFile onPick={() => jump(() => pickPart(p))} />
          ))}
        </Card>
        <Card title="Where it starts" about="First files, pages and addresses">
          {data.starts.map((f) => (
            <FileRow key={f} path={f} onPick={() => jump(() => pickFile(f))} />
          ))}
          {data.routes.map((r, i) => (
            <Pick key={`${r.name}:${i}`} onPick={() => jump(() => (r.line === null ? pickFile(r.file) : pickPart({ file: r.file, name: r.name, line: r.line })))}>
              <span className="font-mono text-sm [overflow-wrap:anywhere]">{r.name}</span>
              <span className="block truncate text-xs text-quiet">{r.answer || r.file}</span>
            </Pick>
          ))}
          {data.starts.length + data.routes.length === 0 && <p className="px-3 py-3 text-sm text-quiet">None were found.</p>}
        </Card>
      </div>
    </>
  );
}

const Sign = ({ className, children }: { className: string; children: string }) => (
  <li className="inline-flex items-center gap-1.5">
    <span aria-hidden className={`size-2.5 rounded-full ${className}`} />
    {children}
  </li>
);

function Card({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <header className="px-1 pb-2">
        <h2 className="font-medium">{title}</h2>
        <p className="text-sm text-quiet">{about}</p>
      </header>
      <div className="max-h-[440px] overflow-y-auto rounded-lg border border-line bg-card p-1">{children}</div>
    </section>
  );
}

const Pick = ({ onPick, children }: { onPick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onPick} className="block w-full min-w-0 rounded-md px-2.5 py-1.5 text-left hover:bg-hover">
    {children}
  </button>
);

const KINDS: Record<string, string> = { interface: "type", constant: "value", route: "address" };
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

function FilePanel({ path, data, error, onFolder, onBack, onPart, onFile }: { path: string; data: CodeFileView | null; error: string | null; onFolder: (path: string) => void; onBack: () => void; onPart: (p: CodePart) => void; onFile: (path: string) => void }) {
  return (
    <>
      <PanelHead title={nameOf(path)} back="Back to the folder" onBack={onBack}>
        {folderOf(path) && (
          <button type="button" className="text-left text-xs text-quiet [overflow-wrap:anywhere] hover:text-ink hover:underline" onClick={() => onFolder(folderOf(path))}>
            {folderOf(path)}
          </button>
        )}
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

const HOW = { calls: "calls it", shows: "shows it", extends: "builds on it", names: "names it" } as const;
function PartPanel({ data, error, name, onBack, onPart, onFile }: { data: { part: CodePart; code: string; users: { file: string; lines: number[]; by: CodePart | null; how: keyof typeof HOW; sure: boolean }[]; uses: CodePart[] } | null; error: string | null; name: string; onBack: () => void; onPart: (p: CodePart) => void; onFile: (path: string) => void }) {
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
            {data.part.kind} in {data.part.file}, line {data.part.line}
          </p>
        )}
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
