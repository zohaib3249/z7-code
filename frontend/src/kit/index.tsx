// What every artifact made of a component finds in its closed frame, and how it is started there. Put together by
// backend/src/artifacts/component.ts and sent from the frame's own server as /lib/kit.js.
import * as react from "react";
import { Component, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import font from "z7:font";
import * as charts from "./charts.tsx";
import * as diagrams from "./diagrams.tsx";
import * as icons from "./icons.tsx";
import * as jsx from "./jsx.ts";
import * as ui from "./ui.tsx";

jsx.ours(ui);
jsx.ours(charts);
jsx.ours(diagrams);
jsx.ours(icons);
document.fonts.add(new FontFace("Geist Variable", `url(${font})`, { weight: "100 900" }));

/** For every line of what the browser runs: pairs of a column and the line in the text the agent wrote. */
type Lines = [number, number][][];
let lines: Lines = [];
const NAME = "artifact-component";
/** The line in the agent's text a mistake comes from. */
function lineOf(err: unknown): number | null {
  const stack = err instanceof Error ? (err.stack ?? "") : "";
  for (const m of stack.matchAll(new RegExp(`${NAME}:(\\d+):(\\d+)`, "g"))) {
    const found = lines[Number(m[1]) - 1]?.findLast(([column]) => column < Number(m[2]));
    if (found) return found[1];
  }
  return null;
}
const wordsOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n\n")[0]!;
let settled = false;
const tell = (err: unknown) => parent.postMessage({ what: "error", kind: settled ? "script" : "crash", text: wordsOf(err), line: lineOf(err) }, "*");

class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override componentDidCatch(err: unknown) {
    tell(err);
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div role="alert" className="mx-auto flex min-h-[60vh] max-w-sm flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-medium">This page stopped because of a mistake in it.</p>
        <ui.Button onClick={() => this.setState({ broken: false })}>Start it again</ui.Button>
      </div>
    );
  }
}

function start(from: Lines) {
  lines = from;
  const page = window as unknown as Record<string, unknown>;
  page.artifactLine = lineOf;
  // Written out of habit, without an import.
  page.React = react;
  const code = document.getElementById("code")!.textContent;
  try {
    // By name, so the browser counts its lines from its own beginning.
    const made = (0, eval)(`${code}\n;__artifact\n//# sourceURL=${NAME}`) as { default: ComponentType };
    const Made = made.default;
    const root = createRoot(document.getElementById("root")!, { onCaughtError: () => {}, onUncaughtError: tell });
    flushSync(() =>
      root.render(
        <Guard>
          <Made />
        </Guard>,
      ),
    );
  } catch (err) {
    tell(err);
  }
  setTimeout(() => (settled = true), 1500);
}
(window as unknown as Record<string, unknown>).Kit = { react, ui, charts, diagrams, icons, jsx, start };
