import { Fragment, useState, type ReactNode } from "react";
import { type TreeRow, treeRows } from "../../logic/fileTree.ts";
import { FileKind } from "../code/FileKind.tsx";
import { Icon } from "../icons.tsx";

/** How far in each step of the tree stands, in pixels. */
export const STEP = 14;

/** Changed files in their folders, which fold. `row` draws a file. */
export function ChangedTree<F extends { path: string }>({ files, root = "", all = false, row }: { files: readonly F[]; /** The folder all of them lie in, when it is named above. */ root?: string; /** Nothing folds: somebody looks for a name. */ all?: boolean; row: (file: F, depth: number) => ReactNode }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (path: string) => setFolded(folded.has(path) ? new Set([...folded].filter((f) => f !== path)) : new Set([...folded, path]));
  return treeRows(files, (f) => !all && folded.has(f), root).map((r) => (r.kind === "folder" ? <Folder key={`${r.path}/`} row={r} fold={() => fold(r.path)} /> : <Fragment key={r.file.path}>{row(r.file, r.depth)}</Fragment>));
}

const Folder = ({ row, fold }: { row: Extract<TreeRow<unknown>, { kind: "folder" }>; fold: () => void }) => (
  <button type="button" aria-expanded={row.open} onClick={fold} title={row.path} style={{ paddingLeft: 6 + row.depth * STEP }} className="flex h-6 w-full items-center gap-1.5 rounded-sm pr-1.5 text-left text-sm text-quiet hover:bg-hover hover:text-ink pointer-coarse:h-10">
    <Icon name={row.open ? "down" : "right"} size={12} className="shrink-0" />
    <FileKind path={row.path} folder open={row.open} />
    <span className="min-w-0 flex-1 truncate">{row.name}</span>
    {!row.open && <span className="shrink-0 text-xs tabular-nums">{row.files}</span>}
  </button>
);
