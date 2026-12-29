import type { CodeMapFolder } from "../../../../shared/codemap.ts";
import type { Settings } from "../../../../shared/protocol.ts";
import { codeMapText } from "../../logic/codeMap.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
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
        <Section title="Your repos" about="Python, JavaScript, TypeScript, React, Dart, Flutter and Go. Changed and deleted files are noticed by themselves, also in the copies of chats. What git ignores and what was installed is left out.">
          {folders.map((f) => (
            <Repo key={f.path} folder={f} />
          ))}
          {folders.length === 0 && <Row title="No repos yet" about="Add a repo in the left bar. Its map is made by itself." />}
        </Section>
      )}
    </>
  );
}

/** The whole row leads to the map of the repo. */
function Repo({ folder }: { folder: CodeMapFolder }) {
  const text = (
    <span className="min-w-0 flex-1">
      <span className="block">{folder.title}</span>
      <span className="block text-sm text-quiet">{codeMapText(folder)}</span>
    </span>
  );
  if (!folder.there) return <div className="border-t border-line py-3">{text}</div>;
  return (
    <Link href={`${HREF.settings}/code-map/${encodeURIComponent(folder.path)}`} className="-mx-4 flex items-center gap-3 border-t border-line px-4 py-3 hover:bg-hover first:rounded-t-lg last:rounded-b-lg">
      {text}
      <span className="flex shrink-0 items-center gap-1 text-sm text-quiet">
        Open the map
        <Icon name="right" />
      </span>
    </Link>
  );
}
