import { useEffect } from "react";
import type { ArtifactRow } from "../../../../shared/protocol.ts";
import { type Held, readInside, svgAddress, withFiles } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { drawOnce } from "./draw.ts";
import { coloursFor } from "./look.ts";
import { pageOf, paint } from "./out.tsx";
import { frameHost } from "./port.ts";

const [WIDTH, HEIGHT] = [480, 300];
/** A page is looked at in this width, then made small. */
const PAGE_WIDTH = 960;
const HAS_PICTURE = new Set(["component", "page", "diagram", "picture"]);
/** Tried already in this tab, with or without luck. */
const tried = new Set<string>();
const line: (() => Promise<void>)[] = [];
let busy = false;

async function work() {
  if (busy) return;
  busy = true;
  for (let job = line.shift(); job; job = line.shift()) await job().catch(() => {});
  busy = false;
}

const hasOne = (a: ArtifactRow, dark: boolean) => (dark ? a.dark : a.light);
/** The one for the other look is better than none. What follows `v` makes the browser ask again when there is a new one. */
export const pictureAddress = (a: ArtifactRow, dark: boolean): string | null => (HAS_PICTURE.has(a.kind) && (a.light || a.dark) ? `/api/artifact-picture/${encodeURIComponent(a.id)}?v=${a.version}${a.light ? "l" : ""}${a.dark ? "d" : ""}${dark ? "&dark=1" : ""}` : null);

/** Makes the small picture of an artifact once it is on the screen: one at a time, and only when there is none. */
export function usePicture(client: WsClient, a: ArtifactRow | undefined, dark: boolean, el: HTMLElement | null) {
  const id = a?.id;
  const version = a?.version;
  const wanted = a !== undefined && a.deletedAt === null && HAS_PICTURE.has(a.kind) && !hasOne(a, dark);
  useEffect(() => {
    if (!wanted || !el || id === undefined || version === undefined) return;
    const key = `${id} ${version} ${dark}`;
    if (tried.has(key)) return;
    const watcher = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting || tried.has(key)) return;
      watcher.disconnect();
      tried.add(key);
      line.push(() => make(client, id, version, dark));
      void work();
    });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [client, id, version, dark, wanted, el]);
}

async function make(client: WsClient, id: string, version: number, dark: boolean) {
  const { artifact, text, files } = await client.request("artifacts.get", { id, version });
  const held: Held[] = files.length === 0 ? [] : (await client.request("artifacts.files", { id, version })).files;
  const data = await (async () => {
    if (artifact.kind === "page" || artifact.kind === "component") return shoot(await frameHost(client), withFiles(await pageOf({ client, artifact, version, text }), held), held, dark);
    const drawn = artifact.kind === "diagram" ? await drawOnce(client, "diagram", text, dark) : null;
    if (drawn && drawn.state !== "drawn") return null;
    const address = drawn?.address ?? svgAddress(withFiles(text, held));
    return (await paint(address, { scale: 2, most: WIDTH, height: HEIGHT, back: coloursFor(dark).page! })).toDataURL("image/png");
  })();
  if (data) await client.request("artifacts.keepPicture", { id, version, dark, data: data.slice(data.indexOf(",") + 1) });
}

/** Shows a page out of sight and takes a picture. Gives up when it does not answer. */
function shoot(host: string, html: string, files: readonly Held[], dark: boolean): Promise<string | null> {
  return new Promise((done) => {
    const el = document.createElement("iframe");
    el.title = "Small picture";
    el.tabIndex = -1;
    el.setAttribute("aria-hidden", "true");
    // Inside the window but not to be seen: outside of it browsers don't draw, and a chart would stay empty.
    el.style.cssText = `position:fixed;left:0;top:0;z-index:-1;opacity:0;pointer-events:none;width:${PAGE_WIDTH}px;height:${(PAGE_WIDTH * HEIGHT) / WIDTH}px;border:0`;
    const send = (what: object) => el.contentWindow?.postMessage(what, "*");
    const end = (data: string | null) => {
      clearTimeout(late);
      window.removeEventListener("message", hear);
      el.remove();
      done(data);
    };
    const late = setTimeout(() => end(null), 9_000);
    const hear = (e: MessageEvent) => {
      if (e.source === null || e.source !== el.contentWindow) return;
      if (e.data?.what === "ready") return send({ do: "show", html, dark, files });
      if (e.data?.what === "left") return end(null);
      const m = readInside(e.data?.data);
      // Charts are drawn just after the page is there.
      if (m?.what === "shown") setTimeout(() => send({ do: "picture", id: 1, width: null, height: null, scale: WIDTH / PAGE_WIDTH, whole: false }), 900);
      else if (m?.what === "picture") end(m.data);
    };
    window.addEventListener("message", hear);
    el.src = `${host}/shell`;
    document.body.append(el);
  });
}
