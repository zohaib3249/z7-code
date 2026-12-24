import { useState } from "react";
import type { Connected } from "../../../../shared/protocol.ts";
import { needCount } from "../../logic/automations.ts";
import { boardGroups, fits, othersOf, type BoardGroup } from "../../logic/jira.ts";
import { ticketHref } from "../../logic/route.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { goTo, useAnswer } from "../hooks.ts";
import { Group, Leaf, More, Note, NoteLink, useTree } from "./tree.tsx";

/** More than these are folded away, and there is a field to find one. */
const FEW_BOARDS = 8;
const STEP = 30;
const many = (n: number) => (n === 1 ? "1 ticket" : `${n} tickets`);

/** Jira, its boards, and the tickets on each. */
export function JiraPart({ client, jira }: { client: WsClient; jira: Connected["jira"] }) {
  const { open, turn } = useTree();
  const [typed, setTyped] = useState("");
  const { boards, rest, restTitle } = boardGroups(jira);
  const { state, tickets, problem, noBoards, placing } = jira;
  const words = typed.trim().toLowerCase();
  const found = boards.filter((b) => b.name.toLowerCase().includes(words) || b.project?.toLowerCase().includes(words));
  const all = open("jira:boards", false) || words !== "";
  const shown = all ? found : found.slice(0, FEW_BOARDS);
  return (
    <Group id="jira" level={0} name="Jira" needs={needCount(tickets)} about={state === "none" ? "Not connected" : boards.length === 0 ? (tickets.length === 0 ? "Nothing open" : many(tickets.length)) : boards.length === 1 ? "1 board" : `${boards.length} boards`} strong>
      {state === "none" && (
        <Note level={0}>
          See your boards and tickets here. <NoteLink href={settingsHref("apps")}>Connect Jira</NoteLink>
        </Note>
      )}
      {problem && (
        <Note level={0}>
          {problem} {state === "signed-out" && <NoteLink href={settingsHref("apps")}>Open Settings</NoteLink>}
        </Note>
      )}
      {placing && boards.length === 0 && <Note level={0}>Looking for your boards…</Note>}
      {noBoards && <Note level={0}>{noBoards}</Note>}
      {boards.length > FEW_BOARDS && (
        <li className="py-1 pr-2.5 pl-[30px]">
          <TextField type="search" aria-label="Find a board" placeholder="Find a board" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setTyped("")} className="w-full text-sm!" />
        </li>
      )}
      {shown.map((b) => (
        <Board key={b.id} client={client} b={b} />
      ))}
      {boards.length > 0 && found.length === 0 && <Note level={0}>No board has this name.</Note>}
      {words === "" && found.length > FEW_BOARDS && (
        <More level={0} onClick={() => turn("jira:boards", false)}>
          {all ? "Show fewer boards" : `Show ${found.length - shown.length} more ${found.length - shown.length === 1 ? "board" : "boards"}`}
        </More>
      )}
      {boards.length === 0 && rest.map((t) => <Leaf key={t.key} r={t} level={0} />)}
      {boards.length > 0 && rest.length > 0 && words === "" && (
        <Group id="jira:none" level={1} name={restTitle} needs={needCount(rest)} about={String(rest.length)}>
          {rest.map((t) => (
            <Leaf key={t.key} r={t} level={1} />
          ))}
        </Group>
      )}
      {state !== "none" && !problem && !placing && boards.length === 0 && tickets.length === 0 && <Note level={0}>No open ticket is yours.</Note>}
    </Group>
  );
}

function Board({ client, b }: { client: WsClient; b: BoardGroup }) {
  const { open, turn } = useTree();
  const id = `jira:${b.id}`;
  const mine = b.mine ?? [];
  const everyone = open(`${id}:all`, false);
  return (
    <Group id={id} level={1} name={b.project ? `${b.name} (${b.project})` : b.name} needs={b.needs} usual={mine.length > 0} about={b.mine === null ? "" : mine.length === 0 ? "None yours" : `${mine.length} yours`}>
      {mine.map((t) => (
        <Leaf key={t.key} r={t} level={1} />
      ))}
      {mine.length === 0 && <Note level={1}>{b.mine === null ? "Which of them are yours is not known yet." : "No open ticket here is yours."}</Note>}
      <More level={1} on={everyone} onClick={() => turn(`${id}:all`, false)}>
        {everyone ? "Hide everyone else’s" : "Show everyone’s"}
      </More>
      {everyone && <Others client={client} b={b} />}
    </Group>
  );
}

function Others({ client, b }: { client: WsClient; b: BoardGroup }) {
  const { data, error, refresh } = useAnswer(client, "jira.board", { board: b.id }, ["tickets", "jira"]);
  const [typed, setTyped] = useState("");
  const [most, setMost] = useState(STEP);
  if (!data) {
    return (
      <Note level={1}>
        {error ? (
          <span className="flex flex-col items-start gap-2">
            <ErrorText>{error}</ErrorText>
            <Button onClick={refresh}>Try again</Button>
          </span>
        ) : (
          "Loading…"
        )}
      </Note>
    );
  }
  const others = othersOf(typed.trim() === "" ? data.tickets : data.tickets.filter((t) => fits(t, typed.trim())), b.mine ?? []);
  const field = data.tickets.length > STEP;
  return (
    <>
      {field && (
        <li className="py-1 pr-2.5 pl-[44px]">
          <TextField
            type="search"
            aria-label={`Find a ticket on ${b.name}`}
            placeholder="Number, words or a person"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setMost(STEP);
            }}
            onKeyDown={(e) => (e.key === "Escape" ? setTyped("") : e.key === "Enter" && /^\s*[a-z][a-z0-9_]*-\d+\s*$/i.test(typed) && goTo(ticketHref(typed)))}
            className="w-full text-sm!"
          />
        </li>
      )}
      {others.slice(0, most).map((t) => (
        <Leaf key={t.key} r={t} level={1} />
      ))}
      {others.length > most && (
        <More level={1} onClick={() => setMost(most + STEP)}>
          Show {Math.min(STEP, others.length - most)} more of {others.length - most}
        </More>
      )}
      {others.length === 0 && <Note level={1}>{typed.trim() === "" ? "Nobody else has a ticket here." : "None of the others here fits. A whole number like APP-133 and Enter opens any ticket."}</Note>}
      {data.more && others.length <= most && <Note level={1}>Jira has more than are shown here. Type a whole number and press Enter to open one of them.</Note>}
    </>
  );
}
