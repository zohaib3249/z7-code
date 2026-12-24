import { useState } from "react";
import type { TerminalPart, TerminalPlan } from "../../../../shared/protocol.ts";
import { dayText } from "../../logic/day.ts";
import { plainError } from "../../logic/errors.ts";
import { onlyPlace } from "../../logic/repoAge.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Switch } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Changes } from "../inbox/DecisionView.tsx";
import { Row, Section } from "./bits.tsx";

interface Wish {
  title: string;
  go: string;
  want: string[];
  update: boolean;
  plan: TerminalPlan;
}

/** What the skills repo gives Claude Code outside of this app. Nothing changes before the user saw what. */
export function TerminalPartOfSettings({ client }: { client: WsClient }) {
  const { data: view, error, refresh } = useAnswer(client, "terminal.view", {}, ["settings", "rules"]);
  const [wish, setWish] = useState<Wish | null>(null);
  const [looking, setLooking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!view) return error ? <ErrorText>{error}</ErrorText> : null;
  if (view.parts.length === 0) return null;
  const on = view.parts.filter((p) => p.state === "on").map((p) => p.id);
  const hooks = view.parts.filter((p) => p.id !== "connections");
  const free = view.parts.filter((p) => p.state === "off" && p.problem === null).map((p) => p.id);
  const ask = async (title: string, go: string, want: string[], update = false) => {
    setLooking(true);
    setFailed(null);
    try {
      setWish({ title, go, want, update, plan: await client.request("terminal.plan", { want, update }) });
    } catch (err) {
      setFailed(plainError(err));
      refresh();
    }
    setLooking(false);
  };
  const turn = (p: TerminalPart) => (p.state === "on" ? ask(`Switch off: ${p.title}`, "Switch it off", on.filter((id) => id !== p.id)) : ask(`Switch on: ${p.title}`, "Switch it on", [...on, p.id]));
  /** The same problem of all of them is said once. */
  const shared = hooks.length > 1 && hooks.every((p) => p.problem !== null && p.problem === hooks[0]!.problem) ? hooks[0]!.problem : null;
  return (
    <Section title="Claude Code in the terminal">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-[1_1_260px]">
          <p className="text-sm text-quiet">Chats in this app have all of this already. Here you give it to Claude Code outside of the app too. Most of these are hooks: small scripts that Claude Code starts by itself at a certain moment.</p>
        </div>
        {on.length > 0 ? (
          <Button look="quiet" disabled={looking} onClick={() => void ask("Switch everything off", "Switch all off", [])}>
            Switch all off
          </Button>
        ) : (
          free.length > 0 && (
            <Button disabled={looking} onClick={() => void ask("Switch everything on", "Switch all on", free)}>
              Switch all on
            </Button>
          )
        )}
      </div>
      {view.moved && (
        <Notice text={view.moved}>
          {!view.moved.startsWith("No skills repo") && (
            <Button disabled={looking} onClick={() => void ask("Use the new folder", "Use the new folder", on, true)}>
              Use the new folder
            </Button>
          )}
        </Notice>
      )}
      {!view.moved && view.changed.length > 0 && (
        <Notice text={`The scripts in the skills repo changed since you said yes${view.agreedAt ? ` (${dayText(view.agreedAt)})` : ""}. The ones from then still run, until you take the new ones.`}>
          <Button disabled={looking} onClick={() => void ask("Take the new scripts", "Take the new scripts", on, true)}>
            See what changed
          </Button>
        </Notice>
      )}
      {shared && <p className="pb-2 text-sm text-ask">{shared}</p>}
      <ErrorText>{failed}</ErrorText>
      {view.parts.map((p) => (
        <Row
          key={p.id}
          title={p.title}
          about={
            <>
              {p.about}
              {p.state === "hand" && ` It is in ${view.settings} already, put there by hand.`}
              {p.problem !== null && p.problem !== shared && <span className="block text-ask">{p.problem}</span>}
            </>
          }
        >
          <Switch on={p.state !== "off"} label={p.title} disabled={looking || p.state === "hand" || (p.state === "off" && p.problem !== null)} onChange={() => void turn(p)} />
        </Row>
      ))}
      {wish && <Confirm client={client} wish={wish} onClose={() => (setWish(null), refresh())} />}
    </Section>
  );
}

const Notice = ({ text, children }: { text: string; children?: React.ReactNode }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-2.5 text-sm">
    <p className="min-w-0 flex-[1_1_240px] text-ask [overflow-wrap:anywhere]">{text}</p>
    {children}
  </div>
);

function Confirm({ client, wish, onClose }: { client: WsClient; wish: Wish; onClose: () => void }) {
  const { run, phase, error } = useAction({ again: true });
  const { plan } = wish;
  return (
    <Dialog title={wish.title} onClose={onClose} className="max-h-[92dvh] w-[min(46rem,94vw)]! text-left">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {onlyPlace(plan) && <p>It looks in the new folder from now on. The scripts are the same, and the settings of Claude Code don’t change.</p>}
        {plan.scripts.length > 0 && (
          <section aria-label="Scripts" className="flex flex-col gap-1.5">
            <h3 className="font-medium">Code that then runs on this computer</h3>
            <p className="text-sm text-quiet">These scripts are from your skills repo. The app keeps a copy of them as they are now and runs only that. When a colleague changes them, you are asked again.</p>
            {plan.scripts.map((s) => (
              <details key={s.name} open={s.before !== null}>
                <summary className="cursor-pointer py-1 font-mono text-sm">
                  {s.name}
                  {s.after === null && ", removed"}
                </summary>
                <Changes before={s.before} after={s.after ?? ""} />
              </details>
            ))}
          </section>
        )}
        {plan.files.map((f) => (
          <section key={f.path} aria-label={f.path} className="flex flex-col gap-1.5">
            <h3 className="font-medium [overflow-wrap:anywhere]">{f.before === null ? `${f.path} is a new file` : f.after === null ? `${f.path} is removed, it was made only for this` : `These lines change in ${f.path}`}</h3>
            <Changes before={f.before} after={f.after ?? ""} />
          </section>
        ))}
        {plan.files.length > 0 && <p className="text-sm text-quiet">Everything else in there stays as it is, and a copy of the old file is kept beside it. New sessions of Claude Code use it.</p>}
      </div>
      <footer className="flex flex-col gap-2 border-t border-line p-4">
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button look="main" disabled={phase !== "ready"} onClick={() => void run(async () => (await client.request("terminal.apply", { want: wish.want, update: wish.update, version: plan.version }), onClose()))}>
            {phase !== "ready" ? "Saving…" : wish.go}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
