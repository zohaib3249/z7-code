import type { CodeMapFolder } from "../../../../shared/codemap.ts";
import type { Settings } from "../../../../shared/protocol.ts";
import { codeMapText } from "../../logic/codeMap.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { CheckRow, Row, Section, useSave } from "./bits.tsx";

/** What agents know about the code before they open a file, and for which repos. */
export function CodeMapSection({ client, settings }: { client: WsClient; settings: Settings }) {
  const saver = useSave(client);
  const got = useAnswer(client, "codemap.list", {}, ["codemap", "repos"]);
  const folders = got.data?.folders ?? [];
  return (
    <>
      <Section title="Code map" alone>
        <CheckRow
          title="Agents use the code map"
          about="They see which functions, classes, components and pages there are, what each is for and who uses it, and open only the files they need. It is made on this computer and nothing is put into your repos."
          on={settings.codeMap}
          saver={saver}
          onChange={(on) => void saver.save({ codeMap: on })}
        />
      </Section>
      <ErrorText>{got.error}</ErrorText>
      {settings.codeMap && got.data && (
        <Section title="Your repos" about="Python, JavaScript, TypeScript, React, Dart, Flutter and Go. Changed and deleted files are noticed each time an agent looks, also in the copies of chats. What git ignores and what was installed is left out.">
          {folders.map((f) => (
            <Repo key={f.path} client={client} folder={f} />
          ))}
          {folders.length === 0 && <Row title="No repos yet" about="Add a repo in the left bar. Its map is made by itself." />}
        </Section>
      )}
    </>
  );
}

function Repo({ client, folder }: { client: WsClient; folder: CodeMapFolder }) {
  const again = useAction({ again: true });
  const busy = again.phase !== "ready" || folder.reading !== null;
  return (
    <Row title={folder.title} about={codeMapText(folder)} below={<ErrorText>{again.error}</ErrorText>}>
      {folder.there && (
        <Button look="quiet" className="-mr-3" aria-label={`Read ${folder.title} again`} disabled={busy} onClick={() => void again.run(() => client.request("codemap.again", { path: folder.path }))}>
          {busy ? "Reading…" : "Read again"}
        </Button>
      )}
    </Row>
  );
}
