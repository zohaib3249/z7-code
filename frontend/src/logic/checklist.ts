import type { ChecklistPoint } from "../../../shared/protocol.ts";
import { chatViewHref, readChatView } from "./route.ts";

/** Whether the one who answers knows what the user did there. */
export const markText = ({ mark }: Pick<ChecklistPoint, "mark">, live: boolean, who = "Claude"): string | null => (mark === "new" ? (live ? `${who} has not seen this yet. It gets it with its next step` : `${who} has not seen this yet`) : mark === "seen" ? `Seen by ${who}` : null);

/** Before which point it stands after a move up or down. Null = at the end. */
export const moveTo = (all: readonly Pick<ChecklistPoint, "id">[], at: number, by: -1 | 1): string | null => all[by === -1 ? at - 1 : at + 2]?.id ?? null;

/** Below this the chat and what is beside it don't both fit, with the left bar. */
const BOTH_FIT = 1160;
export const checklistHref = (threadId: string, width: number): string => chatViewHref(threadId, { ...readChatView(""), tab: "checklist", view: width < BOTH_FIT ? "side" : "both" });
