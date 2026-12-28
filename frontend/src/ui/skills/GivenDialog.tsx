import type { Given, GivenItem } from "../../../../shared/protocol.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";

const GROUPS: readonly { kind: GivenItem["kind"]; title: string }[] = [
  { kind: "rule", title: "Rules" },
  { kind: "page", title: "Pages" },
  { kind: "skill", title: "Skills" },
  { kind: "agent", title: "Agents it can call" },
  { kind: "repo", title: "Connected repos" },
];

type Of = { projectId: string; /** Null = the one that is picked first. */ agent: string | null } | { threadId: string };

/** What a chat knows before the first word: rules, pages, skills, agents and connected repos. For a new chat or an open one. */
export function GivenDialog({ client, of, onClose }: { client: WsClient; of: Of; onClose: () => void }) {
  return (
    <Dialog title={"threadId" in of ? "Given at the start" : "What agents know here"} onClose={onClose} className="w-[min(44rem,94vw)]!">
      <div className="overflow-y-auto px-4 pt-3 pb-5">{"threadId" in of ? <><p className="pb-4 text-sm text-quiet">Rules, pages and skills this chat began with. It is not all that the model has in view: turn on “Show the raw context in chats” in <Link href={settingsHref("general")} className="underline underline-offset-2">Settings</Link> to see that.</p><OfChat client={client} threadId={of.threadId} /></> : <OfNew client={client} projectId={of.projectId} agent={of.agent ?? "lead"} />}</div>
    </Dialog>
  );
}

const TOPICS = ["rules", "agents", "settings"] as const;
function OfChat({ client, threadId }: { client: WsClient; threadId: string }) {
  return <Shown {...useAnswer(client, "given.get", { threadId }, [...TOPICS])} />;
}
function OfNew({ client, projectId, agent }: { client: WsClient; projectId: string; agent: string }) {
  return <Shown {...useAnswer(client, "given.preview", { projectId, agent }, [...TOPICS])} />;
}

function Shown({ data, error, refresh }: { data: Given | null; error: string | null; refresh: () => void }) {
  if (error && !data)
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </div>
    );
  if (!data) return <p className="text-quiet">Loading…</p>;
  const groups = GROUPS.map((g) => ({ ...g, items: data.items.filter((i) => i.kind === g.kind) })).filter((g) => g.items.length > 0);
  return (
    <div className="flex flex-col gap-5">
      {data.warning && <p className="rounded-md bg-raised px-3 py-2 text-sm text-ask">{data.warning}</p>}
      {groups.length === 0 && <p className="text-quiet">Nothing yet. Agents start from the code alone. Add rules under Agents and rules.</p>}
      {groups.map(({ kind, title, items }) => (
        <section key={kind}>
          <h3 className="pb-1 text-sm font-medium text-quiet">
            {title} <span className="font-normal">{items.filter((i) => i.warning === null || i.when !== null).length}</span>
          </h3>
          <ul className="flex flex-col">
            {items.map((item, n) => (
              <li key={`${n} ${item.title}`} className="border-b border-line py-2 last:border-0">
                <p className="flex flex-wrap items-baseline gap-x-3 [overflow-wrap:anywhere]">
                  {item.href ? (
                    <Link href={item.href} className="underline-offset-2 hover:underline">
                      {item.title}
                    </Link>
                  ) : (
                    <span>{item.title}</span>
                  )}
                  {item.when && !(item.warning && item.kind === "rule") && <span className="text-sm text-quiet">{item.when}</span>}
                </p>
                {item.about && <p className="line-clamp-2 text-sm text-quiet [overflow-wrap:anywhere]">{item.about}</p>}
                {item.warning && <p className="text-sm text-ask [overflow-wrap:anywhere]">{item.when && item.kind === "skill" ? item.warning : `Not used. ${item.warning}`}</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
