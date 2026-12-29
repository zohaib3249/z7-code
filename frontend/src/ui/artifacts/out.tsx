import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ArtifactRow } from "../../../../shared/protocol.ts";
import { fileNameOf, type Held, readCsv, readInside, svgAddress, withFiles } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Document } from "./Document.tsx";
import { drawOnce } from "./draw.ts";
import { coloursFor } from "./look.ts";
import { frameHost } from "./port.ts";

/** Something the user is told in these words. */
export class Told extends Error {}

export interface Taken {
  client: WsClient;
  artifact: ArtifactRow;
  /** The one that is looked at. */
  version: number;
  text: string;
  files: readonly Held[];
}

export function save(name: string, what: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(what);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const get = async (address: string) => {
  const got = await fetch(address).catch(() => null);
  if (!got?.ok) throw new Told("The page could not be put together. Reload this page and try again.");
  return got.text();
};
/** No way out of a saved page either. */
const CLOSED = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">`;
/** What a page may count on inside the app: its files, and to know if it is dark. */
const ALONE = `(()=>{const q=matchMedia("(prefers-color-scheme: dark)"),r=document.documentElement;const show=()=>{r.dataset.theme=q.matches?"dark":"light";r.style.colorScheme=r.dataset.theme};show();q.addEventListener("change",()=>{show();dispatchEvent(new CustomEvent("themechange",{detail:{dark:q.matches}}))});const files=new Map(FILES);window.artifact={files:[...files.keys()],get dark(){return q.matches},async file(name,as="text"){const d=files.get(String(name).replace(/^(\\.\\/)?files\\//,""));if(d===undefined)throw new Error("There is no file "+name);const b=Uint8Array.from(atob(d),c=>c.charCodeAt(0));return as==="bytes"?b:as==="json"?JSON.parse(new TextDecoder().decode(b)):new TextDecoder().decode(b)}}})()`;

/** The HTML of a page, also when it is made of a component. */
export async function pageOf({ client, artifact, version, text }: Omit<Taken, "files">): Promise<string> {
  if (artifact.kind !== "component") return text;
  const { html } = await client.request("artifacts.page", { id: artifact.id, version });
  if (html === null) throw new Told("This page has a mistake in it, so it can't be put together. Ask in the chat to fix it first.");
  return html;
}

/** One HTML file that works by itself, without this app and without the internet. */
export async function standalone(taken: Taken): Promise<string> {
  const { client, artifact, files } = taken;
  const host = await frameHost(client);
  let html = withFiles(await pageOf(taken), files);
  const named = [...html.matchAll(/<script[^>]*\ssrc\s*=\s*["']?\/lib\/(chart|mermaid|kit)\.js["']?[^>]*>\s*<\/script\s*>/gi)];
  for (const [tag, name] of named) {
    const code = (await get(`${host}/lib/${name === "kit" ? "kit-small" : name}.js`)).replaceAll("</script", "<\\/script");
    html = html.replace(tag, () => `<script>${code}</script>`);
  }
  const held = JSON.stringify(files.map((f) => [f.name, f.data])).replaceAll("<", "\\u003c");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${CLOSED}<title>${escaped(artifact.title)}</title>${await get(`${host}/lib/look.html`)}<script>${ALONE.replace("FILES", () => held)}</script>\n${html}`;
}

/** Bytes for the repo or a file. `alone` = a component as a page that works by itself, not its text. */
export async function asFile(taken: Taken, alone = false): Promise<{ name: string; blob: Blob }> {
  const name = fileNameOf(taken.artifact, alone ? "html" : undefined);
  const { kind } = taken.artifact;
  const type = alone ? "text/html" : { component: "text/plain", page: "text/html", document: "text/markdown", diagram: "text/plain", picture: "image/svg+xml", table: "text/csv", code: "text/plain" }[kind];
  return { name, blob: new Blob([kind === "page" || alone ? await standalone(taken) : taken.text], { type }) };
}

export async function svgOf({ client, artifact, text, files }: Taken): Promise<string> {
  if (artifact.kind === "picture") return withFiles(text, files);
  const drawn = await drawOnce(client, "diagram", text, false);
  if (drawn.state !== "drawn" || drawn.svg === null) throw new Told("This diagram has a mistake in it, so there is no picture of it.");
  return drawn.svg;
}

const loaded = (address: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => no(new Told("There is a mistake in this picture, so it can't be saved like this."));
    img.src = address;
  });
/** `most` = no side longer than this. */
export async function paint(address: string, { scale = 1, most = 8000, back = null, height = null }: { scale?: number; most?: number; back?: string | null; /** Only so much of the top, for a picture `most` wide. */ height?: number | null } = {}): Promise<HTMLCanvasElement> {
  const img = await loaded(address);
  const [w, h] = [img.naturalWidth || 800, img.naturalHeight || 600];
  const by = height === null ? Math.min(scale, most / w, most / h) : Math.min(scale, most / w, height / h);
  const canvas = document.createElement("canvas");
  canvas.width = height === null ? Math.max(1, Math.round(w * by)) : most;
  canvas.height = height ?? Math.max(1, Math.round(h * by));
  const x = canvas.getContext("2d")!;
  if (back !== null) {
    x.fillStyle = back;
    x.fillRect(0, 0, canvas.width, canvas.height);
  }
  const [dw, dh] = [w * by, h * by];
  x.drawImage(img, height === null ? 0 : (most - dw) / 2, height === null ? 0 : (height - dh) / 2, dw, dh);
  return canvas;
}
export const pngOf = (canvas: HTMLCanvasElement): Promise<Blob> => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Told("The picture is too big to save. Save the SVG instead."))), "image/png"));

// ---------- on paper ----------

const paper = () => {
  const c = coloursFor(false);
  return `<style>@page{margin:18mm}body{font:11pt/1.5 system-ui,sans-serif;margin:0;color:${c.ink};background:#fff}h1{font-size:19pt;line-height:1.2}h2{font-size:13pt;margin-top:20pt}h3{font-size:11pt}h1,h2,h3{break-after:avoid}img{max-width:100%!important;min-width:0!important;height:auto;break-inside:avoid}button{all:unset;display:block}table{border-collapse:collapse;width:100%;font-size:9.5pt}th,td{border-bottom:1px solid ${c.line};padding:4pt 10pt 4pt 0;text-align:left;vertical-align:top}.number{text-align:right;white-space:nowrap}th{color:${c.quiet};border-color:${c.edge};white-space:nowrap}thead{display:table-header-group}tr{break-inside:avoid}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:${c.fill};padding:8pt;border-radius:3pt;font-size:9pt}code{font-family:ui-monospace,monospace;font-size:.92em}blockquote{margin-left:0;padding-left:1.5em;color:${c.quiet}}a{color:${c.accent}}</style>`;
};

/** The document as it is on the screen, but light, with every diagram drawn. */
async function documentHtml({ client, text, files }: Taken): Promise<string> {
  const box = document.createElement("div");
  box.hidden = true;
  document.body.append(box);
  const root = createRoot(box);
  try {
    flushSync(() => root.render(<Document client={client} text={text} files={files} dark={false} whole />));
    for (let i = 0; i < 200 && box.querySelector("[data-drawing]"); i++) await new Promise((r) => setTimeout(r, 100));
    return box.innerHTML;
  } finally {
    root.unmount();
    box.remove();
  }
}

/** Opens the browser's own print window, which can save a PDF. */
export async function print(taken: Taken): Promise<void> {
  const { client, artifact, text, files } = taken;
  const html = await (async () => {
    switch (artifact.kind) {
      case "component":
      case "page":
        return withFiles(await pageOf(taken), files);
      case "document":
        return paper() + (await documentHtml(taken));
      case "diagram":
      case "picture":
        return `${paper()}<h1>${escaped(artifact.title)}</h1><img src="${escaped(svgAddress(await svgOf(taken)))}">`;
      case "table": {
        const [names = [], ...rows] = readCsv(text);
        if (rows.length > 5000) throw new Told("This table is too long to print. Save it as CSV and open it in a spreadsheet.");
        const line = (tag: string, cells: string[]) => `<tr>${cells.map((c) => `<${tag}>${escaped(c)}</${tag}>`).join("")}</tr>`;
        return `${paper()}<h1>${escaped(artifact.title)}</h1><table><thead>${line("th", names)}</thead><tbody>${rows.map((r) => line("td", r)).join("")}</tbody></table>`;
      }
      case "code":
        return `${paper()}<h1>${escaped(artifact.title)}</h1><pre>${escaped(text)}</pre>`;
    }
  })();
  const host = await frameHost(client);
  document.getElementById("print-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "print-frame";
  frame.title = "Print";
  // Outside of the window browsers don't draw, and a chart would stay empty.
  frame.style.cssText = "position:fixed;left:0;top:0;z-index:-1;opacity:0;pointer-events:none;width:900px;height:1200px;border:0";
  await new Promise<void>((ok, no) => {
    const late = setTimeout(() => no(new Told("This page does not answer, so it can't be printed.")), 15_000);
    const send = (what: object) => frame.contentWindow?.postMessage(what, "*");
    const hear = (e: MessageEvent) => {
      if (e.source === null || e.source !== frame.contentWindow) return;
      if (e.data?.what === "ready") send({ do: "show", html: `<!doctype html><title>${escaped(artifact.title)}</title>${html}`, dark: false, files });
      else if (readInside(e.data?.data)?.what === "shown") {
        clearTimeout(late);
        window.removeEventListener("message", hear);
        // Charts are drawn just after the page is there.
        setTimeout(() => {
          send({ do: "print" });
          ok();
        }, 600);
      }
    };
    window.addEventListener("message", hear);
    frame.src = `${host}/print-shell`;
    document.body.append(frame);
  });
}
