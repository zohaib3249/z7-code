import { useEffect, useRef } from "react";

const WAIT_MS = 400;
const ID = "tooltip";

/** Draws every `title` of the page like the rest of the app, and shows it for the keyboard too. Once, at the root. */
export function Tooltip() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: Element | null = null;
    /** A dialog puts the keyboard on its first button by itself; that asks for nothing. */
    let byTab = false;
    let takeAway: (() => void) | null = null;
    const hide = () => {
      clearTimeout(timer);
      over = null;
      takeAway?.();
      takeAway = null;
    };
    const show = (el: Element) => {
      const tip = box.current;
      const words = el.getAttribute("title");
      if (!tip || !words || !el.isConnected) return;
      // Away while ours is there, else the browser shows its own on top.
      el.removeAttribute("title");
      const add = (name: string, value: string) => {
        if (el.hasAttribute(name)) return () => {};
        el.setAttribute(name, value);
        return () => el.removeAttribute(name);
      };
      const undo = [el.textContent?.trim() ? () => {} : add("aria-label", words), el.getAttribute("aria-label") === words ? () => {} : add("aria-describedby", ID)];
      takeAway = () => {
        tip.hidePopover();
        if (!el.hasAttribute("title")) el.setAttribute("title", words);
        for (const back of undo) back();
      };
      tip.textContent = words;
      tip.showPopover();
      const at = el.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const below = at.bottom + 6 + height < innerHeight;
      tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.left + at.width / 2 - width / 2))}px`;
      tip.style.top = `${below ? at.bottom + 6 : Math.max(8, at.top - height - 6)}px`;
    };
    const look = (target: EventTarget | null) => {
      if (!(target instanceof Element) || over?.contains(target)) return;
      hide();
      const el = target.closest("[title]");
      // The editor brings its own.
      if (!el || el.tagName === "IFRAME" || el.closest(".monaco-editor")) return;
      over = el;
      timer = setTimeout(() => show(el), WAIT_MS);
    };
    const onOver = (e: PointerEvent) => e.pointerType !== "touch" && look(e.target);
    const onFocus = (e: FocusEvent) => byTab && look(e.target);
    const onKey = (e: Event) => {
      hide();
      byTab = (e as KeyboardEvent).key === "Tab";
    };
    const on = { pointerdown: hide, keydown: onKey, focusout: hide, scroll: hide };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("focusin", onFocus);
    document.documentElement.addEventListener("pointerleave", hide);
    for (const [what, fn] of Object.entries(on)) document.addEventListener(what, fn, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("focusin", onFocus);
      document.documentElement.removeEventListener("pointerleave", hide);
      for (const [what, fn] of Object.entries(on)) document.removeEventListener(what, fn, true);
    };
  }, []);
  return <div ref={box} id={ID} role="tooltip" popover="manual" className="pointer-events-none fixed inset-auto m-0 max-w-80 rounded-sm bg-ink px-2 py-1 text-xs whitespace-pre-line text-page [overflow-wrap:anywhere]" />;
}
