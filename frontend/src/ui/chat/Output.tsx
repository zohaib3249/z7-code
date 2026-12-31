import { type ReactNode, use, useEffect, useMemo, useState } from "react";
import type { Item, ToolPayload } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { Highlighted } from "../../logic/highlight.ts";
import { type Block, blocksIn, blocksOf, roomAfter, textIn } from "../../logic/output.ts";
import { OpenPath, pathInText } from "../../logic/paths.ts";
import { inputParts, outputNote, visible } from "../../logic/tools.ts";
import { Bones, Button, ErrorText, Exact } from "../bits.tsx";
import { type Picture, Pictures } from "../Pictures.tsx";
import { Coloured } from "./Coloured.tsx";

const BOX = "max-h-96 overflow-auto rounded-md bg-raised p-3";

/** What a step was asked and what came back, laid out for reading, or exactly as it was. */
export function InAndOut({ item, load, ...rest }: { item: Item<ToolPayload>; /** Asks for a step with its whole answer. */ load: (item: Item) => Promise<Item>; folder: string | null; page: (text: string) => ReactNode }) {
  const [whole, setWhole] = useState<Item<ToolPayload> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const more = item.payload.more === true;
  useEffect(() => {
    if (!more) return;
    let gone = false;
    load(item).then((i) => gone || setWhole(i as Item<ToolPayload>), (err: unknown) => gone || setError(plainError(err)));
    return () => void (gone = true);
  }, [item, more, load]);
  if (!more) return <Whole item={item} {...rest} />;
  if (whole) return <Whole item={whole} {...rest} />;
  return error ? <ErrorText>{error}</ErrorText> : <Bones />;
}

function Whole({ item, folder, page }: { item: Item<ToolPayload>; folder: string | null; /** Shows Markdown. */ page: (text: string) => ReactNode }) {
  const { payload, status } = item;
  const { tool, input, output, pictures } = payload;
  const [asItCame, setAsItCame] = useState(false);
  const blocks = useMemo(() => blocksOf({ tool, input, output, ...(pictures ? { pictures } : {}) }, status === "failed", folder, item.id), [tool, input, output, pictures, status, folder, item.id]);
  const plain = useMemo(() => visible(output ?? ""), [output]);
  const same = blocks.every((b) => b.kind === "plain" && b.text === plain);
  const onlyPictures = blocks.length > 0 && blocks.every((b) => b.kind === "pictures");
  // The names of the tools say it all.
  const given = useMemo(() => inputParts(input), [input]);
  const parts = !asItCame && blocks[0]?.kind === "tools" ? [] : given;
  const [presses, setPresses] = useState(0);
  const some = useMemo(() => blocksIn(blocks, roomAfter(presses)), [blocks, presses]);
  return (
    <>
      {parts.map((p, i) => (
        <div key={i}>
          <p className="mb-1 text-xs text-quiet">{p.label}</p>
          <LongText text={p.text} />
        </div>
      ))}
      {output === null ? (
        <p className="text-quiet">{status === "running" ? "No output yet." : "It ended before there was any output."}</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex items-center justify-between gap-3 text-xs text-quiet">
            <span>{blocks[0]?.kind === "tools" ? "Ready to use now" : "Output"}</span>
            {!same && !onlyPictures && (
              <button type="button" onClick={() => setAsItCame(!asItCame)} className="rounded-sm underline-offset-2 hover:text-ink hover:underline pointer-coarse:py-2">
                {asItCame ? "Show it easy to read" : "Show exactly as it came"}
              </button>
            )}
          </p>
          {output !== "" && (asItCame ? <LongText text={plain} className="max-h-96 overflow-y-auto" /> : <Blocks blocks={some.blocks} page={page} />)}
          {!asItCame && some.cut && <More onClick={() => setPresses(presses + 1)} />}
          {outputNote(payload) && <p className="text-quiet">{outputNote(payload)}</p>}
        </div>
      )}
    </>
  );
}

const More = ({ onClick }: { onClick: () => void }) => (
  <Button look="quiet" className="self-start px-2!" onClick={onClick}>
    Show more
  </Button>
);

/** Only its beginning is drawn until more is wanted. */
function LongText({ text, className = "" }: { text: string; className?: string }) {
  const [presses, setPresses] = useState(0);
  const some = textIn(text, roomAfter(presses));
  return (
    <>
      <Exact className={className}>{some}</Exact>
      {some.length < text.length && <More onClick={() => setPresses(presses + 1)} />}
    </>
  );
}

function Blocks({ blocks, page }: { blocks: readonly Block[]; page: (text: string) => ReactNode }) {
  // Files that were found stand in one box.
  const files = blocks.filter((b) => b.kind === "file");
  return (
    <>
      {blocks.map((b, i) => (b.kind === "file" ? null : <One key={i} block={b} page={page} />))}
      {files.length > 0 && (
        <div className={`${BOX} flex flex-col gap-2`}>
          {files.map((f) => (
            <div key={f.path} className="min-w-0">
              <Place path={f.path} line={f.lines[0]?.n ?? null} text={f.path} />
              {f.lines.length > 0 && <Code path={f.path} lines={f.lines} />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function One({ block: b, page }: { block: Block; page: (text: string) => ReactNode }) {
  switch (b.kind) {
    case "pictures":
      return <Seen pictures={b.pictures} />;
    case "tools":
      return (
        <ul className="flex flex-wrap gap-1.5">
          {b.tools.map((t) => (
            <li key={t.full} title={t.full} className="rounded-md bg-raised px-2 py-1">
              {t.source && <span className="text-quiet">{t.source} · </span>}
              {t.name}
            </li>
          ))}
        </ul>
      );
    case "code":
      return (
        <div className={BOX}>
          <Code path={b.path} lines={b.lines} />
        </div>
      );
    case "lines":
      return (
        <div className={`${BOX} leading-relaxed`}>
          {b.lines.map((l, i) => (
            <p key={i} className={`min-h-[1lh] whitespace-pre-wrap [overflow-wrap:anywhere] ${l.head ? "mt-2 font-medium first:mt-0" : ""}`}>
              {l.path !== null && (
                <>
                  <Place path={l.path} line={l.line} text={`${l.path}:${l.line}`} />{" "}
                </>
              )}
              {l.text}
            </p>
          ))}
        </div>
      );
    case "fields":
      return (
        <dl className={`${BOX} grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1`}>
          {b.rows.map((r, i) => (
            <div key={i} className="contents">
              <dt style={{ paddingLeft: `${Math.min(r.depth, 6) * 0.875}rem` }} className={r.value === null ? "col-span-2 font-medium" : "text-quiet"}>
                {r.label}
              </dt>
              {r.value !== null && <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{r.value}</dd>}
            </div>
          ))}
        </dl>
      );
    case "links":
      return (
        <ul className={`${BOX} flex flex-col gap-1.5`}>
          {b.links.map((l, i) => (
            <li key={i} className="min-w-0">
              <a href={l.url} target="_blank" rel="noreferrer" className="block truncate text-accent hover:underline">
                {l.title}
              </a>
              <span className="block truncate text-xs text-quiet">{l.url}</span>
            </li>
          ))}
        </ul>
      );
    case "page":
      return <div className={BOX}>{page(b.text)}</div>;
    default:
      return b.kind === "plain" ? <Exact className="max-h-96 overflow-y-auto">{b.text}</Exact> : null;
  }
}

/** What the agent looked at. A press shows it large. */
function Seen({ pictures }: { pictures: readonly Picture[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="flex flex-wrap gap-2">
      {pictures.map((p, i) =>
        gone.has(p.src) ? (
          <p key={i} className="text-quiet">{p.name} is no longer on this computer.</p>
        ) : (
          <button key={i} type="button" title={p.name} aria-label={`Show the picture ${p.name}`} onClick={() => setOpen(i)} className="max-w-full">
            <img src={p.src} alt={p.name} loading="lazy" onError={() => setGone((all) => new Set([...all, p.src]))} className="max-h-80 min-h-10 max-w-full rounded-md border border-line object-contain" />
          </button>
        ),
      )}
      {open !== null && <Pictures list={pictures} first={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** A file, which opens in Code when it is one of the chat. */
function Place({ path, line, text }: { path: string; line: number | null; text: string }) {
  const opener = use(OpenPath);
  const at = pathInText(line === null ? path : `${path}:${line}`, opener?.folder ?? null);
  if (!opener?.folder || !at) return <span className="font-mono text-quiet [overflow-wrap:anywhere]">{text}</span>;
  return (
    <button type="button" title={`Open ${at.path} in Code`} onClick={() => opener.open(at.path, at.line)} className="max-w-full rounded-sm text-left font-mono text-accent [overflow-wrap:anywhere] hover:underline">
      {text}
    </button>
  );
}

function Code({ path, lines }: { path: string; lines: readonly { n: number | null; text: string }[] }) {
  const code = useMemo(() => new Highlighted(lines.map((l) => l.text).join("\n"), path), [lines, path]);
  const digits = String(lines.reduce((n, l) => Math.max(n, l.n ?? 0), 0)).length;
  return (
    <div className="font-mono text-sm leading-relaxed">
      {lines.map((l, i) => (
        <div key={i} className="flex gap-3">
          <span style={{ width: `${digits}ch` }} className="shrink-0 text-right text-quiet select-none">
            {l.n}
          </span>
          <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text.length > 5000 ? l.text : <Coloured pieces={code.tokens(i)} />}</span>
        </div>
      ))}
    </div>
  );
}
