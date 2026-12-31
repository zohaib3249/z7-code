import { withKeys } from "../../logic/keys.ts";
import { changeAt, changeFrom, type LineChange, undoOf } from "../../logic/lineChange.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LineEnds, WorkFile } from "../../../../shared/protocol.ts";
import type { Play } from "../../../../shared/work.ts";
import { sizeText } from "../../logic/artifacts.ts";
import type { Desk, Doc } from "../../logic/desk.ts";
import { editorLook, onEditorLook } from "../../logic/editorLook.ts";
import type { Problem } from "../../../../shared/language.ts";
import { plainError } from "../../logic/errors.ts";
import { countOf, countText } from "../../logic/language.ts";
import { nameOf } from "../../logic/tree.ts";
import { firstShown, hasText, keepShown, rawHref, viewerOf, type Shown } from "../../logic/viewer.ts";
import { useWho } from "../../logic/who.ts";
import { Button, Menu } from "../bits.tsx";
import { useAnswer, useWidth } from "../hooks.ts";
import { linesText } from "./ChangeThis.tsx";
import { Icon } from "../icons.tsx";
import { Peek } from "./Peek.tsx";
import { tidy, useHelp, type Tidy } from "./language.ts";
import { CHANGE_MARK, PLAY_MARK, useChangeMarks, usePlayMarks, useSymbols } from "./marks.ts";
import { languageName, LOOK, ModelBuffer, monaco, pickedLook, placeIn, uriOf } from "./monaco.ts";
import { PathLine, type PaneTools } from "./Panes.tsx";
import { Palette } from "./QuickOpen.tsx";
import { ViewFile } from "./view/View.tsx";

const READ_ONLY = {
  cut: "This file is very big. Only its beginning is shown, and it can't be changed here.",
  rights: "This file is locked on your computer, so it can't be changed here.",
  archived: "This chat is in the archive. Bring it back to change its files.",
};

function Note({ children, tone = "quiet" }: { children: ReactNode; tone?: "quiet" | "ask" | "bad" }) {
  return (
    <div role={tone === "quiet" ? undefined : "alert"} className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 text-sm ${tone === "ask" ? "text-ask" : tone === "bad" ? "text-bad" : "text-quiet"}`}>
      {children}
    </div>
  );
}

const SMALL = "min-h-[30px]! px-2.5!";
/** A line is gone to once, not again when its file comes back on the screen. */
const went = new WeakSet<object>();
/** Where each file was scrolled to, per side. */
const seen = new Map<string, monaco.editor.ICodeEditorViewState>();

/** Kinds of indenting to pick from; 0 = tabs. */
const INDENTS = [2, 4, 8, 0];
const ENDS: Record<LineEnds, string> = { lf: "LF, as on Mac and Linux", crlf: "CRLF, as on Windows" };
const ITEM = "flex h-full shrink-0 items-center px-1.5 hover:bg-hover hover:text-ink";

/** A file with text, in the editor. `waiting` = the next file is on its way and takes its place in a moment. */
export function TextFile({ desk, threadId, at, doc, view, git, archived, waiting, tools }: { desk: Desk; threadId: string; at: number; doc: Doc; view: Extract<NonNullable<Doc["view"]>, { state: "text" }>; git: WorkFile | undefined; archived: boolean; waiting: boolean; tools: PaneTools }) {
  const who = useWho();
  const { path } = doc;
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const width = useWidth(box);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [mark, setMark] = useState({ line: 1, column: 1, count: 0, from: 0, to: 0 });
  const readOnly = archived ? "archived" : view.readOnly;
  const model = (desk.bufferOf(path) as ModelBuffer | undefined)?.model;
  const { jump } = desk.getState();
  const look = useSyncExternalStore(onEditorLook, editorLook);

  const marked = mark.count > 0 ? { from: mark.from, to: mark.to } : null;
  const forChat = !view.secret && !archived;
  const say = useRef({ ask: () => {}, change: () => {}, peek: (_line: number) => {}, next: () => {}, tidy: (_what: Tidy) => {}, play: () => {}, playAt: (_line: number) => {} });
  say.current = { ask: () => tools.ask(path, marked), change: () => tools.change(path, marked), peek: (line) => peekAt(line), next: () => goChange(1), tidy: (what) => void tidyUp(what), play: () => plays[0] && void playIt(plays[0]), playAt: (line) => { const p = playIn(line); if (p) void playIt(p); } };
  const mayAsk = useRef<monaco.editor.IContextKey<boolean> | null>(null);
  const canPlay = useRef<monaco.editor.IContextKey<boolean> | null>(null);
  const offered = useAnswer(tools.client, "code.plays", tools.play === null || view.secret || archived ? null : { threadId, path }, ["files"]).data?.plays;
  const plays = useSame(offered ?? NO_PLAYS);
  const playIn = usePlayMarks(editor, model, plays);
  const [starting, setStarting] = useState(false);
  useEffect(() => canPlay.current?.set(plays.length > 0), [editor, plays]);
  /** What is in the editor is what runs, so it is saved first. */
  async function playIt({ id }: Play) {
    if (tools.play === null || starting) return;
    setStarting(true);
    try {
      if (desk.getState().docs.get(path)?.unsaved) await desk.save(path);
      const now = desk.getState().docs.get(path);
      if (now?.unsaved) return tools.say("It did not run, because the file could not be saved. Save it, then press play again.", true);
      await tools.play(path, id);
    } catch (err) {
      tools.say(plainError(err), true);
    } finally {
      setStarting(false);
    }
  }

  useLayoutEffect(() => {
    if (!box) return;
    const place = placeIn(box);
    const made = monaco.editor.create(place, { ...LOOK, ...pickedLook(editorLook(), box.clientWidth), model: null });
    setEditor(made);
    tools.editors.set(at, made);
    const onMark = () => {
      const s = made.getSelection();
      const m = made.getModel();
      if (!s || !m) return;
      const empty = s.isEmpty();
      // A mark that ends at the start of a line does not hold that line.
      const to = !empty && s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber;
      setMark({ line: s.positionLineNumber, column: s.positionColumn, count: empty ? 0 : m.getValueLengthInRange(s), from: s.startLineNumber, to });
    };
    made.onDidChangeCursorSelection(onMark);
    made.onDidChangeModel(onMark);
    made.onMouseDown((e) => e.target.element?.classList.contains(CHANGE_MARK) && e.target.position && say.current.peek(e.target.position.lineNumber));
    made.onMouseDown((e) => e.event.leftButton && e.target.element?.classList.contains(PLAY_MARK) && e.target.position && say.current.playAt(e.target.position.lineNumber));
    canPlay.current = made.createContextKey("z7CanPlay", false);
    made.addAction({ id: "z7.run", label: "Run this file or its tests", precondition: "z7CanPlay", contextMenuGroupId: "0_claude", contextMenuOrder: 0, keybindings: [monaco.KeyMod.WinCtrl | monaco.KeyCode.F5, monaco.KeyMod.CtrlCmd | monaco.KeyCode.F5], run: () => say.current.play() });
    made.addAction({ id: "z7.nextChange", label: "Show the next change", keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.F3], run: () => say.current.next() });
    for (const [what, label, key] of [["format", "Tidy up the format of this file", monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF], ["imports", "Sort the imports and take out the unused ones", monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyO], ["missing", "Add the imports that are missing", null], ["all", "Fix what the code rules can fix", null]] as const)
      made.addAction({ id: `z7.${what}`, label, precondition: "!editorReadonly", contextMenuGroupId: "1_modification", ...(key === null ? {} : { keybindings: [key] }), run: () => say.current.tidy(what) });
    mayAsk.current = made.createContextKey("z7ForChat", false);
    for (const [id, label] of [["ask", "Ask in chat"], ["change", "Change this…"]] as const)
      made.addAction({ id: `z7.${id}`, label, precondition: "z7ForChat", contextMenuGroupId: "0_claude", contextMenuOrder: id === "ask" ? 1 : 2, run: () => say.current[id]() });
    return () => {
      if (tools.editors.get(at) === made) tools.editors.delete(at);
      setEditor(null);
      // After the place in the file was noted down, just below.
      queueMicrotask(() => (made.dispose(), place.remove()));
    };
  }, [box]);

  // The file before stays until the next one is there, so switching never shows an empty page.
  useLayoutEffect(() => {
    if (!editor || !model) return;
    const key = `${at}:${model.uri.toString()}`;
    editor.setModel(model);
    // Shown a second time beside itself: at the same place.
    const beside = tools.editors.get(1 - at);
    const old = seen.get(key) ?? (beside?.getModel() === model ? beside.saveViewState() : null);
    if (old) editor.restoreViewState(old);
    return () => {
      const now = editor.getModel() === model && editor.saveViewState();
      if (now) seen.set(key, now);
    };
  }, [editor, model, at]);
  useLayoutEffect(() => editor?.updateOptions(pickedLook(look, width)), [editor, look, width]);
  useLayoutEffect(() => editor?.updateOptions({ readOnly: waiting || readOnly !== null || doc.theirs !== null, readOnlyMessage: { value: waiting ? "The next file is opening." : readOnly ? READ_ONLY[readOnly] : "Pick one of the two texts first." } }), [editor, readOnly, doc.theirs, waiting]);

  useEffect(() => mayAsk.current?.set(forChat), [editor, forChat]);

  const mine = desk.getState().focus === at;
  const kind = viewerOf(path);
  const viewer = kind !== null && hasText(kind) ? kind : null;
  const [asked, setAsked] = useState<{ path: string; shown: Shown } | null>(null);
  const [jumped, setJumped] = useState<object | null>(null);
  // A line can only be gone to in the text.
  if (mine && jump?.path === path && jump !== jumped && !went.has(jump)) {
    setJumped(jump);
    if (viewer) setAsked({ path, shown: "text" });
  }
  const viewing = viewer !== null && !doc.theirs && (asked?.path === path ? asked.shown : firstShown(viewer)) === "view";
  const text = useText(viewing && view.readOnly !== "cut" ? model : undefined);
  const show = (shown: Shown) => {
    keepShown(viewer!, shown);
    setAsked({ path, shown });
    if (shown === "text") requestAnimationFrame(() => editor?.focus());
  };
  useEffect(() => {
    if (!editor || !mine || jump?.path !== path || !model || went.has(jump)) return;
    went.add(jump);
    const line = Math.min(jump.line, model.getLineCount());
    const start = { lineNumber: line, column: jump.mark?.column ?? 1 };
    if (jump.mark) editor.setSelection(monaco.Range.fromPositions(start, model.getPositionAt(model.getOffsetAt(start) + jump.mark.length)));
    else editor.setPosition(start);
    // The first drawing may still be to come.
    requestAnimationFrame(() => editor.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Immediate));
    // A list that is walked through with the keys keeps them.
    if (!jump.mark) editor.focus();
  }, [editor, jump, path, model, mine]);
  // A file that was just opened takes the keyboard, a list with the keyboard in it keeps it.
  useEffect(() => {
    if (mine && (document.activeElement === document.body || document.activeElement?.closest("[role=tablist], .monaco-editor"))) editor?.focus();
  }, [editor, model, mine]);

  const last = useAnswer(tools.client, "code.textAt", git?.unknown || view.secret || view.readOnly === "cut" ? null : { threadId, path: git?.from ?? path, at: "head" }, ["files"]);
  const before = last.data?.state === "text" ? last.data.text : null;
  const changes = useChangeMarks(editor, model, before);
  /** The line whose change is open. */
  const [peek, setPeek] = useState<{ model: monaco.editor.ITextModel; line: number } | null>(null);
  const old = useMemo(() => (before ?? "").split(/\r\n?|\n/), [before]);
  const open = peek !== null && peek.model === model && !viewing ? changeAt(changes, peek.line) : -1;
  function peekAt(line: number) {
    if (!model) return;
    // A press on the open one closes it.
    setPeek(changeAt(changes, line) === open && open >= 0 ? null : { model, line });
  }
  function goChange(step: 1 | -1) {
    const next = open >= 0 ? (open + step + changes.length) % changes.length : changeFrom(changes, (editor?.getPosition()?.lineNumber ?? 1) - 1, step);
    const change = changes[next];
    if (!change || !model) return;
    setPeek({ model, line: change.from });
    editor?.setPosition({ lineNumber: Math.max(1, change.from), column: 1 });
  }
  const undo = (change: LineChange) => {
    if (!editor || !model) return;
    const { from, to, text } = undoOf(change, old.slice(change.oldFrom - 1, change.oldTo), model.getLinesContent());
    editor.pushUndoStop();
    editor.executeEdits("z7.undo", [{ range: new monaco.Range(...from, ...to), text }]);
    editor.pushUndoStop();
    setPeek(null);
    editor.focus();
  };
  const symbols = useSymbols(editor, model);
  const markers = useProblems(threadId, path);
  const { help, problems: known, failed } = useHelp({ client: tools.client, desk, threadId, path, model, off: view.secret || view.readOnly === "cut", say: tools.say });
  const { found } = tools;
  // What the editor finds by itself counts too, as in a JSON file.
  const problems = useMemo(() => (help?.knows ? known : [...known, ...markers.filter((m) => !m.owner.startsWith("z7.")).map((m): Problem => ({ path, at: [m.startLineNumber, m.startColumn, m.endLineNumber, m.endColumn], level: m.severity === monaco.MarkerSeverity.Error ? "error" : "warning", from: "", rule: null, link: null, text: m.message, fixable: false }))]), [help, known, markers, path]);
  useEffect(() => {
    if (model && !view.secret) found(path, problems);
  }, [found, path, problems, model, view.secret]);
  const wrong = countOf(problems);
  /** The project's own indent, unless the user picked another one for this file. */
  useEffect(() => {
    const own = help?.indent;
    if (own && model) model.updateOptions({ insertSpaces: own.spaces, tabSize: own.size, indentSize: own.size });
  }, [model, help?.indent?.spaces, help?.indent?.size]);
  async function tidyUp(what: Tidy) {
    if (!editor || !model || readOnly || doc.theirs) return;
    try {
      if ((await tidy(model, what)) || what !== "format") return;
      await editor.getAction("editor.action.formatDocument")?.run();
    } catch (err) {
      tools.say(plainError(err), true);
    }
  }
  const act = (id: string) => (editor?.focus(), void editor?.getAction(id)?.run());
  const goTo = (line: number) => (editor?.setPosition({ lineNumber: line, column: 1 }), editor?.revealLineInCenterIfOutsideViewport(line), editor?.focus());
  const indent = useIndent(model);
  const [language, setLanguage] = useState<{ model: monaco.editor.ITextModel; id: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const languageId = language !== null && language.model === model ? language.id : (model?.getLanguageId() ?? "plaintext");
  const roomy = width >= 560;
  return (
    <>
      <PathLine
        path={path}
        reveal={tools.reveal}
        symbols={viewing ? [] : symbols.slice(-2).map((s) => ({ name: s.name, go: () => goTo(s.selectionRange.startLineNumber) }))}
        end={
          <>
            {plays.length > 0 && !viewing && !doc.theirs && (
              <>
                <button type="button" aria-label={plays[0]!.text} title={`${withKeys(plays[0]!.text, "z7.run")}\n${plays[0]!.about}`} disabled={starting} onClick={() => void playIt(plays[0]!)} className={`${ITEM} text-good! disabled:opacity-50`}>
                  <Icon name="play" size={13} />
                </button>
                {plays.length > 1 && <Menu label="Pick what to run" icon="down" className="h-full! w-5! rounded-none! [&_svg]:size-2.5" items={plays.slice(0, 40).map((p) => ({ id: p.id, text: p.text, onPick: () => void playIt(p) }))} />}
              </>
            )}
            {viewer && !doc.theirs && (
              <span role="group" aria-label="How this file is shown" className="mr-1 flex h-full items-center">
                {(["view", "text"] as const).map((s) => (
                  <button key={s} type="button" aria-pressed={viewing === (s === "view")} title={s === "view" ? "Look at it as it is meant to be seen" : "Read and change its text"} onClick={() => show(s)} className={`${ITEM} ${viewing === (s === "view") ? "text-ink underline decoration-accent decoration-2 underline-offset-4" : ""}`}>
                    {s === "view" ? "View" : "Text"}
                  </button>
                ))}
              </span>
            )}
            {changes.length > 0 && !viewing && !doc.theirs && (
              <button type="button" aria-pressed={open >= 0} title="Go through what is different from the last commit (Alt+F3)" onClick={() => goChange(1)} className={`${ITEM} ${open >= 0 ? "text-ink underline decoration-accent decoration-2 underline-offset-4" : ""}`}>
                {changes.length === 1 ? "1 change" : `${changes.length} changes`}
              </button>
            )}
            {changes.length > 0 && !viewing && !doc.theirs && (
              <button type="button" aria-label="Compare the whole file with the last commit" title="Compare the whole file with the last commit" onClick={() => tools.compare(path)} className={ITEM}>
                <Icon name="split" size={13} />
              </button>
            )}
            {forChat && roomy && (
              <>
                <button type="button" title={`Puts ${marked ? linesText(marked) : "this file"} into your message`} onClick={() => say.current.ask()} className={ITEM}>
                  Ask in chat
                </button>
                <button type="button" title={`Tell ${who} what to change in ${marked ? linesText(marked) : "this file"}`} onClick={() => say.current.change()} className={ITEM}>
                  Change this
                </button>
              </>
            )}
            {forChat && !roomy && <Menu label="More for this file" className="h-full! w-8! rounded-none!" items={[{ text: `Ask in chat about ${marked ? linesText(marked) : "this file"}`, onPick: () => say.current.ask() }, { text: `Change ${marked ? linesText(marked) : "this file"}…`, onPick: () => say.current.change() }]} />}
            {!readOnly && !doc.theirs && (doc.unsaved || doc.gone || doc.saving === "now") && (
              <Button look={mine ? "main" : "plain"} className="ml-1 min-h-5.5! px-2! text-xs! pointer-coarse:min-h-7!" disabled={doc.saving === "now"} title={withKeys("Save", "save")} onClick={() => void desk.save(path)}>
                {doc.saving === "now" ? "Saving…" : "Save"}
              </Button>
            )}
          </>
        }
      />
      {doc.gone && (
        <Note tone="ask">
          <span className="flex-1">This file was deleted or moved. The text is still here.</span>
          {!archived && (
            <Button className={SMALL} disabled={doc.saving === "now"} onClick={() => void desk.save(path)}>
              Save it again
            </Button>
          )}
        </Note>
      )}
      {doc.saving === "waiting" && <Note tone="ask">Z7 Code can't be reached. The file is saved as soon as it is back. Your text is kept in this browser.</Note>}
      {doc.error && (
        <Note tone="bad">
          <span className="flex-1 [overflow-wrap:anywhere]">{doc.error}</span>
          {doc.unsaved && (
            <Button className={SMALL} disabled={doc.saving === "now"} onClick={() => void desk.save(path)}>
              Save again
            </Button>
          )}
        </Note>
      )}
      {doc.notKept && <Note tone="ask">This browser has no room to keep unsaved text. Save before you close or reload this page.</Note>}
      {readOnly && <Note>{READ_ONLY[readOnly]}</Note>}
      {view.older && !readOnly && <Note>This file is written in an older way of storing letters. It is saved the same way.</Note>}
      <div className={`relative min-h-0 flex-1 ${doc.theirs ? "hidden" : ""}`}>
        {/* It keeps its size, and unseen it takes no letters. */}
        <div ref={setBox} className={`absolute inset-0 ${viewing ? "invisible" : ""}`} />
        {editor && model && changes[open] && (
          <Peek editor={editor} model={model} path={path} change={changes[open]} old={old} place={{ n: open + 1, of: changes.length }} go={goChange} undo={readOnly || waiting || doc.theirs !== null ? null : () => undo(changes[open]!)} compare={() => tools.compare(path)} close={() => (setPeek(null), editor.focus())} />
        )}
        {viewing && (view.readOnly === "cut" || text !== null) && (
          <div className="absolute inset-0 flex flex-col bg-page">
            <ViewFile key={path} client={tools.client} threadId={threadId} path={path} source={{ name: nameOf(path), href: rawHref(threadId, path, view.version), sizeBytes: view.sizeBytes, ...(text === null ? {} : { text }) }} open={(to) => desk.open(to, { group: at })} />
          </div>
        )}
      </div>
      {doc.theirs && model && <TwoTexts desk={desk} path={path} mine={model} theirs={doc.theirs.text} saving={doc.saving === "now"} />}
      {tools.status &&
        mine &&
        createPortal(
          <>
            {wrong.errors + wrong.warnings > 0 && (
              <button type="button" aria-label={`${countText(wrong)} in this file. Show them.`} title={`${countText(wrong)} in this file. Show them.`} onClick={tools.showProblems} className={`${ITEM} gap-1 tabular-nums`}>
                {wrong.errors > 0 && <><Icon name="failed" size={13} className="text-bad" />{wrong.errors}</>}
                {wrong.warnings > 0 && <><Icon name="warning" size={13} className={`text-ask ${wrong.errors > 0 ? "ml-1" : ""}`} />{wrong.warnings}</>}
              </button>
            )}
            {(failed ?? help?.missing) && !viewing && (
              <button type="button" title={(failed ?? help?.missing)!} onClick={() => tools.say((failed ?? help?.missing)!, true)} className={`${ITEM} gap-1 text-ask!`}>
                <Icon name="alert" size={13} />
                <span className="max-sm:hidden">{failed ? "Code rules not checked" : help?.by.length ? "Only partly checked" : "Not checked"}</span>
              </button>
            )}
            <span className="flex-1" />
            {!viewing && <><button type="button" title={withKeys("Go to a line", "editor.action.gotoLine")} onClick={() => act("editor.action.gotoLine")} className={`${ITEM} tabular-nums`}>
              Ln {mark.line}, Col {mark.column}
              {mark.count > 0 && ` (${mark.count} marked)`}
            </button>
            {model && !readOnly && (
              <Menu
                label="How lines are indented"
                className={`${ITEM} w-auto! rounded-none! max-sm:hidden!`}
                items={[
                  ...INDENTS.map((n) => ({ text: n === 0 ? "Indent with tabs" : `Indent with ${n} spaces`, onPick: () => model.updateOptions(n === 0 ? { insertSpaces: false } : { insertSpaces: true, tabSize: n, indentSize: n }) })),
                  { text: "Turn all indents into spaces", onPick: () => act("editor.action.indentationToSpaces") },
                  { text: "Turn all indents into tabs", onPick: () => act("editor.action.indentationToTabs") },
                ]}
              >
                {indent}
              </Menu>
            )}
            {!readOnly && !doc.gone && view.ends && (
              <Menu
                label="How the lines of this file end"
                className={`${ITEM} w-auto! rounded-none! max-sm:hidden!`}
                items={(Object.keys(ENDS) as LineEnds[]).filter((e) => e !== view.ends).map((e) => ({ text: `Save with ${ENDS[e]}`, onPick: () => void desk.save(path, e) }))}
              >
                {view.ends.toUpperCase()}
              </Menu>
            )}
            {help && help.by.length > 0 && <span title={`Checked with ${help.by.join(" and ")}${help.formatter ? `, tidied up with ${help.formatter}` : ""}`} className="flex h-full shrink-0 items-center px-1.5 max-lg:hidden">{help.by.join(", ")}</span>}
            <button type="button" title="Pick another language for the colours" onClick={() => setPicking(true)} className={ITEM}>
              {languageName(languageId)}
            </button></>}
            <span className="flex h-full items-center px-1.5 max-md:hidden">{sizeText(view.sizeBytes)}</span>
          </>,
          tools.status,
        )}
      {picking && model && <Palette label="Pick a language" hint="Name of a language" rows={languages().map((l) => ({ id: l.id, text: l.name, end: l.id === languageId ? "Now" : undefined }))} pick={(id) => (monaco.editor.setModelLanguage(model, id), setLanguage({ model, id }))} onClose={() => setPicking(false)} />}
    </>
  );
}

const NO_PLAYS: Play[] = [];
/** The one from before while nothing in it is different, so what is drawn from it stays. */
function useSame<T>(now: T): T {
  const [kept, setKept] = useState(now);
  if (kept === now || JSON.stringify(kept) === JSON.stringify(now)) return kept;
  setKept(now);
  return now;
}

/** What is in the editor now, a moment after the last letter. */
function useText(model: monaco.editor.ITextModel | undefined): string | null {
  const [got, setGot] = useState<{ model: monaco.editor.ITextModel; text: string } | null>(null);
  useLayoutEffect(() => {
    if (!model) return setGot(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => !model.isDisposed() && setGot({ model, text: model.getValue() });
    read();
    const off = model.onDidChangeContent(() => (clearTimeout(timer), (timer = setTimeout(read, 250))));
    return () => (off.dispose(), clearTimeout(timer));
  }, [model]);
  return got !== null && got.model === model ? got.text : null;
}

const languages = () => [...new Map(monaco.languages.getLanguages().map((l) => [l.id, { id: l.id, name: languageName(l.id) }])).values()].sort((a, b) => a.name.localeCompare(b.name));

/** The words for how lines are indented now. */
function useIndent(model: monaco.editor.ITextModel | undefined): string {
  return useSyncExternalStore(
    useCallback((fn) => {
      const off = model?.onDidChangeOptions(fn);
      return () => off?.dispose();
    }, [model]),
    () => {
      const o = model && !model.isDisposed() ? model.getOptions() : null;
      return o === null ? "" : o.insertSpaces ? `Spaces: ${o.indentSize}` : "Tabs";
    },
  );
}

/** The file changed while the user wrote in it: what is there now on the left, the user's own on the right, which can still be changed. */
function TwoTexts({ desk, path, mine, theirs, saving }: { desk: Desk; path: string; mine: monaco.editor.ITextModel; theirs: string; saving: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const original = monaco.editor.createModel(theirs, mine.getLanguageId());
    const place = placeIn(box.current!);
    const diff = monaco.editor.createDiffEditor(place, { ...LOOK, readOnly: false, originalEditable: false, renderSideBySide: true, renderSideBySideInlineBreakpoint: 700, renderMarginRevertIcon: true, renderOverviewRuler: false, hideUnchangedRegions: { enabled: true } });
    diff.setModel({ original, modified: mine });
    return () => {
      diff.dispose();
      place.remove();
      setTimeout(() => original.dispose(), 5000);
    };
  }, [mine, theirs]);
  return (
    <>
      <Note tone="ask">
        <span className="min-w-60 flex-1">This file was changed while you were writing in it. Left: how it is now. Right: your text; an arrow between them takes a part from the left.</span>
        <Button className={SMALL} disabled={saving} onClick={() => desk.takeTheirs(path)}>
          Use the left
        </Button>
        <Button look="main" className={SMALL} disabled={saving} onClick={() => void desk.keepMine(path)}>
          Save the right
        </Button>
      </Note>
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="absolute inset-0" />
      </div>
    </>
  );
}

function useProblems(threadId: string, path: string): monaco.editor.IMarker[] {
  const read = useCallback(() => monaco.editor.getModelMarkers({ resource: uriOf(threadId, path) }).filter((m) => m.severity >= monaco.MarkerSeverity.Warning), [threadId, path]);
  const [list, setList] = useState(read);
  useEffect(() => {
    setList(read());
    const off = monaco.editor.onDidChangeMarkers((uris) => uris.some((u) => u.toString() === uriOf(threadId, path).toString()) && setList(read()));
    return () => off.dispose();
  }, [read, threadId, path]);
  return list;
}
