import type { DbFound, DbStage } from "../../../../shared/database.ts";
import { type Form, KINDS, newForm, stageOf, withStage, type Written } from "./form.ts";

/** What its name, its address and the name of its file say about the stage. */
const saysStage = (f: DbFound): DbStage | null => {
  const words = [f.database, f.host, ...f.from.map((x) => x.text)].filter((w) => w !== null);
  const all = words.map(stageOf);
  // One "prod" is enough: too careful is only a press more.
  return all.find((s) => s === "prod") ?? all.find((s) => s !== null) ?? null;
};
export const looksLive = (f: DbFound): boolean => saysStage(f) === "prod";

/** The form filled with it. Everything can still be changed, and nothing is connected or kept yet. */
export function formFound(f: DbFound): Form {
  const typed = (value: string | null): Written => ({ from: "typed", value: value ?? "", name: "" });
  const isElsewhere = f.place === "away" || f.place === "tunnel";
  const start = newForm();
  // What is not on this computer may be somebody's real data: the most careful until the user says otherwise.
  const form = withStage(start, looksLive(f) ? "prod" : isElsewhere ? (saysStage(f) ?? "prod") : "local");
  return {
    ...form,
    name: nameOf(f),
    kind: f.kind,
    may: isElsewhere || f.place === "docker" ? "read" : form.may,
    mayPicked: isElsewhere,
    file: f.file ?? "",
    values: { host: typed(f.host), port: typed(f.port === null ? null : String(f.port)), user: typed(f.user), password: typed(null), database: typed(f.database) },
    found: f.password === "found" ? f.id : null,
    encrypt: f.encrypt === "yes" || f.encrypt === "checked" ? f.encrypt : "auto",
  };
}

const fileName = (path: string) => path.split("/").at(-1)!;
export const titleOf = (f: DbFound): string => f.database ?? (f.file !== null ? fileName(f.file) : KINDS[f.kind]);
function nameOf(f: DbFound): string {
  if (f.file !== null) return fileName(f.file).replace(/\.[^.]+$/, "");
  return (f.database ?? f.from.map((x) => /^Docker, (.+)$/.exec(x.text)?.[1]).find(Boolean) ?? `${KINDS[f.kind]} ${f.port ?? ""}`).trim().slice(0, 100);
}
/** "me at 127.0.0.1:5433" */
export function addressOf(f: DbFound): string {
  if (f.file !== null) return f.file;
  const host = f.host?.includes(":") ? `[${f.host}]` : f.host;
  const at = f.host?.startsWith("/") ? `${f.host}, ${f.port}` : `${host ?? ""}${f.port === null ? "" : `:${f.port}`}`;
  return f.user === null ? at : `${f.user} at ${at}`;
}

/** What to know before it is used, the most important first. */
export function saidOf(f: DbFound): { text: string; look: boolean }[] {
  return [
    ...(f.place === "away" ? [{ text: `Not on this computer: ${f.host}`, look: true }] : []),
    ...(looksLive(f) ? [{ text: "Looks like production, so it starts with “Read only”.", look: true }] : []),
    ...f.notes.map((text) => ({ text, look: f.place === "tunnel" })),
    ...(f.running === false ? [{ text: `No ${KINDS[f.kind]} answers there now. Start it before you try it.`, look: false }] : []),
  ];
}
