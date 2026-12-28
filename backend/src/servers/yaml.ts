import type { Thing } from "./clusterRows.ts";

/** Without what Kubernetes only keeps for itself, and never with the values of a secret. `edit` = it goes back again, so nothing that counts is left out. */
export function forReading(t: Thing, edit: boolean): Thing {
  const { managedFields: _, annotations, ...metadata } = t.metadata as Thing["metadata"] & { managedFields?: unknown };
  const LAST = "kubectl.kubernetes.io/last-applied-configuration";
  const { [LAST]: last, ...rest } = annotations ?? {};
  const all = edit && last !== undefined && t.kind !== "Secret" ? { ...rest, [LAST]: last } : rest;
  const out: Thing = { ...t, metadata: { ...metadata, ...(Object.keys(all).length > 0 ? { annotations: all } : {}) } };
  if (edit) delete out.status;
  if (t.kind === "Secret") for (const key of ["data", "stringData"]) if (out[key]) out[key] = Object.fromEntries(Object.keys(out[key]).map((k) => [k, "(hidden)"]));
  return out;
}

const PLAIN = /^(?!(?:true|false|null|yes|no|on|off|y|n)$)[A-Za-z_/][\w./@()+=,-]*(?: [\w./@()+=,-]+)*$/i;
const word = (v: string) => (PLAIN.test(v) ? v : JSON.stringify(v));
/** Reads back as exactly the same. */
export function toYaml(v: unknown, deep = 0): string {
  const pad = "  ".repeat(deep);
  if (typeof v === "string") {
    const isBlock = v.includes("\n") && !/^\s|[^\S\n]\n|\n\n$|[^\S\n]$|[\x00-\x08\x0b-\x1f\x7f\x85\u2028\u2029\ufeff]/.test(v) && v.trim() !== "";
    if (!isBlock) return word(v);
    const ends = v.endsWith("\n");
    return `|${ends ? "" : "-"}\n${(ends ? v.slice(0, -1) : v).split("\n").map((l) => (l === "" ? "" : `${pad}${l}`)).join("\n")}`;
  }
  if (v === null || typeof v !== "object") return String(v);
  const nested = (x: unknown) => typeof x === "object" && x !== null && Object.keys(x).length > 0;
  if (Array.isArray(v)) return v.length === 0 ? "[]" : v.map((x) => `${pad}- ${nested(x) ? toYaml(x, deep + 1).trimStart() : toYaml(x, deep + 1)}`).join("\n");
  const all = Object.entries(v).filter(([, x]) => x !== undefined);
  return all.length === 0 ? "{}" : all.map(([k, x]) => `${pad}${word(k)}:${nested(x) ? `\n${toYaml(x, Array.isArray(x) ? deep : deep + 1)}` : ` ${toYaml(x, deep + 1)}`}`).join("\n");
}
