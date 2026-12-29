import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { isHostAllowed } from "../ws/origin.ts";
import { LOOK, oneLine, own } from "./colours.ts";
import { kitScript } from "./component.ts";

// What agents make runs here and only here: a small server of its own that knows nothing. It has no way to our data,
// and what it sends only allows a page to use what is already inside it.
//
// app page -> /shell (may hold only /page and /draw) -> /page (no origin of its own, may load only /lib)
//
// A frame can always go to another address by itself, and an address can carry words out. The rule for that stands in
// the page around it, so there is a page around it that we wrote: /shell.
//
// Not closed: a page that wants to can make the browser look up the name of a server (<link rel="dns-prefetch">), and
// browsers have no rule against that. We take it out of the text; a script can still add it.

const require = createRequire(import.meta.url);

/** Fills /page with what the app sends. Only the first words count: after that the page is no longer ours. */
const boot = (top: string) => `"use strict";const TOP=${JSON.stringify(top).replaceAll("<", "\\u003c")};addEventListener("message",(e)=>{const m=e.source===parent?e.data:null;if(m?.do==="ping")return parent.postMessage({what:"pong",n:m.n},"*");if(m?.do!=="show")return;const start=JSON.stringify({dark:m.dark===true,files:m.files,kept:m.kept}).replaceAll("<","\\\\u003c");const shut=document.close.bind(document);document.open();document.write(TOP.replace("__START__",()=>start)+String(m.html).replace(/shadowrootmode|dns-prefetch/gi,"data-off"));shut();});`;

const hash = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
/** Everything a browser lets a page ask for or use. */
const NOTHING = ["accelerometer", "autoplay", "camera", "clipboard-read", "clipboard-write", "display-capture", "encrypted-media", "fullscreen", "geolocation", "gyroscope", "hid", "identity-credentials-get", "idle-detection", "local-fonts", "magnetometer", "microphone", "midi", "payment", "picture-in-picture", "publickey-credentials-get", "screen-wake-lock", "serial", "storage-access", "usb", "web-share", "window-management", "xr-spatial-tracking"].map((f) => `${f}=()`).join(", ");
const APP = "http://127.0.0.1:* http://localhost:*";

export interface FrameServer {
  port: number;
  close(): Promise<void>;
}

export async function startFrameServer(port = 0): Promise<FrameServer> {
  const shell = own("shell.js");
  const draw = own("diagram.js") + own("draw.js");
  const page = own("page.js");
  // In front of every page: the app's look, and how it talks to the app. On one line, so the lines of the page keep their numbers.
  const top = `<!doctype html>${LOOK}<script>${oneLine(page)}</script>`;
  const start = boot(top);
  const libs: Record<string, () => string | Promise<string>> = {
    // React and the ready-made parts. The small one is for a page that is saved as a file.
    "/lib/kit.js": () => kitScript(true),
    "/lib/kit-small.js": () => kitScript(false),
    "/lib/chart.js": () => readFileSync(join(dirname(require.resolve("chart.js")), "chart.umd.min.js"), "utf8").replace(/\n\/\/# sourceMappingURL=.*$/m, ""),
    // For a page that is saved as a file.
    "/lib/look.html": () => LOOK,
    "/lib/mermaid.js": () => readFileSync(join(dirname(require.resolve("@mermaid-js/tiny/package.json")), "dist/mermaid.tiny.js"), "utf8"),
  };
  const read = new Map<string, Promise<string>>();

  const server: Server = createServer((req, res) => {
    const host = req.headers.host ?? "";
    // The rest of the address says nothing, and is never written down.
    const path = (req.url ?? "").split("?")[0]!;
    const send = (status: number, type: string, body: string, rules: string) =>
      res
        .writeHead(status, {
          "content-type": `${type}; charset=utf-8`,
          "content-security-policy": rules,
          "permissions-policy": NOTHING,
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          "x-dns-prefetch-control": "off",
          "cross-origin-resource-policy": "cross-origin",
          // The app puts them into a page that is saved.
          ...(path.startsWith("/lib/") ? { "access-control-allow-origin": "*" } : {}),
          "cache-control": "no-store",
        })
        .end(body);
    // Every frame gets a name of its own, like x1.localhost: then a page that hangs stops no other one.
    if ((!isHostAllowed(host) && !/^[a-z0-9-]+\.localhost(:\d+)?$/.test(host)) || (req.method !== "GET" && req.method !== "HEAD")) return void send(403, "text/plain", "Not allowed.", "default-src 'none'");
    const at = `http://${host}`;
    const inside = (script: string, more = "") => `default-src 'none'; script-src ${script} ${at}/lib/; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; webrtc 'block'; frame-ancestors ${at} ${APP}; sandbox allow-scripts allow-forms${more}`;
    const inner = path.startsWith("/print-shell") ? "/print" : path === "/draw-shell" ? "/draw" : "/page";
    switch (path) {
      case "/shell":
      case "/draw-shell":
      case "/print-shell":
        return void send(200, "text/html", `<!doctype html><title>Artifact</title><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;background:transparent}</style><iframe id="inner" title="Artifact" sandbox="allow-scripts allow-forms${inner === "/print" ? " allow-modals" : ""}" src="${inner}"></iframe><script>${shell}</script>`, `default-src 'none'; script-src ${hash(shell)}; style-src 'unsafe-inline'; frame-src ${at}${inner}; form-action 'none'; base-uri 'none'; frame-ancestors ${APP}`);
      case "/page":
        return void send(200, "text/html", `<!doctype html><script>${start}</script>`, inside("'unsafe-inline' 'unsafe-eval'"));
      case "/print":
        return void send(200, "text/html", `<!doctype html><script>${start}</script>`, inside("'unsafe-inline' 'unsafe-eval'", " allow-modals"));
      case "/draw":
        return void send(200, "text/html", `<!doctype html><body><script>${draw}</script>`, inside(`${hash(draw)} 'unsafe-eval'`));
      default: {
        const lib = libs[path];
        if (!lib) return void send(404, "text/plain", "There is nothing here.", "default-src 'none'");
        if (!read.has(path)) read.set(path, (async () => lib())());
        read.get(path)!.then(
          (text) => send(200, "text/javascript", text, "default-src 'none'"),
          (err: unknown) => {
            read.delete(path);
            console.error("a script for the closed frame could not be made", err);
            send(500, "text/plain", "It could not be made.", "default-src 'none'");
          },
        );
        return;
      }
    }
  });
  await new Promise<void>((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise((done) => (server.closeAllConnections(), server.close(() => done()))),
  };
}
