import type { WsClient } from "../../rpc/socket.ts";
import { plainError } from "../errors.ts";

export interface Sent {
  file: File;
  /** Under the folder it goes to: "photos/a.jpg". */
  path: string;
}

/** What was let go over the page, folders with all that is in them. Has to be called while the event is there. */
export async function dropped(data: DataTransfer): Promise<Sent[]> {
  const out: Sent[] = [];
  // A copied picture is no file on the disk and has only its bytes.
  const entries = [...data.items].flatMap((i) => {
    const entry = i.webkitGetAsEntry();
    const file = entry === null && i.kind === "file" ? i.getAsFile() : null;
    if (file) out.push({ path: file.name, file });
    return entry ?? [];
  });
  const walk = async (e: FileSystemEntry, under: string): Promise<void> => {
    const path = `${under}${e.name}`;
    if (e.isFile) out.push({ path, file: await new Promise<File>((yes, no) => (e as FileSystemFileEntry).file(yes, no)) });
    else {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      // It gives them in parts, and none when it is through.
      for (let some: FileSystemEntry[]; (some = await new Promise((yes, no) => reader.readEntries(yes, no))).length > 0; ) for (const inner of some) await walk(inner, `${path}/`);
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}
export const picked = (files: FileList): Sent[] => [...files].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
/** The names that would stand in the folder. */
export const topNames = (all: readonly Sent[]): string[] => [...new Set(all.map((s) => s.path.split("/")[0]!))];

/** One after the other. Ends early when it was stopped; what went wrong stands at the transfer. */
export async function sendAll(client: WsClient, id: string, to: string, all: readonly Sent[], replace: boolean): Promise<void> {
  const names = topNames(all);
  const { transferId } = await client.request("servers.beginUpload", { id, to, name: names.length === 1 ? names[0]! : `${names.length} files and folders`, files: all.length, bytes: all.reduce((n, s) => n + s.file.size, 0), replace });
  let problem: string | null = null;
  for (const { file, path } of all) {
    const r = await fetch(`/api/servers/upload?${new URLSearchParams({ transfer: transferId, path })}`, { method: "PUT", body: file }).catch(() => null);
    if (r?.ok) continue;
    problem = ((await r?.json().catch(() => null)) as { message?: string } | null)?.message ?? "The connection to Z7 Code was lost on the way. Upload it again.";
    break;
  }
  await client.request("servers.endUpload", { transferId, problem }).catch((err: unknown) => void plainError(err));
}
