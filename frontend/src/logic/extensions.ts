import type { ExtensionList, ExtensionParts, ThemeParts } from "../../../shared/extensions.ts";
import type { WsClient } from "../rpc/socket.ts";
import { iconSet, themeNames } from "./extensionLook.ts";
import type { IconSet } from "./fileIcons.ts";
import { isDark, onTheme } from "./theme.ts";

/** What added extensions bring, as it counts now. */
export interface Extras {
  theme: ThemeParts | null;
  /** The theme's colours under the app's own names. */
  names: Record<string, string> | null;
  icons: IconSet | null;
  /** All that were added, for snippets and languages. Not read before the editor asks for it. */
  all: readonly ExtensionParts[];
}
const NONE: Extras = { theme: null, names: null, icons: null, all: [] };

let now: Extras = NONE;
let list: ExtensionList | null = null;
let forEditor = false;
const read = new Map<string, Promise<ExtensionParts | null>>();
const icons = new Map<string, IconSet>();
const listeners = new Set<() => void>();
export const extras = (): Extras => now;
export function onExtras(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Each version is fetched once. */
function partsOf(id: string, version: string): Promise<ExtensionParts | null> {
  const key = `${id}@${version}`;
  let one = read.get(key);
  if (!one) {
    one = fetch(`/api/extension/${encodeURIComponent(id)}`).then(
      (r) => (r.ok ? (r.json() as Promise<ExtensionParts>) : null),
      () => null,
    );
    read.set(key, one);
    // Asked again next time.
    void one.then((got) => got === null && read.delete(key));
  }
  return one;
}

let round = 0;
async function settle(): Promise<void> {
  const mine = ++round;
  if (!list) return;
  const { extensions, use } = list;
  const wanted = isDark() ? use.dark : use.light;
  const needed = extensions.filter((e) => (forEditor && (e.snippets > 0 || e.languages.length > 0)) || [wanted, use.icons].some((id) => id?.startsWith(`${e.id}#`)));
  const all = (await Promise.all(needed.map((e) => partsOf(e.id, e.version)))).filter((p) => p !== null);
  if (mine !== round) return;
  const theme = all.flatMap((p) => p.themes).find((t) => t.id === wanted) ?? null;
  const set = all.flatMap((p) => p.icons.map((i) => ({ i, key: `${i.id}@${p.row.version}` }))).find(({ i }) => i.id === use.icons);
  if (set && !icons.has(set.key)) icons.set(set.key, iconSet(set.i));
  const next: Extras = { theme, names: theme && themeNames(theme), icons: set ? icons.get(set.key)! : null, all };
  if (next.theme === now.theme && next.icons === now.icons && next.all.length === now.all.length && next.all.every((p, i) => p === now.all[i])) return;
  now = next;
  for (const tell of [...listeners]) tell();
}
/** The editor is here: snippets and languages are of use from now on. */
export function forTheEditor(): void {
  forEditor = true;
  void settle();
}

/** For as long as the app is open. Gives back how to stop. */
export function followExtensions(client: WsClient): () => void {
  const again = () =>
    void client.request("extensions.list", {}).then(
      (got) => ((list = got), settle()),
      // Asked again with the next connection.
      () => {},
    );
  if (client.status === "open") again();
  const offs = [client.onChanged((what) => (what === "extensions" || what === null) && again()), client.onStatus(() => client.status === "open" && again()), onTheme(() => void settle())];
  return () => offs.forEach((off) => off());
}
