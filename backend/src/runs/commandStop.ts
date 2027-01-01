import type { ChatStore } from "../chats/store.ts";

/**
 * Stops a command that runs beside the chat. The chat knows it by its own item id, Claude Code by its tool_use_id (the
 * item's nativeId). When the process that ran it is gone, nothing can still run under this chat, so it is ended here.
 */
export async function stopCommand(store: Pick<ChatStore, "getItem" | "upsertItem">, session: { stopBackground?(toolUseId: string): Promise<boolean> } | undefined, threadId: string, itemId: string): Promise<boolean> {
  const item = store.getItem(itemId);
  if (!item || item.threadId !== threadId || item.type !== "command") return false;
  if (item.status !== "running") return true;
  if (session?.stopBackground && (await session.stopBackground(item.nativeId ?? itemId))) return true;
  store.upsertItem({ id: item.id, threadId, runId: item.runId ?? "", type: "command", status: "cancelled", payload: item.payload });
  return true;
}
