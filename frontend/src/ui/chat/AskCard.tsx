import { useId, useRef } from "react";
import type { ApprovalPayload, Item } from "../../../../shared/protocol.ts";
import { inputParts, visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact } from "../bits.tsx";
import { useAction } from "../hooks.ts";

type Choice = "once" | "chat" | "no" | "more" | "stop";
const EDGE = { add: "border-l-2 border-good", remove: "border-l-2 border-bad" };
/** The one thing that says it all; the rest is one click away. */
const MAIN = ["command", "url", "file_path", "notebook_path", "path", "pattern", "query"];

/** Claude waits for a yes or no. */
export function AskCard({ client, item, connected }: { client: WsClient; item: Item<ApprovalPayload>; connected: boolean }) {
  const { tool, input, title: asked, words, why, guardrail, always, limit, helper, decisionId, blockedPath } = item.payload;
  const title = useId();
  const answer = useAction();
  /** The same click again after a lost connection is the same answer. */
  const commands = useRef(new Map<Choice, string>());
  const say = (choice: Choice) =>
    void answer.run(async () => {
      const commandId = commands.current.get(choice) ?? crypto.randomUUID();
      commands.current.set(choice, commandId);
      await client.request("decision.answer", { commandId, id: decisionId ?? "", answer: { choice } });
    });
  const off = answer.phase !== "ready" || !connected || !decisionId;
  const main = MAIN.map((key) => input[key]).find((v): v is string => typeof v === "string" && v !== "");
  const rest = inputParts(input).filter((p) => p.label !== "Explanation" && p.text !== visible(main ?? ""));
  const reason = limit || why ? why : guardrail ? `Your guardrail "${guardrail}" asks before this.` : null;
  return (
    <section role="group" aria-labelledby={title} className="flex flex-col gap-2.5 rounded-lg border border-ask/60 bg-card p-4">
      <h2 id={title} className="text-base font-medium [overflow-wrap:anywhere]">
        {visible(asked ?? words ?? tool)}
      </h2>
      {helper && <p className="text-sm text-quiet">Asked by the helper {helper}</p>}
      {reason && <p className="text-quiet [overflow-wrap:anywhere]">{visible(reason)}</p>}
      {blockedPath && !reason?.includes(blockedPath) && <p className="text-ask [overflow-wrap:anywhere]">It reaches outside this chat's folder, to {visible(blockedPath)}</p>}
      {!limit && main && <p className="max-h-60 overflow-y-auto font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{visible(main)}</p>}
      {!limit && rest.length > 0 && (
        <details open={!main}>
          <summary className="text-sm text-quiet hover:text-ink">Show everything it wants to do</summary>
          <div className="mt-2 flex max-h-96 flex-col gap-3 overflow-y-auto">
            {rest.map((p, i) => (
              <div key={i}>
                <p className="mb-1 text-xs text-quiet">{p.label}</p>
                <Exact className={p.tone ? EDGE[p.tone] : ""}>{p.text}</Exact>
              </div>
            ))}
          </div>
        </details>
      )}
      <ErrorText>{answer.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-1.5">
        {limit ? (
          <>
            <Button look="main" disabled={off} onClick={() => say("more")}>
              Go on
            </Button>
            <Button look="quiet" disabled={off} onClick={() => say("stop")}>
              Stop here
            </Button>
          </>
        ) : (
          <>
            <Button look="main" disabled={off} onClick={() => say("once")}>
              Allow
            </Button>
            {always && (
              <Button disabled={off} title={`From now on, without asking: ${always.replaceAll("`", "")}`} onClick={() => say("chat")}>
                Always in this chat
              </Button>
            )}
            <Button look="quiet" disabled={off} onClick={() => say("no")}>
              No
            </Button>
          </>
        )}
        {!connected && <span className="text-sm text-quiet">You can answer when the connection is back.</span>}
      </div>
      {!limit && always && <p className="text-xs text-quiet">"Always" means {always.replaceAll("`", "")}. You can take it back below the message box.</p>}
    </section>
  );
}
