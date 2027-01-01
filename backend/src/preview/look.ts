import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { killTrees } from "../lib/processTree.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import type { Previews } from "./previews.ts";

/** Claude looks at the page it works on. */
export const LOOK = `mcp__${USER_SERVER}__look`;
/** Claude clicks and types there. */
export const USE_PAGE = `mcp__${USER_SERVER}__use_page`;
export const USE_PAGE_LINE = `${USE_PAGE}: click, type and press on a page of this repo and see how it looks after. Use it to try what you built or to see a mistake happen.`;
export const WIDTHS = { phone: [390, 844], wide: [1280, 900] } as const;

const ON_A_MAC = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"];
const ELSEWHERE = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
/** Chrome where its installer puts it, for all or for this user, else Edge, which every Windows has. */
export const onWindows = (env: NodeJS.ProcessEnv): string[] => {
  const chrome = "Google\\Chrome\\Application\\chrome.exe";
  return [
    ...[env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((at): at is string => !!at).map((at) => win32.join(at, chrome)),
    ...[env["ProgramFiles(x86)"], env.ProgramFiles].filter((at): at is string => !!at).map((at) => win32.join(at, "Microsoft\\Edge\\Application\\msedge.exe")),
  ];
};
export const browserPath = (): string | null =>
  (process.platform === "win32" ? onWindows(process.env) : [...["/Applications", join(homedir(), "Applications")].flatMap((at) => ON_A_MAC.map((b) => join(at, b))), ...ELSEWHERE]).find((p) => existsSync(p)) ?? null;

const LOOK_MS = 60_000;
const live = new Set<number>();
process.on("exit", () => {
  if (live.size > 0) killTrees([...live]);
});

export interface Seen {
  /** A picture, as base64. */
  jpeg: string;
  title: string;
  /** What went wrong in the page. */
  errors: string[];
  /** Wider than the screen: it scrolls sideways. */
  tooWide: boolean;
}

/** The open page, for what is done in it. */
export interface OpenPage {
  ask(method: string, params?: object): Promise<Record<string, any>>;
  value(expression: string): Promise<unknown>;
  /** Until nothing is loading any more. */
  calm(): Promise<void>;
}

/** Opens a page in a browser nobody sees, with nothing of the user's in it, does what is asked there, and takes a picture. */
export async function lookAt(browser: string, url: string, [width, height]: readonly [number, number], signal?: AbortSignal, act?: (page: OpenPage) => Promise<void>): Promise<Seen> {
  const home = mkdtempSync(join(tmpdir(), "z7-look-"));
  const child = spawn(browser, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${home}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--mute-audio", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: true, windowsHide: true });
  if (child.pid !== undefined) live.add(child.pid);
  const end = async () => {
    if (child.pid !== undefined) {
      killTrees([child.pid]);
      live.delete(child.pid);
    }
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  };
  const late = new Promise<never>((_, no) => {
    setTimeout(() => no(new Error("the browser took too long")), LOOK_MS).unref();
    signal?.addEventListener("abort", () => no(new Error("called off")), { once: true });
    child.once("error", no);
    child.once("exit", () => no(new Error("the browser ended")));
  });
  late.catch(() => {});
  try {
    return await Promise.race([
      late,
      (async () => {
        // Over a line of its own, not a port: any program on this computer could give orders there.
        const [to, from] = [child.stdio[3] as Writable, child.stdio[4] as Readable];
        to.on("error", () => {});
        const waiting = new Map<number, { ok: (r: Record<string, unknown>) => void; no: (e: Error) => void }>();
        const errors: string[] = [];
        let open = 0;
        let quietSince = Date.now();
        let loaded = false;
        let n = 0;
        let session: string | undefined;
        const heard = (text: string) => {
          const m = JSON.parse(text) as { id?: number; method?: string; params?: Record<string, any>; result?: Record<string, unknown>; error?: { message: string } };
          if (m.id !== undefined) {
            const w = waiting.get(m.id);
            waiting.delete(m.id);
            if (m.error) w?.no(new Error(m.error.message));
            else w?.ok(m.result ?? {});
          } else if (m.method === "Page.loadEventFired") loaded = true;
          else if (m.method === "Network.requestWillBeSent") open += 1;
          else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") [open, quietSince] = [Math.max(0, open - 1), Date.now()];
          else if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? "").slice(0, 500));
          else if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") errors.push((m.params.args as { value?: unknown; description?: string }[]).map((a) => String(a.value ?? a.description ?? "")).join(" ").slice(0, 500));
        };
        let half = "";
        from.setEncoding("utf8").on("data", (d: string) => {
          const parts = (half + d).split("\0");
          half = parts.pop()!;
          parts.forEach(heard);
        });
        const ask = (method: string, params: object = {}) =>
          new Promise<Record<string, any>>((ok, no) => {
            waiting.set(++n, { ok, no });
            to.write(`${JSON.stringify({ id: n, method, params, ...(session === undefined ? {} : { sessionId: session }) })}\0`);
          });
        const { targetId } = await ask("Target.createTarget", { url: "about:blank" });
        session = (await ask("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
        await Promise.all([ask("Page.enable"), ask("Network.enable"), ask("Runtime.enable"), ask("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 })]);
        const went = await ask("Page.navigate", { url });
        if (went.errorText) throw new Error(String(went.errorText));
        // Live connections stay open for ever, so calm is enough.
        const calm = async (most = 30_000) => {
          for (const start = Date.now(); Date.now() - start < most; await new Promise((r) => setTimeout(r, 100))) if (loaded && Date.now() - quietSince > (open === 0 ? 700 : 2500)) break;
        };
        await calm();
        const value = async (expression: string) => ((await ask("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result as { value?: unknown }).value;
        await act?.({
          ask,
          value,
          calm: async () => {
            // What was pressed may only begin to load now.
            quietSince = Date.now();
            await calm(10_000);
          },
        });
        const title = String((await value("document.title")) ?? "").slice(0, 200);
        const tooWide = (await value(`document.documentElement.scrollWidth > ${width + 1}`)) === true;
        const { data } = await ask("Page.captureScreenshot", { format: "jpeg", quality: 75 });
        return { jpeg: String(data), title, errors: [...new Set(errors)].slice(0, 10), tooWide };
      })(),
    ]);
  } finally {
    await end();
  }
}

/** The page in the preview, started when it has to be. Throws what the agent should know when there is none. */
export async function opened(previews: Pick<Previews, "address" | "get">, threadId: string, browser: () => string | null, { page = "/", width = "wide", app }: Record<string, string | undefined>): Promise<{ program: string; url: string; size: readonly [number, number]; also?: string | undefined }> {
  if (!page.startsWith("/") || page.startsWith("//")) throw new OwnToolError("Give the address in the app, starting with one /. Other addresses are not opened.");
  if (width !== "phone" && width !== "wide") throw new OwnToolError("The width is phone or wide.");
  const program = browser();
  if (!program) throw new OwnToolError("There is no Chrome, Edge, Brave or Chromium on this computer, so you can't look. Say that you did not see the page.");
  const now = await previews.get(threadId);
  if (now.command === null) throw new OwnToolError(`The user has not said yet how the page is started.${now.offers.length === 0 ? "" : ` The Preview tab offers: ${now.offers.slice(0, 6).map((o) => o.name).join("; ")}.`} Ask them to press Start in the Preview tab beside the chat, and say that you did not see the page. Don't start it yourself.`);
  const at = await previews.address(threadId, undefined, app?.trim() || undefined);
  if ("problem" in at) throw new OwnToolError(`The page did not start. This is what its program wrote:\n${at.problem}`);
  return { program, url: `http://localhost:${at.port}${page}`, size: WIDTHS[width], also: at.also };
}

export function lookTool(previews: Pick<Previews, "address" | "get">, threadId: string, browser: () => string | null = browserPath): OwnTool {
  return {
    name: "look",
    about: "Look at a page of this repo as it is now, in the preview the user sees. You get a picture of what fits on the screen, and the errors of the page. Use it after you changed something that is seen, on both widths, and before you say that it is done. Use it also when the user asks to run the app or the project: it starts what they picked in the Preview tab, all parts of it, and says what runs.",
    always: true,
    takes: { page: "The address in the app, starting with /, for example /reports?month=5", width: "phone or wide" },
    mayTake: { app: "Only when several apps with a page run together: the name or folder of the one to look at" },
    run: async ({ page = "/", width = "wide", app }) => {
      const at = await opened(previews, threadId, browser, { page, width, app });
      let seen: Seen;
      try {
        seen = await lookAt(at.program, at.url, at.size);
      } catch (err) {
        console.error("could not look at the page", err);
        throw new OwnToolError("The picture could not be made. Try it once more; if it fails again, say that you did not see the page.");
      }
      return { text: [`${page} at ${at.size[0]} pixels wide. Title: ${JSON.stringify(seen.title)}.`, ...(seen.tooWide ? ["It is wider than the screen, so it scrolls sideways."] : []), ...(seen.errors.length === 0 ? ["No errors in the page."] : ["Errors in the page:", ...seen.errors.map((e) => `- ${e}`)]), ...(at.also === undefined ? [] : [`What runs together:\n${at.also}`])].join("\n"), jpeg: seen.jpeg };
    },
  };
}

export const UI_TEXT = `# This chat works on pages
The user sees the page live beside the chat, as it is before and after your last change, and points at things in it.
- After you changed something that is seen, look at it with ${LOOK}, once wide and once with phone width, and put right what is wrong. If you could not look, say so.
- If you have the UI designer as a helper, it makes the change; a change of a few words or one colour you do yourself.
- To see whether something works that has to be pressed or filled in, do it with ${USE_PAGE}: it clicks and types there and shows you how the page looks after.
- Change only what the user pointed at or asked for, with the colours, sizes and components the repo has.
- Don't start the page's programs, or a script that starts the project, yourself; the preview does that and shows changes by itself.
- At the end say in one or two sentences what looks different now.`;
