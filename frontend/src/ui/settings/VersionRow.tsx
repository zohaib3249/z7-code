import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { age } from "../../logic/sidebar.ts";
import { Row } from "./bits.tsx";

/** Which Z7 Code this is, and where a newer one is. */
export function VersionRow({ client }: { client: WsClient }) {
  const got = useAnswer(client, "version.get", {}, ["version"]);
  const look = useAction({ again: true });
  const now = useNow();
  const v = got.data;
  if (!v || v.now === null) return null;
  const about = v.newer
    ? v.runs === "app"
      ? `Version ${v.newer.version} is out. Download it, quit Z7 Code, and put the new one in its place. Your chats stay.`
      : `Version ${v.newer.version} is out. In the folder of Z7 Code run git pull, then ./run.sh. Your chats stay.`
    : v.checkedAt
      ? `This is the newest one, looked ${age(v.checkedAt, now)}`
      : "Looks for a newer one twice a day";
  return (
    <Row title={`Z7 Code ${v.now}`} about={about} below={<ErrorText>{got.error ?? look.error}</ErrorText>}>
      {v.newer ? (
        <a href={v.newer.url} target="_blank" rel="noopener noreferrer" className="text-sm text-accent underline underline-offset-2">
          {v.runs === "app" ? "Download" : "What is new"}
        </a>
      ) : (
        <Button disabled={look.phase !== "ready"} onClick={() => void look.run(() => client.request("version.look", {}))}>
          {look.phase === "ready" ? "Look now" : "Looking…"}
        </Button>
      )}
    </Row>
  );
}
