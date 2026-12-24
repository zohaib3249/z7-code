import type { ClientMsg, MethodName } from "../../../shared/protocol.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
const isSeq = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Hand-written guard for one client frame. Anything that does not match exactly → null. */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  if (typeof raw !== "string") return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.t) {
    case "ping":
      return typeof v.at === "number" && Number.isFinite(v.at) ? { t: "ping", at: v.at } : null;
    case "unsub":
      return isId(v.id) ? { t: "unsub", id: v.id } : null;
    case "req":
      if (!isId(v.id) || typeof v.method !== "string" || v.method.length === 0) return null;
      // The method name is checked against the registry by the caller, so an unknown one gets a reply.
      return { t: "req", id: v.id, method: v.method as MethodName, params: v.params };
    case "sub": {
      if (!isId(v.id)) return null;
      if (v.afterSeq !== undefined && !isSeq(v.afterSeq)) return null;
      const after = v.afterSeq === undefined ? {} : { afterSeq: v.afterSeq };
      if (v.topic === "thread") return isId(v.threadId) ? { t: "sub", id: v.id, topic: "thread", threadId: v.threadId, ...after } : null;
      if (v.topic === "shell") return { t: "sub", id: v.id, topic: "shell", ...after };
      return null;
    }
    default:
      return null;
  }
}
