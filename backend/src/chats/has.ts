import type { Artifacts } from "../artifacts/artifacts.ts";
import type { Checklist } from "../checklist/checklist.ts";
import type { Tickets } from "../jira/tickets.ts";
import type { Memory } from "../memory/memory.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { Agreements } from "../workspace/agreed.ts";
import type { PlanBook } from "../workspace/plans.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { addedTo } from "./attachments.ts";
import { type ChatStore, threadNotFound } from "./store.ts";

/** What there is to show beside a chat, in one question: only whether, so nothing is read that nobody looks at. */
export function registerThreadHas(registry: MethodRegistry, { store, plans, agreed, memory, artifacts, tickets, checklist }: { store: ChatStore; plans: Pick<PlanBook, "newest">; agreed: Pick<Agreements, "get">; memory: Pick<Memory, "count" | "hasFrom">; artifacts: Pick<Artifacts, "list" | "nowWriting">; tickets: Pick<Tickets, "textFor">; checklist: Pick<Checklist, "view"> | undefined }): void {
  registry.register("thread.has", (params) => {
    const threadId = textOf(fields(params).threadId, 200);
    if (!store.getThread(threadId)) throw threadNotFound();
    const { rows, leftOut } = agreed.get(threadId);
    return {
      plan: plans.newest(threadId) !== null,
      decisions: rows.length + leftOut.length > 0 || memory.count({ level: "chat", owner: threadId }) > 0 || memory.hasFrom(threadId),
      checklist: (checklist?.view(threadId).points.length ?? 0) > 0,
      artifacts: artifacts.list({ threadId }).length + artifacts.nowWriting(threadId).length > 0,
      resources: tickets.textFor(threadId) !== "" || addedTo(store, threadId).length > 0,
    };
  });
}
