import type { DbStep } from "../../../shared/database.ts";
import type { Why } from "./kube/problems.ts";

const ORDER: DbStep["id"][] = ["cluster", "pod", "values", "helper", "port", "login"];
/** With these the cluster itself did not answer. */
const NO_CLUSTER = new Set<Why>(["missing", "context", "helper", "signin", "unreachable", "slow"]);

/** How far a connection through Kubernetes is, for the user. */
export class Steps {
  list: DbStep[] = [];
  private readonly tell: () => void;
  private over = false;
  constructor(tell: () => void = () => {}) {
    this.tell = tell;
  }

  /** What came before is done. Going back = it goes another way. */
  go(id: DbStep["id"]): void {
    if (this.over) return;
    this.list = [...this.list.filter((s) => ORDER.indexOf(s.id) < ORDER.indexOf(id)).map((s): DbStep => ({ ...s, state: "done" })), { id, state: "now" }];
    this.tell();
  }
  done(): void {
    this.over = true;
    this.list = this.list.map((s) => ({ ...s, state: "done" }));
  }
  fail(why: Why | null): void {
    if (this.over) return;
    if (this.list.at(-1)?.id === "cluster" && why !== null && !NO_CLUSTER.has(why)) this.go("pod");
    // The way was opened, and only the first connection through it showed that nothing is there.
    if (this.list.at(-1)?.id === "login" && why === "port") this.go("port");
    this.over = true;
    this.list = this.list.map((s) => (s.state === "now" ? { ...s, state: "failed" } : s));
  }
  get stopped(): DbStep["id"] | null {
    return this.list.find((s) => s.state === "failed")?.id ?? null;
  }
}

/** Kept for later, so without where it is: numbers and names of computers are left out. */
export const withoutAddresses = (text: string, hosts: readonly (string | null | undefined)[] = []): string =>
  hosts
    .filter((h) => h !== null && h !== undefined && h.length > 2)
    .reduce<string>((t, h) => t.replaceAll(h!, "…"), text)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "…")
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])/gi, "…")
    .replace(/\b[\w-]+(?:\.[\w-]+){2,}\b/g, (m) => (/[a-z]$/i.test(m) ? "…" : m));
