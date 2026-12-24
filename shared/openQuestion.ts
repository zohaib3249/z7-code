/**
 * The question that what the user writes in the message box answers. Claude's own comes first. Else a helper's, when it
 * is the only one: the answer would otherwise wait behind the work that waits for it. With more, each has its own card.
 */
export function openQuestion<T extends { type: string; status: string; payload: unknown }>(items: readonly T[]): T | null {
  const open = items.filter((i) => i.type === "user_input_request" && i.status === "pending");
  return open.findLast((i) => (i.payload as { helper: string | null }).helper === null) ?? (open.length === 1 ? open[0]! : null);
}
