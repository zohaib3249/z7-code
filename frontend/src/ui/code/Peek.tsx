import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { DiffLine } from "../../../../shared/protocol.ts";
import { coloured } from "../../logic/diffColours.ts";
import type { LineChange } from "../../logic/lineChange.ts";
import { Button, IconButton } from "../bits.tsx";
import { Coloured } from "../chat/Coloured.tsx";
import { monaco } from "./monaco.ts";

const HEAD = 32;
/** More old lines than this scroll. */
const MOST = 14;

/** What stood here in the last commit, right above the lines as they are now. */
export function Peek({ editor, model, path, change, old, place, go, undo, compare, close }: { editor: monaco.editor.IStandaloneCodeEditor; model: monaco.editor.ITextModel; path: string; change: LineChange; /** The lines of the last commit. */ old: readonly string[]; /** Which of how many. */ place: { n: number; of: number }; go: (step: 1 | -1) => void; /** Null = the file can't be changed here. */ undo: (() => void) | null; compare: () => void; close: () => void }) {
  const [box] = useState(() => {
    const el = document.createElement("div");
    el.className = "z-10 overflow-hidden";
    return el;
  });
  const { kind, from, to } = change;
  const was = useMemo(() => old.slice(change.oldFrom - 1, change.oldTo), [old, change]);
  const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  const font = editor.getOption(monaco.editor.EditorOption.fontInfo);
  const height = HEAD + Math.min(was.length, MOST) * lineHeight + 2;

  useLayoutEffect(() => {
    const widget: monaco.editor.IOverlayWidget = { getId: () => "z7.peek", getDomNode: () => box, getPosition: () => null };
    editor.addOverlayWidget(widget);
    const fit = () => {
      const { contentLeft, width, verticalScrollbarWidth } = editor.getLayoutInfo();
      box.style.width = `${width - verticalScrollbarWidth}px`;
      box.style.setProperty("--text", `${contentLeft}px`);
    };
    fit();
    box.style.position = "absolute";
    box.style.left = "0";
    box.style.height = `${height}px`;
    let zone = "";
    editor.changeViewZones((zones) => {
      zone = zones.addZone({ afterLineNumber: kind === "deleted" ? from : from - 1, heightInPx: height, domNode: document.createElement("div"), onDomNodeTop: (top) => void (box.style.top = `${top}px`) });
    });
    const off = editor.onDidLayoutChange(fit);
    const marks = editor.createDecorationsCollection(kind === "deleted" ? [] : [{ range: new monaco.Range(from, 1, to, 1), options: { isWholeLine: true, className: "peek-new" } }]);
    editor.revealRangeInCenterIfOutsideViewport(new monaco.Range(Math.max(1, from), 1, Math.max(1, to), 1));
    return () => {
      off.dispose();
      marks.clear();
      // The editor may be gone already.
      if (editor.getModel()) editor.changeViewZones((zones) => zones.removeZone(zone));
      editor.removeOverlayWidget(widget);
    };
  }, [editor, box, kind, from, to, height]);
  useEffect(() => {
    const off = editor.onKeyDown((e) => {
      if (e.keyCode !== monaco.KeyCode.Escape) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    });
    return () => off.dispose();
  });

  const pieces = useMemo(() => {
    const line = (kind: "add" | "del") => (text: string): DiffLine => ({ kind, old: null, now: null, text });
    const now = kind === "changed" ? Array.from({ length: to - from + 1 }, (_, i) => model.getLineContent(Math.min(model.getLineCount(), from + i))) : [];
    return coloured([...was.map(line("del")), ...now.map(line("add"))], path);
  }, [was, kind, from, to, model, path]);
  const words = kind === "new" ? "Added since the last commit" : kind === "deleted" ? "Taken out since the last commit" : "Before, in the last commit";
  return createPortal(
    <div role="group" aria-label={`Change ${place.n} of ${place.of}`} className="flex h-full flex-col border-y border-edge bg-raised text-ink shadow-float">
      <div className="flex shrink-0 items-center gap-1 pr-2 text-xs" style={{ height: HEAD, paddingLeft: "var(--text)" }}>
        <span className="min-w-0 flex-1 truncate text-quiet">
          {words} <span className="pl-1 tabular-nums">{place.n} of {place.of}</span>
        </span>
        <IconButton icon="up" label="Change before" className="size-6!" onClick={() => go(-1)} />
        <IconButton icon="arrowDown" label="Next change" className="size-6!" onClick={() => go(1)} />
        <IconButton icon="split" label="Compare the whole file with the last commit" className="size-6!" onClick={compare} />
        {undo && (
          <Button look="quiet" className="min-h-6! px-2! text-xs!" title={kind === "new" ? "Take these lines out again" : "Put back what stood here"} onClick={undo}>
            Undo this change
          </Button>
        )}
        <IconButton icon="close" label="Close (Esc)" className="size-6!" onClick={close} />
      </div>
      {was.length > 0 && (
        <div className="min-h-0 flex-1 overflow-auto bg-removed whitespace-pre [tab-size:4]" style={{ fontFamily: font.fontFamily, fontSize: font.fontSize, lineHeight: `${lineHeight}px`, paddingLeft: "var(--text)" }}>
          {was.map((text, i) => (
            <div key={i}>{text ? <Coloured pieces={pieces[i]!} side="del" /> : " "}</div>
          ))}
        </div>
      )}
    </div>,
    box,
  );
}
