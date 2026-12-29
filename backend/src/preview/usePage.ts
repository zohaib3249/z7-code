import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { browserPath, lookAt, opened, type OpenPage } from "./look.ts";
import type { Previews } from "./previews.ts";

/** One thing done in the page. */
interface Step {
  do: "click" | "type" | "press" | "see" | "go";
  /** The words on it, its label, or a CSS selector. */
  on?: string;
  text?: string;
}
const MOST = 20;
const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = { Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Escape: { code: "Escape", keyCode: 27 }, Backspace: { code: "Backspace", keyCode: 8 }, ArrowDown: { code: "ArrowDown", keyCode: 40 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, ArrowRight: { code: "ArrowRight", keyCode: 39 }, Space: { code: "Space", keyCode: 32, text: " " } };

/** Runs in the page. Finds what a person would mean by these words, brings it into view and says where it is. */
const FIND = String.raw`(asked, typing) => {
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.pointerEvents !== "none"; };
  const FIELDS = "input:not([type=hidden]),textarea,select,[contenteditable=''],[contenteditable=true],[role=textbox],[role=combobox]";
  const PRESSED = "a[href],button,summary,label,select,input:not([type=hidden]),textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[onclick],[tabindex]";
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const namesOf = (e) => [e.getAttribute("aria-label"), ...(e.labels ? [...e.labels].map((l) => l.innerText) : []), e.placeholder, e.innerText, e.title, e.name, e.type === "submit" || e.type === "button" ? e.value : "", ...(e.getAttribute("aria-labelledby") || "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.innerText)].map(clean).filter(Boolean);
  const all = [...document.querySelectorAll(typing !== false ? FIELDS : PRESSED)].filter(seen);
  const want = clean(asked).toLowerCase();
  const by = (fits) => all.filter((e) => namesOf(e).some((n) => fits(n.toLowerCase())));
  const inner = (es) => es.filter((e) => !es.some((o) => o !== e && e.contains(o)));
  let found = inner(by((n) => n === want));
  if (found.length === 0) found = inner(by((n) => n.includes(want)));
  if (found.length === 0) { try { found = [...document.querySelectorAll(asked)].filter(seen); } catch {} }
  if (found.length === 0 && typing === false) found = inner([...document.querySelectorAll("body *")].filter((e) => seen(e) && clean(e.innerText).toLowerCase() === want));
  const e = found[0];
  if (!e) return { there: [...new Set(all.map((x) => namesOf(x)[0]).filter(Boolean))].slice(0, 30).map((n) => n.slice(0, 60)) };
  if (e.disabled) return { off: true };
  e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  const top = document.elementFromPoint(x, y);
  if (top && !e.contains(top) && !top.contains(e) && !(e.labels && [...e.labels].some((l) => l.contains(top)))) return { under: clean(top.innerText).slice(0, 60) || top.tagName.toLowerCase() };
  if (e.tagName === "SELECT" && typing !== false) { const o = [...e.options].find((o) => clean(o.text).toLowerCase() === clean(typing).toLowerCase() || o.value === typing); if (!o) return { there: [...e.options].map((o) => clean(o.text)) }; e.value = o.value; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return { x, y, done: true }; }
  if (typing !== false) { e.focus(); if (e.select) e.select(); else getSelection().selectAllChildren(e); }
  return { x, y, more: found.length - 1 };
}`;

async function take(page: OpenPage, step: Step, home: string, notes: string[]): Promise<void> {
  const { do: what, on = "", text = "" } = step;
  const find = async (typing: string | false) => {
    const at = (await page.value(`(${FIND})(${JSON.stringify(on)}, ${JSON.stringify(typing)})`)) as { x?: number; y?: number; done?: boolean; more?: number; there?: string[]; off?: boolean; under?: string } | undefined;
    if (at?.off) throw new OwnToolError(`“${on}” is there but can't be used right now: it is switched off.`);
    if (at?.under !== undefined) throw new OwnToolError(`“${on}” is there, but something lies over it: ${at.under}. Close that first.`);
    if (at?.x === undefined || at.y === undefined) throw new OwnToolError(`“${on}” was not found. What is there: ${(at?.there ?? []).join("; ") || "nothing to use"}.`);
    if (at.more) notes.push(`${at.more + 1} things are called “${on}”; the first one was used.`);
    return { ...at, x: at.x, y: at.y };
  };
  switch (what) {
    case "go":
      await page.ask("Page.navigate", { url: home + text });
      break;
    case "click": {
      const { x, y } = await find(false);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.ask("Input.dispatchMouseEvent", { type, x, y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
      break;
    }
    case "type":
      if (!(await find(text)).done) {
        // Typing nothing empties it.
        if (text === "") await key(page, "Backspace");
        else await page.ask("Input.insertText", { text });
      }
      break;
    case "press":
      await key(page, text);
      break;
    case "see":
      if (!String((await page.value("document.body.innerText")) ?? "").replace(/\s+/g, " ").toLowerCase().includes(text.replace(/\s+/g, " ").toLowerCase())) throw new OwnToolError(`“${text}” is not on the page.`);
      return;
  }
  await page.calm();
  // A page of somebody else is not for the agent to use.
  const now = String((await page.value("location.origin")) ?? "");
  if (now !== home && now !== "null") throw new OwnToolError(`This leads out of the app, to ${now}. That page is not used.`);
}

async function key(page: OpenPage, name: string): Promise<void> {
  const { text, code, keyCode } = KEYS[name]!;
  const given = { key: name === "Space" ? " " : name, code, windowsVirtualKeyCode: keyCode };
  await page.ask("Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", ...given, ...(text === undefined ? {} : { text }) });
  await page.ask("Input.dispatchKeyEvent", { type: "keyUp", ...given });
}

/** What was given, or why it can't be done. */
function stepsOf(given: unknown): Step[] {
  if (!Array.isArray(given) || given.length === 0) throw new OwnToolError("Give the steps, at least one.");
  if (given.length > MOST) throw new OwnToolError(`At most ${MOST} steps at once.`);
  return given.map((s: unknown, i) => {
    const { do: what, on, text } = (s ?? {}) as Record<string, unknown>;
    const wrong = (why: string) => new OwnToolError(`Step ${i + 1}: ${why}`);
    if (what !== "click" && what !== "type" && what !== "press" && what !== "see" && what !== "go") throw wrong("“do” is click, type, press, see or go.");
    if ((what === "click" || what === "type") && (typeof on !== "string" || on.trim() === "")) throw wrong("say in “on” what it is about.");
    if (what !== "click" && typeof text !== "string") throw wrong("“text” is missing.");
    if (what === "press" && !Object.hasOwn(KEYS, text as string)) throw wrong(`“text” is one of ${Object.keys(KEYS).join(", ")}.`);
    if (what === "go" && (!(text as string).startsWith("/") || (text as string).startsWith("//"))) throw wrong("“text” is an address in the app, starting with one /.");
    return { do: what, ...(typeof on === "string" ? { on } : {}), ...(typeof text === "string" ? { text } : {}) };
  });
}

/** Clicks and types in the page of this repo, in a browser nobody sees. Each call begins with a fresh one. */
export function usePageTool(previews: Pick<Previews, "address" | "get">, threadId: string, browser: () => string | null = browserPath): OwnTool {
  return {
    name: "use_page",
    about: "Use a page of this repo as a person would: click, type, press keys, and see what comes of it. You get a picture of the end, what the page says there, and its errors. Use it to try what you built or to see a mistake happen. It runs in a browser of its own, signed in nowhere, that begins anew with each call, so give all steps from the start. It uses the real app with the data it is connected to: don't press what deletes, pays or sends unless the user asked for that.",
    changes: true,
    takes: {},
    shape: {
      type: "object",
      required: ["page", "steps"],
      properties: {
        page: { type: "string", description: "Where it begins: the address in the app, starting with /" },
        steps: {
          type: "array",
          maxItems: MOST,
          items: {
            type: "object",
            required: ["do"],
            properties: {
              do: { type: "string", enum: ["click", "type", "press", "see", "go"], description: "click on something; type into a field, in place of what is in it, or pick in a dropdown; press a key; see = stop when these words are not on the page; go to another address in the app" },
              on: { type: "string", description: "For click and type: the words on it or its label, as the user sees them. Or a CSS selector" },
              text: { type: "string", description: `What to type, the words to see, the address, or the key: ${Object.keys(KEYS).join(", ")}` },
            },
          },
        },
        width: { type: "string", enum: ["wide", "phone"] },
        app: { type: "string", description: "Only when several apps with a page run together: the name or folder of the one to use" },
      },
    },
    run: async (given, _call, signal) => {
      const { page, width = "wide", app } = given;
      if (typeof page !== "string") throw new OwnToolError("Give the address in the app where it begins, starting with /.");
      const steps = stepsOf(given.steps);
      const at = await opened(previews, threadId, browser, { page, width, app });
      const notes: string[] = [];
      let done = 0;
      let stuck: string | null = null;
      let end = { path: page, says: "" };
      try {
        const seen = await lookAt(at.program, at.url, at.size, signal, async (open) => {
          try {
            for (const step of steps) {
              await take(open, step, new URL(at.url).origin, notes);
              done += 1;
            }
          } catch (err) {
            if (!(err instanceof OwnToolError)) throw err;
            stuck = err.message;
          }
          end = (await open.value("({ path: location.pathname + location.search, says: document.body.innerText.replace(/\\n\\s*\\n+/g, '\\n').slice(0, 3000) })")) as typeof end;
        });
        return {
          text: [
            stuck === null ? `All ${steps.length} steps done.` : `Stopped at step ${done + 1} of ${steps.length}: ${stuck}`,
            ...notes,
            `Now at ${end.path}. Title: ${JSON.stringify(seen.title)}.`,
            ...(seen.errors.length === 0 ? ["No errors in the page."] : ["Errors in the page:", ...seen.errors.map((e) => `- ${e}`)]),
            "The page says:",
            end.says,
          ].join("\n"),
          jpeg: seen.jpeg,
        };
      } catch (err) {
        if (err instanceof OwnToolError) throw err;
        console.error("could not use the page", err);
        throw new OwnToolError("The page could not be used. Try it once more; if it fails again, say that you did not try it.");
      }
    },
  };
}
