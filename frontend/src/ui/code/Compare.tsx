import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TextAt } from "../../../../shared/protocol.ts";
import type { Desk } from "../../logic/desk.ts";
import type { DiffOf } from "../../logic/route.ts";
import { nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, IconButton } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { type EditorLook, editorLook, onEditorLook } from "../../logic/editorLook.ts";
import { WholeButton } from "../chat/fold.tsx";
import { FileKind } from "./FileKind.tsx";
import { LOOK, monaco, pickedLook, placeIn, uriOf, type ModelBuffer } from "./monaco.ts";
import { keyName } from "./Panes.tsx";

const WORDS = { now: ["Last commit", "Now"], staged: ["Last commit", "Next commit"], branch: ["When the branch began", "Now"] } as const;
const NOT_TEXT: Record<Exclude<TextAt["state"], "text" | "none">, string> = { binary: "This file has no text to compare.", secret: "This file may hold passwords or keys, so its changes are not shown here. Open the file to see it.", huge: "This file is too big to compare here." };
const SIDE = "z7:side-by-side";
const ONLY = "z7:only-changes";
/** Two texts leave no room for the small view, and lines only wrap when the user wants it. */
const compareLook = (look: EditorLook) => ({ ...pickedLook(look, innerWidth), minimap: { enabled: false } });

/** One file in two versions. Where the right one is the file itself, it can be changed right here. */
export function Compare({ client, threadId, desk, diff, staged, locked, back, decide, close, open, openHistory }: { client: WsClient; threadId: string; desk: Desk; diff: DiffOf; /** Some of it is in the next commit: that is what "now" is compared with. */ staged: boolean; locked: boolean; back: boolean; /** Accepts the file, or takes it back. Null = not here. */ decide: { text: string; title: string; run: () => void; off: boolean } | null; close: () => void; open: (path: string, line: number | null) => void; openHistory: (path: string) => void }) {
  const { of, path, from } = diff;
  const live = of === "now" || of === "branch";
  const before = of === "now" ? "staged" : of === "staged" ? "head" : of === "branch" ? "start" : `${of.commit}^`;
  const old = useAnswer(client, "code.textAt", { threadId, path: from ?? path, at: before }, ["files"]);
  const later = useAnswer(client, "code.textAt", { threadId, path, at: of === "staged" ? "staged" : typeof of === "object" ? of.commit : "head" }, ["files"]);
  const { docs } = useSyncExternalStore(desk.onChange, desk.getState);
  const [beside, setBeside] = useState(() => localStorage.getItem(SIDE) !== "no");
  /** As in other editors the whole file is there; what did not change can be folded away. */
  const [all, setAll] = useState(() => localStorage.getItem(ONLY) !== "yes");
  /** Null = not known yet. */
  const [count, setCount] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  useEffect(() => {
    if (!live) return;
    desk.hold(path);
    return () => desk.hold(null);
  }, [desk, live, path]);

  const doc = live ? docs.get(path) : undefined;
  const mine = live ? (desk.bufferOf(path) as ModelBuffer | undefined)?.model : undefined;
  /** Not there (any more) = nothing on that side. */
  const right = live ? (mine ? "file" : !doc?.view ? null : doc.view.state === "gone" ? "" : "no") : later.data && (later.data.state === "text" ? later.data.text : later.data.state === "none" ? "" : "no");
  const left = old.data && (old.data.state === "text" ? old.data.text : old.data.state === "none" ? "" : null);
  const odd = [old.data, ...(live ? [] : [later.data])].map((t) => t && t.state !== "text" && t.state !== "none" && NOT_TEXT[t.state]).find(Boolean) ?? (right === "no" ? (doc?.view?.state === "secret" ? NOT_TEXT.secret : NOT_TEXT.binary) : null);
  const ready = left !== null && right !== null && !odd;

  useLayoutEffect(() => {
    if (!ready) return;
    const host = placeIn(box.current!);
    const made = monaco.editor.createDiffEditor(host, { ...LOOK, ...compareLook(editorLook()), originalEditable: false, renderSideBySideInlineBreakpoint: 700, renderOverviewRuler: false, hideUnchangedRegions: { enabled: !all }, ignoreTrimWhitespace: false });
    const language = mine?.getLanguageId() ?? monaco.editor.createModel("", undefined, uriOf(`compare-${crypto.randomUUID()}`, path));
    const id = typeof language === "string" ? language : language.getLanguageId();
    if (typeof language !== "string") language.dispose();
    const original = monaco.editor.createModel(left!, id);
    const modified = mine ?? monaco.editor.createModel(right === "file" ? "" : right!, id);
    made.setModel({ original, modified });
    editor.current = made;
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
      // A comparison still on its way needs both texts.
      setTimeout(() => (original.dispose(), mine || modified.dispose()), 5000);
      host.remove();
    };
    // A new text on the left is put in below; it must not throw away the place.
  }, [ready, mine, live ? null : right, path]);
  useEffect(() => {
    const model = editor.current?.getOriginalEditor().getModel();
    if (model && left !== null && model.getValue() !== left) model.setValue(left);
  }, [left]);
  const readOnly = !mine || locked || doc?.theirs != null || (doc?.view?.state === "text" && doc.view.readOnly !== null);
  useEffect(() => editor.current?.updateOptions({ renderSideBySide: beside, readOnly, renderMarginRevertIcon: !readOnly }), [beside, readOnly, ready, mine]);

  useEffect(() => editor.current?.updateOptions({ hideUnchangedRegions: { enabled: !all } }), [all]);

  const look = useSyncExternalStore(onEditorLook, editorLook);
  useEffect(() => editor.current?.updateOptions(compareLook(look)), [look]);

  const words = typeof of === "string" ? (of === "now" && staged ? (["Next commit", "Now"] as const) : WORDS[of]) : (["Before this commit", "After it"] as const);
  const error = old.error ?? (live ? doc?.error : later.error);
  return (
    <section aria-label={`Changes in ${path}`} className="flex min-w-0 flex-1 flex-col">
      <header className="flex min-h-9 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line py-0.5 pr-1.5 pl-3">
        {back && <IconButton icon="back" label="Back to the list" onClick={close} className="-ml-2" />}
        <FileKind path={path} />
        <h2 className="min-w-24 flex-1 truncate text-sm" title={path}>
          {nameOf(path)}
          <span className="pl-2 text-xs text-quiet">
            {words[0]} → {words[1]}
          </span>
        </h2>
        {ready && (count ?? 0) > 0 && (
          <>
            <IconButton icon="up" label="Change before" className="size-7!" onClick={() => editor.current?.goToDiff("previous")} />
            <IconButton icon="arrowDown" label="Next change" className="size-7!" onClick={() => editor.current?.goToDiff("next")} />
          </>
        )}
        <WholeButton on={all} set={(on) => (localStorage.setItem(ONLY, on ? "no" : "yes"), setAll(on))} className="size-7!" />
        <IconButton icon="split" label={beside ? "Show in one column" : "Show side by side"} aria-pressed={beside} className="size-7! max-md:hidden" onClick={() => (localStorage.setItem(SIDE, beside ? "no" : "yes"), setBeside(!beside))} />
        <Button look="quiet" className="min-h-7! px-2! text-xs!" onClick={() => openHistory(path)}>
          History
        </Button>
        {(!live || doc?.view?.state !== "gone") && (
          <Button className="min-h-7! px-2.5! text-xs!" onClick={() => open(path, editor.current?.getModifiedEditor().getPosition()?.lineNumber ?? null)}>
            Open file
          </Button>
        )}
        {live && doc?.unsaved && (
          <Button className="min-h-7! px-2.5! text-xs!" disabled={doc.saving === "now" || doc.theirs !== null} title={`Save (${keyName("⌘S", "Ctrl+S")})`} onClick={() => void desk.save(path)}>
            {doc.saving === "waiting" ? "Saved when connected" : "Save"}
          </Button>
        )}
        {decide && (
          <Button className="min-h-7! px-2.5! text-xs!" disabled={decide.off} title={decide.title} onClick={decide.run}>
            {decide.text}
          </Button>
        )}
        {!back && <IconButton icon="close" label="Close" className="size-7!" onClick={close} />}
      </header>
      {error && (
        <div className="border-b border-line px-3 py-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {doc?.theirs && <p className="border-b border-line px-3 py-2 text-sm text-ask">This file was changed while you were writing in it. Open the file to pick what stays.</p>}
      {ready && count === 0 && <p className="border-b border-line px-3 py-2 text-sm text-quiet">Both are the same.</p>}
      {odd ? <Blank title="Nothing to show side by side"><p className="text-quiet">{odd}</p></Blank> : !ready && !error && <Blank title="Loading…" />}
      <div className={`relative min-h-0 flex-1 ${ready ? "" : "hidden"}`}>
        <div ref={box} className="absolute inset-0" />
      </div>
    </section>
  );
}
