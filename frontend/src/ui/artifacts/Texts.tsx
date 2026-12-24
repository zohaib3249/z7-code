import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "../bits.tsx";
import { LOOK, monaco, uriOf } from "../code/monaco.ts";

const languageFor = (name: string) => {
  const model = monaco.editor.createModel("", undefined, uriOf(`artifact-${crypto.randomUUID()}`, name));
  const id = model.getLanguageId();
  model.dispose();
  return id;
};

/** Writing in an artifact by hand. */
export function TextEditor({ name, first, onChange, onSave }: { name: string; first: string; onChange: (text: string) => void; onSave: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const now = useRef({ onChange, onSave });
  now.current = { onChange, onSave };
  useLayoutEffect(() => {
    // No checks of its own: what is right in here is not what is right in a repo.
    const model = monaco.editor.createModel(first, languageFor(name));
    const made = monaco.editor.create(box.current!, { ...LOOK, model, wordWrap: "on", ariaLabel: "Text of the artifact" });
    model.onDidChangeContent(() => now.current.onChange(model.getValue()));
    made.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => now.current.onSave());
    made.focus();
    return () => {
      made.dispose();
      model.dispose();
    };
  }, []);
  return <div ref={box} className="min-h-0 flex-1" />;
}

/** Two texts beside each other. With `onChange` the right one can be written in. */
export function TwoTexts({ name, left, right, words, onChange }: { name: string; left: string; right: string; words: [string, string]; onChange?: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const mine = useRef(right);
  useEffect(() => {
    const language = languageFor(name);
    const [original, modified] = [monaco.editor.createModel(left, language), monaco.editor.createModel(onChange ? mine.current : right, language)];
    const made = monaco.editor.createDiffEditor(box.current!, { ...LOOK, originalEditable: false, readOnly: !onChange, renderMarginRevertIcon: onChange !== undefined, wordWrap: "on", diffWordWrap: "on", renderSideBySideInlineBreakpoint: 700, renderOverviewRuler: false, hideUnchangedRegions: { enabled: true }, ignoreTrimWhitespace: false });
    made.setModel({ original, modified });
    editor.current = made;
    modified.onDidChangeContent(() => {
      mine.current = modified.getValue();
      change.current?.(mine.current);
    });
    let isFirst = true;
    made.onDidUpdateDiff(() => {
      const changes = made.getLineChanges() ?? [];
      setCount(changes.length);
      if (isFirst && changes[0]) made.revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
      isFirst = false;
    });
    return () => {
      editor.current = null;
      made.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [name, left, onChange ? null : right]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 flex-wrap items-center gap-x-2 border-b border-line px-3.5 py-1 text-sm text-quiet">
        <p className="min-w-40 flex-1">
          {words[0]} → {words[1]}
          <span aria-live="polite">{count === null ? "" : count === 0 ? ": both are the same" : `: ${count === 1 ? "1 place" : `${count} places`} changed`}</span>
        </p>
        {(count ?? 0) > 1 && (
          <>
            <IconButton icon="up" label="Change before" className="size-7!" onClick={() => editor.current?.goToDiff("previous")} />
            <IconButton icon="arrowDown" label="Next change" className="size-7!" onClick={() => editor.current?.goToDiff("next")} />
          </>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="absolute inset-0" />
      </div>
    </div>
  );
}
