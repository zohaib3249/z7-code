import { useRef, useState } from "react";
import type { AutomationDraft, AutomationFields, Job } from "../../../../shared/protocol.ts";
import { missing } from "../../logic/automations.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import type { Lists } from "./AutomationCard.tsx";
import { Form } from "./Form.tsx";

const IDEAS = ["Every Monday, update packages and open a pull request", "When a ticket gets the label bug, find the cause and write a failing test", "When my pull request waits 3 days for a review, remind me", "When my pull request has a conflict, bring main in and solve it"];
type Writing = Job<{ text: string }, AutomationDraft>;

/** From a sentence to an automation the user has read. */
export function AddOwn({ client, lists, connected }: { client: WsClient; lists: Lists; connected: boolean }) {
  const written = useAnswer(client, "automations.written", {}, ["jobs"]);
  const [text, setText, forgetText] = useKept("automations:own", "");
  const ask = useOnce();
  const end = useOnce();
  const box = useRef<HTMLTextAreaElement>(null);
  const job: Writing | null = written.data?.job ?? null;
  const running = job?.status === "running";
  const draft = job?.status === "done" ? job.result : null;
  const go = () => text.trim() !== "" && !running && connected && ask.run((commandId) => client.request("automations.write", { commandId, text: text.trim() }));
  return (
    <section aria-label="Add your own" className="flex flex-col gap-2.5">
      <label htmlFor="own-automation" className="px-1 font-medium">
        Add your own
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        className="flex flex-wrap items-end gap-2 rounded-md border border-edge bg-card p-1 pl-2.5 focus-within:border-quiet/70"
      >
        <textarea
          id="own-automation"
          ref={box}
          rows={1}
          value={text}
          maxLength={2000}
          placeholder={IDEAS[1]}
          onChange={(e) => {
            ask.fresh();
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            go();
          }}
          className="field-sizing-content max-h-40 min-h-8 min-w-0 flex-[1_1_260px] resize-none bg-transparent py-1.5 outline-none placeholder:text-quiet"
        />
        <Button look="main" type="submit" className="max-sm:w-full" disabled={ask.busy || running || !connected || text.trim() === ""}>
          {running || ask.busy ? "Reading it…" : "Set it up"}
        </Button>
      </form>
      <ErrorText>{ask.error ?? written.error}</ErrorText>
      {running && (
        <p role="status" className="flex items-center gap-3 text-sm text-quiet">
          Claude turns your words into when, what and where.
          <Button look="quiet" onClick={() => end.run(() => client.request("jobs.stop", { id: job.id }))}>
            Stop
          </Button>
        </p>
      )}
      {job && !running && !draft?.fields && (job.status !== "stopped" || job.error) && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-ask/60 px-3 py-3">
          <p className="min-w-40 flex-1 [overflow-wrap:anywhere]">{draft?.said ?? job.error ?? "Claude did not finish this. Try again."}</p>
          <Button look="quiet" onClick={() => end.run(async () => { await client.request("jobs.forget", { id: job.id }); box.current?.focus(); })}>
            OK
          </Button>
        </div>
      )}
      {job && draft?.fields && <Read key={job.id} client={client} job={job} said={draft.said} fields={draft.fields} lists={lists} connected={connected} saved={() => { setText(""); forgetText(); }} />}
      {!running && !draft?.fields && (
        <details className="px-1">
          <summary className="text-sm text-quiet hover:text-ink">Ideas</summary>
          <div className="flex flex-col items-start pt-1 pl-4">
          {IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => {
                ask.fresh();
                setText(idea);
                box.current?.focus();
              }}
              className="-mx-2.5 rounded-md px-2.5 py-1 text-left text-sm text-quiet hover:bg-hover hover:text-ink"
            >
              {idea}
            </button>
          ))}
          </div>
        </details>
      )}
      <p className="px-1 text-sm text-quiet">Say it in your own words. You see what it will do before it turns on.</p>
      <ErrorText>{end.error}</ErrorText>
    </section>
  );
}

/** What Claude understood, to correct before anything is saved. */
function Read({ client, job, said, fields, lists, connected, saved }: { client: WsClient; job: Writing; said: string; fields: AutomationFields; lists: Lists; connected: boolean; saved: () => void }) {
  const [f, setF, forget] = useKept<AutomationFields>(`automation-draft:${job.id}`, fields);
  const [doing, setDoing] = useState<"on" | "off" | "away" | null>(null);
  const act = useOnce();
  const wrong = missing(f);
  const end = async () => {
    await client.request("jobs.forget", { id: job.id });
    forget();
  };
  const save = (on: boolean) => {
    setDoing(on ? "on" : "off");
    // The id of what Claude wrote: saved twice it is still one.
    act.run(async () => {
      const { saved: id } = await client.request("automations.save", { id: null, commandId: job.id, fields: f });
      if (on) await client.request("automations.turn", { id, on: true });
      saved();
      await end();
    });
  };
  const busy = act.busy || !connected;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-edge p-4">
      <p className="[overflow-wrap:anywhere]">{said}</p>
      <Form f={f} change={setF} whole onlyDrafts={false} repos={lists.repos} agents={lists.agents} />
      {wrong && <p className="text-sm text-ask">{wrong}</p>}
      <div className="flex flex-wrap gap-2">
        <Button look="main" disabled={busy || wrong !== null} onClick={() => save(true)}>
          {act.busy && doing === "on" ? "Turning on…" : "Turn it on"}
        </Button>
        <Button disabled={busy || wrong !== null} onClick={() => save(false)}>
          Save it, but off
        </Button>
        <Button
          look="quiet"
          disabled={busy}
          onClick={() => {
            setDoing("away");
            act.run(end);
          }}
        >
          Throw it away
        </Button>
      </div>
      <ErrorText>{act.error}</ErrorText>
    </div>
  );
}
