import { useState } from "react";
import type { SetupFolder } from "../../../shared/work.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "./bits.tsx";
import { FolderPicker } from "./FolderPicker.tsx";
import { useAction, useAnswer } from "./hooks.ts";

const inside = (f: SetupFolder) => (f.has.length === 0 ? "Nothing is set up here" : `Has ${f.has.length < 2 ? f.has.join() : `${f.has.slice(0, -1).join(", ")} and ${f.has.at(-1)}`}`);

/** Where chats of a repo get its `.env`, packages and launch file, when its own folder was never set up. */
export function SetupDialog({ client, projectId, name, onClose }: { client: WsClient; projectId: string; name: string; onClose: () => void }) {
  const { data, error } = useAnswer(client, "project.setupFolders", { projectId }, []);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [browsing, setBrowsing] = useState(false);
  const save = useAction();
  const use = (path: string | null) => client.request("project.setupFrom", { projectId, path });
  if (browsing) return <FolderPicker client={client} title={`Where is ${name} set up?`} hint="Pick a folder with the same repo, where you have run it before." onClose={() => setBrowsing(false)} onPick={async (path) => (await use(path), onClose())} />;
  // Nothing was said yet: the one with the most in it.
  const best = data && data.from === null && (data.found[0]?.has.length ?? 0) > 0 ? data.found[0]!.path : (data?.from ?? null);
  const now = picked === undefined ? best : picked;
  const row = (value: string | null, folder: SetupFolder, note = "") => (
    <label key={folder.path} className="flex items-start gap-2.5 py-2">
      <input type="radio" name="setup" checked={now === value} onChange={() => setPicked(value)} className="mt-1" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-mono text-sm">{folder.path}</span>
        <span className="block text-sm text-quiet">{note}{inside(folder)}</span>
      </span>
    </label>
  );
  return (
    <Dialog title={`Where is ${name} set up?`} onClose={onClose}>
      <form
        className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save.run(async () => (await use(now), onClose()));
        }}
      >
        <p className="text-sm text-quiet">Chats use the .env, the installed packages and the VS Code launch file from there, so you set the project up only once. Agents can use them, but not change them there.</p>
        {data ? (
          <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-card px-3">
            {row(null, data.own, "Only the repo's own folder. ")}
            {data.found.map((f) => row(f.path, f))}
          </div>
        ) : (
          !error && <p role="status" className="text-sm text-quiet">Looking for this repo on your computer…</p>
        )}
        {data?.found.length === 0 && <p className="text-sm text-quiet">No other folder with this repo was found. If you have one, pick it yourself.</p>}
        <ErrorText>{save.error ?? error}</ErrorText>
        <div className="flex flex-wrap justify-end gap-2">
          <Button look="quiet" className="mr-auto" onClick={() => setBrowsing(true)}>Pick another folder</Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={!data || save.phase !== "ready"}>{save.phase === "ready" ? "Use this folder" : "Getting it ready…"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
