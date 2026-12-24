import { useState, type FormEvent } from "react";
import { plainError } from "../../logic/errors.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";

/** Asks for a path. */
export function FolderDialog({ title, hint, label, value, onClose, onSave, empty = false }: { title: string; hint: string; label: string; value: string; onClose: () => void; onSave: (path: string) => Promise<string[]>; /** May be left empty. */ empty?: boolean }) {
  const [path, setPath] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[] | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const said = await onSave(path.trim());
      if (said.length === 0) return onClose();
      setNotes(said);
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  };
  return (
    <Dialog title={title} onClose={onClose}>
      {notes ? (
        <div className="flex flex-col gap-4 p-4">
          <p role="status">Saved. {notes.join(" ")}</p>
          <Button look="main" className="self-end" onClick={onClose}>
            OK
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3 p-4">
          <p className="text-sm text-quiet">{hint}</p>
          <TextField
            aria-label={label}
            autoFocus
            value={path}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setPath(e.target.value);
              setError(null);
            }}
            className="font-mono text-sm"
          />
          <ErrorText>{error}</ErrorText>
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" look="main" disabled={busy || (path.trim() === "" && !empty)}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
