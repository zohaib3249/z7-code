const AGAIN = "then send your message again.";

/** Why a model of a service did not answer, for the user. */
export function apiFailure(said: string, code = 0): string {
  if (code === -32000 || /\b(40[13]|unauthori[sz]ed|authentication|invalid api key)\b/i.test(said)) return `The service did not take your API key, or the key may not use this model. Open Settings, Providers, look at the key there, ${AGAIN}`;
  if (/provider\.quota|\b(402|429)\b|rate.?limit|quota|insufficient (credits|balance)/i.test(said)) return "The service says that a limit is reached or no credit is left. Look at your account there, or pick another model for this chat.";
  if (/support.{0,20}tool|tool.{0,30}not (supported|enabled)|tool.?choice/i.test(said)) return "This model can't use tools, and chats here need them to read files and run commands. Pick another model for this chat.";
  if (/max_(completion_|output_)?tokens/i.test(said)) return "This model gives shorter answers than the app asks for. Pick another model for this chat.";
  if (/context.?(length|window)|too (long|large)|maximum.{0,30}tokens|exceed.{0,40}(token|context)/i.test(said)) return "This chat is too long for this model. Pick one that can take in more, or start a new chat.";
  if (/support.{0,20}image|image.{0,30}not supported|\bvision\b/i.test(said)) return "This model can't look at pictures. Send your message without them, or pick another model for this chat.";
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|provider\.transport|unable to connect|fetch failed/i.test(said)) return `The service of this model can't be reached. If it runs on this computer, start it; else look at your internet connection, ${AGAIN}`;
  if (/"status":404|model.{0,80}not (found|exist)|does not exist|unknown model/i.test(said)) return "The service does not know this model. Look at its name in Settings, Providers, or pick another model for this chat.";
  return "The service of this model could not answer. Send your message again; if it keeps happening, pick another model for this chat.";
}

/** OpenCode tries again without an end, and says nothing in the chat. After some tries it is over. Null = it may go on. */
export function apiGivesUp(meta: unknown): string | null {
  const again = (meta as { "opencode/retry"?: { attempt?: unknown; error?: { type?: unknown; message?: unknown; status?: unknown } } | null } | undefined)?.["opencode/retry"];
  if (!again || typeof again.attempt !== "number") return null;
  const said = `${again.error?.type} ${again.error?.message} ${again.error?.status ?? ""}`;
  return again.attempt >= (/provider\.transport/.test(said) ? 4 : 6) ? apiFailure(said) : null;
}
