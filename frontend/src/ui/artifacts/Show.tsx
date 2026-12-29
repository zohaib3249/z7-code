import { useEffect, useState, type MouseEvent, type Ref } from "react";
import type { ArtifactRow, ArtifactSpot } from "../../../../shared/protocol.ts";
import { endingOf, type Held, svgAddress, withFiles } from "../../logic/artifacts.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank } from "../bits.tsx";
import { CodeView, type Marked } from "../chat/CodeView.tsx";
import { Component } from "./Component.tsx";
import { ClosedFrame, type FrameHandle, type Wrong } from "./ClosedFrame.tsx";
import { Document, Drawing } from "./Document.tsx";
import { useDrawn } from "./draw.ts";
import { useDark } from "./look.ts";
import { Table } from "./Table.tsx";

export interface Shown {
  client: WsClient;
  artifact: Pick<ArtifactRow, "id" | "kind" | "language" | "title">;
  version: number;
  text: string;
  files: readonly Held[];
  marking: boolean;
  onSpot: (spot: ArtifactSpot) => void;
  onUnmark: () => void;
  onWrong: (wrong: Wrong) => void;
  onShown?: () => void;
  onSay?: ((text: string) => void) | undefined;
  frame?: Ref<FrameHandle>;
}

/** An artifact as it is meant to be seen. */
export function Show(props: Shown) {
  const { client, artifact, text, files, marking, onSpot } = props;
  switch (artifact.kind) {
    case "component":
      return <Component {...props} />;
    case "page":
      return <Closed {...props} html={text} />;
    case "document":
      return (
        <div className={`min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8 ${marking ? "artifact-marking" : ""}`} onClickCapture={(e) => marking && markIn(e, onSpot)}>
          <Document client={client} text={text} files={files} />
        </div>
      );
    case "table":
      return <Table text={text} marking={marking} onSpot={onSpot} />;
    case "code":
      return <Code text={text} name={`x.${endingOf(artifact)}`} onSpot={onSpot} />;
    case "diagram":
      return <Diagram {...props} />;
    case "picture":
      return marking ? <Closed {...props} html={svgPage(text)} /> : <Picture address={svgAddress(withFiles(text, files))} title={artifact.title} onWrong={props.onWrong} />;
  }
}

const Closed = ({ client, artifact, files, marking, onSpot, onUnmark, onWrong, onShown, onSay, frame, html }: Shown & { html: string }) => <ClosedFrame client={client} keepsFor={artifact.kind === "page" ? artifact.id : null} onSay={onSay} title={artifact.title} html={html} files={files} marking={marking} onSpot={onSpot} onUnmark={onUnmark} onWrong={onWrong} {...(onShown && { onShown })} {...(frame && { ref: frame })} />;

/** A drawing where its parts can be pointed at. */
const svgPage = (svg: string) => `<style>body{margin:0;display:flex;min-height:100vh}svg{margin:auto;max-width:none}</style>${svg}`;

function Diagram(props: Shown) {
  const dark = useDark();
  const drawn = useDrawn(props.client, "diagram", props.text, dark);
  const why = drawn.state === "failed" ? drawn.why : null;
  useEffect(() => {
    if (why !== null) props.onWrong({ kind: "script", text: visible(why), line: null });
  }, [why]);
  if (props.marking && drawn.state === "drawn" && drawn.svg !== null) return <Closed {...props} html={svgPage(drawn.svg)} />;
  // What is wrong stands above it, with the button.
  if (why !== null) return <pre className="min-h-0 flex-1 overflow-auto p-5 font-mono text-sm leading-relaxed whitespace-pre-wrap text-quiet">{props.text}</pre>;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Drawing client={props.client} kind="diagram" text={props.text} dark={dark} big />
    </div>
  );
}

function Picture({ address, title, onWrong }: { address: string; title: string; onWrong: (wrong: Wrong) => void }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <Blank title="This picture can't be shown">
        <p className="text-quiet">Edit shows its text.</p>
      </Blank>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
      <img src={address} alt={title} onError={() => {
          setBroken(true);
          onWrong({ kind: "script", text: "The browser can't read this SVG.", line: null });
        }} className="max-h-full max-w-full" style={{ minWidth: "min(70%, 480px)" }} />
    </div>
  );
}

function Code({ text, name, onSpot }: { text: string; name: string; onSpot: (spot: ArtifactSpot) => void }) {
  const [marked, setMarked] = useState<Marked | null>(null);
  const mark = (m: Marked | null) => {
    setMarked(m);
    if (!m) return;
    onSpot({ what: m.from === m.to ? `line ${m.from}` : `lines ${m.from} to ${m.to}`, text: text.split("\n").slice(m.from - 1, m.to).join("\n").slice(0, 3000) });
  };
  return <CodeView text={text} path={name} marked={marked} onMark={mark} goTo={null} />;
}

const BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,tr,pre,blockquote,.drawing,img";
function markIn(e: MouseEvent<HTMLElement>, onSpot: (spot: ArtifactSpot) => void) {
  e.preventDefault();
  e.stopPropagation();
  const picked = getSelection()?.toString().trim() ?? "";
  const block = (e.target as Element).closest(BLOCKS);
  const text = picked || block?.textContent?.trim() || block?.querySelector("img")?.alt || (block as HTMLImageElement | null)?.alt || "";
  if (text === "") return;
  const line = text.replace(/\s+/g, " ");
  onSpot({ what: `“${line.length > 60 ? `${line.slice(0, 60)}…` : line}”`, text: text.slice(0, 3000) });
}
