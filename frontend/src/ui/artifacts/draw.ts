import { useEffect, useState } from "react";
import { readInside, svgAddress } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { coloursFor } from "./look.ts";
import { frameHost } from "./port.ts";

export type Drawn = { state: "drawing" } | { state: "drawn"; /** For a picture. */ address: string; /** An SVG as text; null for a chart. */ svg: string | null; width: number; height: number } | { state: "failed"; why: string };
type Kind = "diagram" | "chart";
interface Job {
  key: string;
  kind: Kind;
  text: string;
  dark: boolean;
  /** Of a chart: for a phone or a small panel. */
  narrow: boolean;
}

const TOO_LONG = "This takes too long to draw. It may be too big.";
const WAIT_MS = 15_000;
const KEEP = 60;
const done = new Map<string, Drawn>();
const waiting = new Map<string, Set<(d: Drawn) => void>>();
const line: Job[] = [];
let now: { job: Job; id: number; timer: number } | null = null;
let frame: { el: HTMLIFrameElement; ready: boolean } | null = null;
let n = 0;

const keyOf = (kind: Kind, text: string, dark: boolean, narrow: boolean) => `${kind}${dark ? "d" : "l"}${narrow ? "n" : "w"}${text}`;

/** One hidden closed frame draws everything, one after the other. */
function draw(client: WsClient, job: Job, tell: (d: Drawn) => void): () => void {
  const known = done.get(job.key);
  if (known) {
    tell(known);
    return () => {};
  }
  const tellers = waiting.get(job.key) ?? new Set();
  waiting.set(job.key, tellers.add(tell));
  if (tellers.size === 1 && now?.job.key !== job.key) line.push(job);
  next(client);
  return () => {
    tellers.delete(tell);
    if (tellers.size > 0) return;
    const at = line.findIndex((j) => j.key === job.key);
    if (at >= 0) line.splice(at, 1);
    if (now?.job.key !== job.key) waiting.delete(job.key);
  };
}

function next(client: WsClient) {
  if (now || line.length === 0) return;
  if (!frame) return void open(client);
  if (!frame.ready) return;
  const job = line.shift()!;
  const id = ++n;
  now = {
    job,
    id,
    timer: window.setTimeout(() => {
      close();
      finish(client, { state: "failed", why: TOO_LONG }, false);
    }, WAIT_MS),
  };
  frame.el.contentWindow!.postMessage({ do: "draw", id, kind: job.kind, text: job.text, look: { dark: job.dark, narrow: job.narrow, colors: coloursFor(job.dark) } }, "*");
}

function finish(client: WsClient, result: Drawn, keep: boolean) {
  if (!now) return;
  const { job, timer } = now;
  clearTimeout(timer);
  now = null;
  if (keep) {
    done.set(job.key, result);
    if (done.size > KEEP) done.delete(done.keys().next().value!);
  }
  for (const tell of waiting.get(job.key) ?? []) tell(result);
  waiting.delete(job.key);
  next(client);
}

function open(client: WsClient) {
  const el = document.createElement("iframe");
  const mine = { el, ready: false };
  frame = mine;
  el.title = "Draws diagrams";
  el.tabIndex = -1;
  el.setAttribute("aria-hidden", "true");
  // It has to have a size: letters are measured in it.
  el.style.cssText = "position:fixed;left:-3000px;top:0;width:1200px;height:900px;border:0;visibility:hidden";
  const fail = () => {
    if (frame !== mine) return;
    close();
    while (line.length > 0) {
      const { key } = line.shift()!;
      for (const tell of waiting.get(key) ?? []) tell({ state: "failed", why: "The part of the app that draws did not start. Reload the page, and start the app again if that does not help." });
      waiting.delete(key);
    }
  };
  const slow = window.setTimeout(fail, WAIT_MS);
  window.addEventListener("message", function hear(e) {
    if (frame !== mine) return window.removeEventListener("message", hear);
    if (e.source !== el.contentWindow) return;
    if (e.data?.from === "frame") {
      if (e.data.what !== "ready") return;
      clearTimeout(slow);
      mine.ready = true;
      return next(client);
    }
    const m = readInside(e.data?.data);
    if (m?.what !== "drawn" || m.id !== now?.id) return;
    const { data } = m;
    if (data === null) {
      // The app was started again since this frame was opened: the next drawing gets a new one.
      const old = m.why.includes("could not be loaded");
      if (old) close();
      return finish(client, { state: "failed", why: m.why }, !old);
    }
    const isSvg = data.startsWith("<svg");
    finish(client, { state: "drawn", address: isSvg ? svgAddress(data) : data, svg: isSvg ? data : null, width: m.width, height: m.height }, true);
  });
  frameHost(client).then((host) => {
    if (frame !== mine) return;
    el.src = `${host}/draw-shell`;
    document.body.append(el);
  }, fail);
}
function close() {
  frame?.el.remove();
  frame = null;
}

const DRAWING: Drawn = { state: "drawing" };
/** A diagram or chart as a picture. The old one stays until the new one is there. */
export function useDrawn(client: WsClient, kind: Kind, text: string, dark: boolean, narrow = false): Drawn {
  const key = keyOf(kind, text, dark, narrow);
  const [drawn, setDrawn] = useState<Drawn>(() => done.get(key) ?? DRAWING);
  useEffect(() => draw(client, { key, kind, text, dark, narrow }, setDrawn), [client, key]);
  return drawn;
}
export const drawOnce = (client: WsClient, kind: Kind, text: string, dark: boolean): Promise<Drawn> => new Promise((ok) => draw(client, { key: keyOf(kind, text, dark, false), kind, text, dark, narrow: false }, ok));
