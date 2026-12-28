import { readNotHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ShellData } from "../rpc/shellStore.ts";
import type { Kept, Spot } from "../rpc/kept.ts";
import { readRoute } from "./route.ts";

/** Null = not a place to come back to. */
export function placeToKeep(path: string, search: string): string | null {
  const { page } = readRoute(path);
  if (page === "home" || page === "setup" || page === "unknown") return null;
  const q = new URLSearchParams(search);
  // Only an artifact in a window of its own, and a message that is gone to once.
  if (q.has("full")) return null;
  q.delete("msg");
  return path + (q.size === 0 ? "" : `?${q}`);
}

/** Whether what an address shows is still there. */
export function isThere(path: string, { projects, threads }: ShellData): boolean {
  const route = readRoute(path);
  if (route.page === "chat") return threads.some((t) => t.id === route.threadId);
  // One that is only on GitHub is not in this list.
  if (route.page === "new") return route.projectId === WITHOUT_REPO || readNotHere(route.projectId) !== null || projects.some((p) => p.id === route.projectId);
  return true;
}

export interface Start {
  /** The address that was put in place of the start page. Null = the page was opened with an address of its own. */
  back: string | null;
  /** Where the reading was. A link opens a chat at its newest message. */
  spot: Spot | null;
}

/** When the page is loaded: which place to show. Only the start address goes back to the last one. */
export function startAt({ pathname, search }: Pick<Location, "pathname" | "search">, isReload: boolean, kept: Pick<Kept, "place" | "spot" | "list">): Start {
  const atStart = pathname === "/" && search === "";
  const last = atStart ? kept.place() : null;
  const list = last === null ? null : kept.list();
  const back = last !== null && !(list && !isThere(last.split("?")[0]!, list.data)) ? last : null;
  return { back, spot: back !== null || (isReload && !atStart) ? kept.spot() : null };
}
