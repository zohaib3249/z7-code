import { useEffect, useMemo, useState } from "react";
import { atText, type HeldChat, type LimitsView } from "../../../shared/limits.ts";
import { PROVIDERS } from "../../../shared/providers.ts";
import type { Settings } from "../../../shared/protocol.ts";
import { askedText, dollarText, goesOnText, letGoText, level, markKey, markText, percentText, readMark, resetText, shownWindows, stopsNow, type Level, type MarkKey } from "../logic/limits.ts";
import { chatHref } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, ErrorText, Link, TextField } from "../ui/bits.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { Select } from "../ui/Select.tsx";
import { choices } from "../logic/pick.ts";
import { More } from "../ui/chat/LimitLine.tsx";
import { ModelPicker, useProviders } from "../ui/ModelPicker.tsx";
import { modelWords } from "../logic/models.ts";
import { Mark } from "../ui/Mark.tsx";
import { useAction, useAnswer, useNow, useShell } from "../ui/hooks.ts";
import { CheckRow, NumberRow, Row, Section, useSave } from "../ui/settings/bits.tsx";
import { SettingsBones } from "../ui/PageBones.tsx";
import { SettingsFrame } from "../ui/settings/Frame.tsx";

const WARN_BEFORE = 5;

/** How much of Claude is used, the percent where all agents stop once, and what is stopped. */
export function Limits({ client }: { client: WsClient }) {
  const saved = useAnswer(client, "settings.get", {}, ["settings"]);
  const view = useAnswer(client, "limits.get", {}, ["limits", "settings", "decisions"]);
  const shell = useShell(client);
  const now = useNow();
  // A chat that began or ended changes what is used, and an open page stays true.
  const states = useMemo(() => shell.data?.threads.map((t) => t.runState).join(), [shell.data]);
  const minute = Math.floor(now / 60_000);
  const { refresh } = view;
  useEffect(refresh, [states, minute, refresh]);
  const [asks, setAsks] = useState<"stop" | "go" | null>(null);
  const go = useAction({ again: true });
  const others = useProviders(client).filter((p) => p.id !== "claude" && p.on && p.state === "ready");

  if (!saved.data || !view.data) {
    const error = saved.error ?? view.error;
    if (!error) return <SettingsBones page="limits" />;
    return (
      <Blank title="Limits could not be loaded">
        <ErrorText>{error}</ErrorText>
        <Button
          onClick={() => {
            saved.refresh();
            view.refresh();
          }}
        >
          Try again
        </Button>
      </Blank>
    );
  }
  const { settings } = saved.data;
  const v = view.data;
  const consequence = letGoText(v.stops);
  const letGo = () => client.request("limits.letGo", {});
  const byYou = v.stops.some((s) => s.why === "you");

  return (
    <SettingsFrame
      page="limits"
      end={
        v.stops.length > 0 ? (
          <Button look="main" disabled={go.phase !== "ready"} onClick={() => (consequence === null ? void go.run(letGo) : setAsks("go"))}>
            Let them go on
          </Button>
        ) : (
          <Button onClick={() => setAsks("stop")}>Stop all agents now</Button>
        )
      }
    >
      <div role="status" className={`rounded-lg border px-4 py-3 ${v.stops.length > 0 ? "border-ask/50" : "border-line bg-card"}`}>
        {v.stops.length === 0 ? (
          <p>
            {v.working === 0 ? "No agent is at work" : v.working === 1 ? "1 agent is at work" : `${v.working} agents are at work`}
            <span className="text-quiet">. Nothing is stopped.</span>
          </p>
        ) : (
          v.stops.map((s) => (
            <p key={s.why}>
              <span className="text-ask">{s.text}</span> <span className="text-quiet">{goesOnText(s, now)}</span>
            </p>
          ))
        )}
        {v.stops.length > 0 && !byYou && (
          <Button look="quiet" className="mt-1 -ml-3" onClick={() => setAsks("stop")}>
            Stop all agents until I say so
          </Button>
        )}
        <ErrorText>{view.error ?? go.error}</ErrorText>
      </div>

      {v.held.length > 0 && (
        <Section title="Stopped chats">
          <ul>
            {v.held.map((c) => (
              <Held key={c.threadId} client={client} chat={c} now={now} />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Claude’s own limits" about="Set a percent to stop all agents there. It counts once, then it is empty again.">
        <Windows client={client} view={v} settings={settings} now={now} />
        <Itself client={client} settings={settings} />
        <AtLimit client={client} settings={settings} />
      </Section>

      {others.map((p) => (
        <Section key={p.id} title={p.id === "api" ? "Limits of your API models" : `${PROVIDERS[p.id]}’s limits`}>
          <div className="py-3.5">
            <More client={client} provider={p.id} of={{}} now={now} page />
          </div>
        </Section>
      ))}

      <Chats client={client} settings={settings} />

      <Section title="Used today" about="What Claude says the work is worth. It stops nothing.">
        <Cost view={v} />
      </Section>

      <p className="px-1 text-sm text-quiet">When all agents stop, nothing is lost. Automations, planned messages and work in other repos wait too. Programs an agent started, like a dev server, keep running: they don’t use Claude.</p>

      {asks === "stop" && (
        <Confirm title="Stop all agents" yes="Stop all agents" work={() => client.request("limits.stopAll", {})} onClose={() => setAsks(null)}>
          Every agent stops after the step it is at, and nothing new starts until you let them go on. Nothing is lost.
        </Confirm>
      )}
      {asks === "go" && (
        <Confirm title="Let them go on" yes="Let them go on" look="main" work={letGo} onClose={() => setAsks(null)}>
          {consequence}
        </Confirm>
      )}
    </SettingsFrame>
  );
}

const FILL: Record<Level, string> = { ok: "bg-main", near: "bg-ask", full: "bg-bad" };
/** The same as the words beside it, so it is not read out. `mark` = where everything stops. */
function Bar({ percent, mark = null, look }: { percent: number; mark?: number | null; look: Level }) {
  return (
    <div aria-hidden className="relative mt-2.5 h-2 rounded-full bg-hover">
      <div className={`h-full rounded-full ${FILL[look]}`} style={{ width: `${Math.min(100, percent)}%` }} />
      {mark !== null && mark < 100 && <span className="absolute -inset-y-1 w-0.5 bg-ink" style={{ left: `calc(${mark}% - 1px)` }} />}
    </div>
  );
}

const ROW = "border-t border-line py-3.5 first:border-t-0";

function Windows({ client, view: v, settings, now }: { client: WsClient; view: LimitsView; settings: Settings; now: number }) {
  const asked = askedText(v.windows[0]?.at, v.asking, now);
  const again = useAction({ again: true });
  return (
    <>
      <ul>
        {shownWindows(v).map((w) => {
          const key = markKey(w.id);
          const mark = key && settings[key];
          const used = w.percent ?? 0;
          return (
            <li key={w.id} className={ROW}>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-[1_1_220px]">
                  <p>{w.name}</p>
                  {w.at !== "" && <p className="text-sm text-quiet">{resetText(w, now)}</p>}
                </div>
                <p className="text-lg font-medium tabular-nums">{w.percent === null ? <span className="text-sm font-normal text-quiet">Not known yet</span> : percentText(used)}</p>
              </div>
              <Bar percent={used} mark={mark} look={level(used, mark ?? 100, (mark ?? 95) - (mark === null ? 0 : WARN_BEFORE))} />
              {key && <Mark client={client} view={v} settings={settings} setting={key} name={w.name} now={now} />}
            </li>
          );
        })}
      </ul>
      <div className="flex items-start gap-3 border-t border-line py-3 text-sm text-quiet">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {v.problem && <p className={v.works ? "" : "text-ask"}>{v.problem}</p>}
        {asked && <p>{asked}</p>}
        {v.windows.length === 0 && !v.problem && !asked && <p>Not asked yet. The numbers come in a few seconds.</p>}
        {v.windows.length > 0 && <p>What you do with Claude elsewhere counts here too, but only the agents of this app are stopped.</p>}
        <ErrorText>{again.error}</ErrorText>
        </div>
        <Button disabled={again.phase !== "ready" || v.asking} onClick={() => void again.run(() => client.request("limits.get", { again: true }))}>
          {v.asking ? "Asking…" : "Refresh"}
        </Button>
      </div>
    </>
  );
}

/** What it cost. Nothing depends on it. */
function Cost({ view: { today, chats } }: { view: LimitsView }) {
  return (
    <>
      <div className="py-3.5">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span>All chats together</span>
          <span className="text-lg font-medium tabular-nums">about {dollarText(today.used)}</span>
        </p>
        <p className="text-sm text-quiet">{today.beside >= 0.005 && `${dollarText(today.beside)} of it went to small jobs outside of the chats. `}An answer counts when it ends.</p>
      </div>
      {chats.length > 0 && (
        <div className="overflow-x-auto border-t border-line py-3">
          <table className="w-full text-sm">
            <thead className="text-left text-quiet">
              <tr>
                <th className="pb-1.5 font-normal">Used the most today</th>
                <th className="pb-1.5 pl-4 text-right font-normal">Today</th>
                <th className="pb-1.5 pl-4 text-right font-normal">In all</th>
              </tr>
            </thead>
            <tbody>
              {chats.map((c, i) => (
                <tr key={c.threadId ?? i} className="border-t border-line align-top">
                  <td className="py-2 [overflow-wrap:anywhere]">
                    {c.threadId === null ? (
                      <span className="text-quiet">{c.title}</span>
                    ) : (
                      <Link href={chatHref(c.threadId)} className="hover:underline">
                        {c.title}
                      </Link>
                    )}
                  </td>
                  <td className="py-2 pl-4 text-right whitespace-nowrap tabular-nums">{dollarText(c.today)}</td>
                  <td className="py-2 pl-4 text-right whitespace-nowrap text-quiet tabular-nums">{dollarText(c.all)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Held({ client, chat: c, now }: { client: WsClient; chat: HeldChat; now: number }) {
  const go = useAction({ again: true });
  return (
    <li className={`flex flex-wrap items-center gap-x-4 gap-y-1.5 ${ROW}`}>
      <div className="min-w-0 flex-[1_1_200px]">
        <Link href={chatHref(c.threadId)} className="[overflow-wrap:anywhere] hover:underline">
          {c.title}
        </Link>
        <p className="text-sm text-quiet">
          {c.state}
          {c.goesOnAt !== null && `. Goes on ${atText(c.goesOnAt, now)}`}
        </p>
        <ErrorText>{go.error}</ErrorText>
      </div>
      {c.canGo && (
        <Button aria-label={`Let “${c.title}” go on`} disabled={go.phase !== "ready"} onClick={() => void go.run(() => client.request("limits.goOn", { threadId: c.threadId }))}>
          Go on anyway
        </Button>
      )}
    </li>
  );
}

function Itself({ client, settings }: { client: WsClient; settings: Settings }) {
  const saver = useSave(client);
  return <CheckRow title="Go on by itself after the reset" about={settings.goOnAfterReset ? "What a limit stopped goes on where it was, in the same order" : "What a limit stopped waits until you let it go on here"} on={settings.goOnAfterReset} saver={saver} onChange={(goOnAfterReset) => void saver.save({ goOnAfterReset })} />;
}

const AT_LIMIT = { wait: "Wait for the reset", ask: "Ask me in the chat", switch: "Go on with another program" } as const;

/** What a chat does when Claude's own limit stops it: wait, offer another program, or go on with one at once. */
function AtLimit({ client, settings }: { client: WsClient; settings: Settings }) {
  const [how, which] = [useSave(client), useSave(client)];
  const providers = useProviders(client);
  const [choosing, setChoosing] = useState(false);
  const own = settings.limitModel;
  const first = providers.filter((p) => p.id !== "claude" && p.on && p.state === "ready").flatMap((p) => p.models)[0]?.id ?? "";
  const about = { wait: "The chat stops until Claude’s limit resets", ask: "The chat offers a button to go on with another program", switch: "The chat goes on at once with another program, with all it knows" }[settings.atClaudeLimit];
  return (
    <>
      <Row title="When Claude’s limit is reached" about={about} below={how.says}>
        <Select aria-label="When Claude’s limit is reached" className="text-sm" value={settings.atClaudeLimit} disabled={how.busy} onPick={(atClaudeLimit) => void how.save({ atClaudeLimit })} options={choices(AT_LIMIT)} />
      </Row>
      {settings.atClaudeLimit !== "wait" && (
        <>
          <CheckRow title="Pick the program by itself" about={own === null ? "The strongest model of a program that still has room" : `Goes on with ${modelWords(providers, own)} while it has room`} on={own === null && !choosing} saver={which} onChange={(auto) => (auto ? (setChoosing(false), void which.save({ limitModel: null })) : setChoosing(true))} />
          {(own !== null || choosing) && first !== "" && (
            <Row title="Go on with" about="Used only while its own plan has room">
              <ModelPicker client={client} account={null} providers={providers.filter((p) => p.id !== "claude")} model={own ?? first} effort={null} disabled={which.busy} onPick={(model) => (setChoosing(false), void which.save({ limitModel: model }))} />
            </Row>
          )}
        </>
      )}
    </>
  );
}

function Chats({ client, settings }: { client: WsClient; settings: Settings }) {
  const [minutes, atOnce, helpers] = [useSave(client), useSave(client), useSave(client)];
  return (
    <Section title="Chats">
      <NumberRow title="Minutes of work per chat" about="Then the agent stops and asks you. Waiting for you does not count" value={settings.minutesPerChat} saver={minutes} onSave={(minutesPerChat) => minutes.save({ minutesPerChat })} />
      <NumberRow title="Chats at the same time" about="More chats wait. One that waits for you doesn’t count" value={settings.agentsAtOnce} saver={atOnce} onSave={(agentsAtOnce) => atOnce.save({ agentsAtOnce })} />
      <NumberRow title="Helpers at the same time in one chat" about="How many helpers the main agent can run side by side. More is faster but costs more tokens" value={settings.helpersAtOnce} saver={helpers} onSave={(helpersAtOnce) => helpers.save({ helpersAtOnce })} />
      <HelpersModel client={client} settings={settings} />
    </Section>
  );
}

/** Puts every helper on one model, like one of Codex. The app holds to it: Claude can't start them as its own then. */
function HelpersModel({ client, settings }: { client: WsClient; settings: Settings }) {
  const saver = useSave(client);
  const providers = useProviders(client);
  const [choosing, setChoosing] = useState(false);
  const own = settings.helpersModel;
  const first = providers.filter((p) => p.on && p.state === "ready").flatMap((p) => p.models)[0]?.id ?? "";
  return (
    <>
      <CheckRow title="Helpers use the chat's model" about={own === null ? "Each helper works with the model of its chat" : `Every helper starts on ${modelWords(providers, own)}`} on={own === null && !choosing} saver={saver} onChange={(same) => (same ? (setChoosing(false), void saver.save({ helpersModel: null })) : setChoosing(true))} />
      {(own !== null || choosing) && (
        <Row title="Model for helpers" about="Pick one of Codex to have every helper run on Codex. It holds for new answers">
          <ModelPicker client={client} account={null} providers={providers} model={own ?? first} effort={null} disabled={saver.busy} onPick={(model) => (setChoosing(false), void saver.save({ helpersModel: model }))} />
        </Row>
      )}
    </>
  );
}
