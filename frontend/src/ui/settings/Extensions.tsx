import { useState } from "react";
import type { ExtensionFound, ExtensionKind, ExtensionList, ExtensionRow, ExtensionUse } from "../../../../shared/extensions.ts";
import { sizeText } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { useSearched } from "../long.tsx";
import { Select } from "../Select.tsx";
import { PartRow, Row, Section } from "./bits.tsx";

const KINDS: Record<ExtensionKind, { name: string; find: string }> = {
  themes: { name: "Colours", find: "Search colours, like Dracula" },
  icons: { name: "Icons", find: "Search icon sets" },
  snippets: { name: "Snippets", find: "Search snippets, like React" },
  languages: { name: "Languages", find: "Search a language, like Zig" },
};
const count = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
const has = (e: ExtensionRow): string =>
  [e.themes.length > 0 && count(e.themes.length, "colour theme"), e.icons.length > 0 && count(e.icons.length, "icon set"), e.snippets > 0 && count(e.snippets, "snippet"), e.languages.length > 0 && `colours for ${e.languages.slice(0, 4).join(", ")}${e.languages.length > 4 ? ` and ${e.languages.length - 4} more` : ""}`].filter(Boolean).join(", ");

/** Light extensions of VS Code: what is used, what is here, and more to add. */
export function ExtensionsSection({ client }: { client: WsClient }) {
  const { data, error } = useAnswer(client, "extensions.list", {}, ["extensions"]);
  const [removing, setRemoving] = useState<ExtensionRow | null>(null);
  const use = useAction({ again: true });
  const list = useSearched(data?.extensions ?? [], (e) => `${e.title} ${e.id} ${e.languages.join(" ")}`, "Search what you added");
  if (error) return <ErrorText>{error}</ErrorText>;
  const looks = (of: (e: ExtensionRow) => { id: string; title: string }[]) => (data?.extensions ?? []).flatMap(of);
  const pick = (patch: Partial<ExtensionUse>) => void use.run(() => client.request("extensions.use", patch));
  const picks = [
    { key: "dark", title: "Colours when it is dark", list: looks((e) => e.themes.filter((t) => t.dark)) },
    { key: "light", title: "Colours when it is light", list: looks((e) => e.themes.filter((t) => !t.dark)) },
    { key: "icons", title: "Icons of files", list: looks((e) => e.icons) },
  ] as const;
  return (
    <>
      {picks.some((p) => p.list.length > 0) && (
        <Section title="Used now">
          {picks.filter((p) => p.list.length > 0).map((p) => (
            <Row key={p.key} title={p.title}>
              <Select aria-label={p.title} value={data!.use[p.key] ?? ""} onPick={(id) => pick({ [p.key]: id === "" ? null : id })} options={[{ value: "", label: "Z7 Code’s own" }, ...p.list.map((l) => ({ value: l.id, label: l.title }))]} />
            </Row>
          ))}
          <ErrorText>{use.error}</ErrorText>
        </Section>
      )}
      {data && data.extensions.length > 0 && (
        <Section title="Added">
          <PartRow>{list.find}</PartRow>
          {list.shown.map((e) => (
            <Row key={e.id} title={e.title} about={`${has(e)} · ${sizeText(e.sizeBytes)}${e.leftOut ? " · its program is left out" : ""}`}>
              <Button look="quiet" aria-label={`Remove ${e.title}`} onClick={() => setRemoving(e)}>
                Remove
              </Button>
            </Row>
          ))}
          {list.found.length === 0 && <Row title="Nothing has these words" />}
          <PartRow>{list.more}</PartRow>
        </Section>
      )}
      <Find client={client} list={data} />
      {removing && (
        <Confirm title={`Remove ${removing.title}?`} yes="Remove" onClose={() => setRemoving(null)} work={() => client.request("extensions.remove", { id: removing.id })}>
          Its colours, icons and snippets are gone from your code page. You can add it again.
        </Confirm>
      )}
    </>
  );
}

function Find({ client, list }: { client: WsClient; list: ExtensionList | null }) {
  const [kind, setKind] = useState<ExtensionKind>("themes");
  const [words, setWords] = useState("");
  const [asked, setAsked] = useState("");
  const { data, error } = useAnswer(client, "extensions.search", { text: asked, kind }, []);
  return (
    <Section title="Add more" about="From Open VSX, an open shop for VS Code extensions. Only colours, icons, snippets and languages are taken. No program in them is run.">
      <form
        className="flex flex-wrap items-center gap-2 border-t border-line py-3"
        onSubmit={(e) => {
          e.preventDefault();
          setAsked(words.trim());
        }}
      >
        <Select aria-label="What to look for" value={kind} onPick={setKind} options={(Object.keys(KINDS) as ExtensionKind[]).map((k) => ({ value: k, label: KINDS[k].name }))} />
        <TextField type="search" aria-label="Search extensions" placeholder={KINDS[kind].find} value={words} onChange={(e) => setWords(e.target.value)} className="min-w-0 flex-[1_1_180px]" />
        <Button type="submit">Search</Button>
      </form>
      {error ? <ErrorText>{error}</ErrorText> : !data ? <p className="border-t border-line py-3 text-quiet">Searching…</p> : data.found.length === 0 ? <p className="border-t border-line py-3 text-quiet">Nothing with these words. Try fewer of them.</p> : data.found.map((f) => <Found key={f.id} client={client} found={f} here={list?.extensions.some((e) => e.id.toLowerCase() === f.id.toLowerCase()) ?? f.here} />)}
    </Section>
  );
}

function Found({ client, found, here }: { client: WsClient; found: ExtensionFound; here: boolean }) {
  const add = useAction({ again: true });
  return (
    <Row
      title={found.title}
      about={
        <>
          {found.about && <p className="line-clamp-2">{found.about}</p>}
          <p>{`${found.id} · ${count(found.downloads, "download")}`}</p>
        </>
      }
      below={<ErrorText>{add.error}</ErrorText>}
    >
      {here ? (
        <span className="text-sm text-quiet">Added</span>
      ) : (
        <Button aria-label={`Add ${found.title}`} disabled={add.phase !== "ready"} onClick={() => void add.run(() => client.request("extensions.add", { id: found.id }))}>
          {add.phase === "ready" ? "Add" : "Adding…"}
        </Button>
      )}
    </Row>
  );
}
