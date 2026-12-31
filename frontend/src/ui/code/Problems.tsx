import { useMemo, useState } from "react";
import type { Problem, ProjectProblems } from "../../../../shared/language.ts";
import { plainError } from "../../logic/errors.ts";
import { countOf, countText } from "../../logic/language.ts";
import { agoText } from "../../logic/servers/view.ts";
import { folderOf, nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button } from "../bits.tsx";
import { useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { FileKind } from "./FileKind.tsx";

const MOST_SHOWN = 400;
export const LEVEL = { error: { icon: "failed", tone: "text-bad", words: "Error" }, warning: { icon: "warning", tone: "text-ask", words: "Warning" }, hint: { icon: "warning", tone: "text-quiet", words: "Hint" } } as const;

/** Everything that is wrong, file by file: in the open files as they are right now, in the others as the last check found it. */
export function Problems({ client, threadId, files, project, refresh, open, toChat, say }: { client: WsClient; threadId: string; files: ReadonlyMap<string, readonly Problem[]>; project: ProjectProblems | undefined; refresh: () => void; open: (path: string, line: number, mark: { column: number; length: number }) => void; /** Null = the chat takes no messages now. */ toChat: ((words: string) => void) | null; say: (words: string, bad?: boolean) => void }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [only, setOnly] = useState(false);
  const connected = useConnection(client) === "open";
  const total = useMemo(() => countOf([...files.values()].flat()), [files]);
  const running = project?.state === "running";
  const shown = useMemo(() => {
    let left = MOST_SHOWN;
    return [...files].flatMap(([path, list]) => {
      const some = (only ? list.filter((p) => p.level === "error") : list).slice(0, Math.max(0, left));
      left -= some.length;
      return some.length === 0 ? [] : [{ path, list: some }];
    });
  }, [files, only]);
  const count = shown.reduce((n, f) => n + f.list.length, 0);
  const all = (only ? total.errors : total.errors + total.warnings) + (project?.more ?? 0);
  const check = () => void client.request("problems.check", { threadId }).then(refresh, (err: unknown) => say(plainError(err), true));
  const failed = project?.checkers.filter((c) => c.state === "failed") ?? [];
  const none = total.errors + total.warnings === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{none ? "Problems" : countText(total)}</h2>
          {total.errors > 0 && total.warnings > 0 && (
            <button type="button" aria-pressed={only} onClick={() => setOnly(!only)} className={`rounded-md px-1.5 py-0.5 text-xs hover:bg-hover ${only ? "bg-picked text-ink" : "text-quiet"}`}>
              Only errors
            </button>
          )}
        </div>
        <Button className="w-full" disabled={!connected || running} onClick={check}>
          {running ? "Checking the project…" : project?.state === "done" ? "Check the project again" : "Check the whole project"}
        </Button>
        {!running && project?.at && <p className="text-xs text-quiet">{`Checked ${agoText(project.at, Date.now())} ago.${project.old ? " Files changed since then." : ""}`}</p>}
        {toChat && !none && !running && (
          <Button look="quiet" className="w-full" onClick={() => toChat(`Please fix these problems. Check again when you are done.\n${shown.flatMap((f) => f.list.map((p) => `- ${f.path}:${p.at[0]} ${p.text.split("\n")[0]}${p.rule ? ` (${p.rule})` : ""}`)).slice(0, 40).join("\n")}${all > 40 ? `\n- and ${all - 40} more` : ""}`)}>
            Ask the chat to fix {all === 1 ? "it" : "them"}
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {failed.map((c) => (
          <p key={`${c.name} ${c.folder}`} className="flex gap-2 px-3 py-1.5 text-sm text-ask">
            <Icon name="warning" size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {c.name} could not check {c.folder === "" ? "this project" : c.folder}. {c.why}
            </span>
          </p>
        ))}
        {none && !running && (
          <p className="px-3 py-3 text-sm text-quiet">
            {project?.state !== "done" ? "Nothing is wrong in the files that are open. Check the whole project to see the rest." : project.checkers.length === 0 ? "This project has no tools for this. It would use TypeScript, ESLint or Ruff, as soon as the project has them." : "Nothing is wrong. Well done."}
          </p>
        )}
        {shown.map(({ path, list }) => {
          const isOpen = !folded.has(path);
          const { errors } = countOf(list);
          return (
            <section key={path} aria-label={path}>
              <button type="button" aria-expanded={isOpen} title={path} onClick={() => setFolded((old) => (isOpen ? new Set([...old, path]) : new Set([...old].filter((p) => p !== path))))} className="flex h-6 w-full items-center gap-1.5 px-2 text-left text-sm hover:bg-hover pointer-coarse:h-9">
                <Icon name="right" size={12} className={`shrink-0 text-quiet transition-transform duration-100 ${isOpen ? "rotate-90" : ""}`} />
                <FileKind path={path} />
                <span className={`shrink-0 truncate ${errors > 0 ? "text-bad" : "text-ask"}`}>{nameOf(path)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-quiet">{folderOf(path)}</span>
                <span className="shrink-0 rounded-full bg-raised px-1.5 text-xs text-quiet tabular-nums">{list.length}</span>
              </button>
              {isOpen &&
                list.map((p, i) => {
                  const { icon, tone, words } = LEVEL[p.level];
                  return (
                    <button key={i} type="button" title={p.text} onClick={() => open(path, p.at[0], { column: p.at[1], length: p.at[0] === p.at[2] ? p.at[3] - p.at[1] : 0 })} className="flex w-full items-start gap-2 py-1 pr-2 pl-7 text-left text-sm hover:bg-hover pointer-coarse:py-2">
                      <Icon name={icon} size={14} className={`mt-0.5 shrink-0 ${tone}`} />
                      <span className="sr-only">{words}</span>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-3 [overflow-wrap:anywhere]">{p.text.split("\n")[0]}</span>
                        <span className="block truncate text-xs text-quiet">{[p.from, p.rule, `line ${p.at[0]}`].filter(Boolean).join(", ")}</span>
                      </span>
                    </button>
                  );
                })}
            </section>
          );
        })}
        {all > count && <p className="px-3 py-2 text-xs text-quiet">{(all - count).toLocaleString("en")} more are not listed. Fix some of these and check again.</p>}
      </div>
    </div>
  );
}
