import type { ReactNode } from "react";
import { notHere } from "../../../../shared/notHere.ts";
import type { DecisionRow, RepoName } from "../../../../shared/protocol.ts";
import { YOU_DECIDE } from "../../../../shared/modes.ts";
import { agentName, lineChanges, sameRepo, ticketText, titleFor } from "../../logic/inbox.ts";
import { MODES, type ChatDraft } from "../../logic/newChat.ts";
import { pick, usePicks } from "../../logic/picks.ts";
import { chatHref, HREF, newChatHref, ticketHref } from "../../logic/route.ts";
import { age } from "../../logic/sidebar.ts";
import { inputParts, visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, Link } from "../bits.tsx";
import { doTitle, yesText } from "../../logic/doing.ts";
import { DoSteps } from "../chat/DoCard.tsx";
import { Options } from "../chat/QuestionCard.tsx";
import { goTo, useAnswer, useNow } from "../hooks.ts";
import { ReviewView } from "../reviews/ReviewView.tsx";
import { useKept } from "./kept.ts";
import { LINK, Outside, Part, useSay, Words, type Props } from "./parts.tsx";

export { Outside, useSay, Words };
import { Select } from "../Select.tsx";

/** The whole page of a decision that waits. Use the decision's id as `key`. */
export function DecisionView({ client, d, onDone, draftOf }: { client: WsClient; d: DecisionRow; onDone: () => void; draftOf: (about: string) => ChatDraft }) {
  const how = useSay(client, d, onDone);
  const props = { client, ...how };
  switch (d.kind) {
    case "allow":
      return <Allow d={d} {...props} />;
    case "limit":
      return <Limit d={d} {...props} />;
    case "question":
      return <Asked d={d} {...props} />;
    case "plan":
      return <Plan d={d} {...props} />;
    case "reply":
      return <Reply d={d} {...props} />;
    case "review":
      return <ReviewView client={client} d={d} onDone={onDone} draftOf={draftOf} />;
    case "ticket":
      return <Ticket d={d} {...props} draftOf={draftOf} />;
    case "note":
      return <Note d={d} {...props} />;
    case "auto":
      return <ByItself d={d} {...props} />;
    case "do":
      return <Doing d={d} {...props} />;
  }
}

function Frame({ title, about, children, buttons, error }: { title: string; about: ReactNode; children: ReactNode; buttons: ReactNode; error: string | null }) {
  return (
    <div className="flex min-h-full flex-col">
      <div className="mx-auto flex w-full max-w-[700px] flex-1 flex-col gap-6 px-4 pt-4 pb-6 md:px-6 md:pt-8">
        <header className="flex flex-col gap-1.5">
          <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(title)}</h2>
          <p className="text-quiet [overflow-wrap:anywhere]">{about}</p>
        </header>
        {children}
      </div>
      <div className="sticky bottom-0 border-t border-line bg-page">
        <div className="mx-auto flex w-full max-w-[700px] flex-col gap-2 px-4 py-3 md:px-6">
          <ErrorText>{error}</ErrorText>
          <div className="flex flex-wrap gap-2">{buttons}</div>
        </div>
      </div>
    </div>
  );
}

const Box = ({ children }: { children: ReactNode }) => <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-card px-4 py-4">{children}</div>;

/** "Claude stopped here 5 min ago in web-app. Open the chat" */
function Where({ d, did }: { d: DecisionRow; did: string }) {
  const now = useNow();
  return (
    <>
      {did} {age(d.createdAt, now)}
      {d.repo && ` in ${d.repo}`}.{" "}
      {d.threadId && (
        <Link href={chatHref(d.threadId)} className={LINK}>
          Open the chat
        </Link>
      )}
    </>
  );
}

const MAIN = ["command", "url", "file_path", "notebook_path", "path", "pattern", "query"];
const EDGE = { add: "border-l-2 border-good", remove: "border-l-2 border-bad" };

function Allow({ d, say, off, error }: Props<"allow">) {
  const { input, words, why, guardrail, always } = d.details;
  const key = MAIN.find((k) => typeof input[k] === "string" && input[k] !== "");
  const main = key === undefined ? null : visible(input[key] as string);
  const rest = inputParts(input).filter((p) => p.label !== "Explanation" && p.text !== main);
  /** What it is about stands in the box below. */
  const wants = (main ? visible(words).replace(main, "").trim() : "") || words;
  return (
    <Frame
      title={d.title}
      about={<Where d={d} did="The agent stopped here" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off} onClick={() => say({ choice: "once" })}>
            Allow once
          </Button>
          {always && (
            <Button disabled={off} onClick={() => say({ choice: "chat" })}>
              Always for this chat
            </Button>
          )}
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
            No, find another way
          </Button>
        </>
      }
    >
      <Part title={key === "command" ? "It wants to run" : `It wants to ${wants}`}>
        {main && <pre className="rounded-lg border border-line bg-card px-4 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{main}</pre>}
        {rest.map((p, i) => (
          <div key={i}>
            <p className="mb-1 text-xs text-quiet">{p.label}</p>
            <Exact className={`max-h-96 overflow-y-auto ${p.tone ? EDGE[p.tone] : ""}`}>{p.text}</Exact>
          </div>
        ))}
      </Part>
      {why && (
        <Part title="Why">
          <Words>{why}</Words>
        </Part>
      )}
      <Part title="Why it asked">
        <p className="text-base leading-relaxed">
          {guardrail ? `Your guardrail “${guardrail}”.` : "In this chat you are asked before something like this is done."}{" "}
          <Link href={HREF.guardrails} className={LINK}>
            See guardrails
          </Link>
        </p>
      </Part>
      {always && <p className="text-sm text-quiet">“Always for this chat” means {always.replaceAll("`", "")}. You can take it back in the chat.</p>}
    </Frame>
  );
}

const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`;
function Limit({ d, say, off, error }: Props<"limit">) {
  const { limit, used } = d.details;
  return (
    <Frame
      title={d.title}
      about={<Where d={d} did="The agent stopped" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off} onClick={() => say({ choice: "more" })}>
            Go on
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "stop" })}>
            Stop here
          </Button>
        </>
      }
    >
      <Part title="What happened">
        <p className="text-base leading-relaxed">
          This chat worked for {Math.round(used)} minutes. Your limit is {limit}.{" "}
          <Link href={HREF.limits} className={LINK}>
            Change it under Limits
          </Link>
        </p>
      </Part>
    </Frame>
  );
}

function Asked({ d, say, off, error }: Props<"question">) {
  const { questions } = d.details;
  // The same picks as in the chat's own card.
  const picked = usePicks(d.key);
  const [own, setOwn, forget] = useKept(`decision:${d.id}`, "");
  const left = questions.some((q) => (picked[q.id] ?? []).length === 0);
  const send = (text: string) => {
    say({ answers: picked, ...(text.trim() === "" ? {} : { text }) });
    if (text === own) forget();
  };
  return (
    <Frame
      title={questions.length === 1 ? questions[0]!.question : d.title}
      about={<Where d={d} did="The agent asked this" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off || (left && own.trim() === "")} onClick={() => send(own)}>
            Send answer
          </Button>
          <Button look="quiet" disabled={off} onClick={() => send(YOU_DECIDE)}>
            {YOU_DECIDE}
          </Button>
        </>
      }
    >
      {questions.map((q) => (
        <div key={q.id} role="group" aria-label={q.question} className="flex flex-col gap-2.5">
          {questions.length > 1 && <h3 className="text-base font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">{q.question}</h3>}
          {q.multiple && <p className="text-sm text-quiet">You can pick more than one.</p>}
          <Options question={q} picked={picked[q.id] ?? []} onPick={(label) => pick(d.key, q.id, label, q.multiple)} />
        </div>
      ))}
      <Part title={questions.some((q) => q.options.length > 0) ? "Or in your own words" : "Your answer"}>
        <textarea aria-label="Your own answer" rows={2} value={own} onChange={(e) => setOwn(e.target.value)} className="field field-sizing-content max-h-60 resize-none" />
      </Part>
    </Frame>
  );
}

function Plan({ d, say, off, error }: Props<"plan">) {
  const { problem, steps = [], files, minutes, dollars } = d.details;
  const [change, setChange, forget] = useKept(`decision:${d.id}`, "");
  const cost = [minutes != null && `${minutes} minutes`, dollars != null && money(dollars)].filter(Boolean).join(" and ");
  const size = [files != null && `${files} ${files === 1 ? "file" : "files"}.`, cost && `About ${cost}`].filter(Boolean).join(" ");
  return (
    <Frame
      title={d.title}
      about={<Where d={d} did="The plan was ready" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off || change.trim() !== ""} onClick={() => say({ choice: "start" })}>
            Start
          </Button>
          <Button
            disabled={off || change.trim() === ""}
            onClick={() => {
              say({ choice: "change", text: change });
              forget();
            }}
          >
            Send the change
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
            Not now
          </Button>
        </>
      }
    >
      {problem && (
        <Part title="The problem">
          <Words>{problem}</Words>
        </Part>
      )}
      <Part title="The plan">
        {steps.length > 0 ? (
          <Box>
            <ol className="flex list-decimal flex-col gap-1.5 pl-5">
              {steps.map((s, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  {visible(s)}
                </li>
              ))}
            </ol>
            {size && <span className="text-sm text-quiet">{size}</span>}
          </Box>
        ) : (
          d.threadId && (
            <Link href={chatHref(d.threadId)} className={LINK}>
              Read it in the chat
            </Link>
          )
        )}
      </Part>
      <Part title="Tell Planner what to change">
        <textarea aria-label="Change to the plan" rows={1} value={change} onChange={(e) => setChange(e.target.value)} className="field field-sizing-content max-h-60 resize-none" />
      </Part>
    </Frame>
  );
}

/** The draft, to change and send. Also stands in the card of a ticket or pull request. */
export function ReplyText({ text, onChange, disabled }: { text: string; onChange: (text: string) => void; disabled?: boolean }) {
  return <textarea aria-label="Your answer" value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="field-sizing-content max-h-[60vh] min-h-[72px] w-full resize-none bg-transparent text-base leading-relaxed outline-none disabled:opacity-60" />;
}
export const replyKey = (id: string) => `decision:${id}`;

function Reply({ d, say, off, error }: Props<"reply">) {
  const { from, message, draft, because, url, about, by, to } = d.details;
  const [text, setText] = useKept(replyKey(d.id), draft);
  return (
    <Frame
      title={d.title}
      about={
        <>
          {to.kind === "pull" ? `${about} (pull request ${to.ref.number} in ${to.ref.name})` : about}. <Outside url={url}>{to.kind === "pull" ? "Open on GitHub" : "Open in Jira"}</Outside>
        </>
      }
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off || text.trim() === ""} onClick={() => say({ choice: "send", text })}>
            Send answer
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "skip" })}>
            Not now
          </Button>
          {text !== draft && (
            <Button look="quiet" disabled={off} onClick={() => setText(draft)}>
              Back to {by}’s text
            </Button>
          )}
        </>
      }
    >
      <Part title="Message">
        <span className="font-medium">{from}</span>
        <Words>{message}</Words>
      </Part>
      <Part title="Answer, ready to send">
        <Box>
          <ReplyText text={text} onChange={setText} />
        </Box>
        <p className="text-sm text-quiet">{by} wrote this. It is sent in your name, and only when you press Send.</p>
      </Part>
      {because && (
        <Part title="How Claude knows">
          <Words>{because}</Words>
        </Part>
      )}
    </Frame>
  );
}

const repoText = (r: RepoName) => `${r.owner}/${r.name}`;
function Ticket({ client, d, say, off, error, draftOf }: Props<"ticket"> & { draftOf: (about: string) => ChatDraft }) {
  const now = useNow();
  const { key, title, asked, due, repo: known, branch, mode, agent, url } = d.details;
  const repos = useAnswer(client, "repos.list", {}, ["repos"]);
  const [picked, setPicked] = useKept<RepoName | null>(`decision:${d.id}`, known);
  const all: RepoName[] = [...(repos.data?.local.flatMap((l) => (l.github && !l.missing ? [l.github] : [])) ?? []), ...(repos.data?.remote ?? [])];
  if (picked && !all.some((r) => sameRepo(r, picked))) all.unshift(picked);
  const away = picked !== null && repos.data !== null && !repos.data.local.some((l) => l.github && !l.missing && !l.coming && sameRepo(l.github, picked));
  const change = () => {
    const local = repos.data?.local.find((l) => l.github && !l.missing && !l.coming && sameRepo(l.github, picked!));
    const id = local?.projectId ?? notHere(picked!);
    const draft = draftOf(id);
    const text = ticketText({ key, title, asked, url });
    // Pressed twice, or after a look at something else: the ticket stands there once.
    if (!draft.getState().text.includes(text)) draft.putBack({ text, files: [], mode, agent, from: { new: branch } });
    goTo(newChatHref(id));
  };
  return (
    <Frame
      title={titleFor(d, now)}
      about={
        <>
          <Link href={ticketHref(key)} className={LINK}>
            {key}
          </Link>, assigned to you. <Outside url={url}>Open in Jira</Outside>
        </>
      }
      error={error ?? repos.error}
      buttons={
        <>
          <Button look="main" disabled={off || picked === null} onClick={() => say({ choice: "start", repo: { host: picked!.host, owner: picked!.owner, name: picked!.name } })}>
            Start now
          </Button>
          <Button disabled={off || picked === null || repos.data === null} onClick={change}>
            Change first
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "skip" })}>
            {due === null ? "Not now" : "Not today"}
          </Button>
        </>
      }
    >
      <Part title="What is asked">
        <Words>{asked.trim() || "The ticket has no text."}</Words>
      </Part>
      <Part title="Suggested start">
        <dl className="grid grid-cols-[5.5rem_1fr] items-center gap-x-3 gap-y-2">
          <dt className="text-quiet">Repo</dt>
          <dd>
            <Select aria-label="Repo" value={picked ? repoText(picked) : ""} onPick={(v) => setPicked(all.find((r) => repoText(r) === v) ?? null)} options={[...(picked === null ? [{ value: "", label: "Pick the repo" }] : []), ...all.map((r) => ({ value: repoText(r), label: repoText(r) }))]} className="w-full max-w-full" />
          </dd>
          <dt className="text-quiet">Branch</dt>
          <dd className="font-mono text-sm [overflow-wrap:anywhere]">{branch}, a new one</dd>
          <dt className="text-quiet">Mode</dt>
          <dd>
            {MODES.find((m) => m.id === mode)?.label}
            {agent && `, with ${agentName(agent)}`}
          </dd>
        </dl>
        {away && <p className="text-sm text-quiet">This repo is not on this computer yet. It is copied here first, that can take a few minutes.</p>}
        {picked === null && <p className="text-sm text-ask">The ticket doesn’t say which repo it is for. Pick it once, it is remembered for {key.split("-")[0]}.</p>}
      </Part>
    </Frame>
  );
}

function Note({ d, say, off, error }: Props<"note">) {
  const { text, yes, no, url, href, files = [] } = d.details;
  return (
    <Frame
      title={d.title}
      about={<Where d={d} did="An automation asked" />}
      error={error}
      buttons={
        <>
          {yes && (
            <Button look="main" disabled={off} onClick={() => say({ choice: "yes" })}>
              {yes}
            </Button>
          )}
          <Button look={yes ? "quiet" : "main"} disabled={off} onClick={() => say({ choice: "no" })}>
            {no}
          </Button>
        </>
      }
    >
      <Words>{text}</Words>
      {files.map((f) => (
        <Part key={f.path} title={`${f.path}${f.before === null ? ", a new page" : ""}`}>
          <Changes before={f.before} after={f.after} />
        </Part>
      ))}
      {(href || url) && (
        <p className="flex flex-wrap gap-4">
          {href && (
            <Link href={href} className={LINK}>
              Look at it
            </Link>
          )}
          <Outside url={url}>{url?.includes("/browse/") ? "Open in Jira" : "Open on GitHub"}</Outside>
        </p>
      )}
    </Frame>
  );
}

function Doing({ d, say, off, error }: Props<"do">) {
  const { steps, why } = d.details;
  return (
    <Frame
      title={doTitle({ state: "asked", steps })}
      about={<Where d={d} did="Claude asked for this" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off} onClick={() => say({ choice: "yes" })}>
            {yesText(steps)}
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
            No
          </Button>
        </>
      }
    >
      <DoSteps steps={steps} state="asked" />
      {why && (
        <Part title="Claude says">
          <Words>{why}</Words>
        </Part>
      )}
    </Frame>
  );
}

function ByItself({ d, say, off, error }: Props<"auto">) {
  const { text, yes, no, pull } = d.details;
  return (
    <Frame
      title={d.title}
      about={<Where d={d} did="The agent stopped here" />}
      error={error}
      buttons={
        <>
          <Button look="main" disabled={off} onClick={() => say({ choice: "yes" })}>
            {yes}
          </Button>
          <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
            {no}
          </Button>
        </>
      }
    >
      <Words>{text}</Words>
      {pull && (
        <Part title={pull.title}>
          <Words>{pull.text}</Words>
        </Part>
      )}
    </Frame>
  );
}

const ROW = { same: "text-quiet", add: "bg-added text-added-ink", remove: "bg-removed text-removed-ink", gap: "text-quiet" };
const SIGN = { same: " ", add: "+", remove: "-", gap: "…" };
/** What a page would say, line by line. */
export function Changes({ before, after }: { before: string | null; after: string }) {
  return (
    <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-line bg-card py-2 font-mono text-sm leading-relaxed">
      {lineChanges(before, after).map((r, i) => (
        <div key={i} className={`flex gap-2 px-3 ${ROW[r.kind]}`}>
          <span aria-label={{ same: undefined, add: "New", remove: "Gone", gap: "More lines" }[r.kind]} className="shrink-0 whitespace-pre select-none">{SIGN[r.kind]}</span>
          <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{visible(r.text)}</span>
        </div>
      ))}
    </div>
  );
}
