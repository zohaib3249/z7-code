import type { Project, RepoSettingsView } from "../../../shared/protocol.ts";
import { RequestError, type WsClient } from "../rpc/socket.ts";
import { visible } from "../logic/tools.ts";
import { Button, ErrorText } from "./bits.tsx";
import { useAction, useConnection, useRepoSettings } from "./hooks.ts";

/** Asks whether the repo's own Claude settings may be used. Shows nothing when there is nothing to decide. */
export function RepoSettings({ client, project }: { client: WsClient; project: Project | undefined }) {
  const { view, error, refresh, show } = useRepoSettings(client, project);
  if (error) return <ErrorText>This repo's own Claude settings could not be checked. {error}</ErrorText>;
  if (!project || view?.state !== "ask") return null;
  return <Question client={client} project={project} view={view} onAnswer={show} onChanged={refresh} />;
}

function Question({ client, project, view, onAnswer, onChanged }: { client: WsClient; project: Project; view: RepoSettingsView; onAnswer: (view: RepoSettingsView) => void; onChanged: () => void }) {
  const answer = useAction();
  const connected = useConnection(client) === "open";
  const choose = (use: boolean) =>
    answer.run(async () => {
      try {
        onAnswer(await client.request("project.useSettings", { projectId: project.id, use, hash: view.hash }));
      } catch (err) {
        if (err instanceof RequestError && err.code === "conflict") onChanged(); // show the list as it is now, with the message
        throw err;
      }
    });
  const disabled = answer.phase !== "ready" || !connected;
  return (
    <section aria-label="Claude settings of this repo" className="flex flex-col gap-3 rounded-lg border border-ask bg-card p-4">
      <h2 className="text-base font-medium">Use the Claude settings that come with {project.title}?</h2>
      {project.settingsUse === "on" && <p>You said yes before, but these files have changed since.</p>}
      <p>
        This repo has its own settings for Claude. They can run commands on this computer <strong>without asking you first</strong>. Say yes only if you trust the people who write this repo. You can open the files in your editor to check them.
      </p>
      <ul className="list-disc pl-5 font-mono text-sm [overflow-wrap:anywhere]">
        {view.files.map((f) => (
          <li key={f}>{visible(f)}</li>
        ))}
      </ul>
      <p className="text-quiet">Until you choose, agents only read the rules, skills and agents in there, and nothing runs by itself. “Don’t use them” leaves all of it out.</p>
      <ErrorText>{answer.error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button look="main" disabled={disabled} onClick={() => void choose(true)}>
          Use them
        </Button>
        <Button look="quiet" disabled={disabled} onClick={() => void choose(false)}>
          Don't use them
        </Button>
      </div>
    </section>
  );
}
