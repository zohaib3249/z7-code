import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { JOBS } from "../../../../shared/commands.ts";
import type { AgentRow, Attachment, ChatMode, SavedMessage } from "../../../../shared/protocol.ts";
import type { Command, FoundFile, SkillName } from "../../logic/mention.ts";
import { MODES } from "../../logic/newChat.ts";
import { HREF } from "../../logic/route.ts";
import { AgentPicker } from "../AgentPicker.tsx";
import { ClipButton, Files, useFileDrop } from "../Attached.tsx";
import { goTo } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { useSuggest } from "./Suggest.tsx";

export interface MessageCardProps {
  text: string;
  onText: (text: string) => void;
  placeholder: string;
  sending: boolean;
  files: readonly Attachment[];
  adding: readonly string[];
  onFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  /** Without a repo: no commands that need code. */
  plain?: boolean;
  mode: ChatMode | null;
  onMode: (mode: ChatMode) => void;
  /** What the program that answers can do. Left out = all. */
  modes?: readonly ChatMode[] | undefined;
  agents: AgentRow[];
  agent: string | null;
  /** What to call it when it is not in the list. */
  agentTitle?: string | undefined;
  onAgent: (name: string) => void;
  canSend: boolean;
  onSend: () => void;
  label: string;
  /** To pick which model answers. */
  model?: ReactNode;
  /** Beside the button that sends: to send it at another time. */
  later?: ReactNode;
  /** Below other things, and not the whole page. */
  small?: boolean;
  /** While something runs: stops, holds or continues it. */
  halt?: ReactNode;
  /** What else goes along. */
  extra?: ReactNode;
  /** An agent works: a light goes round the box. */
  atWork?: boolean;
  /** Beside the button for files: more ways to add something. */
  adds?: ReactNode;
  /** Files and folders that fit an `@name`, best first. Left out = there are none here. */
  findFiles?: ((query: string) => Promise<FoundFile[]>) | undefined;
  /** What `/` offers beside the commands. */
  skills?: readonly SkillName[] | undefined;
  commands?: readonly Command[] | undefined;
  saved?: readonly SavedMessage[] | undefined;
}

/** The box a message is written in, with everything that goes along. */
export function MessageCard(p: MessageCardProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const { over, drop, onPaste } = useFileDrop(p.onFiles);
  const models = useRef<HTMLSpanElement>(null);
  const modes = MODES.filter((m) => p.modes === undefined || m.id === p.mode || p.modes.includes(m.id));
  const commands: Command[] = [
    ...(p.commands ?? []),
    ...JOBS.filter((j) => !(p.plain && j.code) && !p.skills?.some((s) => s.name === j.name)).map(({ name, about }) => ({ name, about })),
    // After the click that picked it, or it would close again at once.
    ...(p.model ? [{ name: "model", about: "Pick who answers", run: () => void setTimeout(() => models.current?.querySelector("button")?.click()) }] : []),
    { name: "limits", about: "How much of your plans is used", run: () => goTo(HREF.limits) },
  ];
  const names = useSuggest({ text: p.text, onText: p.onText, findFiles: p.findFiles, skills: p.skills ?? [], commands, saved: p.saved ?? [], below: !p.small }, field);
  const onKeyDown = (e: KeyboardEvent) => {
    // While a Japanese or Chinese word is being composed, Enter picks the word. Safari reports that only as 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (names.onKey(e)) return;
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (p.canSend) p.onSend();
  };
  return (
    <div {...drop} className={`writing relative flex flex-col gap-2 rounded-2xl border bg-card px-3 pt-3.5 pb-2.5 shadow-box ${p.atWork ? "at-work" : ""} ${over ? "border-accent!" : "border-edge"}`}>
      {names.list}
      {p.extra}
      <textarea
        ref={field}
        aria-label="Message"
        rows={p.small ? 2 : 3}
        autoFocus={!matchMedia("(pointer: coarse)").matches}
        value={p.text}
        readOnly={p.sending}
        placeholder={`${p.placeholder}\n${p.findFiles ? "@ for files and folders, / for skills and commands" : "/ for skills and commands"}`}
        onChange={(e) => {
          p.onText(e.target.value);
          names.look(e.target);
        }}
        onSelect={(e) => names.look(e.currentTarget)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        {...names.field}
        className={`field-sizing-content resize-none bg-transparent px-1 outline-none placeholder:text-quiet ${p.small ? "max-h-[35vh] min-h-[42px]" : "max-h-[45vh] min-h-[72px]"}`}
      />
      <Files files={p.files} adding={p.adding} onRemove={p.onRemoveFile} />
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
        <ClipButton add={p.onFiles} disabled={p.sending} />
        {p.adds}
        {/* In a chat it is seldom changed, and the room is for the message. */}
        {p.small && <Select aria-label="Mode" value={p.mode ?? "auto"} onPick={p.onMode} options={modes.map((m) => ({ value: m.id, label: m.label, note: m.about }))} className="border-transparent! bg-transparent! px-2! hover:bg-hover!" />}
        <div role="group" aria-label="Mode" className={p.small ? "hidden" : "segments max-sm:-order-1 max-sm:w-full max-sm:*:flex-1 max-sm:*:px-1"}>
          {modes.map((m) => (
            <button key={m.id} type="button" aria-pressed={p.mode === m.id} title={m.about} onClick={() => p.onMode(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <AgentPicker agents={p.agents} value={p.agent} onPick={p.onAgent} side={p.small ? "up" : "down"} current={p.agentTitle} />
          <span ref={models} className="contents">
            {p.model}
          </span>
          {p.later}
          {p.halt}
          {/* With nothing written only the button that stops stands there. */}
          <button type="button" aria-label={p.sending ? "Sending" : p.label} title={`${p.label} (Enter)`} disabled={!p.canSend} onClick={p.onSend} className={`${p.halt && !p.canSend && !p.sending ? "hidden" : "flex"} ml-1 size-8 shrink-0 items-center justify-center rounded-full bg-main text-on-main enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:bg-hover disabled:text-quiet pointer-coarse:size-10`}>
            <Icon name="up" className={p.sending ? "animate-pulse" : ""} />
          </button>
        </div>
      </div>
    </div>
  );
}
