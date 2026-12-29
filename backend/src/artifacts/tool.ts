import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { AppError } from "../lib/errors.ts";

import { type OwnTool, ownServer, OwnToolError } from "../tools/ownServer.ts";
import { quote } from "../lib/quote.ts";
import { takeOutSecrets } from "./secrets.ts";
import { compileComponent } from "./component.ts";
import { type Artifacts, CREATE, fileName, fileType, UPDATE } from "./artifacts.ts";

/** With a capital: a tool server of the user can never have this name. */
export const ARTIFACTS_SERVER = "Artifacts";
/** Exactly our own tools, not those of a server with a longer name. */
export const IS_ARTIFACT_TOOL = new RegExp(`^mcp__${ARTIFACTS_SERVER}__`);
const T = (name: string) => `mcp__${ARTIFACTS_SERVER}__${name}`;

const MOST_DONE = 20_000;
/** The rest is in the tool itself, which Claude looks up before it makes one. */
export const ARTIFACTS_LINE = `${T(CREATE)}: anything the user would rather see, try or use than read, beside the chat: a tool, prototype, dashboard, game, slides, simulation, editor, report, drawing, design, or whatever they call an artifact or page. If it can run in a browser, you can build it. Never only text in the chat.`;
const HOW = `Makes something for the user to look at, use or keep. It opens beside the chat and stays in the app. It is no file of the repo and changes nothing there, so you may make one in every mode without asking.
There is no list of what it may be. It is a real page with React, state, canvas, WebGL, SVG, sound, drag and drop and the keyboard, so whatever can run in a browser can be made: a calculator, planner or tracker, a form that writes something, an editor for data or settings, a prototype of a screen, a simulation, a game, slides, a map of the code, a comparison to play with, a report, a drawing. Take what fits the wish, also something nobody named, and build all of it so that it works, not a picture of it.
- Make one when it is better seen or tried than read. Not for a short answer, not for code that belongs in the repo, not twice for the same thing. A plan for work in the repo belongs in the plan of the chat.
- The kind is "component" unless the user asks for another or it needs its own page, like a game on a canvas ("page"). "document" (Markdown) is for a text to keep.
- It can remember: what is ticked, typed or moved in it is there again the next time, also after you change the artifact, when it is held with useSaved (or localStorage in a page). Use that whenever somebody would be annoyed to do it twice. You see it when you read the artifact, so the user can fill something in and you go on from there.
- It can talk back: say("…") on a button puts words into the user's message to you, like the choice they made or the settings they tried. Give such a button to everything that ends in a decision.
- To change one use ${T(UPDATE)}, never make a second. When you are told that the user changed it, read it first.
- Every number about the real thing is one you read in the repo, a file or a command, and the page says where and from when. One you don't have is left out. In a prototype or game made-up content is fine when it is plain that it is made up.
- Nothing from the internet loads and nothing can be sent. Never put a password or key in one.
- A comment on an artifact is about the marked place only.
- In the chat say in one or two sentences what it is and does, not what is in it.

How it has to be: as if a careful person made it by hand for this one wish.
- Before you write, decide who uses it, what they want to do or know, and what comes first for them. That stands on top, large, and works at once, with sensible values already in it.
- The subject decides the form. A tool: inputs and result beside each other, the result changing while one types. A prototype: the real screens and the ways between them, also empty and wrong ones, in the look of the product when the repo has one. A game or simulation: the field fills the page, the rules are clear in one line, keyboard and touch both work. Slides: one thought each, large, arrow keys. A choice: the pick and why, then one table. A process: its steps in order. How parts belong or talk together: a drawing first, words after it. A chart only when amounts are compared or change.
- For what is read: headings say what is so ("Refunds fail silently"), not what kind of thing follows ("Overview"). Real names, short sentences, no CAPITALS. Each thing once. No part only because pages have one. One column with air, one thing large.
- Colour has a meaning: one for the page (Page color) and one for each kind of thing, the same everywhere, three or four in all. good, ask and bad are only for how something goes. What has a world of its own, like a game or a prototype, may have its own look.
- In what is read never: a row of number tiles on top, everything in boxes, an icon beside each title, emoji, gradients, a coloured line at one side of a box, tabs that hide what should be read.
- It is used in light and dark, from 360 px wide, by mouse, finger and keyboard.

When it shows how a system is built (architecture, high or low level design, who calls whom, tables), read the code first: every part, table, call and name in it is real, with its file; what you only suppose, or what is only planned, is told apart. Show the whole with <Architecture> or a sequence, or one part in depth with its files, tables, calls and errors, as deep as they asked. Which parts it has follows from the question, not from a template. A big drawing is two smaller ones.`;

const KIND = `One of:
component = one file of JSX (or TypeScript) with one React component as default export. Plain HTML elements already look right: headings, p, lists, dl, table, details, blockquote, code, form fields in a <label>, button, progress. Write those first, and Tailwind classes only to place things. Import only from:
- "react".
- "ui":
  Page {title, about, actions, color}: the edge and the top of the page, around everything
  Section {title, about, action}: a part with a line above it, no box
  Card {color, title, about, icon, action}: a soft field in a colour, for one of a few things beside each other in a Grid
  Steps {color, steps: [{title, who, text, color, exits: [{when, then, tone}]}]}: a process from top to bottom; exits = where it leaves the main way
  Table {rows: objects, columns: names or {key, name, format, align, render(value, row)}, search, onRow}: sorts by a click; for data. A few lines to read are a plain <table>
  Grid {min}: as many beside each other as fit · Stat {label, value, unit, about, color}: one number that is the answer · Badge {tone}: a state or a kind in a word · Note {tone, title}: a warning
  Input {label, …} · Select {label, options, value, onChange(value)} · Choice {options, value, onChange(value)}: 2 to 5 to pick from · Slider {label, value, onChange(value), min, max, step, show(value)}: writes its value itself · Checkbox {label, checked, onChange(on)} · Button {look: main|plain|quiet} · Tabs {tabs: {"Name": <…/>}} · Progress {value, max, label} · Empty {title}
  options = texts or {value, label}. color = blue | orange | green | yellow | purple | teal | pink | grey. tone = good | ask | bad | quiet, or a color. format = a function, "short" or "percent"; also format(number, …).
  useRows("times.csv"): the rows of a file you gave along, null until they are there; useFile(name, "json" | "text"). For more than about 200 rows.
  useSaved("name", first): like useState, but still there the next time, also in the next version. A new name begins anew. say("text"): puts words into the user's message to you; only after a click
- "charts": LineChart, AreaChart {stacked}, BarChart {stacked, horizontal}: {data: objects, x: name, y: name or [names or {key, name}], height, format}; PieChart {data, name, value}. One scale each. COLORS for your own SVG.
- "diagrams":
  Architecture {layers: [{name, parts: [{id, name, kind, tech, about}]}], links: [{from, to, label, later}]}: the parts of a system in layers, from who uses it at the top down to where the data is, with numbered lines that are told below. kind gives colour and sign: person | app | gateway | service | worker | queue | database | storage | cache | outside. later = nobody waits for the answer. At most 5 parts in a layer and 14 links; label = what goes there, in a few words. A click on a part shows its about
  Diagram {text, caption}: Mermaid, for all else: sequenceDiagram, erDiagram, classDiagram, stateDiagram-v2, flowchart TD, gantt, gitGraph, quadrantChart, timeline. text = a template string. No architecture-beta, mindmap or C4
- "icons": lucide names, for buttons that need one.
Colours as classes: bg-page bg-raised border-line text-ink text-quiet text-accent text-good text-ask text-bad; for each color bg-blue-soft behind text, text-blue-ink on it, bg-blue for a mark.
In Mermaid (also in a document or diagram) a flowchart, class, state or er diagram gets the same colours by name, without a classDef: API[Orders API]:::service, DB[(orders)]:::database, or :::green. Give every box of a flowchart one.
The way it is written:
import { useState } from "react";
import { Page, Section, Table } from "ui";
export default function SlowTests() {
  return (
    <Page color="blue" title="Four tests take half of the time" about="Last run on main, 3 March, from test-times.json">
      <p>They wait for a real clock. With a set clock the run takes 4 minutes instead of 9.</p>
      <Section title="The four"><Table rows={SLOW} columns={["test", { key: "seconds", format: (s) => s + " s" }, "waitsFor"]} /></Section>
    </Page>
  );
}
document = Markdown, for a text to keep. \`\`\`mermaid becomes a diagram, \`\`\`chart a chart from Chart.js settings as JSON.
diagram = Mermaid text. Flows run down (flowchart TD), with at most 12 short boxes, each with its colour (:::service).
picture = one SVG.
table = CSV with a first line of names.
code = a piece of code that is not for the repo.
page = one HTML page with its own style and script, only when a component can't do it. Plain elements look right here too. <script src="/lib/chart.js"></script> gives window.Chart, /lib/mermaid.js window.mermaid. CSS variables: --page --card --raised --ink --quiet --line --edge --accent --good --ask --bad, --series-1 to --series-8. localStorage is kept by the app for this artifact. artifact.say("text") puts words into the user's message to you, after a click.`;

export interface ArtifactMaker {
  artifacts: Artifacts;
  /** A file of the chat's folder that may be shown. Throws in plain words. */
  readFile(threadId: string, path: string): Buffer;
}

export const artifactsServer = (maker: ArtifactMaker, threadId: string): McpSdkServerConfigWithInstance => ownServer(ARTIFACTS_SERVER, artifactTools(maker, threadId));

export function artifactTools({ artifacts, readFile }: ArtifactMaker, threadId: string): OwnTool[] {
  const filesOf = (list: string | undefined) =>
    (list ?? "")
      .split("\n")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((path) => {
        const name = fileName(path);
        const type = fileType(name);
        if (type === null) throw new OwnToolError(`${name} can't belong to an artifact. Pictures, CSV, JSON, text, sound and video can.`);
        return { name, type, bytes: readFile(threadId, path) };
      });
  const secret = (n: number) => (n === 0 ? "" : ` ${n === 1 ? "Something" : `${n} things`} in it looked like a password or key and ${n === 1 ? "was" : "were"} taken out. Tell the user.`);
  /** Said at once, so it is put right before the user looks. */
  const works = async (id: string) => {
    const { artifact, text } = artifacts.get(id);
    if (artifact.kind !== "component") return "";
    const { mistakes } = await compileComponent(text);
    return mistakes.length === 0 ? "" : ` But it can't be shown yet:\n${mistakes.map((m) => `- ${m.line === null ? "" : `line ${m.line}: `}${m.text}`).join("\n")}\nPut that right with ${T(UPDATE)} now.`;
  };
  const tools: OwnTool[] = [
    {
      name: CREATE,
      about: HOW,
      // In this order, so the name is there before the text grows.
      takes: { title: "A short name, like: Sales by month", kind: KIND, text: "All of it: the JSX, Markdown, Mermaid, SVG, CSV, code or HTML" },
      mayTake: { language: "For code: its language, like python", files: 'Pictures and data files of the repo that belong to it, one path per line. In it they are "files/<name>", like <img src="files/logo.png">; a component reads data with useRows("sales.csv"), an HTML page with await artifact.file("sales.csv")' },
      run: async ({ title, kind, text, language, files }) => {
        const made = artifacts.create(threadId, { title: title!, kind: kind!, text: text!, files: filesOf(files), ...(language === undefined ? {} : { language }) });
        return `Made. Its id is ${made.id}, this is version 1.${secret(made.secrets)}${await works(made.id)}`;
      },
    },
    {
      name: UPDATE,
      about: "Change an artifact. For a small change give old and new; for a big one give the whole text and the version you know. Every change is a new version, and the user can go back.",
      takes: { id: "Its id" },
      mayTake: {
        version: "The version you know. Needed with text",
        note: "What changed, in a few words for the user",
        title: "A new name, only when it needs one",
        old: "The place to change, exactly as it is now; it has to be in there once",
        new: "What comes there instead",
        text: "Instead of old and new: all of it",
        files: "More files that belong to it, one path per line",
      },
      run: async ({ id, version, note, title, old, new: next, text, files }) => {
        const seen = version === undefined ? null : Number(/\d+/.exec(version)?.[0] ?? Number.NaN);
        if (seen !== null && Number.isNaN(seen)) throw new OwnToolError("Give the version as a number.");
        const list = filesOf(files);
        if (text === undefined && old === undefined && title === undefined && list.length === 0) throw new OwnToolError("Give old and new, or text with version.");
        const r = artifacts.update(threadId, id!.trim(), { seen, files: list, ...(note === undefined ? {} : { note }), ...(title === undefined ? {} : { title }), ...(old === undefined ? {} : { old, new: next ?? "" }), ...(text === undefined ? {} : { text }) });
        return `Changed. The artifact ${r.id} is at version ${r.version} now.${r.others ? " Somebody else had changed it after the version you know; your change went on top of that. Read it before you change more." : ""}${secret(r.secrets)}${await works(r.id)}`;
      },
    },
    {
      name: "read",
      about: "Read an artifact as it is now, or an older version of it, and what the user filled in or ticked in it.",
      takes: { id: "Its id" },
      mayTake: { version: "An older version. Left out = the newest" },
      run: async ({ id, version }) => {
        const n = version === undefined ? null : Number(/\d+/.exec(version)?.[0] ?? 0);
        const v = artifacts.get(id!.trim(), n);
        const done = artifacts.kept(id!.trim());
        return `${v.artifact.title} (${v.artifact.kind}), version ${v.version} of ${v.artifact.version}${v.versions[0]!.by === "user" ? ", last changed by the user" : ""}.${v.files.length > 0 ? ` Files: ${v.files.map((f) => f.name).join(", ")}.` : ""}\n\n${v.text}${done === null ? "" : `\n\nWhat the user did in it, by name:\n${quote("used", takeOutSecrets(done).text.slice(0, MOST_DONE))}`}`;
      },
    },
    {
      name: "list",
      about: "List the artifacts of this chat and this repo, with their ids.",
      takes: {},
      run: async () => {
        const all = artifacts.ofRepo(threadId);
        if (all.length === 0) return "There are none yet.";
        return all
          .slice(0, 100)
          .map((a) => `- ${a.id}: ${a.title} (${a.kind}, version ${a.version}, ${a.threadId === threadId ? "this chat" : `chat “${a.chat ?? "deleted"}”`})`)
          .join("\n");
      },
    },
  ];
  return tools.map((t) => ({
    ...t,
    run: async (given) => {
      try {
        return await t.run(given);
      } catch (err) {
        throw err instanceof AppError ? new OwnToolError(err.message) : err;
      }
    },
  }));
}
