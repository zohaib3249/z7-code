import type { ReactNode } from "react";
import type { MapView, MappedRepo, RepoState, SharedThing } from "../../../../shared/protocol.ts";
import { type Bundle, kindText, type Shared, shortName, sizeText } from "../../logic/repoMap.ts";
import { newChatHref } from "../../logic/route.ts";
import { Button, Link, Pill } from "../bits.tsx";
import { goTo } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import type { WsClient } from "../../rpc/socket.ts";
import { repoHref, thingHref } from "./Graph.tsx";
import { KindIcon } from "./kinds.tsx";
import { RepoUpkeep } from "./Upkeep.tsx";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Without what is the same in every environment. */
const tidy = (name: string) => name.replace(/[-_.]?\{[^}]*\}/g, "");
/** Breaks after a dot or a line, not inside a name. */
const Name = ({ children }: { children: string }) =>
  tidy(children).split(/(?<=[._/])/).map((part, i) => (
    <span key={i} className="inline-block max-w-full [overflow-wrap:anywhere]">
      {part}
    </span>
  ));
/** "reddit.comments", and the database it is in. */
const lastTwo = (t: Shared) => (t.kind === "table" ? t.name.split(".").slice(-2).join(".") : t.name);
const database = (t: Shared) => (t.kind === "table" && t.name.split(".").length > 2 ? tidy(t.name.split(".").slice(0, -2).join(".")) : null);
const PANEL = "flex flex-col gap-6 px-4 pt-1 pb-8";

/** "attention-index, scam and 3 more", each a link. */
function RepoNames({ names, suffix, most = 5 }: { names: readonly string[]; suffix: string; most?: number }) {
  const shown = names.length <= most + 1 ? names : names.slice(0, most);
  return (
    <>
      {shown.map((n, i) => (
        <span key={n}>
          {i > 0 && (i === shown.length - 1 && shown.length === names.length ? " and " : ", ")}
          <Link href={repoHref(n) + suffix} className="text-accent underline-offset-2 hover:underline">
            {shortName(n)}
          </Link>
        </span>
      ))}
      {shown.length < names.length && ` and ${names.length - shown.length} more`}
    </>
  );
}

function Fold({ head, children, open = false }: { head: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="group px-3!" open={open}>
      <summary className="-mx-3 flex min-h-9 cursor-pointer list-none items-start gap-2 px-3 py-2.5 hover:bg-hover">
        <Icon name="right" size={13} className="mt-[3px] shrink-0 text-quiet group-open:rotate-90" />
        <div className="min-w-0 flex-1">{head}</div>
      </summary>
      <div className="flex flex-col gap-3 pt-1 pb-3.5 pl-[21px] text-sm">{children}</div>
    </details>
  );
}
const Folds = ({ children }: { children: ReactNode }) => <div className="rows">{children}</div>;

function Use({ use }: { use: SharedThing }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      {use.what && <p className="[overflow-wrap:anywhere]">{use.what}</p>}
      {use.config && (
        <p className="text-quiet">
          Its name is in <code className="font-mono text-xs text-ink [overflow-wrap:anywhere]">{use.config}</code>
        </p>
      )}
      {use.files.length > 0 && (
        <ul aria-label="Files that use it" className="flex flex-col font-mono text-xs leading-relaxed text-quiet">
          {use.files.map((f) => (
            <li key={f} className="[overflow-wrap:anywhere]">
              {f}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const Head = ({ kind, size, title, mono = false, children }: { kind?: string; size?: string; title: string; mono?: boolean; children?: ReactNode }) => (
  <header className="flex flex-col gap-1.5">
    {kind && (
      <p className="flex items-center gap-1.5 text-sm text-quiet">
        <KindIcon kind={kind} /> {size ?? cap(kindText(kind, 1))}
      </p>
    )}
    <h2 className={`font-medium [overflow-wrap:anywhere] ${mono ? "font-mono text-base" : "text-lg"}`}>{title}</h2>
    {children}
  </header>
);

// ---------- one repo ----------

export function RepoPanel({ client, state, broken, repo, all, bundles, suffix }: { client: WsClient; state: RepoState | null; broken: MapView["broken"]; repo: MappedRepo; all: readonly MappedRepo[]; bundles: readonly Bundle[]; suffix: string }) {
  const me = repo.name;
  const useOf = (id: string) => repo.things.find((t) => t.id === id);
  const others = (names: readonly string[]) => names.filter((n) => n !== me);
  const pick = (which: (t: Shared) => boolean, whom: (t: Shared) => readonly string[]) =>
    bundles.flatMap((b) => {
      const things = b.things.filter(which);
      return things.length === 0 ? [] : [{ bundle: b, things, repos: [...new Set(things.flatMap((t) => others(whom(t))))] }];
    }).sort((a, b) => b.repos.length - a.repos.length || b.things.length - a.things.length);
  const sends = pick((t) => t.writers.includes(me) && others(t.readers).length > 0, (t) => t.readers);
  const gets = pick((t) => t.readers.includes(me) && others(t.writers).length > 0, (t) => t.writers);
  // Used here and by others, but nothing goes from one repo to the other.
  const same = pick((t) => (t.writers.includes(me) || t.readers.includes(me)) && !(t.writers.includes(me) && others(t.readers).length > 0) && !(t.readers.includes(me) && others(t.writers).length > 0), (t) => [...t.writers, ...t.readers]);
  const count = (list: typeof sends) => new Set(list.flatMap((s) => s.repos)).size;
  const shared = new Set(bundles.flatMap((b) => b.things.map((t) => t.id)));
  const own = repo.things.filter((t) => !shared.has(t.id));
  const side = (title: string, list: typeof sends, verb: string, whom: (t: Shared) => readonly string[], both = false) =>
    list.length > 0 && (
      <section aria-label={title} className="flex flex-col gap-2">
        <h3 className="flex items-center gap-2 font-medium">{title}</h3>
        <Folds>
          {list.map(({ bundle, things, repos }) => (
            <Fold
              key={bundle.id}
              head={
                <>
                  <p className="flex items-start gap-1.5 font-medium [&>svg]:mt-[3px]">
                    <KindIcon kind={bundle.kind} />
                    <span className="min-w-0">
                      <Name>{bundle.name}</Name>
                    </span>
                    <span className="mt-0.5 ml-auto shrink-0 text-xs font-normal text-quiet">{sizeText({ kind: bundle.kind, things })}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-quiet">
                    {verb} <RepoNames names={repos} suffix={suffix} />
                  </p>
                </>
              }
            >
              {things.map((t) => {
                const use = useOf(t.id) ?? all.flatMap((r) => r.things).find((x) => x.id === t.id);
                return (
                  <div key={t.id} className="flex flex-col gap-1">
                    <Link href={thingHref(t.id) + suffix} title="Show how every repo uses it" className="self-start font-mono text-sm underline decoration-edge underline-offset-2 [overflow-wrap:anywhere] hover:decoration-ink">
                      <Name>{t.name}</Name>
                    </Link>
                    {things.length > 1 && (
                      <p className="text-quiet">
                        {both ? "Also used by" : verb} {others(whom(t)).map(shortName).join(", ")}
                      </p>
                    )}
                    {use && <Use use={use} />}
                  </div>
                );
              })}
            </Fold>
          ))}
        </Folds>
      </section>
    );
  return (
    <div className={PANEL}>
      <Head title={me}>
        <p>{repo.summary}</p>
        <p className="text-sm text-quiet [overflow-wrap:anywhere]">{repo.here === null ? "Not on this computer. It is fetched when a chat needs it." : `On this computer in ${repo.here}`}</p>
        {repo.repoId !== null && (
          <Button look="main" className="mt-1.5 self-start" onClick={() => goTo(newChatHref(repo.repoId!))}>
            Start a chat here
          </Button>
        )}
      </Head>
      {repo.old && <p className="text-sm text-ask">Its file repo.yml can’t be read now, so this is how it was before. {broken.find((b) => b.path.endsWith(`/repos/${me}/repo.yml`))?.why}</p>}
      <RepoUpkeep client={client} repo={repo} state={state} />
      {sends.length + gets.length + same.length === 0 && <p className="text-quiet">It shares nothing with another repo, as far as is written down.</p>}
      {side(`Sends data to ${plural(count(sends), "repo")}`, sends, "Read by", (t) => t.readers)}
      {side(`Gets data from ${plural(count(gets), "repo")}`, gets, "Written by", (t) => t.writers)}
      {side("Uses the same as other repos", same, "Also used by", (t) => [...new Set([...t.writers, ...t.readers])], true)}
      {own.length > 0 && (
        <Folds>
          <Fold
            head={
              <>
                <p className="font-medium">Only used here</p>
                <p className="mt-0.5 text-sm text-quiet">{plural(own.length, "thing")} no other repo uses, as far as is written down</p>
              </>
            }
          >
            {own.map((t) => (
              <div key={t.id} className="flex flex-col gap-1">
                <p className="flex items-start gap-1.5 font-mono text-sm [overflow-wrap:anywhere]">
                  <KindIcon kind={t.kind} /> {tidy(t.name)}
                </p>
                <p className="text-quiet">
                  {cap(kindText(t.kind, 1))}. {t.direction === "in" ? "Read here" : t.direction === "out" ? "Written here" : "Read and written here"}
                </p>
                <Use use={t} />
              </div>
            ))}
          </Fold>
        </Folds>
      )}
      <Names title="Helpers that know this repo" items={repo.agents.map((a) => ({ key: a.name, title: a.title, about: a.description }))} />
      <Names title="Its skills" items={repo.skills.map((s) => ({ key: s.name, title: s.name, about: s.description }))} />
    </div>
  );
}

const Names = ({ title, items }: { title: string; items: { key: string; title: string; about: string }[] }) =>
  items.length > 0 && (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="font-medium">{title}</h3>
      <ul className="rows">
        {items.map((i) => (
          <li key={i.key} className="px-3! py-2.5">
            <p>{i.title}</p>
            <p className="line-clamp-3 text-sm text-quiet">{i.about}</p>
          </li>
        ))}
      </ul>
    </section>
  );

// ---------- things that belong together, or one line to them ----------

export function BundlePanel({ bundle, only, all, suffix }: { bundle: Bundle; /** Only what this repo does with them. */ only: string | null; all: readonly MappedRepo[]; suffix: string }) {
  const things = only === null ? bundle.things : bundle.things.filter((t) => t.writers.includes(only) || t.readers.includes(only));
  const some = (verb: string, side: "writers" | "readers") => {
    const mine = things.filter((t) => t[side].includes(only!));
    return mine.length === 0 ? [] : [things.length === 1 ? verb : `${verb} ${sizeText({ kind: bundle.kind, things: mine })}`];
  };
  return (
    <div className={PANEL}>
      <Head kind={bundle.kind} size={cap(sizeText({ kind: bundle.kind, things }))} title={only === null ? bundle.name : `${shortName(only)} and ${bundle.name}`}>
        {only === null ? (
          <>
            <Users title="Written by" names={bundle.writers} none="None of these repos" suffix={suffix} />
            <Users title="Read by" names={bundle.readers} none="None of these repos" suffix={suffix} />
          </>
        ) : (
          <>
            <p>
              {shortName(only)} {[...some("writes", "writers"), ...some("reads", "readers")].join(" and ")}
              {things.length === 1 ? ` this ${kindText(bundle.kind, 1)}.` : " here."}
            </p>
            <p className="flex flex-wrap gap-x-4 text-sm">
              <Link href={repoHref(only) + suffix} className="text-accent underline underline-offset-2">
                All of {shortName(only)}
              </Link>
              <Link href={thingHref(bundle.id) + suffix} className="text-accent underline underline-offset-2">
                Who else uses it
              </Link>
            </p>
          </>
        )}
      </Head>
      <Folds>
        {things.map((t) => (
          <Fold
            key={t.id}
            open={things.length === 1}
            head={
              <>
                <p className="font-mono text-sm">
                  <Name>{lastTwo(t)}</Name>
                </p>
                <p className="mt-0.5 text-sm text-quiet">
                  {database(t) && `In ${database(t)}. `}
                  {t.writers.length === 0 ? "Written by none of these repos" : `Written by ${t.writers.map(shortName).join(", ")}`}. {t.readers.length === 0 ? "No one here reads it" : `Read by ${t.readers.map(shortName).join(", ")}`}.
                </p>
              </>
            }
          >
            <ThingUses thing={t} only={only} all={all} suffix={suffix} />
          </Fold>
        ))}
      </Folds>
    </div>
  );
}

const Users = ({ title, names, none, suffix }: { title: string; names: readonly string[]; none: string; suffix: string }) => (
  <p className="text-sm">
    <span className="text-quiet">{title} </span>
    {names.length === 0 ? none : <RepoNames names={names} suffix={suffix} most={20} />}
  </p>
);

function ThingUses({ thing, only = null, all, suffix }: { thing: Shared; only?: string | null; all: readonly MappedRepo[]; suffix: string }) {
  const names = [...new Set([...thing.writers, ...thing.readers])].filter((n) => only === null || n === only);
  return (
    <ul className="flex flex-col gap-3">
      {names.map((name) => {
        const use = all.find((r) => r.name === name)?.things.find((t) => t.id === thing.id);
        return (
          <li key={name} className="flex flex-col gap-1">
            <p className="flex flex-wrap items-center gap-2">
              <Link href={repoHref(name) + suffix} className="font-medium underline-offset-2 hover:underline">
                {shortName(name)}
              </Link>
              {thing.writers.includes(name) && <Pill tone="busy">Writes</Pill>}
              {thing.readers.includes(name) && <Pill tone="good">Reads</Pill>}
            </p>
            {use && <Use use={use} />}
          </li>
        );
      })}
    </ul>
  );
}

// ---------- one shared thing ----------

export function ThingPanel({ thing, all, suffix }: { thing: Shared; all: readonly MappedRepo[]; suffix: string }) {
  return (
    <div className={PANEL}>
      <Head kind={thing.kind} title={thing.name} mono>
        <Users title="Written by" names={thing.writers} none="None of these repos" suffix={suffix} />
        <Users title="Read by" names={thing.readers} none="None of these repos" suffix={suffix} />
        <p className="text-sm text-quiet">A change here has to be checked in {plural(new Set([...thing.writers, ...thing.readers]).size, "repo")}.</p>
      </Head>
      <ThingUses thing={thing} all={all} suffix={suffix} />
    </div>
  );
}
