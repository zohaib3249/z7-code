import { useState } from "react";
import type { DbConnection } from "../../../../shared/database.ts";
import type { MethodResult } from "../../../../shared/protocol.ts";
import type { TableTab } from "../../logic/database/tabs.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { useBench } from "./desk.tsx";
import { FilePicker } from "./Files.tsx";

const NONE = "";

/** A CSV into a table: which column of the file goes where. */
export function ImportDialog({ tab, connection, columns, onClose, onDone }: { tab: TableTab; connection: DbConnection; columns: readonly string[]; onClose: () => void; onDone: () => void }) {
  const { desk, ask, say } = useBench();
  const [file, setFile] = useState<{ path: string; look: MethodResult<"db.importLook"> } | null>(null);
  const [to, setTo] = useState<(string | null)[]>([]);
  const [error, setError] = useState<string | null>(null);
  const pick = async (path: string) => {
    try {
      const look = await desk.client.request("db.importLook", { path });
      setFile({ path, look });
      const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
      setTo(look.columns.map((c) => columns.find((k) => plain(k) === plain(c)) ?? null));
    } catch (err) {
      setError(plainError(err));
    }
  };
  if (!file && !error) return <FilePicker client={desk.client} title={`Read a CSV into ${tab.name}`} like="csv" onPick={(p) => void pick(p)} onClose={onClose} />;
  const used = to.filter((t) => t !== null);
  const twice = used.find((t, i) => used.indexOf(t) !== i);
  return (
    <Dialog title={`Read a CSV into ${tab.name}`} onClose={onClose} className="max-h-[90dvh]">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <ErrorText>{error}</ErrorText>
        {file && (
          <>
            <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{file.path}</p>
            <table className="mt-3 w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-quiet">
                  <th className="py-1.5 pr-3 font-normal">In the file</th>
                  <th className="py-1.5 pr-3 font-normal">For example</th>
                  <th className="py-1.5 font-normal">Goes into</th>
                </tr>
              </thead>
              <tbody>
                {file.look.columns.map((c, i) => (
                  <tr key={i} className="border-b border-line">
                    <td className="py-1.5 pr-3 font-mono text-xs">{c}</td>
                    <td className="max-w-40 truncate py-1.5 pr-3 font-mono text-xs text-quiet">{file.look.rows.map((r) => r[i]).find(Boolean)}</td>
                    <td className="py-1.5">
                      <Select aria-label={`Where ${c} goes`} className="min-h-7! w-full" value={to[i] ?? NONE} options={[{ value: NONE, label: "Leave it out" }, ...columns.map((k) => ({ value: k, label: k }))]} onPick={(k) => setTo(to.map((t, n) => (n === i ? k || null : t)))} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-4">
        {twice && <p className="mr-auto text-sm text-ask">{twice} is picked twice</p>}
        <Button onClick={() => (setFile(null), setError(null))}>Another file</Button>
        <Button
          look="main"
          disabled={!file || used.length === 0 || twice !== undefined}
          onClick={() =>
            ask({
              title: `Add these rows to ${tab.name}?`,
              connection,
              database: tab.database,
              send: (yes) => desk.client.request("db.import", { id: tab.connectionId, database: tab.database, schema: tab.schema, table: tab.name, path: file!.path, columns: to, ...yes }),
              onDone: () => (say("The rows were added"), onDone()),
            })
          }
        >
          Go on
        </Button>
      </footer>
    </Dialog>
  );
}
