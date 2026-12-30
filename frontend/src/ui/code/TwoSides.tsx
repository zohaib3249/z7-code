import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { editorLook, onEditorLook } from "../../logic/editorLook.ts";
import { IconButton } from "../bits.tsx";
import { LOOK, monaco, pickedLook, placeIn, uriOf } from "./monaco.ts";

/** A file before and after, side by side and only to read: for changes whose files are not in a folder here. */
export default function TwoSides({ path, before, after, all }: { path: string; before: string; after: string; /** Also what did not change. */ all: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneDiffEditor | null>(null);
  const look = useSyncExternalStore(onEditorLook, editorLook);
  useLayoutEffect(() => {
    const host = placeIn(box.current!);
    const made = monaco.editor.createDiffEditor(host, { ...LOOK, readOnly: true, originalEditable: false, renderSideBySide: true, renderSideBySideInlineBreakpoint: 700, renderOverviewRuler: false, ignoreTrimWhitespace: false });
    const [original, modified] = [before, after].map((text) => monaco.editor.createModel(text, undefined, uriOf(`compare-${crypto.randomUUID()}`, path))) as [monaco.editor.ITextModel, monaco.editor.ITextModel];
    made.setModel({ original, modified });
    let isFirst = true;
    made.onDidUpdateDiff(() => {
      const first = made.getLineChanges()?.[0];
      if (isFirst && first) made.revealLineInCenter(Math.max(1, first.modifiedStartLineNumber));
      isFirst = false;
    });
    setEditor(made);
    return () => {
      made.dispose();
      host.remove();
      // A comparison still on its way needs both texts.
      setTimeout(() => (original.dispose(), modified.dispose()), 5000);
    };
  }, [path, before, after]);
  useEffect(() => editor?.updateOptions({ ...pickedLook(look, innerWidth), minimap: { enabled: false }, hideUnchangedRegions: { enabled: !all } }), [editor, look, all]);
  return (
    <div>
      <div className="flex h-8 items-center justify-end gap-1 border-b border-line px-1.5 pointer-coarse:h-11">
        <span className="flex-1 pl-2.5 text-xs text-quiet">Before → after</span>
        <IconButton icon="up" label="Change before" className="size-7!" onClick={() => editor?.goToDiff("previous")} />
        <IconButton icon="arrowDown" label="Next change" className="size-7!" onClick={() => editor?.goToDiff("next")} />
      </div>
      <div className="relative h-[min(70dvh,720px)]">
        <div ref={box} className="absolute inset-0" />
      </div>
    </div>
  );
}
