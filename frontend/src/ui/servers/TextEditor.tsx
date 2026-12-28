import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RemoteText } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import { bytesText } from "../../logic/database/grid.ts";
import { nameOf } from "../../logic/servers/view.ts";
import { RequestError, type WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { LOOK, monaco, placeIn } from "../code/monaco.ts";
import { Bar, SMALL, type Say } from "./parts.tsx";

/** A text file of a server in the app's editor. It is saved only over what was opened, or when the user says so. */
export function TextEditor({ client, id, path, onClose, onDownload, say }: { client: WsClient; id: string; path: string; onClose: () => void; onDownload: () => void; say: Say }) {
  const [file, setFile] = useState<RemoteText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<"close" | "again" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const sha = useRef("");
  const clean = useRef(0);

  useEffect(() => {
    let gone = false;
    setFile(null);
    setError(null);
    client.request("servers.readFile", { id, path }).then((f) => gone || setFile(f), (err: unknown) => gone || setError(plainError(err)));
    return () => void (gone = true);
  }, [client, id, path, round]);

  const save = async (over = false) => {
    const model = editor.current?.getModel();
    if (!model || saving) return;
    setSaving(true);
    setConflict(null);
    const at = model.getAlternativeVersionId();
    try {
      const r = await client.request("servers.writeFile", { id, path, text: model.getValue(), sha: sha.current, over });
      sha.current = r.sha;
      clean.current = at;
      setChanged(model.getAlternativeVersionId() !== at);
      say(`Saved on the server.`);
    } catch (err) {
      if (err instanceof RequestError && err.code === "conflict" && !over) setConflict(err.message);
      else say(plainError(err), true);
    }
    setSaving(false);
  };
  const saver = useRef(save);
  saver.current = save;

  useLayoutEffect(() => {
    if (file?.kind !== "text") return;
    sha.current = file.sha;
    const host = placeIn(box.current!);
    const model = monaco.editor.createModel(file.text, undefined, monaco.Uri.from({ scheme: "server", authority: crypto.randomUUID(), path }));
    const made = monaco.editor.create(host, { ...LOOK, model, ariaLabel: nameOf(path), wordWrap: innerWidth < 700 ? "on" : "off" });
    clean.current = model.getAlternativeVersionId();
    setChanged(false);
    made.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saver.current());
    const off = model.onDidChangeContent(() => setChanged(model.getAlternativeVersionId() !== clean.current));
    editor.current = made;
    made.focus();
    return () => {
      off.dispose();
      made.dispose();
      model.dispose();
      host.remove();
      editor.current = null;
    };
  }, [file, path]);
  useEffect(() => {
    if (!changed) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [changed]);

  const leave = (how: "close" | "again") => (changed ? setLeaving(how) : how === "close" ? onClose() : setRound((n) => n + 1));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        <Button className={SMALL} onClick={() => leave("close")}>
          Back to the files
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
          {path}
          {changed && <span className="font-sans text-ask"> not saved</span>}
        </span>
        <Button look="quiet" className={SMALL} onClick={() => leave("again")}>
          Read it again
        </Button>
        {file?.kind === "text" && (
          <Button look="main" className={SMALL} disabled={!changed || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
      </Bar>
      {error && <Blank title="This file can’t be opened"><ErrorText>{error}</ErrorText></Blank>}
      {!file && !error && <p className="p-4 text-sm text-quiet">Loading…</p>}
      {file && file.kind !== "text" && (
        <Blank title={file.kind === "large" ? "This file is too long to open here" : "This is not a text file"}>
          <p className="text-quiet">It has {bytesText(file.size)}. Download it to look at it.</p>
          <Button look="main" onClick={onDownload}>Download</Button>
        </Blank>
      )}
      {file?.kind === "text" && <div ref={box} className="relative min-h-0 flex-1" />}
      {conflict && (
        <Dialog title="Not saved yet" onClose={() => setConflict(null)}>
          <div className="flex flex-col gap-4 p-4">
            <p>{conflict}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={() => setConflict(null)}>Go on writing</Button>
              <Button look="bad" onClick={() => void save(true)}>
                Write over it
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {leaving && (
        <Confirm title="Leave without saving?" yes="Leave it" work={async () => {}} then={() => (leaving === "close" ? onClose() : setRound((n) => n + 1))} onClose={() => setLeaving(null)}>
          What you changed in {nameOf(path)} is not on the server yet, and is gone then.
        </Confirm>
      )}
    </div>
  );
}
