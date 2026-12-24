import type { Attachment } from "../../../shared/protocol.ts";
import { RequestError } from "../rpc/socket.ts";

const LOST = "The file could not be added: Z7 Code can't be reached. Add it again when the connection is back.";

export async function uploadFile(file: File): Promise<Attachment> {
  let r: Response;
  try {
    r = await fetch("/api/attachments", { method: "POST", headers: { "x-file-name": encodeURIComponent(file.name) }, body: file });
  } catch {
    throw new RequestError({ code: "disconnected", message: LOST });
  }
  const body = (await r.json().catch(() => null)) as Attachment | { message?: string } | null;
  if (r.ok && body && "id" in body) return body;
  throw new RequestError({ code: "bad_request", message: (body && "message" in body && body.message) || LOST });
}
